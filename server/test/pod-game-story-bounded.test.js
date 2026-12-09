import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { AccountHistory, MemoryAccountHistoryStore, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGameStorySources } from '../src/pod-game-story.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  let rejectQueries = false;
  const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture',
    fetchImpl: (url, init) => rejectQueries && new URL(url).searchParams.has('orderBy') ? Promise.resolve(new Response('{}', { status: 400 })) : fetch(url, init) });
  ledger.accessToken = async () => 'local-fixture-only';
  const store = accountHistoryStoreForEnvironment(ledger, 'staging'), history = new AccountHistory({ store, createId: () => 'bounded' });
  const account = await history.ensureAccount('alice'), path = `account-history/verified-progress/${account}`, legacy = `account-history/games/${account}`;
  const source = new PodGameStorySources({ accountHistory: history });
  const game = { completionVerified: true, commanderName: 'Own Commander', gameFormat: 'commander', tableSize: 4, won: true, completedAt: 10_000 };
  return { database, store, history, account, path, legacy, source, game, reject() { rejectQueries = true; } };
}
function bounded(calls, path, legacy) {
  const gets = calls.filter(call => call.method === 'GET');
  assert.equal(gets.some(call => !call.query && [path + '.json', legacy + '.json'].includes(call.path.replace('/staging/', ''))), false, 'No whole owned history read');
  for (const call of gets.filter(call => /orderBy/.test(call.query ?? ''))) assert.ok(call.returnedEntries <= 21);
  return { gets: gets.length, bytes: gets.reduce((sum, call) => sum + call.responseBytes, 0) };
}
test('native bounded picker merges ties and recovered ownership, survives deleted boundaries and resolves by exact indexed game ID', async t => {
  const f = await fixture(t), games = {}, recovered = {}, legacy = {}, expected = new Set();
  for (let index = 0; index < 121; index++) { const id = 'game_native-' + index; expected.add(id); games[hash(id)] = { ...f.game, gameId: id, completedAt: 10_000 - Math.floor(index / 8) }; }
  const undated = { ...f.game, gameId: 'game_undated' }; delete undated.completedAt; games[hash('undated')] = undated; expected.add(undated.gameId);
  for (let index = 0; index < 18; index++) { const id = 'game_recovered-' + index, sourceGameId = 'owned-source-' + index;
    recovered[hash('proof-' + index)] = { ...f.game, gameId: id, sourceGameId, completedAt: 10_000 - Math.floor(index / 2) };
    legacy[id] = { gameId: id, sourceGameId }; if (index < 10) expected.add(id); else if (index % 2) delete legacy[id]; else legacy[id].sourceGameId = 'wrong'; }
  const shadow = hash('proof-17'); games[shadow] = { ...f.game, gameId: 'game_shadow-owner', completionVerified: false };
  await f.store.write(f.path + '.json', { games, appearanceRecovery: { games: recovered } }); await f.store.write(f.legacy + '.json', legacy);
  let cursor = null, first = true, previous = Infinity; const seen = new Set(), metrics = [];
  do { const start = f.database.calls.length, page = await f.source.list('alice', f.account, { limit: 20, cursor });
    assert.equal(page.data.schemaVersion, 2); metrics.push(bounded(f.database.calls.slice(start), f.path, f.legacy));
    for (const item of page.data.items) { assert.ok(expected.has(item.gameId)); assert.ok(!seen.has(item.gameId)); seen.add(item.gameId); assert.ok((item.completedAt ?? -1) <= previous); previous = item.completedAt ?? -1; }
    assert.notEqual(page.data.nextCursor, cursor === null ? 'not-a-cursor' : cursor);
    cursor = page.data.nextCursor;
    if (first) { first = false; const edge = page.data.items.at(-1); assert.ok(edge);
      await f.store.write(f.path + (edge.position.branch === 'native' ? '/games/' : '/appearanceRecovery/games/') + edge.position.key + '.json', null); }
    assert.ok(metrics.length < 20);
  } while (cursor !== null);
  assert.deepEqual(seen, expected);
  const start = f.database.calls.length;
  assert.equal((await f.source.resolve('alice', f.account, { gameId: 'game_recovered-1', fields: ['commanderName'] })).facts.commanderName, 'Own Commander');
  const selected = bounded(f.database.calls.slice(start), f.path, f.legacy); assert.ok(selected.bytes < 10_000); assert.ok(metrics.every(item => item.bytes < 100_000));
  t.diagnostic(JSON.stringify({ history: 140, pages: metrics, selected }));
});
test('missing child index fails closed without whole-record fallback; malformed availability remains denied', async t => {
  const f = await fixture(t); await f.store.write(f.path + '.json', { games: { [hash('one')]: { ...f.game, gameId: 'game_one' } } });
  f.reject(); const start = f.database.calls.length;
  await assert.rejects(f.source.list('alice', f.account), { code: 'GAME_STORY_SOURCE_UNAVAILABLE' }); bounded(f.database.calls.slice(start), f.path, f.legacy);
  // RTDB prunes [] to null, which is a valid new profile. A stored array remains invalid.
  for (const progress of ['bad', 0, [1], { closed: true }, { closed: 0 }]) { await f.store.write(f.path + '.json', progress); assert.equal(await f.history.isAccountAvailable(f.account), false); }
});

test('an unconsumed branch keeps its first captured bound and shallow availability preserves malformed-root denial', async () => {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store, createId: () => 'cursor' }), account = await history.ensureAccount('alice');
  const path = `account-history/verified-progress/${account}.json`, game = { completionVerified: true, tableSize: 4, completedAt: 1000 };
  await store.write(path, { games: { one: { ...game, gameId: 'game_one' }, two: { ...game, completedAt: 999, gameId: 'game_two' } },
    appearanceRecovery: { games: { old: { ...game, completedAt: 500, gameId: 'game_old', sourceGameId: 'old' } } } });
  await store.write(`account-history/games/${account}.json`, { game_old: { gameId: 'game_old', sourceGameId: 'old' }, game_new: { gameId: 'game_new', sourceGameId: 'new' } });
  const source = new PodGameStorySources({ accountHistory: history }), first = await source.list('alice', account, { limit: 1 });
  await store.write(path.replace('.json', '/appearanceRecovery/games/new.json'), { ...game, completedAt: 2000, gameId: 'game_new', sourceGameId: 'new' });
  const second = await source.list('alice', account, { limit: 1, cursor: first.data.nextCursor });
  const third = await source.list('alice', account, { limit: 1, cursor: second.data.nextCursor });
  assert.deepEqual([...first.data.items, ...second.data.items, ...third.data.items].map(item => item.gameId), ['game_one', 'game_two', 'game_old']);
  assert.equal(third.data.nextCursor, null);
  for (const value of [[], 'bad', 0, { closed: null }, { closed: true }, { closed: 0 }, { closed: 'false' }]) { await store.write(path, value); assert.equal(await history.isAccountAvailable(account), false); }
  for (const value of [null, {}, { closed: false }, { awards: { old: true } }]) { await store.write(path, value); assert.equal(await history.isAccountAvailable(account), true); }
});
