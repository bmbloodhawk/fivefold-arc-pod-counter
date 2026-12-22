import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { Competitions, scopePath } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { createNearbyPodDiscovery } from '../src/community-nearby-pod-service.js';
import { PodPublicListings, capturePodListingReference, capturePodPublisherBinding, captureOwnedPodListing, podListingPath } from '../src/community-nearby-pod-listings.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { createRealtimeServer } from '../src/app.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { capturePodStoryExportEntries } from '../../client/pod-game-story.mjs';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { podGroupExportRoute } from '../src/pod-group-export-http.js';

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
  await f.store.write(scopePath('pod', f.pod.id), source);
  const typed = await f.registry.prepareOwnedExport(f.accounts.owner, { limit: 20 });
  await f.store.write(scopePath('pod', f.pod.id), { ...source, kind: 'tournament' });
  await assert.rejects(f.registry.finalizeOwnedExport(f.accounts.owner, typed));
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

test('disabled producer retains mounted owned export, actual client capture/download and account erasure with unrelated survivors', async t => {
  const f = await fixture(t); await f.save();
  const other = await f.competitions.createPod(f.accounts.owner, { name: 'Second private Pod', displayName: 'Owner' });
  f.manifest.pods.push(other.id);
  const enabled = await open(t, f);
  const second = await enabled.call('/api/community/nearby/pods/profile', { method: 'PUT', body: { podId: other.id, expectedRevision: 0, ...desired, displayName: 'Second public Pod' } });
  assert.equal(second.status, 200, second.text);
  const survivorScope = { kind: 'message', podId: f.pod.id, ownerId: f.accounts.other, createRequestId: 'independent_message_1' };
  const survivor = await f.registry.stage(survivorScope, { text: 'Unrelated author history' }); await f.registry.publish(survivorScope, survivor.revision);
  const ownerScope = { kind: 'message', podId: f.pod.id, ownerId: f.accounts.owner, createRequestId: 'owner_message_1' };
  const ownerMessage = await f.registry.stage(ownerScope, { text: 'Owned message with listing' }); await f.registry.publish(ownerScope, ownerMessage.revision);
  const off = await open(t, f, {}, true);
  assert.equal((await off.call('/api/community/nearby/pods/capability')).status, 404);
  const entries = []; let cursor = null;
  do {
    const page = await off.call('/api/account/export/pod-content', { method: 'POST', body: { targetAccountId: f.accounts.owner, cursor, limit: 20 } });
    assert.equal(page.status, 200, page.text);
    entries.push(...page.data.data.entries); cursor = page.data.data.nextCursor;
  } while (cursor);
  assert.equal(entries.filter(row => row.kind === 'pod-public-listing').length, 2);
  assert.equal(entries.some(row => row.id === ownerMessage.id), true);
  assert.equal(JSON.stringify(entries).includes('ownerBinding'), false);
  const captured = capturePodStoryExportEntries(entries);
  assert.deepEqual(captured, entries); captured[0].displayName = 'Changed local copy'; assert.notEqual(captured[0].displayName, entries[0].displayName);
  const source = await readFile(new URL('../../client/app.js', import.meta.url), 'utf8');
  const helper = source.slice(source.indexOf('function downloadAccountJson('), source.indexOf('function offerAccountExportSection('));
  let blob, clicks = 0, revoked = 0;
  const context = createContext({ Blob, URL: { createObjectURL(value) { blob = value; return 'blob:fixture'; }, revokeObjectURL() { revoked++; } },
    document: { createElement(tag) { assert.equal(tag, 'a'); return { click() { clicks++; } }; } } });
  runInContext(helper, context); context.file = { schemaVersion: 2, section: 'podContent', entries: capturePodStoryExportEntries(entries) };
  runInContext("downloadAccountJson(file, 'fivefold-arc-pod-content-part-1.json')", context);
  assert.deepEqual(JSON.parse(await blob.text()), context.file); assert.equal(clicks, 1); assert.equal(revoked, 1);
  const intent = { deletionId: '42345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.owner };
  let receipt;
  for (let tries = 0; tries < 20; tries++) { receipt = await off.call('/api/account', { method: 'DELETE', body: intent }); if (receipt.status === 204) break; assert.equal(receipt.status, 503, receipt.text); }
  assert.equal(receipt.status, 204, receipt.text);
  assert.equal(f.database.read(podListingPath(f.pod.id)).discoverable, false);
  assert.equal(f.database.read(podListingPath(other.id)).discoverable, false);
  assert.equal(f.database.read(podListingPath(f.pod.id)).state, 'active');
  assert.equal((await f.allExport(f.accounts.other))[0].id, survivor.id);
});

test('native bounded Pod query isolates area and namespace with no collection scan fallback', async t => {
  const f = await fixture(t); await f.save();
  const template = f.database.read(podListingPath(f.pod.id));
  const data = Object.fromEntries(Array.from({ length: 120 }, (_, n) => ['pod_' + String(n).padStart(3, '0'), {
    ...template, listingId: 'nl_' + n, areaId: n < 100 ? 'fixture-salem' : 'fixture-other', browseAreaId: n < 100 ? 'fixture-salem' : 'fixture-other',
  }]));
  await f.store.write('staging/pod-public-listings-v1.json', data);
  const scoped = new PodPublicListings({ store: accountHistoryStoreForEnvironment(f.store, 'staging') });
  const before = f.database.calls.length, rows = await scoped.area('fixture-salem');
  assert.equal(rows.length, 50); assert.deepEqual(rows.map(row => row.id), Array.from({ length: 50 }, (_, n) => 'pod_' + String(n).padStart(3, '0')));
  const calls = f.database.calls.slice(before); assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/staging/pod-public-listings-v1.json');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0].query)), { orderBy: '"browseAreaId"', equalTo: '"fixture-salem"', limitToFirst: '50' });
  assert.equal(calls[0].returnedEntries, 50);
  const reads = f.database.calls.length; await assert.rejects(scoped.area('salem'));
  assert.equal(f.database.calls.length, reads);
  for (const malformed of [[], { pod_wrong: { ...template, browseAreaId: 'fixture-other' } }, { account_wrong: template },
    Object.fromEntries(Array.from({ length: 51 }, (_, n) => ['pod_' + n, { ...template, listingId: 'nl_' + n }]))]) {
    let reads = 0;
    const bad = new PodPublicListings({ store: { read: async path => { reads++; assert.ok(path.includes('orderBy=')); return malformed; } } });
    await assert.rejects(bad.area('fixture-salem')); assert.equal(reads, 1);
  }
});

test('a full existing registry bucket refuses first publication without a point or eviction', async t => {
  const f = await fixture(t), source = f.database.read(scopePath('pod', f.pod.id)), member = source.members[source.ownerId];
  const binding = capturePodPublisherBinding({ accountId: f.accounts.owner, memberId: member.id, identityId: member.identityId,
    membershipEpoch: member.membershipRevision ?? 0, adminOrder: member.adminOrder, adminSince: member.adminSince, restrictionGeneration: null });
  const listing = capturePodListingReference({ kind: 'pod-public-listing', podId: f.pod.id, ownerId: f.accounts.owner, ownerBinding: binding });
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex'), referenceId = 'ref_' + hash(listing), bucket = 'b_' + referenceId.slice(4, 6);
  const author = 'author_' + hash(f.accounts.owner), refs = {};
  for (let n = 0; Object.keys(refs).length < 128; n++) {
    const candidate = { podId: f.pod.id, ownerId: f.accounts.owner, createRequestId: 'full_bucket_' + n, kind: 'message' }, id = 'ref_' + hash(candidate);
    if ('b_' + id.slice(4, 6) === bucket) refs[id] = candidate;
  }
  await f.store.write(`pod-group-registry-v1/${author}/head.json`, { schemaVersion: 1, state: 'active', buckets: { [bucket]: true } });
  await f.store.write(`pod-group-registry-v1/${author}/buckets/${bucket}.json`, { schemaVersion: 1, state: 'active', refs });
  const before = f.database.read(`pod-group-registry-v1/${author}/buckets/${bucket}.json`);
  await assert.rejects(f.save(), { code: 'GROUP_REGISTRY_LIMIT' });
  assert.equal(f.database.read(podListingPath(f.pod.id)), null);
  assert.deepEqual(f.database.read(`pod-group-registry-v1/${author}/buckets/${bucket}.json`), before);
});

test('mounted invalid/default/non-test Pod manifests deny before auth and dependent storage', async t => {
  const f = await fixture(t);
  for (const [overrides, omitted] of [[{}, true], [{ nearbyPodTestManifest: undefined }], [{ nearbyPodTestManifest: {} }], [{ appEnv: 'staging' }], [{ appEnv: 'production' }],
    [{ nearbyPodTestManifest: { ...f.manifest, pods: [] } }], [{ nearbyPodTestManifest: { ...f.manifest, areas: ['real-town'] } }]]) {
    const app = await open(t, f, overrides, omitted), before = f.database.calls.length;
    for (const [path, method, body] of [['/capability', 'GET'], ['/own', 'POST', { podId: f.pod.id }], ['/profile', 'PUT', { podId: f.pod.id, expectedRevision: 0, ...desired }], ['/browse', 'POST', { areaId: 'fixture-salem', preferences }]]) {
      const result = await app.call('/api/community/nearby/pods' + path, { method, body });
      assert.equal(result.status, 404, result.text); assert.equal(result.headers.get('cache-control'), 'no-store');
    }
    assert.equal(app.verifications(), 0); assert.equal(f.database.calls.length, before);
  }
});

test('strict mounted Pod methods/media/shape/input/target fail without writes', async t => {
  const f = await fixture(t), app = await open(t, f), before = f.database.calls.length, base = '/api/community/nearby/pods';
  for (const [path, options, status] of [
    ['/own/', { method: 'POST', body: { podId: f.pod.id } }, 404], ['/capability?extra=1', {}, 404], ['/own', {}, 404],
    ['/own', { method: 'POST', body: { podId: f.pod.id }, contentType: 'text/plain' }, 415],
    ['/own', { method: 'POST', rawBody: '{' }, 400], ['/own', { method: 'POST', body: { podId: f.pod.id, ownerId: f.accounts.owner } }, 400],
    ['/own', { method: 'POST', body: { podId: 'pod_unlisted' } }, 400],
    ['/profile', { method: 'PUT', body: { podId: f.pod.id, expectedRevision: 0, ...desired, latitude: 44 } }, 400],
    ['/profile', { method: 'PUT', body: { podId: f.pod.id, expectedRevision: 0, ...desired, displayName: 'x'.repeat(65) } }, 400],
    ['/profile', { method: 'PUT', body: { podId: f.pod.id, expectedRevision: 0, ...desired, areaId: 'fixture-unlisted' } }, 400],
    ['/profile', { method: 'PUT', body: { podId: f.pod.id, expectedRevision: 0, ...desired, availability: ['mon-midnight'] } }, 400],
    ['/profile', { method: 'PUT', rawBody: ' '.repeat(9000) }, 413],
    ['/own', { method: 'POST', body: { podId: f.pod.id }, headers: { 'x-account-target': f.accounts.viewer } }, 409],
    ['/browse', { method: 'POST', body: { areaId: 'fixture-salem', preferences, podId: f.pod.id } }, 400],
  ]) {
    const result = await app.call(base + path, options); assert.equal(result.status, status, result.text); assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(result.data), ['error']);
  }
  assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
});

test('strict owned HTTP DTO accepts multiple actual listing rows and rejects private fields and duplicates', async t => {
  const f = await fixture(t); await f.save(); const entry = (await f.allExport(f.accounts.owner))[0];
  const next = captureOwnedPodListing({ ...entry, podId: 'pod_second', listingId: 'nl_second' });
  let entries = [entry, next];
  const input = { req: { method: 'POST', url: '/api/account/export/pod-content', headers: { 'content-type': 'application/json' } },
    url: new URL('http://fixture/api/account/export/pod-content'), verifySubject: async () => 'owner',
    readBody: async () => ({ targetAccountId: f.accounts.owner }),
    service: { exportPage: async () => ({ targetAccountId: f.accounts.owner, data: { entries, nextCursor: null } }) } };
  assert.equal((await podGroupExportRoute(input)).status, 200);
  entries = [entry, entry]; assert.equal((await podGroupExportRoute(input)).status, 503);
  entries = [{ ...entry, ownerBinding: { accountId: f.accounts.owner } }]; assert.equal((await podGroupExportRoute(input)).status, 503);
});

test('measured local synthetic browse uses one bounded query and read-only eligibility', async t => {
  const f = await fixture(t); await f.save(); const app = await open(t, f);
  const before = f.database.calls.length, start = performance.now();
  const result = await app.call('/api/community/nearby/pods/browse', { subject: 'viewer', method: 'POST', body: { areaId: 'fixture-salem', preferences } });
  const elapsedMs = performance.now() - start, calls = f.database.calls.slice(before);
  assert.equal(result.status, 200, result.text); assert.equal(result.data.data.pods.length, 1);
  assert.equal(calls.filter(call => call.path === '/pod-public-listings-v1.json' && call.query).length, 1); assert.equal(calls.some(call => call.method !== 'GET'), false);
  t.diagnostic(JSON.stringify({ fixture: 'one eligible Pod / zero-Pod viewer', reads: calls.length, writes: 0,
    boundedPodQueries: 1, allBoundedQueries: calls.filter(call => call.query).length,
    queryBytes: calls.find(call => call.path === '/pod-public-listings-v1.json').responseBytes, responseBytes: Buffer.byteLength(result.text), elapsedMs: Math.round(elapsedMs) }));
});

test('all nominal incomplete or mismatched privacy configurations refuse complete export/deletion before auth or data effects', async t => {
  const f = await fixture(t), otherStore = ledger(f.database.url), otherRegistry = new PodGroupRegistry({ store: otherStore });
  const mismatched = new Competitions({ store: otherStore, podContentEraser: f.registry, podOwnershipEnabled: true });
  const otherEraser = new Competitions({ store: f.store, podContentEraser: otherRegistry, podOwnershipEnabled: true });
  const configurations = [
    { podContentPrivacy: undefined }, { podContentPrivacy: { registry: f.registry } },
    { competitions: mismatched }, { competitionEraser: mismatched }, { competitionEraser: otherEraser },
    { competitions: null }, { competitionEraser: {} }, { accountVerifier: {} },
    { accountHistory: { store: f.store, existingAccount: f.history.existingAccount.bind(f.history) } },
    { nearbyPodTestManifest: undefined, podContentPrivacy: undefined, competitions: undefined, competitionEraser: undefined },
  ];
  for (const [index, overrides] of configurations.entries()) {
    const app = await open(t, f, overrides), before = f.database.calls.length;
    assert.equal((await app.call('/api/community/nearby/pods/capability')).status, 404, 'incomplete fixture ' + index);
    assert.equal((await app.call('/api/account/export', { headers: { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION } })).status, 503);
    assert.equal((await app.call('/api/account', { method: 'DELETE', body: { deletionId: '42345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.owner } })).status, 503);
    assert.equal(f.database.calls.length, before); assert.equal(app.verifications(), 0);
  }
});

test('invalid manifest and producer ownership flag never disable correctly configured retained privacy', async t => {
  const f = await fixture(t); await f.save();
  for (const override of [{ nearbyPodTestManifest: {} }, { appEnv: 'production' }]) {
    const app = await open(t, f, override);
    assert.equal((await app.call('/api/community/nearby/pods/capability')).status, 404);
    const result = await app.call('/api/account/export/pod-content', { method: 'POST', body: { targetAccountId: f.accounts.owner } });
    assert.equal(result.status, 200, result.text); assert.equal(result.data.data.entries[0].kind, 'pod-public-listing');
  }
  f.competitions.podOwnershipEnabled = false;
  const app = await open(t, f);
  assert.equal((await app.call('/api/community/nearby/pods/capability')).status, 404);
  assert.equal((await app.call('/api/account/export/pod-content', { method: 'POST', body: { targetAccountId: f.accounts.owner } })).status, 200);
  const deletion = await app.call('/api/account', { method: 'DELETE', body: { deletionId: '42345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.owner } });
  assert.equal(deletion.status, 204, deletion.text);
  const incomplete = await open(t, f, { podContentPrivacy: undefined });
  const replay = await incomplete.call('/api/account', { method: 'DELETE', body: { deletionId: '42345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.owner } });
  assert.equal(replay.status, 503, replay.text);
});

test('actual deletePod interruption commits canonical deleted marker before listing cleanup and export suppression', async t => {
  const f = await fixture(t); await f.save(); const handle = await f.registry.prepareOwnedExport(f.accounts.owner, { limit: 20 });
  const erase = f.registry.erasePod;
  f.registry.erasePod = async () => { throw new Error('PRIVATE interrupted before registry closure'); };
  await assert.rejects(f.competitions.deletePod(f.accounts.owner, f.pod.id, { confirmationName: 'Private name' }), { code: 'POD_DELETION_UNAVAILABLE' });
  f.registry.erasePod = erase;
  assert.equal(f.database.read(scopePath('pod', f.pod.id)).deleted, true);
  assert.equal(f.database.read(podListingPath(f.pod.id)).discoverable, true);
  assert.deepEqual((await f.registry.finalizeOwnedExport(f.accounts.owner, handle)).entries, []);
  assert.deepEqual(await f.allExport(f.accounts.owner), []);
  await assert.rejects(f.competitions.readScope('pod', f.pod.id), { code: 'POD_DELETED' });
  assert.deepEqual(f.database.read(podListingPath(f.pod.id)), { state: 'closed' });
});

test('first withdrawal creates an absent-point revision fence against stale publication', async t => {
  const f = await fixture(t);
  const privateState = { discoverable: false, acceptChallenges: false, areaId: null, displayName: '', introduction: '', deckExpectations: [], availability: [] };
  const before = f.database.calls.length;
  const own = await f.service.get('owner', f.accounts.owner, { podId: f.pod.id });
  assert.equal(own.data.profile.revision, 0); assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
  assert.equal((await f.save(privateState)).data.profile.revision, 1);
  await assert.rejects(f.save(), { code: 'NEARBY_CONFLICT' });
  const point = f.database.read(podListingPath(f.pod.id));
  for (const field of ['areaId', 'browseAreaId', 'deckExpectations', 'availability']) assert.equal(Object.hasOwn(point, field), false);
  assert.equal((await f.service.get('owner', f.accounts.owner, { podId: f.pod.id })).data.profile.areaId, null);
});

test('browse fails closed when a public point loses its enrolled Pod witness', async t => {
  const f = await fixture(t); await f.save();
  await f.store.write(`pod-group-registry-v1/${f.pod.id}/head.json`, null);
  const before = f.database.calls.length;
  assert.deepEqual((await f.browse()).data.pods, []);
  assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
});

test('native successor publication defeats held predecessor CAS without needing author erasure', async t => {
  const entered = deferred(), gate = deferred(); let path, held = false;
  t.after(() => gate.release());
  const f = await fixture(t, { beforeConditionalPut: async call => { if (!held && call.path === path) { held = true; entered.release(); await gate.promise; } } });
  const invite = await f.competitions.invite(f.accounts.owner, 'pod', f.pod.id);
  const joined = await f.competitions.joinPod(f.accounts.successor, invite.token, { displayName: 'Successor' });
  await f.competitions.podMemberAction(f.accounts.owner, f.pod.id, { action: 'admin', targetId: joined.members.find(row => row.name === 'Successor').id, enabled: true });
  path = '/' + podListingPath(f.pod.id);
  const publication = f.save(), rejected = assert.rejects(publication);
  await entered.promise;
  await f.competitions.podMemberAction(f.accounts.owner, f.pod.id, { action: 'leave' });
  await f.save({ ...desired, displayName: 'Successor declaration' }, 0, 'successor');
  gate.release(); await rejected;
  assert.ok(f.database.conflicts >= 1);
  assert.equal(f.database.read(podListingPath(f.pod.id)).ownerBinding.accountId, f.accounts.successor);
  assert.equal((await f.browse()).data.pods[0].displayName, 'Successor declaration');
  assert.deepEqual(await f.allExport(f.accounts.owner), []);
});

test('withdrawal while browse eligibility awaits is observed before the public result', async t => {
  const f = await fixture(t); await f.save();
  const entered = deferred(), gate = deferred(), original = f.service.blocks.blocks.bind(f.service.blocks); let held = false;
  t.after(() => gate.release());
  f.service.blocks.blocks = async (...args) => { const blocked = await original(...args); if (!held) { held = true; entered.release(); await gate.promise; } return blocked; };
  const browsing = f.browse(); await entered.promise;
  await f.save({ ...desired, discoverable: false }, 1);
  gate.release(); assert.deepEqual((await browsing).data.pods, []);
});

test('malformed canonical restriction fails own/save/browse closed without writes', async t => {
  const f = await fixture(t);
  await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); next.members[next.ownerId].scopedChallenge = { restricted: false, generation: 'a'.repeat(32) }; return next; });
  await f.save();
  for (const restriction of [{ generation: 'a'.repeat(32), restricted: 'true' }, { generation: 'a'.repeat(32), restricted: false, privateExtra: true }]) {
    await f.store.update(scopePath('pod', f.pod.id), raw => { const next = structuredClone(raw); next.members[next.ownerId].scopedChallenge = restriction; return next; });
    const before = f.database.calls.length;
    await assert.rejects(f.service.get('owner', f.accounts.owner, { podId: f.pod.id }), { code: 'NEARBY_STORAGE' });
    await assert.rejects(f.save(desired, 1), { code: 'NEARBY_STORAGE' });
    await assert.rejects(f.browse(), { code: 'NEARBY_STORAGE' });
    assert.equal(f.database.calls.slice(before).some(call => call.method !== 'GET'), false);
  }
});

async function podFollowFixture(t, options) {
  const f = await fixture(t, options), accounts = { accounts: f.manifest.accounts };
  const app = await open(t, f, { privateFollowTestManifest: accounts, publicIntroductionTestManifest: accounts });
  const api = (action, body, subject = 'viewer') => app.call('/api/community/follows/' + action,
    { subject, body, headers: { 'x-community-pod-follows': '1' }, method: body === undefined ? 'GET' : 'POST' });
  const send = async (action, body) => {
    const response = await api(action, body);
    assert.equal(response.status, 200, response.text); assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.data.targetAccountId, f.accounts.viewer); return response.data.data;
  };
  const saved = async () => (await send('saved', { limit: 12, cursor: null })).cards;
  const listing = (await f.save()).data.profile;
  const target = { kind: 'pod', listingId: listing.listingId, publicationRevision: listing.revision, areaId: listing.areaId };
  const follow = { target, expectedRevision: 0, requestId: 'first_public_follow' };
  return { ...f, app, api, send, saved, target, follow };
}

test('a Pod follow is private, repeatable and bound to one continuous publication', { timeout: 120000 }, async t => {
  const f = await podFollowFixture(t);
  assert.equal((await f.api('pod-capability')).status, 200);
  assert.equal((await f.api('pod-state', { target: f.target }, 'owner')).status, 404);
  const initial = (await f.send('pod-state', { target: f.target })).state;
  assert.match(initial.introductionId, /^pod_intro_[a-f0-9]{64}$/);
  assert.equal(initial.following, false);
  const first = await f.send('pod-follow', f.follow);
  assert.equal(first.state.following, true);
  assert.deepEqual(await f.send('pod-follow', f.follow), first);
  const cards = await f.saved();
  assert.equal(cards.length, 1);
  assert.equal(cards[0].introduction.displayName, desired.displayName);
  const legacy = await f.app.call('/api/community/follows/saved', { subject: 'viewer', method: 'POST', body: { limit: 12, cursor: null } });
  assert.deepEqual(legacy.data.data.cards, []);
  assert.doesNotMatch(JSON.stringify(cards), /acct_|Private name|ownerId|podId|ownerBinding|availability|areaId|listingId/);
  assert.deepEqual((await f.allExport(f.accounts.viewer)).map(e => e.kind), ['private-follow']);
  assert.equal((await f.allExport(f.accounts.owner)).some(e => e.kind === 'private-follow'), false);
  assert.equal(Object.keys((await f.competitions.observeScope('pod', f.pod.id)).members).length, 1);
  await f.save({ ...desired, displayName: 'Updated public name' }, 1);
  assert.equal((await f.saved())[0].introduction.displayName, 'Updated public name');
  assert.equal((await f.api('pod-follow', f.follow)).status, 404);
  const blocks = new MeetupInvitationBlocks(f.store);
  await blocks.block(f.accounts.owner, f.accounts.viewer, 'Fixture');
  assert.deepEqual(await f.saved(), []);
  await blocks.unblock(f.accounts.owner, (await blocks.list(f.accounts.owner))[0].id);
  assert.equal((await f.saved()).length, 1);
  await f.save({ ...desired, discoverable: false }, 2);
  await f.save(desired, 3);
  assert.deepEqual(await f.saved(), []);
  const target = { ...f.target, publicationRevision: 4 };
  const after = (await f.send('pod-state', { target })).state;
  assert.deepEqual(after, { ...initial, revision: 1 });
  const next = await f.send('pod-follow', { target, expectedRevision: 1, requestId: 'follow_after_republish' });
  assert.equal(next.state.following, true);
  const end = { introductionId: initial.introductionId, expectedRevision: 2, requestId: 'explicit_unfollow' };
  assert.equal((await f.send('unfollow', end)).state.following, false);
  assert.deepEqual(await f.saved(), []);
});

for (const erased of ['pod', 'owner', 'viewer']) test('Pod follow cleanup after erasing ' + erased, { timeout: 90000 }, async t => {
  const f = await podFollowFixture(t);
  const { state } = await f.send('pod-follow', f.follow);
  const { privateFollowPath, privateFollowRoot } = await import('../src/private-follows.js');
  const { nearbyRequestPodRoot } = await import('../src/community-nearby-request-values.js');
  const path = privateFollowPath(f.accounts.viewer, state.introductionId);
  assert.equal((await f.store.read(path)).following, true);
  const erase = () => erased === 'pod' ? f.registry.erasePod(f.pod.id, { limit: 1 }) : f.registry.eraseAuthor(f.accounts[erased], { limit: 1 });
  for (let i = 0; i < 20; i++) { if ((await erase()).erased) break; }
  assert.deepEqual(await f.store.read(path), { state: 'closed' });
  if (erased !== 'viewer') assert.deepEqual(await f.saved(), []);
  for (const key of [privateFollowRoot(f.accounts.viewer), privateFollowRoot(f.accounts.owner, 'incoming'), nearbyRequestPodRoot(f.pod.id)]) {
    const refs = f.database.read('pod-group-registry-v1/' + key + '/buckets.json');
    assert.equal(JSON.stringify(refs ?? {}).includes(state.introductionId), false);
  }
});

test('Pod follow discards an incoming registration that lands after Pod cleanup', { timeout: 35000 }, async t => {
  const { privateFollowRoot } = await import('../src/private-follows.js');
  const entered = deferred(), release = deferred();
  let incoming, held = false;
  t.after(() => release.release());
  const f = await podFollowFixture(t, { beforeConditionalPut: async call => {
    if (!held && incoming && call.path.includes('/' + incoming + '/buckets/')) {
      held = true; entered.release(); await release.promise;
    }
  } });
  incoming = privateFollowRoot(f.accounts.owner, 'incoming');
  const pending = f.api('pod-follow', f.follow);
  await entered.promise;
  while (!(await f.registry.erasePod(f.pod.id, { limit: 8 })).erased) {}
  release.release();
  assert.equal((await pending).status, 409);
  assert.deepEqual(await f.saved(), []);
  for (const root of [incoming, privateFollowRoot(f.accounts.viewer)]) {
    assert.doesNotMatch(JSON.stringify(f.database.read('pod-group-registry-v1/' + root + '/buckets.json') ?? {}), /pod_intro_|private-follow/);
  }
});

test('a Pod follow cannot transfer to a successor or revive after moderation', { timeout: 75000 }, async t => {
  const f = await podFollowFixture(t);
  const old = await f.send('pod-follow', f.follow);
  const invite = await f.competitions.invite(f.accounts.owner, 'pod', f.pod.id);
  const joined = await f.competitions.joinPod(f.accounts.successor, invite.token, { displayName: 'Successor' });
  const successor = joined.members.find(row => row.name === 'Successor');
  await f.competitions.podMemberAction(f.accounts.owner, f.pod.id, { action: 'admin', targetId: successor.id, enabled: true });
  await f.competitions.podMemberAction(f.accounts.owner, f.pod.id, { action: 'leave' });
  assert.deepEqual(await f.saved(), []);
  const listing = (await f.save(desired, 1, 'successor')).data.profile;
  assert.deepEqual(await f.saved(), []);
  const renewed = await f.send('pod-follow', { ...f.follow, requestId: 'follow_new_owner',
    target: { ...f.target, publicationRevision: listing.revision } });
  assert.notEqual(renewed.state.introductionId, old.state.introductionId);
  const current = await f.service.listings.read(f.pod.id);
  await f.service.listings.hide(f.pod.id, current, 'nearby_pod_report_' + 'a'.repeat(64));
  assert.deepEqual(await f.saved(), []);
  await f.save(desired, current.revision + 1, 'successor');
  assert.deepEqual(await f.saved(), []);
});

test('Hidden Pod retires public links and follows until explicit fresh publication, without revoking invitations', { timeout: 120000 }, async t => {
  const f = await podFollowFixture(t), podId = f.pod.id;
  const set = visibility => f.competitions.podMemberAction(f.accounts.owner, podId, { action: 'visibility', visibility });
  const read = () => f.service.get('owner', f.accounts.owner, { podId });
  const stale = () => f.save({ ...desired, displayName: 'Stale editor' }, f.target.publicationRevision);
  const invite = await f.competitions.invite(f.accounts.owner, 'pod', podId);
  await f.send('pod-follow', f.follow);
  assert.equal((await f.saved()).length, 1);
  const original = await f.service.resolveForRequest(f.accounts.viewer, f.target);
  await set('hidden');
  assert.deepEqual((await f.browse()).data.pods, []);
  assert.deepEqual(await f.saved(), []);
  assert.equal((await f.api('pod-state', { target: f.target })).status, 404);
  assert.equal((await f.api('pod-follow', f.follow)).status, 404);
  await assert.rejects(f.service.resolveForRequest(f.accounts.viewer, f.target), { status: 409 });
  await assert.rejects(f.service.confirmForRequest(f.accounts.viewer, original), { status: 409 });
  await assert.rejects(read(), { status: 403 });
  await assert.rejects(stale(), { status: 403 });
  const joined = await f.competitions.joinPod(f.accounts.other, invite.token, { displayName: 'Invited member' });
  assert.equal(joined.id, podId);
  for (const visibility of ['private', 'public']) {
    await set(visibility);
    assert.deepEqual((await f.browse()).data.pods, []);
    assert.deepEqual(await f.saved(), []);
    await assert.rejects(stale(), { status: 409 });
  }
  const editor = (await read()).data.profile;
  assert.equal(editor.discoverable, false);
  assert.equal(editor.displayName, '');
  const saved = (await f.save(desired, editor.revision)).data.profile;
  assert.equal(saved.revision, editor.revision + 1);
  assert.deepEqual((await f.save(desired, editor.revision)).data.profile, saved);
  assert.equal((await f.browse()).data.pods[0].publicationRevision, saved.revision);
  assert.deepEqual(await f.saved(), [], 'private follow consent belongs to the previous publication');
  assert.equal((await f.api('pod-state', { target: f.target })).status, 404);
  assert.equal((await f.allExport(f.accounts.owner)).filter(entry => entry.kind === 'pod-public-listing').length, 1);
});

test('Hidden Pod invalidates in-flight browse and saved follow checks, including legacy Pod settings', { timeout: 90000 }, async t => {
  const f = await podFollowFixture(t), podId = f.pod.id;
  await f.store.update(scopePath('pod', podId), raw => {
    const { visibility, ...legacy } = raw;
    return legacy;
  });
  assert.equal((await f.browse()).data.pods.length, 1);
  await f.send('pod-follow', f.follow);
  const { createPrivateFollowService } = await import('../src/private-follow-service.js');
  const follows = createPrivateFollowService({ appEnv: 'test', manifest: { accounts: f.manifest.accounts }, podPrivacyReady: true,
    accountHistory: f.history, registry: f.registry, publicIntroductions: { allowsPair: () => true }, nearbyPodDiscovery: f.service });
  const entered = deferred(), reading = deferred(), release = deferred();
  t.after(() => release.release());
  const original = f.service.followedPod.bind(f.service);
  let reads = 0;
  f.service.followedPod = async (...args) => {
    const candidate = await original(...args);
    if (++reads === 2) { entered.release(); await release.promise; }
    return candidate;
  };
  const pending = follows.saved('viewer', f.accounts.viewer, { limit: 12, cursor: null }, true);
  await entered.promise;
  const read = f.service.listings.read.bind(f.service.listings);
  f.service.listings.read = async id => {
    const point = await read(id);
    reading.release(); await release.promise; return point;
  };
  const browse = f.browse();
  await reading.promise;
  try { await f.competitions.podMemberAction(f.accounts.owner, podId, { action: 'visibility', visibility: 'hidden' }); }
  finally { release.release(); }
  assert.deepEqual((await pending).data.cards, []);
  assert.deepEqual((await browse).data.pods, []);
});

test('Hidden Pod rejects a pending publisher save after a rapid privacy change', { timeout: 60000 }, async t => {
  const f = await fixture(t), podId = f.pod.id;
  const entered = deferred(), release = deferred();
  t.after(() => release.release());
  const initial = (await f.save()).data.profile;
  const prepare = f.service.listings.prepare.bind(f.service.listings);
  f.service.listings.prepare = async (...args) => {
    const value = await prepare(...args);
    entered.release(); await release.promise; return value;
  };
  const pending = assert.rejects(f.save({ ...desired, displayName: 'Delayed update' }, initial.revision), { status: 409 });
  await entered.promise;
  try {
    for (const visibility of ['hidden', 'public']) {
      await f.competitions.podMemberAction(f.accounts.owner, podId, { action: 'visibility', visibility });
    }
  } finally { release.release(); }
  await pending;
  assert.deepEqual((await f.browse()).data.pods, []);
  const owner = await f.service.ownerWitness(f.accounts.owner, podId);
  assert.ok(owner.publicFromVersion > owner.binding.hiddenSinceVersion);
  const editor = (await f.service.get('owner', f.accounts.owner, { podId })).data;
  assert.deepEqual(Object.keys(editor), ['profile']);
  assert.equal(editor.profile.discoverable, false);
});
