import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPersonalDiscussion } from './community-personal-discussion.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const source = { authorRef: 'a'.repeat(64), postId: 'personal_post_' + 'b'.repeat(64) };
const post = { ...source, text: 'Friday games?', author: 'Player abc12345', audience: 'friends', mine: false, createdAt: 42 };
const parent = { text: 'Bring decks', replyId: 'c'.repeat(64), author: 'Player deadbeef', mine: false, createdAt: 51 };
const child = { text: '<img>fine', replyId: 'd'.repeat(64), parentId: parent.replyId, author: 'You', mine: true, createdAt: 52 };

function fixture(openReport, focusReplyId) {
  const doc = { defaultView: { crypto: { randomUUID: () => 'request_test' } }, createElement(tag) {
    const events = {};
    return { tag, ownerDocument: doc, children: [], textContent: '',
      append(...children) { children.forEach(child => { child.parent = this; this.children.push(child); }); },
      replaceChildren(...children) { this.children = []; this.append(...children); },
      remove() { this.parent.children = this.parent.children.filter(el => el !== this); },
      addEventListener(name, callback) { events[name] = callback; },
      fire(name = 'click') { events[name]({ preventDefault() {} }); },
      focus() { doc.focus = this; }, setAttribute(name, value) { this[name] = value; },
      tree() { return [this, ...this.children.flatMap(el => el.tree())]; },
      contains(el) { return this.tree().includes(el); },
      text() { return this.tree().map(el => el.textContent).join(' '); },
      get(name) { return this.tree().find(el => el.tag === name); },
      button(text) { return this.tree().find(el => el.tag === 'button' && el.textContent === text); },
    };
  } };
  const root = doc.createElement('div');
  const state = { back: 0, unavailable: 0, writes: [], watches: [], retries: 0, current: true,
    snapshot: { post, replies: [parent, child], likes: 1, liked: false } };
  const handle = {
    opened: Promise.resolve(true), isCurrent: () => state.current, hasUncertain: () => !!state.pending,
    close() { state.closed = true; },
    async thread(target, watch) { assert.deepEqual(target, source); state.watches.push(watch); return state.snapshot; },
    async discuss(body) { assert.equal(state.watches.at(-1).signal.aborted, true); state.writes.push(body); },
    async retry() { state.pending = false; state.retries++; },
  };
  const view = mountPersonalDiscussion({ root, source, handle, openReport, focusReplyId, onBack: () => state.back++, onUnavailable: () => state.unavailable++ });
  function type(text) { const field = root.get('textarea'); field.value = text; field.oninput(); }
  const send = () => root.get('form').fire('submit');
  return { view, root, handle, state, type, send };
}

test('a personal discussion shows the audience, groups replies and allows deletion only of your own text', async () => {
  const { view, root, state, type, send } = fixture();
  await view.ready;
  assert.match(root.text(), /Friday games.*Friends.*Bring decks.*Reply to Player deadbeef.*<img>fine/);
  assert.equal(root.get('img'), undefined);
  assert.equal(root.tree().filter(el => el.textContent === 'Delete reply').length, 1);
  assert.equal(root.tree().filter(el => el.textContent === 'Reply').length, 1);
  root.button('Reply').fire();
  type('  See you there  ');
  assert.equal(view.canClose(), false);
  view.back();
  assert.equal(state.back, 0);
  send();
  await settle();
  assert.deepEqual(state.writes, [{ ...source, action: 'reply', parentId: parent.replyId, text: 'See you there', requestId: 'request_test' }]);
  root.button('Delete reply').fire();
  const stale = root.button('Confirm delete');
  root.button('Cancel').fire(); stale.fire();
  assert.equal(state.writes.length, 1);
  root.button('Delete reply').fire();
  root.button('Confirm delete').fire();
  await settle();
  assert.deepEqual(state.writes[1], { ...source, action: 'remove', replyId: child.replyId, requestId: 'request_test' });
  view.back();
  assert.equal(state.back, 1);
  view.close();
  assert.ok(state.closed && state.watches.at(-1).signal.aborted);
  assert.equal(root.text(), '');
});

test('retirement immediately clears private content, stops stale actions and never retargets an orphaned draft', async () => {
  const { view, root, state, type, send } = fixture();
  await view.ready;
  root.button('Reply').fire();
  type('Unsent');
  const old = state.watches[0], like = root.button('Like'), submit = send.bind(null), form = root.get('form');
  old.retire();
  assert.doesNotMatch(root.text(), /Friday|deadbeef|Bring decks|<img>/);
  assert.equal(root.get('textarea'), undefined);
  like.fire(); form.fire('submit');
  assert.equal(state.writes.length, 0);
  state.snapshot.replies = [];
  root.button('Refresh discussion').fire();
  await settle();
  old.retire();
  assert.match(root.text(), /no longer available/);
  assert.equal(root.get('form'), undefined);
  root.button('Discard reply').fire();
  type('New');
  submit();
  await settle();
  assert.equal(state.writes[0].parentId, undefined);
});

test('a lost reaction acknowledgment only allows exact retry, and refresh replaces stale counts', async () => {
  const { view, root, handle, state } = fixture();
  await view.ready;
  handle.discuss = async input => {
    state.pending = true; state.writes.push(input); throw new Error('Unknown');
  };
  const first = root.button('Like');
  first.fire(); first.fire();
  await settle();
  assert.equal(view.canClose(), false);
  assert.equal(root.button('Like'), undefined);
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].action, 'like');
  state.snapshot.liked = true;
  state.snapshot.likes = 2;
  root.button('Retry same action').fire();
  await settle();
  assert.match(root.text(), /Unlike 2 likes/);
  assert.equal(state.retries, 1);
  assert.equal(view.canClose(), true);
});

test('late reads and changes cannot restore a retired screen or cross accounts', async () => {
  const { view, root, handle, state } = fixture();
  await view.ready;
  const gate = Promise.withResolvers();
  handle.thread = async (_, watch) => { state.watches.push(watch); return gate.promise; };
  root.button('Refresh discussion').fire();
  await settle();
  state.watches.at(-1).retire();
  gate.resolve(state.snapshot);
  await settle();
  assert.doesNotMatch(root.text(), /Friday/);
  state.current = false;
  view.back();
  assert.equal(state.unavailable, 1);
  assert.equal(root.text(), '');
});

test('a report stays bound to another player’s public item and closes on source retirement', async () => {
  let screen, closes = 0;
  const { view, root, state } = fixture(options => {
    screen = options;
    return { close() { closes++; }, back: options.onBack, canClose: () => true };
  });
  await view.ready;
  assert.equal(root.button('Report post'), undefined);
  assert.equal(root.button('Report reply'), undefined);
  state.snapshot.post = { ...post, audience: 'public' };
  root.button('Refresh discussion').fire();
  await settle();
  assert.equal(root.tree().filter(el => el.textContent === 'Report reply').length, 1);
  root.button('Report reply').fire();
  assert.equal(screen.reply.replyId, parent.replyId);
  assert.equal(screen.isCurrent(), true);
  view.back();
  await settle();
  assert.equal(closes, 1);
  root.button('Report post').fire();
  assert.equal(screen.reply, undefined);
  state.watches.at(-1).retire();
  assert.equal(screen.isCurrent(), false);
  assert.equal(closes, 2);
  assert.doesNotMatch(root.text(), /Friday games|Bring decks/);
  view.close();
});

for (const audience of ['friends', 'public']) test(audience + ' discussion confirms a block of one post or reply author and retires its watch', async () => {
  for (const row of [post, parent]) {
    const { view, root, handle, state } = fixture(() => {});
    state.snapshot.post = { ...post, audience };
    handle.block = async body => {
      assert.equal(state.watches.at(-1).signal.aborted, true);
      state.writes.push(body);
    };
    await view.ready;
    const controls = root.tree().filter(el => el.textContent === 'Block player');
    assert.equal(controls.length, 2);
    assert.equal(!!root.button('Report post'), audience === 'public');
    controls.find(el => el['aria-label'] === 'Block ' + row.author).fire();
    assert.match(root.text(), /shared Pods.*same table/);
    assert.ok(root.text().includes('Block ' + row.author + '?'));
    assert.deepEqual(state.writes, []);
    const confirm = root.button('Confirm block');
    confirm.fire(); confirm.fire();
    await settle();
    assert.deepEqual(state.writes, [{ ...source, ...(row === parent ? { replyId: row.replyId } : {}) }]);
    assert.match(root.text(), /Player blocked/);
    assert.doesNotMatch(root.text(), /Friday games|Bring decks|abc12345|deadbeef/);
    assert.equal(state.watches.length, 1);
    root.button('Back to feed').fire();
    assert.equal(state.back, 1);
    view.close();
  }
});

test('cancel preserves a draft, while retirement or an account change removes a block confirmation', async () => {
  const { view, root, state, type } = fixture();
  await view.ready;
  type('Keep draft');
  root.button('Block player').fire();
  assert.match(root.text(), /discard your unsent reply/);
  const canceled = root.button('Confirm block');
  root.button('Cancel').fire();
  await settle();
  canceled.fire();
  assert.equal(root.get('textarea').value, 'Keep draft');
  root.button('Block player').fire();
  const stale = root.button('Confirm block');
  state.watches.at(-1).retire();
  stale.fire();
  assert.doesNotMatch(root.text(), /abc12345|deadbeef|Confirm block/);
  root.button('Refresh discussion').fire();
  await settle();
  root.button('Block player').fire();
  state.current = false;
  root.button('Confirm block').fire();
  assert.equal(state.unavailable, 1);
  assert.equal(root.text(), '');
  assert.deepEqual(state.writes, []);
});

test('lost block receipt never restores private text or offers a duplicate block, even in a nested reply', async () => {
  const { view, root, state, handle } = fixture();
  state.snapshot.post = { ...post, mine: true, author: 'You' };
  state.snapshot.replies = [{ ...parent, mine: true, author: 'You' }, { ...child, mine: false, author: 'Player 12345678' }];
  handle.block = async body => { state.writes.push(body); state.pending = true; throw new Error('private error'); };
  await view.ready;
  assert.equal(root.tree().filter(el => el.textContent === 'Block player').length, 1);
  root.button('Block player').fire(); root.button('Confirm block').fire();
  await settle();
  assert.deepEqual(state.writes, [{ ...source, replyId: child.replyId }]);
  assert.equal(view.canClose(), true);
  assert.match(root.text(), /Blocked players and game hosts/);
  assert.doesNotMatch(root.text(), /Retry|private error|Friday games|12345678/);
  assert.equal(state.retries, 0);
  view.close();
});

test('more reactions switch one choice, show grouped counts and preserve an unsent reply', async () => {
  const { root, view, type, state } = fixture();
  await view.ready;
  type('Keep this draft');
  assert.equal(root.get('summary').textContent, 'More reactions');
  const old = root.button('Nice ramp');
  state.snapshot = { ...state.snapshot, likes: 3, liked: true, reactions: { mana: 1, combo: 0, gg: 1 }, reaction: 'mana' };
  old.fire(); await settle();
  assert.match(root.text(), /Remove reaction 3 reactions/);
  assert.match(root.text(), /Your reaction · Nice ramp/);
  assert.match(root.text(), /Like 1 · Nice ramp 1 · Good game 1/);
  assert.ok(root.button('Nice ramp').disabled);
  old.fire();
  root.button('Nice ramp').fire();
  for (const label of ['Great combo', 'Good game', 'Switch to Like', 'Remove reaction']) {
    root.button(label).fire(); await settle();
    assert.equal(root.get('textarea').value, 'Keep this draft');
  }
  assert.deepEqual(state.writes, ['mana', 'combo', 'gg', 'like', null].map(reaction => ({
    ...source, requestId: 'request_test', ...(reaction ? { action: 'react', reaction } : { action: 'unlike' }),
  })));
  view.close();
});

test('mentions require explicit consent on each reply and reset when changing target', async () => {
  const { view, root, state, type, send } = fixture();
  await view.ready;
  const toggle = root.get('input');
  assert.equal(toggle.checked, false);
  assert.match(root.text(), /same audience.*friends.*enabled mentions/);
  type('Hello');
  toggle.checked = true; toggle.fire('change');
  send(); await settle();
  assert.deepEqual(state.writes, [{ ...source, action: 'reply', text: 'Hello', mentionAuthor: true, requestId: 'request_test' }]);
  assert.equal(root.get('input').checked, false);
  toggle.fire('change');
  type('Again');
  send(); await settle();
  assert.equal(Object.hasOwn(state.writes[1], 'mentionAuthor'), false);
  root.get('input').checked = true; root.get('input').fire('change');
  root.button('Reply').fire();
  assert.equal(root.get('input').checked, false);
  type('Nested');
  send(); await settle();
  assert.equal(state.writes[2].parentId, parent.replyId);
  assert.equal(Object.hasOwn(state.writes[2], 'mentionAuthor'), false);
  view.close();
});

test('own posts cannot mention themselves and selected current reply receives focus without changing the thread source', async () => {
  const { view, root, state, type, send } = fixture(undefined, parent.replyId);
  state.snapshot.post = { ...post, mine: true, author: 'You' };
  await view.ready;
  assert.equal(root.get('input'), undefined);
  const focus = root.ownerDocument.focus;
  assert.equal(focus['aria-current'], 'true');
  assert.match(focus.text(), /Bring decks.*Selected reply/);
  assert.equal(focus.tabIndex, -1);
  root.button('Reply').fire();
  assert.equal(root.get('input').checked, false);
  type('Own response'); send(); await settle();
  assert.equal(Object.hasOwn(state.writes[0], 'mentionAuthor'), false);
  assert.equal(Object.hasOwn(state.writes[0], 'mentionParent'), false);
  assert.equal(root.get('mark'), undefined);
  view.close();
});

test('a stale mention target never selects a different reply', async () => {
  const { view, root } = fixture(undefined, 'f'.repeat(64));
  await view.ready;
  assert.match(root.text(), /selected reply is no longer available/);
  assert.equal(root.get('mark'), undefined);
  assert.equal(root.ownerDocument.focus, undefined);
  view.close();
});

test('on someone else’s post a nested reply can explicitly mention only the original post author', async () => {
  const { view, root, state, type, send } = fixture();
  await view.ready;
  root.button('Reply').fire();
  assert.match(root.text(), /Reply to Player deadbeef.*Mention the post author · Player abc12345.*Only the original post author.*enabled mentions/);
  type('Nested');
  const toggle = root.get('input');
  assert.equal(toggle.checked, false);
  toggle.checked = true; toggle.fire('change');
  send(); await settle();
  assert.deepEqual(state.writes, [{ ...source, action: 'reply', parentId: parent.replyId, text: 'Nested',
    mentionAuthor: true, requestId: 'request_test' }]);
  assert.equal(root.get('input').checked, false);
  view.close();
});

test('a post owner can explicitly mention another person’s top-level reply author only', async () => {
  const { view, root, state, type, send } = fixture();
  state.snapshot.post = { ...post, mine: true, author: 'You', audience: 'public' };
  state.snapshot.replies.push({ ...parent, mine: true, author: 'You', replyId: 'e'.repeat(64) });
  await view.ready;
  const targets = root.tree().filter(el => el.tag === 'button' && el.textContent === 'Reply');
  assert.equal(targets.length, 2);
  targets[1].fire();
  assert.equal(root.get('input'), undefined);
  targets[0].fire();
  assert.match(root.text(), /same audience.*Mention the reply author · Player deadbeef.*friends.*enabled mentions/);
  assert.doesNotMatch(root.text(), /Mention the post author/);
  const toggle = root.get('input');
  assert.equal(toggle.checked, false);
  toggle.checked = true; toggle.fire('change');
  type('Thank you');
  send(); await settle();
  assert.deepEqual(state.writes, [{ ...source, action: 'reply', parentId: parent.replyId, text: 'Thank you',
    mentionParent: true, requestId: 'request_test' }]);
  assert.equal(root.get('input'), undefined);
  view.close();
});

test('reply author mentions reset on switching comments, clearing text and restoring an interrupted draft', async () => {
  const { view, root, state, type, send } = fixture();
  state.snapshot.post = { ...post, mine: true, author: 'You' };
  const other = { ...parent, author: 'Player abcdef01', replyId: 'e'.repeat(64) };
  state.snapshot.replies.push(other);
  await view.ready;
  const targets = root.tree().filter(el => el.tag === 'button' && el.textContent === 'Reply');
  targets[0].fire();
  const old = root.get('input');
  old.checked = true; old.fire('change');
  targets[1].fire();
  old.fire('change');
  const toggle = root.get('input');
  assert.equal(toggle.checked, false);
  assert.match(root.text(), /Mention the reply author · Player abcdef01/);
  type('Old');
  toggle.checked = true; toggle.fire('change');
  type(' ');
  assert.equal(toggle.checked, false);
  type('Restored');
  toggle.checked = true; toggle.fire('change');
  const stale = root.get('form');
  state.watches.at(-1).retire();
  root.button('Refresh discussion').fire(); await settle();
  stale.fire('submit');
  assert.equal(root.get('input').checked, false);
  send(); await settle();
  assert.deepEqual(state.writes, [{ ...source, action: 'reply', parentId: other.replyId, text: 'Restored', requestId: 'request_test' }]);
  view.close();
});

test('cleared or restored nested drafts never carry forward mention consent', async () => {
  const { view, root, state, type, send } = fixture();
  await view.ready;
  root.button('Reply').fire();
  type('Old');
  const toggle = root.get('input'), stale = root.get('form');
  toggle.checked = true; toggle.fire('change');
  type(' ');
  assert.equal(toggle.checked, false);
  type('Restored');
  toggle.checked = true; toggle.fire('change');
  state.watches.at(-1).retire();
  root.button('Refresh discussion').fire(); await settle();
  toggle.fire('change');
  stale.fire('submit');
  assert.equal(root.get('textarea').value, 'Restored');
  assert.equal(root.get('input').checked, false);
  send(); await settle();
  assert.deepEqual(state.writes, [{ ...source, action: 'reply', parentId: parent.replyId, text: 'Restored', requestId: 'request_test' }]);
  view.close();
});
