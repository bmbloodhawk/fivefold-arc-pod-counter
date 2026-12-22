import assert from 'node:assert/strict';
import test from 'node:test';
import { landDraws } from './deck-land-draws.mjs';

// Choose which positions in the entire shuffled library are lands. Group all
// 2^13 possible prefixes by their land count before weighting their tails.
function prefixCounts() {
  const counts = Array.from({ length: 14 }, () => ({
    retry: 0n, successes: Array(6).fill(0n), keptSuccesses: Array(6).fill(0n),
  }));
  for (let mask = 0; mask < 2 ** 13; mask++) {
    const prefix = mask.toString(2).padStart(13, '0');
    const lands = prefix.replaceAll('0', '').length;
    const opening = prefix.slice(0, 7).replaceAll('0', '').length;
    const row = counts[lands];
    const retry = opening < 2 || opening > 4;
    if (retry) row.retry++;
    let available = opening;
    for (let turn = 0; turn < 6; turn++) {
      if (prefix[7 + turn] === '1') available++;
      if (!available) break;
      available--;
      row.successes[turn]++;
      if (!retry) row.keptSuccesses[turn]++;
    }
  }
  return counts;
}
const prefixes = prefixCounts();

function choose(n, k) {
  if (k < 0 || k > n) return 0n;
  let value = 1n;
  for (let i = 1; i <= k; i++) value = value * BigInt(n - i + 1) / BigInt(i);
  return value;
}

function reference(library, lands) {
  const total = choose(library, lands);
  const tails = prefixes.map((_, used) => choose(library - 13, lands - used));
  const count = select => prefixes.reduce((sum, row, used) => sum + select(row) * tails[used], 0n);
  const retries = count(row => row.retry);
  return Array.from({ length: 6 }, (_, i) => {
    const allSuccesses = count(row => row.successes[i]);
    const keptSuccesses = count(row => row.keptSuccesses[i]);
    // Count ordered pairs of shuffles. When the first seven are kept,
    // every possible second shuffle has the same outcome.
    const redrawSuccesses = keptSuccesses * total + retries * allSuccesses;
    return { keep: Number(allSuccesses) / Number(total), redraw: Number(redrawSuccesses) / Number(total * total) };
  });
}

for (const library of [98, 99]) {
  test('all land counts in a ' + library + '-card library agree with exact position counts on every turn', () => {
    for (let lands = 0; lands <= library; lands++) {
      const actual = landDraws(library, lands), expected = reference(library, lands);
      assert.deepEqual(actual.map(row => row.turn), [1, 2, 3, 4, 5, 6]);
      for (const [i, row] of actual.entries()) {
        assert.deepEqual(Object.keys(row).sort(), ['keep', 'redraw', 'turn']);
        for (const key of ['keep', 'redraw']) {
          const value = row[key], wanted = expected[i][key];
          const context = lands + ' lands, turn ' + row.turn + ', ' + key;
          assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, context);
          assert.ok(Math.abs(value - wanted) <= 2e-14 * wanted, context + ': expected ' + wanted + ', got ' + value);
          if (i) assert.ok(value <= actual[i - 1][key] + 2e-14, context);
        }
      }
    }
  });

  test('zero, one and all lands in a ' + library + '-card library use the turn-one draw and exactly one fresh hand', () => {
    const everyTurn = probability => Array.from({ length: 6 }, (_, i) =>
      ({ turn: i + 1, keep: probability, redraw: probability }));
    assert.deepEqual(landDraws(library, 0), everyTurn(0));
    assert.deepEqual(landDraws(library, library), everyTurn(1));
    const [first, ...later] = landDraws(library, 1);
    for (const key of ['keep', 'redraw']) assert.ok(Math.abs(first[key] - 8 / library) < 1e-15);
    assert.deepEqual(later, everyTurn(0).slice(1));
  });
}

test('invalid library sizes and land counts never produce estimates', () => {
  for (const size of [0, 97, 98.5, 100, '99', undefined, null, NaN, Infinity]) {
    assert.throws(() => landDraws(size, 36));
  }
  for (const lands of [-1, 36.5, 99, 100, '36', null, undefined, false, NaN, Infinity]) {
    assert.throws(() => landDraws(98, lands));
  }
});
