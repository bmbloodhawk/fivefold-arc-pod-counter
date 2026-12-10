import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { NearbyProfiles, nearbyProfilePath, decodeNearbyProfile } from '../src/community-nearby-profiles.js';
import { nearbyAreaQueryRequest, nearbyAreaQueryResult } from '../src/database-nearby-query.js';

const privateProfile = { discoverable: false, acceptChallenges: false, areaId: null, displayName: '', introduction: '', deckExpectations: [], availability: [] };
const publicProfile = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Rowan', introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const save = (profile, expectedRevision = 0) => ({ expectedRevision, ...profile });
function fixture() {
  const store = new MemoryAccountHistoryStore(); let ids = 0, writes = 0;
  const update = store.update.bind(store);
  store.update = async (path, change) => update(path, raw => { const next = change(raw); if (next !== raw) writes++; return next; });
  return { store, profiles: new NearbyProfiles({ store, createId: () => 'fixture_' + ++ids }), writes: () => writes, ids: () => ids };
}

test('an absent profile is private revision zero without a read side effect', async () => {
  const f = fixture(), before = structuredClone(f.store.values);
  assert.deepEqual(await f.profiles.get('acct_A'), { revision: 0, listingId: null, ...privateProfile });
  assert.equal(await f.profiles.export('acct_A'), undefined);
  assert.deepEqual(f.store.values, before); assert.equal(f.writes(), 0);
});

test('publication, exact frozen retry and withdrawal retain one canonical identity and revision', async () => {
  const f = fixture(), first = await f.profiles.save('acct_A', save(publicProfile));
  assert.equal(first.revision, 1); assert.equal(first.listingId, 'nl_fixture_1');
  assert.deepEqual(await f.profiles.save('acct_A', save(publicProfile)), first);
  assert.equal(f.writes(), 1, 'Retry wrote another revision.');
  assert.deepEqual(await f.profiles.save('acct_A', save(publicProfile, 1)), first);
  assert.equal(f.writes(), 1, 'An unchanged current save wrote.');
  const withdrawn = await f.profiles.save('acct_A', save({ ...publicProfile, discoverable: false }, 1));
  assert.equal(withdrawn.revision, 2); assert.equal(withdrawn.listingId, first.listingId);
  assert.equal(f.store.values.get(nearbyProfilePath('acct_A')).browseAreaId, null);
  await assert.rejects(f.profiles.save('acct_A', save(publicProfile)), { status: 409, code: 'NEARBY_CONFLICT' });
  assert.equal(f.writes(), 2);
});

test('first withdrawal persists a private fence against delayed first publication', async () => {
  const f = fixture(), withdrawn = await f.profiles.save('acct_A', save(privateProfile));
  assert.equal(withdrawn.revision, 1); assert.equal(f.writes(), 1);
  await assert.rejects(f.profiles.save('acct_A', save(publicProfile)), { status: 409, code: 'NEARBY_CONFLICT' });
  assert.deepEqual(await f.profiles.get('acct_A'), withdrawn);
});

test('terminal closure is absorbing, acknowledged, idempotent and omitted from export', async () => {
  const f = fixture(); await f.profiles.save('acct_A', save(publicProfile));
  await f.profiles.close('acct_A');
  assert.deepEqual(f.store.values.get(nearbyProfilePath('acct_A')), { state: 'closed' });
  assert.equal(await f.profiles.export('acct_A'), undefined);
  await assert.rejects(f.profiles.get('acct_A'), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.profiles.save('acct_A', save(publicProfile, 1)), { code: 'ACCOUNT_TARGET_CHANGED' });
  const writes = f.writes(); await f.profiles.close('acct_A'); assert.equal(f.writes(), writes);
  const broken = new NearbyProfiles({ store: { read: async () => null, update: async () => null } });
  await assert.rejects(broken.close('acct_B'), { code: 'ACCOUNT_DELETION_UNAVAILABLE' });
});

test('RTDB omitted null fields and empty arrays normalize without accepting corrupt records', async () => {
  const f = fixture(); await f.profiles.save('acct_A', save(privateProfile));
  const raw = structuredClone(f.store.values.get(nearbyProfilePath('acct_A')));
  for (const key of ['areaId', 'browseAreaId', 'deckExpectations', 'availability']) delete raw[key];
  assert.deepEqual(decodeNearbyProfile(raw), f.store.values.get(nearbyProfilePath('acct_A')));
  for (const changed of [ { browseAreaId: 'fixture-salem' }, { revision: 0 }, { state: 'closed', revision: 1 },
    { schemaVersion: 2 }, { accountId: 'acct_PRIVATE' }, { latitude: 44 }, { availability: ['bad'] } ]) {
    assert.throws(() => decodeNearbyProfile({ ...raw, ...changed }), { code: 'NEARBY_STORAGE' });
  }
});

test('malformed, private and coordinate input fails before any update', async () => {
  const f = fixture();
  for (const input of [null, [], {}, save({ ...publicProfile, latitude: 44 }), save({ ...publicProfile, accountId: 'acct_A' }),
    save({ ...publicProfile, areaId: '../private' }), save({ ...publicProfile, displayName: '' }),
    save({ ...publicProfile, deckExpectations: Array(1) }), save(publicProfile, -1), save(publicProfile, Number.MAX_SAFE_INTEGER + 1)]) {
    await assert.rejects(f.profiles.save('acct_A', input), { code: 'NEARBY_INPUT' });
  }
  assert.equal(f.writes(), 0); assert.equal(f.ids(), 0);
});

test('a repeated CAS callback freezes generated identity and desired state outside the callback', async () => {
  const f = fixture(), original = f.store.update.bind(f.store);
  f.store.update = async (path, change) => { change(null); return original(path, change); };
  const input = save(publicProfile), saving = f.profiles.save('acct_A', input);
  input.displayName = 'Changed after call'; input.deckExpectations.push('upgraded');
  const result = await saving;
  assert.equal(result.displayName, 'Rowan'); assert.deepEqual(result.deckExpectations, ['precon']);
  assert.equal(result.listingId, 'nl_fixture_1'); assert.equal(f.ids(), 1);
});

test('narrow area query fixes path/order/filter/limit and rejects unsafe paths before access', () => {
  const request = nearbyAreaQueryRequest('account-history/nearby-profiles-v1.json', 'fixture-salem');
  const url = new URL(request.path, 'http://fixture.invalid');
  assert.equal(url.searchParams.get('orderBy'), '"browseAreaId"');
  assert.equal(url.searchParams.get('equalTo'), '"fixture-salem"'); assert.equal(url.searchParams.get('limitToFirst'), '50');
  for (const [path, area] of [['account-history/accounts.json', 'fixture-salem'], ['../account-history/nearby-profiles-v1.json', 'fixture-salem'],
    ['account-history/nearby-profiles-v1.json', 'salem'], ['account-history/nearby-profiles-v1.json?shallow=true', 'fixture-salem']]) {
    assert.throws(() => nearbyAreaQueryRequest(path, area));
  }
});

test('area responses are bounded, same-area, well-shaped and deterministically ordered', () => {
  const request = nearbyAreaQueryRequest('account-history/nearby-profiles-v1.json', 'fixture-salem');
  const row = { browseAreaId: 'fixture-salem' };
  assert.deepEqual(nearbyAreaQueryResult({ acct_Z: row, acct_A: row }, request).map(row => row.key), ['acct_A', 'acct_Z']);
  for (const raw of [[], 'PRIVATE', { bad: row }, { acct_A: { browseAreaId: 'fixture-other' } },
    Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['acct_' + i, row]))]) assert.throws(() => nearbyAreaQueryResult(raw, request));
});

test('the narrow memory query gathers canonical fixture leaves without generic collection fallback', async () => {
  const f = fixture();
  await f.profiles.save('acct_B', save(publicProfile));
  await f.profiles.save('acct_A', save({ ...publicProfile, areaId: 'fixture-other' }));
  const rows = await f.store.queryNearbyArea('account-history/nearby-profiles-v1.json', 'fixture-salem');
  assert.deepEqual(rows.map(row => row.key), ['acct_B']);
});
