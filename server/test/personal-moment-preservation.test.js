import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';

const magnet = { kind: 'accolade', id: 'commander-magnet', category: 'Commander Magnet', title: 'Marked by Legends', variant: 1,
  line: 'One commander kept finding you.', fact: '12 from PRIVATE OPPONENT NAME', art: 'Commander Magnet' };
const winner = { kind: 'accolade', id: 'table-victor', category: 'Table Victor', title: 'Table Victor', variant: 0,
  line: 'Your table recorded the win.', fact: 'Declared winner', art: 'table-victor' };
const expected = { schemaVersion: 1, id: magnet.id, category: magnet.category, title: magnet.title, variant: 1,
  line: magnet.line, fact: '12 commander damage from one commander', art: 'commander-magnet' };
const progressPath = id => `account-history/verified-progress/${id}.json`;
const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture() {
  let serial = 0;
  const store = new MemoryAccountHistoryStore();
  const history = new AccountHistory({ store, now: () => 50_000, createId: () => String(++serial) });
  const provider = 'moment-owner', accountId = await history.ensureAccount(provider);
  const completion = { sessionKind: 'standard', gameId: 'completion-one', seatId: 0, tableIdentity: 'private-table',
    startedAt: 1000, completedAt: 40_000, moments: [structuredClone(magnet)], game: {
      commanderName: 'Alela', gameFormat: 'commander', tableSize: 4, won: false, place: 3, playedColors: [], counterTotals: {},
      achievementFacts: { largestCommanderDamage: 12, durationMs: 39_000 },
    } };
  return { store, history, provider, accountId, completion };
}

test('first verified save atomically preserves only the safe card while keeping the original private reveal', async () => {
  const f = await fixture();
  const result = await f.history.saveCompletedGame(f.accountId, f.completion);
  assert.deepEqual(result.game.personalMoment, expected);
  assert.deepEqual(result.moment, magnet);
  const stored = await f.store.read(progressPath(f.accountId));
  assert.deepEqual(stored.games[hash(f.completion.gameId)].personalMoment, expected);
  assert.equal(stored.games[hash(f.completion.gameId)].accoladeId, expected.id);
  assert.equal(JSON.stringify([...f.store.values]).includes('PRIVATE OPPONENT NAME'), false);
  assert.deepEqual((await f.history.summary(f.accountId)).games[0].personalMoment, expected);
  assert.equal(JSON.stringify(await f.history.export(f.accountId)).includes('PRIVATE OPPONENT NAME'), false);
});

test('the final account choice is preserved, including an alternative selected after recent history', async () => {
  const f = await fixture();
  await f.history.saveCompletedGame(f.accountId, f.completion);
  const next = structuredClone(f.completion); next.gameId = 'completion-two'; next.moments.push(winner);
  const result = await f.history.saveCompletedGame(f.accountId, next);
  assert.equal(result.moment.id, 'table-victor');
  assert.equal(result.game.personalMoment.id, result.moment.id);
  assert.equal(result.game.personalMoment.title, winner.title);
});

test('retries and changed completion inputs cannot replace or backfill the first saved source', async () => {
  const f = await fixture();
  const first = await f.history.saveCompletedGame(f.accountId, f.completion);
  f.completion.moments[0].title = 'Changed after save'; f.completion.moments[0].art = 'other';
  f.completion.game.achievementFacts.largestCommanderDamage = 99;
  const retry = await f.history.saveCompletedGame(f.accountId, f.completion);
  assert.deepEqual(retry.game.personalMoment, expected);
  await f.store.update(progressPath(f.accountId), current => {
    const { personalMoment, ...old } = current.games[hash(f.completion.gameId)];
    return { ...current, games: { ...current.games, [hash(f.completion.gameId)]: old } };
  });
  const oldRetry = await f.history.saveCompletedGame(f.accountId, f.completion);
  assert.equal(Object.hasOwn(oldRetry.game, 'personalMoment'), false);
  assert.equal(oldRetry.game.gameId, first.game.gameId);
});

test('returned nested cards cannot mutate the stored first snapshot', async () => {
  const f = await fixture();
  const saved = await f.history.saveCompletedGame(f.accountId, f.completion);
  saved.game.personalMoment.title = 'Changed return';
  const summary = await f.history.summary(f.accountId); summary.games[0].personalMoment.fact = 'Changed history';
  const exported = await f.history.export(f.accountId); exported.history.games[0].personalMoment.art = 'Changed export';
  assert.deepEqual((await f.history.ownedVerifiedGame(f.accountId, saved.game.gameId)).game.personalMoment, expected);
});

test('invalid or absent cards never block verified game saves or invent a generic card', async () => {
  for (const moments of [[], [{ ...magnet, art: 'unknown-art' }], [{ ...magnet, id: 'unknown' }]]) {
    const f = await fixture(); f.completion.moments = moments;
    const result = await f.history.saveCompletedGame(f.accountId, f.completion);
    assert.equal(Object.hasOwn(result.game, 'personalMoment'), false);
    assert.equal(result.game.completionVerified, true);
  }
  const f = await fixture();
  await assert.rejects(f.history.saveGame(f.accountId, { tableSize: 4, won: true, personalMoment: expected }), /not allowed/);
});

test('an interrupted acknowledgement retries the already committed card without awarding or replacing it', async () => {
  const f = await fixture(), update = f.store.update.bind(f.store);
  let interrupt = true;
  f.store.update = async (path, change) => {
    const result = await update(path, change);
    if (path === progressPath(f.accountId) && interrupt) {
      interrupt = false;
      throw new Error('Lost first save acknowledgement');
    }
    return result;
  };
  await assert.rejects(f.history.saveCompletedGame(f.accountId, f.completion), /Lost first save/);
  const first = structuredClone(await f.store.read(progressPath(f.accountId)));
  f.completion.moments = [winner];
  const retry = await f.history.saveCompletedGame(f.accountId, f.completion);
  assert.deepEqual(retry.game.personalMoment, expected);
  assert.deepEqual(retry.unlockedAchievements, []);
  assert.deepEqual(await f.store.read(progressPath(f.accountId)), first);
});

test('game and account removal erase the containing moment source and keep removed-save fences', async () => {
  const f = await fixture(), saved = await f.history.saveCompletedGame(f.accountId, f.completion);
  assert.deepEqual(saved.game.personalMoment, expected);
  await f.history.removeGame(f.accountId, saved.game.gameId);
  assert.equal(JSON.stringify([...f.store.values]).includes(expected.title), false);
  await assert.rejects(f.history.saveCompletedGame(f.accountId, f.completion), { code: 'COMPLETION_REMOVED' });
  const second = await fixture(); await second.history.saveCompletedGame(second.accountId, second.completion);
  await second.history.deleteAccount(second.provider, second.accountId);
  assert.equal(JSON.stringify([...second.store.values]).includes(expected.title), false);
  assert.equal(await second.history.ownedVerifiedGame(second.accountId, 'game_2'), null);
});
