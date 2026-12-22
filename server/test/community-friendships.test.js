import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { nearbyRoute } from '../src/community-nearby-http.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { CommunityFriendshipStore, createCommunityFriendships } from '../src/community-friendships.js';
import { watchPendingRead } from '../src/pending-read.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {};
  for (const name of ['alice', 'bob', 'other']) ids[name] = await accountHistory.ensureAccount(name);
  const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };
  const manifest = { areas: [areaId], accounts: ['alice', 'bob'].map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const friends = createCommunityFriendships(discovery), records = new CommunityFriendshipStore(store);
  for (const name of ['alice', 'bob']) await discovery.save(name, ids[name], { expectedRevision: 0, areaId, discoverable: true,
    acceptChallenges: true, matching: { bracket: 0, pace: 0, consistency: 'unknown' }, displayName: name, introduction: '', ...preferences });
  async function card(name) {
    const [row] = (await discovery.browse(name, ids[name], { areaId, preferences })).data.players;
    const { listingId, publicationRevision, choice } = row;
    return { target: { kind: 'player', areaId, listingId, publicationRevision }, choice };
  }
  async function choose(name, interested = true) {
    const { target, choice: { revision, choiceVersion } } = await card(name);
    await discovery.interest(name, ids[name], { target, revision, choiceVersion, interested });
  }
  const change = (name, body) => friends.change(name, ids[name], body);
  const list = async (name, watch) => (await friends.list(name, ids[name], {}, watch)).data.friendships;
  async function offer(requestId = 'offer_request') {
    const { target, choice } = await card('alice');
    return { action: 'offer', target, choiceToken: choice.choiceVersion, requestId };
  }
  async function act(name, action, requestId = action + '_request') {
    const [{ revision, friendId }] = await list(name);
    return change(name, { action, requestId, revision, friendId });
  }
  const mutual = async () => { await choose('alice'); await choose('bob'); };
  const connect = async () => { await mutual(); await change('alice', await offer()); await act('bob', 'accept'); };
  return { store, ids, discovery, friends, records, list, change, act, offer, choose, mutual, connect };
}

test('direct contact and mutual interest are not friendship, and only the recipient may accept', async () => {
  const f = await fixture();
  await assert.rejects(f.change('alice', await f.offer()), { status: 409 });
  await f.mutual();
  assert.deepEqual(await f.list('bob'), []);
  const offer = await f.offer();
  for (let i = 0; i < 2; i++) assert.deepEqual((await f.change('alice', offer)).data, { saved: true });
  const [incoming] = await f.list('bob'), [outgoing] = await f.list('alice');
  assert.deepEqual(incoming, { friendId: f.friends.friendId(f.ids.bob, f.ids.alice), status: 'incoming', displayName: 'alice', revision: 1 });
  assert.notEqual(incoming.friendId, outgoing.friendId);
  assert.equal(outgoing.status, 'outgoing');
  await assert.rejects(f.act('alice', 'accept'), { status: 409 });
  await assert.rejects(f.act('bob', 'cancel'), { status: 409 });
  await assert.rejects(f.friends.list('other', f.ids.other, {}), { status: 403 });
  await assert.rejects(f.friends.list('alice', f.ids.bob, {}), { status: 409 });
  assert.equal(await f.friends.accepted(f.ids.bob, f.ids.alice), false);
  await f.act('bob', 'accept');
  assert.equal(await f.friends.friendAlias(f.ids.bob, f.ids.alice), 'alice');
  await f.choose('alice', false);
  assert.equal(await f.friends.friendAlias(f.ids.bob, f.ids.alice), 'Nearby player');
  assert.equal((await f.list('bob'))[0].status, 'friends');
  await f.act('alice', 'unfriend');
  assert.equal(await f.friends.accepted(f.ids.bob, f.ids.alice), false);
});

test('cancellation and decline cannot be replayed into a new friendship', async () => {
  const f = await fixture();
  await f.mutual();
  const offer = await f.offer();
  await f.change('alice', offer);
  const [{ friendId, revision }] = await f.list('bob');
  await f.act('bob', 'decline');
  await assert.rejects(f.change('alice', offer), { status: 409 });
  await f.change('alice', await f.offer('another_offer'));
  await assert.rejects(f.change('bob', { action: 'accept', friendId, revision, requestId: 'stale_accept' }), { status: 409 });
  await f.act('alice', 'cancel');
  assert.deepEqual(await f.list('bob'), []);
});

test('either side blocking suppresses both peers and unblocking needs fresh matching and consent', async () => {
  const f = await fixture();
  await f.connect();
  const { alice, bob } = f.ids;
  await f.discovery.blocks.block(bob, alice, 'alice');
  assert.deepEqual(await f.list('bob'), []);
  assert.deepEqual(await f.list('alice'), []);
  const [{ id }] = await f.discovery.blocks.list(bob);
  await f.discovery.blocks.unblock(bob, id);
  assert.equal(await f.friends.accepted(alice, bob), false);
  await f.mutual();
  assert.deepEqual(await f.list('bob'), []);
  await f.change('alice', await f.offer('fresh_offer'));
  assert.equal(await f.friends.accepted(alice, bob), false);
  await f.act('bob', 'accept');
  assert.equal(await f.friends.accepted(alice, bob), true);
});

test('live retirement and manifest-independent export and erasure retain no peer IDs', async () => {
  const f = await fixture();
  await f.connect();
  const { alice, bob } = f.ids;
  const guards = [];
  await f.list('alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  const exported = await f.records.export(bob);
  assert.deepEqual(exported, [{ friendId: f.friends.friendId(bob, alice), status: 'friends', revision: 2 }]);
  await new CommunityFriendshipStore(f.store).erase(alice);
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.equal(await f.records.pending(alice), false);
  assert.deepEqual(await f.records.export(bob), []);
  assert.deepEqual(await f.list('bob'), []);
  await assert.rejects(f.change('alice', await f.offer('new_offer')), { status: 409 });
});

test('a blocked pending request is retired even if unblocked and matched again', async () => {
  const f = await fixture();
  await f.mutual();
  const old = await f.offer();
  await f.change('alice', old);
  const [{ friendId, revision }] = await f.list('bob');
  const { alice, bob } = f.ids;
  const watches = [];
  await f.list('bob', (store, keys) => watches.push(watchPendingRead(store, keys)));
  await f.discovery.blocks.block(alice, bob, 'bob');
  assert.ok(watches.map(finish => finish()).some(Boolean));
  await f.discovery.blocks.unblock(alice, (await f.discovery.blocks.list(alice))[0].id);
  await f.mutual();
  await assert.rejects(f.change('bob', { action: 'accept', revision, friendId, requestId: 'accept_old' }), { status: 409 });
  await assert.rejects(f.change('alice', old), { status: 409 });
  await f.change('alice', await f.offer('fresh_after_block'));
  await f.act('bob', 'accept');
  await f.act('alice', 'unfriend');
  await f.change('alice', await f.offer('friend_again'));
  assert.equal(await f.friends.accepted(alice, bob), false);
  await f.act('bob', 'accept');
  assert.equal(await f.friends.accepted(alice, bob), true);
});

test('an interrupted offer cannot recreate a pair after either account is erased', async () => {
  for (const name of ['alice', 'bob']) {
    const f = await fixture();
    await f.mutual();
    const update = f.store.update.bind(f.store);
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    f.store.update = async (path, change, options) => {
      if (!path.includes('/friend-pairs-v1/')) return update(path, change, options);
      f.store.update = update;
      return update(path, change, { beforeWrite: async () => {
        await options.beforeWrite();
        entered.resolve(); await release.promise;
      } });
    };
    const rejected = assert.rejects(f.change('alice', await f.offer()));
    await entered.promise;
    try { await f.records.erase(f.ids[name]); } finally { release.resolve(); }
    await rejected;
    const other = name === 'alice' ? 'bob' : 'alice';
    assert.deepEqual(await f.list(other), []);
    assert.deepEqual(await f.records.export(f.ids[other]), []);
  }
});

test('pending lists and authority snapshots are revoked on unfriend without exposing withdrawn aliases', async () => {
  const f = await fixture();
  await f.connect();
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const { alice, bob } = f.ids;
  const watches = [];
  assert.equal(await f.friends.friendAlias(alice, bob, undefined, (store, keys) => watches.push(watchPendingRead(store, keys))), 'bob');
  const original = f.discovery.currentFriendMatch.bind(f.discovery);
  f.discovery.currentFriendMatch = async (...args) => {
    f.discovery.currentFriendMatch = original;
    const match = await original(...args);
    entered.resolve(); await resume.promise;
    return match;
  };
  const rejected = assert.rejects(f.list('alice'), { status: 409 });
  await entered.promise;
  try { await f.act('bob', 'unfriend'); } finally { resume.resolve(); }
  await rejected;
  assert.ok(watches.map(finish => finish()).some(Boolean));
  assert.equal(await f.friends.friendAlias(alice, bob), null);
});

test('only negotiated matched cards include the viewer’s current friendship status', async () => {
  const f = await fixture();
  const path = '/api/community/nearby/browse';
  async function browse(name, version = '1', enabled = true) {
    const result = await nearbyRoute({
      req: { url: path, method: 'POST', headers: { 'x-nearby-matching': '1', 'x-account-target': f.ids[name],
        'content-type': 'application/json', ...(version ? { 'x-community-friendships': version } : {}) } },
      url: { pathname: path }, verifySubject: () => name, service: f.discovery, friends: enabled ? f.friends : undefined,
      readBody: () => ({ areaId: 'fixture-salem', preferences: { availability: [], deckExpectations: [] } }), admit: () => true,
    });
    if (version === '2') return result.status;
    assert.equal(result.status, 200);
    const [card] = result.data.data.players;
    assert.equal(Object.hasOwn(card, 'friendId'), false);
    return card.friendship;
  }
  await f.mutual();
  assert.equal(await browse('alice'), undefined);
  await f.change('alice', await f.offer());
  assert.equal(await browse('alice'), 'outgoing');
  assert.equal(await browse('bob'), 'incoming');
  assert.equal(await browse('bob', null), undefined);
  assert.equal(await browse('bob', '1', false), undefined);
  assert.equal(await browse('bob', '2'), 400);
  await f.act('bob', 'accept');
  assert.equal(await browse('alice'), 'friends');
  await f.choose('bob', false);
  assert.equal(await browse('alice'), undefined);
});
