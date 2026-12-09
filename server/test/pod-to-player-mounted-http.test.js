import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealtimeServer, podToPlayerConfigurationFromEnvironment } from '../src/app.js';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

class Store extends MemoryAccountHistoryStore {
  reads = []; updateCalls = []; committedWrites = [];
  async read(path) {
    this.reads.push(path);
    if (this.values.has(path)) return structuredClone(this.values.get(path));
    const parts = path.replace(/\.json$/, '').split('/');
    for (let end = parts.length - 1; end > 0; end--) {
      const parent = parts.slice(0, end).join('/') + '.json';
      if (!this.values.has(parent)) continue;
      let value = this.values.get(parent); for (const key of parts.slice(end)) value = value?.[key];
      return structuredClone(value ?? null);
    }
    return null;
  }
  async update(path, change) {
    this.updateCalls.push(path); const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current)); const next = change(current);
    this.values.set(path, structuredClone(next)); this.committedWrites.push(path); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    const rows = Object.entries(await this.read(path) ?? {}).sort(([a], [b]) => (direction === 'asc' ? 1 : -1) * (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const key = Buffer.alloc(32, 37), keyId = 'mounted_fixture_only', prefix = '/api/community/private-challenges';
const meeting = { title: 'Mounted Friday', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'public-venue', label: 'Fixture venue' }, status: 'scheduled' };
async function fixture(t, { privacy = true, ...extra } = {}) {
  const store = new Store(); let serial = 0, verifications = 0;
  const history = new AccountHistory({ store, createId: () => 'mounted_private_' + ++serial }), accounts = {};
  for (const subject of ['host', 'recipient']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), setups = new TrackerSetupStore({ store, authorize: () => false });
  const competitions = new Competitions({ store, now: () => 1000, createId: () => 'mounted_group_' + ++serial, podContentEraser: registry });
  const options = { appEnv: 'test', now: () => 1000, autoRecoverRooms: false, ledger: new MemoryPlaytestLedger(), accountHistory: history,
    accountVerifier: { verify: async token => { verifications++; if (!token) throw { status: 401 }; return { providerSubject: token }; } },
    ...(privacy ? { competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups } } : {}),
    podToPlayerMode: 'on', podToPlayerActionKey: key, podToPlayerActionKeyId: keyId, ...extra };
  const servers = [];
  t.after(async () => { for (const app of servers) { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); } });
  async function open(overrides = {}) {
    const app = createRealtimeServer({ ...options, ...overrides });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); servers.push(app);
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    async function call(path, subject = 'recipient', body, { method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) {
      const result = await fetch(origin + path, { method, headers: { authorization: `Bearer ${subject}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
      return { status: result.status, data: result.status === 204 ? null : await result.json() };
    }
    return { ...app, call };
  }
  return { store, history, accounts, registry, setups, competitions, options, open, verifications: () => verifications };
}
const data = result => { assert.equal(result.status, 200, JSON.stringify(result)); return result.data.data; };
test('private startup parsing retains nominal privacy mode independently of action key readiness', () => {
  const full = { APP_ENV: 'staging', POD_POD_TO_PLAYER_MODE: 'on', POD_POD_TO_PLAYER_ACTION_KEY: key.toString('hex'), POD_POD_TO_PLAYER_ACTION_KEY_ID: keyId };
  const parsed = podToPlayerConfigurationFromEnvironment(full);
  assert.equal(parsed.podToPlayerMode, 'on'); assert.deepEqual(parsed.podToPlayerActionKey, key); assert.equal(parsed.podToPlayerActionKeyId, keyId);
  for (const mode of ['on', 'read']) for (const bad of [undefined, 'bad', 'a'.repeat(63), 'A'.repeat(64)]) {
    const result = podToPlayerConfigurationFromEnvironment({ ...full, POD_POD_TO_PLAYER_MODE: mode, POD_POD_TO_PLAYER_ACTION_KEY: bad });
    assert.equal(result.podToPlayerMode, mode); assert.equal(result.podToPlayerActionKey, undefined);
  }
  for (const APP_ENV of ['production', 'test', undefined]) assert.equal(podToPlayerConfigurationFromEnvironment({ ...full, APP_ENV }).podToPlayerMode, 'off');
  assert.equal(podToPlayerConfigurationFromEnvironment({ ...full, POD_POD_TO_PLAYER_MODE: 'ON' }).podToPlayerMode, 'off');
  assert.equal(podToPlayerConfigurationFromEnvironment({ APP_ENV: 'staging', get POD_POD_TO_PLAYER_ACTION_KEY() { assert.fail('Off mode inspected a key'); } }).podToPlayerMode, 'off');
});
test('mounted private capability works with zero Pods and poisoned account/source stores', async t => {
  const f = await fixture(t), app = await f.open();
  f.history.ensureAccount = () => assert.fail('Capability ensured an account');
  f.history.existingAccount = () => assert.fail('Capability mapped an account');
  f.store.read = () => assert.fail('Capability read private storage'); f.store.update = () => assert.fail('Capability wrote private storage');
  const result = await app.call(prefix + '/capability');
  assert.equal(result.status, 200); assert.deepEqual(result.data, { enabled: true, newInvitesEnabled: true });
  assert.equal(f.verifications(), 1);
});
test('mounted private off, invalid key, production and incompatible stores remain unexposed', async t => {
  const f = await fixture(t);
  const foreign = new Competitions({ store: new Store(), podContentEraser: f.registry });
  for (const overrides of [{ podToPlayerMode: 'off' }, { podToPlayerActionKey: undefined }, { appEnv: 'production' },
    { competitions: foreign, competitionEraser: foreign }, { competitionEraser: foreign }]) {
    const app = await f.open(overrides), before = f.verifications();
    f.store.reads = []; f.store.updateCalls = [];
    assert.equal((await app.call(prefix + '/capability')).status, 404);
    assert.equal((await app.call(prefix + '/request/prepare', 'host', { targetAccountId: f.accounts.host, sourcePodId: 'pod_unknown', planId: 'plan_' + 'a'.repeat(64), planRevision: 1 })).status, 404);
    assert.equal(f.verifications(), before); assert.deepEqual(f.store.reads, []); assert.deepEqual(f.store.updateCalls, []);
  }
});
test('nominal private mode without cleanup privacy cannot fall back to account-only export or deletion', async t => {
  const f = await fixture(t, { privacy: false }), app = await f.open();
  let ensures = 0; const ensure = f.history.ensureAccount.bind(f.history);
  f.history.ensureAccount = async (...args) => { ensures++; return ensure(...args); };
  const before = structuredClone(f.store.values); f.store.updateCalls = []; f.store.committedWrites = [];
  assert.equal((await app.call('/api/account/export', 'recipient', undefined, { headers: {
    accept: 'application/vnd.fivefoldarc.account-export-v2+json', 'x-account-target': f.accounts.recipient,
  } })).status, 503);
  assert.equal((await app.call('/api/account', 'recipient', { deletionId: '12345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.recipient }, { method: 'DELETE' })).status, 503);
  assert.equal(ensures, 0);
  // Existing deletion admission may enter its CAS, but missing cleanup throws
  // from the pure callback before the store can persist a journal or erase data.
  assert.equal(f.store.updateCalls.length, 1); assert.match(f.store.updateCalls[0], /^account-history\/deletions\/[a-f0-9]{64}\.json$/);
  assert.deepEqual(f.store.committedWrites, []); assert.deepEqual(f.store.values, before);
});
test('invalid action key retains mounted owned export and complete privacy deletion', async t => {
  const f = await fixture(t), pod = await f.competitions.createPod(f.accounts.host, { name: 'Retained source', displayName: 'Host' });
  const groups = new PodGroupService({ accountHistory: f.history, competitions: f.competitions, registry: f.registry });
  const plan = (await groups.create('host', f.accounts.host, { podId: pod.id, kind: 'meetup', createRequestId: 'key_loss_retained_plan', content: meeting })).data.entry;
  const app = await f.open({ podToPlayerActionKey: undefined });
  f.history.ensureAccount = () => assert.fail('Key loss used account-only ensure fallback');
  assert.equal((await app.call(prefix + '/capability', 'host')).status, 404);
  const personal = await app.call('/api/account/export', 'host', undefined, { headers: {
    accept: 'application/vnd.fivefoldarc.account-export-v2+json', 'x-account-target': f.accounts.host,
  } });
  assert.equal(personal.status, 200); assert.equal(personal.data.exportVersion, 2);
  assert.deepEqual(personal.data.sections, { podContent: true, communityInbox: true, communityInboxState: true });
  const owned = await app.call('/api/account/export/pod-content', 'host', { targetAccountId: f.accounts.host });
  assert.equal(owned.status, 200); assert.equal(owned.data.data.entries[0].id, plan.id);
  const deleted = await app.call('/api/account', 'host', {
    deletionId: '22345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.host,
  }, { method: 'DELETE' });
  assert.equal(deleted.status, 204); assert.equal(await f.history.isAccountAvailable(f.accounts.host), false);
  assert.equal((await app.call('/api/account/export/pod-content', 'host', { targetAccountId: f.accounts.host })).status, 409);
});
test('mounted complete private flow and fresh read-mode HTTP replay preserve exact records', async t => {
  const f = await fixture(t), pod = await f.competitions.createPod(f.accounts.host, { name: 'Mounted source', displayName: 'Host' });
  const groups = new PodGroupService({ accountHistory: f.history, competitions: f.competitions, registry: f.registry });
  const plan = (await groups.create('host', f.accounts.host, { podId: pod.id, kind: 'meetup', createRequestId: 'mounted_private_plan', content: meeting })).data.entry;
  const context = { sourcePodId: pod.id, planId: plan.id, planRevision: 1 }, app = await f.open();
  const invoke = (server, suffix, who, input) => server.call(prefix + suffix, who, { targetAccountId: f.accounts[who], ...input });
  f.history.ensureAccount = () => assert.fail('Private flow ensured an account');
  const preparedRequest = data(await invoke(app, '/request/prepare', 'host', context));
  const requestBody = { preparedAction: preparedRequest.preparedAction }, request = data(await invoke(app, '/request/commit', 'host', requestBody));
  const preparedApproval = data(await invoke(app, '/approval/prepare', 'recipient', { requestCode: request.requestCode, privateLabel: 'Mounted friends', enabled: true }));
  const approvalBody = { preparedAction: preparedApproval.preparedAction }, approval = data(await invoke(app, '/approval/commit', 'recipient', approvalBody));
  const preparedSend = data(await invoke(app, '/send/prepare', 'host', { ...context, approvalCode: approval.approvalCode, requestId: 'mounted_private_send' }));
  const sendBody = { preparedAction: preparedSend.preparedAction }, thread = data(await invoke(app, '/send/commit', 'host', sendBody));
  assert.equal(data(await invoke(app, '/pending', 'recipient', { limit: 8, cursor: null })).items.length, 1);
  const replyBody = { ...thread, requestId: 'mounted_private_reply', text: 'Mounted reply' }, reply = data(await invoke(app, '/thread/reply', 'recipient', replyBody));
  const read = await f.open({ podToPlayerMode: 'read' }), before = structuredClone(f.store.values); f.store.updateCalls = [];
  assert.deepEqual((await read.call(prefix + '/capability')).data, { enabled: true, newInvitesEnabled: false });
  for (const [suffix, who, body, expected] of [['/request/commit', 'host', requestBody, request], ['/approval/commit', 'recipient', approvalBody, approval],
    ['/send/commit', 'host', sendBody, thread], ['/thread/reply', 'recipient', replyBody, reply]]) assert.deepEqual(data(await invoke(read, suffix, who, body)), expected);
  assert.equal((await invoke(read, '/send/prepare', 'host', { ...context, approvalCode: approval.approvalCode, requestId: 'mounted_denied_send' })).status, 404);
  assert.equal((await invoke(read, '/thread/reply', 'recipient', { ...replyBody, requestId: 'mounted_unadmitted_reply' })).status, 404);
  assert.equal(data(await invoke(read, '/thread/open', 'recipient', thread)).replies[0].text, replyBody.text);
  assert.deepEqual(f.store.updateCalls, []); assert.deepEqual(f.store.values, before);
  const disabledPreparation = data(await invoke(read, '/disable/prepare', 'recipient', preparedApproval.ownReference));
  assert.deepEqual(data(await invoke(read, '/disable/commit', 'recipient', disabledPreparation)), { disabled: true });
});
test('mounted private limiter gives named read operations their separate bounded budget', async t => {
  const f = await fixture(t), app = await f.open();
  for (let count = 0; count < 60; count++) assert.equal((await app.call(prefix + '/capability')).status, 200);
  assert.equal((await app.call(prefix + '/capability')).status, 429);
});
