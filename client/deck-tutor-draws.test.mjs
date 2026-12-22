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

// Count unordered opening sevens and their disjoint turn draws directly.
// A successful subset of named library cards can split between the two
// groups in any way. Everything else is either a land or a distinct blank.
function checkTutorLands(groups, searches, commanders, lands) {
  const library = 100 - commanders.length;
  const named = [...pieces(groups), ...searches].filter(card => !commanders.includes(card));
  const blanks = Array.from({ length: library - lands - named.length }, (_, i) => 'Blank ' + i);
  const lookup = { ...index, ...Object.fromEntries(blanks.map(card => [card.toLowerCase(), [1, 0]])) };
  const report = inspectDeckList(list([...named, ...blanks], commanders), lookup);
  assert.equal(report.opening.lands, lands);
  const rows = report.tutorDraws?.landDrops;
  assert.deepEqual(rows?.map(row => row.turn), [3, 6]);
  const successes = Array(named.length + 1).fill(0n);
  for (let mask = 0; mask < 2 ** named.length; mask++) {
    const drawn = named.filter((_, i) => mask & (1 << i));
    const available = new Set([...commanders, ...drawn]);
    const searchesDrawn = drawn.filter(card => searches.includes(card)).length;
    if (groups.some(group => group.filter(card => !available.has(card)).length <= searchesDrawn)) successes[drawn.length]++;
  }
  const openings = choose(library, 7);
  const kept = [2, 3, 4].reduce((sum, h) => sum + choose(lands, h) * choose(library - lands, 7 - h), 0n);
  for (const row of rows) {
    const { turn, probability, redraw } = row;
    assert.deepEqual(Object.keys(row).sort(), ['probability', 'redraw', 'turn']);
    const total = openings * choose(library - 7, turn);
    let wins = 0n, keptWins = 0n;
    for (const [n, count] of successes.entries()) {
      if (!count || n > 7) continue; // At least turn lands must also fit.
      for (let first = 0; first <= n; first++) {
        for (let h = 0; h <= 7 - first; h++) {
          const filler = 7 - h - first;
          const opening = count * choose(n, first) * choose(lands, h) * choose(blanks.length, filler);
          for (let later = Math.max(0, turn - h); later <= turn - (n - first); later++) {
            const ways = opening * choose(lands - h, later) * choose(blanks.length - filler, turn - later - (n - first));
            wins += ways;
            if (h >= 2 && h <= 4) keptWins += ways;
          }
        }
      }
    }
    const expected = Number(wins) / Number(total);
    const afterRedraw = Number(keptWins * openings + (openings - kept) * wins) / Number(total * openings);
    assert.ok(Math.abs(probability - expected) < 1e-13, 'Turn ' + turn + ' expected ' + expected + ', got ' + probability);
    assert.ok(Math.abs(redraw - afterRedraw) < 1e-13, 'Turn ' + turn + ' expected redraw ' + afterRedraw + ', got ' + redraw);
  }
  return rows;
}

test('tutor land drops count shared pieces and all tutors with realistic land counts', () => {
  checkTutorLands(pairs.slice(0, 2), tutors.slice(0, 2), ['Leader', 'Partner'], 36);
  checkTutorLands(pairs, tutors, ['Leader'], 37);
});

test('tutor land drops handle zero or one nonland drawn and exclude command zone tutors', () => {
  // With two library spells, all-land hands fail and either spell alone
  // completes the pair. The command zone tutor cannot supply a missing card.
  const rows = checkTutorLands([pairs[0]], tutors.slice(0, 2), [oracle, tutors[0]], 96);
  for (const { turn, probability, redraw } of rows) {
    const expected = 1 - Number(choose(96, 7 + turn)) / Number(choose(98, 7 + turn));
    assert.ok(Math.abs(probability - expected) < 1e-13);
    assert.ok(Math.abs(redraw - expected) < 1e-13);
  }
  checkTutorLands([pairs[2]], [tutors[0]], ['Leader'], 96);
  checkTutorLands(pairs.slice(0, 2), tutors, [oracle], 34);
});

test('tutor land drops require enough lands for the turn even when tutors are plentiful', () => {
  const rows = checkTutorLands([pairs[2]], tutors, ['Leader'], 3);
  assert.ok(rows[0].probability > 0);
  assert.deepEqual(rows[1], { turn: 6, probability: 0, redraw: 0 });
});

test('tutor land drops are omitted when any recognized library piece or tutor is indexed as land', () => {
  const text = list([...pieces(pairs.slice(0, 2)), ...tutors]);
  assert.ok(inspectDeckList(text, index).tutorDraws.landDrops);
  for (const card of [oracle, 'Tainted Pact', tutors[0], tutors[3]]) {
    const report = inspectDeckList(text, { ...index, [card.toLowerCase()]: [-1, 0] });
    assert.ok(report.tutorDraws.chances.length);
    assert.equal(Object.hasOwn(report.tutorDraws, 'landDrops'), false, card);
  }
});
