import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { TrackerSetupStore, trackerSetupPath } from '../src/tracker-setup-store.js';
import { TrackerOwnedService, TrackerSetupLifecycle } from '../src/tracker-owned-service.js';

const definition = name => ({ name, trackers: [{ id: 'count', kind: 'count', label: 'PRIVATE LABEL', defaults: { count: 7 } }] });
const subjectPath = subject => `account-history/subjects/${createHash('sha256').update(subject).digest('hex')}.json`;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const code = name => e => e?.code === name;
async function fixture({ versionedDecks = false } = {}) {
  const backing = new MemoryAccountHistoryStore(); let beforeReturn = null, afterUpdate = null, serial = 0;
  const store = {
    read: async path => { const value = structuredClone(await backing.read(path)); await beforeReturn?.(path, value); return value; },
    write: (...args) => backing.write(...args),
    update: async (...args) => { const value = await backing.update(...args); await afterUpdate?.(...args); return value; },
  };
  const history = new AccountHistory({ store, ...(versionedDecks && { versionedDecks }), createId: () => ++serial === 1 ? 'owner_1' : String(serial) });
  const accountId = await history.ensureAccount('provider');
  const deck = await history.createDeck(accountId, { commanderName: 'Alela' });
  const second = await history.createDeck(accountId, { commanderName: 'Brion' });
  const setups = new TrackerSetupStore({ store, now: () => 1000, eligibility: async () => ({ paidThrough: 5000 }),
    coordinateSelection: () => true,
    authorize: async (account, source) => await history.isAccountAvailable(account)
      && (!source || (await history.decks(account, { includeArchived: true })).some(item => item.deckId === source)),
  });
  await setups.save(accountId, deck.deckId, { revision: 0, definition: definition('PRIVATE A') });
  await setups.save(accountId, second.deckId, { revision: 1, definition: definition('PRIVATE B') });
  await setups.select(accountId, deck.deckId, 2);
  return { backing, store, history, setups, accountId, deck, second, owned: new TrackerOwnedService({ accountHistory: history, setups }),
    readHook: callback => { beforeReturn = callback; }, updateHook: callback => { afterUpdate = callback; } };
}
const accountIntent = (accountId, intentId = 'erase-old') => ({ intentId, kind: 'account', accountId });
const deckIntent = (accountId, deckId) => ({ intentId: 'erase-deck', kind: 'deck', accountId, deckId });
function lifecycle(setups, request, options = {}) {
  const record = { ...request, terminal: true };
  const resolveIntent = async id => id === record.intentId ? structuredClone(record) : null;
  return new TrackerSetupLifecycle({ setups, resolveIntent, ...options });
}

test('actual authority gives explicit captured owned reads/export/removal after lapse without creation or paid checks', async () => {
  const f = await fixture();
  f.history.ensureAccount = () => assert.fail('Owned setup operation created an account');
  f.setups.eligibility = () => assert.fail('Owned data operation consulted paid eligibility');
  const before = structuredClone(f.backing.values);
  const read = await f.owned.read('provider', f.accountId), exported = await f.owned.export('provider', f.accountId);
  assert.equal(read.accountId, f.accountId); assert.equal(exported.accountId, f.accountId);
  assert.equal(exported.data.profiles[f.deck.deckId].name, 'PRIVATE A'); assert.deepEqual(f.backing.values, before);
  const removed = await f.owned.remove('provider', f.accountId, f.second.deckId, 3);
  assert.equal(Object.hasOwn(removed.data.profiles, f.second.deckId), false);
  assert.equal(removed.data.freeDeckId, f.deck.deckId);
});

test('missing, foreign, stale and recreated captured targets deny with no implicit capture or retarget', async () => {
  const f = await fixture(), other = await f.history.ensureAccount('other');
  for (const method of ['read', 'export']) {
    await assert.rejects(f.owned[method]('provider', undefined), code('ACCOUNT_TARGET_REQUIRED'));
    await assert.rejects(f.owned[method]('provider', other), code('ACCOUNT_TARGET_CHANGED'));
    await assert.rejects(f.owned[method]('unknown', f.accountId), code('ACCOUNT_TARGET_CHANGED'));
  }
  await f.history.deleteAccount('provider'); const recreated = await f.history.ensureAccount('provider');
  assert.notEqual(recreated, f.accountId);
  await assert.rejects(f.owned.remove('provider', f.accountId, f.deck.deckId, 3), code('ACCOUNT_TARGET_CHANGED'));
  assert.equal(await f.backing.read(trackerSetupPath(recreated)), null);
});

test('ordinary selected-profile removal still respects coordination denial; archive preserves definitions', async () => {
  const f = await fixture(); f.setups.coordinateSelection = () => false;
  await f.history.updateDeck(f.accountId, f.deck.deckId, { archived: true });
  const exported = await f.owned.export('provider', f.accountId);
  assert.equal(exported.data.profiles[f.deck.deckId].name, 'PRIVATE A');
  await assert.rejects(f.owned.remove('provider', f.accountId, f.deck.deckId, 3), code('TRACKER_SELECTION_DENIED'));
  assert.equal((await f.setups.read(f.accountId)).freeDeckId, f.deck.deckId);
});

test('mapping replacement during setup I/O denies stale read/export rather than showing another account', async () => {
  for (const method of ['read', 'export']) {
    const f = await fixture(); const other = await f.history.ensureAccount('other');
    f.readHook(async path => { if (path === trackerSetupPath(f.accountId)) {
      f.readHook(null); await f.backing.write(subjectPath('provider'), { accountId: other });
    } });
    await assert.rejects(f.owned[method]('provider', f.accountId), code('ACCOUNT_TARGET_CHANGED'));
    assert.equal(await f.backing.read(trackerSetupPath(other)), null);
  }
});

test('postcheck rejection after a committed removal does not imply that the original write was absent', async () => {
  const f = await fixture(), other = await f.history.ensureAccount('other');
  f.updateHook(async path => { if (path === trackerSetupPath(f.accountId)) {
    f.updateHook(null); await f.backing.write(subjectPath('provider'), { accountId: other });
  } });
  await assert.rejects(f.owned.remove('provider', f.accountId, f.second.deckId, 3), code('ACCOUNT_TARGET_CHANGED'));
  const original = await f.backing.read(trackerSetupPath(f.accountId));
  assert.equal(Object.hasOwn(original.profiles, f.second.deckId), false);
  assert.equal(await f.backing.read(trackerSetupPath(other)), null);
});

test('owned export refuses an erased snapshot captured before awaited authority observation completes', async () => {
  const f = await fixture();
  f.readHook(async path => { if (path === trackerSetupPath(f.accountId)) {
    f.readHook(null); await f.setups.eraseAccount(f.accountId);
  } });
  await assert.rejects(f.owned.export('provider', f.accountId), code('TRACKER_SETUP_CHANGED'));
  const after = await f.owned.export('provider', f.accountId);
  assert.deepEqual(after.data.profiles, {}); assert.equal(after.data.erased, true);
  assert.equal(JSON.stringify(after).includes('PRIVATE'), false);
});

test('terminal entry requires a trusted matching terminal intent, never raw account IDs or owner methods', async () => {
  const f = await fixture(), request = accountIntent(f.accountId), eraser = lifecycle(f.setups, request);
  assert.equal(typeof f.owned.erase, 'undefined');
  const before = structuredClone(f.backing.values);
  for (const input of [f.accountId, { accountId: f.accountId }, { ...request, intentId: 'unknown' }, { ...request, accountId: 'acct_other' }]) {
    await assert.rejects(eraser.erase(input));
  }
  for (const terminal of [false, null, undefined, 'true']) {
    const bad = lifecycle(f.setups, request, { resolveIntent: async () => ({ ...request, terminal }) });
    await assert.rejects(bad.erase(request));
  }
  const retargeted = lifecycle(f.setups, request, { resolveIntent: async () => ({ ...request, accountId: 'acct_other', terminal: true }) });
  await assert.rejects(retargeted.erase(request), code('TRACKER_ERASURE_INTENT_CHANGED'));
  assert.deepEqual(f.backing.values, before);
});

test('terminal source-deck purge uses captured scope and does not consult ordinary coordination or paid access', async () => {
  const f = await fixture(), request = deckIntent(f.accountId, f.deck.deckId);
  f.setups.coordinateSelection = () => assert.fail('Terminal erasure consulted ordinary selection');
  f.setups.eligibility = () => assert.fail('Terminal erasure consulted paid access');
  const result = await lifecycle(f.setups, request).erase(request);
  assert.equal(result.accountId, f.accountId); assert.equal(result.deckId, f.deck.deckId);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  const exported = await f.owned.export('provider', f.accountId);
  assert.equal(exported.data.freeDeckId, null); assert.equal(exported.data.profiles[f.second.deckId].name, 'PRIVATE B');
  assert.equal(Object.hasOwn(exported.data.profiles, f.deck.deckId), false);
});

test('captured lifecycle input is detached before resolving intent so caller mutation cannot retarget it', async () => {
  const f = await fixture(), request = accountIntent(f.accountId), entered = deferred(), release = deferred();
  const other = await f.history.ensureAccount('other'); const stored = { ...request, terminal: true };
  const eraser = lifecycle(f.setups, request, { resolveIntent: async () => { entered.resolve(); await release.promise; return stored; } });
  const pending = eraser.erase(request); await entered.promise; request.accountId = other; release.resolve();
  const result = await pending; assert.equal(result.accountId, f.accountId);
  assert.equal(await f.backing.read(trackerSetupPath(other)), null);
  assert.equal((await f.setups.read(f.accountId)).erased, true);
});

test('unknown purge ACK then mapping loss and recreated B resumes only fixed A using a fresh lifecycle instance', async () => {
  const f = await fixture(), request = accountIntent(f.accountId);
  const unknown = Object.assign(new Error('Unknown erasure ACK'), { code: 'ACK_UNKNOWN' }); let lose = true;
  f.updateHook(path => { if (lose && path === trackerSetupPath(f.accountId)) { lose = false; throw unknown; } });
  await assert.rejects(lifecycle(f.setups, request).erase(request), e => e === unknown); f.updateHook(null);
  await f.history.deleteAccount('provider'); const replacement = await f.history.ensureAccount('provider');
  const replacementDeck = await f.history.createDeck(replacement, { commanderName: 'New commander' });
  await f.setups.save(replacement, replacementDeck.deckId, { revision: 0, definition: definition('REPLACEMENT PRIVATE') });
  const beforeB = structuredClone(await f.backing.read(trackerSetupPath(replacement)));
  f.history.existingAccount = () => assert.fail('Terminal recovery resolved current provider mapping');
  const resumed = await lifecycle(f.setups, request).erase(request);
  assert.equal(resumed.accountId, f.accountId); assert.equal(resumed.revision, 4);
  assert.deepEqual(await f.backing.read(trackerSetupPath(replacement)), beforeB);
  const original = await f.backing.read(trackerSetupPath(f.accountId));
  assert.equal(original.closed, true); assert.equal(original.erased, true);
  assert.equal(JSON.stringify(original).includes('PRIVATE'), false);
});

test('fixed-target purge resumes after earlier close and original account unavailability', async () => {
  const f = await fixture(), request = accountIntent(f.accountId);
  await f.setups.close(f.accountId, 3); await f.history.deleteAccount('provider');
  const result = await lifecycle(f.setups, request).erase(request);
  assert.equal(result.revision, 5); assert.equal(result.accountId, f.accountId);
  const raw = await f.backing.read(trackerSetupPath(f.accountId)); assert.equal(raw.erased, true);
  assert.equal(JSON.stringify(raw).includes('PRIVATE'), false);
});
for (const kind of ['account', 'deck']) test(`lifecycle never emits erased:true from a valid stale ${kind} ACK`, async () => {
  const f = await fixture();
  const request = kind === 'account' ? accountIntent(f.accountId) : deckIntent(f.accountId, f.deck.deckId);
  if (kind === 'account') await f.setups.close(f.accountId, 3);
  else await f.setups.eraseDeck(f.accountId, 'deck_unrelated');
  const eraser = lifecycle(f.setups, request); const update = f.store.update;
  f.store.update = async (path, change) => {
    const before = structuredClone(await f.backing.read(path)); await update(path, change); return before;
  };
  await assert.rejects(eraser.erase(request), code('TRACKER_ERASURE_UNCONFIRMED'));
  const physical = await f.backing.read(trackerSetupPath(f.accountId));
  assert.equal(Object.hasOwn(physical.profiles || {}, f.deck.deckId), false);
  f.store.update = update;
  const retry = await eraser.erase(request); assert.equal(retry.erased, true); assert.equal(retry.revision, 5);
});

for (const method of ['read', 'export']) test(`${method} accepts semantically identical profile maps with reordered keys`, async () => {
  const f = await fixture();
  await f.setups.eraseDeck(f.accountId, 'deck_unused-1'); await f.setups.eraseDeck(f.accountId, 'deck_unused-2');
  let reads = 0;
  f.readHook((path, value) => { if (path === trackerSetupPath(f.accountId) && ++reads === 2) {
    value.profiles = Object.fromEntries(Object.entries(value.profiles).reverse());
    value.closedDecks = Object.fromEntries(Object.entries(value.closedDecks).reverse());
  } });
  const result = await f.owned[method]('provider', f.accountId);
  assert.equal(result.accountId, f.accountId); assert.equal(result.data.revision, 5);
  assert.equal(result.data.profiles[f.deck.deckId].name, 'PRIVATE A');
  assert.equal(result.data.profiles[f.second.deckId].name, 'PRIVATE B');
  assert.equal(reads, 2);
});

test('semantic snapshot comparison still treats tracker array order as meaningful', async () => {
  const f = await fixture(); const ordered = definition('Two rows');
  ordered.trackers.push({ id: 'second', kind: 'count', label: 'Second', defaults: { count: 0 } });
  await f.setups.save(f.accountId, f.deck.deckId, { revision: 3, definition: ordered });
  let reads = 0;
  f.readHook((path, value) => { if (path === trackerSetupPath(f.accountId) && ++reads === 2) {
    const body = JSON.parse(value.profiles[f.deck.deckId]); body.trackers.reverse();
    value.profiles[f.deck.deckId] = JSON.stringify(body);
  } });
  await assert.rejects(f.owned.export('provider', f.accountId), code('TRACKER_SETUP_CHANGED'));
});
test('adapter tracker saves accept live and archived v2 members and reject closed source or account membership', async () => {
  const f = await fixture({ versionedDecks: true });
  const path = 'account-history/decks/' + f.accountId + '.json';
  const archived = { ...f.second, archived: true };
  const hidden = { ...f.deck, deckId: 'deck_hidden', notes: 'hidden source' };
  const envelope = { schemaVersion: 2, accountId: f.accountId, revision: 6, closed: false,
    decks: Object.fromEntries([f.deck, archived, hidden].map(metadata => [
      metadata.deckId, JSON.stringify({ rowType: 'normalized', metadata }),
    ])), closedDecks: { [hidden.deckId]: true } };
  await f.store.write(path, envelope);
  await f.setups.save(f.accountId, f.deck.deckId, { revision: 3, definition: definition('Live member') });
  await f.setups.save(f.accountId, f.second.deckId, { revision: 4, definition: definition('Archived member') });
  const before = structuredClone(await f.store.read(trackerSetupPath(f.accountId)));
  await assert.rejects(f.setups.save(f.accountId, hidden.deckId, { revision: 5, definition: definition('Hidden source') }), code('TRACKER_OWNER_REQUIRED'));
  await f.store.write(path, { ...envelope, closed: true });
  await assert.rejects(f.setups.save(f.accountId, f.deck.deckId, { revision: 5, definition: definition('Closed account') }), code('TRACKER_OWNER_REQUIRED'));
  assert.deepEqual(await f.store.read(trackerSetupPath(f.accountId)), before);
});
