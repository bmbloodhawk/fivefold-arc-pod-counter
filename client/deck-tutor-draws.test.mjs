import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectDeckList } from './deck-match.mjs';

const tutors = ['Demonic Tutor', 'Grim Tutor', 'Diabolic Tutor', 'Dark Petition'];
const unsupported = ['Mystical Tutor', 'Worldly Tutor', 'Vampiric Tutor'];
const oracle = "Thassa's Oracle";
const pairs = [
  [oracle, 'Demonic Consultation'], [oracle, 'Tainted Pact'],
  ['Sanguine Bond', 'Exquisite Blood'], ['Walking Ballista', 'Heliod, Sun-Crowned'],
  ['Dualcaster Mage', 'Twinflame'], ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'],
];
const pieces = groups => [...new Set(groups.flat())];
const index = Object.fromEntries(['Leader', 'Partner', ...pieces(pairs), ...tutors, ...unsupported]
  .map(card => [card.toLowerCase(), [2, 0]]));
index.island = [-1, 0];

function list(cards, commanders = ['Leader']) {
  return ['Commander', ...commanders, 'Deck', ...cards, (100 - commanders.length - cards.length) + ' Island'].join('\n');
}

function choose(n, k) {
  if (k < 0 || k > n) return 0n;
  let result = 1n;
  for (let i = 1; i <= k; i++) result = result * BigInt(n - i + 1) / BigInt(i);
  return result;
}

// Enumerate all subsets of distinct pieces and tutors. Each subset stands for
// every way to fill the rest of a hand with irrelevant cards, including lands.
function check(groups, searches, commanders = ['Leader'], filler = []) {
  const cards = [...pieces(groups).filter(card => !commanders.includes(card)), ...searches];
  const report = inspectDeckList(list([...filler, ...cards], commanders), index);
  const library = 100 - commanders.length;
  assert.equal(report.opening.library, library);
  const expected = Array(cards.length + 1).fill(0n);
  for (let mask = 0; mask < 2 ** cards.length; mask++) {
    const drawn = cards.filter((_, i) => mask & (1 << i));
    const wildcards = searches.filter(card => drawn.includes(card)).length;
    const present = new Set([...commanders, ...drawn]);
    if (groups.some(group => group.filter(card => !present.has(card)).length <= wildcards)) {
      expected[drawn.length]++;
    }
  }
  const result = report.tutorDraws;
  assert.ok(result);
  assert.deepEqual(result.tutors, tutors.filter(card => searches.includes(card)));
  assert.deepEqual(result.chances.map(row => row.turn), [3, 6, 9]);
  for (const { turn, probability } of result.chances) {
    const size = 7 + turn;
    const wins = expected.reduce((sum, count, k) => sum + count * choose(library - cards.length, size - k), 0n);
    const exact = Number(wins) / Number(choose(library, size));
    assert.ok(Math.abs(probability - exact) < 1e-13, 'Turn ' + turn + ': ' + probability + ' vs ' + exact);
  }
}

test('one through four library tutors can each stand for one missing piece', () => {
  for (let n = 1; n <= 4; n++) check([pairs[2]], tutors.slice(-n), ['Leader'], unsupported);
});

test('shared Oracle and both partners count once per hand with a 98-card library', () => {
  check(pairs.slice(0, 2), [tutors[0], tutors[3]], ['Leader', 'Partner']);
});

test('command zone pieces reduce requirements and command zone tutors never become wildcards', () => {
  check([pairs[3]], [tutors[1]], ['Heliod, Sun-Crowned']);
  check(pairs.slice(0, 2), tutors.slice(1), [oracle, tutors[0]]);
});

test('all six pairs and all four tutors agree with exact weighted hand counts', () => {
  check(pairs, tutors);
});

test('omit tutor odds without a library tutor, a complete list or an eligible pair', () => {
  const normal = list([...pairs[0], tutors[0]]);
  for (const text of [
    list(pairs[0]), list([...pairs[0], ...unsupported]), list(pairs[0], [tutors[0]]),
    list([oracle, ...tutors]), list([...pairs[0], ...tutors], pairs[3]), list(tutors, pairs[3]),
    list([...pairs[0], tutors[0], tutors[0]]), list([...pairs[0], tutors[0], 'Not indexed']),
    normal.replace('96 Island', '95 Island'), normal + '\n0 Sol Ring',
    list(pairs[0]) + '\nSideboard\n' + tutors[0],
  ]) assert.equal(Object.hasOwn(inspectDeckList(text, index), 'tutorDraws'), false, text);
  assert.equal(Object.hasOwn(inspectDeckList(normal), 'tutorDraws'), false);
});
