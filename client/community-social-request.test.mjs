import test from 'node:test';
import assert from 'node:assert/strict';
import { createCommunitySocialRequest } from './community-social-request.mjs';

const ref = 'a'.repeat(64), postId = 'personal_post_' + ref;
const row = { postId, author: 'You', authorRef: ref, mine: true, createdAt: 100, audience: 'friends', text: 'Friday?' };
const friend = { friendId: ref, displayName: 'Other', status: 'friends', revision: 2 };
const publish = { createRequestId: 'request_001', audience: 'friends', text: 'Friday?' };
const target = { kind: 'player', areaId: 'fixture-salem', listingId: 'nl_one', publicationRevision: 3 };
const offer = { action: 'offer', target, choiceToken: ref, requestId: 'offer_001' };
function fixture(t) {
  const lease = { status: 'authorized', targetAccountId: 'acct_self', sessionKey: {}, uid: 'self', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const replies = { read: { posts: [row] }, list: { friendships: [friend] }, change: { saved: true }, publish: { post: row }, remove: { removed: true } };
  const calls = [], streams = [];
  const handle = createCommunitySocialRequest({
    getAccountAccess: () => lease, getAccountToken: async () => 'token', isAccountAccessCurrent: value => lease === value,
    async fetchImpl(url, options) {
      assert.ok(url.startsWith('/api/community/social/'));
      assert.equal(options.headers['x-account-target'], lease.targetAccountId);
      if (url.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      calls.push({ url, options });
      const action = url.split('/').at(-1);
      if (!replies[action]) throw new Error('Lost acknowledgement');
      if (replies[action] instanceof Response) return replies[action];
      const data = { targetAccountId: lease.targetAccountId, data: replies[action] };
      if (['read', 'list', 'following', 'mentions', 'thread', 'deck-versions'].includes(action) && !replies.jsonOnly) {
        assert.equal(options.headers.accept, 'text/event-stream');
        const body = new ReadableStream({ start(c) {
          streams.push(c);
          c.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(data) + '\n\n'));
        } });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json(data);
    },
  }).open();
  const watch = { signal: new AbortController().signal, retire() {} };
  t.after(handle.close);
  return { handle, replies, calls, streams, lease, watch };
}

test('social reads require private streams and reject mismatched audiences, malformed identities and private fields', async t => {
  const { handle, replies, watch, streams } = fixture(t);
  let retired = false;
  const visible = { ...row, author: 'Alex', friend: true, mine: false };
  replies.read = { posts: [visible] };
  assert.deepEqual(await handle.read({ ...watch, retire: () => { retired = true; } }), replies.read);
  streams[0].close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retired, true);
  assert.deepEqual(await handle.list(watch), replies.list);
  for (const wrong of [{ friend: false }, { audience: 'only-me' }, { authorRef: 'private' }, { accountId: 'acct_other' },
    { mine: true }, { text: 'x'.repeat(501) }, { text: '\u0000' }]) {
    replies.read = { posts: [{ ...visible, ...wrong }] };
    await assert.rejects(handle.read(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.read = { posts: [{ ...row, mine: false }] };
  await assert.rejects(handle.read(watch));
  replies.list = { friendships: [friend, friend] };
  await assert.rejects(handle.list(watch));
  replies.list = { friendships: [{ ...friend, accountId: 'acct_peer' }] };
  await assert.rejects(handle.list(watch));
  replies.jsonOnly = true;
  replies.read = { posts: [row] };
  await assert.rejects(handle.read(watch));
  assert.throws(() => handle.list(), { code: 'COMMUNITY_SOCIAL_INPUT' });
});

test('private friend offer is pinned to the matched player and actions require a revision', async t => {
  const { handle, calls } = fixture(t);
  for (const wrong of [{ choiceToken: 'stale' }, { target: { ...target, kind: 'pod' } }, { accountId: 'acct_friend' }]) {
    assert.throws(() => handle.change({ ...offer, ...wrong }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  await handle.change(offer);
  assert.deepEqual(JSON.parse(calls[0].options.body), offer);
  for (const action of ['accept', 'decline', 'cancel', 'unfriend']) {
    const body = { action, friendId: ref, revision: 2, requestId: 'friend_001' };
    assert.throws(() => handle.change({ ...body, revision: 0 }));
    assert.deepEqual(await handle.change(body), { saved: true });
  }
});

test('social mutations retain the exact retry, validate the audience and stop on account changes', async t => {
  const { handle, replies, calls, lease } = fixture(t);
  assert.throws(() => handle.publish({ ...publish, audience: 'everyone' }));
  assert.throws(() => handle.publish({ ...publish, text: ' ' }));
  replies.publish = null;
  const original = { ...publish };
  await assert.rejects(handle.publish(original), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  original.audience = 'public';
  await assert.rejects(handle.remove({ postId }), { code: 'COMMUNITY_SOCIAL_BUSY' });
  replies.publish = { post: row };
  await handle.retry();
  assert.equal(calls[0].options.body, calls[1].options.body);
  assert.equal(JSON.parse(calls[1].options.body).audience, 'friends');
  assert.deepEqual(await handle.remove({ postId }), { removed: true });
  replies.publish = { post: { ...row, audience: 'public' } };
  await assert.rejects(handle.publish(publish), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  lease.profileEpoch++;
  assert.throws(() => handle.retry(), { code: 'COMMUNITY_SOCIAL_STALE' });
});

test('following snapshots and changes use opaque public references only', async t => {
  const { handle, replies, calls, watch } = fixture(t);
  const follow = { action: 'follow', postId, authorRef: ref, requestId: 'follow_01' };
  const unfollow = { action: 'unfollow', authorRef: ref, requestId: 'unfollow_01' };
  replies.follow = { saved: true };
  replies.following = { following: [{ authorRef: ref, author: 'Player abc12345' }] };
  assert.deepEqual(await handle.following(watch), replies.following);
  await handle.follow(follow);
  await handle.follow(unfollow);
  assert.deepEqual(calls.slice(1).map(c => JSON.parse(c.options.body)), [follow, unfollow]);
  for (const bad of [{ ...follow, postId: null }, { ...unfollow, postId }, { ...follow, action: 'accept' }, { ...follow, accountId: 'private' }]) {
    assert.throws(() => handle.follow(bad), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  replies.following.following[0].accountId = 'private';
  await assert.rejects(handle.following(watch));
  const peer = { ...row, mine: false, audience: 'public', following: true, author: 'Player abc12345' };
  replies.read = { posts: [peer] };
  assert.deepEqual(await handle.read(watch), replies.read);
  for (const bad of [{ mine: true }, { audience: 'friends', friend: true }, { following: false }]) {
    replies.read = { posts: [{ ...peer, ...bad }] };
    await assert.rejects(handle.read(watch));
  }
});

test('private saves accept visible rows of any audience and retry only the exact post reference', async t => {
  const { handle, replies, calls, watch } = fixture(t);
  for (const patch of [{ audience: 'only-me' }, { mine: false, friend: true }, { mine: false, audience: 'public', following: true }]) {
    replies.read = { posts: [{ ...row, ...patch, saved: true }] };
    assert.deepEqual(await handle.read(watch), replies.read);
  }
  for (const saved of [false, null, 'yes', ['account']]) {
    replies.read = { posts: [{ ...row, saved }] };
    await assert.rejects(handle.read(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  const input = { action: 'save', authorRef: ref, postId, requestId: 'save_request' };
  for (const patch of [{ action: 'follow' }, { authorRef: 'acct_id' }, { postId: 'bad' }, { requestId: 'short' }, { text: 'copy' }]) {
    assert.throws(() => handle.save({ ...input, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  replies.save = { saved: false };
  await assert.rejects(handle.save(input), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  const start = calls.at(-1);
  assert.equal(start.url, '/api/community/social/save');
  assert.deepEqual(JSON.parse(start.options.body), input);
  input.action = 'unsave';
  await assert.rejects(handle.save(input), { code: 'COMMUNITY_SOCIAL_BUSY' });
  replies.save = { saved: true };
  await handle.retry();
  assert.equal(calls.at(-1).options.body, start.options.body);
  await handle.save({ ...input, requestId: 'unsave_request' });
  assert.equal(JSON.parse(calls.at(-1).options.body).action, 'unsave');
});

test('the feed permits only saved posts beyond its latest 32 items', async t => {
  const { handle, replies, watch } = fixture(t);
  const posts = Array.from({ length: 64 }, (_, i) => ({ ...row,
    postId: 'personal_post_' + i.toString(16).padStart(64, '0'), ...(i >= 32 ? { saved: true } : {}) }));
  replies.read = { posts };
  assert.equal((await handle.read(watch)).posts.length, 64);
  delete posts[32].saved;
  await assert.rejects(handle.read(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
});

test('discussion snapshots pin the source, reject unrelated, malformed and nested private data, and require retirement', async t => {
  const { handle, replies, watch, streams } = fixture(t);
  const source = { postId, authorRef: ref };
  const parent = { replyId: 'b'.repeat(64), mine: true, author: 'You', text: 'Parent', createdAt: 10 };
  const child = { replyId: 'c'.repeat(64), parentId: parent.replyId, mine: false, author: 'Player deadbeef', text: 'Child', createdAt: 11 };
  const thread = { post: row, liked: true, likes: 2, replies: [parent, child] };
  replies.thread = thread;
  let retired = false;
  assert.deepEqual(await handle.thread(source, { ...watch, retire: () => { retired = true; } }), thread);
  streams[0].close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retired, true);
  assert.throws(() => handle.thread(source), { code: 'COMMUNITY_SOCIAL_INPUT' });
  assert.throws(() => handle.thread({ ...source, text: 'stale' }, watch));
  for (const patch of [{ likes: 0 }, { likes: 51 }, { liked: 0 }, { post: { ...row, postId: 'other' } },
    { post: { ...row, authorRef: '0'.repeat(64) } }, { post: { ...row, accountId: 'acct_private' } },
    { post: { ...row, audience: 'only-me' }, likes: 1 }, { replies: [child] }, { replies: [parent, parent] },
    { replies: [parent, child, { ...child, replyId: ref, parentId: child.replyId }] },
    { replies: [parent, { ...child, accountId: 'acct_private' }] }, { replies: [{ ...parent, author: 'Player deadbeef' }] }]) {
    replies.thread = { ...thread, ...patch };
    await assert.rejects(handle.thread(source, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.thread = thread;
  replies.jsonOnly = true;
  await assert.rejects(handle.thread(source, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
});

test('discussion actions retry only the original mutation and never accept guessed fields', async t => {
  const { handle, replies, calls } = fixture(t);
  const source = { postId, authorRef: ref, requestId: 'discuss_01' };
  const body = { ...source, action: 'reply', text: 'First', parentId: 'b'.repeat(64) };
  await assert.rejects(handle.discuss(body), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  body.text = 'Second';
  await assert.rejects(handle.discuss(body), { code: 'COMMUNITY_SOCIAL_BUSY' });
  replies.discuss = { saved: true };
  await handle.retry();
  assert.equal(calls[0].options.body, calls[1].options.body);
  assert.equal(JSON.parse(calls[0].options.body).text, 'First');
  for (const change of [{ action: 'like' }, { action: 'unlike' }, { action: 'reply', text: 'OK' }, { action: 'remove', replyId: ref }]) {
    assert.deepEqual(await handle.discuss({ ...source, ...change }), { saved: true });
  }
  for (const change of [{ action: 'like', text: 'wrong' }, { action: 'remove' }, { action: 'reply', text: ' ' },
    { action: 'reply', text: 'bad', parentId: 'invalid' }, { action: 'like', actorId: 'private' }]) {
    assert.throws(() => handle.discuss({ ...source, ...change }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
});

test('post topics require a matching receipt and cannot contain private references', async t => {
  const { handle, replies, watch } = fixture(t);
  const draft = { ...publish, topic: 'invitation' };
  const post = { ...row, topic: 'invitation' };
  replies.publish = { post };
  await handle.publish(draft);
  replies.read = { posts: [post] };
  assert.deepEqual(await handle.read(watch), replies.read);
  assert.throws(() => handle.publish({ ...draft, roomCode: 'secret' }));
  assert.throws(() => handle.publish({ ...draft, topic: 'other' }));
  await assert.rejects(handle.publish({ ...draft, topic: 'advice' }));
});

test('discussion blocks carry only a canonical post and optional reply reference and require a private receipt', async t => {
  const { handle, replies, calls } = fixture(t);
  const target = { postId, authorRef: ref }, replyId = 'b'.repeat(64);
  replies.block = { blocked: true };
  for (const body of [target, { ...target, replyId }]) {
    assert.deepEqual(await handle.block(body), replies.block);
    assert.equal(calls.at(-1).url, '/api/community/social/block');
    assert.deepEqual(JSON.parse(calls.at(-1).options.body), body);
  }
  for (const invalid of [{ replyId: null }, { replyId: 'bad' }, { authorRef: 'bad' }, { postId: 'invalid' },
    { accountId: 'private' }, { text: 'private' }, { reason: 'spam' }]) {
    assert.throws(() => handle.block({ ...target, ...invalid }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  assert.equal(calls.length, 2);
  replies.block = { blocked: true, author: 'private' };
  await assert.rejects(handle.block(target), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  assert.throws(() => handle.retry(), { code: 'COMMUNITY_SOCIAL_CONFLICT' });
  assert.equal(calls.length, 3);
});

test('lost block acknowledgement cannot be replayed after unblock or a session change', async t => {
  const { handle, calls, lease } = fixture(t);
  const target = { postId, authorRef: ref };
  await assert.rejects(handle.block(target), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  assert.throws(() => handle.retry(), { code: 'COMMUNITY_SOCIAL_CONFLICT' });
  lease.viewGeneration++;
  await assert.rejects(handle.block(target), { code: 'COMMUNITY_SOCIAL_STALE' });
  assert.equal(calls.length, 1);
});

test('a full block list is a definitive refusal with the correct settings path', async t => {
  const { handle, replies } = fixture(t);
  replies.block = Response.json({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Private detail' } }, { status: 409 });
  await assert.rejects(handle.block({ postId, authorRef: ref }), {
    code: 'COMMUNITY_SOCIAL_BLOCK_FULL', message: /block list is full.*Blocked players and game hosts/i,
  });
  assert.equal(handle.hasUncertain(), false);
});

test('list version checks return no names, list contents, or ratings beyond a bracket warning', async t => {
  const { handle, replies, watch } = fixture(t);
  const data = { versions: [{ deckId: 'deck_A', revision: 1, hasList: true, minimum: 4 }] };
  replies['deck-versions'] = data;
  assert.deepEqual(await handle.deckVersions(watch), data);
  for (const extra of [{ text: 'Private' }, { minimum: 10 }, { hasList: false }, { hasList: 1 }, { power: 91 }, { name: 'Mine' }, { revision: -1 }]) {
    replies['deck-versions'] = { versions: [{ ...data.versions[0], ...extra }] };
    await assert.rejects(handle.deckVersions(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
});

test('discussion reaction counts and own choice must agree without revealing identities', async t => {
  const { handle, replies, watch } = fixture(t);
  const source = { postId, authorRef: ref };
  const reactions = { mana: 1, combo: 1, gg: 0 };
  const snapshot = { post: row, replies: [], likes: 3, liked: true, reactions, reaction: 'mana' };
  for (const reaction of [null, 'mana', 'combo', 'like']) {
    replies.thread = { ...snapshot, liked: !!reaction, reaction };
    assert.deepEqual(await handle.thread(source, watch), replies.thread);
  }
  for (const patch of [{ reaction: 'gg' }, { reaction: 'other' }, { liked: false }, { reaction: null },
    { reactions: { ...reactions, gg: -1 } }, { reactions: { ...reactions, combo: 1.5 } }, { likes: 1 },
    { likes: 2, reaction: 'like' }, { reactions: { ...reactions, actor: 'You' } },
    { reaction: undefined }, { reactions: undefined }]) {
    replies.thread = { ...snapshot, ...patch };
    await assert.rejects(handle.thread(source, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.discuss = { saved: true };
  const change = { ...source, action: 'react', requestId: 'discuss_02' };
  for (const reaction of ['mana', 'combo', 'gg', 'like']) {
    assert.deepEqual(await handle.discuss({ ...change, reaction }), { saved: true });
  }
  for (const patch of [{}, { reaction: 'other' }, { reaction: 'mana', actor: 'Me' }, { reaction: 'gg', action: 'unlike' }]) {
    assert.throws(() => handle.discuss({ ...change, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
});

test('a full personal feed rejects a new share as a limit without suggesting the source changed', async t => {
  const { handle, replies } = fixture(t);
  replies.publish = Response.json({ error: { code: 'COMMUNITY_SOCIAL_LIMIT', message: 'Private detail' } }, { status: 409 });
  await assert.rejects(handle.publish({ ...publish, sharedPostId: 'personal_post_' + 'b'.repeat(64) }),
    { code: 'COMMUNITY_SOCIAL_LIMIT', message: 'The post limit has been reached.' });
  assert.equal(handle.hasUncertain(), false);
});

test('personal shares send just the public post pointer alongside the new post and keep receipts free of attribution', async t => {
  const { handle, calls, replies } = fixture(t);
  const sharedPostId = 'personal_post_' + 'b'.repeat(64);
  const body = { ...publish, sharedPostId };
  for (const patch of [{ sharedPostId: null }, { sharedPostId: 'private' }, { sharedFrom: null }, { authorRef: ref }, { sourceText: 'copy' }]) {
    assert.throws(() => handle.publish({ ...body, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await handle.publish(body), { post: row });
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), body);
  replies.publish = { post: { ...row, sharedFrom: null } };
  await assert.rejects(handle.publish(body), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
});

test('attribution is limited to feed rows and never carries nested content or private identifiers', async t => {
  const { handle, replies, watch } = fixture(t);
  const source = { postId: 'personal_post_' + 'b'.repeat(64), author: 'Mira', authorRef: 'c'.repeat(64) };
  for (const sharedFrom of [source, null]) {
    replies.read = { posts: [{ ...row, sharedFrom }] };
    assert.deepEqual(await handle.read(watch), replies.read);
    replies.thread = { post: { ...row, sharedFrom }, liked: false, likes: 0, replies: [] };
    await assert.rejects(handle.thread({ postId, authorRef: ref }, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  for (const patch of [{ postId }, { authorRef: 'acct_peer' }, { accountId: 'acct_peer' }, { postId: 'invalid' },
    { author: '' }, { sharedFrom: source }, { text: 'Private' }, { audience: 'friends' }]) {
    replies.read = { posts: [{ ...row, sharedFrom: { ...source, ...patch } }] };
    await assert.rejects(handle.read(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.read = { posts: [{ ...row, sharedPostId: source.postId }] };
  await assert.rejects(handle.read(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
});

test('mentions accept only guarded links, explicit root-author requests and exact preference changes', async t => {
  const { handle, replies, watch, calls } = fixture(t);
  const link = { postId, authorRef: ref, replyId: ref, author: 'Player deadbeef', createdAt: 1 };
  replies.mentions = { enabled: true, revision: 1, mentions: [link] };
  assert.deepEqual(await handle.mentions({}, watch), replies.mentions);
  assert.throws(() => handle.mentions({}), { code: 'COMMUNITY_SOCIAL_INPUT' });
  for (const invalid of [{ mentions: [link, link] }, { enabled: false }, { mentions: [{ ...link, text: 'copy' }] }]) {
    replies.mentions = { enabled: true, revision: 1, mentions: [link], ...invalid };
    await assert.rejects(handle.mentions({}, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.discuss = replies['set-mentions'] = { saved: true };
  assert.deepEqual(await handle.setMentions({ enabled: true, revision: 0 }), { saved: true });
  assert.throws(() => handle.setMentions({ enabled: true, revision: 0, accountId: 'acct_other' }));
  const body = { action: 'reply', postId, authorRef: ref, text: 'Great!', requestId: 'reply_one', mentionAuthor: true };
  assert.deepEqual(await handle.discuss(body), { saved: true });
  const nested = { ...body, parentId: 'b'.repeat(64), requestId: 'reply_two' };
  assert.deepEqual(await handle.discuss(nested), { saved: true });
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), nested);
  for (const patch of [{ parentId: 'invalid' }, { mentionAuthor: false }, { mentionAuthor: ref },
    { parentId: ref, mentionAuthor: false }, { parentId: ref, recipient: ref }]) {
    assert.throws(() => handle.discuss({ ...body, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
});

test('latest social feed requires a watched twelve-post page and keeps the full feed contract separate', async t => {
  const { handle, replies, calls, streams, watch } = fixture(t);
  const posts = Array.from({ length: 12 }, (_, i) => ({ ...row, createdAt: 100 - i,
    postId: 'personal_post_' + i.toString(16).padStart(64, '0'), ...(i === 0 ? { saved: true } : {}) }));
  assert.throws(() => handle.readLatest(), { code: 'COMMUNITY_SOCIAL_INPUT' });
  assert.throws(() => handle.readLatest({ signal: watch.signal }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  let retired = false;
  replies.read = { posts, hasMore: true };
  assert.deepEqual(await handle.readLatest({ ...watch, retire() { retired = true; } }), replies.read);
  assert.ok(calls[0].url.endsWith('/read'));
  assert.deepEqual(JSON.parse(calls[0].options.body), { limit: 12 });
  streams[0].close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retired, true);
  await assert.rejects(handle.read(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  assert.deepEqual(JSON.parse(calls[1].options.body), {});
  for (const page of [[], [row], posts]) {
    replies.read = { posts: page, hasMore: false };
    assert.deepEqual(await handle.readLatest(watch), replies.read);
  }
});

test('latest social feed rejects saved extras, impossible continuation, private fields and stale or invalid rows', async t => {
  const { handle, replies, watch } = fixture(t);
  const posts = Array.from({ length: 12 }, (_, i) => ({ ...row, createdAt: 100 - i,
    postId: 'personal_post_' + i.toString(16).padStart(64, '0') }));
  for (const page of [
    { posts }, { posts, hasMore: 1 }, { posts, hasMore: false, cursor: 'private' },
    { posts: posts.slice(1), hasMore: true }, { posts: [...posts, { ...row, createdAt: 1, saved: true }], hasMore: false },
    { posts: [row, row], hasMore: false }, { posts: [posts[1], posts[0]], hasMore: false },
    { posts: [{ ...row, accountId: 'acct_self' }], hasMore: false },
  ]) {
    replies.read = page;
    await assert.rejects(handle.readLatest(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.jsonOnly = true;
  replies.read = { posts, hasMore: false };
  await assert.rejects(handle.readLatest(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
});

test('paged reads pin an exclusive boundary and filter, use fixed-size private streams and retire', async t => {
  const { handle, replies, watch, calls, streams } = fixture(t);
  const peer = { ...row, author: 'Player aaaaaaaa', mine: false, friend: true, following: true, audience: 'public' };
  const posts = Array.from({ length: 32 }, (_, i) => ({ ...peer, createdAt: 100 - Math.floor(i / 2),
    postId: 'personal_post_' + i.toString(16).padStart(64, '0') }));
  replies.read = { posts, hasMore: true };
  let retired = false;
  assert.deepEqual(await handle.readPage({}, { ...watch, retire() { retired = true; } }), replies.read);
  assert.equal(calls[0].url, '/api/community/social/read');
  assert.deepEqual(JSON.parse(calls[0].options.body), { limit: 32 });
  streams[0].close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retired, true);
  const before = { createdAt: posts[0].createdAt, postId: posts[0].postId };
  for (const filter of ['Friends', 'Following']) {
    replies.read = { posts: posts.slice(1), hasMore: false };
    const input = { filter, authorRef: ref, before: { ...before } };
    const result = handle.readPage(input, watch);
    input.authorRef = 'b'.repeat(64);
    input.before.createdAt = 0;
    assert.deepEqual(await result, replies.read);
    assert.deepEqual(JSON.parse(calls.at(-1).options.body), { filter, authorRef: ref, before, limit: 32 });
  }
  for (const topic of ['game', 'invitation', 'result', 'event']) {
    replies.read = { posts: [{ ...row, topic }], hasMore: false };
    assert.deepEqual(await handle.readPage({ filter: topic === 'event' ? 'Events' : 'Games' }, watch), replies.read);
  }
  replies.read = { posts: [], hasMore: false };
  assert.deepEqual(await handle.readPage({ before }, watch), replies.read);
});

test('paged reads reject caller limits, invalid filters, cursors and unavailable watches before dispatch', t => {
  const { handle, watch, calls } = fixture(t);
  const before = { createdAt: 100, postId };
  const error = { code: 'COMMUNITY_SOCIAL_INPUT' };
  for (const invalid of [null, {}, { signal: watch.signal }, { ...watch, signal: {} }, { ...watch, signal: AbortSignal.abort() }]) {
    assert.throws(() => handle.readPage({}, invalid), error);
  }
  for (const input of [null, [], undefined, { limit: 32 }, { authorRef: ref }, { filter: 'Friends', authorRef: ref.toUpperCase() },
    { filter: 'Following', authorRef: undefined }, { filter: 'Events', authorRef: ref }, { filter: 'Games', authorRef: ref },
    ...['All', 'Mine', 'Saved', 'toString', undefined].map(filter => ({ filter })),
    ...[null, undefined, {}, { postId }, { ...before, extra: true }, { ...before, postId: ref },
      ...[-1, 1.5, 8_640_000_000_000_001].map(createdAt => ({ ...before, createdAt }))].map(before => ({ before }))]) {
    assert.throws(() => handle.readPage(input, watch), error);
  }
  assert.equal(calls.length, 0);
});

test('paged reads reject leaks, replayed boundaries, misordered ties, extra rows and invalid continuation', async t => {
  const { handle, watch, replies } = fixture(t);
  const next = { ...row, postId: 'personal_post_' + 'b'.repeat(64) };
  const peer = { ...row, mine: false, friend: true, following: true, audience: 'public', author: 'Zed' };
  const before = { createdAt: row.createdAt, postId };
  const reject = async (body, data) => {
    replies.read = data;
    await assert.rejects(handle.readPage(body, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  };
  for (const item of [row, { ...row, createdAt: 65 }, { ...next, createdAt: 101 }, { ...next, postId: 'personal_post_' + '0'.repeat(64) }]) {
    await reject({ before }, { posts: [item], hasMore: false });
  }
  for (const filter of ['Games', 'Events', 'Friends', 'Following']) {
    await reject({ filter }, { posts: [row], hasMore: false });
  }
  for (const filter of ['Friends', 'Following']) {
    await reject({ filter, authorRef: 'c'.repeat(64) }, { posts: [peer], hasMore: false });
  }
  const many = Array.from({ length: 33 }, (_, i) => ({ ...row, saved: true, postId: 'personal_post_' + i.toString(16).padStart(64, '0') }));
  for (const posts of [many, [row, { ...row, createdAt: 99 }], [next, row], [row, { ...next, createdAt: 101 }],
    [{ ...row, privateId: ref }], [{ ...row, mine: false }]]) await reject({}, { posts, hasMore: false });
  for (const page of [{ posts: [] }, { posts: [], hasMore: false, next: before }, { posts: [], hasMore: 0 },
    { posts: many.slice(2), hasMore: true }]) await reject({}, page);
  replies.jsonOnly = true;
  await reject({}, { posts: [], hasMore: false });
});

test('filtered reads use the exact requested subset and retire with the private stream', async t => {
  const { handle, replies, watch, calls, streams } = fixture(t);
  const peer = { ...row, author: 'Zed', mine: false, friend: true };
  const followed = { ...peer, audience: 'public', following: true };
  let retired = false;
  for (const [filter, item] of [['Friends', peer], ['Following', followed], ['Saved', { ...peer, saved: true }], ['Mine', row],
    ['Games', { ...row, topic: 'game' }], ['Games', { ...row, topic: 'invitation' }],
    ['Games', { ...row, topic: 'result' }], ['Events', { ...row, topic: 'event' }]]) {
    replies.read = { posts: [item] };
    const input = { filter };
    assert.deepEqual(await handle.readFiltered(input, { ...watch, retire() { retired = true; } }), replies.read);
    assert.ok(calls.at(-1).url.endsWith('/read'));
    assert.deepEqual(JSON.parse(calls.at(-1).options.body), input);
  }
  streams[0].close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(retired, true);
  for (const filter of ['Friends', 'Following']) {
    const input = { filter, authorRef: ref };
    replies.read = { posts: [followed] };
    const result = handle.readFiltered(input, watch);
    input.authorRef = 'b'.repeat(64);
    assert.deepEqual(await result, replies.read);
    assert.deepEqual(JSON.parse(calls.at(-1).options.body), { filter, authorRef: ref });
    await assert.rejects(handle.readFiltered(input, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
});

test('filtered reads reject incompatible scopes, page shapes, unrelated rows and extra saved posts', async t => {
  const { handle, replies, watch, calls } = fixture(t);
  const input = { filter: 'Mine' };
  assert.throws(() => handle.readFiltered(input), { code: 'COMMUNITY_SOCIAL_INPUT' });
  for (const bad of [null, {}, { filter: 'saved' }, { filter: 'toString' }, { filter: 'Friends', name: 'Zed' },
    { filter: 'Following', authorRef: undefined }, { filter: 'Friends', authorRef: ref.toUpperCase() },
    ...['Mine', 'Games', 'Events', 'Saved'].map(filter => ({ filter, authorRef: ref }))]) {
    assert.throws(() => handle.readFiltered(bad, watch), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  assert.equal(calls.length, 0);
  for (const [filter, item] of [['Friends', row], ['Saved', row], ['Following', { ...row, audience: 'public', mine: false }],
    ['Mine', { ...row, mine: false, friend: true }], ['Games', { ...row, topic: 'event' }],
    ['Events', { ...row, topic: 'game' }]]) {
    replies.read = { posts: [item] };
    await assert.rejects(handle.readFiltered({ filter }, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  const posts = Array.from({ length: 32 }, (_, i) => ({ ...row, createdAt: 100 - i,
    postId: 'personal_post_' + i.toString(16).padStart(64, '0') }));
  for (const page of [[], posts]) {
    replies.read = { posts: page };
    assert.deepEqual(await handle.readFiltered(input, watch), replies.read);
  }
  for (const page of [{ posts, hasMore: true }, { posts: [row, row] }, { posts: [posts[1], posts[0]] },
    { posts: [{ ...row, private: true }] }, { posts: [...posts, { ...row, saved: true, createdAt: 1 }] }]) {
    replies.read = page;
    await assert.rejects(handle.readFiltered(input, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  replies.jsonOnly = true;
  replies.read = { posts };
  await assert.rejects(handle.readFiltered(input, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
});

test('pending activity is a one-shot count read restricted to the requested kinds', async t => {
  const { handle, replies, calls, streams, watch } = fixture(t);
  for (const kinds of [[], ['requests', 'requests'], ['other'], Array(1), ['friends', 'requests', 'permissions', 'extra']]) {
    await assert.rejects(handle.pending({ kinds }, watch.signal), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  assert.equal(calls.length, 0);
  const kinds = ['permissions', 'friends'];
  replies.pending = { counts: { permissions: 0, friends: 49 } };
  assert.deepEqual(await handle.pending({ kinds }, watch.signal), replies.pending);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].options.body), { kinds });
  assert.equal(calls[0].options.headers.accept, undefined);
  assert.equal(streams.length, 0);
  for (const counts of [{ friends: 1 }, { permissions: 2, friends: 1, requests: 1 },
    ...[-1, '1', 50, 1.5].map(friends => ({ permissions: 1, friends }))]) {
    replies.pending = { counts };
    await assert.rejects(handle.pending({ kinds }, watch.signal), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
});

test('pending activity cancellation retires its dedicated handle before sending the count request', async t => {
  const { handle, calls } = fixture(t);
  await handle.opened;
  const controller = new AbortController();
  const read = handle.pending({ kinds: ['friends'] }, controller.signal);
  controller.abort();
  await assert.rejects(read);
  assert.equal(handle.isCurrent(), false);
  assert.equal(calls.length, 0);
});

test('own Pod contributions use scoped pages, allow empty continuations and reject unreviewed fields', async t => {
  const { handle, replies, calls } = fixture(t);
  const id = 'comment_' + ref, parentId = 'post_' + 'b'.repeat(64);
  const target = { podId: 'pod_here', kind: 'comment', id, parentId, revision: 3 };
  const row = { ...target, createdAt: 0, truncated: true, text: '🎴'.repeat(240) };
  const read = (cursor = null) => handle.contributions({ cursor });
  const set = entries => { replies['my-contributions'] = { entries, nextCursor: null }; };
  replies['my-contributions'] = { entries: [], nextCursor: 'oe1.page_two' };
  assert.deepEqual(await read(), replies['my-contributions']);
  await assert.rejects(read('oe1.page_two'), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  set([row]);
  assert.deepEqual((await read('oe1.page_two')).entries, [row]);
  assert.equal(calls.at(-1).options.body, JSON.stringify({ cursor: 'oe1.page_two' }));
  for (const fields of [{ text: row.text + 'x' }, { parentId: id }, { kind: 'post' }, { kind: 'meetup' },
    { revision: 0 }, { ownerId: 'acct_hidden' }, { state: 'staged' }, { parentText: 'private' }, { podName: 'closed' }]) {
    set([{ ...row, ...fields }]);
    await assert.rejects(read(), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  set([row, row]);
  await assert.rejects(read(), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  assert.throws(() => read('plain'), { code: 'COMMUNITY_SOCIAL_INPUT' });
  for (const bad of [row, { ...target, parentId: undefined }, { ...target, revision: 129 }, { ...target, id: parentId }]) {
    assert.throws(() => handle.withdrawContribution(bad), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  replies['withdraw-contribution'] = { removed: true };
  assert.deepEqual(await handle.withdrawContribution(target), { removed: true });
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), target);
  assert.equal(calls.filter(c => c.url.endsWith('/withdraw-contribution')).length, 1);
});

test('own Pod contributions treat a malformed removal receipt as uncertain without replaying the write', async t => {
  const { handle, replies, calls } = fixture(t);
  const target = { podId: 'pod_here', kind: 'message', id: 'message_' + ref, revision: 1 };
  replies['withdraw-contribution'] = { removed: true, private: 'unexpected' };
  await assert.rejects(handle.withdrawContribution(target), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  assert.equal(handle.hasUncertain(), true);
  assert.equal(calls.length, 1);
});

test('comment mentions require a single parent target and a separate enabled preference', async t => {
  const { handle, replies, watch, calls } = fixture(t);
  replies.discuss = replies['set-mentions'] = { saved: true };
  const settings = { enabled: true, revision: 3, includeReplies: true };
  replies.mentions = { ...settings, mentions: [] };
  assert.deepEqual(await handle.mentions({}, watch), replies.mentions);
  await handle.setMentions(settings);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), settings);
  for (const patch of [{ enabled: false }, { includeReplies: false }, { includeReplies: ref }]) {
    replies.mentions = { ...settings, ...patch, mentions: [] };
    await assert.rejects(handle.mentions({}, watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
    assert.throws(() => handle.setMentions({ ...settings, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  const change = { action: 'reply', postId, authorRef: ref, text: 'Hello', requestId: 'reply_one', mentionParent: true };
  assert.throws(() => handle.discuss(change), { code: 'COMMUNITY_SOCIAL_INPUT' });
  const nested = { ...change, parentId: ref };
  await handle.discuss(nested);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), nested);
  for (const patch of [{ mentionAuthor: true }, { mentionParent: ref }, { mentionParent: false }, { recipient: ref }]) {
    assert.throws(() => handle.discuss({ ...nested, ...patch }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
});

test('owner pair hints require explicit opt-in and carry bounded counts only', async t => {
  const { handle, replies, watch, calls } = fixture(t);
  const row = { deckId: 'deck_A', revision: 1, hasList: true, minimum: 4 };
  const pairHints = { loops: 1, finishes: 0, tutors: 2 };
  const data = { versions: [{ ...row, pairHints }] };
  replies['deck-versions'] = data;
  assert.deepEqual(await handle.deckVersions(watch, { pairHints: true }), data);
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { pairHints: true });
  await assert.rejects(handle.deckVersions(watch), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  for (const patch of [{ loops: 0 }, { finishes: 3 }, { tutors: 5 }, { tutors: 1.5 }, { commander: 'Private' }]) {
    replies['deck-versions'] = { versions: [{ ...row, pairHints: { ...pairHints, ...patch } }] };
    await assert.rejects(handle.deckVersions(watch, { pairHints: true }), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
});

test('own replies and reactions accept only bounded owner data and exact withdrawals', async t => {
  const { handle, replies, calls } = fixture(t);
  const reply = { token: ref, kind: 'reply', text: 'My reply', createdAt: 10 };
  const reaction = { token: 'b'.repeat(64), kind: 'reaction', reaction: 'mana' };
  const page = { items: [reply, reaction], hasMore: false };
  replies['my-responses'] = page;
  assert.deepEqual(await handle.myResponses({ offset: 20 }), page);
  for (const offset of [-20, 21, 520, '20']) assert.throws(() => handle.myResponses({ offset }));
  for (const items of [[reply, reply], [{ ...reply, postId }], [{ ...reaction, author: 'Other' }], [{ ...reaction, reaction: 'bad' }]]) {
    replies['my-responses'] = { items, hasMore: false };
    await assert.rejects(handle.myResponses({ offset: 0 }), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  const action = { token: ref, requestId: 'withdraw_request' };
  assert.throws(() => handle.withdrawResponse({ ...action, author: 'Other' }));
  await assert.rejects(handle.withdrawResponse(action), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  action.token = reaction.token;
  replies['withdraw-response'] = { saved: true };
  assert.deepEqual(await handle.retry(), { saved: true });
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { token: ref, requestId: action.requestId });
});

test('private replacement sends only the original ID and pins retry to that post', async t => {
  const { handle, replies, calls } = fixture(t);
  const input = { postId };
  assert.throws(() => handle.makePrivate({ ...input, text: 'other' }));
  assert.throws(() => handle.makePrivate({ ...input, audience: 'public' }));
  await assert.rejects(handle.makePrivate(input), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  input.postId = 'personal_post_' + 'c'.repeat(64);
  replies['make-private'] = { saved: true };
  await handle.retry();
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { postId });
});

test('a full response page of escaped text fits and private replacement reports the record limit', async t => {
  const { handle, replies } = fixture(t);
  const items = Array.from({ length: 20 }, (_, index) => ({
    token: index.toString(16).padStart(64, '0'), kind: 'reply', createdAt: 8640000000000000, text: '"'.repeat(500),
  }));
  replies['my-responses'] = { items, hasMore: true };
  assert.deepEqual((await handle.myResponses({ offset: 0 })).items, items);
  replies['make-private'] = Response.json({ error: { code: 'COMMUNITY_SOCIAL_LIMIT', message: 'Limit' } }, { status: 409 });
  await assert.rejects(handle.makePrivate({ postId }), { code: 'COMMUNITY_SOCIAL_LIMIT' });
  assert.equal(handle.hasUncertain(), false);
});
