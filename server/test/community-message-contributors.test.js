import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';

async function fixture(extra = []) {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const paths = [], read = store.read.bind(store);
  store.read = path => { paths.push(path); return read(path); };
  const ids = {};
  for (const name of ['owner', 'first', 'later', ...extra]) ids[name] = await accountHistory.ensureAccount(name);
  const manifest = { areas: ['fixture-salem'], accounts: Object.entries(ids).map(([providerSubject, accountId]) => ({ providerSubject, accountId })) };
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest });
  const competitions = new Competitions({ store });
  let time = 100;
  const { messages, friends, posts } = createCommunitySocial(discovery, () => ++time, competitions);
  const ref = (a, b) => friends.friendId(ids[a], ids[b]);
  const call = async (name, operation, body, watch, options) => (await messages[operation](name, ids[name], body, watch, options)).data;
  async function capture(operation, input = {}) {
    let peers, observers = 0;
    const watch = () => { observers++; };
    const data = await call('owner', operation, input, watch, { captureContributors: value => { peers = value; } });
    assert.ok(observers > 0);
    assert.ok(Object.isFrozen(peers));
    async function recheck() {
      paths.length = 0;
      const result = await call('owner', operation, input, () => assert.fail('unexpected live watcher'), { contributors: peers });
      return { result, reads: paths.slice() };
    }
    return { data, peers, recheck };
  }
  const { postId } = (await posts.publish('owner', ids.owner, { createRequestId: 'test_post', text: 'Hello', audience: 'public' })).data.post;
  const invite = name => call(name, 'message-permission', { friendId: ref(name, 'owner'), postId, action: 'invite', requestId: 'invite_' + name });
  const accept = name => call('owner', 'message-permission', { friendId: ref('owner', name), revision: 1, action: 'accept', requestId: 'accept_' + name });
  async function send(name) {
    const { friendId, sendToken } = await call(name, 'messages', { friendId: ref(name, 'owner') });
    await call(name, 'send', { friendId, sendToken, requestId: 'message_' + name, text: 'Private' });
  }
  return { ids, competitions, capture, call, invite, accept, send, ref, paths, messages };
}

// Compare the actual keys as well as counts. A new active peer must not add
// pair, authority, membership, post or transcript lookups to an old stream.
async function verifyBound(t, f, operation, field, addPeer) {
  const snapshot = await f.capture(operation);
  assert.deepEqual(snapshot.peers, [f.ids.first]);
  assert.equal(snapshot.data[field].length, 1);
  const first = await snapshot.recheck();
  assert.deepEqual(first.result, snapshot.data);
  await addPeer();
  const next = await snapshot.recheck();
  assert.deepEqual(next, first);
  f.paths.length = 0;
  const full = await f.call('owner', operation, {});
  assert.equal(full[field].length, 2);
  assert.ok(f.paths.length > first.reads.length);
  t.diagnostic(operation + ' reads, one visible peer vs two on fresh open: ' + first.reads.length + ' / ' + f.paths.length);
  return snapshot;
}

test('message permissions recheck the captured proof, excluding subsequent invitations', async t => {
  const f = await fixture();
  await f.invite('first');
  const snapshot = await verifyBound(t, f, 'message-permissions', 'permissions', () => f.invite('later'));
  await f.accept('first');
  const accepted = await snapshot.recheck();
  assert.equal(accepted.result.permissions[0].status, 'accepted');
  t.diagnostic('Accepted permission reads: ' + accepted.reads.length);
  await f.call('first', 'receive', { receive: 'off', revision: 0 });
  assert.deepEqual((await snapshot.recheck()).result.permissions, []);
  assert.deepEqual((await f.capture('message-permissions')).peers, [f.ids.later]);
});

test('Pod requests recheck the exact membership and remove the old alias after departure', async t => {
  const f = await fixture(), { ids, competitions } = f;
  const pod = await competitions.createPod(ids.owner, { name: 'Friday', displayName: 'Owner' });
  async function join(name) {
    const invite = await competitions.invite(ids.owner, 'pod', pod.id);
    return competitions.joinPod(ids[name], invite.token, { displayName: name });
  }
  const first = await join('first'), later = await join('later');
  const request = memberId => f.call('owner', 'message-request', {
    action: 'request', podId: pod.id, memberId, version: later.version, requestId: 'request_' + memberId });
  await request(first.me);
  const snapshot = await verifyBound(t, f, 'message-requests', 'requests', () => request(later.me));
  await competitions.podMemberAction(ids.first, pod.id, { action: 'leave' });
  assert.deepEqual((await snapshot.recheck()).result.requests, []);
  assert.deepEqual((await f.capture('message-requests')).peers, [ids.later]);
});

test('inbox rechecks only conversations with history and keeps current receive settings', async t => {
  const f = await fixture();
  await f.invite('first'); await f.accept('first'); await f.send('first');
  const snapshot = await verifyBound(t, f, 'inbox', 'conversations', async () => {
    await f.invite('later'); await f.accept('later'); await f.send('later');
  });
  await f.call('owner', 'receive', { receive: 'friends', revision: 0 });
  const { result } = await snapshot.recheck();
  assert.deepEqual(result, { ...snapshot.data, receive: 'friends', revision: 1 });
});

test('settings-only and empty inbox scopes keep the viewer revision without looking up a single peer', async t => {
  const f = await fixture();
  const empty = await f.capture('inbox');
  assert.deepEqual(empty.peers, []);
  const baseline = await empty.recheck();
  await f.invite('first'); await f.accept('first'); await f.send('first');
  f.paths.length = 0;
  const settings = await f.capture('inbox', { settingsOnly: true });
  assert.deepEqual(settings.peers, []);
  assert.deepEqual(settings.data, baseline.result);
  assert.deepEqual(f.paths, baseline.reads);
  assert.deepEqual(await settings.recheck(), baseline);
  t.diagnostic('Settings-only inbox reads: ' + baseline.reads.length);
  await f.call('owner', 'receive', { receive: 'off', revision: 0 });
  for (const snapshot of [empty, settings]) {
    const { result, reads } = await snapshot.recheck();
    assert.deepEqual(result, { receive: 'off', revision: 1, conversations: [] });
    assert.deepEqual(reads, baseline.reads);
  }
  for (const bad of [{ settingsOnly: false }, { settingsOnly: 1 }, { settingsOnly: true, peers: [] }]) {
    await assert.rejects(f.call('owner', 'inbox', bad), { status: 400 });
  }
});

test('peer scope is server-only and rejects invalid, repeated or retired peers', async () => {
  const f = await fixture();
  for (const operation of ['inbox', 'message-requests', 'message-permissions']) {
    await assert.rejects(f.call('owner', operation, { contributors: [] }), { status: 400 });
    for (const contributors of [[f.ids.owner], ['acct_outside'], [f.ids.first, f.ids.first], null]) {
      await assert.rejects(f.call('owner', operation, {}, undefined, { contributors }), { status: 409 });
    }
  }
});

async function manyContacts() {
  const extra = ['three', 'four', 'five', 'six', 'seven'];
  const f = await fixture(extra), names = ['first', 'later', ...extra];
  for (const name of names) {
    await f.invite(name);
    await f.accept(name);
    await f.send(name);
  }
  return { ...f, names };
}

test('inbox batches three histories, keeps contributor order and repeats only the scoped work', async t => {
  const f = await manyContacts();
  const { repository } = f.messages, history = repository.history.bind(repository);
  let active = 0, peak = 0;
  const entered = [], completed = [];
  const first = Promise.withResolvers();
  repository.history = async (viewer, peer, watch) => {
    entered.push(peer);
    peak = Math.max(++active, peak);
    try {
      const data = await history(viewer, peer, watch);
      if (peer === f.ids.first) await first.promise;
      if (peer === f.ids.later) first.resolve();
      completed.push(peer);
      return data;
    } finally { active--; }
  };
  f.paths.length = 0;
  const snapshot = await f.capture('inbox');
  const initial = f.paths.slice();
  assert.equal(peak, 3);
  assert.equal(active, 0);
  assert.ok(completed.indexOf(f.ids.first) > completed.indexOf(f.ids.later));
  assert.deepEqual(snapshot.peers, f.names.map(name => f.ids[name]));
  assert.deepEqual(entered, snapshot.peers);
  assert.deepEqual(snapshot.data.conversations.map(row => row.friendId), f.names.slice().reverse().map(name => f.ref('owner', name)));
  peak = 0;
  const { reads, result } = await snapshot.recheck();
  assert.deepEqual(result, snapshot.data);
  assert.equal(peak, 3);
  assert.deepEqual(reads.sort(), initial.sort());
  t.diagnostic('Seven conversations, initial and scoped reads each: ' + reads.length + ', peak concurrent histories: ' + peak);
});

test('inbox drains a failed batch before guard release and starts no subsequent conversations', async () => {
  const f = await manyContacts();
  const { repository } = f.messages, history = repository.history.bind(repository);
  const entered = [], delayed = Promise.withResolvers(), resume = Promise.withResolvers();
  let finished = false, captured = false;
  repository.history = async (viewer, peer, watch) => {
    entered.push(peer);
    if (peer === f.ids.first) throw new Error('history failed');
    if (peer === f.ids.later) { delayed.resolve(); await resume.promise; }
    return history(viewer, peer, watch);
  };
  const inbox = f.call('owner', 'inbox', {}, undefined, { captureContributors: () => { captured = true; } })
    .finally(() => { finished = true; });
  const outcome = assert.rejects(inbox, /history failed/);
  await delayed.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  resume.resolve();
  await outcome;
  assert.equal(captured, false);
  assert.deepEqual(entered, [f.ids.first, f.ids.later, f.ids.three]);
});

test('inbox closes late match guards after a concurrent friendship read fails', async () => {
  const f = await fixture();
  await f.invite('first'); await f.accept('first'); await f.send('first');
  let released = false;
  f.messages.friends.read = async () => { throw new Error('friendship unavailable'); };
  f.messages.discovery.currentFriendMatch = async (viewer, peer, token, track) => {
    await new Promise(resolve => setImmediate(resolve));
    track(() => { released = true; return false; });
    return null;
  };
  await assert.rejects(f.call('owner', 'inbox', {}), /friendship unavailable/);
  assert.equal(released, true);
});

test('inbox guards from the first batch remain active during later conversations', async () => {
  const f = await manyContacts();
  const { repository } = f.messages, history = repository.history.bind(repository);
  repository.history = async (viewer, peer, watch) => {
    if (peer === f.ids.four) await f.call('first', 'receive', { receive: 'off', revision: 0 });
    return history(viewer, peer, watch);
  };
  await assert.rejects(f.call('owner', 'inbox', {}), { status: 409 });
});
