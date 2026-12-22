import assert from 'node:assert/strict';
import test from 'node:test';
import { mountCommunitySocial, renderPersonalPost } from './community-social-view.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  let serial = 0;
  const doc = { defaultView: { crypto: { randomUUID: () => 'request_' + ++serial } },
    createElement(tag) {
      const events = {};
      return { tag, ownerDocument: doc, children: [], value: '', textContent: '', focus() {}, setAttribute(name, value) { this[name] = value; },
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
  assert.equal(Object.hasOwn(state.writes[0], 'topic'), false);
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

const publicPost = { postId: 'post', authorRef: 'a'.repeat(64), text: 'Hello!', mine: false, author: 'Basil', audience: 'public', createdAt: 10 };
test('Follow appears only on public posts by other players, alongside the audience and author', async () => {
  const { options } = fixture();
  for (const patch of [{ mine: true }, { audience: 'friends', friend: true }, { mine: true, audience: 'only-me' }]) {
    const card = renderPersonalPost({ ...options, entry: { ...publicPost, ...patch } });
    assert.equal(card.button('Follow'), undefined);
    assert.equal(card.button('Unfollow'), undefined);
  }
  for (const following of [false, true]) {
    const { options, state, handle } = fixture();
    handle.follow = async input => { assert.equal(state.started, true); state.writes.push(input); };
    const card = renderPersonalPost({ ...options, entry: { ...publicPost, following }, onBeforeRemove: () => state.started = true });
    assert.match(card.text(), /Basil Public/);
    assert.doesNotMatch(card.text(), /aaaaaa/);
    const toggle = card.button(following ? 'Unfollow' : 'Follow');
    toggle.fire(); toggle.fire();
    await settle();
    assert.deepEqual(state.writes, [{ action: following ? 'unfollow' : 'follow', authorRef: publicPost.authorRef,
      ...(following ? {} : { postId: 'post' }), requestId: 'request_1' }]);
    assert.equal(state.changes, 1);
  }
});

test('following is private and separate, clears stale names and actions, and aborts its watch before unfollow', async () => {
  const f = fixture(), { root, state, handle } = f;
  const { author, authorRef } = publicPost;
  state.rows = [{ author, authorRef }];
  handle.following = async watch => { state.watches.push(watch); return { following: state.rows }; };
  handle.follow = async input => {
    assert.equal(state.watches.at(-1).signal.aborted, true);
    state.writes.push(input);
    state.rows = [];
  };
  const view = await f.open('following');
  assert.match(root.text(), /Only you can see.*does not make you friends or give messaging access.*Basil/);
  const stale = root.button('Unfollow');
  state.watches[0].retire();
  stale.fire();
  assert.doesNotMatch(root.text(), /Basil/);
  assert.deepEqual(state.writes, []);
  root.button('Refresh following').fire();
  await settle();
  state.watches[0].retire();
  root.button('Unfollow').fire();
  await settle();
  assert.deepEqual(state.writes, [{ action: 'unfollow', authorRef, requestId: 'request_1' }]);
  assert.match(root.text(), /not following anyone/);
  view.close();
  assert.equal(state.watches.at(-1).signal.aborted, true);
});

test('retirement during a follow suppresses late completion and stale taps', async () => {
  const { options, state, handle, root } = fixture();
  const gate = Promise.withResolvers();
  handle.follow = input => { state.writes.push(input); return gate.promise; };
  const first = renderPersonalPost({ ...options, entry: publicPost });
  const second = renderPersonalPost({ ...options, entry: publicPost });
  first.button('Follow').fire();
  root.replaceChildren();
  second.button('Follow').fire();
  gate.resolve();
  await settle();
  assert.equal(state.writes.length, 1);
  assert.equal(state.changes, 0);
  assert.equal(root.text(), '');
});

test('only the card with a lost follow acknowledgement can retry the original action', async () => {
  const { options, state, handle } = fixture();
  handle.follow = async input => {
    if (state.unknown) throw Object.assign(new Error('Busy'), { code: 'COMMUNITY_SOCIAL_BUSY' });
    state.unknown = true;
    state.writes.push(input);
    throw Object.assign(new Error('Check again'), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  };
  const first = renderPersonalPost({ ...options, entry: publicPost });
  const second = renderPersonalPost({ ...options, entry: { ...publicPost, author: 'Rowan', authorRef: 'b'.repeat(64) } });
  first.button('Follow').fire();
  await settle();
  second.button('Follow').fire();
  await settle();
  assert.equal(second.button('Retry same action'), undefined);
  first.button('Retry same action').fire();
  await settle();
  assert.equal(state.retried, true);
  assert.equal(state.writes.length, 1);
  assert.equal(state.changes, 1);
});

test('Save and Unsave send only references on every personal card, including private posts by the owner', async () => {
  for (const patch of [{ mine: true, audience: 'only-me' }, { friend: true, audience: 'friends' }, { following: true, saved: true }]) {
    const { options, state, handle, root } = fixture();
    const events = [];
    handle.save = async input => { events.push('request'); state.writes.push(input); };
    const card = renderPersonalPost({ ...options, entry: { ...publicPost, ...patch },
      onBeforeRemove: () => { events.push('start'); return () => events.push('settled'); },
      onChange: () => events.push('refresh') });
    const toggle = card.button(patch.saved ? 'Unsave' : 'Save');
    toggle.fire(); toggle.fire();
    await settle();
    assert.deepEqual(state.writes, [{ action: patch.saved ? 'unsave' : 'save', authorRef: publicPost.authorRef,
      postId: publicPost.postId, requestId: 'request_1' }]);
    assert.deepEqual(events, ['start', 'request', 'settled', 'refresh']);
    assert.equal(root.contains(card), true);
    assert.match(card.text(), patch.saved ? /Removed from Saved/ : /Saved privately/);
  }
});

test('a pending save and an uncertain save cannot be stolen by another card or refresh too soon', async () => {
  const { options, state, handle } = fixture();
  const gate = Promise.withResolvers(), events = [];
  handle.save = async input => {
    state.writes.push(input);
    await gate.promise;
    state.unknown = true;
    throw Object.assign(new Error('Check again'), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  };
  options.onBeforeRemove = () => { events.push('start'); return () => events.push('settled'); };
  const first = renderPersonalPost({ ...options, entry: { ...publicPost, mine: true } });
  const second = renderPersonalPost({ ...options, entry: { ...publicPost, postId: 'second' } });
  first.button('Save').fire();
  second.button('Save').fire();
  assert.deepEqual(events, ['start']);
  gate.resolve();
  await settle();
  second.button('Save').fire();
  await settle();
  assert.deepEqual(events, ['start', 'settled']);
  assert.equal(second.button('Retry same action'), undefined);
  assert.equal(first.button('Retry delete'), undefined);
  assert.equal(state.changes, 0);
  first.button('Retry same action').fire();
  await settle();
  assert.equal(state.retried, true);
  assert.equal(state.writes.length, 1);
  assert.deepEqual(events, ['start', 'settled', 'start', 'settled']);
  assert.equal(state.changes, 1);
  assert.equal(options.root.contains(first), true);
});

test('a retiring save releases the refresh guard without writing to detached cards', async () => {
  const { options, handle, state, root } = fixture();
  let finished = 0;
  const gate = Promise.withResolvers();
  handle.save = () => gate.promise;
  const first = renderPersonalPost({ ...options, entry: publicPost, onBeforeRemove: () => () => { finished++; } });
  first.button('Save').fire();
  root.replaceChildren();
  gate.resolve();
  await settle();
  assert.equal(finished, 1);
  assert.equal(state.changes, 0);
  assert.equal(root.text(), '');
});

const selects = root => root.tree().filter(el => el.tag === 'select');
test('post types add only the chosen label to manually entered text and show it on the card', async () => {
  const labels = { deck: 'Deck', result: 'Game result', moment: 'Game moment', achievement: 'Achievement',
    game: 'Looking for a game', invitation: 'Invitation', advice: 'Advice', event: 'Event' };
  for (const [key, title] of Object.entries(labels)) {
    const f = fixture(), { root, options, state } = f;
    const view = await f.open();
    const [audience, topic] = selects(root);
    assert.equal(audience.value, 'friends');
    assert.equal(topic.value, '');
    assert.deepEqual(topic.children.map(row => row.value), ['', ...Object.keys(labels)]);
    topic.value = key;
    topic.fire('change');
    assert.equal(root.byTag('textarea').value, '');
    assert.ok(root.tree().some(node => node.tag === 'small' && node.textContent.length > 20));
    assert.equal(view.canClose(), true);
    assert.deepEqual(state.writes, []);
    const field = root.byTag('textarea');
    field.value = '  My words  ';
    field.fire('input');
    root.byTag('form').fire('submit');
    await settle();
    assert.deepEqual(state.writes, [{ topic: key, audience: 'friends', text: 'My words', createRequestId: 'request_1' }]);
    assert.equal(view.canClose(), true);
    const card = renderPersonalPost({ ...options, entry: { ...publicPost, topic: key } });
    assert.ok(card.text().includes('Public · ' + title + ' · '));
  }
});

test('back and close require explicit draft discard and preserve the topic, audience and text while editing', async () => {
  const f = fixture(), { root, state } = f;
  const view = await f.open();
  const [audience, topic] = selects(root);
  audience.value = 'public'; audience.fire('change');
  topic.value = 'deck'; topic.fire('change');
  const field = root.byTag('textarea');
  field.value = '  Draft text  '; field.fire('input');
  assert.match(root.text(), /No deck list is attached/);
  root.byTag('form').fire('submit');
  const stalePost = root.button('Post publicly');
  assert.ok(stalePost);
  view.back();
  assert.equal(root.byTag('textarea').value, field.value);
  assert.deepEqual(selects(root).map(el => el.value), ['public', 'deck']);
  view.back();
  const staleDiscard = root.button('Discard draft');
  assert.ok(staleDiscard);
  root.button('Keep editing').fire();
  stalePost.fire(); staleDiscard.fire();
  assert.equal(state.back, 0);
  assert.equal(view.canClose(), false);
  view.back();
  assert.deepEqual(selects(root).map(el => el.value), ['public', 'deck']);
  assert.equal(root.byTag('textarea').value, field.value);
  root.byTag('form').fire('submit');
  assert.equal(view.canClose(), false);
  root.button('Discard draft').fire();
  assert.equal(view.canClose(), true);
  assert.equal(state.back, 1);
  assert.deepEqual(state.writes, []);
  assert.doesNotMatch(root.text(), /Draft text/);
});

test('switching back to ordinary text omits the topic and a discarded uncertain publish does not prompt twice', async () => {
  const f = fixture(), { root, state } = f;
  const view = await f.open();
  const topic = selects(root)[1];
  topic.value = 'event'; topic.fire('change');
  topic.value = ''; topic.fire('change');
  state.unknown = true;
  root.byTag('textarea').value = 'Draft';
  root.byTag('form').fire('submit');
  await settle();
  assert.equal(Object.hasOwn(state.writes[0], 'topic'), false);
  assert.equal(view.canClose(), false);
  root.button('Leave without checking').fire();
  assert.equal(view.canClose(), true);
  assert.equal(state.back, 1);
});

test('only an accepted friendship opens a message target and retirement removes that action', async () => {
  const f = fixture(), opened = [];
  f.options.onMessage = source => opened.push(source);
  f.state.rows = ['incoming', 'outgoing', 'friends'].map((status, i) => ({
    status, friendId: String(i).repeat(64), displayName: 'Other ' + i, revision: 1,
  }));
  const view = await f.open('friends');
  const buttons = f.root.tree().filter(el => el.tag === 'button' && el.textContent === 'Message');
  assert.equal(buttons.length, 1);
  buttons[0].fire();
  f.state.watches.at(-1).retire();
  buttons[0].fire();
  assert.deepEqual(opened, [{ friendId: '2'.repeat(64) }]);
  view.close();
});

test('Share only opens on public originals, including your own, and honors retired or uncertain views', () => {
  const { options, state } = fixture(), opened = [];
  const render = entry => renderPersonalPost({ ...options, entry, onShare: row => opened.push(row) });
  for (const patch of [{ audience: 'friends' }, { audience: 'only-me', mine: true },
    { sharedFrom: null }, { sharedFrom: { author: 'Kim', authorRef: 'a'.repeat(64), postId: 'original' } }]) {
    assert.equal(render({ ...publicPost, ...patch }).button('Share'), undefined);
  }
  assert.equal(renderPersonalPost({ ...options, entry: publicPost }).button('Share'), undefined);
  for (const mine of [true, false]) {
    const entry = { ...publicPost, mine }, card = render(entry), share = card.button('Share');
    share.fire();
    assert.equal(opened.at(-1), entry);
    state.unknown = true;
    share.fire();
    state.unknown = false;
    state.current = false;
    share.fire();
    state.current = true;
    card.remove();
    share.fire();
  }
  assert.equal(opened.length, 2);
});

test('attributed links open only the referenced original and disappear when access is lost', () => {
  const { options, root } = fixture(), opened = [];
  const render = sharedFrom => renderPersonalPost({ ...options, entry: { ...publicPost, audience: 'friends', sharedFrom },
    onOpenOriginal: row => opened.push(row) });
  const original = { author: '<img> Kim', postId: 'personal_post_' + 'c'.repeat(64), authorRef: 'd'.repeat(64) };
  const article = render(original), link = article.button('Original post by <img> Kim');
  assert.equal(article.byTag('img'), undefined);
  link.fire();
  assert.deepEqual(opened, [original]);
  article.remove();
  render(null);
  link.fire();
  assert.equal(opened.length, 1);
  assert.match(root.text(), /Original unavailable/);
  assert.doesNotMatch(root.text(), /Kim/);
});

for (const audience of ['friends', 'only-me', 'public']) test('link share to ' + audience + ' retains only the chosen reference and requires original commentary', async () => {
  const { root, state, options } = fixture();
  const sharedPostId = 'personal_post_' + 'a'.repeat(64);
  const shareSource = { postId: sharedPostId, author: 'Old author', text: 'Original body' };
  const view = mountCommunitySocial({ ...options, mode: 'compose', shareSource });
  await view.ready;
  shareSource.postId = 'personal_post_' + 'b'.repeat(64);
  assert.doesNotMatch(root.text(), /Old author|Original body/);
  assert.match(root.text(), /link to a public post/);
  assert.equal(root.byTag('textarea').value, '');
  assert.equal(root.byTag('select').value, 'friends');
  root.byTag('textarea').value = '  ';
  root.byTag('form').fire('submit');
  assert.deepEqual(state.writes, []);
  const field = root.byTag('textarea'), [recipient, topic] = selects(root);
  field.value = ' My thoughts '; field.fire('input');
  topic.value = 'advice'; topic.fire('change');
  recipient.value = audience; recipient.fire('change');
  view.back();
  root.button('Keep editing').fire();
  root.byTag('form').fire('submit');
  if (audience === 'public') {
    assert.match(root.text(), /link to the original public post/);
    assert.doesNotMatch(root.text(), /Old author|Original body/);
    assert.deepEqual(state.writes, []);
    root.button('Post publicly').fire();
  }
  await settle();
  assert.deepEqual(state.writes, [{ text: 'My thoughts', topic: 'advice', audience, createRequestId: 'request_1', sharedPostId }]);
  view.close();
});

async function rejectedShare(code, uncertain = false, selected = 'public') {
  const { root, state, handle, options } = fixture();
  const shareSource = { postId: 'personal_post_' + 'c'.repeat(64) };
  const reject = () => { throw Object.assign(new Error('Failed'), { code: 'COMMUNITY_SOCIAL_' + code }); };
  handle.publish = async input => {
    state.writes.push(input);
    if (input.sharedPostId) reject();
  };
  state.unknown = uncertain;
  const view = mountCommunitySocial({ ...options, mode: 'compose', shareSource });
  await view.ready;
  const [audience, topic] = selects(root);
  root.byTag('textarea').value = '  My private note  ';
  topic.value = 'advice';
  audience.value = selected;
  root.byTag('form').fire('submit');
  if (selected === 'public') root.button('Post publicly').fire();
  await settle();
  return { view, root, state, handle, reject };
}

test('a rejected link share can become a standalone Friends draft with a fresh request only on explicit submission', async () => {
  const { view, root, state } = await rejectedShare('CONFLICT');
  assert.match(root.text(), /Couldn’t share this link/);
  const stale = root.button('Keep draft without link');
  view.back();
  root.button('Keep editing').fire();
  stale.fire();
  assert.equal(selects(root)[0].value, 'public');
  const oldForm = root.byTag('form');
  root.button('Keep draft without link').fire();
  oldForm.fire('submit');
  assert.equal(state.writes.length, 1);
  assert.equal(state.changes, 0);
  assert.equal(root.byTag('textarea').value, '  My private note  ');
  assert.deepEqual(selects(root).map(field => field.value), ['friends', 'advice']);
  assert.doesNotMatch(root.text(), /Sharing a link|Keep draft without link/);
  root.byTag('form').fire('submit');
  await settle();
  assert.equal(state.writes.length, 2);
  assert.equal(state.writes[0].createRequestId, 'request_1');
  assert.deepEqual(state.writes[1], { text: 'My private note', audience: 'friends', topic: 'advice', createRequestId: 'request_2' });
  assert.equal(state.changes, 1);
  view.close();
});

test('keeping a draft without its link never broadens Only me to Friends', async () => {
  const { view, root, state } = await rejectedShare('CONFLICT', false, 'only-me');
  root.button('Keep draft without link').fire();
  assert.equal(selects(root)[0].value, 'only-me');
  assert.equal(state.writes.length, 1);
  root.byTag('form').fire('submit');
  await settle();
  assert.deepEqual(state.writes[1], { text: 'My private note', audience: 'only-me', topic: 'advice', createRequestId: 'request_2' });
  view.close();
});

test('uncertain share delivery keeps the frozen retry and warns about an earlier copy after a conflicting retry', async () => {
  const { view, root, state, handle, reject } = await rejectedShare('CONFLICT', true);
  assert.match(root.text(), /Check Mine/);
  assert.equal(root.button('Keep draft without link'), undefined);
  assert.equal(view.canClose(), false);
  assert.match(root.text(), /Check Mine/);
  handle.retry = async () => { state.unknown = false; reject(); };
  root.button('Retry same action').fire();
  await settle();
  assert.equal(state.writes.length, 1);
  assert.match(root.text(), /Check Mine/);
  root.button('Keep draft without link').fire();
  assert.match(root.text(), /Check Mine/);
  view.back();
  assert.doesNotMatch(root.text(), /hasn’t been sent/);
  assert.equal(state.writes.length, 1);
  view.close();
});

test('a post limit or general error keeps the linked draft and offers no link removal', async () => {
  for (const code of ['LIMIT', 'UNAVAILABLE']) {
    const { view, root, state } = await rejectedShare(code);
    if (code === 'LIMIT') assert.match(root.text(), /post limit.*draft.*Mine/);
    assert.equal(root.button('Keep draft without link'), undefined);
    assert.equal(root.byTag('textarea').value, '  My private note  ');
    assert.match(root.text(), /Sharing a link/);
    assert.equal(state.writes.length, 1);
    view.close();
  }
});

test('Invite to chat opens only a current public author confirmation and passes no copied text', () => {
  const { options, state } = fixture(), opened = [];
  const render = patch => renderPersonalPost({ ...options, entry: { ...publicPost, ...patch }, onInvite: row => opened.push(row) });
  for (const patch of [{ mine: true }, { audience: 'friends' }, { sharedFrom: null }]) {
    assert.equal(render(patch).button('Invite to chat'), undefined);
  }
  const card = render({}), invite = card.button('Invite to chat');
  invite.fire();
  state.unknown = true;
  invite.fire();
  state.unknown = false;
  card.remove();
  invite.fire();
  assert.deepEqual(opened, [{ authorRef: publicPost.authorRef, postId: publicPost.postId }]);
});

test('favorite friend controls are local to accepted friends and ignore stale actions', async () => {
  const f = fixture(), { state, options, root } = f, selected = new Set(), writes = [];
  state.rows = ['incoming', 'outgoing', 'friends'].map((status, i) => ({
    status, friendId: String(i).repeat(64), displayName: 'Friend ' + i, revision: 1,
  }));
  const { friendId } = state.rows[2];
  options.friendFavorites = {
    has: id => selected.has(id),
    set(id, enabled) {
      writes.push([id, enabled]);
      if (enabled) selected.add(id);
      else selected.delete(id);
      return true;
    },
  };
  options.onMessage = () => {};
  const view = await f.open('friends');
  assert.match(root.text(), /only in Recommended on this device/);
  assert.ok(root.button('Message') && root.button('Remove friend'));
  const toggles = root.tree().filter(el => el.textContent === '☆ Favorite friend');
  assert.equal(toggles.length, 1);
  const [first] = toggles;
  assert.equal(first['aria-label'], 'Favorite friend Friend 2');
  assert.equal(first['aria-pressed'], 'false');
  first.fire();
  assert.equal(first['aria-pressed'], 'true');
  root.button('Remove friend').fire();
  first.fire();
  root.button('Keep friend').fire();
  const second = root.button('★ Favorite');
  assert.equal(second['aria-pressed'], 'true');
  second.fire();
  assert.equal(second['aria-pressed'], 'false');
  state.current = false;
  second.fire();
  state.current = true;
  state.watches[0].retire();
  second.fire();
  assert.deepEqual(writes, [[friendId, true], [friendId, false]]);
  assert.deepEqual(state.writes, []);
  assert.equal(state.changes, 0);
  view.close();
});

test('favorite storage failures preserve the old button and announce the error until a successful retry', async () => {
  const f = fixture(), attempts = [];
  f.state.rows = [{ friendId: 'b'.repeat(64), displayName: 'Bee', status: 'friends', revision: 2 }];
  f.options.friendFavorites = { has: () => true, set(id, enabled) {
    attempts.push(enabled);
    if (attempts.length === 2) throw Error('Storage unavailable');
    return attempts.length === 3;
  } };
  const view = await f.open('friends');
  const toggle = f.root.button('★ Favorite');
  const error = f.root.tree().find(el => el.role === 'alert');
  for (let attempt = 0; attempt < 2; attempt++) {
    toggle.fire();
    assert.match(error.textContent, /Could not save/);
    assert.equal(toggle['aria-pressed'], 'true');
    assert.equal(toggle.textContent, '★ Favorite');
  }
  toggle.fire();
  assert.equal(error.textContent, '');
  assert.equal(toggle['aria-pressed'], 'false');
  assert.deepEqual(attempts, [false, false, false]);
  view.close();
});

test('following never offers or reads friend favorites', async () => {
  const f = fixture();
  f.options.friendFavorites = { has: () => assert.fail(), set: () => assert.fail() };
  f.handle.following = async () => ({ following: [{ author: 'Bee', authorRef: 'b'.repeat(64) }] });
  const view = await f.open('following');
  assert.ok(f.root.button('Unfollow'));
  assert.doesNotMatch(f.root.text(), /Favorite/);
  view.close();
});

test('View posts passes just the accepted friend reference and ignores retired or stale rows', async () => {
  const f = fixture(), opened = [];
  f.options.onPosts = source => opened.push(source);
  f.state.rows = ['incoming', 'friends', 'outgoing'].map((status, i) => ({
    status, revision: 1, displayName: 'Friend ' + i, friendId: String(i).repeat(64),
  }));
  const view = await f.open('friends');
  const buttons = f.root.tree().filter(el => el.textContent === 'View posts');
  assert.equal(buttons.length, 1);
  const [open] = buttons;
  open.fire();
  f.state.current = false;
  open.fire();
  f.state.current = true;
  f.state.watches[0].retire();
  open.fire();
  assert.deepEqual(opened, [{ filter: 'Friends', authorRef: '1'.repeat(64) }]);
  assert.deepEqual(f.state.writes, []);
  view.close();
});

test('View public posts passes only the followed reference and cannot reopen during or after failed unfollow', async () => {
  const f = fixture(), opened = [], gate = Promise.withResolvers();
  const { authorRef, author } = publicPost;
  f.options.onPosts = source => opened.push(source);
  f.handle.following = async watch => { f.state.watches.push(watch); return { following: [{ authorRef, author }] }; };
  f.handle.follow = () => gate.promise;
  const view = await f.open('following');
  const open = f.root.button('View public posts');
  open.fire();
  f.root.button('Unfollow').fire();
  open.fire();
  gate.reject(Error('Unfollow failed'));
  await settle();
  assert.ok(f.root.button('Refresh following'));
  open.fire();
  assert.deepEqual(opened, [{ filter: 'Following', authorRef }]);
  view.close();
});

test('private replacement needs confirmation, only offers narrowing and retires the original', async () => {
  const { root, state, handle, options } = fixture();
  handle.makePrivate = async input => state.writes.push(input);
  const show = patch => renderPersonalPost({ ...options, entry: { ...publicPost, ...patch } });
  assert.equal(show({}).button('Make private'), undefined);
  assert.equal(show({ mine: true, audience: 'only-me' }).button('Make private'), undefined);
  for (const audience of ['friends', 'public']) {
    const card = show({ mine: true, audience });
    card.button('Make private').fire();
    assert.match(card.text(), /Only me.*permanently.*saves.*share notes/);
    const stale = card.button('Replace with private copy');
    card.button('Cancel').fire();
    stale.fire();
    assert.equal(state.writes.length, state.changes);
    card.button('Make private').fire();
    card.button('Replace with private copy').fire();
    await settle();
    assert.equal(root.contains(card), false);
  }
  assert.deepEqual(state.writes, [{ postId: 'post' }, { postId: 'post' }]);
  assert.equal(state.changes, 2);
});
