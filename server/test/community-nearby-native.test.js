import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from 'node:http';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { fileURLToPath } from 'node:url';
import { AccountHistory, MemoryAccountHistoryStore, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { AccountDeletion } from '../src/account-deletion.js';
import { NearbyProfiles, nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { nearbyCollectionPath } from '../src/database-nearby-query.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { createRealtimeServer } from '../src/app.js';

const publicProfile = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Rowan', introduction: '', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const privateProfile = { discoverable: false, acceptChallenges: false, areaId: null, displayName: '', introduction: '', deckExpectations: [], availability: [] };
const save = (profile, expectedRevision = 0) => ({ expectedRevision, ...profile });
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
function ledger(url, fetchImpl = fetch) {
  const result = new FirebasePlaytestLedger({ databaseUrl: url, clientEmail: 'fixture@example.invalid', privateKey: 'unused-local-fixture', fetchImpl, logger: { error() {} } });
  result.accessToken = async () => 'local-fixture-only'; return result;
}

test('native Nearby location is confined to explicitly opted-in loopback TEST app documents', async () => {
  const staticDir = fileURLToPath(new URL('../../client/', import.meta.url));
  const accountHistory = new AccountHistory({ store: new MemoryAccountHistoryStore() });
  const nearbyTestManifest = { accounts: [{ providerSubject: 'fixture', accountId: 'acct_fixture' }], areas: ['fixture-salem'] };
  const deny = 'camera=(self), microphone=(), geolocation=()';
  const allow = 'camera=(self), microphone=(), geolocation=(self)';

  for (const [options, policy] of [
    [{ nearbyNativeLocationTestEnabled: true }, allow],
    [{}, deny],
    [{ nearbyNativeLocationTestEnabled: true, nearbyTestManifest: null }, deny],
    [{ nearbyNativeLocationTestEnabled: true, appEnv: 'staging' }, deny],
    [{ nearbyNativeLocationTestEnabled: true, appEnv: 'production' }, deny],
  ]) {
    const app = createRealtimeServer({ appEnv: 'test', staticDir, accountHistory, nearbyTestManifest,
      accountVerifier: { verify: async () => ({ providerSubject: 'fixture' }) }, autoRecoverRooms: false, ...options });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    const check = async (path, expected, { method = 'GET', navigation = true, headers = {}, hint } = {}) => {
      const response = await new Promise((resolve, reject) => {
        const outgoing = request(origin + path, { method, headers: { ...(navigation
          ? { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } : {}), ...headers } }, incoming => {
          incoming.on('error', reject);
          incoming.on('end', () => resolve(incoming));
          incoming.resume();
        });
        outgoing.on('error', reject);
        outgoing.end();
      });
      assert.equal(response.headers['permissions-policy'], expected, path);
      assert.equal(response.headers['x-nearby-native-location'], hint, path);
      if (expected === allow) assert.equal(response.headers['cache-control'], 'no-store', path);
      return response.statusCode;
    };
    try {
      assert.equal(await check('/', policy), 200);
      assert.equal(await check('/index.html', policy), 200);
      assert.equal(await check('/', policy, { headers: { 'sec-fetch-dest': 'empty' } }), 200);
      assert.equal(await check('/index.html', deny, { navigation: false }), 200);
      assert.equal(await check('/index.html', deny, { headers: { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' } }), 200);
      assert.equal(await check('/index.html', deny, { headers: { 'sec-fetch-dest': 'iframe' } }), 200);
      assert.equal(await check('/index.html?appearance-preview=1', deny), 200);
      assert.equal(await check('/index.html?appearance-preview=1', deny, { headers: { 'sec-fetch-dest': 'empty' } }), 200);
      assert.equal(await check('/index.html?appearance-review=1', deny), 200);
      assert.equal(await check('/terms.html', deny), 200);
      assert.equal(await check('/sw.js', deny), 200);
      assert.equal(await check('/health', deny), 200);
      assert.equal(await check('/', deny, { method: 'OPTIONS' }), 204);
      assert.equal(await check('/', deny, { headers: { host: 'outside.example', 'x-forwarded-host': new URL(origin).host } }), 200);
      assert.equal(await check('/', deny, { headers: { forwarded: 'for=203.0.113.1' } }), 200);
      assert.equal(await check('/index.html', deny, { headers: { via: '1.1 fixture-proxy' } }), 200);
      assert.equal(await check('/index.html', deny, { headers: { 'x-forwarded-proto': 'https' } }), 200);
      const capability = '/api/community/nearby/capability', authorization = 'Bearer fixture';
      await check(capability, deny, { navigation: false, headers: { authorization }, ...(policy === allow ? { hint: '1' } : {}) });
      await check(capability, deny, { navigation: false, headers: { authorization, 'x-forwarded-for': '203.0.113.1' } });
      await check(capability, deny, { navigation: false, headers: { authorization, via: '1.1 fixture-proxy' } });
    } finally {
      app.closePrivateChallengeLive();
      app.server.closeAllConnections();
      await new Promise(resolve => app.server.close(resolve));
    }
  }
});

test('native area query transfers only 50 matching rows, returns deterministic order and preserves namespace', async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const native = ledger(database.url), store = accountHistoryStoreForEnvironment(native, 'staging');
  const profiles = new NearbyProfiles({ store, createId: () => 'native_fixture' });
  const template = await profiles.save('acct_template', save(publicProfile));
  const raw = database.read('staging/' + nearbyProfilePath('acct_template'));
  await native.write('staging/' + nearbyCollectionPath, Object.fromEntries(Array.from({ length: 120 }, (_, i) => [
    'acct_' + String(i).padStart(3, '0'), { ...raw, listingId: 'nl_' + i, browseAreaId: i < 100 ? 'fixture-salem' : 'fixture-other', areaId: i < 100 ? 'fixture-salem' : 'fixture-other' },
  ])));
  const rows = await store.queryNearbyArea(nearbyCollectionPath, 'fixture-salem');
  assert.equal(rows.length, 50); assert.deepEqual(rows.map(row => row.key), Array.from({ length: 50 }, (_, i) => 'acct_' + String(i).padStart(3, '0')));
  const query = database.calls.filter(call => call.query).at(-1);
  assert.equal(query.path, '/staging/' + nearbyCollectionPath); assert.equal(query.returnedEntries, 50); assert.ok(query.responseBytes < 30_000);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query.query)), { orderBy: '"browseAreaId"', equalTo: '"fixture-salem"', limitToFirst: '50' });
  assert.equal(database.read(nearbyCollectionPath), null); assert.equal(template.revision, 1);
});

for (const action of ['withdraw', 'erase']) test(`actual held first publication cannot beat ${action} after a native conditional conflict`, { timeout: 5000 }, async t => {
  const entered = deferred(), gate = deferred(); let held = false;
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path }) => {
    if (!held && path === '/' + nearbyProfilePath('acct_A')) { held = true; entered.release(); await gate.promise; }
  } });
  t.after(() => gate.release()); t.after(() => database.close());
  const profiles = new NearbyProfiles({ store: ledger(database.url), createId: () => 'held_publish' });
  const publication = profiles.save('acct_A', save(publicProfile));
  const denied = assert.rejects(publication, { code: action === 'erase' ? 'ACCOUNT_TARGET_CHANGED' : 'NEARBY_CONFLICT' });
  await entered.promise;
  if (action === 'erase') await profiles.close('acct_A');
  else await profiles.save('acct_A', save(privateProfile));
  gate.release(); await denied;
  assert.equal(database.conflicts, 1);
  const retained = database.read(nearbyProfilePath('acct_A'));
  if (action === 'erase') assert.deepEqual(retained, { state: 'closed' });
  else { assert.equal(retained.discoverable, false); assert.equal(retained.revision, 1); }
});

test('unknown successful PUT acknowledgement recovers through a fresh adapter and exact frozen retry without another write', async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close()); let lose = true;
  const uncertain = ledger(database.url, async (url, options) => {
    const response = await fetch(url, options);
    if (lose && options?.method === 'PUT') { lose = false; await response.arrayBuffer(); throw new Error('PRIVATE transport ACK loss'); }
    return response;
  });
  await assert.rejects(new NearbyProfiles({ store: uncertain, createId: () => 'first_identity' }).save('acct_A', save(publicProfile)), { code: 'NEARBY_SAVE_UNKNOWN' });
  const writes = database.calls.filter(call => call.method === 'PUT').length;
  const fresh = new NearbyProfiles({ store: ledger(database.url), createId: () => 'different_unused_identity' });
  const restored = await fresh.save('acct_A', save(publicProfile));
  assert.equal(restored.revision, 1); assert.equal(restored.listingId, 'nl_first_identity');
  assert.equal(database.calls.filter(call => call.method === 'PUT').length, writes);
  assert.deepEqual(await fresh.get('acct_A'), restored);
});

test('native private omission and absorbing erasure survive a fresh adapter', async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const first = new NearbyProfiles({ store: ledger(database.url) });
  await first.save('acct_A', save(privateProfile));
  const raw = database.read(nearbyProfilePath('acct_A'));
  for (const key of ['areaId', 'browseAreaId', 'deckExpectations', 'availability']) assert.equal(Object.hasOwn(raw, key), false);
  const fresh = new NearbyProfiles({ store: ledger(database.url) });
  assert.deepEqual(await fresh.get('acct_A'), { revision: 1, listingId: raw.listingId, ...privateProfile });
  await fresh.close('acct_A');
  await assert.rejects(new NearbyProfiles({ store: ledger(database.url) }).save('acct_A', save(publicProfile, 1)), { code: 'ACCOUNT_TARGET_CHANGED' });
});

test('malformed native area responses and invalid requests cannot fall back to a collection download', async () => {
  let calls = 0, credentials = 0;
  const native = ledger('https://fixture.invalid', async () => { calls++; return new Response(JSON.stringify({ acct_A: { browseAreaId: 'fixture-other' } })); });
  native.accessToken = async () => { credentials++; return 'local-fixture-only'; };
  await assert.rejects(native.queryNearbyArea(nearbyCollectionPath, 'fixture-salem'));
  assert.equal(calls, 1);
  await assert.rejects(native.queryNearbyArea('account-history/accounts.json', 'fixture-salem'));
  assert.equal(calls, 1); assert.equal(credentials, 1);
});

test('native deletion closure ACK loss stops progress and a fresh coordinator resumes without touching another account', async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  let losePath = null;
  const store = ledger(database.url, async (url, options) => {
    const response = await fetch(url, options);
    if (options?.method === 'PUT' && new URL(url).pathname === losePath) {
      losePath = null; await response.arrayBuffer(); throw new Error('PRIVATE closure ACK loss');
    }
    return response;
  });
  const history = new AccountHistory({ store }), owner = await history.ensureAccount('owner'), other = await history.ensureAccount('other');
  const profiles = new NearbyProfiles({ store });
  await profiles.save(owner, save(publicProfile)); await profiles.save(other, save(publicProfile));
  const otherBefore = database.read(nearbyProfilePath(other));
  const intent = { deletionId: '42345678-1234-1234-1234-123456789abc', targetAccountId: owner };
  const competitionEraser = { eraseAccount: async () => ({ erased: true }) };
  losePath = '/' + nearbyProfilePath(owner);
  await assert.rejects(new AccountDeletion({ accountHistory: history, competitionEraser }).delete('owner', intent), { code: 'ACCOUNT_DELETION_UNAVAILABLE' });
  assert.deepEqual(database.read(nearbyProfilePath(owner)), { state: 'closed' });
  assert.equal(database.read(`account-history/verified-progress/${owner}.json`), null);
  const fresh = new AccountHistory({ store: ledger(database.url) });
  assert.equal((await new AccountDeletion({ accountHistory: fresh, competitionEraser }).delete('owner', intent)).status, 'complete');
  assert.deepEqual(database.read(nearbyProfilePath(owner)), { state: 'closed' });
  assert.deepEqual(database.read(nearbyProfilePath(other)), otherBefore);
  await assert.rejects(new NearbyProfiles({ store: fresh.store }).save(owner, save(publicProfile, 1)), { code: 'ACCOUNT_TARGET_CHANGED' });
});
