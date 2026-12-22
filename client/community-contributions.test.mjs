import assert from 'node:assert/strict';
import test from 'node:test';
import { mountContributions } from './community-contributions.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const capability = { enabled: true, syntheticOnly: true };
const post = { kind: 'post', id: 'post_' + 'a'.repeat(56) + '12345678', podId: 'pod_private', revision: 7,
  createdAt: 1750000000000, text: 'Only my text', truncated: false };
const comment = { ...post, kind: 'comment', id: 'comment_' + 'b'.repeat(64), parentId: post.id,
  text: '🎲'.repeat(240), truncated: true };
const message = { ...post, kind: 'message', id: 'message_' + 'c'.repeat(64) };

function setup(t, overrides = {}) {
  const listeners = {};
  const doc = {
    addEventListener(type, fn) { listeners[type] = fn; },
    removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; },
    createElement(tag) {
      const events = {};
      return { tag, children: [], ownerDocument: doc, textContent: '',
        append(...rows) { for (const item of rows) { this.children.push(item); item.parent = this; } },
        replaceChildren(...rows) { this.children = []; this.append(...rows); },
        remove() { this.parent.children = this.parent.children.filter(row => row !== this); },
        setAttribute() {}, focus() {}, addEventListener(type, fn) { events[type] = fn; },
        fire() { events.click(); },
        tree() { return [this, ...this.children.flatMap(child => child.tree())]; },
        text() { return this.tree().map(el => el.textContent).join(' '); },
        contains(el) { return this.tree().includes(el); },
        button(name, index = 0) { return this.tree().filter(el => el.tag === 'button' && el.textContent === name)[index]; },
      };
    },
  };
  const root = doc.createElement('div');
  const state = { back: 0, unavailable: 0, closes: 0, current: true, reads: [], writes: [], entries: [post, comment, message] };
  const handle = {
    opened: Promise.resolve(capability), isCurrent: () => state.current, close() { state.closes++; },
    async contributions(input) { state.reads.push(input); return { entries: state.entries, nextCursor: null }; },
    async withdrawContribution(input) { state.writes.push(input); state.entries = state.entries.filter(row => row.id !== input.id); return { removed: true }; },
    ...overrides,
  };
  const view = mountContributions({ root, handle, isCurrent: () => true,
    onBack: () => state.back++, onUnavailable: () => state.unavailable++ });
  t.after(view.close);
  const hide = () => { doc.hidden = true; listeners.visibilitychange?.(); };
  return { root, view, state, handle, hide, listeners };
}

test('private previews identify duplicates without exposing Pod links or full IDs, and review can be cancelled', async t => {
  const { root, state, view } = setup(t);
  await view.ready;
  assert.match(root.text(), /Pods you left/);
  assert.match(root.text(), /Ref 12345678/);
  assert.match(root.text(), /Ref cccccccc/);
  assert.ok(root.text().includes(new Date(post.createdAt).toLocaleString()));
  assert.doesNotMatch(root.text(), /pod_private|post_aa|message_cc/);
  assert.equal(root.tree().some(el => el.tag === 'a'), false);
  root.button('Review removal').fire();
  assert.match(root.text(), /Remove this post.*Replies and game history stay/);
  assert.doesNotMatch(root.text(), /Ref cccccccc/);
  const stale = root.button('Remove my post');
  root.button('Cancel').fire();
  stale.fire();
  root.button('Review removal', 2).fire();
  assert.ok(root.button('Remove my message'));
  assert.equal(view.back(), true);
  assert.equal(state.back, 0);
  assert.deepEqual(state.writes, []);
  assert.equal(view.back(), true);
  assert.equal(state.back, 1);
});

test('empty pages can continue and refresh starts over without merging stale rows', async t => {
  const cursors = [];
  const { view, root } = setup(t, { async contributions({ cursor }) {
    cursors.push(cursor);
    return cursor === null ? { entries: [], nextCursor: 'opaque' } : { entries: [message], nextCursor: null };
  } });
  await view.ready;
  assert.match(root.text(), /More pages/);
  const next = root.button('Next page');
  next.fire(); next.fire(); await settle();
  assert.match(root.text(), /Only my text/);
  assert.equal(root.button('Next page'), undefined);
  root.button('Previous page').fire(); await settle();
  assert.doesNotMatch(root.text(), /Only my text/);
  root.button('Next page').fire(); await settle();
  root.button('Refresh').fire(); await settle();
  assert.deepEqual(cursors, [null, 'opaque', null, 'opaque', null]);
});

for (const [index, item] of [post, comment, message].entries()) {
  test('confirmation removes only the exact reviewed ' + item.kind + ' and refreshes the page', async t => {
    const { view, root, state } = setup(t);
    await view.ready;
    root.button('Review removal', index).fire();
    assert.equal(root.text().includes('Preview only'), item.truncated);
    assert.ok(root.text().includes(item.text));
    assert.deepEqual(state.writes, []);
    const confirm = root.button('Remove my ' + item.kind);
    confirm.fire(); confirm.fire();
    assert.equal(view.canClose(), false);
    view.back();
    assert.equal(state.back, 0);
    assert.ok(!root.text().includes(item.text));
    await settle();
    const { createdAt, truncated, text, ...point } = item;
    assert.deepEqual(state.writes, [point]);
    assert.deepEqual(state.reads, [{ cursor: null }, { cursor: null }]);
    assert.equal(view.canClose(), true);
    assert.match(root.text(), /removed/);
    assert.ok(!root.text().includes('Ref ' + item.id.slice(-8)));
    assert.equal(root.tree().filter(row => row.tag === 'article').length, 2);
  });
}

test('lost acknowledgments offer verification without replay, and a conflict requires a fresh review', async t => {
  for (const uncertain of [true, false]) {
    let writes = 0;
    const { root, view, state } = setup(t, {
      async withdrawContribution() {
        writes++;
        throw Object.assign(new Error('sensitive error'), { code: 'COMMUNITY_SOCIAL_' + (uncertain ? 'UNKNOWN' : 'CONFLICT') });
      },
      hasUncertain: () => writes > 0 && uncertain,
      retry() { assert.fail('never replay a removal'); },
    });
    await view.ready;
    root.button('Review removal').fire();
    const old = root.button('Remove my post');
    old.fire(); await settle();
    assert.doesNotMatch(root.text(), /sensitive error|Only my text/);
    assert.equal(state.reads.length, 1);
    root.button(uncertain ? 'Refresh to verify' : 'Refresh').fire(); await settle();
    old.fire();
    assert.equal(state.reads.length, 2);
    assert.equal(writes, 1);
    assert.equal(!!root.button('Review removal'), !uncertain);
  }
});

test('unsupported capability, hidden tab and expired lease tear down private controls', async t => {
  for (const value of [null, { enabled: true, syntheticOnly: false }]) {
    const { view, state } = setup(t, { opened: Promise.resolve(value) });
    await view.ready;
    assert.equal(state.unavailable, 1);
    assert.deepEqual(state.reads, []);
  }
  for (const event of ['hide', 'expire']) {
    const { root, view, state, hide, listeners } = setup(t);
    await view.ready;
    root.button('Review removal').fire();
    const old = root.button('Remove my post');
    if (event === 'hide') hide();
    else state.current = false;
    old.fire();
    assert.equal(root.text(), '');
    assert.equal(state.unavailable, 1);
    assert.equal(state.closes, 1);
    assert.deepEqual(state.writes, []);
    assert.equal(listeners.visibilitychange, undefined);
  }
});

test('late reads and removals cannot repopulate a hidden view', async t => {
  for (const writing of [false, true]) {
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    const { root, view, state, hide } = setup(t, writing ? { withdrawContribution: () => wait } : { contributions: () => wait });
    if (writing) {
      await view.ready;
      root.button('Review removal').fire();
      root.button('Remove my post').fire();
    } else await settle();
    hide();
    release(writing ? { removed: true } : { entries: [post], nextCursor: null });
    await view.ready; await settle();
    assert.equal(root.text(), '');
    assert.equal(state.reads.length, writing ? 1 : 0);
    assert.equal(state.closes, 1);
  }
});
