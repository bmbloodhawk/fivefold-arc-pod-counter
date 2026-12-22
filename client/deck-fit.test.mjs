import assert from 'node:assert/strict';
import test from 'node:test';
import { deckFit, compareDecks, rankDeckPairs, tableFit, coordinatedTableFit, missingPreferenceDetails, nearbyPairPriority } from './deck-fit.mjs';

const mine = { bracket: 3, pace: 8, consistency: 'medium' };
const seat = (pace, backup) => ({ deck: { ...mine, pace },
  alternatives: backup ? [{ ...mine, pace: backup }] : [] });

test('coordinated swaps resolve both ends of a table and return only private comparison details', () => {
  const seats = [seat(5, 8), seat(8), seat(11, 8)];
  Object.assign(seats[0].alternatives[0], { commander: 'Secret', deckId: 'Private', list: ['Hidden'] });
  const original = structuredClone(seats), current = tableFit(seats);
  const result = coordinatedTableFit(seats);
  assert.deepEqual(result, { seats: [0, 2], label: 'Good fit',
    pairs: tableFit([seat(8), seat(8), seat(8)]).pairs });
  assert.deepEqual(seats, original);
  assert.deepEqual(tableFit(seats), current);
});

test('coordinated swaps must beat no change and every safe solo without worsening an individual pair', () => {
  assert.equal(coordinatedTableFit([seat(8, 9), seat(8, 9)]), null);
  assert.equal(coordinatedTableFit([seat(5, 11), seat(11, 10)]), null);
  // A swap to 7 and 9 removes both gaps with 8, but spoils a good pairing.
  assert.equal(coordinatedTableFit([seat(5, 7), seat(5, 9), seat(8)]), null);
  // A later single-seat plan ties the earlier two-seat plan.
  const tied = [seat(5, 11), seat(5, 11), seat(11, 5)];
  assert.equal(coordinatedTableFit(tied), null);
  // A safe solo still counts when the backup lacks optional information
  // unrelated to any active preference, gap or warning.
  tied[2].deck.combo = 'none';
  assert.ok(tableFit(tied).suggestions.some(option => option.seat === 2 && option.label === 'Good fit'));
  assert.equal(coordinatedTableFit(tied), null);
});

test('coordinated ties prefer fewer changes and then a stable seat order', () => {
  const seats = [seat(5, 11), seat(5, 11), seat(11, 5), seat(11, 5)];
  assert.deepEqual(coordinatedTableFit(seats).seats, [0, 1]);
  seats.unshift(seat(5, 11));
  assert.deepEqual(coordinatedTableFit(seats).seats, [3, 4]);
});

test('coordinated swaps keep skill and opponent choices and cannot omit conflict evidence or warnings', () => {
  const seats = [seat(5, 8), seat(8), seat(11, 8)];
  seats[1].preferences = { similarSkill: true };
  seats[1].deck.skill = 5;
  seats[0].deck.skill = 1;
  seats[0].alternatives[0].skill = 5;
  assert.equal(coordinatedTableFit(seats), null);
  for (const [before, preferences] of [
    [{ power: 70 }, {}], [{ earliest: 3 }, {}], [{}, { earliest: 6, early: 'warn' }],
    [{ combo: 'supported' }, { combos: 'avoid-easy' }], [{ disruption: ['stax'] }, { disruption: { stax: 'avoid' } }],
    [{ disruptionLevel: 'heavy' }, { maxDisruption: 'moderate' }],
  ]) {
    const plan = [seat(5, 8), seat(8), seat(11, 8)];
    Object.assign(plan[0].deck, before);
    plan[2].preferences = preferences;
    assert.equal(coordinatedTableFit(plan), null);
  }
});

test('coordinated search reaches the last of 64 plans and refuses oversized inputs', () => {
  const seats = Array.from({ length: 6 }, () => ({
    deck: { ...mine, disruption: ['stax'] }, alternatives: [{ ...mine, disruption: ['none'] }],
    preferences: { disruption: { stax: 'avoid' } },
  }));
  const result = coordinatedTableFit(seats);
  assert.deepEqual(result.seats, [0, 1, 2, 3, 4, 5]);
  assert.equal(result.pairs.length, 15);
  assert.ok(result.pairs.every(pair => pair.eligible && pair.label === 'Good fit'));
  assert.equal(coordinatedTableFit(seats.slice(0, 1)), null);
  assert.equal(coordinatedTableFit([...seats, seats[0]]), null);
  seats[0].alternatives.push(mine);
  assert.equal(coordinatedTableFit(seats), null);
});

test('similar complete pilot estimates fit within one turn', () => {
  const { label, reasons } = deckFit(mine, { ...mine, pace: 9 });
  assert.equal(label, 'Good fit');
  assert.deepEqual(reasons, ['Declared bracket • you 3, them 3', 'Estimated win threat • you turn 8, them turn 9', 'Self-reported consistency • you medium, them medium']);
});

test('major differences in either direction outweigh similar signals', () => {
  for (const change of [{ bracket: 1 }, { bracket: 5 }, { pace: 5 }, { pace: 11 }, { pace: 20, bracket: 0 }]) {
    const other = { ...mine, ...change };
    assert.equal(deckFit(mine, other).label, 'Likely power gap');
    assert.equal(deckFit(other, mine).label, 'Likely power gap');
  }
});

test('smaller differences and missing estimates prompt conversation', () => {
  for (const change of [{ bracket: 2 }, { pace: 6 }, { pace: 0 }, { bracket: 0 }, { consistency: 'unknown' }, { consistency: 'low' }]) {
    assert.equal(deckFit(mine, { ...mine, ...change }).label, 'Talk first');
  }
});

test('no comparable timing or bracket stays unrated even when consistency matches', () => {
  for (const other of [null, undefined, {}, { bracket: 0, pace: 0, consistency: 'medium' }, { bracket: 6, pace: 21 }, { bracket: '3', pace: 8.5 }]) {
    assert.equal(deckFit(mine, other).label, 'Unrated');
  }
  assert.equal(deckFit({ bracket: 3 }, { pace: 8 }).label, 'Unrated');
});


test('early lines warn without changing usual pace or power, and either player can decline', () => {
  const explosive = { ...mine, earliest: 3, pace: 9, consistency: 'low' };
  const regular = { ...mine, earliest: 5, pace: 7, consistency: 'medium' };
  const warning = compareDecks(mine, explosive);
  assert.equal(warning.eligible, true);
  assert.equal(warning.label, 'Talk first');
  assert.match(warning.reasons.join(' '), /them turn 9.*turn 3/);
  assert.equal(compareDecks(mine, explosive, { early: 'avoid' }).eligible, false);
  assert.equal(compareDecks(explosive, mine, {}, { early: 'avoid' }).eligible, false);
  assert.equal(compareDecks(mine, explosive, { early: 'avoid', earliest: 3 }).eligible, true);
  assert.deepEqual(rankDeckPairs([mine], [explosive, regular]).map(pair => pair.theirs), [1, 0]);
  assert.equal(compareDecks(mine, regular, { early: 'avoid', earliest: 6 }).eligible, false);
});

test('the search never widens on its own, and widening does not override the other player', () => {
  const left = { ...mine, power: 51 }, right = { ...mine, power: 76 };
  const wide = { range: 'wide' };
  assert.deepEqual(rankDeckPairs([left], [right]), []);
  assert.deepEqual(rankDeckPairs([left], [right], wide, { range: 'close' }), []);
  const [pair] = rankDeckPairs([left], [right], wide);
  assert.equal(pair.label, 'Likely power gap');
  assert.doesNotMatch(JSON.stringify(pair), /51|76/);
  assert.equal(compareDecks(left, right, wide, wide).eligible, true);
  for (const other of [{ ...mine, pace: 5 }, { ...mine, bracket: 5 }]) {
    assert.equal(compareDecks(mine, other).eligible, false);
    assert.equal(compareDecks(mine, other, wide).eligible, true);
  }
  assert.equal(compareDecks(mine, left).label, 'Talk first');
});

test('disruption, infinite preferences and skill stay separate from deck power', () => {
  const chaos = { ...mine, disruption: ['chaos'] }, stax = { ...mine, disruption: ['stax', 'resource-denial'] };
  const prefs = { disruption: { chaos: 'enjoy', stax: 'avoid', 'resource-denial': 'tolerate' } };
  assert.equal(compareDecks(mine, stax).label, 'Good fit');
  assert.equal(compareDecks(mine, stax, prefs).eligible, false);
  assert.deepEqual(rankDeckPairs([mine], [{ ...mine, disruption: [] }, chaos, stax], prefs).map(row => row.theirs), [1, 0]);
  const incidental = { ...mine, combo: 'incidental' }, supported = { ...mine, combo: 'supported' };
  assert.equal(compareDecks(mine, supported, { combos: 'allow' }).eligible, true);
  assert.equal(compareDecks(mine, supported, { combos: 'avoid-easy' }).eligible, false);
  assert.equal(compareDecks(mine, incidental, { combos: 'avoid-easy' }).eligible, true);
  assert.equal(compareDecks(incidental, mine, {}, { combos: 'avoid-all' }).eligible, false);
  assert.match(compareDecks(mine, { ...mine, combo: 'unknown' }).reasons.join(' '), /incomplete combo/);
  const novice = { ...mine, skill: 1 }, expert = { ...mine, skill: 5 };
  assert.equal(compareDecks(novice, expert).eligible, true);
  assert.equal(compareDecks(novice, expert, { similarSkill: true }).eligible, false);
  assert.equal(compareDecks(novice, mine, { similarSkill: true }).eligible, true);
});

test('only eligible input pairs are ranked, no private fields escape and no list can be explicit', () => {
  const deck = { ...mine, list: ['Hidden combo'], deckId: 'private', actualResults: [1, 1, 1] };
  assert.deepEqual(rankDeckPairs([], [deck]), []);
  assert.deepEqual(rankDeckPairs([deck], []), []);
  const pairs = rankDeckPairs([{ ...mine, consistency: 'low' }, deck], [{}, deck, { ...mine, pace: 3 }]);
  assert.deepEqual(pairs.map(({ mine, theirs }) => [mine, theirs]), [[1, 1], [0, 1], [0, 0], [1, 0]]);
  assert.equal(pairs.at(-1).label, 'Unrated');
  assert.doesNotMatch(JSON.stringify(pairs), /private|Hidden combo|actualResults/);
});

test('table suggestions break improving ties by the closest comparison without overriding no change', () => {
  const slow = { ...mine, pace: 12 }, near = { ...mine, pace: 9 };
  const pick = (deck, alternatives) => tableFit([{ deck, alternatives }, { deck: mine }, { deck: {} }]).suggestions;
  assert.deepEqual(pick(slow, [near, mine]), [{ seat: 0, alternative: 1, label: 'Unrated' }]);
  assert.equal(pick(slow, [mine, near])[0].alternative, 0);
  assert.equal(pick(slow, [mine, { ...mine }])[0].alternative, 0);
  assert.deepEqual(pick(near, [mine]), []);
});

test('a closer average cannot outrank a smaller worst mismatch or more complete evidence', () => {
  const deck = pace => ({ ...mine, pace });
  const pick = (alternatives, opponents) => tableFit([{ deck: deck(15), alternatives },
    ...opponents.map(pace => ({ deck: deck(pace) }))]).suggestions[0]?.alternative;
  // Both candidates have four Talk first pairs. Avoid the wider gap at the last seat.
  const uncertain = pace => ({ ...deck(pace), consistency: 'low' });
  assert.equal(pick([uncertain(7), uncertain(8)], [7, 7, 7, 9]), 1);
  assert.equal(pick([{ ...deck(7), consistency: 'unknown' }, uncertain(8)], [7, 7]), 1);
});

test('all planned seats count and alternatives are independent, optional and never silently applied', () => {
  const slow = { ...mine, pace: 10 }, quick = { ...mine, pace: 7 };
  const seats = [{ deck: slow, alternatives: [{}, quick] }, { deck: quick, alternatives: [slow] },
    { deck: mine, alternatives: [quick] }, { deck: {} }];
  const original = structuredClone(seats);
  const result = tableFit(seats);
  assert.equal(result.pairs.length, 6);
  assert.equal(result.label, 'Likely power gap');
  assert.deepEqual(result.pairs.filter(pair => !pair.eligible).map(({ a, b }) => [a, b]), [[0, 1]]);
  assert.equal(result.pairs.filter(pair => pair.label === 'Unrated').length, 3);
  assert.deepEqual(result.suggestions.map(row => [row.seat, row.alternative]), [[0, 1], [1, 0]]);
  assert.deepEqual(seats, original);
  assert.equal(tableFit([{ deck: mine }, { deck: {} }]).label, 'Unrated');
  assert.equal(tableFit([{ deck: mine }, { deck: mine }]).label, 'Good fit');
});

test('an automatic lower bound downgrades a questionable fit without inventing power', () => {
  const warning = { ...mine, minimum: 4 };
  assert.equal(compareDecks(warning, mine).label, 'Talk first');
  assert.deepEqual(rankDeckPairs([warning, mine], [mine]).map(row => row.mine), [1, 0]);
  assert.equal(warning.bracket, 3);
});

test('overall disruption is independent of power, tags and skill, and a cap applies only to known opponents', () => {
  const heavy = { ...mine, disruptionLevel: 'heavy', disruption: ['control'] };
  const light = { ...heavy, disruptionLevel: 'light' };
  assert.equal(compareDecks(mine, heavy).label, 'Good fit');
  assert.equal(compareDecks(heavy, light, { maxDisruption: 'light' }).eligible, true);
  const filter = { range: 'wide', maxDisruption: 'moderate', disruption: { control: 'enjoy' } };
  assert.equal(compareDecks(mine, heavy, filter).eligible, false);
  assert.equal(compareDecks(mine, { ...heavy, disruptionLevel: 'moderate' }, filter).eligible, true);
  assert.equal(compareDecks(mine, light, { disruption: { control: 'avoid' } }).eligible, false);
  const unknown = compareDecks(mine, mine, filter);
  assert.equal(unknown.eligible, true);
  assert.equal(unknown.label, 'Talk first');
  assert.deepEqual(rankDeckPairs([mine], [heavy, light], filter).map(row => row.theirs), [1]);
  const table = tableFit([{ deck: heavy }, { deck: light }, { deck: mine, preferences: filter }]);
  assert.deepEqual(table.pairs.filter(row => !row.eligible).map(row => [row.a, row.b]), [[0, 2]]);
});

test('unspecified disruption types need discussion only for an active avoid preference', () => {
  const deck = { ...mine, disruption: [], disruptionLevel: 'light' };
  const prefs = { disruption: { stax: 'avoid' } };
  assert.equal(compareDecks(mine, deck).label, 'Good fit');
  assert.equal(compareDecks(mine, deck, { disruption: { stax: 'enjoy' } }).label, 'Good fit');
  const result = compareDecks(mine, deck, prefs);
  assert.equal(result.label, 'Talk first');
  assert.equal(result.eligible, true);
  assert.match(result.reasons.join(' '), /no disruption details/);
  assert.match(deckFit(mine, { ...mine, disruptionLevel: 'light' }).reasons.join(' '), /light disruption/);
  assert.equal(compareDecks(mine, { ...deck, disruption: ['stax'] }, prefs).eligible, false);
});

test('a wider range keeps pairs eligible but cannot trade two existing gaps for a new one', () => {
  const wide = { range: 'wide' };
  const slow = { ...mine, pace: 11 };
  const table = [{ deck: mine, alternatives: [slow], preferences: wide },
    ...[mine, slow, slow, {}].map(deck => ({ deck, preferences: wide }))];
  const result = tableFit(table);
  assert.equal(result.eligible, true);
  assert.equal(result.pairs.length, 10);
  assert.deepEqual(result.suggestions, []);
  table[0].alternatives.push({ ...mine, pace: 9 });
  assert.deepEqual(tableFit(table).suggestions, [{ seat: 0, alternative: 1, label: 'Likely power gap' }]);
});

test('an alternative must address a measured gap without hiding that estimate, even beside an unknown seat', () => {
  for (const [field, from, to] of [['pace', 8, 5], ['bracket', 3, 5], ['power', 50, 70]]) {
    const deck = { ...mine, [field]: from };
    const match = { ...mine, [field]: to };
    const table = [{ deck, alternatives: [{ ...deck, [field]: 0 }] }, { deck: match }, { deck: {} }];
    assert.deepEqual(tableFit(table).suggestions, [], field);
    table[0].alternatives.push(match);
    assert.deepEqual(tableFit(table).suggestions, [{ seat: 0, alternative: 1, label: 'Unrated' }], field);
  }
});

test('optional swaps require evidence for the exact avoid preference in either seat order', () => {
  const cases = [
    [{ early: 'avoid', earliest: 6 }, { earliest: 3 }, { earliest: 0 }, { earliest: 7 }],
    [{ early: 'avoid', earliest: 6 }, { pace: 5 }, {}, { earliest: 7 }],
    [{ combos: 'avoid-all' }, { combo: 'incidental' }, {}, { combo: 'none' }],
    [{ combos: 'avoid-easy' }, { combo: 'supported' }, { combo: 'unknown' }, { combo: 'incidental' }],
    [{ maxDisruption: 'light' }, { disruptionLevel: 'heavy' }, {}, { disruptionLevel: 'light' }],
    [{ disruption: { stax: 'avoid' } }, { disruption: ['stax'] }, { disruption: [] }, { disruption: ['none'] }],
  ];
  for (const [preferences, conflict, missing, resolved] of cases) {
    const backup = { ...mine, ...missing };
    assert.equal(compareDecks(mine, backup, preferences).eligible, true);
    for (const seat of [0, 1]) {
      const table = [{ deck: mine, preferences }];
      table.splice(seat, 0, { deck: { ...mine, ...conflict }, alternatives: [backup] });
      const before = tableFit(table);
      assert.equal(before.eligible, false);
      assert.deepEqual(before.suggestions, []);
      table[seat].alternatives.push({ ...mine, ...resolved });
      assert.deepEqual(tableFit(table).suggestions.map(option => [option.seat, option.alternative]), [[seat, 1]]);
    }
  }
});

test('an omitted optional estimate and an explicit unknown carry the same evidence and rank', () => {
  const rated = { ...mine, combo: 'none', earliest: 5 };
  const partial = { ...mine, combo: 'unknown', earliest: 0 };
  for (const rules of [{}, { early: 'warn', earliest: 4 }, { earliest: 5 }, { combos: 'avoid-all' }]) {
    assert.deepEqual(compareDecks(rated, mine, rules), compareDecks(rated, partial, rules));
    assert.deepEqual(nearbyPairPriority(rated, mine, rules), nearbyPairPriority(rated, partial, rules));
  }
  assert.deepEqual(rankDeckPairs([rated], [mine, rated, partial, {}]).map(pair => pair.theirs), [1, 0, 2, 3]);
  const inconsistent = { ...rated, consistency: 'low' };
  const missing = { ...rated, consistency: 'unknown' };
  assert.deepEqual(rankDeckPairs([rated], [missing, inconsistent]).map(pair => pair.theirs), [1, 0]);
});

test('requested details stay separate from exclusions and explicit none is an answer', () => {
  const prefs = { early: 'avoid', maxDisruption: 'light', disruption: { control: 'avoid' }, combos: 'avoid-easy' };
  assert.deepEqual(missingPreferenceDetails(mine), []);
  assert.deepEqual(missingPreferenceDetails(mine, prefs),
    ['earliest threat', 'overall disruption', 'disruption categories', 'infinite combos']);
  assert.deepEqual(missingPreferenceDetails({ ...mine, earliest: 6, disruptionLevel: 'light',
    disruption: ['none'], combo: 'none' }, prefs), []);
  assert.equal(compareDecks(mine, mine, prefs).eligible, true);
});


test('a solo swap cannot replace a power gap with an explicit opponent exclusion', () => {
  const preferences = { combos: 'avoid-all', early: 'avoid', earliest: 5,
    disruption: { stax: 'avoid' }, maxDisruption: 'light' };
  const close = { ...mine, earliest: 6, combo: 'none', disruption: ['none'], disruptionLevel: 'light' };
  for (const conflict of [{ disruption: ['stax'] }, { combo: 'incidental' }, { earliest: 3 }, { disruptionLevel: 'heavy' }]) {
    for (const seat of [0, 1]) {
      const seats = [{ deck: close, preferences }];
      const alternatives = [{ ...close, ...conflict }];
      seats.splice(seat, 0, { deck: { ...close, bracket: 5 }, alternatives });
      assert.equal(tableFit(seats).label, 'Likely power gap');
      assert.deepEqual(tableFit(seats).suggestions, [], JSON.stringify(conflict));
      alternatives.push(close);
      assert.deepEqual(tableFit(seats).suggestions, [{ seat, alternative: 1, label: 'Good fit' }]);
    }
  }
});

test('an unrelated preference conflict does not prevent a safe solo improvement elsewhere', () => {
  const preferences = { disruption: { stax: 'avoid' } };
  const close = { ...mine, disruption: ['none'] };
  const seats = [{ deck: close, preferences }, { deck: { ...close, disruption: ['stax'] } },
    { deck: { ...close, bracket: 5 }, alternatives: [{ ...close, disruption: ['stax'] }, close] }];
  assert.deepEqual(tableFit(seats).suggestions, [{ seat: 2, alternative: 1, label: 'Talk first' }]);
});
