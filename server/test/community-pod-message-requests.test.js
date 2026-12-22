import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial, socialAccountData } from '../src/community-social-http.js';
import { watchPendingRead } from '../src/pending-read.js';

const conflict = { status: 409 };

async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const competitions = new Competitions({ store });
  const ids = { alice: await accountHistory.ensureAccount('alice'), bob: await accountHistory.ensureAccount('bob') };
  const manifest = { areas: ['fixture-salem'], accounts: Object.entries(ids).map(([providerSubject, accountId]) => ({ providerSubject, accountId })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const { friends, messages } = createCommunitySocial(discovery, () => 10, competitions);
  const pod = await competitions.createPod(ids.alice, { name: 'Friday', displayName: 'Captain' });
  const invite = await competitions.invite(ids.alice, 'pod', pod.id);
  const join = () => competitions.joinPod(ids.bob, invite.token, { displayName: 'Scout' });
  const joined = await join();
  const leave = () => competitions.podMemberAction(ids.bob, pod.id, { action: 'leave' });
  const input = { action: 'request', podId: pod.id, memberId: joined.me, version: joined.version, requestId: 'request_1' };
  const call = async (name, method, body, watch) => (await messages[method](name, ids[name], body, watch)).data;
  const ref = name => friends.friendId(ids[name], name === 'alice' ? ids.bob : ids.alice);
  const start = (body = input) => call('alice', 'message-request', body);
  const list = async (name, watch) => (await call(name, 'message-requests', {}, watch)).requests;
  const change = (name, action, revision) => call(name, 'message-request',
    { action, revision, friendId: ref(name), requestId: 'action_' + action });
  const open = (name, watch) => call(name, 'messages', { friendId: ref(name) }, watch);
  const send = ({ friendId, sendToken }, requestId = 'message_1') => call('alice', 'send', { friendId, sendToken, requestId, text: 'Hi' });
  const accept = async () => { await start(); await change('bob', 'accept', 1); };
  const guards = [], watch = (s, keys) => guards.push(watchPendingRead(s, keys));
  const retired = () => guards.splice(0).map(finish => finish()).some(Boolean);
  return { ids, discovery, store, messages, friends, input, call, start, list, change, open, send, accept, ref, leave, join, watch, retired };
}

test('text-free request requires an explicit recipient decision and grants no friendship', async () => {
  const f = await fixture();
  assert.deepEqual(await f.list('bob', f.watch), []);
  await assert.rejects(f.start({ ...f.input, text: 'hello' }), { status: 400 });
  await assert.rejects(f.start({ ...f.input, version: 1 }), conflict);
  await f.start();
  assert.equal(f.retired(), true);
  await f.start();
  assert.deepEqual(await f.list('bob', f.watch), [{ friendId: f.ref('bob'), status: 'incoming', revision: 1,
    displayName: 'Captain', podName: 'Friday' }]);
  assert.equal((await f.list('alice'))[0].status, 'outgoing');
  await assert.rejects(f.change('alice', 'accept', 1), conflict);
  await assert.rejects(f.open('bob'), conflict);
  await assert.rejects(f.open('alice'), conflict);
  await f.change('bob', 'accept', 1);
  await f.change('bob', 'accept', 1);
  assert.equal(f.retired(), true);
  assert.equal((await f.list('alice'))[0].status, 'accepted');
  assert.equal((await f.open('bob')).canSend, true);
  const current = await f.open('alice');
  assert.equal(current.displayName, 'Scout');
  assert.equal(await f.friends.accepted(f.ids.alice, f.ids.bob, () => {}), false);
  await f.send(current);
  const opened = await f.open('alice', f.watch);
  await f.change('bob', 'disconnect', 2);
  assert.equal(f.retired(), true);
  await assert.rejects(f.send(opened, 'message_2'), conflict);
  const history = await f.open('alice');
  assert.equal(history.messages.length, 1);
  assert.equal(history.canSend, false);
  assert.match(history.displayName, /^Player /);
  await assert.rejects(f.start({ ...f.input, requestId: 'repeat_1' }), conflict);
});

test('cancel permits a new request, decline suppresses repeat requests and stale decisions', async () => {
  const f = await fixture();
  await f.start();
  await f.change('alice', 'cancel', 1);
  await assert.rejects(f.start(), conflict);
  await f.start({ ...f.input, requestId: 'request_2' });
  await assert.rejects(f.change('bob', 'accept', 1), conflict);
  await f.change('bob', 'decline', 3);
  await f.change('bob', 'decline', 3);
  await assert.rejects(f.start({ ...f.input, requestId: 'request_3' }), conflict);
  assert.deepEqual(await f.list('alice'), []);
});

test('leave and rejoin with same member id permanently retire old requests and access', async () => {
  const f = await fixture();
  await f.accept();
  const old = await f.open('alice', f.watch);
  await f.leave();
  assert.equal(f.retired(), true);
  const joined = await f.join();
  assert.equal(joined.me, f.input.memberId);
  await assert.rejects(f.start(), conflict);
  await assert.rejects(f.send(old), conflict);
  await assert.rejects(f.change('bob', 'accept', 1), conflict);
  assert.deepEqual(await f.list('alice'), []);
  await f.start({ ...f.input, version: joined.version, requestId: 'request_after_join' });
  await f.change('bob', 'accept', 3);
  await assert.rejects(f.send(old), conflict);
  assert.equal((await f.open('alice')).canSend, true);
});

test('block on incoming request invalidates permission after unblock', async () => {
  const f = await fixture();
  await f.start();
  await f.list('alice', f.watch);
  await f.change('bob', 'block', 1);
  assert.equal(f.retired(), true);
  const blocks = f.discovery.blocks;
  await assert.rejects(f.start({ ...f.input, requestId: 'second_attempt' }), conflict);
  await blocks.unblock(f.ids.bob, (await blocks.list(f.ids.bob))[0].id);
  assert.deepEqual(await f.list('bob'), []);
  await assert.rejects(f.change('bob', 'accept', 1), conflict);
  await assert.rejects(f.start(), conflict);
  await f.start({ ...f.input, requestId: 'request_again' });
  assert.equal((await f.list('bob'))[0].revision, 2);
});

for (const actor of ['alice', 'bob']) test('stricter settings retire existing permission and prevent requests for ' + actor, async () => {
  const f = await fixture();
  await f.accept();
  const old = await f.open('alice', f.watch);
  await f.call(actor, 'receive', { receive: 'friends', revision: 0 });
  assert.equal(f.retired(), true);
  await assert.rejects(f.send(old), conflict);
  await assert.rejects(f.start({ ...f.input, requestId: 'new_request' }), conflict);
  await f.call(actor, 'receive', { receive: 'matches', revision: 1 });
  await assert.rejects(f.send(old), conflict);
  assert.deepEqual(await f.list('alice'), []);
});

test('offline export contains only own action and cleanup removes both references', async () => {
  const f = await fixture();
  await f.start();
  const offline = socialAccountData(f.store);
  assert.deepEqual((await offline.export(f.ids.alice)).personalMessageRequests, [{ friendId: f.ref('alice'), action: 'request', revision: 1 }]);
  assert.equal((await offline.export(f.ids.bob)).personalMessageRequests, undefined);
  await f.list('alice', f.watch);
  await f.messages.repository.erase(f.ids.bob);
  assert.equal(f.retired(), true);
  assert.deepEqual(await f.list('alice'), []);
  assert.equal((await offline.export(f.ids.alice)).personalMessageRequests, undefined);
  assert.doesNotMatch(JSON.stringify([...f.store.values].filter(([path]) => path.includes('pod-message-requests-v1'))), /member_|pod_|Scout/);
});

test('disconnect during the pair write withdraws a delayed message before delivery', async () => {
  const f = await fixture();
  await f.accept();
  const current = await f.open('alice');
  const update = f.store.update.bind(f.store);
  f.store.update = (path, change, options) => {
    if (!path.includes('personal-messages-v1')) return update(path, change, options);
    f.store.update = update;
    return update(path, change, { beforeWrite: async () => {
      await options.beforeWrite();
      await f.change('bob', 'disconnect', 2);
    } });
  };
  await assert.rejects(f.send(current), conflict);
  assert.deepEqual(await f.messages.repository.history(f.ids.bob, f.ids.alice), []);
});

test('erasing a recipient fences a delayed first request even after proof validation', async () => {
  const f = await fixture();
  const update = f.store.update.bind(f.store);
  f.store.update = (path, change, options) => {
    if (!path.includes('pod-message-requests-v1')) return update(path, change, options);
    f.store.update = update;
    return update(path, change, { beforeWrite: async () => {
      await options.beforeWrite();
      await f.messages.repository.erase(f.ids.bob);
    } });
  };
  await assert.rejects(f.start(), conflict);
  assert.deepEqual(await f.list('alice'), []);
  assert.doesNotMatch(JSON.stringify([...f.store.values].filter(([path]) => path.includes('pod-message-requests-v1'))), /member_|pod_|Scout/);
});

test('accepted Pod request export preserves only the exact outgoing last request and no current access claim', async () => {
  const f = await fixture(), offline = socialAccountData(f.store);
  const sent = async () => (await offline.export(f.ids.alice)).personalMessageRequests;
  await f.start();
  await f.change('alice', 'cancel', 1);
  await f.start({ ...f.input, requestId: 'second_request' });
  const original = await sent();
  assert.deepEqual(original, [{ friendId: f.ref('alice'), action: 'request', revision: 3 }]);
  await f.change('bob', 'accept', 3);
  assert.deepEqual(await sent(), original);
  assert.deepEqual((await offline.export(f.ids.bob)).personalMessageRequests,
    [{ friendId: f.ref('bob'), action: 'accept', revision: 4 }]);
  await f.discovery.blocks.block(f.ids.bob, f.ids.alice, 'Player');
  assert.deepEqual(await sent(), original);
  await f.messages.repository.erase(f.ids.bob);
  assert.equal(await sent(), undefined);
});

test('accepted Pod request export omits impossible revisions and never reconstructs a peer decline', async () => {
  const f = await fixture(), offline = socialAccountData(f.store);
  await f.start();
  await f.change('bob', 'decline', 1);
  assert.equal((await offline.export(f.ids.alice)).personalMessageRequests, undefined);
  const path = [...f.store.values.keys()].find(key => key.includes('/pod-message-requests-v1/'));
  const row = await f.store.read(path);
  for (const revision of [1, 3]) {
    await f.store.write(path, { ...row, action: 'accept', state: 'accepted', revision });
    assert.equal((await offline.export(f.ids.alice)).personalMessageRequests, undefined);
  }
});
