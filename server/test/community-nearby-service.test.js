import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { NearbyProfiles, nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';

const profile = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Rowan', introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const preferences = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const browse = { areaId: 'fixture-salem', preferences };
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
async function fixture() {
  const store = new MemoryAccountHistoryStore(); let serial = 0;
  const history = new AccountHistory({ store, createId: () => 'nearby_fixture_' + ++serial }), accounts = {};
  for (const subject of ['viewer', 'player', 'unlisted']) accounts[subject] = await history.ensureAccount(subject);
  const manifest = { accounts: ['viewer', 'player'].map(providerSubject => ({ providerSubject, accountId: accounts[providerSubject] })), areas: ['fixture-salem', 'fixture-other'] };
  const profiles = new NearbyProfiles({ store }), blocks = new MeetupInvitationBlocks(store);
  const service = createNearbyDiscovery({ appEnv: 'test', manifest, accountHistory: history, now: () => 0 });
  const createAccount = history.ensureAccount.bind(history);
  history.ensureAccount = () => assert.fail('Nearby created an account.');
  return { store, history, accounts, manifest, profiles, blocks, service, createAccount };
}

test('a private existing viewer browses another eligible account without a Pod or a new account/profile', async () => {
  const f = await fixture();
  const saved = await f.service.save('player', f.accounts.player, { expectedRevision: 0, ...profile });
  const before = structuredClone(f.store.values);
  const found = await f.service.browse('viewer', f.accounts.viewer, browse);
  assert.equal(found.accountId, f.accounts.viewer);
  assert.deepEqual(found.data.players, [{ listingId: saved.data.profile.listingId, publicationRevision: 1, displayName: 'Rowan', introduction: 'Precons welcome.',
    reasons: ['Both open to precon games', 'Both usually free Saturday afternoon'] }]);
  assert.equal(JSON.stringify(found.data).includes('acct_'), false);
  assert.deepEqual(f.store.values, before); assert.equal(f.store.values.has(nearbyProfilePath(f.accounts.viewer)), false);
  await f.service.save('player', f.accounts.player, { expectedRevision: 1, ...profile, discoverable: false });
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
});

test('publication and accepting challenges remain separate opt-ins and the viewer is excluded', async () => {
  const f = await fixture();
  await f.profiles.save(f.accounts.viewer, { expectedRevision: 0, ...profile, displayName: 'Viewer' });
  await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile, acceptChallenges: false });
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
  await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, areaId: 'fixture-other' });
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
});

test('both-direction existing invitation blocks and unlisted candidates are honored', async () => {
  for (const direction of ['viewer', 'player']) {
    const f = await fixture();
    await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
    await f.profiles.save(f.accounts.unlisted, { expectedRevision: 0, ...profile, displayName: 'Unlisted' });
    await f.blocks.block(f.accounts[direction], f.accounts[direction === 'viewer' ? 'player' : 'viewer'], 'Fixture player');
    assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
  }
});

test('invalid/default/staging/production configurations stay disabled before dependencies are inspected', () => {
  const poisoned = new Proxy({}, { get: () => assert.fail('Disabled configuration inspected account storage.') });
  for (const options of [ {}, { appEnv: 'production', manifest: {} }, { appEnv: 'staging', manifest: {} }, { appEnv: 'test', manifest: null },
    { appEnv: 'test', manifest: { accounts: [], areas: ['fixture-salem'] } }, { appEnv: 'test', manifest: { accounts: [], areas: ['salem'] } } ]) {
    assert.equal(createNearbyDiscovery({ ...options, accountHistory: poisoned }), null);
  }
});

test('strict bounded manifests and unlisted subjects cannot open or write owned state', async () => {
  const f = await fixture();
  for (const manifest of [ { ...f.manifest, latitude: 1 }, { ...f.manifest, accounts: [...f.manifest.accounts, f.manifest.accounts[0]] },
    { ...f.manifest, areas: ['fixture-salem', 'fixture-salem'] }, { ...f.manifest, accounts: Array(1) },
    { ...f.manifest, areas: Array(1) }, { ...f.manifest, areas: Array.from({ length: 9 }, (_, i) => 'fixture-' + i) },
    { ...f.manifest, accounts: Array.from({ length: 51 }, (_, i) => ({ providerSubject: 'subject' + i, accountId: 'acct_' + i })) } ]) {
    assert.equal(createNearbyDiscovery({ appEnv: 'test', manifest, accountHistory: f.history }), null);
  }
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.get('unlisted', f.accounts.unlisted), { code: 'NEARBY_FORBIDDEN' });
  await assert.rejects(f.service.save('viewer', f.accounts.player, { expectedRevision: 0, ...profile }), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.service.browse('viewer', f.accounts.viewer, { ...browse, areaId: 'fixture-unlisted' }), { code: 'NEARBY_INPUT' });
  assert.deepEqual(f.store.values, before);
});

for (const change of ['withdraw', 'contact', 'block', 'retire']) test(`held candidate eligibility discards a ${change} change observed by final candidate checks`, async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let held = false;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.player && !held) { held = true; entered.release(); await gate.promise; }
    return result;
  };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse); await entered.promise;
  if (change === 'withdraw') await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, discoverable: false });
  if (change === 'contact') await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, acceptChallenges: false });
  if (change === 'block') await f.blocks.block(f.accounts.player, f.accounts.viewer, 'Viewer');
  if (change === 'retire') await f.history.deleteAccount('player');
  gate.release(); assert.deepEqual((await finding).data.players, []);
});

test('viewer retirement during held browse supersedes the completed candidate result', async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const query = f.store.queryNearbyArea.bind(f.store);
  f.store.queryNearbyArea = async (...args) => { const rows = await query(...args); entered.release(); await gate.promise; return rows; };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse);
  const denied = assert.rejects(finding, { code: 'ACCOUNT_TARGET_CHANGED' });
  await entered.promise; await f.history.deleteAccount('viewer'); gate.release(); await denied;
});

test('a listing is a point-in-time observation; a later withdrawal during final viewer validation is excluded on fresh browse', async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let viewerReads = 0;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.viewer && ++viewerReads === 2) { entered.release(); await gate.promise; }
    return result;
  };
  const finding = f.service.browse('viewer', f.accounts.viewer, browse); await entered.promise;
  await f.profiles.save(f.accounts.player, { expectedRevision: 1, ...profile, discoverable: false });
  gate.release(); assert.equal((await finding).data.players.length, 1);
  assert.deepEqual((await f.service.browse('viewer', f.accounts.viewer, browse)).data.players, []);
});

test('candidate read failures and corrupt or private query rows fail closed', async () => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const query = f.store.queryNearbyArea.bind(f.store);
  f.store.queryNearbyArea = async (...args) => { const rows = await query(...args); rows[0].value.latitude = 44; return rows; };
  await assert.rejects(f.service.browse('viewer', f.accounts.viewer, browse), { code: 'NEARBY_STORAGE' });
  f.store.queryNearbyArea = query;
  const read = f.store.read.bind(f.store);
  f.store.read = async path => { if (path === nearbyProfilePath(f.accounts.player)) throw new Error('PRIVATE'); return read(path); };
  await assert.rejects(f.service.browse('viewer', f.accounts.viewer, browse), { code: 'NEARBY_STORAGE' });
});

for (const method of ['save', 'browse']) test(`${method} captures its fixed input before awaited viewer authority`, async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.player, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const available = f.history.isAccountAvailable.bind(f.history); let held = false;
  f.history.isAccountAvailable = async id => {
    const result = await available(id);
    if (id === f.accounts.viewer && !held) { held = true; entered.release(); await gate.promise; }
    return result;
  };
  const input = method === 'save' ? { expectedRevision: 0, ...structuredClone(profile) } : structuredClone(browse);
  const running = f.service[method]('viewer', f.accounts.viewer, input); await entered.promise;
  input.areaId = 'fixture-other'; if (method === 'save') input.displayName = 'Changed after submission';
  gate.release(); const result = await running;
  if (method === 'save') { assert.equal(result.data.profile.areaId, 'fixture-salem'); assert.equal(result.data.profile.displayName, 'Rowan'); }
  else assert.equal(result.data.players.length, 1);
});

for (const method of ['get', 'save']) for (const action of ['retire', 'recreate']) test(`held own ${method} rejects viewer ${action} without reviving the old Nearby row`, async t => {
  const f = await fixture(); await f.profiles.save(f.accounts.viewer, { expectedRevision: 0, ...profile });
  const entered = deferred(), gate = deferred(); t.after(() => gate.release());
  const read = f.store.read.bind(f.store), update = f.store.update.bind(f.store); let held = false;
  const pause = async (path, result) => {
    if (path === nearbyProfilePath(f.accounts.viewer) && !held) { held = true; entered.release(); await gate.promise; }
    return result;
  };
  if (method === 'get') f.store.read = async path => pause(path, await read(path));
  else f.store.update = async (path, change) => pause(path, await update(path, change));
  const running = method === 'get' ? f.service.get('viewer', f.accounts.viewer)
    : f.service.save('viewer', f.accounts.viewer, { expectedRevision: 1, ...profile, introduction: 'Changed' });
  const denied = assert.rejects(running, { code: 'ACCOUNT_TARGET_CHANGED' });
  await entered.promise; await f.history.deleteAccount('viewer');
  if (action === 'recreate') assert.notEqual(await f.createAccount('viewer'), f.accounts.viewer);
  gate.release(); await denied;
  assert.deepEqual(f.store.values.get(nearbyProfilePath(f.accounts.viewer)), { state: 'closed' });
});
