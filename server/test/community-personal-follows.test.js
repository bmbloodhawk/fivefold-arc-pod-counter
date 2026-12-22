import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunityFriendships } from '../src/community-friendships.js';
import { CommunityPersonalPosts } from '../src/community-personal-posts.js';
import { CommunityPersonalFollows, CommunityPersonalFollowStore } from '../src/community-personal-follows.js';
import { watchPendingRead } from '../src/pending-read.js';
import { friendId } from '../src/community-friendship-store.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['author', 'viewer', 'other']) accounts.push({ providerSubject, accountId: await accountHistory.ensureAccount(providerSubject) });
  const [author, viewer, other] = accounts.map(item => item.accountId);
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  const friends = createCommunityFriendships(discovery);
  const follows = new CommunityPersonalFollows({ discovery, friends });
  const posts = new CommunityPersonalPosts({ discovery, friends, follows });
  const records = new CommunityPersonalFollowStore(store);
  const publish = async (audience, text = audience) => (await posts.publish('author', author,
    { createRequestId: 'submit_' + text, text, audience })).data.post;
  const read = async watch => (await posts.read('viewer', viewer, {}, watch)).data.posts;
  const manage = async watch => (await follows.following('viewer', viewer, {}, watch)).data.following;
  const send = input => follows.follow('viewer', viewer, input);
  const { postId } = await publish('public');
  const [{ authorRef }] = await read();
  const follow = { action: 'follow', postId, authorRef, requestId: 'follow_0001' };
  const unfollow = { action: 'unfollow', authorRef, requestId: 'unfollow_001' };
  return { store, discovery, author, viewer, other, friends, follows, posts, records, publish, read, manage, send, follow, unfollow };
}

test('only the current public post and viewer-specific reference permit a private follow', async () => {
  const f = await fixture();
  const { author, viewer, other, follow, unfollow } = f;
  for (const audience of ['friends', 'only-me']) {
    const post = await f.publish(audience);
    await assert.rejects(f.send({ ...follow, postId: post.postId }), { status: 409 });
  }
  await assert.rejects(f.send({ ...follow, owner: author }), { status: 400 });
  await assert.rejects(f.send({ ...follow, authorRef: f.friends.friendId(viewer, other) }), { status: 409 });
  await assert.rejects(f.follows.follow('other', other, follow), { status: 409 });
  await assert.rejects(f.follows.follow('other', viewer, follow), { status: 409 });
  const releases = [];
  const watch = (store, keys) => releases.push(watchPendingRead(store, keys));
  assert.equal((await f.read(watch))[0].following, undefined);
  for (let i = 0; i < 2; i++) assert.deepEqual((await f.send(follow)).data, { saved: true });
  assert.ok(releases.splice(0).map(release => release()).some(Boolean));
  assert.equal(await f.friends.accepted(viewer, author), false);
  assert.deepEqual(await f.records.export(author), []);
  assert.deepEqual(await f.records.export(viewer), [{ authorRef: follow.authorRef }]);
  const rows = await f.read();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].following, true);
  assert.equal(rows[0].friend, undefined);
  assert.deepEqual(await f.manage(), [{ authorRef: follow.authorRef, author: rows[0].author }]);
  await f.posts.remove('author', author, { postId: follow.postId });
  assert.deepEqual(await f.read(), []);
  assert.equal((await f.manage(watch)).length, 1);
  await f.send(unfollow);
  assert.ok(releases.splice(0).map(release => release()).some(Boolean));
  assert.deepEqual(await f.manage(), []);
  await assert.rejects(f.send(follow), { status: 409 });
});

test('block epochs retire both directions, replay cannot resurrect consent and fresh intent can follow again', async () => {
  for (const reverse of [false, true]) {
    const f = await fixture(), { author, viewer, discovery, follow } = f;
    const [a, b] = reverse ? [author, viewer] : [viewer, author];
    await f.send(follow);
    await discovery.blocks.block(a, b, 'Player');
    assert.deepEqual(await f.manage(), []);
    assert.deepEqual(await f.records.export(viewer), []);
    await discovery.blocks.unblock(a, (await discovery.blocks.list(a))[0].id);
    assert.deepEqual(await f.manage(), []);
    await assert.rejects(f.send(follow), { status: 409 });
    await f.send({ ...follow, requestId: 'after_unblock' });
    assert.equal((await f.read())[0].following, true);
    await f.send(f.unfollow);
    await assert.rejects(f.send(follow), { status: 409 });
  }
});

test('account erasure works without a manifest and fences held publication in either direction', async () => {
  for (const side of ['viewer', 'author']) {
    const f = await fixture(), saved = f.store.update.bind(f.store);
    const held = Promise.withResolvers(), resume = Promise.withResolvers();
    f.store.update = async (path, change, options) => {
      if (!path.includes('personal-follows-v1')) return saved(path, change, options);
      return saved(path, change, { beforeWrite: async () => {
        await options?.beforeWrite?.();
        if ((await f.store.read(path))?.peers) {
          f.store.update = saved; held.resolve(); await resume.promise;
        }
      } });
    };
    const rejected = assert.rejects(f.send(f.follow));
    await held.promise;
    const repository = new CommunityPersonalFollowStore(f.store);
    try { await repository.erase(f[side]); } finally { resume.resolve(); }
    await rejected;
    assert.equal(await repository.pending(f[side]), false);
    assert.deepEqual(await repository.export(f[side === 'viewer' ? 'author' : 'viewer']), []);
    await assert.rejects(f.send(f.follow), { status: 409 });
  }
});

test('author erasure clears follower controls and retires their management and feed snapshots', async () => {
  const f = await fixture(), open = [], feed = [];
  await f.send(f.follow);
  const watch = releases => (store, keys) => releases.push(watchPendingRead(store, keys));
  assert.equal((await f.manage(watch(open))).length, 1);
  assert.equal((await f.read(watch(feed)))[0].following, true);
  assert.deepEqual((await f.follows.following('author', f.author, {})).data.following, []);
  const cleanup = new CommunityPersonalFollowStore(f.store);
  await cleanup.erase(f.author);
  assert.ok(open.map(release => release()).some(Boolean));
  assert.ok(feed.map(release => release()).some(Boolean));
  assert.deepEqual(await f.manage(), []);
  assert.deepEqual(await cleanup.export(f.viewer), []);
  assert.equal((await f.read())[0].following, undefined);
  for (const [path, value] of f.store.values) {
    if (path.includes('personal-follows-v1')) assert.ok(!JSON.stringify(value).includes(f.author));
  }
});

test('follow selection batches only scoped owners in order and drains both block checks on error', async () => {
  const viewer = 'acct_viewer', owners = Array.from({ length: 10 }, (_, i) => 'acct_owner' + i);
  const discovery = { history: { store: new MemoryAccountHistoryStore() }, manifest: { accounts: new Set(owners.slice(0, 9)) } };
  const follows = new CommunityPersonalFollows({ discovery });
  const outgoing = Object.fromEntries(owners.map(owner => [friendId(viewer, owner), { owner, epochs: [0, 0] }]));
  follows.repository.read = async () => ({ outgoing });
  const scope = new Set(owners.slice(1)), watched = [], guards = [];
  let active = 0, peak = 0, fail = false;
  follows.repository.blocks.matchingVersion = async (a, b) => {
    if (fail && a === viewer) throw new Error('blocked read');
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    if (a === owners[1]) await new Promise(resolve => setImmediate(resolve));
    active--;
    return a === owners[2] ? null : 0;
  };
  const select = () => follows.selected(viewer, finish => guards.push(finish), (_, [owner]) => watched.push(owner), scope);
  try {
    const result = await select();
    assert.equal(peak, 12);
    assert.deepEqual(watched, owners.slice(1, 9));
    assert.deepEqual([...result], watched.filter(owner => owner !== owners[2]).map(owner => friendId(viewer, owner)));
    assert.equal(guards.length, 16);
    fail = true;
    watched.length = 0;
    await assert.rejects(select(), /blocked read/);
    assert.equal(active, 0);
    assert.deepEqual(watched, owners.slice(1, 7));
  } finally { guards.forEach(finish => finish()); }
});
