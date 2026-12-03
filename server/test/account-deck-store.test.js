import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountDeckStore, accountDeckPath, ACCOUNT_DECK_LIMITS } from '../src/account-deck-store.js';
import * as accountDeckStorage from '../src/account-deck-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { AccountHistory } from '../src/account-history.js';
import { firebaseShape, startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const A = 'acct_owner', B = 'acct_other', X = 'deck_A', Y = 'deck_B';
const code = expected => error => error.code === expected;
const row = (id = X, extra = {}) => ({ deckId: id, commanderName: 'Éowyn', commanderNames: ['Éowyn'],
  commanderColors: [[]], name: null, colors: [], notes: null, favorite: false, createdAt: 1, updatedAt: 2, ...extra });
const envelope = (decks = {}, extra = {}) => ({ schemaVersion: 1, accountId: A, revision: 4, closed: false,
  decks: Object.fromEntries(Object.entries(decks).map(([id, metadata]) => [id, JSON.stringify(metadata)])), closedDecks: {}, ...extra });
function fixture(initial = envelope(), override = {}) {
  let raw = initial, writes = 0, calls = 0;
  const storage = { async read() { return raw; }, async update(_path, change) { calls++; const next = change(raw);
    if (next !== raw) { writes++; raw = firebaseShape(next); } return next; }, ...override };
  return { decks: new AccountDeckStore({ store: storage }), storage, raw: () => raw, writes: () => writes, calls: () => calls };
}
const create = (store, id, revision, metadata = row(id)) => store.create(A, id, { revision, metadata });
const patch = (store, id, revision, changes) => store.patch(A, id, { revision, changes });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

// Gate 1: stored DTO invariants and read-only legacy classification. No business normalization or conversion.
test('canonical path and strict account/deck IDs', async () => {
  assert.equal(accountDeckPath(A), 'account-history/decks/acct_owner.json');
  for (const id of ['', '../x', 'acct_', 'acct_' + 'a'.repeat(101)]) assert.throws(() => accountDeckPath(id));
  const f = fixture();
  for (const id of ['deck_bad_id', 'deck_', '__proto__', 'deck_' + 'a'.repeat(81)]) await assert.rejects(create(f.decks, id, 4));
  assert.equal(f.calls(), 0);
});
test('new JSON rows preserve nulls, empties, Unicode and full paired metadata through actual RTDB', async t => {
  const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only'; await ledger.write(accountDeckPath(A), envelope());
  const decks = new AccountDeckStore({ store: ledger });
  const names = ['A'.repeat(120), '😀'.repeat(120)];
  const metadata = row(X, { commanderNames: names, commanderName: names.join(' / '), commanderColors: [[], ['R']], notes: '<literal> & café', name: null });
  await create(decks, X, 4, metadata);
  assert.equal(typeof rest.read(accountDeckPath(A)).decks[X], 'string');
  assert.deepEqual((await decks.read(A)).decks[X], metadata);
});
for (const shape of [[[], ['R']], [['R'], []], [[], []]]) test(`actual legacy paired RTDB shape ${JSON.stringify(shape)} stays observed and nonwritable`, async t => {
  const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' }); ledger.accessToken = async () => 'local-fixture-only';
  const metadata = row(X, { commanderName: 'A / B', commanderNames: ['A', 'B'], commanderColors: shape });
  await ledger.write(accountDeckPath(A), { [X]: metadata });
  const raw = rest.read(accountDeckPath(A)), decks = new AccountDeckStore({ store: ledger });
  const read = await decks.read(A); assert.equal(read.format, 'legacy'); assert.equal(read.revision, null);
  assert.deepEqual(read.decks[X], raw[X]);
  const expected = shape[0].length ? [['R']] : shape[1].length ? [null, ['R']] : undefined;
  assert.deepEqual(read.decks[X].commanderColors, expected);
  await assert.rejects(create(decks, Y, 0), code('DECK_CONVERSION_REQUIRED'));
  assert.deepEqual(rest.read(accountDeckPath(A)), raw);
});
test('legacy absent optional fields and single-commander fallback remain literal', async () => {
  const legacy = firebaseShape({ [X]: row() }); delete legacy[X].commanderNames;
  const f = fixture(legacy), read = await f.decks.read(A);
  assert.equal(read.format, 'legacy'); assert.equal(read.decks[X].commanderName, 'Éowyn');
  for (const field of ['commanderNames', 'commanderColors', 'name', 'notes', 'colors', 'archived']) assert.equal(Object.hasOwn(read.decks[X], field), false);
  assert.deepEqual(read.decks, legacy); assert.equal(f.writes(), 0);
});
for (const empty of [null, {}]) test(`legacy ${JSON.stringify(empty)} is never automatically initialized`, async () => {
  const f = fixture(empty); assert.equal((await f.decks.read(A)).revision, null);
  await assert.rejects(create(f.decks, X, 0), code('DECK_CONVERSION_REQUIRED'));
  await assert.rejects(patch(f.decks, X, 0, { notes: 'x' }), code('DECK_CONVERSION_REQUIRED'));
  assert.deepEqual(f.raw(), empty); assert.equal(f.writes(), 0);
});
for (const omitted of [{}, { decks: null, closedDecks: null }]) test(`valid envelope header tolerates only defined empty-map omissions ${JSON.stringify(omitted)}`, async () => {
  const f = fixture({ schemaVersion: 1, accountId: A, revision: 7, closed: false, ...omitted });
  assert.deepEqual((await f.decks.read(A)).decks, {}); await create(f.decks, X, 7); assert.equal((await f.decks.read(A)).revision, 8);
});
for (const bad of [
  { schemaVersion: 99 }, envelope({}, { accountId: B }), envelope({}, { revision: -1 }), envelope({}, { revision: 1.5 }),
  envelope({}, { closed: null }), envelope({}, { extra: true }), envelope({}, { decks: [] }),
  envelope({}, { closedDecks: { [X]: false } }), envelope({}, { decks: { [X]: '{}' } }),
  { [X]: row(Y) }, { invalid: row() }, { schemaVersion: 1, [X]: row() },
  envelope({ [X]: row(X, { commanderName: 'Wrong' }) }), envelope({ [X]: row(X, { colors: ['R', 'R'] }) }),
  envelope({ [X]: row(X, { archived: null }) }), envelope({ [X]: row(X, { createdAt: '1' }) }),
]) test(`corrupt/foreign state fails closed ${JSON.stringify(bad).slice(0, 110)}`, async () => {
  const f = fixture(bad); await assert.rejects(f.decks.read(A), code('INVALID_DECK_STATE'));
  await assert.rejects(create(f.decks, Y, 4)); await assert.rejects(f.decks.closeDeck(A, X, 4));
  assert.equal(f.raw(), bad); assert.equal(f.writes(), 0);
});
test('descriptors at request, row, nested array, maps and toJSON are rejected before execution', async () => {
  let executed = 0;
  const getter = object => Object.defineProperty(object, 'name', { enumerable: true, get() { executed++; return 'oops'; } });
  const array = ['R']; Object.defineProperty(array, '0', { enumerable: true, get() { executed++; return 'R'; } });
  const extraArray = []; extraArray.toJSON = () => { executed++; return []; };
  const evil = [getter(row()), row(X, { colors: array }), row(X, { commanderColors: [extraArray] }), row(X, { toJSON() { executed++; return {}; } })];
  for (const metadata of evil) { const f = fixture(); await assert.rejects(create(f.decks, X, 4, metadata)); assert.equal(f.calls(), 0); }
  const raw = envelope(); Object.defineProperty(raw.decks, X, { enumerable: true, get() { executed++; return '{}'; } });
  await assert.rejects(fixture(raw).decks.read(A));
  const request = { revision: 4 }; Object.defineProperty(request, 'metadata', { enumerable: true, get() { executed++; return row(); } });
  await assert.rejects(fixture().decks.create(A, X, request)); assert.equal(executed, 0);
});
test('invalid normalized metadata is rejected without rewriting or guessing it', async () => {
  for (const extra of [{ name: ' leading' }, { notes: 'a\nb' }, { commanderNames: ['a', 'b', 'c'] }, { commanderColors: [null] },
    { colors: ['C'] }, { name: 'a'.repeat(121) }, { notes: 'a'.repeat(501) }, { favorite: 1 }]) {
    const f = fixture(); await assert.rejects(create(f.decks, X, 4, row(X, extra))); assert.equal(f.calls(), 0);
  }
});
test('metadata archive/unarchive preserves body and never consults paid/selection/setup hooks', async () => {
  const f = fixture(envelope({ [X]: row() }));
  const decks = new AccountDeckStore({ store: f.storage, eligibility() { assert.fail('paid'); }, coordinateSelection() { assert.fail('selection'); }, eraseSetup() { assert.fail('setup'); } });
  await patch(decks, X, 4, { archived: true, updatedAt: 3 });
  assert.deepEqual((await decks.read(A)).decks[X], row(X, { archived: true, updatedAt: 3 }));
  await patch(decks, X, 5, { archived: false, updatedAt: 4 });
  assert.equal((await decks.read(A)).decks[X].archived, false); assert.deepEqual((await decks.read(A)).closedDecks, {});
});
test('patch keeps identity/creation time and validates the complete merged commander tuple', async () => {
  const f = fixture(envelope({ [X]: row() }));
  for (const changes of [{ deckId: Y }, { createdAt: 99 }, { commanderNames: ['Other'] }, { nonsense: 1 }]) await assert.rejects(patch(f.decks, X, 4, changes));
  assert.equal(f.writes(), 0);
});

// Gate 2: actual native REST/ETag races. A first live close uses the caller revision, purge merges latest.
async function heldRace(t, slow, winner, initial = envelope({ [X]: row(), [Y]: row(Y) })) {
  const entered = deferred(), release = deferred(); let hold = false;
  const rest = await startCompetitionRestFixture({ beforeConditionalPut: async () => { if (hold) { hold = false; entered.resolve(); await release.promise; } } });
  t.after(() => rest.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' }); ledger.accessToken = async () => 'local-fixture-only';
  await ledger.write(accountDeckPath(A), initial); const decks = new AccountDeckStore({ store: ledger });
  hold = true; const pending = slow(decks); const outcome = pending.then(value => ({ value }), error => ({ error }));
  await entered.promise; await winner(decks); release.resolve(); const result = await outcome;
  assert.equal(rest.conflicts, 1); return { decks, rest, result };
}
for (const operation of ['createB', 'editB', 'removeB', 'editA']) test(`held native412 ${operation} cannot restore closed A or refresh caller revision`, async t => {
  const initial = envelope({ [X]: row(), ...(operation === 'createB' ? {} : { [Y]: row(Y) }) });
  const slow = decks => operation === 'createB' ? create(decks, Y, 4)
    : operation === 'editB' ? patch(decks, Y, 4, { notes: 'late' })
      : operation === 'editA' ? patch(decks, X, 4, { notes: 'late' }) : decks.closeDeck(A, Y, 4);
  const { decks, result } = await heldRace(t, slow, decks => decks.closeDeck(A, X, 4), initial);
  assert.equal(result.error?.code, operation === 'editA' ? 'DECK_CLOSED' : 'DECK_REVISION_CONFLICT');
  const read = await decks.read(A); assert.equal(read.closedDecks[X], true); assert.equal(read.decks[X], undefined);
  assert.equal(read.closedDecks[Y], undefined); if (operation === 'editB') assert.equal(read.decks[Y].notes, null);
});
test('native412 two removals require explicit refreshed first-close revision then latest purges retain both fences', async t => {
  const { decks, result } = await heldRace(t, d => d.closeDeck(A, X, 4), d => d.closeDeck(A, Y, 4));
  assert.equal(result.error?.code, 'DECK_REVISION_CONFLICT');
  await decks.closeDeck(A, X, 5); await decks.purgeClosedDeck(A, X); await decks.purgeClosedDeck(A, Y);
  const read = await decks.read(A); assert.deepEqual(read.closedDecks, { [X]: true, [Y]: true }); assert.deepEqual(read.decks, {});
});
test('native412 purge merges a new unrelated acknowledged edit and preserves every marker', async t => {
  const initial = envelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true } });
  const { decks, result } = await heldRace(t, d => d.purgeClosedDeck(A, X), d => patch(d, Y, 4, { notes: 'acknowledged', updatedAt: 3 }), initial);
  assert.equal(result.error, undefined); const read = await decks.read(A);
  assert.equal(read.decks[Y].notes, 'acknowledged'); assert.equal(read.closedDecks[X], true); assert.equal(await decks.readClosingDeck(A, X), null);
});
test('native412 two terminal purges merge latest rather than lose a fence or restore a body', async t => {
  const initial = envelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true, [Y]: true } });
  const { decks, result } = await heldRace(t, d => d.purgeClosedDeck(A, X), d => d.purgeClosedDeck(A, Y), initial);
  assert.equal(result.error, undefined); const read = await decks.read(A);
  assert.deepEqual(read.closedDecks, { [X]: true, [Y]: true }); assert.deepEqual(read.decks, {});
  assert.equal(await decks.readClosingDeck(A, X), null); assert.equal(await decks.readClosingDeck(A, Y), null);
});
for (const slow of ['edit', 'close', 'purge']) test(`native412 account closure against ${slow} keeps account fence`, async t => {
  const initial = envelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: slow === 'purge' ? { [X]: true } : {} });
  const { decks, result } = await heldRace(t, d => slow === 'edit' ? patch(d, Y, 4, { notes: 'late' }) : slow === 'close' ? d.closeDeck(A, X, 4) : d.purgeClosedDeck(A, X), d => d.closeAccount(A, 4), initial);
  if (slow === 'edit') assert.equal(result.error?.code, 'DECK_ACCOUNT_CLOSED'); else assert.equal(result.error, undefined);
  assert.equal((await decks.read(A)).closed, true); await decks.purgeClosedAccount(A);
  assert.deepEqual((await decks.read(A)).decks, {}); await assert.rejects(create(decks, 'deck_fresh', 99), code('DECK_ACCOUNT_CLOSED'));
});

// Gate 3: trusted fixed-target terminal methods, exact acknowledgement and capacity/revision reserves.
test('closure hides retained body, purge keeps permanent fence across fresh instances', async () => {
  const f = fixture(envelope({ [X]: row(), [Y]: row(Y) }));
  await f.decks.closeDeck(A, X, 4); assert.equal((await f.decks.read(A)).decks[X], undefined);
  assert.deepEqual(await f.decks.readClosingDeck(A, X), row());
  await f.decks.purgeClosedDeck(A, X); const fresh = new AccountDeckStore({ store: f.storage });
  assert.equal(await fresh.readClosingDeck(A, X), null); assert.deepEqual((await fresh.read(A)).decks[Y], row(Y));
  await assert.rejects(create(fresh, X, 6), code('DECK_CLOSED')); await fresh.closeDeck(A, X, 0);
  assert.equal(await fresh.readClosingDeck(A, X), null); assert.equal((await fresh.read(A)).revision, 6);
});
test('purge requires closure and readClosingDeck never exposes a live body', async () => {
  const f = fixture(envelope({ [X]: row() }));
  await assert.rejects(f.decks.readClosingDeck(A, X), code('DECK_NOT_CLOSED'));
  await assert.rejects(f.decks.purgeClosedDeck(A, X), code('DECK_NOT_CLOSED'));
  await assert.rejects(f.decks.purgeClosedAccount(A), code('DECK_NOT_CLOSED')); assert.equal(f.writes(), 0);
});
for (const absent of [null, {}]) test(`admitted absent target ${JSON.stringify(absent)} gains minimal permanent fence`, async () => {
  const f = fixture(absent); await f.decks.closeDeck(A, X); await f.decks.purgeClosedDeck(A, X);
  const read = await f.decks.read(A); assert.equal(read.format, 'envelope'); assert.equal(read.closedDecks[X], true);
  assert.deepEqual(read.decks, {}); await assert.rejects(create(f.decks, X, read.revision), code('DECK_CLOSED'));
});
test('nonempty legacy terminal cleanup requires coordinated conversion rather than overwriting rows', async () => {
  const legacy = firebaseShape({ [X]: row() }), f = fixture(legacy);
  await assert.rejects(f.decks.closeDeck(A, X, 0), code('DECK_CONVERSION_REQUIRED')); assert.equal(f.raw(), legacy);
});
test('account closure retains hidden bodies, purge retains existing markers and fences all fresh IDs', async () => {
  const f = fixture(envelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true } }));
  await f.decks.closeAccount(A, 4); assert.deepEqual((await f.decks.read(A)).decks, {});
  assert.deepEqual(await f.decks.readClosingDeck(A, Y), row(Y)); await f.decks.purgeClosedAccount(A);
  const read = await f.decks.read(A); assert.equal(read.closed, true); assert.equal(read.closedDecks[X], true);
  assert.equal(await f.decks.readClosingDeck(A, Y), null); await f.decks.closeAccount(A, 0);
  await assert.rejects(create(f.decks, 'deck_new', read.revision), code('DECK_ACCOUNT_CLOSED'));
});
test('requests detach metadata and changes before awaiting storage', async () => {
  const entered = deferred(), release = deferred(), f = fixture();
  const update = f.storage.update; f.storage.update = async (...args) => { entered.resolve(); await release.promise; return update(...args); };
  const metadata = row(); const pending = create(f.decks, X, 4, metadata); await entered.promise;
  metadata.commanderNames[0] = 'Changed'; release.resolve(); await pending;
  assert.equal((await f.decks.read(A)).decks[X].commanderNames[0], 'Éowyn');
});
for (const ack of ['falsy', 'stale', 'malformed', 'sameRevisionWrongBody', 'sameRevisionMissingMarker']) test(`terminal ${ack} ACK never proves completion and never auto-replays`, async () => {
  const initial = envelope({ [X]: row() }); let calls = 0;
  const f = fixture(initial, { async update(_path, change) { calls++; const next = change(initial);
    if (ack === 'falsy') return null; if (ack === 'stale') return initial;
    if (ack === 'malformed') return { schemaVersion: 99 };
    const result = structuredClone(next);
    if (ack === 'sameRevisionWrongBody') result.decks[X] = JSON.stringify(row(X, { notes: 'different' })); else result.closedDecks = {};
    return result; } });
  await assert.rejects(f.decks.closeDeck(A, X, 4), code('DECK_ACK_UNCONFIRMED')); assert.equal(calls, 1);
});
test('lost committed ACK throws once; explicit same-target retry attains state without restoration', async () => {
  const f = fixture(envelope({ [X]: row() })); let lose = true; const update = f.storage.update;
  f.storage.update = async (...args) => { const next = await update(...args); if (lose) { lose = false; throw new Error('lost ACK'); } return next; };
  await assert.rejects(f.decks.closeDeck(A, X, 4), /lost ACK/); assert.equal(f.calls(), 1);
  const fresh = new AccountDeckStore({ store: f.storage }); await fresh.closeDeck(A, X, 4); assert.equal(f.writes(), 1);
  await fresh.purgeClosedDeck(A, X); await fresh.closeDeck(A, X, 4); assert.equal(await fresh.readClosingDeck(A, X), null);
});
test('normal create/edit ACK compares entire candidate semantically, not revision or map insertion order', async () => {
  for (const wrong of [true, false]) {
    const initial = envelope({ [Y]: row(Y) }); const f = fixture(initial, { async update(_p, change) { const next = change(initial);
      if (wrong) next.decks[Y] = JSON.stringify(row(Y, { notes: 'wrong' }));
      return { closedDecks: {}, decks: Object.fromEntries(Object.entries(next.decks).reverse()), closed: false, revision: 5, accountId: A, schemaVersion: 1 }; } });
    if (wrong) await assert.rejects(create(f.decks, X, 4), code('DECK_ACK_UNCONFIRMED')); else await create(f.decks, X, 4);
  }
});
test('reserved closure capacity counts live body+marker by union and never evicts', async () => {
  const bodies = Object.fromEntries(Array.from({ length: ACCOUNT_DECK_LIMITS.ids }, (_, i) => ['deck_' + i, row('deck_' + i)]));
  const f = fixture(envelope(bodies)); await f.decks.closeDeck(A, 'deck_0', 4); await f.decks.purgeClosedDeck(A, 'deck_0');
  const before = f.raw(); await assert.rejects(create(f.decks, 'deck_over', 6), code('DECK_STORAGE_LIMIT'));
  await assert.rejects(f.decks.closeDeck(A, 'deck_absent'), code('DECK_STORAGE_LIMIT'));
  assert.equal(f.raw(), before); assert.equal((await f.decks.read(A)).closedDecks.deck_0, true);
});
test('revision exhaustion blocks ordinary edits but allows fixed-target closure/purge without wrap or restoration', async () => {
  const f = fixture(envelope({ [X]: row() }, { revision: Number.MAX_SAFE_INTEGER }));
  await assert.rejects(patch(f.decks, X, Number.MAX_SAFE_INTEGER, { notes: 'late' }), code('DECK_STORAGE_LIMIT'));
  await assert.rejects(f.decks.closeDeck(A, X, Number.MAX_SAFE_INTEGER - 1), code('DECK_REVISION_CONFLICT'));
  await f.decks.closeDeck(A, X, Number.MAX_SAFE_INTEGER); await f.decks.purgeClosedDeck(A, X);
  await f.decks.closeDeck(A, X, 0); assert.equal((await f.decks.read(A)).revision, Number.MAX_SAFE_INTEGER);
  assert.equal(await f.decks.readClosingDeck(A, X), null);
});

test('nested array accessors/symbols/sparse entries and root/legacy-map accessors never execute', async () => {
  let executed = 0;
  const nested = ['R']; Object.defineProperty(nested, '0', { enumerable: true, get() { executed++; return 'R'; } });
  const symbols = []; symbols[Symbol('x')] = true;
  const sparse = new Array(1);
  const f = fixture();
  for (const paired of [[nested], [symbols], [sparse]]) await assert.rejects(create(f.decks, X, 4, row(X, { commanderColors: paired })));
  const header = envelope(); Object.defineProperty(header, 'revision', { enumerable: true, get() { executed++; return 4; } });
  const legacy = {}; Object.defineProperty(legacy, X, { enumerable: true, get() { executed++; return row(); } });
  for (const raw of [header, legacy]) await assert.rejects(fixture(raw).decks.read(A), code('INVALID_DECK_STATE'));
  assert.equal(executed, 0); assert.equal(f.calls(), 0);
});
test('a valid terminal ACK can omit empty maps and reorder metadata object keys without changing meaning', async () => {
  const initial = envelope({ [X]: row() });
  const f = fixture(initial, { async update(_p, change) { const next = change(initial);
    const body = JSON.parse(next.decks[X]); next.decks[X] = JSON.stringify(Object.fromEntries(Object.entries(body).reverse()));
    return next; } });
  await f.decks.closeDeck(A, X, 4);
  const empty = fixture(envelope({}, { closed: true }), { async update(_p, change) { change(envelope({}, { closed: true }));
    return { schemaVersion: 1, accountId: A, revision: 4, closed: true }; } });
  await empty.decks.purgeClosedAccount(A);
});
for (const operation of ['patch', 'purgeDeck', 'closeAccount', 'purgeAccount']) {
  for (const ack of ['lost', 'falsy', 'stale', 'wrongBody', 'wrongMarker']) test(`${operation} ${ack} acknowledgement remains unconfirmed, once only`, async () => {
    const initial = envelope({ [X]: row(), [Y]: row(Y) }, { closed: operation === 'purgeAccount', closedDecks: operation === 'purgeDeck' ? { [X]: true } : {} });
    let calls = 0;
    const f = fixture(initial, { async update(_p, change) { calls++; const next = change(initial);
      if (ack === 'lost') throw new Error('lost ACK'); if (ack === 'falsy') return false; if (ack === 'stale') return initial;
      const wrong = structuredClone(next);
      if (ack === 'wrongMarker') wrong.closedDecks.deck_foreign = true;
      else wrong.decks[Y] = JSON.stringify(row(Y, { notes: 'wrong body' }));
      return wrong; } });
    const pending = operation === 'patch' ? patch(f.decks, X, 4, { notes: 'changed' })
      : operation === 'purgeDeck' ? f.decks.purgeClosedDeck(A, X)
        : operation === 'closeAccount' ? f.decks.closeAccount(A, 4) : f.decks.purgeClosedAccount(A);
    await assert.rejects(pending, ack === 'lost' ? /lost ACK/ : code('DECK_ACK_UNCONFIRMED')); assert.equal(calls, 1);
  });
}
test('admitted absent account gains a closed root that survives empty-map RTDB removal', async () => {
  const f = fixture(null); await f.decks.closeAccount(A); const raw = f.raw();
  assert.equal(raw.closed, true); assert.equal(Object.hasOwn(raw, 'decks'), false); assert.equal(Object.hasOwn(raw, 'closedDecks'), false);
  await new AccountDeckStore({ store: f.storage }).purgeClosedAccount(A);
  assert.equal((await f.decks.read(A)).closed, true);
});
test('normal create cannot use a stale caller revision, existing ID or a permanently closed account', async () => {
  const f = fixture(envelope({ [X]: row() }));
  await assert.rejects(create(f.decks, Y, 3), code('DECK_REVISION_CONFLICT'));
  await assert.rejects(create(f.decks, X, 4), code('DECK_EXISTS'));
  await f.decks.closeAccount(A, 4); await assert.rejects(patch(f.decks, X, 5, { notes: 'late' }), code('DECK_ACCOUNT_CLOSED'));
});
test('content guard rejects addition without eviction and leaves closure/purge capacity for admitted IDs', async () => {
  const name = '😀'.repeat(120), bodies = {}; let size = 0, i = 0;
  while (true) {
    const next = row('deck_' + i, { commanderNames: [name, name], commanderName: name + ' / ' + name, commanderColors: [[], []], notes: '😀'.repeat(500) });
    const candidate = { ...bodies, [next.deckId]: next };
    if (Buffer.byteLength(JSON.stringify(Object.fromEntries(Object.entries(candidate).map(([key, body]) => [key, JSON.stringify(body)])))) > ACCOUNT_DECK_LIMITS.bytes) break;
    bodies[next.deckId] = next; size++; i++;
  }
  const f = fixture(envelope(bodies)); const before = f.raw();
  await assert.rejects(create(f.decks, 'deck_over', 4, row('deck_over', { commanderNames: [name, name], commanderName: name + ' / ' + name, commanderColors: [[], []], notes: '😀'.repeat(500) })), code('DECK_STORAGE_LIMIT'));
  assert.equal(f.raw(), before); await f.decks.closeDeck(A, 'deck_0', 4); await f.decks.purgeClosedDeck(A, 'deck_0');
  assert.equal(Object.keys((await f.decks.read(A)).decks).length, size - 1);
});
test('permanent marker capacity is checked on decode and corrupt roots are preserved', async () => {
  const markers = Object.fromEntries(Array.from({ length: ACCOUNT_DECK_LIMITS.ids + 1 }, (_, i) => ['deck_' + i, true]));
  const initial = envelope({}, { closedDecks: markers }), f = fixture(initial);
  await assert.rejects(f.decks.purgeClosedAccount(A), code('INVALID_DECK_STATE')); assert.equal(f.raw(), initial);
});
test('first live account closure preserves exact expected revision, even at saturation', async () => {
  const f = fixture(envelope({ [X]: row() }, { revision: Number.MAX_SAFE_INTEGER }));
  await assert.rejects(f.decks.closeAccount(A, Number.MAX_SAFE_INTEGER - 1), code('DECK_REVISION_CONFLICT'));
  await f.decks.closeAccount(A, Number.MAX_SAFE_INTEGER); await f.decks.purgeClosedAccount(A);
  await f.decks.closeAccount(A, 0); const read = await f.decks.read(A); assert.equal(read.revision, Number.MAX_SAFE_INTEGER); assert.deepEqual(read.decks, {});
});

test('a numeric-looking array property beyond the array-index range cannot mask a sparse slot', async () => {
  const colors = new Array(1); colors['4294967295'] = 'R';
  const legacy = { [X]: row(X, { colors }) }, f = fixture(legacy);
  await assert.rejects(f.decks.read(A), code('INVALID_DECK_STATE'));
  assert.equal(f.raw(), legacy); assert.equal(f.writes(), 0);
});


test('byte guard measures actual JSON-string rows rather than smaller decoded metadata', async () => {
  const bodies = Object.fromEntries(Array.from({ length: 800 }, (_, i) => ['deck_' + i, row('deck_' + i, { notes: '"'.repeat(500) })]));
  const initial = envelope(bodies);
  assert.ok(Buffer.byteLength(JSON.stringify(bodies)) < ACCOUNT_DECK_LIMITS.bytes);
  assert.ok(Buffer.byteLength(JSON.stringify(initial.decks)) > ACCOUNT_DECK_LIMITS.bytes);
  const f = fixture(initial); await assert.rejects(f.decks.read(A), code('INVALID_DECK_STATE'));
  await assert.rejects(f.decks.closeDeck(A, 'deck_0', 4), code('INVALID_DECK_STATE')); assert.equal(f.raw(), initial);
});


// Lead correction: bound the actual descriptor-validated stored strings BEFORE JSON parsing.
test('oversized stored JSON whitespace fails visibly without rewriting or claiming closure', async () => {
  const initial = envelope({ [X]: row() });
  initial.decks[X] = ' '.repeat(ACCOUNT_DECK_LIMITS.bytes) + initial.decks[X];
  assert.ok(Buffer.byteLength(JSON.stringify(initial.decks)) > ACCOUNT_DECK_LIMITS.bytes);
  assert.ok(Buffer.byteLength(JSON.stringify(encodedBodyMap({ [X]: row() }))) < ACCOUNT_DECK_LIMITS.bytes);
  const f = fixture(initial);
  const results = [];
  for (const action of [() => f.decks.read(A), () => f.decks.closeDeck(A, X, 4), () => f.decks.purgeClosedDeck(A, X),
    () => f.decks.closeAccount(A, 4), () => f.decks.purgeClosedAccount(A), () => create(f.decks, Y, 4),
    () => patch(f.decks, X, 4, { notes: 'edited' })]) {
    results.push(await action().then(() => 'accepted', error => error.code));
  }
  assert.deepEqual(results, Array(7).fill('INVALID_DECK_STATE'));
  assert.equal(f.raw(), initial); assert.equal(f.writes(), 0);
});
function encodedBodyMap(decks) {
  return Object.fromEntries(Object.entries(decks).map(([key, body]) => [key, JSON.stringify(body)]));
}
test('raw string byte guard follows own-data validation and never executes a map accessor', async () => {
  let executed = 0; const initial = envelope();
  Object.defineProperty(initial.decks, X, { enumerable: true, get() { executed++; return ' '.repeat(ACCOUNT_DECK_LIMITS.bytes); } });
  const f = fixture(initial); await assert.rejects(f.decks.read(A), code('INVALID_DECK_STATE'));
  await assert.rejects(f.decks.closeDeck(A, X, 4), code('INVALID_DECK_STATE'));
  assert.equal(executed, 0); assert.equal(f.writes(), 0);
});
for (const flags of [{ favorite: null, archived: null }, { favorite: null }, { archived: null },
  { favorite: null, archived: true }, { favorite: false, archived: null }, {}]) {
  test(`legacy optional flags remain exactly observed ${JSON.stringify(flags)}`, async () => {
    const metadata = row(); delete metadata.favorite; Object.assign(metadata, flags);
    const initial = { [X]: metadata }, f = fixture(initial), observed = await f.decks.read(A);
    assert.equal(observed.format, 'legacy'); assert.equal(observed.revision, null);
    assert.deepEqual(observed.decks, initial);
    for (const key of ['favorite', 'archived']) {
      assert.equal(Object.hasOwn(observed.decks[X], key), Object.hasOwn(metadata, key));
      assert.equal(observed.decks[X][key], metadata[key]);
    }
    await assert.rejects(create(f.decks, Y, 0), code('DECK_CONVERSION_REQUIRED'));
    assert.equal(f.raw(), initial); assert.equal(f.writes(), 0);
  });
}
test('actual legacy writer null-flag update stays readable after native RTDB omits both fields', async t => {
  const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const storage = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  storage.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store: storage, createId: () => 'A', now: () => 1234 });
  await history.createDeck(A, { commanderName: 'A', colors: ['R'] });
  const updated = await history.updateDeck(A, X, { favorite: null, archived: null });
  assert.equal(updated.favorite, null); assert.equal(updated.archived, null);
  const raw = rest.read(accountDeckPath(A));
  assert.equal(Object.hasOwn(raw[X], 'favorite'), false); assert.equal(Object.hasOwn(raw[X], 'archived'), false);
  const decks = new AccountDeckStore({ store: storage }), beforeCalls = rest.calls.length;
  const observed = await decks.read(A);
  assert.equal(observed.format, 'legacy'); assert.equal(observed.revision, null); assert.deepEqual(observed.decks, raw);
  await assert.rejects(decks.closeDeck(A, X, 0), code('DECK_CONVERSION_REQUIRED'));
  assert.equal(rest.calls.slice(beforeCalls).some(call => call.method !== 'GET'), false);
  assert.deepEqual(rest.read(accountDeckPath(A)), raw);
});
for (const flags of [{ favorite: null }, { favorite: false, archived: null }, {}]) {
  test(`writable envelopes remain strict despite legacy flag compatibility ${JSON.stringify(flags)}`, async () => {
    const body = row(); delete body.favorite; Object.assign(body, flags);
    const f = fixture(); await assert.rejects(create(f.decks, X, 4, body), code('INVALID_DECK_REQUEST')); assert.equal(f.calls(), 0);
    const stored = fixture(envelope({ [X]: body }));
    await assert.rejects(stored.decks.read(A), code('INVALID_DECK_STATE'));
    await assert.rejects(stored.decks.closeDeck(A, X, 4), code('INVALID_DECK_STATE')); assert.equal(stored.writes(), 0);
  });
}


// N1 exposes the same pure ordinary view used by canonical reads and native CAS callbacks.
test('N1 pure classified ordinary view retains literal legacy and hides envelope closing bodies', async () => {
  assert.equal(typeof accountDeckStorage.classifyAccountDeckRoot, 'function');
  const classify = accountDeckStorage.classifyAccountDeckRoot;
  const legacy = { [X]: row(X, { favorite: null, archived: null, commanderName: 'A / B', commanderNames: ['A', 'B'], commanderColors: [null, ['R']] }) };
  assert.deepEqual(classify(legacy, A).decks, legacy); assert.equal(classify(legacy, A).revision, null);
  const raw = envelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true } });
  assert.deepEqual(classify(raw, A), await fixture(raw).decks.read(A));
  assert.deepEqual(Object.keys(classify(raw, A).decks), [Y]);
  assert.deepEqual(classify(envelope({ [X]: row() }, { closed: true }), A).decks, {});
  const observed = classify(legacy, A); observed.decks[X].commanderColors[1].push('G');
  assert.deepEqual(legacy[X].commanderColors, [null, ['R']]);
});
test('N1 pure classified view rejects own accessors, foreign scope and raw capacity without side effects', () => {
  assert.equal(typeof accountDeckStorage.classifyAccountDeckRoot, 'function');
  let executed = 0; const raw = envelope();
  Object.defineProperty(raw.decks, X, { enumerable: true, get() { executed++; return '{}'; } });
  assert.throws(() => accountDeckStorage.classifyAccountDeckRoot(raw, A), code('INVALID_DECK_STATE'));
  assert.throws(() => accountDeckStorage.classifyAccountDeckRoot(envelope({}, { accountId: B }), A), code('INVALID_DECK_STATE'));
  const oversized = envelope({ [X]: row() }); oversized.decks[X] = ' '.repeat(ACCOUNT_DECK_LIMITS.bytes) + oversized.decks[X];
  assert.throws(() => accountDeckStorage.classifyAccountDeckRoot(oversized, A), code('INVALID_DECK_STATE'));
  assert.equal(executed, 0);
});

// FFA-SUB-006f: pure codec preparation only. No current reader/writer is switched to v2.
const codecApis = () => {
  for (const name of ['encodeNormalizedDeckRow', 'encodeCompatibleDeckRow', 'classifyDeckCodecRoot', 'reencodeDeckEnvelopeV2', 'matchesDeckEnvelopeAck']) {
    assert.equal(typeof accountDeckStorage[name], 'function', name + ' must be implemented');
  }
  return accountDeckStorage;
};
const codecEnvelope = (decks = { [X]: row() }, extra = {}, rowType = 'compatible') => ({
  schemaVersion: 2, accountId: A, revision: 7, closed: false,
  decks: Object.fromEntries(Object.entries(decks).map(([key, metadata]) => [key, JSON.stringify({ rowType, metadata })])),
  closedDecks: {}, ...extra,
});
const reverseMap = value => Object.fromEntries(Object.entries(value).reverse());

test('v2 codec literal metadata round-trips without tag leakage, defaults or positional repair', () => {
  const c = codecApis();
  const variants = [row(), row(X, { favorite: null, archived: null }), row(X, { favorite: false, archived: false }), row(X, { createdAt: -0, updatedAt: -0 }),
    ...[[], [null, ['R']], [['R']], [[], []], [[], ['R']], [['R'], []]].map(commanderColors => row(X, {
      commanderName: 'A / B', commanderNames: ['A', 'B'], commanderColors,
    }))];
  const omitted = row(); for (const key of ['favorite', 'archived', 'name', 'notes', 'commanderNames', 'commanderColors', 'colors']) delete omitted[key];
  omitted.commanderName = 'Literal / single name'; variants.push(omitted);
  const longNames = ['😀'.repeat(120), 'É'.repeat(120)];
  variants.push(row(X, { commanderName: longNames.join(' / '), commanderNames: longNames, commanderColors: [[], ['R']], notes: '<literal> & café' }));
  for (const metadata of variants) {
    const json = c.encodeCompatibleDeckRow(X, metadata);
    assert.deepEqual(JSON.parse(json), { rowType: 'compatible', metadata });
    const raw = codecEnvelope({}, { decks: { [X]: json } });
    const observed = c.classifyDeckCodecRoot(firebaseShape(raw), A);
    assert.deepEqual(observed.decks, { [X]: metadata });
    assert.equal(Object.hasOwn(observed.decks[X], 'rowType'), false);
    assert.equal(Object.hasOwn(observed, 'rowTypes'), false);
    assert.deepEqual(c.reencodeDeckEnvelopeV2(raw, A), raw);
  }
  const strict = row(); const json = c.encodeNormalizedDeckRow(X, strict);
  assert.deepEqual(JSON.parse(json), { rowType: 'normalized', metadata: strict });
  const observed = c.classifyDeckCodecRoot(codecEnvelope({}, { decks: { [X]: json } }), A);
  observed.decks[X].commanderNames[0] = 'Detached'; assert.equal(strict.commanderNames[0], 'Éowyn');
});

test('v2 codec both profiles keep strict IDs commander invariants timestamps and exact fields', () => {
  const c = codecApis();
  const missing = key => { const body = row(); delete body[key]; return body; };
  const invalidRows = [missing('commanderName'), missing('createdAt'), missing('updatedAt'), row(Y),
    row(X, { commanderName: 'Mismatch' }), row(X, { commanderNames: [] }), row(X, { commanderNames: ['A', 'B', 'C'] }),
    row(X, { commanderColors: null }), row(X, { commanderColors: [[], []] }), row(X, { colors: ['R', 'R'] }),
    row(X, { colors: ['C'] }), row(X, { createdAt: -1 }), row(X, { updatedAt: Number.MAX_SAFE_INTEGER + 1 }),
    row(X, { createdAt: '1' }), row(X, { name: ' leading' }), row(X, { notes: 'a\nb' }),
    row(X, { commanderName: 'e\u0301', commanderNames: ['e\u0301'] }), row(X, { notes: 'x'.repeat(501) }),
    row(X, { favorite: 0 }), row(X, { archived: '' }), row(X, { rowType: 'compatible' })];
  for (const encode of [c.encodeNormalizedDeckRow, c.encodeCompatibleDeckRow]) {
    for (const metadata of invalidRows) assert.throws(() => encode(X, metadata), code('INVALID_DECK_REQUEST'));
    for (const target of ['a', 'deck_', 'deck_bad_id', 'deck_' + 'x'.repeat(81)]) assert.throws(() => encode(target, row(target)), code('INVALID_DECK_REQUEST'));
  }
  const relaxed = [missing('favorite'), row(X, { favorite: null }), row(X, { archived: null }), row(X, { commanderColors: [] }), row(X, { commanderColors: [null] })];
  for (const metadata of relaxed) {
    assert.throws(() => c.encodeNormalizedDeckRow(X, metadata), code('INVALID_DECK_REQUEST'));
    assert.deepEqual(JSON.parse(c.encodeCompatibleDeckRow(X, metadata)).metadata, metadata);
    const raw = codecEnvelope({ [X]: metadata }, {}, 'normalized');
    assert.throws(() => c.classifyDeckCodecRoot(raw, A), code('INVALID_DECK_STATE'));
  }
});

test('v2 codec actual H and native RTDB oracle preserves literal storage and immediate null response separately', async t => {
  const c = codecApis(); const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only';
  let number = 0; const history = new AccountHistory({ store, createId: () => String(++number), now: () => 1234 });
  const shapes = [[[], ['R']], [['R'], []], [[], []]], expected = [[null, ['R']], [['R']], undefined];
  for (let index = 0; index < shapes.length; index++) {
    const created = await history.createDeck(A, { commanderNames: ['A', 'B'], commanderColors: shapes[index], colors: ['R'] });
    // Current H requires the explicit complete tuple when native RTDB omitted/truncated its empty slots.
    const updated = await history.updateDeck(A, created.deckId, { commanderColors: shapes[index], favorite: null, archived: null, name: null, notes: null });
    for (const key of ['favorite', 'archived', 'name', 'notes']) assert.equal(updated[key], null);
    const native = (await store.read(accountDeckPath(A)))[created.deckId];
    for (const key of ['favorite', 'archived', 'name', 'notes']) assert.equal(Object.hasOwn(native, key), false);
    assert.deepEqual(native.commanderColors, expected[index]);
    const literal = codecEnvelope({}, { decks: {
      [created.deckId]: c.encodeCompatibleDeckRow(created.deckId, native),
      [X]: c.encodeCompatibleDeckRow(X, { ...updated, deckId: X }),
    } });
    await store.write('codec-oracle/' + index + '.json', literal);
    const stored = await store.read('codec-oracle/' + index + '.json');
    assert.equal(typeof stored.decks[created.deckId], 'string');
    const observed = c.classifyDeckCodecRoot(stored, A).decks;
    assert.deepEqual(observed[created.deckId], native);
    assert.deepEqual(observed[X], { ...updated, deckId: X });
  }
  await assert.rejects(history.createDeck(A, { commanderName: 'A', rowType: 'compatible' }), /not allowed/);
  await assert.rejects(history.updateDeck(A, 'deck_1', { rowType: 'compatible' }), /not allowed/);
});

test('v2 codec serialization retains full closed bodies markers header and revision without initialization', () => {
  const c = codecApis();
  for (const closed of [false, true]) {
    const raw = envelope({ [X]: row(), [Y]: row(Y) }, { revision: Number.MAX_SAFE_INTEGER, closed, closedDecks: { [X]: true, deck_removed: true } });
    const before = structuredClone(raw), v2 = c.reencodeDeckEnvelopeV2(raw, A);
    assert.deepEqual(raw, before); assert.equal(v2.schemaVersion, 2);
    for (const key of ['accountId', 'revision', 'closed', 'closedDecks']) assert.deepEqual(v2[key], raw[key]);
    for (const key of [X, Y]) assert.deepEqual(JSON.parse(v2.decks[key]), { rowType: 'normalized', metadata: JSON.parse(raw.decks[key]) });
    assert.deepEqual(c.classifyDeckCodecRoot(v2, A).decks, closed ? {} : { [Y]: row(Y) });
    assert.deepEqual(c.reencodeDeckEnvelopeV2(v2, A), v2);
  }
  for (const raw of [null, {}, { [X]: row() }]) assert.throws(() => c.reencodeDeckEnvelopeV2(raw, A), code('INVALID_DECK_STATE'));
  for (const version of [1, 2]) {
    for (const maps of [{}, { decks: null, closedDecks: null }]) {
      const raw = { schemaVersion: version, accountId: A, revision: 8, closed: true, ...maps };
      assert.deepEqual(c.reencodeDeckEnvelopeV2(raw, A), { schemaVersion: 2, accountId: A, revision: 8, closed: true, decks: {}, closedDecks: {} });
    }
  }
  const legacy = { [X]: row(X, { favorite: null }) };
  assert.deepEqual(c.classifyDeckCodecRoot(legacy, A), accountDeckStorage.classifyAccountDeckRoot(legacy, A));
  const v1 = envelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true } });
  assert.deepEqual(c.classifyDeckCodecRoot(v1, A), accountDeckStorage.classifyAccountDeckRoot(v1, A));
  const signed = envelope(); signed.decks[X] = JSON.stringify(row()).replace('"createdAt":1', '"createdAt":-0');
  const retained = c.reencodeDeckEnvelopeV2(signed, A);
  assert.ok(Object.is(JSON.parse(retained.decks[X]).metadata.createdAt, -0));
});

test('v2 codec rejects malformed foreign unknown wrappers headers and hidden bodies', () => {
  const c = codecApis();
  const bad = [codecEnvelope({}, { schemaVersion: 3 }), codecEnvelope({}, { accountId: B }), codecEnvelope({}, { revision: -1 }),
    codecEnvelope({}, { revision: Number.MAX_SAFE_INTEGER + 1 }), codecEnvelope({}, { closed: null }), codecEnvelope({}, { extra: true }),
    codecEnvelope({}, { decks: [] }), codecEnvelope({}, { closedDecks: { [X]: false } }), codecEnvelope({}, { decks: { [X]: row() } }),
    codecEnvelope({}, { decks: { [X]: '{}' } }), codecEnvelope({}, { decks: { [X]: '{' } }),
    ...[{ rowType: 'unknown', metadata: row() }, { rowType: 'compatible', metadata: row(), extra: true }, { metadata: row() },
      { rowType: 'compatible', metadata: row(Y) }, { rowType: 'normalized', metadata: row(X, { favorite: null }) }]
      .map(body => codecEnvelope({}, { closed: true, closedDecks: { [X]: true }, decks: { [X]: JSON.stringify(body) } }))];
  for (const raw of bad) {
    const before = structuredClone(raw);
    assert.throws(() => c.classifyDeckCodecRoot(raw, A), code('INVALID_DECK_STATE'));
    assert.throws(() => c.reencodeDeckEnvelopeV2(raw, A), code('INVALID_DECK_STATE'));
    assert.deepEqual(raw, before); assert.equal(c.matchesDeckEnvelopeAck(raw, raw, A), false);
  }
});

test('v2 codec descriptor safety rejects own getters setters symbols functions sparse arrays and cycles without execution', () => {
  const c = codecApis(); let executed = 0;
  const getter = object => Object.defineProperty(object, 'name', { enumerable: true, get() { executed++; return 'oops'; } });
  const arrayGetter = ['R']; Object.defineProperty(arrayGetter, '0', { enumerable: true, get() { executed++; return 'R'; } });
  const sparse = new Array(1), extended = []; extended.extra = 'R';
  const numeric = new Array(1); numeric['4294967295'] = 'R';
  const symbol = row(); symbol[Symbol('extra')] = true;
  const hidden = row(); Object.defineProperty(hidden, 'extra', { value: 1 });
  const setter = row(); Object.defineProperty(setter, 'notes', { enumerable: true, set() { executed++; } });
  const cycle = row(); cycle.notes = cycle;
  const json = row(X, { toJSON() { executed++; return row(); } });
  const invalidRows = [getter(row()), row(X, { colors: arrayGetter }), row(X, { colors: sparse }), row(X, { colors: extended }),
    row(X, { colors: numeric }), symbol, hidden, setter, cycle, json, row(X, { colors: new Set(['R']) })];
  for (const encode of [c.encodeNormalizedDeckRow, c.encodeCompatibleDeckRow]) {
    for (const metadata of invalidRows) assert.throws(() => encode(X, metadata), code('INVALID_DECK_REQUEST'));
  }
  const rootGetter = codecEnvelope(); Object.defineProperty(rootGetter, 'revision', { enumerable: true, get() { executed++; return 7; } });
  const mapGetter = codecEnvelope(); Object.defineProperty(mapGetter.decks, X, { enumerable: true, get() { executed++; return '{}'; } });
  const markerGetter = codecEnvelope(); Object.defineProperty(markerGetter.closedDecks, Y, { enumerable: true, get() { executed++; return true; } });
  const rootJson = codecEnvelope(); rootJson.toJSON = () => { executed++; return {}; };
  const legacy = { [X]: row(X, { colors: arrayGetter }) };
  for (const raw of [rootGetter, mapGetter, markerGetter, rootJson, legacy]) {
    assert.throws(() => c.classifyDeckCodecRoot(raw, A), code('INVALID_DECK_STATE'));
    assert.throws(() => c.reencodeDeckEnvelopeV2(raw, A), code('INVALID_DECK_STATE'));
    assert.equal(c.matchesDeckEnvelopeAck(raw, codecEnvelope(), A), false);
    assert.equal(c.matchesDeckEnvelopeAck(codecEnvelope(), raw, A), false);
  }
  assert.equal(executed, 0);
});

test('v2 codec measures actual stored UTF8 whitespace before parse and output wrappers with escaping', () => {
  const c = codecApis(), raw = codecEnvelope(); raw.decks[X] = ' '.repeat(ACCOUNT_DECK_LIMITS.bytes) + raw.decks[X];
  const parse = JSON.parse; let parses = 0;
  JSON.parse = (...args) => { parses++; return parse(...args); };
  try {
    assert.throws(() => c.classifyDeckCodecRoot(raw, A), code('INVALID_DECK_STATE'));
    assert.throws(() => c.reencodeDeckEnvelopeV2(raw, A), code('INVALID_DECK_STATE'));
  } finally { JSON.parse = parse; }
  assert.equal(parses, 0);
  assert.equal(c.matchesDeckEnvelopeAck(raw, codecEnvelope(), A), false);
  const bodies = {}; let candidate, v2Bytes = 0;
  for (let index = 0; v2Bytes <= ACCOUNT_DECK_LIMITS.bytes; index++) {
    const key = 'deck_' + index; bodies[key] = row(key, { notes: '"'.repeat(500) }); candidate = envelope(bodies);
    v2Bytes = Buffer.byteLength(JSON.stringify(codecEnvelope(bodies).decks), 'utf8');
  }
  assert.ok(Buffer.byteLength(JSON.stringify(candidate.decks), 'utf8') <= ACCOUNT_DECK_LIMITS.bytes);
  const before = structuredClone(candidate);
  assert.throws(() => c.reencodeDeckEnvelopeV2(candidate, A), code('DECK_STORAGE_LIMIT'));
  assert.deepEqual(candidate, before);
  const multibyte = codecEnvelope({ [X]: row(X, { notes: '😀'.repeat(500) }) });
  assert.ok(Buffer.byteLength(JSON.stringify(multibyte.decks), 'utf8') > JSON.stringify(multibyte.decks).length);
  assert.deepEqual(c.classifyDeckCodecRoot(multibyte, A).decks[X].notes, '😀'.repeat(500));
});

test('v2 codec reserves union marker capacity without eviction or capacity increase', () => {
  const c = codecApis();
  assert.deepEqual(ACCOUNT_DECK_LIMITS, { ids: 1024, bytes: 1024 * 1024, closureBytes: 128 * 1024 });
  const bodies = Object.fromEntries(Array.from({ length: ACCOUNT_DECK_LIMITS.ids }, (_, index) => ['deck_' + index, row('deck_' + index)]));
  const markers = Object.fromEntries(Object.keys(bodies).map(key => [key, true]));
  assert.ok(Buffer.byteLength(JSON.stringify(markers), 'utf8') <= ACCOUNT_DECK_LIMITS.closureBytes);
  const raw = codecEnvelope(bodies, { closedDecks: markers });
  assert.deepEqual(c.classifyDeckCodecRoot(raw, A).decks, {});
  const encoded = c.reencodeDeckEnvelopeV2(raw, A);
  assert.equal(Object.keys(encoded.decks).length, ACCOUNT_DECK_LIMITS.ids); assert.deepEqual(encoded.closedDecks, markers);
  const over = structuredClone(raw); over.closedDecks.deck_extra = true;
  assert.throws(() => c.classifyDeckCodecRoot(over, A), code('INVALID_DECK_STATE'));
  assert.throws(() => c.reencodeDeckEnvelopeV2(over, A), code('INVALID_DECK_STATE'));
  assert.equal(Object.keys(raw.closedDecks).length, ACCOUNT_DECK_LIMITS.ids);
});

test('v2 codec ACK requires a full computed valid envelope and ignores only object insertion order', () => {
  const c = codecApis(); const expected = codecEnvelope({ [X]: row(), [Y]: row(Y, { colors: ['R', 'G'] }) }, { closedDecks: { [X]: true, deck_gone: true } });
  const reordered = reverseMap(structuredClone(expected)); reordered.closedDecks = reverseMap(reordered.closedDecks);
  reordered.decks = reverseMap(reordered.decks);
  for (const key of Object.keys(reordered.decks)) {
    const wrapper = JSON.parse(reordered.decks[key]); wrapper.metadata = reverseMap(wrapper.metadata);
    reordered.decks[key] = JSON.stringify(reverseMap(wrapper));
  }
  assert.equal(c.matchesDeckEnvelopeAck(expected, reordered, A), true);
  assert.equal(c.matchesDeckEnvelopeAck(envelope({ [X]: row() }), envelope({ [X]: row() }), A), true);
  const wrong = [];
  for (const extra of [{ schemaVersion: 1 }, { accountId: B }, { revision: 6 }, { closed: true }, { closedDecks: { [X]: true } }]) wrong.push({ ...structuredClone(expected), ...extra });
  for (const [key, change] of [[X, body => { body.metadata.notes = 'wrong hidden body'; }], [X, body => { body.rowType = 'normalized'; }],
    [X, body => { delete body.metadata.name; }], [X, body => { body.metadata.favorite = null; }],
    [Y, body => { body.metadata.colors.reverse(); }]]) {
    const next = structuredClone(expected), wrapper = JSON.parse(next.decks[key]); change(wrapper); next.decks[key] = JSON.stringify(wrapper); wrong.push(next);
  }
  for (const result of [undefined, null, false, 0, '', {}, { [X]: row() }, ...wrong]) assert.equal(c.matchesDeckEnvelopeAck(expected, result, A), false);
  for (const uncomputed of [undefined, null, false, {}, { [X]: row() }, c.classifyDeckCodecRoot(expected, A)]) {
    assert.equal(c.matchesDeckEnvelopeAck(uncomputed, expected, A), false);
  }
  const empty = codecEnvelope({}, { closed: true });
  assert.equal(c.matchesDeckEnvelopeAck(empty, { schemaVersion: 2, accountId: A, revision: 7, closed: true }, A), true);
  const signed = codecEnvelope({}, { decks: { [X]: c.encodeCompatibleDeckRow(X, row(X, { createdAt: -0 })) } });
  assert.equal(c.matchesDeckEnvelopeAck(signed, codecEnvelope({ [X]: row(X, { createdAt: 0 }) }), A), false);
  assert.equal(c.matchesDeckEnvelopeAck(signed, structuredClone(signed), A), true);
});

test('v2 codec current store refuses v2 for every read mutation and terminal path without downgrade', async () => {
  const raw = codecEnvelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true } }), f = fixture(raw);
  assert.throws(() => accountDeckStorage.classifyAccountDeckRoot(raw, A), code('INVALID_DECK_STATE'));
  const actions = [() => f.decks.read(A), () => f.decks.readClosingDeck(A, X), () => create(f.decks, 'deck_new', 7),
    () => patch(f.decks, Y, 7, { notes: 'late' }), () => f.decks.closeDeck(A, Y, 7), () => f.decks.purgeClosedDeck(A, X),
    () => f.decks.closeAccount(A, 7), () => f.decks.purgeClosedAccount(A)];
  for (const action of actions) await assert.rejects(action(), code('INVALID_DECK_STATE'));
  assert.equal(f.writes(), 0); assert.equal(f.raw(), raw);
  const v1 = fixture(); await create(v1.decks, X, 4);
  assert.equal(v1.raw().schemaVersion, 1); assert.deepEqual(JSON.parse(v1.raw().decks[X]), row());
  assert.equal(Object.hasOwn(JSON.parse(v1.raw().decks[X]), 'rowType'), false);
});

test('v2 codec actual held native H PUT loses with 412 and refuses newly seeded v2 without replay', { timeout: 5000 }, async t => {
  const entered = deferred(), release = deferred(); let hold = false, conditionalPuts = 0;
  const path = accountDeckPath(A);
  const rest = await startCompetitionRestFixture({ beforeConditionalPut: async request => {
    if (request.path === '/' + path) { conditionalPuts++; if (hold) { hold = false; entered.resolve(); await release.promise; } }
  } });
  t.after(async () => { release.resolve(); await rest.close(); });
  const store = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only';
  await store.write(path, { [X]: row(X, { colors: ['R'] }), [Y]: row(Y, { colors: ['R'] }) });
  const history = new AccountHistory({ store, now: () => 10 });
  hold = true; const pending = history.updateDeck(A, Y, { notes: 'late' }).then(value => ({ value }), error => ({ error }));
  assert.equal(await Promise.race([entered.promise.then(() => true), pending.then(() => false)]), true);
  const seeded = codecEnvelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [X]: true } });
  try { await store.write(path, seeded); } finally { release.resolve(); }
  const result = await pending;
  assert.equal(rest.conflicts, 1); assert.equal(result.error?.code, 'INVALID_DECK_STATE'); assert.equal(conditionalPuts, 1);
  assert.deepEqual(rest.read(path), seeded);
  await assert.rejects(history.decks(A), code('INVALID_DECK_STATE'));
  assert.deepEqual(rest.read(path), seeded);
});

test('v2 codec keeps current H legacy purge null ACK valid only after its callback computed null', async t => {
  const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only';
  const path = accountDeckPath(A), accountPath = 'account-history/accounts/' + A + '.json', gamesPath = 'account-history/games/' + A + '.json';
  const history = new AccountHistory({ store });
  await store.write(path, { [X]: row() }); await store.write(accountPath, { accountId: A }); await store.write(gamesPath, { game_saved: { gameId: 'game_saved' } });
  const update = store.update.bind(store); let calls = 0;
  store.update = async (target, change) => { if (target === path) { calls++; return null; } return update(target, change); };
  await assert.rejects(history.purgeDeletionTarget(A), code('DECK_METADATA_UNCONFIRMED'));
  assert.equal(calls, 1); assert.deepEqual(await store.read(path), firebaseShape({ [X]: row() }));
  assert.deepEqual(await store.read(accountPath), { accountId: A }); assert.deepEqual(await store.read(gamesPath), { game_saved: { gameId: 'game_saved' } });
  store.update = async (target, change) => { if (target === path) calls++; return update(target, change); };
  assert.deepEqual(await history.purgeDeletionTarget(A), { targetAccountId: A, purged: true });
  assert.equal(calls, 2); assert.equal(await store.read(path), null); assert.equal(await store.read(accountPath), null); assert.equal(await store.read(gamesPath), null);
});

const adapterStore = storage => new accountDeckStorage.VersionedAccountDeckStore({ store: storage });

test('deck adapter keeps strict and history-derived updates distinct across both envelope versions', async () => {
  for (const initial of [envelope({ [X]: row() }), codecEnvelope({ [X]: row() }, {}, 'normalized')]) {
    const f = fixture(initial), store = adapterStore(f.storage), captured = await store.capture(A, X);
    assert.equal(captured.target, X);
    assert.equal(captured.rowType, 'normalized');
    const nullable = row(X, { favorite: null, archived: null, createdAt: 1, updatedAt: -0 });
    await assert.rejects(patch(store, X, captured.revision, { favorite: null }), code('INVALID_DECK_REQUEST'));
    await assert.rejects(store.patchFromHistory(A, X, captured, row(X, { colors: ['C'] })), code('INVALID_DECK_REQUEST'));
    if (initial.schemaVersion === 1) {
      await assert.rejects(store.patchFromHistory(A, X, captured, nullable), code('DECK_CONVERSION_REQUIRED'));
      assert.equal(f.writes(), 0);
      await store.patchFromHistory(A, X, captured, row(X, { updatedAt: -0 }));
      assert.equal(f.raw().schemaVersion, 1);
      assert.ok(Object.is(JSON.parse(f.raw().decks[X]).updatedAt, -0));
    } else {
      const saved = await store.patchFromHistory(A, X, captured, nullable);
      assert.deepEqual(saved.decks[X], nullable);
      assert.deepEqual(JSON.parse(f.raw().decks[X]), { rowType: 'compatible', metadata: nullable });
      await store.patchFromHistory(A, X, await store.capture(A, X), row());
      assert.equal(JSON.parse(f.raw().decks[X]).rowType, 'compatible');
    }
    const next = await store.capture(A, Y);
    await store.createFromHistory(A, Y, next, row(Y));
    const created = JSON.parse(f.raw().decks[Y]);
    assert.deepEqual(created, initial.schemaVersion === 1 ? row(Y) : { rowType: 'normalized', metadata: row(Y) });
    await assert.rejects(store.patchFromHistory(A, Y, next, row(Y)), code('DECK_REVISION_CONFLICT'));
  }
});

test('deck adapter checks original tag, row, account, version and revision inside its conditional write', async () => {
  const source = codecEnvelope();
  for (const winner of [
    codecEnvelope({}, { revision: 8 }),
    codecEnvelope({ [X]: row(X, { notes: 'Changed' }) }),
    codecEnvelope({ [X]: row() }, {}, 'normalized'),
    envelope({ [X]: row() }, { revision: 7 }),
    { [X]: row() }, null,
  ]) {
    let calls = 0;
    const store = adapterStore({ read: async () => source, update: async (_path, change) => { calls++; return change(winner); } });
    const captured = await store.capture(A, X);
    await assert.rejects(store.patchFromHistory(A, X, captured, row(X, { notes: 'Late' })), code('DECK_REVISION_CONFLICT'));
    assert.equal(calls, 1);
    await assert.rejects(store.patchFromHistory(B, X, captured, row()), code('INVALID_DECK_REQUEST'));
    await assert.rejects(store.patchFromHistory(A, Y, captured, row(Y)), code('INVALID_DECK_REQUEST'));
    assert.equal(calls, 1);
  }
});

test('deck adapter terminal primitives retain hidden bodies, irreversible fences and saturated revisions', async () => {
  for (const seed of [envelope, codecEnvelope]) {
    const raw = seed({ [X]: row(), [Y]: row(Y) }, { revision: Number.MAX_SAFE_INTEGER });
    const f = fixture(raw), store = adapterStore(f.storage);
    await assert.rejects(patch(store, X, raw.revision, { notes: 'late' }), code('DECK_STORAGE_LIMIT'));
    await store.closeDeck(A, X, raw.revision);
    assert.deepEqual((await store.read(A)).decks, { [Y]: row(Y) });
    assert.deepEqual(await store.readClosingDeck(A, X), row());
    assert.equal(f.raw().decks[X], raw.decks[X]);
    await store.purgeClosedDeck(A, X);
    assert.equal(f.raw().closedDecks[X], true);
    await assert.rejects(create(store, X, raw.revision), code('DECK_CLOSED'));
    await store.closeAccount(A, raw.revision);
    assert.deepEqual(await store.readClosingDeck(A, Y), row(Y));
    await store.purgeClosedAccount(A);
    const state = await store.read(A);
    assert.equal(state.schemaVersion, raw.schemaVersion);
    assert.equal(state.revision, Number.MAX_SAFE_INTEGER);
    assert.equal(state.closed, true);
    assert.deepEqual(state.closedDecks, { [X]: true });
    assert.deepEqual(state.decks, {});
  }
  for (const raw of [null, {}, { [X]: row() }]) {
    const f = fixture(raw), store = adapterStore(f.storage);
    assert.equal((await store.capture(A, X)).format, 'legacy');
    for (const operation of [() => create(store, X, 0), () => store.closeDeck(A, X), () => store.closeAccount(A)]) {
      await assert.rejects(operation(), code('DECK_CONVERSION_REQUIRED'));
    }
    assert.equal(f.writes(), 0);
  }
});

test('deck adapter rejects unknown and wrong full receipts after one logical update', async () => {
  const initial = codecEnvelope({ [X]: row(), [Y]: row(Y) }, { closedDecks: { [Y]: true } });
  for (const fault of ['hidden', 'tag', 'marker', 'revision', 'null', 'uncomputed', 'lost']) {
    let calls = 0;
    const store = adapterStore({ read: async () => initial, async update(_path, change) {
      calls++;
      if (fault === 'uncomputed') return initial;
      const next = structuredClone(change(initial));
      if (fault === 'lost') throw Error('Lost ACK');
      if (fault === 'null') return null;
      if (fault === 'hidden') next.decks[Y] = accountDeckStorage.encodeCompatibleDeckRow(Y, row(Y, { notes: 'Wrong' }));
      if (fault === 'tag') next.decks[Y] = accountDeckStorage.encodeNormalizedDeckRow(Y, row(Y));
      if (fault === 'marker') delete next.closedDecks[Y];
      if (fault === 'revision') next.revision--;
      return next;
    } });
    const captured = await store.capture(A, X);
    await assert.rejects(store.patchFromHistory(A, X, captured, row(X, { notes: 'Edited' })),
      fault === 'lost' ? /Lost ACK/ : code('DECK_ACK_UNCONFIRMED'));
    assert.equal(calls, 1);
  }
});

test('deck adapter compares the exact captured revision including signed zero', async () => {
  const source = codecEnvelope({ [X]: row() }, { revision: -0 });
  const winner = { ...source, revision: 0 };
  const store = adapterStore({ read: async () => source, update: async (_path, change) => change(winner) });
  const captured = await store.capture(A, X);
  await assert.rejects(store.patchFromHistory(A, X, captured, row()), code('DECK_REVISION_CONFLICT'));
});

const revisionOperations = {
  create: (store, expected) => create(store, Y, expected),
  patch: (store, expected) => patch(store, X, expected, { notes: 'Edited' }),
  closeDeck: (store, expected) => store.closeDeck(A, X, expected),
  closeAccount: (store, expected) => store.closeAccount(A, expected),
};

for (const [version, seed] of [[1, envelope], [2, codecEnvelope]]) {
  for (const [operation, run] of Object.entries(revisionOperations)) {
    for (const stored of [-0, +0]) {
      const sign = Object.is(stored, -0) ? '-0' : '+0';
      test(`deck adapter v${version} ${operation} requires matching signed zero for stored ${sign}`, async () => {
        const original = seed({ [X]: row() }, { revision: stored });
        const f = fixture(structuredClone(original)), store = adapterStore(f.storage);
        await assert.rejects(run(store, -stored), code('DECK_REVISION_CONFLICT'));
        assert.equal(f.writes(), 0);
        assert.deepEqual(f.raw(), original);
        const saved = await run(store, stored);
        assert.equal(saved.revision, 1);
        assert.equal(f.writes(), 1);
      });
    }
  }
}

test('default v1 store retains numeric equality for signed zero', async () => {
  for (const run of Object.values(revisionOperations)) {
    const f = fixture(envelope({ [X]: row() }, { revision: -0 }));
    assert.equal((await run(f.decks, +0)).revision, 1);
    assert.equal(f.writes(), 1);
  }
});

test('signed zero checks preserve omitted-revision and achieved-closure behavior', async () => {
  for (const seed of [envelope, codecEnvelope]) {
    for (const close of [revisionOperations.closeDeck, revisionOperations.closeAccount]) {
      const live = fixture(seed({ [X]: row() }, { revision: -0 }));
      await assert.rejects(close(adapterStore(live.storage)), code('INVALID_DECK_REQUEST'));
      assert.equal(live.writes(), 0);
      const empty = fixture(seed({}, { revision: -0 }));
      assert.equal((await close(adapterStore(empty.storage))).revision, 1);
      const closed = fixture(seed({ [X]: row() }, { revision: -0, closed: true }));
      assert.equal((await close(adapterStore(closed.storage), +0)).revision, -0);
      assert.equal(closed.writes(), 0);
    }
  }
});

test('deck adapter native close and purge retain v1/v2 fences across fresh instances', async t => {
  const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const storage = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  storage.accessToken = async () => 'local-fixture-only';
  const path = accountDeckPath(A);
  for (const seed of [envelope, codecEnvelope]) {
    const original = seed({ [X]: row(), [Y]: row(Y) }, { revision: Number.MAX_SAFE_INTEGER - 1 });
    await storage.write(path, original);
    await adapterStore(storage).closeDeck(A, X, original.revision);
    assert.deepEqual(await adapterStore(storage).readClosingDeck(A, X), row());
    const closing = await storage.read(path);
    assert.equal(closing.decks[X], original.decks[X]);
    assert.equal(closing.revision, Number.MAX_SAFE_INTEGER);
    await adapterStore(storage).purgeClosedDeck(A, X);
    const purged = await storage.read(path);
    assert.equal(Object.hasOwn(purged.decks, X), false);
    assert.equal(purged.decks[Y], original.decks[Y]);
    assert.deepEqual(purged.closedDecks, { [X]: true });
    await adapterStore(storage).closeAccount(A, Number.MAX_SAFE_INTEGER);
    assert.deepEqual(await adapterStore(storage).readClosingDeck(A, Y), row(Y));
    await adapterStore(storage).purgeClosedAccount(A);
    const final = await storage.read(path);
    assert.deepEqual(final, { schemaVersion: original.schemaVersion, accountId: A, revision: Number.MAX_SAFE_INTEGER,
      closed: true, closedDecks: { [X]: true } });
    await assert.rejects(create(adapterStore(storage), Y, Number.MAX_SAFE_INTEGER), code('DECK_ACCOUNT_CLOSED'));
  }
});

test('deck adapter held native terminal PUT refuses a competing acknowledged revision', { timeout: 5000 }, async t => {
  const path = accountDeckPath(A), entered = deferred(), release = deferred();
  let attempts = 0;
  const rest = await startCompetitionRestFixture({ beforeConditionalPut: async request => {
    if (request.path === '/' + path) { attempts++; entered.resolve(); await release.promise; }
  } });
  t.after(async () => { release.resolve(); await rest.close(); });
  const storage = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' });
  storage.accessToken = async () => 'local-fixture-only';
  const seed = codecEnvelope(), target = adapterStore(storage);
  await storage.write(path, seed);
  const pending = target.closeDeck(A, X, seed.revision).then(() => null, failure => failure);
  assert.equal(await Promise.race([entered.promise.then(() => true), pending.then(() => false)]), true);
  const winner = codecEnvelope({ [X]: row(X, { notes: 'New revision' }) }, { revision: 8, closedDecks: { [Y]: true } });
  try { await storage.write(path, winner); } finally { release.resolve(); }
  assert.equal((await pending)?.code, 'DECK_REVISION_CONFLICT');
  assert.equal(attempts, 1);
  assert.equal(rest.conflicts, 1);
  assert.deepEqual(await storage.read(path), winner);
});

test('deck adapter refuses excessive output bytes and marker union without eviction', async () => {
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const rows = {};
  let length = bytes(rows), over;
  for (let index = 0; ; index++) {
    const key = 'deck_' + index;
    const body = row(key, { notes: '"'.repeat(500) });
    const json = accountDeckStorage.encodeNormalizedDeckRow(key, body);
    const increment = bytes({ [key]: json }) - 2 + Number(index > 0);
    if (length + increment > ACCOUNT_DECK_LIMITS.bytes) { over = body; break; }
    rows[key] = json;
    length += increment;
  }
  const raw = codecEnvelope({}, { decks: rows, closedDecks: { deck_0: true } });
  const f = fixture(raw), store = adapterStore(f.storage);
  assert.ok(bytes(rows) <= ACCOUNT_DECK_LIMITS.bytes);
  await assert.rejects(create(store, over.deckId, raw.revision, over), code('DECK_STORAGE_LIMIT'));
  assert.equal(f.raw(), raw);
  const markers = Object.fromEntries(Array.from({ length: ACCOUNT_DECK_LIMITS.ids }, (_, n) => ['deck_' + n, true]));
  const full = codecEnvelope({}, { closedDecks: markers });
  const fenced = fixture(full);
  await assert.rejects(adapterStore(fenced.storage).closeDeck(A, X), code('DECK_STORAGE_LIMIT'));
  assert.equal(fenced.raw(), full);
  const surplus = codecEnvelope();
  surplus.decks[X] = ' '.repeat(ACCOUNT_DECK_LIMITS.bytes) + surplus.decks[X];
  const invalid = fixture(surplus);
  await assert.rejects(adapterStore(invalid.storage).closeDeck(A, X, 7), code('INVALID_DECK_STATE'));
  assert.equal(invalid.writes(), 0);
});
