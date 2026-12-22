import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPersonalMentions } from './community-personal-mentions.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const target = { postId: 'personal_post_' + 'a'.repeat(64), authorRef: 'b'.repeat(64), replyId: 'c'.repeat(64) };
const row = { ...target, author: 'Player deadbeef', createdAt: 100 };

async function fixture(t, enabled = false) {
  const doc = { createElement(tag) {
    const events = {};
    return { ownerDocument: doc, children: [], textContent: '', tag,
      setAttribute(key, value) { this[key] = value; }, focus() { doc.focus = this; },
      append(...rows) { for (const el of rows) { el.parent = this; this.children.push(el); } },
      replaceChildren(...rows) { this.children = []; this.append(...rows); },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
      tree() { return [this, ...this.children.flatMap(child => child.tree())]; },
      contains(node) { return this.tree().includes(node); },
      addEventListener(event, listener) { events[event] = listener; },
      click() { events.click(); },
      button(label) { return this.tree().find(node => node.tag === 'button' && node.textContent === label); },
      text() { return this.tree().map(node => node.textContent).join(' '); },
    };
  } };
  const root = doc.createElement('main');
  const state = { enabled, revision: 3, mentions: [row], writes: [], streams: [], opened: [], current: true, retries: 0 };
  const handle = {
    opened: Promise.resolve(true), isCurrent: () => state.current, close() { state.closed = true; },
    hasUncertain: () => state.lost,
    async mentions(body, watch) {
      assert.deepEqual(body, {});
      state.streams.push(watch);
      return { enabled: state.enabled, revision: state.revision, mentions: state.mentions };
    },
    async setMentions(input) {
      assert.ok(state.streams.at(-1).signal.aborted);
      state.writes.push(input);
      state.enabled = input.enabled;
      state.revision++;
      if (!input.enabled) state.mentions = [];
      if (state.lost) throw new Error('Lost');
      return { saved: true };
    },
    async retry() { state.retries++; state.lost = false; return { saved: true }; },
  };
  const view = mountPersonalMentions({ root, handle, onOpen: input => state.opened.push(input),
    onUnavailable() { state.unavailable = true; } });
  await view.ready;
  t.after(view.close);
  return { root, state, view };
}

test('private mentions start disabled and open only the navigational reference of a current item', async t => {
  const { root, state } = await fixture(t);
  assert.doesNotMatch(root.text(), /deadbeef/);
  assert.deepEqual(state.writes, []);
  state.mentions = [{ ...row, text: 'Never show message text' }];
  root.button('Enable mentions').click(); await settle();
  assert.deepEqual(state.writes, [{ enabled: true, revision: 3 }]);
  assert.doesNotMatch(root.text(), /Never show|personal_post_/);
  const open = root.button('Open reply');
  open.click();
  assert.deepEqual(state.opened, [target]);
  state.streams.at(-1).retire();
  open.click();
  assert.equal(state.opened.length, 1);
  assert.doesNotMatch(root.text(), /deadbeef/);
  assert.ok(root.button('Refresh mentions'));
});

test('disabling warns about irreversible link clearing and supports cancellation and exact retry', async t => {
  const { root, state, view } = await fixture(t, true);
  root.button('Turn off mentions').click();
  assert.match(root.text(), /won’t restore.*Replies will stay/);
  const stale = root.button('Turn off and clear links');
  view.back(); await settle();
  stale.click();
  assert.deepEqual(state.writes, []);
  state.lost = true;
  root.button('Turn off mentions').click();
  root.button('Turn off and clear links').click(); await settle();
  assert.equal(view.canClose(), false);
  root.button('Retry same change').click(); await settle();
  assert.equal(view.canClose(), true);
  assert.equal(state.retries, 1);
  assert.deepEqual(state.writes, [{ enabled: false, revision: 3 }]);
  root.button('Enable mentions').click(); await settle();
  assert.doesNotMatch(root.text(), /deadbeef/);
});

test('mentions reject stale confirmation and remove the private surface on account change', async t => {
  const { root, state } = await fixture(t, true);
  root.button('Turn off mentions').click();
  const stale = root.button('Turn off and clear links');
  state.streams[0].retire();
  stale.click();
  assert.deepEqual(state.writes, []);
  root.button('Refresh mentions').click(); await settle();
  state.current = false;
  root.button('Open reply').click();
  assert.deepEqual(state.opened, []);
  assert.ok(state.closed && state.unavailable && state.streams.at(-1).signal.aborted);
  assert.equal(root.text(), '');
});
