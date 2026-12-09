import assert from 'node:assert/strict';
import test from 'node:test';
import { accountDeckPath } from '../src/account-deck-store.js';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { DeckFieldNoteSources } from '../src/deck-field-note-sources.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

test('a bounded owned picker distinguishes missing and explicit colors, and freezes the reviewed copy on first stage', async t => {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only';
  const store = accountHistoryStoreForEnvironment(ledger, 'staging');
  let serial = 0;
  const history = new AccountHistory({ store, now: () => 1000, createId: () => 'fixture-' + ++serial });
  const account = await history.ensureAccount('deck-note-owner');
  await history.ensureAccount('other-player');
  const deck = await history.createDeck(account, { name: 'Colorless build', commanderNames: ['Karn'], colors: [], notes: 'My private tuning notes' });
  assert.deepEqual((await history.decks(account))[0].colors, []);
  const path = accountDeckPath(account), root = path.slice(0, -5);
  assert.equal(database.read('staging/' + path)[deck.deckId].colors, '');
  const legacyId = 'deck_legacy';
  await store.write(root + '/' + legacyId + '.json', { deckId: legacyId, commanderName: 'Legacy / literal', createdAt: 1, updatedAt: 2 });
  await history.updateDeck(account, legacyId, { commanderNames: ['Legacy / literal'], notes: 'Editing private notes' });
  assert.equal(Object.hasOwn(database.read('staging/' + path)[legacyId], 'colors'), false);
  const sources = new DeckFieldNoteSources({ accountHistory: history }), point = new PodGroupStore({ store, now: () => 1000 });
  const start = database.calls.length;
  const first = (await sources.list('deck-note-owner', account, { limit: 1 })).data;
  const next = (await sources.list('deck-note-owner', account, { limit: 1, cursor: first.nextCursor })).data;
  assert.equal(next.nextCursor, null);
  assert.deepEqual(next.items[0].facts, { commanderName: 'Legacy / literal' });
  assert.deepEqual(first.items[0].facts, { deckName: 'Colorless build', commanderName: 'Karn', colors: [] });
  assert.doesNotMatch(JSON.stringify(first), /private tuning notes/);
  const reads = database.calls.slice(start).filter(call => call.method === 'GET' && call.path.endsWith(path));
  assert.equal(reads.length, 2);
  assert.ok(reads.every(call => /orderBy/.test(call.query)));
  await assert.rejects(sources.list('other-player', account), { code: 'ACCOUNT_TARGET_CHANGED' });

  const original = first.items[0];
  const resolve = selected => sources.resolve('deck-note-owner', account, selected);
  const intent = { kind: 'deck-field-note', selection: { deckId: deck.deckId, fields: ['colors'], revision: original.revision } };
  await history.updateDeck(account, deck.deckId, { archived: true, notes: 'Different private tuning notes' });
  const archived = (await sources.list('deck-note-owner', account)).data.items.find(item => item.deckId === deck.deckId);
  assert.equal(archived.archived, true);
  assert.equal(archived.revision, original.revision);
  const scope = { podId: 'pod_decknote', ownerId: account, kind: 'post', createRequestId: 'deck_note_attempt' }, body = { text: 'My own note' };
  await history.updateDeck(account, deck.deckId, { name: 'Renamed unselected fact' });
  await assert.rejects(point.stageStory(scope, body, intent, resolve), { code: 'DECK_NOTE_CONFLICT', status: 409 });
  const updated = (await sources.list('deck-note-owner', account)).data.items.find(item => item.deckId === deck.deckId);

  const approved = { ...intent, selection: { ...intent.selection, revision: updated.revision } };
  const firstCopy = await point.stageStory(scope, body, approved, resolve);
  assert.deepEqual(firstCopy.story, { kind: 'deck-field-note', attachment: { kind: 'saved-deck', schemaVersion: 1, facts: { colors: [] } } });
  assert.doesNotMatch(JSON.stringify(firstCopy), /deck_fixture|selection|Renamed unselected fact|archived/);
  const read = store.read;
  let observed, release;
  const started = new Promise(done => { observed = done; });
  const blocked = new Promise(done => { release = done; });
  const deckPath = root + '/' + deck.deckId + '.json';
  store.read = async path => {
    const value = await read(path);
    if (path === deckPath && observed) {
      observed();
      observed = null;
      await blocked;
    }
    return value;
  };
  const stalePoint = resolve(approved.selection);
  await started;
  try { await history.removeDeck(account, deck.deckId); } finally { release(); }
  await assert.rejects(stalePoint, { code: 'DECK_NOTE_UNAVAILABLE', status: 404 });
  assert.deepEqual(await point.stageStory(scope, body, approved, () => assert.fail('Exact retry reread the source')), firstCopy);
  assert.deepEqual((await point.publish(scope, 1)).story, firstCopy.story);
});

test('each saved-deck layout retains independent valid facts and denies invalid or closed identities', async t => {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store: ledger, createId: () => 'fact-layouts' });
  const owner = await history.ensureAccount('owner'), sources = new DeckFieldNoteSources({ accountHistory: history });
  for (const schemaVersion of [null, 1, 2]) {
    const rows = {
      deck_A: { deckId: 'deck_A', name: 'Surviving deck name', commanderName: 'Wrong scalar',
        commanderNames: ['Commander A', 'Commander B'], colors: ['W', 'W'], updatedAt: 'bad', notes: { invalid: 'private' } },
      deck_B: { deckId: 'deck_B', name: {}, commanderName: 'Keep / exact', colors: schemaVersion ? [] : ['G', 'W'], archived: true },
      deck_C: { deckId: 'deck_mismatch', name: 'Wrong storage key' },
      deck_D: { deckId: 'deck_D', name: 'Malformed archive state', archived: 'unknown' },
    };
    if (schemaVersion) rows.deck_E = { deckId: 'deck_E', name: 'Closed deck' };
    const decks = schemaVersion ? Object.fromEntries(Object.entries(rows).map(([key, metadata]) => [key,
      JSON.stringify(schemaVersion === 2 ? { rowType: 'compatible', metadata } : metadata)])) : rows;
    const raw = schemaVersion ? { schemaVersion, accountId: owner, revision: 1, closed: false, decks, closedDecks: { deck_E: true } } : decks;
    await ledger.write(accountDeckPath(owner), raw);
    const { data } = await sources.list('owner', owner);
    assert.deepEqual(data.items.map(({ deckId, archived, updatedAt, facts }) => ({ deckId, archived, updatedAt, facts })), [
      { deckId: 'deck_A', archived: false, updatedAt: null, facts: { deckName: 'Surviving deck name' } },
      { deckId: 'deck_B', archived: true, updatedAt: null, facts: { commanderName: 'Keep / exact', colors: schemaVersion ? [] : ['W', 'G'] } },
    ]);
    const [{ revision }] = data.items;
    assert.deepEqual((await sources.resolve('owner', owner, { deckId: 'deck_A', fields: ['deckName'], revision })).facts,
      { deckName: 'Surviving deck name' });
  }
});
