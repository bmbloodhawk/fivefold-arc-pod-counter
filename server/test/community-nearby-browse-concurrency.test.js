import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { NearbyProfiles, nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';

const desired = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Fictional player', introduction: '', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const browse = { areaId: 'fixture-salem', preferences: { deckExpectations: ['precon'], availability: ['sat-afternoon'] } };
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
async function entered(promise) {
  let timer;
  try { await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Expected overlapping candidate jobs were not started.')), 1000); })]); }
  finally { clearTimeout(timer); }
}
async function fixture(count = 17) {
  const store = new MemoryAccountHistoryStore(); let serial = 0, listing = 0;
  const history = new AccountHistory({ store, createId: () => 'batch_fixture_' + ++serial });
  const viewer = await history.ensureAccount('viewer'), pairs = [{ providerSubject: 'viewer', accountId: viewer }];
  const profiles = new NearbyProfiles({ store, createId: () => 'batch_' + String(++listing).padStart(2, '0') });
  for (let index = 0; index < count; index++) {
    const subject = 'player-' + index, accountId = await history.ensureAccount(subject);
    pairs.push({ providerSubject: subject, accountId }); await profiles.save(accountId, { expectedRevision: 0, ...desired });
  }
  const candidates = pairs.slice(1).map(pair => pair.accountId).sort();
  history.ensureAccount = () => assert.fail('Browse created an account.');
  const service = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts: pairs, areas: ['fixture-salem'] }, now: () => 0 });
  return { store, history, profiles, viewer, candidates, service };
}

test('browse overlaps at most eight candidate jobs and checks the whole window before returning twelve', { timeout: 5000 }, async t => {
  const f = await fixture(), available = f.history.isAccountAvailable.bind(f.history), read = f.store.read.bind(f.store), gate = deferred(), batch = deferred();
  let active = 0, maximum = 0; const started = [];
  const candidatePaths = new Set(f.candidates.map(nearbyProfilePath));
  f.history.isAccountAvailable = async accountId => {
    if (accountId !== f.viewer) started.push(accountId);
    return available(accountId);
  };
  f.store.read = async path => {
    const result = await read(path);
    if (!candidatePaths.has(path)) return result;
    active++; maximum = Math.max(maximum, active);
    if (active === 8) batch.release();
    try { await gate.promise; return result; } finally { active--; }
  };
  const running = f.service.browse('viewer', f.viewer, browse);
  t.after(async () => { gate.release(); await running.catch(() => {}); });
  await entered(batch.promise);
  assert.equal(started.length, 8); assert.equal(active, 8);
  gate.release(); const result = await running;
  assert.equal(maximum, 8); assert.equal(active, 0); assert.equal(started.length, 17);
  assert.deepEqual([...started].sort(), f.candidates);
  assert.deepEqual(result.data.players.map(row => row.listingId), Array.from({ length: 12 }, (_, i) => 'nl_batch_' + String(i + 1).padStart(2, '0')));
});

test('all query rows are decoded before any candidate availability work starts', async () => {
  const f = await fixture(2), query = f.store.queryNearbyArea.bind(f.store), available = f.history.isAccountAvailable.bind(f.history);
  let candidateReads = 0;
  f.store.queryNearbyArea = async (...args) => {
    const rows = structuredClone(await query(...args)); rows.at(-1).value.latitude = 44; return rows;
  };
  f.history.isAccountAvailable = async accountId => { if (accountId !== f.viewer) candidateReads++; return available(accountId); };
  await assert.rejects(f.service.browse('viewer', f.viewer, browse), { code: 'NEARBY_STORAGE' });
  assert.equal(candidateReads, 0);
});

for (const retireViewer of [false, true]) test(`a rejected batch waits for its other candidate jobs before final viewer authority: retired=${retireViewer}`, { timeout: 5000 }, async t => {
  const f = await fixture(), available = f.history.isAccountAvailable.bind(f.history), read = f.store.read.bind(f.store);
  const gate = deferred(), held = deferred(); const started = []; let viewerReads = 0, pendingProfile = 0, settled = false;
  f.history.isAccountAvailable = async accountId => {
    if (accountId === f.viewer) { viewerReads++; return available(accountId); }
    started.push(accountId);
    if (accountId === f.candidates[0]) throw new Error('PRIVATE candidate failure');
    return available(accountId);
  };
  f.store.read = async path => {
    const result = await read(path);
    if (path === nearbyProfilePath(f.candidates[1])) {
      pendingProfile++; held.release();
      try { await gate.promise; } finally { pendingProfile--; }
    }
    return result;
  };
  const running = f.service.browse('viewer', f.viewer, browse);
  running.then(() => { settled = true; }, () => { settled = true; });
  t.after(async () => { gate.release(); await running.catch(() => {}); });
  await entered(held.promise);
  assert.equal(settled, false); assert.equal(viewerReads, 1); assert.equal(started.length, 8);
  if (retireViewer) await f.history.deleteAccount('viewer');
  gate.release();
  await assert.rejects(running, { code: retireViewer ? 'ACCOUNT_TARGET_CHANGED' : 'NEARBY_STORAGE' });
  assert.equal(pendingProfile, 0); assert.equal(started.length, 8, 'A later batch started after a failed batch.');
  if (!retireViewer) assert.equal(viewerReads, 2);
});

test('a withdrawal during final viewer confirmation refills the page without counting the retired player', async () => {
  const f = await fixture(2), existing = f.history.existingAccount.bind(f.history);
  const held = deferred(), release = deferred();
  let observations = 0;
  f.history.existingAccount = async subject => {
    const result = await existing(subject);
    if (subject === 'viewer' && ++observations === 4) { held.release(); await release.promise; }
    return result;
  };
  const pending = f.service.browse('viewer', f.viewer, browse, 1);
  try {
    await entered(held.promise);
    await f.profiles.save(f.candidates[0], { ...desired, expectedRevision: 1, discoverable: false });
  } finally { release.release(); }
  const { data } = await pending;
  assert.equal(data.hasMore, false);
  assert.deepEqual(data.players.map(row => row.listingId), ['nl_batch_02']);
});
