import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';
import { CommunityFriendshipStore, friendId } from '../src/community-friendships.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore();
  let serial = 0, now = 0;
  const accountHistory = new AccountHistory({ store, createId: () => 'latest_' + ++serial });
  const peers = Array.from({ length: 25 }, (_, i) => 'peer' + i);
  const ids = {};
  for (const subject of ['viewer', 'friend', 'sharer', 'origin', 'closedOrigin', 'stale', 'blocked',
    'reverse', 'private', 'outsider', 'closed', ...peers]) ids[subject] = await accountHistory.ensureAccount(subject);
  const accounts = Object.entries(ids).map(([providerSubject, accountId]) => ({ providerSubject, accountId }));
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  const { posts, follows } = createCommunitySocial(discovery, () => now);
  const pairs = new CommunityFriendshipStore(store);
  for (const peer of [ids.friend, ids.origin]) {
    await pairs.register(ids.viewer, peer);
    await pairs.save(ids.viewer, peer, null, { state: 'friends', from: ids.viewer, to: peer, profiles: [1, 1],
      versions: [0, 0], last: 'a'.repeat(64), offers: ['a'.repeat(64)], revision: 1 });
  }
  async function publish(subject, time, text, extra) {
    now = time;
    return (await posts.publish(subject, ids[subject], { text, createRequestId: 'latest_order_' + ++serial,
      audience: 'public', ...extra })).data.post;
  }
  const source = await publish('origin', 1, 'Original outside preview');
  const closedSource = await publish('closedOrigin', 2, 'Denied original');
  await publish('stale', 3, 'Denied older owner');
  // Both originals are older than 25 eligible authors, beyond three batches.
  for (const peer of peers.slice(10)) await publish(peer, 4, 'Older ' + peer);
  const tied = [];
  for (const peer of peers.slice(0, 10)) tied.push(await publish(peer, 10, 'Tied ' + peer));
  const shared = await publish('sharer', 11, 'Shared', { sharedPostId: source.postId });
  await publish('sharer', 12, 'Share unavailable', { sharedPostId: closedSource.postId });
  await publish('friend', 13, 'Member only', { audience: 'friends' });
  await publish('viewer', 14, 'Mine', { audience: 'only-me' });
  await publish('friend', 15, 'Denied even to friends', { audience: 'only-me' });
  await publish('private', 16, 'Denied private', { audience: 'only-me' });
  await publish('outsider', 17, 'Denied non-friend', { audience: 'friends' });
  for (const subject of ['blocked', 'reverse', 'closed']) await publish(subject, 18, 'Denied ' + subject);
  await discovery.blocks.block(ids.viewer, ids.blocked, 'Player');
  await discovery.blocks.block(ids.reverse, ids.viewer, 'Player');
  const authorRef = friendId(ids.viewer, ids.sharer);
  await follows.follow('viewer', ids.viewer, { action: 'follow', postId: shared.postId, authorRef, requestId: 'latest_follow' });
  await posts.save('viewer', ids.viewer, { action: 'save', postId: shared.postId, authorRef, requestId: 'latest_save' });

  // Model retained rows during account closure, including an old unavailable
  // author and an unavailable original discovered only through a recent share.
  const unavailable = new Set([ids.closed, ids.stale, ids.closedOrigin]);
  const available = accountHistory.isAccountAvailable.bind(accountHistory);
  const checked = new Set();
  accountHistory.isAccountAvailable = async id => {
    checked.add(id);
    return !unavailable.has(id) && available(id);
  };
  const read = async (input, options) => (await posts.read('viewer', ids.viewer, input, undefined, options)).data;
  return { ids, peers, checked, unavailable, source, shared, tied, read, publish, blocks: discovery.blocks };
}

async function compare(f) {
  const full = await f.read({});
  let contributors;
  const preview = await f.read({ limit: 12 }, { captureContributors: value => { contributors = value; } });
  assert.deepEqual(preview, { posts: full.posts.slice(0, 12), hasMore: full.posts.length > 12 });
  assert.equal(contributors.length, preview.posts.length);
  assert.doesNotMatch(JSON.stringify(preview), /Denied|acct_|sharedPostId/);
  const recheck = () => f.read({ limit: 12 }, { contributors, hasMore: preview.hasMore });
  assert.deepEqual(await recheck(), preview);
  return { preview, contributors, recheck };
}

test('Latest orders only authorized rows across the cutoff including ties, own posts and older share sources', async () => {
  const f = await fixture();
  const { preview, contributors } = await compare(f);
  assert.equal(preview.hasMore, true);
  const [own, friend, deniedSource, shared, ...tied] = preview.posts;
  assert.equal(own.mine, true);
  assert.equal(own.audience, 'only-me');
  assert.equal(friend.friend, true);
  assert.equal(friend.audience, 'friends');
  assert.equal(deniedSource.sharedFrom, null);
  assert.equal(shared.saved, true);
  assert.equal(shared.following, true);
  assert.equal(shared.sharedFrom.postId, f.source.postId);
  assert.equal(shared.postId, f.shared.postId);
  assert.equal(contributors[3].sourceOwner, f.ids.origin);
  assert.ok(!preview.posts.some(row => row.postId === f.source.postId));
  assert.deepEqual(tied.map(row => row.postId), f.tied.map(row => row.postId).sort().slice(0, 8));
});

test('Latest requires an eligible thirteenth row even when older accounts retain inaccessible posts', async () => {
  const f = await fixture();
  for (const peer of f.peers.slice(8)) f.unavailable.add(f.ids[peer]);
  // Exactly twelve visible rows plus one older public original.
  const more = await compare(f);
  assert.equal(more.preview.hasMore, true);
  f.unavailable.add(f.ids.origin);
  const exact = await compare(f);
  assert.equal(exact.preview.posts.length, 12);
  assert.equal(exact.preview.hasMore, false);
  assert.equal(exact.preview.posts.find(row => row.postId === f.shared.postId).sharedFrom, null);
  f.unavailable.add(f.ids.friend);
  const short = await compare(f);
  assert.equal(short.preview.posts.length, 11);
  assert.equal(short.preview.hasMore, false);
});

test('Latest rechecks keep the original scope while enforcing original or sharer access loss', async () => {
  const f = await fixture();
  const { preview, recheck } = await compare(f);
  await f.publish('peer12', 100, 'Later outside snapshot');
  assert.deepEqual(await recheck(), preview);
  await f.blocks.block(f.ids.origin, f.ids.sharer, 'Player');
  const changed = await recheck();
  assert.deepEqual(changed, { ...preview, posts: preview.posts.map(row => row.postId === f.shared.postId
    ? { ...row, sharedFrom: null } : row) });
  f.unavailable.add(f.ids.sharer);
  assert.deepEqual((await recheck()).posts, preview.posts.filter(row => row.authorRef !== friendId(f.ids.viewer, f.ids.sharer)));
});

test('Latest skips unrelated old account lookups while resolving off-page public originals', async () => {
  const f = await fixture();
  await f.read({ limit: 12 });
  assert.ok(f.checked.has(f.ids.origin));
  assert.ok(f.checked.has(f.ids.closedOrigin));
  assert.ok(!f.checked.has(f.ids.stale));
  assert.ok(f.peers.slice(10).some(peer => !f.checked.has(f.ids[peer])));
});
