import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { TrackerSetupStore, trackerSetupPath, TRACKER_SETUP_LIMITS } from '../src/tracker-setup-store.js';

const A = 'acct_a', B = 'acct_b';
const definition = (name = 'Counters') => ({ name, trackers: [{ id: 'tally', kind: 'count', label: '<Tally>', defaults: { count: 0 } }] });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(options = {}) {
  const storage = options.store || new MemoryAccountHistoryStore();
  return { storage, setups: new TrackerSetupStore({ store: storage, authorize: async () => true,
    coordinateSelection: () => true, ...options }) };
}
const code = expected => error => error.code === expected;
async function paidPair(options = {}) {
  const f = fixture({ eligibility: async () => ({ paidThrough: 5000 }), now: () => 1000, ...options });
  await f.setups.save(A, 'deck_a', { revision: 0, definition: definition('A') });
  await f.setups.save(A, 'deck_b', { revision: 1, definition: definition('B') });
  await f.setups.select(A, 'deck_a', 2);
  return f;
}

test('Free definition save is independent of explicit selection and cannot create a second setup', async () => {
  const { setups } = fixture();
  const saved = await setups.save(A, 'deck_a', { revision: 0, definition: definition() });
  assert.equal(saved.freeDeckId, null); assert.equal(saved.revision, 1);
  await assert.rejects(setups.save(A, 'deck_b', { revision: 1, definition: definition() }), code('TRACKER_PLUS_REQUIRED'));
  await setups.select(A, 'deck_a', 1);
  await setups.save(A, 'deck_a', { revision: 2, definition: definition('Edited') });
  assert.equal((await setups.read(A)).freeDeckId, 'deck_a');
  await assert.rejects(setups.save(A, 'deck_b', { revision: 3, definition: definition(), paid: true }), code('INVALID_TRACKER_REQUEST'));
});

test('owner roots are isolated and canonical owner denial prevents reads/writes', async () => {
  const { setups, storage } = fixture({ authorize: async (account, deck) => deck !== 'deck_foreign' && account !== B });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition() });
  await assert.rejects(setups.read(B), code('TRACKER_OWNER_REQUIRED'));
  await assert.rejects(setups.save(A, 'deck_foreign', { revision: 1, definition: definition() }), code('TRACKER_OWNER_REQUIRED'));
  assert.equal(await storage.read(trackerSetupPath(B)), null);
  for (const bad of ['../acct_a', 'acct_a/child', '__proto__', '', null]) assert.throws(() => trackerSetupPath(bad));
});

test('two store instances retain separate owner data even with identical deck IDs', async () => {
  const { setups, storage } = fixture(); const other = fixture({ store: storage }).setups;
  await setups.save(A, 'deck_a', { revision: 0, definition: definition('One') });
  await other.save(B, 'deck_a', { revision: 0, definition: definition('Two') });
  assert.equal((await setups.read(A)).profiles.deck_a.name, 'One');
  assert.equal((await other.read(B)).profiles.deck_a.name, 'Two');
});

test('paid fixture lapse retains raw definitions/removal but does not implicitly promote a setup', async () => {
  let paid = true;
  const { setups } = await paidPair({ eligibility: async () => paid ? { paidThrough: 5000 } : null });
  paid = false;
  await setups.save(A, 'deck_a', { revision: 3, definition: definition('Free edit') });
  await assert.rejects(setups.save(A, 'deck_b', { revision: 4, definition: definition('Paid edit') }), code('TRACKER_PLUS_REQUIRED'));
  await setups.remove(A, 'deck_a', 4);
  const state = await setups.read(A); assert.equal(state.freeDeckId, null); assert.equal(state.profiles.deck_b.name, 'B');
  await setups.save(A, 'deck_b', { revision: 5, definition: definition('Retained edit') });
  assert.equal((await setups.read(A)).freeDeckId, null);
  await setups.select(A, 'deck_b', 6);
  await setups.remove(A, 'deck_b', 7);
  assert.deepEqual((await setups.read(A)).profiles, {}); assert.equal((await setups.read(A)).revision, 8);
});

for (const decision of [false, undefined, Promise.resolve(true)]) test(`denied/unknown coordination ${String(decision)} cannot change selection or selected removal`, async () => {
  let allowed = true; const seen = [];
  const { setups } = await paidPair({ coordinateSelection: context => { seen.push(context); return allowed ? true : decision; } });
  allowed = false; const before = await setups.read(A);
  for (const work of [() => setups.select(A, 'deck_b', 3), () => setups.move(A, 'deck_a', 'deck_c', 3), () => setups.remove(A, 'deck_a', 3)]) {
    await assert.rejects(work()); assert.deepEqual(await setups.read(A), before);
  }
  await setups.save(A, 'deck_b', { revision: 3, definition: definition('Save cannot select') });
  assert.equal((await setups.read(A)).freeDeckId, 'deck_a');
  assert.ok(seen.every(context => Object.isFrozen(context) && context.accountId === A && Number.isSafeInteger(context.revision)));
});

test('default coordination fails closed on initial explicit selection; ordinary save never selects', async () => {
  const setups = new TrackerSetupStore({ store: new MemoryAccountHistoryStore(), authorize: async () => true });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition() });
  await assert.rejects(setups.select(A, 'deck_a', 1), code('TRACKER_COORDINATION_UNKNOWN'));
  assert.equal((await setups.read(A)).freeDeckId, null);
});

test('explicit movement copies the complete selected definition without overwriting another profile', async () => {
  const { setups } = await paidPair();
  await assert.rejects(setups.move(A, 'deck_a', 'deck_b', 3), code('TRACKER_TARGET_EXISTS'));
  const moved = await setups.move(A, 'deck_a', 'deck_c', 3);
  assert.equal(moved.freeDeckId, 'deck_c'); assert.equal(moved.profiles.deck_c.name, 'A');
  assert.equal(moved.profiles.deck_b.name, 'B'); assert.equal(Object.hasOwn(moved.profiles, 'deck_a'), false);
});

test('removing an unselected retained definition is allowed without pointer coordination or promotion', async () => {
  let allowed = true; const { setups } = await paidPair({ coordinateSelection: () => allowed }); allowed = false;
  const result = await setups.remove(A, 'deck_b', 3);
  assert.equal(result.freeDeckId, 'deck_a'); assert.deepEqual(Object.keys(result.profiles), ['deck_a']);
});

test('competing first saves never rebase over a newer revision or grant a second Free setup', async () => {
  const { setups } = fixture();
  const results = await Promise.allSettled(['deck_a', 'deck_b'].map(deck => setups.save(A, deck, { revision: 0, definition: definition(deck) })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'TRACKER_REVISION_CONFLICT');
  assert.equal(Object.keys((await setups.read(A)).profiles).length, 1);
});

test('input is captured before owner I/O and all returned data is detached from memory storage', async () => {
  const entered = deferred(), release = deferred();
  const { setups } = fixture({ authorize: async (_a, _d, action) => { if (action === 'save') { entered.resolve(); await release.promise; } return true; } });
  const input = definition('Original'); const request = { revision: 0, definition: input };
  const pending = setups.save(A, 'deck_a', request); await entered.promise;
  request.revision = 100; input.name = 'Changed'; input.trackers[0].defaults.count = 500; release.resolve();
  const saved = await pending; saved.profiles.deck_a.name = 'Output mutation';
  const first = await setups.read(A); first.profiles.deck_a.trackers[0].defaults.count = 1000;
  const next = await setups.read(A); assert.equal(next.profiles.deck_a.name, 'Original'); assert.equal(next.profiles.deck_a.trackers[0].defaults.count, 0);
});

test('paid-through expiry is rechecked inside every conditional callback', async () => {
  let clock = 1000; let expire = false; const memory = new MemoryAccountHistoryStore();
  const store = { read: path => memory.read(path), update: (path, change) => { if (expire) clock = 5000; return memory.update(path, change); } };
  const { setups } = fixture({ store, now: () => clock, eligibility: async () => ({ paidThrough: 5000 }) });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition() }); expire = true;
  await assert.rejects(setups.save(A, 'deck_b', { revision: 1, definition: definition() }), code('TRACKER_PLUS_REQUIRED'));
  assert.deepEqual(Object.keys((await setups.read(A)).profiles), ['deck_a']);
});

test('lost write acknowledgement preserves the committed record and stale replay conflicts instead of auto retry', async () => {
  const memory = new MemoryAccountHistoryStore(); let lose = true;
  const unknown = Object.assign(new Error('Acknowledgement lost'), { code: 'ACK_UNKNOWN' });
  const store = { read: path => memory.read(path), update: async (path, change) => {
    const result = await memory.update(path, change); if (lose) { lose = false; throw unknown; } return result;
  } };
  const { setups } = fixture({ store });
  await assert.rejects(setups.save(A, 'deck_a', { revision: 0, definition: definition('Committed') }), error => error === unknown);
  const observed = await setups.read(A); assert.equal(observed.revision, 1); assert.equal(observed.freeDeckId, null);
  await assert.rejects(setups.save(A, 'deck_a', { revision: 0, definition: definition('Replay') }), code('TRACKER_REVISION_CONFLICT'));
  assert.equal((await setups.read(A)).profiles.deck_a.name, 'Committed');
});

test('root closure fences a captured save without deleting acknowledged raw data or resetting revision', async () => {
  const entered = deferred(), release = deferred(); let hold = false;
  const { setups } = fixture({ authorize: async (_a, _d, action) => { if (hold && action === 'save') { entered.resolve(); await release.promise; } return true; } });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition() }); hold = true;
  const pending = setups.save(A, 'deck_a', { revision: 1, definition: definition('Late') }); await entered.promise;
  await setups.close(A, 1); release.resolve();
  await assert.rejects(pending, code('TRACKER_STORE_CLOSED'));
  const state = await setups.read(A); assert.equal(state.closed, true); assert.equal(state.revision, 2); assert.equal(state.profiles.deck_a.name, 'Counters');
  await assert.rejects(setups.remove(A, 'deck_a', 2), code('TRACKER_STORE_CLOSED'));
});

test('real conditional REST retry cannot resurrect a closed root after a delayed write', async t => {
  const entered = deferred(), release = deferred(); let hold = false;
  const rest = await startCompetitionRestFixture({ beforeConditionalPut: async () => { if (hold) { hold = false; entered.resolve(); await release.promise; } } });
  t.after(() => rest.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only';
  const { setups } = fixture({ store: ledger });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition() }); hold = true;
  const pending = setups.save(A, 'deck_a', { revision: 1, definition: definition('Delayed') }); await entered.promise;
  await setups.close(A, 1); release.resolve();
  await assert.rejects(pending, code('TRACKER_STORE_CLOSED')); assert.equal(rest.conflicts, 1);
  const observed = await setups.read(A); assert.equal(observed.closed, true); assert.equal(observed.profiles.deck_a.name, 'Counters');
});

test('corrupt states fail visibly rather than silently resetting ownership, pointer or revision', async () => {
  for (const corrupt of [
    { schemaVersion: 99 },
    { schemaVersion: 1, accountId: B, revision: 1, closed: false },
    { schemaVersion: 1, accountId: A, revision: -1, closed: false },
    { schemaVersion: 1, accountId: A, revision: 1, closed: false, freeDeckId: 'deck_missing' },
    { schemaVersion: 1, accountId: A, revision: 1, closed: false, profiles: { deck_a: '{}' } },
  ]) {
    const { storage, setups } = fixture(); await storage.write(trackerSetupPath(A), corrupt);
    await assert.rejects(setups.read(A), code('INVALID_TRACKER_STATE'));
    await assert.rejects(setups.save(A, 'deck_a', { revision: 1, definition: definition() }));
    assert.deepEqual(await storage.read(trackerSetupPath(A)), corrupt);
  }
});

test('RTDB omitted empty maps/null pointer preserve closed markers and monotonically increasing revision', async () => {
  const { storage, setups } = fixture();
  await storage.write(trackerSetupPath(A), { schemaVersion: 1, accountId: A, revision: 8, closed: false });
  const saved = await setups.save(A, 'deck_a', { revision: 8, definition: definition() });
  assert.equal(saved.revision, 9); assert.equal(saved.freeDeckId, null);
});

test('bounded workspace denies excess records atomically without eviction', async t => {
  const { setups } = fixture({ eligibility: async () => ({ paidThrough: 5000 }), now: () => 1000 });
  for (let i = 0; i < TRACKER_SETUP_LIMITS.profiles; i++) await setups.save(A, 'deck_' + i, { revision: i, definition: definition() });
  const before = await setups.read(A);
  await assert.rejects(setups.save(A, 'deck_over', { revision: before.revision, definition: definition() }), code('TRACKER_STORAGE_LIMIT'));
  assert.deepEqual(await setups.read(A), before);
  t.diagnostic(`${Object.keys(before.profiles).length} small fixture definitions retained; no eviction; guard is not a disclosed customer limit.`);
});
test('no public arbitrary-mutation helper bypasses owner, eligibility or selection checks', async () => {
  const { setups, storage } = fixture({ authorize: async (_a, deck) => deck !== 'deck_foreign', coordinateSelection: () => false });
  await assert.rejects(async () => setups.change(A, 0, [], 'save', current => {
    current.profiles.deck_foreign = definition(); current.freeDeckId = 'deck_foreign';
  }));
  assert.equal(await storage.read(trackerSetupPath(A)), null);
});

test('competing explicit select/move cannot rebase or overwrite a newer selected setup', async () => {
  const { setups, storage } = await paidPair(); const second = fixture({ store: storage }).setups;
  const results = await Promise.allSettled([setups.select(A, 'deck_b', 3), second.move(A, 'deck_a', 'deck_c', 3)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'TRACKER_REVISION_CONFLICT');
  const state = await setups.read(A); assert.equal(state.revision, 4);
  assert.equal(state.freeDeckId, results.find(r => r.status === 'fulfilled').value.freeDeckId);
});

test('UTF-8 aggregate byte guard rejects atomically before count cap and never evicts records', async t => {
  const large = { name: '😀'.repeat(80), trackers: Array.from({ length: 64 }, (_, i) => ({
    id: 't' + i.toString().padStart(46, '0'), kind: 'token', label: '😀'.repeat(60), splitTapped: true,
    defaults: { ready: Number.MAX_SAFE_INTEGER, tapped: Number.MAX_SAFE_INTEGER },
  })) };
  const { setups, storage } = fixture({ eligibility: async () => ({ paidThrough: 5000 }), now: () => 1000 });
  let before = await setups.read(A), denied = false;
  for (let i = 0; i < TRACKER_SETUP_LIMITS.profiles; i++) {
    try { before = await setups.save(A, 'deck_' + i, { revision: before.revision, definition: large }); }
    catch (error) { assert.equal(error.code, 'TRACKER_STORAGE_LIMIT'); denied = true; break; }
  }
  assert.equal(denied, true); assert.ok(Object.keys(before.profiles).length < TRACKER_SETUP_LIMITS.profiles);
  assert.deepEqual(await setups.read(A), before);
  const bytes = Buffer.byteLength(JSON.stringify(await storage.read(trackerSetupPath(A))));
  assert.ok(bytes <= TRACKER_SETUP_LIMITS.bytes);
  t.diagnostic(`${Object.keys(before.profiles).length} large definitions serialize to ${bytes} bytes; next denied at ${TRACKER_SETUP_LIMITS.bytes}-byte engineering guard.`);
});
test('setup account IDs accept the reviewed authority grammar including underscores', () => {
  assert.equal(trackerSetupPath('acct_owner_1'), 'account-history/tracker-setups/acct_owner_1.json');
  assert.doesNotThrow(() => trackerSetupPath('acct_' + 'x'.repeat(100)));
  assert.throws(() => trackerSetupPath('acct_' + 'x'.repeat(101)));
});

test('terminal account purge bypasses ordinary approval and leaves only permanent metadata', async () => {
  const { setups, storage } = await paidPair();
  const terminal = fixture({ store: storage, authorize: async () => false, coordinateSelection: () => false,
    eligibility: async () => { throw new Error('Terminal cleanup consulted paid access'); } }).setups;
  const result = await terminal.eraseAccount(A);
  assert.equal(result.closed, true); assert.equal(result.erased, true); assert.equal(result.freeDeckId, null);
  assert.deepEqual(result.profiles, {}); assert.equal(result.revision, 4);
  const raw = await storage.read(trackerSetupPath(A));
  assert.equal(JSON.stringify(raw).includes('<Tally>'), false);
  assert.equal(JSON.stringify(raw).includes('defaults'), false);
  assert.equal((await terminal.eraseAccount(A)).revision, 4);
  const fresh = fixture({ store: storage }).setups;
  await assert.rejects(fresh.save(A, 'deck_new', { revision: 4, definition: definition() }), code('TRACKER_STORE_CLOSED'));
});

test('purge works after close and on an absent root without deleting its fence', async () => {
  const { setups, storage } = fixture();
  await setups.save(A, 'deck_a', { revision: 0, definition: definition('Private original') });
  await setups.close(A, 1);
  assert.equal((await setups.read(A)).profiles.deck_a.name, 'Private original');
  const erased = await setups.eraseAccount(A);
  assert.equal(erased.revision, 3); assert.equal(erased.erased, true); assert.deepEqual(erased.profiles, {});
  const absent = await setups.eraseAccount(B);
  assert.equal(absent.closed, true); assert.equal(absent.revision, 1); assert.deepEqual(absent.profiles, {});
  assert.notEqual(await storage.read(trackerSetupPath(B)), null);
  assert.equal((await setups.eraseAccount(B)).revision, 1);
});

test('source-deck purge retains other bodies, clears only affected selection and never promotes', async () => {
  const { setups, storage } = await paidPair();
  const erased = await setups.eraseDeck(A, 'deck_a');
  assert.equal(erased.closed, false); assert.equal(erased.freeDeckId, null);
  assert.equal(erased.closedDecks.deck_a, true); assert.equal(Object.hasOwn(erased.profiles, 'deck_a'), false);
  assert.equal(erased.profiles.deck_b.name, 'B');
  const raw = await storage.read(trackerSetupPath(A)); assert.equal(raw.profiles.deck_b.includes('B'), true);
  assert.equal((await setups.eraseDeck(A, 'deck_a')).revision, erased.revision);
  const fresh = fixture({ store: storage, eligibility: async () => ({ paidThrough: 5000 }), now: () => 1000 }).setups;
  for (const operation of [
    () => fresh.save(A, 'deck_a', { revision: erased.revision, definition: definition('Resurrect') }),
    () => fresh.select(A, 'deck_a', erased.revision),
    () => fresh.move(A, 'deck_b', 'deck_a', erased.revision),
    () => fresh.move(A, 'deck_a', 'deck_new', erased.revision),
    () => fresh.remove(A, 'deck_a', erased.revision),
  ]) await assert.rejects(operation(), code('TRACKER_DECK_CLOSED'));
});

test('absent source-deck tombstone blocks first writes while ordinary setup removal permits recreation', async () => {
  const { setups } = fixture(); const closed = await setups.eraseDeck(A, 'deck_gone');
  assert.equal(closed.revision, 1); assert.deepEqual(closed.profiles, {}); assert.equal(closed.closedDecks.deck_gone, true);
  await assert.rejects(setups.save(A, 'deck_gone', { revision: 1, definition: definition() }), code('TRACKER_DECK_CLOSED'));
  await setups.save(A, 'deck_a', { revision: 1, definition: definition() }); await setups.remove(A, 'deck_a', 2);
  await setups.save(A, 'deck_a', { revision: 3, definition: definition('Intentionally recreated') });
  const result = await setups.read(A); assert.equal(result.profiles.deck_a.name, 'Intentionally recreated');
  assert.equal(result.closedDecks.deck_gone, true); assert.equal(Object.hasOwn(result.closedDecks, 'deck_a'), false);
});

for (const action of ['save', 'move']) test(`real REST 412 rejects a delayed ${action} after source erasure`, async t => {
  const entered = deferred(), release = deferred(); let hold = false;
  const rest = await startCompetitionRestFixture({ beforeConditionalPut: async () => { if (hold) { hold = false; entered.resolve(); await release.promise; } } });
  t.after(() => rest.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only'; const { setups } = fixture({ store: ledger });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition('ORIGINAL PRIVATE') });
  await setups.select(A, 'deck_a', 1); hold = true;
  const pending = action === 'save'
    ? setups.save(A, 'deck_a', { revision: 2, definition: definition('DELAYED PRIVATE') })
    : setups.move(A, 'deck_a', 'deck_new', 2);
  await entered.promise;
  const settled = pending.then(() => undefined, () => undefined);
  try { await setups.eraseDeck(A, action === 'save' ? 'deck_a' : 'deck_new'); } finally { release.resolve(); await settled; }
  await assert.rejects(pending, e => ['TRACKER_DECK_CLOSED', 'TRACKER_REVISION_CONFLICT'].includes(e.code));
  assert.equal(rest.conflicts, 1); const current = await setups.read(A);
  const removed = action === 'save' ? 'deck_a' : 'deck_new'; assert.equal(Object.hasOwn(current.profiles, removed), false);
  assert.equal(current.closedDecks[removed], true);
});

test('lost purge acknowledgement is unresolved but fixed-target retry observes the same permanent result', async () => {
  const memory = new MemoryAccountHistoryStore(); let lose = false;
  const unknown = Object.assign(new Error('Purge acknowledgement unknown'), { code: 'ACK_UNKNOWN' });
  const store = { read: p => memory.read(p), update: async (p, change) => {
    const result = await memory.update(p, change); if (lose) { lose = false; throw unknown; } return result;
  } };
  const { setups } = fixture({ store }); await setups.save(A, 'deck_a', { revision: 0, definition: definition('Erase me') });
  lose = true; await assert.rejects(setups.eraseAccount(A), e => e === unknown);
  const fresh = fixture({ store }).setups; const observed = await fresh.read(A);
  assert.equal(observed.erased, true); assert.deepEqual(observed.profiles, {});
  const resumed = await fresh.eraseAccount(A); assert.equal(resumed.revision, observed.revision);
});

test('marker capacity reserves cleanup slots for admitted bodies without eviction', async () => {
  const { setups, storage } = fixture({ eligibility: async () => ({ paidThrough: 5000 }), now: () => 1000 });
  await setups.save(A, 'deck_a', { revision: 0, definition: definition() });
  const raw = structuredClone(await storage.read(trackerSetupPath(A)));
  raw.closedDecks = Object.fromEntries(Array.from({ length: TRACKER_SETUP_LIMITS.closedDecks - 1 }, (_, i) => ['deck_old-' + i, true]));
  await storage.write(trackerSetupPath(A), raw);
  await assert.rejects(setups.save(A, 'deck_new', { revision: 1, definition: definition() }), code('TRACKER_STORAGE_LIMIT'));
  const purged = await setups.eraseDeck(A, 'deck_a');
  assert.equal(Object.keys(purged.closedDecks).length, TRACKER_SETUP_LIMITS.closedDecks); assert.deepEqual(purged.profiles, {});
  await assert.rejects(setups.eraseDeck(A, 'deck_never'), code('TRACKER_STORAGE_LIMIT'));
  assert.deepEqual(await setups.read(A), purged);
  const erased = await setups.eraseAccount(A); assert.equal(erased.erased, true);
  assert.equal(Object.keys(erased.closedDecks).length, TRACKER_SETUP_LIMITS.closedDecks);
});

test('terminal erasure at the revision guard cannot roll over or leave bodies because ordinary writes are disabled', async () => {
  const { setups, storage } = fixture(); await setups.save(A, 'deck_a', { revision: 0, definition: definition() });
  const raw = structuredClone(await storage.read(trackerSetupPath(A))); raw.revision = Number.MAX_SAFE_INTEGER;
  await storage.write(trackerSetupPath(A), raw);
  const erased = await setups.eraseAccount(A); assert.equal(erased.revision, Number.MAX_SAFE_INTEGER);
  assert.equal(erased.erased, true); assert.deepEqual(erased.profiles, {});
});
test('reserved marker bytes permit cleanup at the ordinary content budget without discarding prior fences', async t => {
  const large = { name: '😀'.repeat(80), trackers: Array.from({ length: 64 }, (_, i) => ({
    id: 't' + i.toString().padStart(46, '0'), kind: 'token', label: '😀'.repeat(60), splitTapped: true,
    defaults: { ready: Number.MAX_SAFE_INTEGER, tapped: Number.MAX_SAFE_INTEGER },
  })) };
  const profiles = Object.fromEntries(Array.from({ length: 37 }, (_, i) => ['deck_live-' + i, JSON.stringify(large)]));
  const closedDecks = Object.fromEntries(Array.from({ length: TRACKER_SETUP_LIMITS.closedDecks - 37 }, (_, i) =>
    ['deck_' + 'm'.repeat(76) + i.toString().padStart(4, '0'), true]));
  const { setups, storage } = fixture();
  const raw = { schemaVersion: 1, accountId: A, revision: 50, closed: false, freeDeckId: 'deck_live-0', profiles, closedDecks };
  const bytes = Buffer.byteLength(JSON.stringify(raw));
  assert.ok(bytes > TRACKER_SETUP_LIMITS.bytes); assert.ok(bytes <= TRACKER_SETUP_LIMITS.bytes + TRACKER_SETUP_LIMITS.closureBytes);
  await storage.write(trackerSetupPath(A), raw);
  const erasedDeck = await setups.eraseDeck(A, 'deck_live-0');
  assert.equal(erasedDeck.freeDeckId, null); assert.equal(Object.keys(erasedDeck.profiles).length, 36);
  assert.equal(Object.keys(erasedDeck.closedDecks).length, Object.keys(closedDecks).length + 1);
  for (const id of Object.keys(closedDecks)) assert.equal(erasedDeck.closedDecks[id], true);
  const erasedAccount = await setups.eraseAccount(A);
  assert.deepEqual(erasedAccount.profiles, {}); assert.equal(erasedAccount.erased, true);
  assert.equal(Object.keys(erasedAccount.closedDecks).length, Object.keys(erasedDeck.closedDecks).length);
  t.diagnostic(`Full content/marker fixture ${bytes} bytes; body guard ${TRACKER_SETUP_LIMITS.bytes}, permanent-marker reserve ${TRACKER_SETUP_LIMITS.closureBytes}. Cleanup preserved every prior fence.`);
});
test('malformed deck erasure cannot be interpreted as whole-account erasure', async () => {
  const { setups } = await paidPair(); const before = await setups.read(A);
  await assert.rejects(setups.eraseDeck(A, null), code('INVALID_TRACKER_REQUEST'));
  assert.deepEqual(await setups.read(A), before);
});
for (const executable of ['getter', 'toJSON']) test(`corrupt profile-map ${executable} never executes during state validation`, async () => {
  const { setups, storage } = fixture(); let calls = 0;
  const profiles = executable === 'getter'
    ? Object.defineProperty({}, 'deck_a', { enumerable: true, get() { calls++; return '{}'; } })
    : { toJSON() { calls++; return {}; } };
  await storage.write(trackerSetupPath(A), { schemaVersion: 1, accountId: A, revision: 1, closed: false, profiles });
  await assert.rejects(setups.read(A), code('INVALID_TRACKER_STATE'));
  assert.equal(calls, 0);
});
for (const kind of ['account', 'deck']) test(`valid pre-purge ${kind} ACK cannot confirm terminal erasure`, async () => {
  const memory = new MemoryAccountHistoryStore(); let previousAck = false;
  const store = { read: path => memory.read(path), update: async (path, change) => {
    const before = structuredClone(await memory.read(path)); const result = await memory.update(path, change);
    return previousAck ? before : result;
  } };
  const { setups } = await paidPair({ store });
  if (kind === 'account') await setups.close(A, 3); else await setups.eraseDeck(A, 'deck_unrelated');
  previousAck = true;
  const erase = () => kind === 'account' ? setups.eraseAccount(A) : setups.eraseDeck(A, 'deck_a');
  await assert.rejects(erase(), code('TRACKER_ERASURE_UNCONFIRMED'));
  const physical = await memory.read(trackerSetupPath(A));
  assert.equal(Object.hasOwn(physical.profiles || {}, 'deck_a'), false);
  if (kind === 'account') assert.equal(physical.erased, true); else assert.equal(physical.closedDecks.deck_a, true);
  previousAck = false;
  const retry = await erase();
  assert.equal(retry.revision, 5); assert.equal(Object.hasOwn(retry.profiles, 'deck_a'), false);
});