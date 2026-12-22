import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };
async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const ids = {}, names = ['alice', 'bob', 'carol'];
  for (const name of names) ids[name] = await accountHistory.ensureAccount(name);
  const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };
  const manifest = { areas: [areaId], accounts: names.map(providerSubject => ({ providerSubject, accountId: ids[providerSubject] })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  let clock = 10;
  const { messages, friends } = createCommunitySocial(discovery, () => ++clock);
  for (const name of ['alice', 'bob']) await discovery.save(name, ids[name], { expectedRevision: 0, areaId, discoverable: true,
    acceptChallenges: true, matching: { bracket: 0, pace: 0, consistency: 'unknown' }, displayName: name, introduction: '', ...preferences });
  async function card(name) {
    const [{ listingId, publicationRevision, choice }] = (await discovery.browse(name, ids[name], { areaId, preferences })).data.players;
    return { target: { kind: 'player', areaId, listingId, publicationRevision }, choiceToken: choice.choiceVersion };
  }
  async function choose(name, interested = true) {
    const { target, choiceToken: choiceVersion } = await card(name);
    await discovery.interest(name, ids[name], { target, revision: 1, choiceVersion, interested });
  }
  const mutual = async () => { await choose('alice'); await choose('bob'); };
  const connect = async () => {
    await friends.change('alice', ids.alice, { ...await card('alice'), action: 'offer', requestId: 'offer_message' });
    await friends.change('bob', ids.bob, { action: 'accept', requestId: 'accept_message', revision: 1, friendId: ref('bob') });
  };
  const ref = name => friends.friendId(ids[name], name === 'alice' ? ids.bob : ids.alice);
  const call = async (name, method, body, watch) => (await messages[method](name, ids[name], body, watch)).data;
  const open = (name, watch) => call(name, 'messages', { friendId: ref(name) }, watch);
  const send = (name, { friendId, sendToken }, text = 'Good game', requestId = 'message_1') =>
    call(name, 'send', { friendId, sendToken, text, requestId });
  return { ids, store, discovery, messages, friends, ref, card, choose, mutual, connect, call, open, send };
}

test('only current matches and friends can send, both participants retain read-only history after loss without old names', async () => {
  const f = await fixture();
  await f.choose('alice');
  await assert.rejects(f.open('alice'), conflict);
  await assert.rejects(f.call('bob', 'messages', await f.card('bob')), conflict);
  await f.choose('bob');
  const start = await f.card('alice');
  const alice = await f.call('alice', 'messages', start);
  assert.equal(alice.friendId, f.ref('alice'));
  assert.equal(alice.displayName, 'bob');
  assert.equal(alice.canSend, true);
  const guards = [], watch = (store, keys) => guards.push(watchPendingRead(store, keys));
  await f.open('bob', watch);
  assert.deepEqual(await f.send('alice', alice), { saved: true });
  assert.ok(guards.map(finish => finish()).some(Boolean));
  await f.send('alice', alice);
  await assert.rejects(f.send('alice', alice, 'Other text'), conflict);
  const bob = await f.open('bob');
  assert.equal(bob.messages.length, 1);
  assert.equal(bob.messages[0].mine, false);
  await assert.rejects(f.call('carol', 'messages', { friendId: alice.friendId }), conflict);
  await assert.rejects(f.open('carol'), conflict);
  await f.send('bob', bob, 'Thanks!');
  await f.choose('alice', false);
  await assert.rejects(f.call('alice', 'messages', start), conflict);
  for (const name of ['alice', 'bob']) {
    const reopened = await f.open(name);
    assert.equal(reopened.canSend, false);
    assert.match(reopened.displayName, /^Player [a-f0-9]{8}$/);
    assert.deepEqual(reopened.messages.map(row => row.text), ['Good game', 'Thanks!']);
    assert.deepEqual(reopened.messages.map(row => row.mine), [name === 'alice', name === 'bob']);
    const inbox = await f.call(name, 'inbox', {});
    assert.deepEqual(inbox.conversations, [{ friendId: reopened.friendId, displayName: reopened.displayName, updatedAt: reopened.messages.at(-1).createdAt }]);
  }
  await assert.rejects(f.send('alice', alice, 'More', 'message_3'), conflict);
  await f.mutual();
  await assert.rejects(f.send('alice', alice, 'Stale token', 'message_4'), conflict);
});

test('recipient settings retire sender snapshots and block stale grants across close and reopen', async () => {
  const f = await fixture();
  await f.mutual();
  const guards = [];
  const alice = await f.open('alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  const receive = (value, revision) => f.call('bob', 'receive', { receive: value, revision });
  await receive('friends', 0);
  await receive('friends', 0);
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.equal((await f.open('alice')).canSend, false);
  await assert.rejects(f.send('alice', alice), conflict);
  await f.connect();
  await f.choose('alice', false);
  const friend = await f.open('alice');
  assert.equal(friend.canSend, true);
  await f.send('alice', friend);
  await receive('off', 1);
  await assert.rejects(receive('matches', 0), conflict);
  assert.equal((await f.open('alice')).canSend, false);
  assert.equal((await f.open('bob')).canSend, true);
  await receive('matches', 2);
  await assert.rejects(f.send('alice', friend, 'Stale', 'message_2'), conflict);
  await f.friends.change('bob', f.ids.bob, { action: 'unfriend', friendId: f.ref('bob'), revision: 2, requestId: 'remove_friend' });
  assert.equal((await f.open('alice')).canSend, false);
});

test('either block direction closes both snapshots, preserves history, and prevents stale contact after unblock', async () => {
  for (const actor of ['alice', 'bob']) {
    const f = await fixture();
    await f.mutual();
    const alice = await f.open('alice');
    await f.send('alice', alice);
    const { friendId, sendToken } = await f.open(actor);
    await assert.rejects(f.call(actor, 'block', { friendId, sendToken, postId: 'extra' }), { status: 400 });
    assert.deepEqual(await f.call(actor, 'block', { friendId, sendToken }), { blocked: true });
    for (const name of ['alice', 'bob']) {
      const view = await f.open(name);
      assert.equal(view.messages.length, 1);
      if (name === actor) assert.equal(view.sendToken, null);
      else assert.match(view.sendToken, /^[a-f0-9]{64}$/);
      assert.equal(view.canSend, false);
    }
    await f.discovery.blocks.unblock(f.ids[actor], (await f.discovery.blocks.list(f.ids[actor]))[0].id);
    assert.equal((await f.open('alice')).canSend, false);
    await f.mutual();
    await assert.rejects(f.call(actor, 'block', { friendId, sendToken }), conflict);
    await assert.rejects(f.send('alice', alice, 'Stale', 'message_2'), conflict);
  }
});

test('owner-only export and erasure work with discovery absent, including terminal fencing of delayed sends', async () => {
  const f = await fixture();
  await f.mutual();
  const alice = await f.open('alice');
  await f.send('alice', alice);
  await f.send('bob', await f.open('bob'), 'Private answer');
  const offline = socialAccountData(f.store);
  const owned = await offline.export(f.ids.alice);
  assert.equal(owned.personalMessages[0].messages.length, 1);
  assert.ok(!JSON.stringify(owned).includes('Private answer'));
  const record = f.messages.repository;
  const fresh = await f.open('bob');
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    if (path.includes('personal-messages-v1/')) {
      f.store.update = update;
      await record.erase(f.ids.alice);
    }
    return update(path, change, options);
  };
  await assert.rejects(f.send('bob', fresh, 'Late', 'message_late'), conflict);
  assert.equal(await record.pending(f.ids.alice), false);
  assert.deepEqual((await f.call('bob', 'inbox', {})).conversations, []);
  assert.ok(!JSON.stringify([...f.store.values]).includes('Private answer'));
  assert.equal((await offline.export(f.ids.bob)).personalMessages, undefined);
});

test('recipient pause during a delayed pair write withdraws the unconfirmed message only', async () => {
  const f = await fixture();
  await f.mutual();
  const alice = await f.open('alice');
  await f.send('alice', alice);
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    if (path.includes('personal-messages-v1/')) {
      f.store.update = update;
      return update(path, change, { beforeWrite: async () => {
        await options.beforeWrite();
        await f.call('bob', 'receive', { revision: 0, receive: 'off' });
      } });
    }
    return update(path, change, options);
  };
  await assert.rejects(f.send('alice', alice, 'Too late', 'message_02'), conflict);
  assert.deepEqual((await f.open('bob')).messages.map(row => row.text), ['Good game']);
});

for (const legacy of [false, true]) test('mutual message consent is pair scoped, including after withdraw and re-add' + (legacy ? ' for legacy choices' : ''), async () => {
  const f = await fixture();
  await f.mutual();
  if (legacy) {
    for (const owner of ['alice', 'bob']) {
      const path = nearbyProfilePath(f.ids[owner]), raw = await f.store.read(path);
      delete raw.interests[0].generation;
      await f.store.write(path, raw);
    }
  }
  const areaId = 'fixture-salem', preferences = { availability: [], deckExpectations: [] };
  await f.discovery.save('carol', f.ids.carol, { expectedRevision: 0, areaId, discoverable: true,
    acceptChallenges: true, matching: { bracket: 0, pace: 0, consistency: 'unknown' }, displayName: 'carol', introduction: '', ...preferences });
  async function change(viewer, peer, interested) {
    const { data } = await f.discovery.browse(viewer, f.ids[viewer], { areaId, preferences });
    const { listingId, publicationRevision, choice } = data.players.find(row => row.displayName === peer);
    const target = { kind: 'player', areaId, listingId, publicationRevision };
    const input = { target, revision: choice.revision, choiceVersion: choice.choiceVersion, interested };
    await f.discovery.interest(viewer, f.ids[viewer], input);
    return input;
  }
  const guards = [];
  const before = await f.open('alice', (store, keys) => guards.push(watchPendingRead(store, keys)));
  await change('bob', 'carol', true);
  await change('alice', 'carol', true);
  assert.equal((await f.open('alice')).sendToken, before.sendToken);
  await change('bob', 'carol', false);
  assert.equal((await f.open('alice')).sendToken, before.sendToken);
  assert.ok(guards.map(finish => finish()).every(changed => !changed));
  await f.send('alice', before);
  await change('bob', 'alice', false);
  await assert.rejects(f.send('alice', before, 'Not now', 'message_2'), conflict);
  const replay = await change('bob', 'alice', true);
  const renewed = await f.open('alice');
  assert.notEqual(renewed.sendToken, before.sendToken);
  await f.discovery.interest('bob', f.ids.bob, replay);
  assert.equal((await f.open('alice')).sendToken, renewed.sendToken);
  await assert.rejects(f.send('alice', before, 'Old consent', 'message_3'), conflict);
  await f.send('alice', renewed, 'Current consent', 'message_4');
  const exported = await f.discovery.profiles.export(f.ids.bob);
  assert.deepEqual(Object.keys(exported.interests[0]).sort(), ['listingId', 'revision']);
});

test('a retained conversation cannot reveal former contact preferences or a reverse block and still allows a safety block', async () => {
  const f = await fixture();
  await f.mutual();
  await f.send('alice', await f.open('alice'));
  await f.choose('bob', false);
  const guards = [], watch = (store, keys) => guards.push(watchPendingRead(store, keys));
  const history = await f.open('alice', watch);
  const inbox = await f.call('alice', 'inbox', {}, watch);
  assert.equal(history.canSend, false);
  assert.match(history.sendToken, /^[a-f0-9]{64}$/);
  await f.call('bob', 'receive', { revision: 0, receive: 'off' });
  assert.deepEqual(await f.open('alice'), history);
  assert.deepEqual(await f.call('alice', 'inbox', {}), inbox);
  assert.ok(guards.map(finish => finish()).every(changed => !changed));
  const reverse = await f.open('bob');
  await f.call('bob', 'block', { friendId: reverse.friendId, sendToken: reverse.sendToken });
  guards.length = 0;
  assert.deepEqual(await f.open('alice', watch), history);
  await f.call('bob', 'receive', { revision: 1, receive: 'matches' });
  assert.ok(guards.map(finish => finish()).every(changed => !changed));
  assert.deepEqual(await f.open('alice'), history);
  await assert.rejects(f.send('alice', history, 'No consent', 'message_2'), conflict);
  const action = { friendId: history.friendId, sendToken: history.sendToken };
  assert.deepEqual(await f.call('alice', 'block', action), { blocked: true });
  const [mine] = await f.discovery.blocks.list(f.ids.alice);
  await f.discovery.blocks.unblock(f.ids.alice, mine.id);
  await assert.rejects(f.call('alice', 'block', action), conflict);
  assert.equal((await f.open('alice')).canSend, false);
});

test('reservation holds no content, preserves concurrent replies and collapses a duplicate retry', async () => {
  const f = await fixture();
  await f.mutual();
  const alice = await f.open('alice'), bob = await f.open('bob');
  const update = f.store.update.bind(f.store);
  let observed;
  f.store.update = async (path, change, options) => {
    const row = await update(path, change, options);
    if (!path.includes('/personal-messages-v1/') || observed) return row;
    observed = row;
    assert.deepEqual(Object.keys(row).sort(), ['pair', 'pending', 'state']);
    assert.match(row.pending[0], /^[0-9a-f]{64}$/);
    assert.equal((await f.messages.repository.export(f.ids.alice)).personalMessages, undefined);
    await f.send('bob', bob, 'Reply first', 'other_message');
    await f.send('alice', alice, 'First text', 'one_message');
    return row;
  };
  await f.send('alice', alice, 'First text', 'one_message');
  assert.ok(observed);
  assert.deepEqual((await f.open('bob')).messages.map(item => item.text), ['Reply first', 'First text']);
  await assert.rejects(f.send('alice', alice, 'Different text', 'one_message'), conflict);
  const [, pair] = [...f.store.values].find(([path]) => path.includes('/personal-messages-v1/'));
  assert.equal(pair.pending, undefined);
});

test('lost publish acknowledgement leaves one committed message and a retry cannot duplicate it', async () => {
  const f = await fixture();
  await f.mutual();
  const alice = await f.open('alice');
  const update = f.store.update.bind(f.store);
  let dropped = false;
  f.store.update = async (path, change, options) => {
    const row = await update(path, change, options);
    if (!dropped && path.includes('/personal-messages-v1/') && row?.messages?.length) {
      dropped = true;
      throw new Error('Acknowledgement unavailable');
    }
    return row;
  };
  await assert.rejects(f.send('alice', alice));
  assert.ok(dropped);
  await f.send('alice', alice);
  assert.deepEqual((await f.open('bob')).messages.map(item => item.text), ['Good game']);
});

test('erasure between reservation and final send prevents restoring the pair', async () => {
  const f = await fixture();
  await f.mutual();
  const alice = await f.open('alice');
  const update = f.store.update.bind(f.store);
  let erased = false;
  f.store.update = async (path, change, options) => {
    const row = await update(path, change, options);
    if (!erased && path.includes('/personal-messages-v1/') && row?.pending) {
      erased = true;
      await f.messages.repository.erase(f.ids.bob);
    }
    return row;
  };
  await assert.rejects(f.send('alice', alice), conflict);
  assert.ok(erased);
  const [, pair] = [...f.store.values].find(([path]) => path.includes('/personal-messages-v1/'));
  assert.deepEqual(pair, { state: 'closed' });
});
