import assert from 'node:assert/strict';
import test from 'node:test';
import { mountCommunitySocial, renderPersonalPost } from './community-social-view.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let serial = 0;
  const doc = { defaultView: { crypto: { randomUUID: () => 'request_' + ++serial } },
    createElement(tag) {
      const events = {};
      return { tag, ownerDocument: doc, children: [], value: '', textContent: '', focus() {}, setAttribute() {},
        append(...nodes) { for (const child of nodes) { this.children.push(child); child.parent = this; } },
        replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
        remove() { this.parent.children = this.parent.children.filter(n => n !== this); },
        addEventListener(name, fn) { events[name] = fn; }, fire(name = 'click') { events[name]({ preventDefault() {} }); },
        tree() { return [this, ...this.children.flatMap(child => child.tree())]; },
        contains(node) { return this.tree().includes(node); },
        byTag(name) { return this.tree().find(el => el.tag === name); },
        button(text) { return this.tree().find(el => el.tag === 'button' && el.textContent === text); },
        text() { return this.tree().map(el => el.textContent).join(' '); },
      };
    } };
  const root = doc.createElement('main');
  const state = { current: true, changes: 0, back: 0, writes: [], watches: [], rows: [] };
  const handle = { opened: Promise.resolve({ enabled: true }), close() { state.closed = true; },
    isCurrent: () => state.current && !state.closed, hasUncertain: () => !!state.unknown,
    async list(watch) { state.watches.push(watch); return { friendships: state.rows }; },
    async change(input) { assert.equal(state.watches.at(-1).signal.aborted, true); state.writes.push(input); },
    async publish(input) { state.writes.push(input); if (state.unknown) throw new Error('Check again'); },
    async remove(input) { state.writes.push(input); },
    async retry() { state.retried = true; },
  };
  const options = { root, handle, onChange: () => state.changes++, onBack: () => state.back++ };
  return { root, state, handle, options, async open(mode = 'compose') {
    const view = mountCommunitySocial({ ...options, mode });
    await view.ready; return view;
  } };
}

for (const audience of ['friends', 'only-me', 'public']) test('post audience ' + audience + ' starts Friends and requires an explicit public confirmation', async () => {
  const f = fixture(), { root, state } = f;
  const view = await f.open();
  const field = root.byTag('textarea'), select = root.byTag('select'), form = root.byTag('form');
  assert.equal(select.value, 'friends');
  assert.equal(root.button('Post').disabled, true);
  field.value = ' <script>draft</script> '; field.fire('input');
  select.value = audience; select.fire('change');
  form.fire('submit');
  if (audience === 'public') {
    assert.deepEqual(state.writes, []);
    assert.match(root.text(), /outside your friends/);
    const retired = root.button('Post publicly');
    root.button('Keep editing').fire();
    retired.fire();
    assert.equal(root.byTag('textarea').value, field.value);
    assert.deepEqual(state.writes, []);
    root.byTag('form').fire('submit');
    root.button('Post publicly').fire();
  }
  form.fire('submit');
  await settle();
  assert.equal(state.changes, 1);
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].audience, audience);
  assert.equal(state.writes[0].text, field.value.trim());
  view.close();
  assert.equal(root.text(), '');
});

test('a lost publish acknowledgement can only retry the frozen action', async () => {
  const f = fixture(), { root, state } = f;
  const view = await f.open();
  state.unknown = true;
  root.byTag('textarea').value = 'Friday?';
  root.byTag('form').fire('submit');
  await settle();
  assert.equal(view.canClose(), false);
  root.button('Retry same action').fire();
  await settle();
  assert.equal(state.retried, true);
  assert.equal(state.writes.length, 1);
  assert.equal(state.changes, 1);
  assert.equal(view.canClose(), true);
});

test('friends are separate from matches, act on the exact revision, and clear on retirement before stale taps', async () => {
  const f = fixture(), { root, state } = f;
  state.rows = ['incoming', 'outgoing', 'friends'].map((status, index) => ({
    status, revision: index + 1, friendId: String(index).repeat(64), displayName: 'PRIVATE ' + index,
  }));
  const view = await f.open('friends');
  assert.match(root.text(), /match is separate/);
  for (const [label, action, revision] of [['Accept', 'accept', 1], ['Decline', 'decline', 1], ['Cancel request', 'cancel', 2], ['Remove friend', 'unfriend', 3]]) {
    root.button(label).fire();
    if (action === 'unfriend') { assert.match(root.text(), /Remove PRIVATE 2/); root.button('Remove friend').fire(); }
    await settle();
    assert.equal(state.writes.at(-1).action, action);
    assert.equal(state.writes.at(-1).revision, revision);
  }
  const stale = root.button('Accept');
  root.button('Remove friend').fire();
  const confirm = root.button('Remove friend');
  state.watches.at(-1).retire();
  assert.doesNotMatch(root.text(), /PRIVATE/);
  stale.fire(); confirm.fire();
  assert.equal(state.writes.length, 4);
  root.button('Refresh friends').fire();
  await settle();
  state.watches.at(-2).retire();
  assert.match(root.text(), /PRIVATE/);
  view.close();
  assert.equal(state.watches.at(-1).signal.aborted, true);
  assert.doesNotMatch(root.text(), /PRIVATE/);
});

test('a new login cannot submit an earlier draft and a late list cannot restore a closed surface', async () => {
  const f = fixture();
  await f.open();
  f.root.byTag('textarea').value = 'Private draft';
  f.state.current = false;
  f.root.byTag('form').fire('submit');
  assert.deepEqual(f.state.writes, []);
  const g = fixture(), gate = Promise.withResolvers();
  g.handle.list = () => gate.promise;
  const view = mountCommunitySocial({ ...g.options, mode: 'friends' });
  await settle();
  view.close();
  gate.resolve({ friendships: [{ status: 'friends', displayName: 'PRIVATE' }] });
  await view.ready;
  assert.equal(g.root.text(), '');
});

test('personal cards render plain text and only the author can confirm deletion', async () => {
  const { root, state, options } = fixture();
  const entry = { postId: 'post', text: '<script>plain text</script>', mine: false, author: 'Alex', audience: 'friends', createdAt: 10 };
  const foreign = renderPersonalPost({ ...options, entry });
  assert.match(foreign.text(), /<script>plain text/);
  assert.equal(foreign.button('Delete post'), undefined);
  const own = renderPersonalPost({ ...options, entry: { ...entry, mine: true }, onBeforeRemove: () => state.before = true });
  own.button('Delete post').fire();
  const stale = own.button('Confirm delete');
  own.button('Cancel').fire(); stale.fire();
  assert.equal(state.writes.length, 0);
  own.button('Delete post').fire(); own.button('Confirm delete').fire();
  await settle();
  assert.equal(state.before, true);
  assert.deepEqual(state.writes, [{ postId: 'post' }]);
  assert.equal(root.contains(own), false);
  assert.equal(root.contains(foreign), true);
});
