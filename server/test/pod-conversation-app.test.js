import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { once } from 'node:events';
import { createRealtimeServer } from '../src/app.js';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { Competitions, competitionStoreForEnvironment } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { createPodGroupRequest } from '../../client/pod-group-request.mjs';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const config = '/api/competitions/config';
const conversation = (id, action) => `/api/competitions/pods/${id}/conversation/${action}`;
const message = (targetAccountId, text) => ({ targetAccountId, kind: 'message', createRequestId: randomUUID(), content: { text } });

async function fixture(t) {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only';
  const accountStore = accountHistoryStoreForEnvironment(ledger, 'staging');
  const competitionStore = competitionStoreForEnvironment(ledger, 'staging');
  const accountHistory = new AccountHistory({ store: accountStore });
  const registry = new PodGroupRegistry({ store: competitionStore });
  const setups = new TrackerSetupStore({ store: accountStore, authorize: () => false });
  const privacy = { registry, setups };
  const competitionEraser = new Competitions({ store: competitionStore, podOwnershipEnabled: true, podContentEraser: registry });
  const alice = await accountHistory.ensureAccount('alice');
  const bob = await accountHistory.ensureAccount('bob');
  const pod = await competitionEraser.createPod(alice, { name: 'Friday Pod', displayName: 'Alice' });
  const invite = await competitionEraser.invite(alice, 'pod', pod.id);
  await competitionEraser.joinPod(bob, invite.token, { displayName: 'Bob' });

  async function open(options = {}) {
    const { server } = createRealtimeServer({
      appEnv: 'staging', autoRecoverRooms: false, accountHistory,
      accountVerifier: { verify: async token => {
        if (!['alice', 'bob', 'outsider'].includes(token)) throw Object.assign(new Error('Unauthorized'), { status: 401 });
        return { providerSubject: token };
      } },
      competitionStore, competitionEraser, podContentPrivacy: privacy, podConversationEnabled: true, ...options,
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, { method = 'GET', token = 'alice', input, headers } = {}) => {
      const response = await fetch(origin + path, { method, headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
      }, body: input === undefined ? undefined : JSON.stringify(input) });
      const body = await response.text();
      return { status: response.status, cache: response.headers.get('cache-control'), data: body ? JSON.parse(body) : null };
    };
    return Object.assign(request, { origin });
  }
  return { open, ledger, accountHistory, competitionStore, registry, alice, bob, pod: pod.id };
}

test('App mounts the actual conversation only with working privacy and checks the current member', async t => {
  const f = await fixture(t);
  const request = await f.open();
  assert.equal((await request(config, { token: null })).data.podConversationEnabled, true);
  const path = conversation(f.pod, 'open');
  assert.equal((await request(path, { method: 'POST', input: {}, token: null })).status, 401);
  assert.equal((await request(path, { method: 'POST', input: {}, headers: { 'x-event-viewer-token': 'spectator' } })).status, 403);
  assert.notEqual((await request(path, { method: 'POST', input: {}, token: 'outsider' })).status, 200);
  assert.equal(await f.accountHistory.existingAccount('outsider'), null);
  const opened = await request(path, { method: 'POST', input: {} });
  assert.equal(opened.status, 200);
  assert.equal(opened.cache, 'no-store');
  assert.equal(opened.data.targetAccountId, f.alice);
  const created = await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'See you Friday') });
  assert.equal(created.status, 201);
  const history = await request(conversation(f.pod, 'history'), { method: 'POST', token: 'bob', input: { targetAccountId: f.bob } });
  assert.equal(history.status, 200);
  assert.deepEqual(history.data.data.entries.map(row => row.content.text), ['See you Friday']);
  assert.equal((await request(conversation(f.pod, 'history'), { method: 'POST', token: 'bob', input: { targetAccountId: f.alice } })).status, 409);
});

test('An incompatible injected Pod domain cannot advertise or expose Conversation', async t => {
  const f = await fixture(t);
  const request = await f.open({ competitions: new Competitions({ store: f.competitionStore }) });
  assert.equal((await request(config, { token: null })).data.podConversationEnabled, false);
  assert.equal((await request(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
  assert.equal((await request('/health', { token: null })).status, 200);
});

test('Disabling Conversation leaves canonical account and Pod cleanup active', async t => {
  const f = await fixture(t);
  const enabled = await f.open();
  for (const [token, target] of [['alice', f.alice], ['bob', f.bob]]) {
    assert.equal((await enabled(conversation(f.pod, 'entries'), {
      method: 'POST', token, input: message(target, `${token}'s message`),
    })).status, 201);
  }
  const disabled = await f.open({ podConversationEnabled: false });
  assert.equal((await disabled(config, { token: null })).data.podConversationEnabled, false);
  assert.equal((await disabled(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
  const wholeExport = await disabled('/api/account/export', { headers: { 'x-account-target': f.bob }, token: 'bob' });
  assert.equal(wholeExport.status, 200);
  assert.deepEqual(wholeExport.data.sections, { podContent: true });
  assert.equal((await disabled('/api/account/export', { token: 'bob', headers: { 'x-account-target': f.alice } })).status, 409);
  const sectionPath = '/api/account/export/pod-content';
  const ownedPage = await disabled(sectionPath, { method: 'POST', token: 'bob', input: { targetAccountId: f.bob } });
  assert.equal(ownedPage.status, 200);
  assert.equal(ownedPage.cache, 'no-store');
  assert.deepEqual(ownedPage.data.data.entries.map(row => row.content.text), ["bob's message"]);
  assert.equal((await disabled('/api/account', { method: 'DELETE', token: 'bob', input: {
    deletionId: randomUUID(), targetAccountId: f.bob,
  } })).status, 204);
  const remaining = await enabled(conversation(f.pod, 'history'), { method: 'POST', input: { targetAccountId: f.alice } });
  assert.deepEqual(remaining.data.data.entries.map(row => row.content.text), ["alice's message"]);
  let deleted;
  for (let attempt = 0; attempt < 4; attempt++) {
    deleted = await disabled(`/api/competitions/pod/${f.pod}`, { method: 'DELETE', input: { confirmationName: 'Friday Pod' } });
    if (deleted.status !== 409) break;
    assert.equal(deleted.data.error.code, 'POD_DELETION_PENDING');
  }
  assert.equal(deleted.status, 200);
  assert.equal((await enabled(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
});

test('Conversation limits private writes by verified account and resets the window', async t => {
  const f = await fixture(t);
  let now = 1_900_000_000_000;
  const request = await f.open({ now: () => now });
  const entries = conversation(f.pod, 'entries');
  for (let attempt = 0; attempt < 20; attempt++) {
    assert.equal((await request(entries, { method: 'POST', input: {} })).status, 400);
  }
  const limited = await request(entries, { method: 'POST', input: message(f.alice, 'over limit') });
  assert.equal(limited.status, 429);
  assert.equal(limited.cache, 'no-store');
  assert.equal((await request(entries, { method: 'POST', token: 'bob', input: {} })).status, 400);
  const read = await request(conversation(f.pod, 'open'), { method: 'POST', input: {} });
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.data.entries, []);
  now += 60_000;
  assert.equal((await request(entries, { method: 'POST', input: message(f.alice, 'ready again') })).status, 201);
});

test('Two actual Conversation clients post and read a meetup through the mounted app', async t => {
  const f = await fixture(t);
  const { origin } = await f.open();
  const client = (uid, targetAccountId) => {
    const lease = { status: 'authorized', uid, targetAccountId, sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
    return createPodGroupRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease,
      getAccountToken: async () => uid, fetchImpl: (path, init) => fetch(origin + path, init) });
  };
  const author = client('alice', f.alice).open(f.pod);
  assert.equal((await author.opened).targetAccountId, f.alice);
  const entry = await author.create({ kind: 'meetup', createRequestId: randomUUID(), content: {
    title: 'Saturday Commander', startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles',
    place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled',
  } });
  const viewer = client('bob', f.bob).open(f.pod);
  const history = await viewer.opened;
  assert.equal(history.data.entries[0].id, entry.data.entry.id);
  assert.equal(history.data.entries[0].content.title, 'Saturday Commander');
  assert.equal(history.data.entries[0].actions.edit, false);
  await author.cancel(entry.data.entry.id, { requestId: randomUUID(), expectedRevision: 1 });
  assert.equal((await viewer.history()).data.entries[0].content.status, 'cancelled');
  author.close(); viewer.close();
});
