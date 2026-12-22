import assert from 'node:assert/strict';
import test from 'node:test';
import { mountMyResponses } from './community-my-responses.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const reply = { token: 'a'.repeat(64), kind: 'reply', text: 'My old reply', createdAt: 1750000000000 };
const reaction = { token: 'b'.repeat(64), kind: 'reaction', reaction: 'gg' };
const duplicate = { ...reaction, token: 'c'.repeat(64) };

function setup(t, overrides = {}) {
  const events = new Map();
  const doc = {
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: name => events.delete(name),
    createElement(tag) {
      return { tag, ownerDocument: doc, textContent: '', children: [],
        append(...items) { for (const child of items) { child.parent = this; this.children.push(child); } },
        replaceChildren(...items) { this.children = []; this.append(...items); },
        remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
        focus() { doc.activeElement = this; }, setAttribute(key, value) { this[key] = value; },
        addEventListener(key, fn) { this[key] = fn; },
        tree() { return [this, ...this.children.flatMap(row => row.tree())]; },
        contains(el) { return this.tree().includes(el); },
      };
    },
  };
  doc.defaultView = { crypto: { randomUUID: () => 'request_001' },
    addEventListener: doc.addEventListener, removeEventListener: doc.removeEventListener };
  const root = doc.createElement('main');
  const state = { active: true, closes: 0, backs: 0, retired: 0, reads: [], writes: [], items: [reply, reaction, duplicate] };
  const handle = {
    opened: Promise.resolve({ enabled: true, syntheticOnly: true }),
    isCurrent: () => state.active, close() { state.closes++; }, hasUncertain: () => false,
    async myResponses({ offset }) {
      state.reads.push(offset);
      return { items: state.items.slice(offset, offset + 20), hasMore: state.items.length > offset + 20 };
    },
    async withdrawResponse(input) {
      state.writes.push(input);
      state.items = state.items.filter(item => item.token !== input.token);
      return { saved: true };
    },
    ...overrides,
  };
  const view = mountMyResponses({ root, handle, isCurrent: () => true,
    onBack: () => state.backs++, onUnavailable: () => state.retired++ });
  t.after(view.close);
  const button = (name, i = 0) => root.tree().filter(item => item.tag === 'button' && item.textContent === name)[i];
  return { view, root, doc, handle, events, state, button, text: () => root.tree().map(item => item.textContent).join(' ') };
}

test('my responses review only personal content and let the owner cancel or go Back without a write', async t => {
  const f = setup(t);
  await f.view.ready;
  assert.match(f.text(), /My old reply/);
  assert.ok(f.text().includes(new Date(reply.createdAt).toLocaleString()));
  assert.match(f.text(), /Original posts and authors aren’t shown/);
  assert.doesNotMatch(f.text(), /aaaaaaa|bbbbbbb|ccccccc/);
  assert.equal(f.root.tree().some(item => item.tag === 'a'), false);
  f.button('Review removal').click();
  assert.match(f.text(), /replies beneath it will also be hidden/);
  assert.doesNotMatch(f.text(), /Good game/);
  const stale = f.button('Remove my reply');
  f.button('Cancel').click();
  stale.click();
  assert.equal(f.doc.activeElement, f.button('Review removal'));
  f.button('Review removal', 1).click();
  assert.equal(f.view.back(), true);
  assert.equal(f.state.backs, 0);
  assert.equal(f.view.back(), true);
  assert.equal(f.state.backs, 1);
  assert.deepEqual(f.state.writes, []);
});

test('identical reactions are numbered for this page and only the reviewed token is withdrawn', async t => {
  const f = setup(t);
  await f.view.ready;
  f.button('Review removal', 2).click();
  assert.match(f.text(), /Item 3 Reaction · Good game/);
  assert.match(f.text(), /specific post/);
  assert.doesNotMatch(f.text(), /My old reply|Item 2/);
  const remove = f.button('Remove my reaction');
  remove.click(); remove.click();
  await settle();
  assert.deepEqual(f.state.writes, [{ token: duplicate.token, requestId: 'request_001' }]);
  assert.deepEqual(f.state.reads, [0, 0]);
  assert.match(f.text(), /Reaction removed/);
  assert.deepEqual(f.state.items, [reply, reaction]);
});

test('my responses use bounded pages and clear stale content on refresh and failures', async t => {
  const f = setup(t);
  f.state.items = Array.from({ length: 21 }, (_, i) => ({ ...reply, token: i.toString(16).padStart(64, '0'), text: 'Reply #' + (i + 1) }));
  await f.view.ready;
  const next = f.button('Next page');
  next.click(); next.click(); await settle();
  assert.match(f.text(), /Reply #21/);
  assert.doesNotMatch(f.text(), /Reply #20/);
  f.button('Previous page').click(); await settle();
  f.button('Next page').click(); await settle();
  f.button('Refresh').click(); await settle();
  assert.deepEqual(f.state.reads, [0, 20, 0, 20, 0]);
  f.handle.myResponses = async () => { throw Error('Sensitive details'); };
  f.button('Refresh').click(); await settle();
  assert.doesNotMatch(f.text(), /Reply #|Sensitive details/);
  f.handle.myResponses = async () => ({ items: [], hasMore: false });
  f.button('Refresh').click(); await settle();
  assert.match(f.text(), /No replies or reactions/);
});

test('uncertain withdrawal retries the exact operation and blocks dismissal only while writing', async t => {
  const gate = Promise.withResolvers();
  let writes = 0, retries = 0;
  const f = setup(t, {
    async withdrawResponse(input) { writes++; assert.equal(input.token, reply.token); return gate.promise; },
    hasUncertain: () => true,
    async retry() { retries++; f.state.items = []; return { saved: true }; },
  });
  await f.view.ready;
  f.button('Review removal').click(); f.button('Remove my reply').click();
  assert.equal(f.view.canClose(), false);
  f.view.back();
  assert.equal(f.state.backs, 0);
  assert.doesNotMatch(f.text(), /My old reply/);
  gate.reject(new Error()); await settle();
  assert.equal(f.view.canClose(), true);
  const retry = f.button('Retry same removal');
  retry.click(); retry.click(); await settle();
  assert.equal(writes, 1);
  assert.equal(retries, 1);
  assert.match(f.text(), /Reply removed/);
});

test('withdrawal conflicts require fresh review and retired or hidden screens ignore held reads', async t => {
  const f = setup(t, { async withdrawResponse() { throw Object.assign(Error(), { code: 'COMMUNITY_SOCIAL_CONFLICT' }); } });
  await f.view.ready;
  f.button('Review removal').click(); f.button('Remove my reply').click(); await settle();
  assert.match(f.text(), /changed or is already gone/);
  assert.equal(f.button('Retry same removal'), undefined);
  f.button('Refresh').click(); await settle();
  f.state.active = false;
  f.button('Review removal').click();
  assert.equal(f.text(), '');
  assert.equal(f.state.retired, 1);
  for (const event of ['pagehide', 'visibilitychange']) {
    const gate = Promise.withResolvers(), held = setup(t, { myResponses: () => gate.promise });
    await settle();
    held.doc.hidden = true;
    held.events.get(event)();
    gate.resolve({ items: [reply], hasMore: false });
    await held.view.ready;
    assert.equal(held.text(), '');
    assert.equal(held.state.closes, 1);
    assert.equal(held.state.retired, 1);
    assert.equal(held.events.size, 0);
  }
});
