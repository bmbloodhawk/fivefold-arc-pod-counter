import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { NearbyProfiles, nearbyProfilePath } from '../src/community-nearby-profiles.js';

const profile = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Rowan', introduction: '', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
async function fixture() {
  const store = new MemoryAccountHistoryStore(); let serial = 0;
  const history = new AccountHistory({ store, now: () => 1000, createId: () => 'nearby_privacy_' + ++serial });
  const owner = await history.ensureAccount('owner'), other = await history.ensureAccount('other');
  const profiles = new NearbyProfiles({ store });
  await profiles.save(owner, { expectedRevision: 0, ...profile });
  await profiles.save(other, { expectedRevision: 0, ...profile, displayName: 'Other' });
  return { store, history, owner, other, profiles };
}

test('base personal export includes only existing owned Nearby state and preserves its exact root', async () => {
  const f = await fixture(), saved = await f.history.export(f.owner);
  assert.deepEqual(Object.keys(saved), ['schemaVersion', 'exportedAt', 'history', 'decks', 'preferences']);
  assert.deepEqual(saved.preferences.nearby, await f.profiles.get(f.owner));
  assert.equal(JSON.stringify(saved.preferences.nearby).includes('Other'), false);
  const fresh = await f.history.ensureAccount('fresh');
  assert.equal(Object.hasOwn((await f.history.export(fresh)).preferences, 'nearby'), false);
  await f.profiles.close(f.owner);
  assert.equal(Object.hasOwn((await f.history.export(f.owner)).preferences, 'nearby'), false);
});

test('export observes Nearby after awaited history work so completed closure is omitted', async t => {
  const f = await fixture(), summary = f.history.summary.bind(f.history);
  let entered, release;
  const started = new Promise(done => { entered = done; }), gate = new Promise(done => { release = done; }); t.after(() => release());
  f.history.summary = async (...args) => { const result = await summary(...args); entered(); await gate; return result; };
  const exporting = f.history.export(f.owner); await started;
  await f.profiles.close(f.owner); release();
  assert.equal(Object.hasOwn((await exporting).preferences, 'nearby'), false);
});

for (const method of ['closeDeletionTarget', 'deleteAccount']) test(`${method} closes Nearby before existing account/progress closure and preserves another owner`, async () => {
  const f = await fixture(), update = f.store.update.bind(f.store), observed = [];
  const other = structuredClone(f.store.values.get(nearbyProfilePath(f.other)));
  f.store.update = async (path, change) => { observed.push(path); return update(path, change); };
  await f.history[method](method === 'deleteAccount' ? 'owner' : f.owner);
  assert.equal(observed[0], nearbyProfilePath(f.owner));
  assert.deepEqual(f.store.values.get(nearbyProfilePath(f.owner)), { state: 'closed' });
  assert.deepEqual(f.store.values.get(nearbyProfilePath(f.other)), other);
  await assert.rejects(f.profiles.save(f.owner, { expectedRevision: 1, ...profile }), { code: 'ACCOUNT_TARGET_CHANGED' });
});

for (const method of ['closeDeletionTarget', 'deleteAccount']) test(`${method} stops on lost Nearby closure ACK and safely resumes the same terminal row`, async () => {
  const f = await fixture(), update = f.store.update.bind(f.store), progressPath = `account-history/verified-progress/${f.owner}.json`;
  let lose = true;
  f.store.update = async (path, change) => {
    const result = await update(path, change);
    if (path === nearbyProfilePath(f.owner) && lose) { lose = false; throw new Error('PRIVATE ACK loss'); }
    return result;
  };
  await assert.rejects(f.history[method](method === 'deleteAccount' ? 'owner' : f.owner), { code: 'ACCOUNT_DELETION_UNAVAILABLE' });
  assert.equal(f.store.values.has(progressPath), false, 'Deletion advanced before closure was confirmed.');
  assert.deepEqual(f.store.values.get(nearbyProfilePath(f.owner)), { state: 'closed' });
  await f.history[method](method === 'deleteAccount' ? 'owner' : f.owner);
  assert.deepEqual(f.store.values.get(progressPath), { closed: true });
});
