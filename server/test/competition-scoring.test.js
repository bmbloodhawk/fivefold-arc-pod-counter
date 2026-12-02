import assert from 'node:assert/strict';
import test from 'node:test';
import {
  POINT_UNIT, RATING_RULE_VERSION, rankPlacements, tournamentPoints,
  ratePodGame, replayPodGames,
} from '../src/competition-scoring.js';

const seats = ['a', 'b', 'c', 'd'];
const order = seats.map(id => [id]);
const near = (actual, expected, tolerance = 1e-9) => assert.ok(
  Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`,
);
const game = (id, completedAt, finishingOrder = order, eligibleIds = seats) => ({
  gameId: id, completedAt, status: 'confirmed', starterIds: seats,
  order: finishingOrder, eligibleIds, ratingVersion: RATING_RULE_VERSION,
});

test('a confirmed order must cover the exact starter roster, with no invented or repeated seat', () => {
  assert.throws(() => rankPlacements([['a'], ['b']], seats), /starter/i);
  assert.throws(() => rankPlacements([['a'], ['b'], ['c'], ['x']], seats), /starter/i);
  assert.throws(() => rankPlacements([['a'], ['b'], ['c'], ['c']], seats), /repeat|duplicate/i);
  assert.throws(() => rankPlacements([['a'], [], ['b', 'c', 'd']], seats), /empty/i);
  assert.throws(() => rankPlacements([['a']], ['a']), /two|2/i);
  assert.throws(() => rankPlacements(Array.from({ length: 9 }, (_, i) => [String(i)]),
    Array.from({ length: 9 }, (_, i) => String(i))), /eight|8/i);
});

test('explicit ties occupy consecutive ranks and do not mutate the recorded input', () => {
  const input = Object.freeze([Object.freeze(['a']), Object.freeze(['c', 'b']), Object.freeze(['d'])]);
  const rows = rankPlacements(input, seats);
  assert.deepEqual(rows.map(row => [row.id, row.firstPlace, row.lastPlace, row.rank]), [
    ['a', 1, 1, 1], ['b', 2, 3, 2.5], ['c', 2, 3, 2.5], ['d', 4, 4, 4],
  ]);
  assert.deepEqual(input[1], ['c', 'b']);
});

test('four-player event points are exactly 3/2/1/0 and tied survivors split the remaining places', () => {
  assert.deepEqual(tournamentPoints(order, seats).map(row => row.points), [3, 2, 1, 0]);
  const draw = tournamentPoints([['a', 'b'], ['c'], ['d']], seats);
  assert.deepEqual(draw.map(row => row.points), [2.5, 2.5, 1, 0]);
  assert.ok(draw.every(row => Number.isInteger(row.pointsUnits)));
});

test('all supported table sizes share exact point units without rounded-score tie errors', () => {
  for (let count = 2; count <= 8; count++) {
    const ids = Array.from({ length: count }, (_, i) => `p${i}`);
    const rows = tournamentPoints(ids.map(id => [id]), ids);
    assert.equal(rows[0].points, 3);
    assert.equal(rows.at(-1).points, 0);
    assert.equal(rows.reduce((sum, row) => sum + row.pointsUnits, 0), count * 1260);
    assert.ok(rows.every(row => Number.isInteger(row.pointsUnits)));
    const tied = tournamentPoints([ids], ids);
    assert.ok(tied.every(row => row.pointsUnits === 1.5 * POINT_UNIT));
  }
  const eight = Array.from({ length: 8 }, (_, i) => `e${i}`);
  assert.equal(tournamentPoints(eight.map(id => [id]), eight)[1].pointsUnits, 2160);
  assert.equal(tournamentPoints([['a'], ['b'], ['c']], ['a', 'b', 'c'])[1].points, 1.5);
});

test('equal four-player ratings change by +12/+4/-4/-12 using the whole finishing order', () => {
  const result = ratePodGame({ order, starterIds: seats, eligibleIds: seats });
  assert.equal(result.version, RATING_RULE_VERSION);
  assert.equal(result.rated, true);
  assert.deepEqual(result.updates.map(row => row.delta), [12, 4, -4, -12]);
  assert.deepEqual(result.updates.map(row => row.after), [1012, 1004, 996, 988]);
  near(result.updates.reduce((sum, row) => sum + row.delta, 0), 0);
});

test('an upset carries more rating credit while second place can lose rating against expectations', () => {
  const ratings = { a: 1000, b: 1200, c: 1100, d: 900 };
  const result = ratePodGame({ order, starterIds: seats, eligibleIds: seats, ratings });
  near(result.updates[0].delta, 14.07797541318366);
  assert.ok(result.updates[0].delta > 12);
  assert.ok(result.updates[1].delta < 0);
  near(result.updates.reduce((sum, row) => sum + row.delta, 0), 0);
  assert.deepEqual(ratings, { a: 1000, b: 1200, c: 1100, d: 900 });
});

test('guest positions never become rating opponents and fewer than two members do not rate', () => {
  const result = ratePodGame({ order, starterIds: seats, eligibleIds: ['a', 'd'] });
  assert.deepEqual(result.updates.map(row => [row.id, row.delta]), [['a', 12], ['d', -12]]);
  const oneMember = ratePodGame({ order, starterIds: seats, eligibleIds: ['a'] });
  assert.equal(oneMember.rated, false);
  assert.deepEqual(oneMember.updates, []);
  assert.throws(() => ratePodGame({ order, starterIds: seats, eligibleIds: ['a', 'a'] }), /repeat|duplicate/i);
  assert.throws(() => ratePodGame({ order, starterIds: seats, eligibleIds: ['a', 'x'] }), /starter/i);
});

test('larger tables retain one game of rating weight and ties split comparisons', () => {
  for (let count = 2; count <= 8; count++) {
    const ids = Array.from({ length: count }, (_, i) => `p${i}`);
    const result = ratePodGame({ order: ids.map(id => [id]), starterIds: ids, eligibleIds: ids });
    near(result.updates[0].delta, 12);
    near(result.updates.at(-1).delta, -12);
    near(result.updates.reduce((sum, row) => sum + row.delta, 0), 0);
  }
  assert.deepEqual(ratePodGame({ order: [['a'], ['b', 'c'], ['d']], starterIds: seats, eligibleIds: seats })
    .updates.map(row => row.delta), [12, 0, 0, -12]);
});

test('replay uses completion chronology, deduplicates exact retries and rejects conflicting reuse', () => {
  const first = game('first', 10);
  const second = game('second', 20, [...order].reverse());
  assert.deepEqual(replayPodGames([second, first, structuredClone(first)]), replayPodGames([first, second]));
  const replay = replayPodGames([first, second]);
  assert.equal(replay.members.a.gamesPlayed, 2);
  assert.equal(replay.members.a.ratedGames, 2);
  assert.equal(replay.members.a.wins, 1);
  assert.throws(() => replayPodGames([first, { ...first, order: [...order].reverse() }]), /conflict/i);
});

test('correcting an earlier effective result changes later ratings without adding another game', () => {
  const first = game('first', 10);
  const second = game('second', 20, [['b'], ['a'], ['c'], ['d']]);
  const before = replayPodGames([first, second]);
  const after = replayPodGames([{ ...first, order: [['b'], ['c'], ['a'], ['d']] }, second]);
  assert.notEqual(before.games[1].updates.find(row => row.id === 'a').before,
    after.games[1].updates.find(row => row.id === 'a').before);
  assert.equal(after.members.a.gamesPlayed, 2);
  assert.equal(after.members.a.ratedGames, 2);
  assert.deepEqual(first.order, order);
});

test('only rated games advance provisional progress; pending/void results never enter statistics', () => {
  const solo = game('solo', 1, order, ['a']);
  const nine = Array.from({ length: 9 }, (_, i) => game(`g${i}`, i + 2));
  const pending = { ...game('pending', 99), status: 'pending', order: null };
  const voided = { ...game('voided', 100), status: 'void', order: null };
  const before = replayPodGames([solo, ...nine, pending, voided]);
  assert.equal(before.members.a.gamesPlayed, 10);
  assert.equal(before.members.a.ratedGames, 9);
  assert.equal(before.members.a.provisional, true);
  const after = replayPodGames([solo, ...nine, game('tenth', 12)]);
  assert.equal(after.members.a.ratedGames, 10);
  assert.equal(after.members.a.provisional, false);
  const noGuestWin = replayPodGames([game('guest-win', 20, [['b'], ['a'], ['c'], ['d']], ['a', 'c', 'd'])]);
  assert.equal(noGuestWin.members.a.wins, 0);
});

test('a chronological replay is deterministic over long history without attendance decay or drift', () => {
  const games = Array.from({ length: 1200 }, (_, i) => game(`g${i}`, i * 86_400_000,
    Array.from({ length: 4 }, (_, j) => [seats[(i + j) % 4]])));
  const replay = replayPodGames(games);
  const repeat = replayPodGames([...games].reverse());
  assert.deepEqual(repeat, replay);
  near(Object.values(replay.members).reduce((sum, member) => sum + member.rating, 0), 4000, 1e-6);
  assert.ok(Object.values(replay.members).every(member => member.ratedGames === 1200 && !member.provisional));
  assert.ok(replay.games.every(item => item.updates.every(row => Math.abs(row.delta) <= 24)));
});

const tiedOrder = [['a', 'b'], ['c'], ['d']];
const agreedGame = (id = 'agreed', completedAt = 10) => ({
  ...game(id, completedAt, structuredClone(tiedOrder)),
  original: { kind: 'agreed_tie', winnerId: null, inferredOrder: structuredClone(tiedOrder) },
});
const winTotals = replay => Object.fromEntries(Object.entries(replay.members).map(([id, row]) => [id, row.wins]));

test('a recorded multiplayer agreed tie gives both finalists one Pod win without changing ratings', () => {
  const replay = replayPodGames([agreedGame()]);
  assert.deepEqual(winTotals(replay), { a: 1, b: 1, c: 0, d: 0 });
  assert.deepEqual(replay.games[0].updates.map(row => row.after), [1008, 1008, 996, 988]);
  assert.deepEqual(replay.games[0].updates,
    ratePodGame({ order: tiedOrder, starterIds: seats, eligibleIds: seats }).updates);
  assert.ok(Object.values(replay.members).every(row => row.gamesPlayed === 1 && row.ratedGames === 1));
});

test('shared placement alone and two-player draws do not become Pod wins', () => {
  for (const original of [undefined, {}, { kind: 'winner' }, { kind: 'timed_draw', inferredOrder: tiedOrder }]) {
    const replay = replayPodGames([{ ...game('draw', 10, tiedOrder), original }]);
    assert.deepEqual(winTotals(replay), { a: 0, b: 0, c: 0, d: 0 });
  }
  const two = { ...agreedGame(), starterIds: ['a', 'b'], eligibleIds: ['a', 'b'], order: [['a', 'b']],
    original: { kind: 'agreed_tie', inferredOrder: [['a', 'b']] } };
  const replay = replayPodGames([two]);
  assert.deepEqual(winTotals(replay), { a: 0, b: 0 });
  assert.deepEqual(replay.games[0].updates.map(row => row.after), [1000, 1000]);
  assert.deepEqual(winTotals(replayPodGames([game('ordinary', 20)])), { a: 1, b: 0, c: 0, d: 0 });
});

test('an agreed-tie win requires the same two distinct recorded finalists', () => {
  for (const inferredOrder of [undefined, null, [], [['a']], [['a', 'a']], [['a', 'foreign']],
    [['a', 'c'], ['b'], ['d']], [['a', 'b', 'c'], ['d']]]) {
    const replay = replayPodGames([{ ...agreedGame(), original: { kind: 'agreed_tie', inferredOrder } }]);
    assert.deepEqual(winTotals(replay), { a: 0, b: 0, c: 0, d: 0 });
  }
  const reordered = agreedGame();
  reordered.original.inferredOrder[0].reverse();
  assert.deepEqual(winTotals(replayPodGames([reordered])), { a: 1, b: 1, c: 0, d: 0 });
});

test('agreed ties count only eligible Pod members and deduplicate identical retries', () => {
  const shared = { ...agreedGame(), eligibleIds: ['a', 'c', 'd'] };
  const once = replayPodGames([shared]);
  assert.deepEqual(winTotals(once), { a: 1, c: 0, d: 0 });
  assert.deepEqual(replayPodGames([shared, structuredClone(shared)]), once);
  const equivalent = structuredClone(shared);
  equivalent.order[0].reverse();
  equivalent.original.inferredOrder[0].reverse();
  equivalent.original.reason = 'agreed_tie';
  assert.deepEqual(replayPodGames([shared, equivalent]), once, 'Equivalent winner evidence must deduplicate');
  assert.equal(once.members.a.gamesPlayed, 1);
  const ordinary = game('ordinary-retry', 20);
  assert.deepEqual(replayPodGames([ordinary, { ...ordinary, original: { kind: 'winner' } }]),
    replayPodGames([ordinary]), 'Historical metadata differences must not turn the same solo win into a conflict');
  const two = { ...agreedGame('two', 30), starterIds: ['a', 'b'], eligibleIds: ['a', 'b'], order: [['a', 'b']],
    original: { kind: 'agreed_tie', inferredOrder: [['a', 'b']] } };
  assert.deepEqual(replayPodGames([two, { ...two, original: { kind: 'timed_draw' } }]), replayPodGames([two]),
    'Equivalent no-win draw evidence must deduplicate');
});

test('Pod replay rejects duplicate game IDs with conflicting win evidence in either arrival order', () => {
  const shared = agreedGame();
  const draw = { ...structuredClone(shared), original: { kind: 'timed_draw', inferredOrder: tiedOrder } };
  assert.throws(() => replayPodGames([shared, draw]), /conflict/i);
  assert.throws(() => replayPodGames([draw, shared]), /conflict/i);
});

test('correcting and replaying earlier results retains shared wins and counts each game once', () => {
  const earlier = game('earlier', 1, [['c'], ['a'], ['b'], ['d']]);
  const shared = agreedGame('shared', 2);
  const later = game('later', 3, [['d'], ['c'], ['b'], ['a']]);
  const before = replayPodGames([earlier, shared, later]);
  assert.deepEqual(winTotals(before), { a: 1, b: 1, c: 1, d: 1 });
  const corrected = { ...earlier, order: [['b'], ['a'], ['c'], ['d']] };
  const after = replayPodGames([corrected, shared, later]);
  assert.deepEqual(winTotals(after), { a: 1, b: 2, c: 0, d: 1 });
  assert.ok(Object.values(after.members).every(row => row.gamesPlayed === 3 && row.ratedGames === 3));
  assert.deepEqual(replayPodGames([later, shared, corrected, structuredClone(shared)]), after);
  assert.deepEqual(earlier.order, [['c'], ['a'], ['b'], ['d']]);
});
