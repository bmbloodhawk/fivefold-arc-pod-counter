import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';
import { CommunityFriendshipStore, friendId } from '../src/community-friendships.js';
import { moderatePersonalPost } from '../src/community-personal-posts.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };
async function fixture(extra = []) {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {};
  for (const name of ['viewer', 'friend', 'author', 'stranger', ...extra]) ids[name] = await accountHistory.ensureAccount(name);
  const accounts = Object.entries(ids).map(([providerSubject, accountId]) => ({ providerSubject, accountId }));
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  let tick = 0;
  const { posts, follows, friends } = createCommunitySocial(discovery, () => ++tick);
  const { viewer, friend } = ids, pairs = new CommunityFriendshipStore(store);
  await pairs.register(viewer, friend);
  await pairs.save(viewer, friend, null, { state: 'friends', from: viewer, to: friend,
    profiles: [1, 1], versions: [0, 0], last: 'a'.repeat(64), offers: ['a'.repeat(64)], revision: 1 });
  const ref = name => friendId(viewer, ids[name]);
  const read = async (query, options, watch) => (await posts.read('viewer', viewer, query, watch, options)).data;
  const publish = async (name, text, options) => (await posts.publish(name, ids[name], {
    audience: 'public', createRequestId: 'filtered_' + tick, text, ...options,
  })).data.post;
  const follow = (name, post) => follows.follow('viewer', viewer, { action: 'follow', requestId: 'follow_' + name,
    postId: post.postId, authorRef: ref(name) });
  const unfollow = name => follows.follow('viewer', viewer, { action: 'unfollow', requestId: 'unfollow_' + name, authorRef: ref(name) });
  const disconnect = () => friends.change('viewer', viewer, { action: 'unfriend', friendId: ref('friend'), requestId: 'unfriend_now', revision: 1 });
  const save = (name, post, action = 'save') => posts.save('viewer', viewer, { action, requestId: action + '_' + post.postId.slice(-12),
    postId: post.postId, authorRef: name === 'viewer' ? post.authorRef : ref(name) });
  const remove = (name, post) => posts.remove(name, ids[name], { postId: post.postId });
  return { store, ids, discovery, posts, read, publish, follow, unfollow, save, ref, disconnect, remove };
}

test('filter before the global cutoff, matching every personal topic and audience without exposing private rows', async () => {
  const f = await fixture();
  await f.publish('viewer', 'Mine', { topic: 'game', audience: 'only-me' });
  const post = await f.publish('friend', 'Public friend', { topic: 'result' });
  await f.follow('friend', post);
  await f.publish('friend', 'Friend invitation', { topic: 'invitation', audience: 'friends' });
  await f.publish('friend', 'Private event', { topic: 'event', audience: 'only-me' });
  const event = await f.publish('author', 'Event', { topic: 'event' });
  await f.follow('author', event);
  await f.publish('author', 'Private game', { topic: 'game', audience: 'friends' });
  for (let i = 0; i < 32; i++) await f.publish('stranger', 'New ' + i, { topic: 'moment' });
  assert.ok((await f.read({})).posts.every(row => row.text.startsWith('New ')));
  const snapshot = structuredClone(f.store.values);
  for (const [filter, expected] of [['Games', ['Friend invitation', 'Public friend', 'Mine']], ['Events', ['Event']],
    ['Mine', ['Mine']], ['Friends', ['Friend invitation', 'Public friend']], ['Following', ['Event', 'Public friend']]]) {
    const data = await f.read({ filter });
    assert.deepEqual(Object.keys(data), ['posts']);
    assert.deepEqual(data.posts.map(row => row.text), expected);
    assert.doesNotMatch(JSON.stringify(data), /acct_|Private game|Private event/);
  }
  const byFriend = await f.read({ filter: 'Following', authorRef: f.ref('friend') });
  assert.deepEqual(byFriend.posts.map(row => row.text), ['Public friend']);
  assert.equal(byFriend.posts[0].friend, true);
  assert.equal(byFriend.posts[0].following, true);
  assert.deepEqual(f.store.values, snapshot);
});

test('filtered pages cap at 32 without older save extras, while preserving saved markers and both original contracts', async () => {
  const f = await fixture();
  const old = await f.publish('friend', 'Old', { topic: 'event' });
  await f.save('friend', old);
  let latest;
  for (let i = 0; i < 32; i++) latest = await f.publish('author', 'Event ' + i, { topic: 'event' });
  await f.save('author', latest);
  const full = await f.read({}), filtered = await f.read({ filter: 'Events' });
  assert.equal(full.posts.length, 33);
  assert.equal(full.posts.at(-1).saved, true);
  assert.deepEqual(filtered, { posts: full.posts.slice(0, 32) });
  assert.equal(filtered.posts[0].saved, true);
  assert.deepEqual(await f.read({ limit: 12 }), { posts: filtered.posts.slice(0, 12), hasMore: true });
});

test('exact viewer-local author selection requires the requested current relationship even with no matching posts', async () => {
  const f = await fixture(), authorRef = f.ref('friend');
  const friends = { filter: 'Friends', authorRef }, following = { filter: 'Following', authorRef };
  assert.deepEqual(await f.read(friends), { posts: [] });
  await assert.rejects(f.read(following), conflict);
  const post = await f.publish('friend', 'Public');
  await f.follow('friend', post);
  await f.remove('friend', post);
  assert.deepEqual(await f.read(following), { posts: [] });
  await f.disconnect();
  await assert.rejects(f.read(friends), conflict);
  assert.deepEqual(await f.read(following), { posts: [] });
  await f.unfollow('friend');
  await assert.rejects(f.read(following), conflict);
  for (const bad of [f.ref('viewer'), f.ref('stranger'), friendId(f.ids.author, f.ids.friend), '0'.repeat(64)]) {
    await assert.rejects(f.read({ ...friends, authorRef: bad }), conflict);
  }
  for (const body of [null, [], { limit: 12, filter: 'Mine' }, { authorRef }, { filter: 'Saved', authorRef }, { filter: 'All' },
    { filter: 'friends' }, { filter: 'Mine', authorRef }, { filter: 'Games', authorRef }, { filter: 'Events', authorRef },
    { filter: 'Friends', authorRef: f.ids.friend }, { filter: 'Friends', authorRef: null }, { filter: 'Following', authorRef: 'A'.repeat(64) },
    { filter: 'Friends', contributors: [] }, { filter: ['Mine'] }]) {
    await assert.rejects(f.read(body), { status: 400 });
  }
});

test('scoped rechecks retain off-filter attribution protection and retire when access changes', async () => {
  for (const event of ['source block', 'source hide', 'reverse block', 'unfriend', 'unfollow']) {
    const f = await fixture(), source = await f.publish('author', 'External source');
    const shared = await f.publish('friend', 'Summary', { sharedPostId: source.postId });
    await f.follow('friend', shared);
    const query = { filter: event === 'unfollow' ? 'Following' : 'Friends', authorRef: f.ref('friend') };
    const guards = [];
    let contributors;
    const result = await f.read(query, { captureContributors: refs => { contributors = refs; } },
      (store, keys) => guards.push(watchPendingRead(store, keys)));
    assert.equal(result.posts.length, 1);
    assert.equal(result.posts[0].sharedFrom.postId, source.postId);
    assert.doesNotMatch(JSON.stringify(result), /External source|acct_|sharedPostId/);
    const check = () => f.read(query, { contributors });
    await f.publish('friend', 'Later');
    assert.deepEqual(await check(), result);
    if (event === 'source block') await f.discovery.blocks.block(f.ids.author, f.ids.friend, 'Peer');
    if (event === 'source hide') await moderatePersonalPost(f.store, { authorId: f.ids.author, postId: source.postId }, 'report_1', 'hide');
    if (event === 'reverse block') await f.discovery.blocks.block(f.ids.friend, f.ids.viewer, 'Viewer');
    if (event === 'unfriend') await f.disconnect();
    if (event === 'unfollow') await f.unfollow('friend');
    assert.equal(guards.map(release => release()).some(Boolean), true, event);
    if (event.startsWith('source')) assert.equal((await check()).posts[0].sharedFrom, null);
    else await assert.rejects(check(), conflict);
  }
});

test('focused reads without attribution skip unrelated post records and scoped rechecks cannot grow', async () => {
  const f = await fixture();
  await f.publish('viewer', 'Mine');
  await f.publish('friend', 'Member');
  await f.publish('author', 'Unrelated');
  const read = f.store.read.bind(f.store), reads = [];
  f.store.read = key => { reads.push(key); return read(key); };
  for (const [query, count] of [[{ filter: 'Mine' }, 1], [{ filter: 'Friends', authorRef: f.ref('friend') }, 2]]) {
    reads.length = 0;
    let contributors;
    const visible = await f.read(query, { captureContributors: rows => { contributors = rows; } });
    assert.equal(visible.posts.length, 1);
    assert.equal(reads.filter(key => key.includes('/personal-posts-v1/')).length, count);
    reads.length = 0;
    assert.deepEqual(await f.read(query, { contributors }), visible);
    assert.equal(reads.filter(key => key.includes('/personal-posts-v1/')).length, count);
  }
});

test('sparse Friends, Following and Saved at 50 accounts avoid unrelated author lookups and recheck only displayed rows', async t => {
  const f = await fixture(Array.from({ length: 46 }, (_, i) => 'extra' + i));
  for (const name of Object.keys(f.ids)) {
    const post = await f.publish(name, 'From ' + name);
    if (name === 'author') await f.follow(name, post);
    if (name === 'stranger') await f.save(name, post);
  }
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return read(key); };
  for (const [filter, expected] of [['Friends', 'friend'], ['Following', 'author'], ['Saved', 'stranger']]) {
    reads.length = 0;
    let contributors;
    const result = await f.read({ filter }, { captureContributors: refs => { contributors = refs; } });
    assert.deepEqual(result.posts.map(row => row.text), ['From ' + expected]);
    const initial = reads.length;
    const postReads = () => reads.filter(key => key.includes('/personal-posts-v1/')).length;
    assert.equal(postReads(), 2);
    assert.ok(initial <= 30);
    t.diagnostic(filter + ' initial ' + initial + ' posts ' + postReads());
    reads.length = 0;
    assert.deepEqual(await f.read({ filter }, { contributors }), result);
    assert.equal(postReads(), 2);
    assert.ok(reads.length <= 30);
    t.diagnostic(filter + ' recheck ' + reads.length + ' posts ' + postReads());
  }
});

test('unnamed filters preserve only authorized public attributions and retire on relationship or save loss', async () => {
  for (const filter of ['Friends', 'Following', 'Saved']) {
    const f = await fixture(), source = await f.publish('author', 'Off-filter original');
    const post = await f.publish('friend', 'Share', { sharedPostId: source.postId });
    await f.follow('friend', post);
    await f.save('friend', post);
    const guards = [];
    let contributors;
    const snapshot = await f.read({ filter }, { captureContributors: refs => { contributors = refs; } },
      (store, keys) => guards.push(watchPendingRead(store, keys)));
    assert.deepEqual(snapshot.posts.map(p => p.text), ['Share']);
    assert.equal(snapshot.posts[0].sharedFrom.postId, source.postId);
    assert.equal(snapshot.posts[0].saved, true);
    assert.equal(snapshot.posts[0].following, true);
    assert.equal(snapshot.posts[0].friend, true);
    assert.deepEqual(await f.read({ filter }, { contributors }), snapshot);
    if (filter === 'Friends') await f.disconnect();
    if (filter === 'Following') await f.unfollow('friend');
    if (filter === 'Saved') await f.save('friend', post, 'unsave');
    assert.equal(guards.map(release => release()).some(Boolean), true, filter);
    assert.deepEqual(await f.read({ filter }, { contributors }), { posts: [] });
    assert.deepEqual(await f.read({ filter }), { posts: [] });
  }
});

test('Saved excludes neighboring posts, removed links, expired proofs and stale authorizations', async () => {
  const f = await fixture();
  const mine = await f.publish('viewer', 'Private', { audience: 'only-me' });
  const friend = await f.publish('friend', 'Friends', { audience: 'friends' });
  const other = await f.publish('author', 'Public');
  await f.publish('author', 'Never saved');
  for (const [name, post] of [['viewer', mine], ['friend', friend], ['author', other]]) await f.save(name, post);
  const read = async () => (await f.read({ filter: 'Saved' })).posts.map(p => p.text);
  assert.deepEqual(await read(), ['Public', 'Friends', 'Private']);
  await f.discovery.blocks.block(f.ids.author, f.ids.viewer, 'Viewer');
  const [{ id }] = await f.discovery.blocks.list(f.ids.author);
  await f.discovery.blocks.unblock(f.ids.author, id);
  assert.deepEqual(await read(), ['Friends', 'Private']);
  await f.disconnect();
  assert.deepEqual(await read(), ['Private']);
  await f.remove('viewer', mine);
  assert.deepEqual(await read(), []);
});

test('unresolved public links expand only for displayed rows and stop after the resolving batch', async () => {
  const f = await fixture(Array.from({ length: 46 }, (_, i) => 'extra' + i));
  const source = await f.publish('author', 'Original');
  const share = await f.publish('friend', 'Share', { sharedPostId: source.postId });
  const other = await f.publish('stranger', 'Other');
  await f.follow('friend', share);
  await f.follow('stranger', other);
  const read = f.store.read.bind(f.store);
  let count = 0;
  f.store.read = key => {
    if (key.includes('/personal-posts-v1/')) count++;
    return read(key);
  };
  const query = { filter: 'Following' };
  let contributors;
  const snapshot = await f.read(query, { captureContributors: refs => { contributors = refs; } });
  assert.equal(snapshot.posts[1].sharedFrom.postId, source.postId);
  assert.equal(count, 9); // Viewer, two followed authors and one batch of six.
  count = 0;
  assert.deepEqual(await f.read(query, { contributors }), snapshot);
  assert.equal(count, 4);
  for (let i = 0; i < 31; i++) await f.publish('stranger', 'Later ' + i);
  count = 0;
  assert.equal((await f.read(query)).posts.length, 32);
  assert.equal(count, 3);
});

const position = ({ createdAt, postId }) => ({ createdAt, postId });

test('cursor feed traverses tied timestamps after deletion and decorates only in-page saves', async () => {
  const f = await fixture(), entries = [];
  f.posts.now = () => 40;
  for (let i = 0; i < 66; ++i) {
    const name = ['author', 'friend', 'viewer'][i % 3];
    const post = await f.publish(name, 'Post ' + i, { createRequestId: 'cursor_feed_' + i, topic: 'event',
      audience: name === 'author' ? 'public' : name === 'viewer' ? 'only-me' : 'friends' });
    entries.push({ name, post });
  }
  entries.sort((a, b) => a.post.postId < b.post.postId ? -1 : 1);
  for (const { name, post } of [entries[0], entries[65]]) await f.save(name, post);
  const query = { limit: 32, filter: 'Events' };
  const first = await f.read(query);
  assert.equal(first.hasMore, true);
  assert.equal(first.posts[0].saved, true);
  assert.deepEqual(await f.read({ limit: 32 }), first);
  assert.deepEqual((await f.read({})).posts.slice(0, 32), first.posts);
  assert.deepEqual(await f.read({ filter: 'Events' }), { posts: first.posts });
  const before = position(first.posts.at(-1));
  await f.remove(entries[31].name, entries[31].post);
  f.posts.now = () => 41;
  await f.publish('stranger', 'New since opening', { topic: 'event' });
  const second = await f.read({ ...query, before });
  assert.equal(second.hasMore, true);
  const third = await f.read({ ...query, before: position(second.posts.at(-1)) });
  assert.equal(third.hasMore, false);
  assert.equal(third.posts.at(-1).saved, true);
  assert.deepEqual([...first.posts, ...second.posts, ...third.posts].map(position), entries.map(row => position(row.post)));
  assert.deepEqual(await f.read({ ...query, before: position(third.posts.at(-1)) }), { posts: [], hasMore: false });
});

test('cursor feed applies topic and relationship rules before deciding whether another page exists', async () => {
  const f = await fixture();
  await f.publish('author', 'Denied game', { topic: 'game', audience: 'friends' });
  const blocked = await f.publish('stranger', 'Blocked result', { topic: 'result' });
  await f.follow('stranger', blocked);
  await f.discovery.blocks.block(f.ids.stranger, f.ids.viewer, 'Viewer');
  const older = await f.publish('friend', 'Private game', { topic: 'game', audience: 'friends' });
  const latest = await f.publish('friend', 'Announcement', { topic: 'invitation' });
  await f.follow('friend', latest);
  for (let i = 0; i < 30; i++) await f.publish('author', 'Result ' + i, { topic: 'result' });
  const games = await f.read({ filter: 'Games', limit: 32 });
  assert.equal(games.posts.length, 32);
  assert.equal(games.hasMore, false);
  assert.equal(games.posts.at(-1).postId, older.postId);
  const before = position(latest), authorRef = f.ref('friend');
  for (const filter of ['Friends', 'Following']) {
    const query = { filter, before, limit: 32 };
    const data = await f.read(query);
    assert.deepEqual(data, { posts: filter === 'Friends' ? games.posts.slice(-1) : [], hasMore: false });
    assert.deepEqual(await f.read({ ...query, authorRef }), data);
  }
  await f.disconnect();
  await assert.rejects(f.read({ limit: 32, filter: 'Friends', before, authorRef }), conflict);
  await f.unfollow('friend');
  await assert.rejects(f.read({ limit: 32, filter: 'Following', before, authorRef }), conflict);
});

test('cursor feed rechecks only selected shares and their off-topic public originals', async () => {
  const f = await fixture();
  const original = await f.publish('author', 'Original', { topic: 'advice' });
  const shared = await f.publish('friend', 'Related game', { topic: 'game', sharedPostId: original.postId });
  const newer = await f.publish('stranger', 'Outside page', { topic: 'game' });
  const input = { limit: 32, before: position(newer), filter: 'Games' };
  let contributors;
  const first = await f.read(input, { captureContributors: value => { contributors = value; } });
  assert.deepEqual(contributors, [{ owner: f.ids.friend, postId: shared.postId,
    sourceOwner: f.ids.author, sourceId: original.postId }]);
  assert.equal(first.posts[0].sharedFrom.postId, original.postId);
  assert.equal(first.hasMore, false);
  assert.doesNotMatch(JSON.stringify(first), /Original|acct_|sharedPostId/);
  const check = () => f.read(input, { contributors, hasMore: first.hasMore });
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = path => { reads.push(path); return read(path); };
  assert.deepEqual(await check(), first);
  assert.equal(reads.filter(path => path.includes('/personal-posts-v1/')).length, 3);
  await f.discovery.blocks.block(f.ids.author, f.ids.friend, 'Player');
  assert.equal((await check()).posts[0].sharedFrom, null);
  await f.discovery.blocks.block(f.ids.viewer, f.ids.friend, 'Player');
  assert.deepEqual(await check(), { posts: [], hasMore: false });
});

test('cursor feed accepts only an exact bounded ordering key on the supported page queries', async () => {
  const f = await fixture(), before = { postId: 'personal_post_' + 'a'.repeat(64), createdAt: 0 };
  const snapshot = structuredClone(f.store.values);
  for (const input of [{ before }, { limit: 12, before }, { limit: 32, filter: 'Saved' },
    { limit: 32, filter: 'Mine' }, { limit: 32, filter: 'All' }, { limit: 32, authorRef: f.ref('friend') },
    { limit: 32, filter: 'Events', authorRef: f.ref('friend') }, { limit: 32, contributors: [] },
    ...[null, [], {}, { ...before, extra: true }, { ...before, postId: 'x' }, { ...before, createdAt: -1 },
      { ...before, createdAt: 0.5 }, { ...before, createdAt: 8640000000000001 }, { ...before, createdAt: '1' }]
      .map(value => ({ limit: 32, before: value }))]) {
    await assert.rejects(f.read(input), { status: 400 });
  }
  assert.deepEqual(await f.read({ limit: 32, before }), { posts: [], hasMore: false });
  assert.deepEqual(f.store.values, snapshot);
});

test('only the initial timeline scan widens to twelve, keeping scoped rechecks at six', async () => {
  const peers = Array.from({ length: 25 }, (_, i) => 'peer' + i);
  const f = await fixture(peers);
  for (const peer of peers) await f.publish(peer, 'Public');
  let active = 0, peak = 0;
  const read = f.store.read.bind(f.store);
  f.store.read = async path => {
    if (!path.includes('/personal-posts-v1/')) return read(path);
    peak = Math.max(peak, ++active);
    try { return await read(path); }
    finally { --active; }
  };
  for (const limit of [12, 32]) {
    let contributors;
    peak = 0;
    const first = await f.read({ limit }, { captureContributors: value => { contributors = value; } });
    assert.equal(peak, 12);
    peak = 0;
    assert.deepEqual(await f.read({ limit }, { contributors, hasMore: first.hasMore }), first);
    assert.equal(peak, 6);
  }
});
