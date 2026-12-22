import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { CommunityFriendshipStore, createCommunityFriendships, friendId } from '../src/community-friendships.js';
import { CommunityPersonalFollows } from '../src/community-personal-follows.js';
import { CommunityPersonalPosts } from '../src/community-personal-posts.js';

async function fixture(count = 3) {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const accounts = [];
  for (let i = 0; i <= count; i++) {
    const providerSubject = i ? 'peer' + i : 'viewer';
    accounts.push({ providerSubject, accountId: await history.ensureAccount(providerSubject) });
  }
  const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { areas: [areaId], accounts } });
  const friends = createCommunityFriendships(discovery), records = new CommunityFriendshipStore(store);
  const follows = new CommunityPersonalFollows({ discovery, friends });
  const posts = new CommunityPersonalPosts({ discovery, friends, follows });
  const [viewer, ...peers] = accounts.map(row => row.accountId);
  async function register(i, state = 'friends') {
    const { providerSubject, accountId } = accounts[i];
    await records.register(viewer, accountId);
    if (state) await records.save(viewer, accountId, null, {
      state, from: accountId, to: viewer, revision: 1, versions: [0, 0], profiles: [1, 1],
      last: 'a'.repeat(64), offers: ['a'.repeat(64)],
    });
    const { data: { post } } = await posts.publish(providerSubject, accountId,
      { audience: 'public', createRequestId: 'public_post', text: 'Invitation' });
    await follows.follow('viewer', viewer, { action: 'follow', postId: post.postId,
      authorRef: friendId(viewer, accountId), requestId: 'follow_peer_' + i });
  }
  async function alias() {
    const names = accounts.slice(0, 2);
    for (const { providerSubject, accountId } of names) {
      await discovery.save(providerSubject, accountId, { ...preferences, areaId, displayName: providerSubject,
        introduction: '', acceptChallenges: true, discoverable: true, expectedRevision: 0,
        matching: { bracket: 3, pace: 8, consistency: 'medium' } });
    }
    const choose = async (i, interested) => {
      const { providerSubject, accountId } = names[i];
      const [row] = (await discovery.browse(providerSubject, accountId, { areaId, preferences })).data.players;
      const { listingId, publicationRevision, choice: { revision, choiceVersion } } = row;
      await discovery.interest(providerSubject, accountId, { target: { kind: 'player', areaId, listingId, publicationRevision },
        revision, choiceVersion, interested });
    };
    await choose(0, true);
    await choose(1, true);
    return () => choose(1, false);
  }
  const read = (name, options, body = {}) => {
    const watch = options?.contributors ? () => assert.fail('Recheck installed a new live watcher') : undefined;
    const service = name === 'list' ? friends : follows;
    return service[name]('viewer', viewer, body, watch, options).then(result => result.data);
  };
  return { store, discovery, friends, follows, viewer, peers, register, alias, read };
}

test('only displayed relationships contribute to rechecks, in manifest order with no input override', async () => {
  const f = await fixture(), [first, second, third] = f.peers;
  await f.register(2, 'pending');
  await f.register(1);
  for (const name of ['list', 'following']) {
    const input = { contributors: [first] };
    await assert.rejects(f.read(name, undefined, input), { status: 400 });
    let contributors;
    const snapshot = await f.read(name, { captureContributors: ids => { contributors = ids; } });
    assert.deepEqual(contributors, [first, second]);
    const refs = name === 'list' ? snapshot.friendships.map(row => row.friendId) : snapshot.following.map(row => row.authorRef);
    assert.deepEqual(refs, [first, second].map(peer => friendId(f.viewer, peer)));
    if (name === 'list') assert.deepEqual(snapshot.friendships.map(row => row.status), ['friends', 'incoming']);
    assert.deepEqual(await f.read(name, { contributors: [second, first] }), snapshot);
    for (const invalid of [null, [first, first], [f.viewer], ['acct_stale']]) {
      await assert.rejects(f.read(name, { contributors: invalid }), { status: 409 });
    }
  }
  await f.register(3);
  for (const name of ['list', 'following']) {
    const key = name === 'list' ? 'friendships' : name;
    assert.equal((await f.read(name, { contributors: [first, second] }))[key].length, 2);
    assert.equal((await f.read(name))[key].length, 3);
    f.discovery.manifest.accounts.delete(third);
    await assert.rejects(f.read(name, { contributors: [third] }), { status: 409 });
    f.discovery.manifest.accounts.add(third);
  }
});

test('scoped reads reauthorize names, friendship, unfollow and both block directions', async () => {
  const f = await fixture(), [peer, second, third] = f.peers;
  const unmatch = await f.alias();
  await f.register(1);
  const options = { contributors: [peer] };
  const names = async () => [(await f.read('list', options)).friendships[0].displayName,
    (await f.read('following', options)).following[0].author];
  assert.deepEqual(await names(), ['peer1', 'peer1']);
  await unmatch();
  const ref = friendId(f.viewer, peer);
  const label = 'Player ' + ref.slice(0, 8);
  assert.deepEqual(await names(), [label, label]);
  await f.friends.change('viewer', f.viewer, { action: 'unfriend', friendId: ref, revision: 1, requestId: 'stop_friendship' });
  assert.deepEqual(await f.read('list', options), { friendships: [] });
  assert.equal((await f.read('following', options)).following[0].author, 'Player ' + ref.slice(0, 8));
  await f.follows.follow('viewer', f.viewer, { action: 'unfollow', authorRef: ref, requestId: 'stop_follow' });
  await f.register(2);
  await f.register(3);
  await f.discovery.blocks.block(f.viewer, second, 'Second');
  await f.discovery.blocks.block(third, f.viewer, 'Viewer');
  for (const name of ['list', 'following']) {
    const key = name === 'list' ? 'friendships' : name;
    assert.deepEqual((await f.read(name, { contributors: f.peers }))[key], []);
  }
});

test('50-account fixture skips unrelated pairs and invalidated follows without expanding the visible set', async () => {
  const f = await fixture(49);
  for (let i = 1; i <= 49; i++) {
    await f.register(i, i === 1 ? 'friends' : null);
    if (i > 1) await f.discovery.blocks.block(f.peers[i - 1], f.viewer, 'Viewer');
  }
  const read = f.store.read.bind(f.store), reads = [];
  f.store.read = key => { reads.push(key); return read(key); };
  for (const name of ['list', 'following']) {
    let contributors;
    reads.length = 0;
    const first = await f.read(name, { captureContributors: ids => { contributors = ids; } });
    assert.deepEqual(contributors, [f.peers[0]]);
    const initial = reads.length;
    reads.length = 0;
    assert.deepEqual(await f.read(name, { contributors }), first);
    assert.equal(reads.filter(key => key.includes('/friend-pairs-v1/')).length, 1);
    assert.deepEqual([initial, reads.length], name === 'list' ? [66, 18] : [120, 24]);
  }
});
