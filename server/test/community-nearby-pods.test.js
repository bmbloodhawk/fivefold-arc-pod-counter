import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory } from '../src/account-history.js';
import { Competitions, scopePath } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { createNearbyPodDiscovery } from '../src/community-nearby-pod-service.js';
import { podListingPath } from '../src/community-nearby-pod-listings.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { createRealtimeServer } from '../src/app.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';

const desired = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Friday Pod', introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const preferences = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
function ledger(url, fetchImpl = fetch) {
  const store = new FirebasePlaytestLedger({ databaseUrl: url, clientEmail: 'fixture@example.invalid', privateKey: 'unused-local-fixture', fetchImpl, logger: { error() {} } });
  store.accessToken = async () => 'local-fixture-only'; return store;
}
async function fixture(t, options) {
  const database = await startCompetitionRestFixture(options); t.after(() => database.close());
  const store = ledger(database.url), history = new AccountHistory({ store });
  const accounts = {};
  for (const subject of ['owner', 'viewer', 'successor', 'other']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const competitions = new Competitions({ store, now: () => 1000, podOwnershipEnabled: true, podContentEraser: registry });
  const pod = await competitions.createPod(accounts.owner, { name: 'Private name', displayName: 'Owner' });
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })), pods: [pod.id], areas: ['fixture-salem', 'fixture-other'] };
  const service = createNearbyPodDiscovery({ appEnv: 'test', manifest, podPrivacyReady: true, accountHistory: history, competitions, registry, now: () => 1000 });
  const save = (body = desired, revision = 0, subject = 'owner') => service.save(subject, accounts[subject], { podId: pod.id, expectedRevision: revision, ...body });
  const browse = () => service.browse('viewer', accounts.viewer, { areaId: 'fixture-salem', preferences });
  const allExport = async owner => { let cursor = null; const entries = []; do { const page = await registry.finalizeOwnedExport(owner, await registry.prepareOwnedExport(owner, { cursor, limit: 20 })); entries.push(...page.entries); cursor = page.nextCursor; } while (cursor); return entries; };
  return { database, store, history, accounts, registry, competitions, pod, manifest, service, save, browse, allExport };
}
async function open(t, f, overrides = {}, omitManifest = false) {
  let verifications = 0;
  const options = { appEnv: 'test', autoRecoverRooms: false, accountHistory: f.history,
    accountVerifier: { verify: async token => { verifications++; if (!token) throw { status: 401 }; return { providerSubject: token }; } },
    competitions: f.competitions, competitionEraser: f.competitions,
    podContentPrivacy: { registry: f.registry, setups: new TrackerSetupStore({ store: f.store, authorize: () => false }) },
    nearbyPodTestManifest: f.manifest, ...overrides };
  if (omitManifest) delete options.nearbyPodTestManifest;
  const app = createRealtimeServer(options);
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(done => app.server.close(done)); });
  const call = async (path, { subject = 'owner', method = 'GET', body, rawBody, contentType = 'application/json', headers = {} } = {}) => {
    const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}` + path, { method, headers: {
      authorization: 'Bearer ' + subject, 'x-account-target': f.accounts[subject],
      ...(payload === undefined ? {} : { 'content-type': contentType }), ...headers }, ...(payload === undefined ? {} : { body: payload }) });
    const text = await response.text(); return { status: response.status, data: text ? JSON.parse(text) : null, text, headers: response.headers };
  };
  return { call, verifications: () => verifications };
}

test('native owner publication, zero-Pod viewer, independent contact opt-in and withdrawal', async t => {
  const f = await fixture(t);
  const before = f.database.calls.length;
  assert.equal((await f.service.get('owner', f.accounts.owner, { podId: f.pod.id })).data.profile.revision, 0);
  const saved = (await f.save({ ...desired, acceptChallenges: false })).data.profile;
  assert.deepEqual((await f.browse()).data.pods, []);
  await f.save(desired, saved.revision);
  const found = (await f.browse()).data.pods;
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].reasons, ['Both open to precon games', 'Both usually free Saturday afternoon']);
  assert.equal(/acct_|member_|identity_|Private name/.test(JSON.stringify(found)), false);
  const directory = await f.competitions.directory();
  assert.equal(Object.hasOwn(directory.accounts, (await import('../src/competition-values.js')).digest(f.accounts.viewer)), false);
  const calls = f.database.calls.slice(before);
  assert.ok(calls.some(call => call.path === '/pod-public-listings-v1.json' && call.query));
  assert.equal(calls.some(call => call.path === '/competitions/pods.json'), false);
  await f.save({ ...desired, discoverable: false }, 2);
  assert.deepEqual((await f.browse()).data.pods, []);
});

test('held first publication loses to absent-point author erasure and guessed future revision cannot enroll', async t => {
  const entered = deferred(), gate = deferred(); let path, held = false;
  t.after(() => gate.release());
  const f = await fixture(t, { beforeConditionalPut: async call => { if (!held && call.path === path) { held = true; entered.release(); await gate.promise; } } });
  path = '/' + podListingPath(f.pod.id);
  const publication = f.save(); const rejected = assert.rejects(publication);
  await entered.promise;
  const observed = deferred(), futureGate = deferred(), originalRead = f.service.listings.read.bind(f.service.listings);
  t.after(() => futureGate.release());
  f.service.listings.read = async id => { const point = await originalRead(id); observed.release(); await futureGate.promise; return point; };
  const future = f.save(desired, 1), futureRejected = assert.rejects(future, { code: 'NEARBY_CONFLICT' });
  await observed.promise;
  while (!(await f.registry.eraseAuthor(f.accounts.owner, { limit: 20 })).erased) {}
  const futureBefore = f.database.calls.filter(call => call.method === 'PUT').length;
  futureGate.release(); await futureRejected;
  assert.equal(f.database.calls.filter(call => call.method === 'PUT').length, futureBefore);
  gate.release(); await rejected;
  const point = f.database.read(podListingPath(f.pod.id));
  assert.equal(point.revision, 1); assert.equal(point.discoverable, false); assert.equal(point.ownerBinding ?? null, null);
  const before = f.database.calls.filter(call => call.method === 'PUT').length;
  await assert.rejects(f.save(desired, 2));
  assert.equal(f.database.calls.filter(call => call.method === 'PUT').length, before);
});

test('held first publication loses native CAS to absent-point Pod closure', async t => {
  const entered = deferred(), gate = deferred(); let path, held = false;
  t.after(() => gate.release());
  const f = await fixture(t, { beforeConditionalPut: async call => { if (!held && call.path === path) { held = true; entered.release(); await gate.promise; } } });
  path = '/' + podListingPath(f.pod.id);
  const publication = f.save(), rejected = assert.rejects(publication);
  await entered.promise;
  while (!(await f.registry.erasePod(f.pod.id, { limit: 20 })).erased) {}
  gate.release(); await rejected;
  assert.ok(f.database.conflicts >= 1);
  assert.deepEqual(f.database.read(podListingPath(f.pod.id)), { state: 'closed' });
});

test('Pod erasure permanently closes even an absent public point', async t => {
  const f = await fixture(t);
  await f.registry.erasePod(f.pod.id, { limit: 20 });
  assert.deepEqual(f.database.read(podListingPath(f.pod.id)), { state: 'closed' });
  await assert.rejects(f.save());
});

test('owned export suppresses a Pod after its canonical deletion marker before registry cleanup', async t => {
  const f = await fixture(t); await f.save();
  assert.equal((await f.allExport(f.accounts.owner)).filter(row => row.kind === 'pod-public-listing').length, 1);
  const handle = await f.registry.prepareOwnedExport(f.accounts.owner, { limit: 20 });
  await f.store.write(scopePath('pod', f.pod.id), { schemaVersion: 1, id: f.pod.id, kind: 'pod', deleted: true, deletedAt: 1001 });
  assert.deepEqual((await f.registry.finalizeOwnedExport(f.accounts.owner, handle)).entries, []);
  assert.deepEqual(await f.allExport(f.accounts.owner), []);
});

test('mounted Pod paths precede player paths and support strict own/publish/browse/withdraw', async t => {
  const f = await fixture(t), app = await open(t, f), base = '/api/community/nearby/pods';
  assert.deepEqual((await app.call(base + '/capability')).data, { enabled: true, syntheticOnly: true });
  assert.equal((await app.call(base + '/own', { method: 'POST', body: { podId: f.pod.id } })).data.data.profile.revision, 0);
  const publish = await app.call(base + '/profile', { method: 'PUT', body: { podId: f.pod.id, expectedRevision: 0, ...desired } });
  assert.equal(publish.status, 200, publish.text);
  const found = await app.call(base + '/browse', { subject: 'viewer', method: 'POST', body: { areaId: 'fixture-salem', preferences } });
  assert.equal(found.status, 200, found.text); assert.equal(found.data.data.pods.length, 1);
  assert.equal(found.headers.get('cache-control'), 'no-store');
  assert.equal((await app.call(base + '/profile', { method: 'PUT', body: { podId: f.pod.id, expectedRevision: 1, ...desired, discoverable: false } })).status, 200);
  assert.deepEqual((await app.call(base + '/browse', { subject: 'viewer', method: 'POST', body: { areaId: 'fixture-salem', preferences } })).data.data.pods, []);
});

test('nominal incomplete Pod privacy rejects producer and complete account export/deletion without side effects', async t => {
  const f = await fixture(t), app = await open(t, f, { podContentPrivacy: undefined });
  const before = f.database.calls.length;
  assert.equal((await app.call('/api/community/nearby/pods/capability')).status, 404);
  assert.equal(app.verifications(), 0);
  assert.equal((await app.call('/api/account/export', { headers: { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION } })).status, 503);
  const deletion = await app.call('/api/account', { method: 'DELETE', body: { deletionId: '42345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.owner } });
  assert.equal(deletion.status, 503, deletion.text);
  assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
});

test('browse and own preflight observe deleted Pod without repairing or writing', async t => {
  const f = await fixture(t); await f.save();
  await f.store.write(scopePath('pod', f.pod.id), { schemaVersion: 1, id: f.pod.id, kind: 'pod', deleted: true, deletedAt: 1001 });
  const before = f.database.calls.length;
  assert.deepEqual((await f.browse()).data.pods, []);
  await assert.rejects(f.service.get('owner', f.accounts.owner, { podId: f.pod.id }));
  assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
  assert.equal(f.database.read(podListingPath(f.pod.id)).discoverable, true);
});

test('current owner is required, ordinary member/unrelated and ambiguous legacy owner cause no writes', async t => {
  const f = await fixture(t), invite = await f.competitions.invite(f.accounts.owner, 'pod', f.pod.id);
  await f.competitions.joinPod(f.accounts.successor, invite.token, { displayName: 'Successor' });
  const before = f.database.calls.length;
  for (const subject of ['successor', 'other']) {
    await assert.rejects(f.save(desired, 0, subject), { status: 403 });
    await assert.rejects(f.service.get(subject, f.accounts[subject], { podId: f.pod.id }), { status: 403 });
  }
  assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
  await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); delete next.ownerId; return next; });
  const next = f.database.calls.length;
  await assert.rejects(f.save(), { code: 'POD_OWNERSHIP_REVIEW_REQUIRED' });
  assert.equal(f.database.calls.slice(next).some(call => call.method !== 'GET'), false);
});

test('current restrictions, changed tenure and both directions of account blocks hide publication', async t => {
  const f = await fixture(t); await f.save();
  const blocks = new MeetupInvitationBlocks(f.store);
  for (const [from, to] of [['viewer', 'owner'], ['owner', 'viewer']]) {
    await blocks.block(f.accounts[from], f.accounts[to], 'Fixture');
    assert.deepEqual((await f.browse()).data.pods, []);
    const row = (await blocks.list(f.accounts[from]))[0]; await blocks.unblock(f.accounts[from], row.id);
  }
  const source = f.database.read(scopePath('pod', f.pod.id));
  await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); next.members[next.ownerId].scopedChallenge = { restricted: true, generation: 'a'.repeat(32) }; return next; });
  assert.deepEqual((await f.browse()).data.pods, []);
  const before = f.database.calls.length; await assert.rejects(f.save(desired, 1), { status: 403 });
  assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
  await f.store.write(scopePath('pod', f.pod.id), source);
  await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); next.members[next.ownerId].adminSince++; return next; });
  assert.deepEqual((await f.browse()).data.pods, []);
});

test('canonical lifted restriction generation uses existing 16-byte hex format in publisher binding', async t => {
  const f = await fixture(t);
  await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); next.members[next.ownerId].scopedChallenge = { restricted: false, generation: 'a'.repeat(32) }; return next; });
  const saved = (await f.save()).data.profile;
  assert.equal(saved.revision, 1);
  assert.equal(f.database.read(podListingPath(f.pod.id)).ownerBinding.restrictionGeneration, 'a'.repeat(32));
  assert.equal((await f.browse()).data.pods.length, 1);
});

test('owned export fails closed on malformed canonical source at prepare and finalize', async t => {
  const f = await fixture(t); await f.save();
  const source = f.database.read(scopePath('pod', f.pod.id));
  const handle = await f.registry.prepareOwnedExport(f.accounts.owner, { limit: 20 });
  await f.store.write(scopePath('pod', f.pod.id), {});
  assert.deepEqual((await f.registry.finalizeOwnedExport(f.accounts.owner, handle)).entries, []);
  assert.deepEqual(await f.allExport(f.accounts.owner), []);
  await f.store.write(scopePath('pod', f.pod.id), { ...source, id: 'pod_wrong' });
  await assert.rejects(f.allExport(f.accounts.owner));
});

test('lost old-author erase ACK and held predecessor save preserve a successor publication on retry', async t => {
  const entered = deferred(), gate = deferred(); let path, hold = false, held = false;
  t.after(() => gate.release());
  const f = await fixture(t, { beforeConditionalPut: async call => { if (hold && !held && call.path === path) { held = true; entered.release(); await gate.promise; } } });
  await f.save();
  const invite = await f.competitions.invite(f.accounts.owner, 'pod', f.pod.id);
  const joined = await f.competitions.joinPod(f.accounts.successor, invite.token, { displayName: 'Successor' });
  const successor = joined.members.find(row => row.name === 'Successor');
  await f.competitions.podMemberAction(f.accounts.owner, f.pod.id, { action: 'admin', targetId: successor.id, enabled: true });
  path = '/' + podListingPath(f.pod.id); hold = true;
  const publication = f.save({ ...desired, introduction: 'Late predecessor' }, 1), rejected = assert.rejects(publication);
  await entered.promise;
  let lose = true; const originalFetch = f.store.fetch;
  f.store.fetch = async (url, options) => {
    const response = await originalFetch(url, options);
    if (lose && options?.method === 'PUT' && new URL(url).pathname === path) { lose = false; await response.arrayBuffer(); throw new Error('PRIVATE erase ACK loss'); }
    return response;
  };
  await assert.rejects(f.registry.eraseAuthor(f.accounts.owner, { limit: 20 }));
  assert.equal(f.database.read(podListingPath(f.pod.id)).revision, 2);
  await f.competitions.podMemberAction(f.accounts.owner, f.pod.id, { action: 'leave' });
  assert.deepEqual((await f.browse()).data.pods, []);
  const defaults = (await f.service.get('successor', f.accounts.successor, { podId: f.pod.id })).data.profile;
  assert.equal(defaults.revision, 2); assert.equal(defaults.displayName, ''); assert.equal(defaults.acceptChallenges, false);
  await f.save({ ...desired, displayName: 'Successor Pod', introduction: 'New owner choice' }, 2, 'successor');
  const successorPoint = f.database.read(podListingPath(f.pod.id));
  gate.release(); await rejected;
  while (!(await f.registry.eraseAuthor(f.accounts.owner, { limit: 20 })).erased) {}
  const final = f.database.read(podListingPath(f.pod.id));
  assert.deepEqual({ ...final, revision: successorPoint.revision }, successorPoint);
  assert.equal(final.revision, successorPoint.revision + 1);
  assert.equal((await f.browse()).data.pods[0].displayName, 'Successor Pod');
  await assert.rejects(f.allExport(f.accounts.owner));
  const owned = await f.allExport(f.accounts.successor);
  assert.equal(owned[0].displayName, 'Successor Pod'); assert.equal(owned[0].revision, final.revision);
  assert.ok(f.database.conflicts >= 1);
});

test('lost save ACK accepts only exact same state and binding and never advances its revision again', async t => {
  const f = await fixture(t); let lose = true; const original = f.store.fetch;
  f.store.fetch = async (url, options) => {
    const response = await original(url, options);
    if (lose && options?.method === 'PUT' && new URL(url).pathname === '/' + podListingPath(f.pod.id)) { lose = false; await response.arrayBuffer(); throw new Error('PRIVATE save ACK loss'); }
    return response;
  };
  await assert.rejects(f.save(), { code: 'NEARBY_SAVE_UNKNOWN' });
  const before = f.database.calls.filter(call => call.method === 'PUT').length;
  assert.equal((await f.save()).data.profile.revision, 1);
  assert.equal(f.database.calls.filter(call => call.method === 'PUT').length, before);
  await assert.rejects(f.save({ ...desired, introduction: 'Different retry' }), { code: 'NEARBY_CONFLICT' });
  await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); next.members[next.ownerId].membershipRevision = 1; return next; });
  await assert.rejects(f.save(), { code: 'NEARBY_CONFLICT' });
});
