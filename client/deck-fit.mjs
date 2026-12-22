const known = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
// Optional player filter. An undeclared level never excludes a pairing.
export const similarExperience = (a, b) => !known(a, 5) || !known(b, 5) || Math.abs(a - b) <= 1;
const levels = ['low', 'medium', 'high'];
const intensity = ['light', 'moderate', 'heavy'];
const categories = ['chaos', 'control', 'stax', 'resource-denial'];
const gapSize = { bracket: 2, pace: 3, power: 20 };
const gaps = ['Good fit', 'Talk first', 'Unrated', 'Likely power gap'];
const byRank = (a, b) => {
  for (let i = 0; i < a.rank.length; i++) if (a.rank[i] !== b.rank[i]) return a.rank[i] - b.rank[i];
  return 0;
};

const earliestTurn = deck => {
  const earliest = known(deck?.earliest, 20) ? deck.earliest : null;
  return known(deck?.pace, 20) ? Math.min(earliest ?? deck.pace, deck.pace) : earliest;
};
const thresholdFor = rules => known(rules.earliest, 20) ? rules.earliest : 4;
const avoidsCombo = (plan, rules) => rules.combos === 'avoid-all' && ['supported', 'incidental'].includes(plan)
  || rules.combos === 'avoid-easy' && plan === 'supported';

const restrictsCombos = rules => ['avoid-easy', 'avoid-all'].includes(rules.combos);
const comboKnown = plan => ['none', 'incidental', 'supported'].includes(plan);
export function missingPreferenceDetails(deck, rules = {}) {
  const topics = [];
  if (!known(deck?.earliest, 20) && (rules.early === 'avoid' || known(rules.earliest, 20))) topics.push('earliest threat');
  if (intensity.includes(rules.maxDisruption) && !intensity.includes(deck?.disruptionLevel)) topics.push('overall disruption');
  if (!deck?.disruption?.length && categories.some(tag => rules.disruption?.[tag] === 'avoid')) topics.push('disruption categories');
  if (restrictsCombos(rules) && !comboKnown(deck?.combo)) topics.push('infinite combos');
  return topics;
}

// Local comparison of pilot estimates only. The cutoffs order suggestions,
// not win probabilities. No list, line, private score or identifier is copied.
function assess(mine, theirs, prefs = {}, theirPrefs, legacy = false) {
  let gap = false, discuss = false, excluded = false, comparable = 0;
  let distance = 0, welcomed = 0, missing = 0;
  const reasons = [];
  function caution(text, avoid = false) {
    discuss = true;
    excluded ||= avoid;
    reasons.push(text);
  }
  function compare(field, max, title, unit = '') {
    const values = [mine?.[field], theirs?.[field]];
    if (!values.every(value => known(value, max))) return;
    comparable++;
    const difference = Math.abs(values[0] - values[1]);
    gap ||= difference >= gapSize[field];
    discuss ||= difference >= (field === 'bracket' ? 1 : 2);
    distance += difference * (field === 'bracket' ? 2 : 1);
    reasons.push(title + ' • you ' + unit + values[0] + ', them ' + unit + values[1]);
  }
  compare('bracket', 5, 'Declared bracket');
  compare('pace', 20, 'Estimated win threat', 'turn ');
  const a = mine?.consistency, b = theirs?.consistency;
  const consistent = levels.includes(a) && levels.includes(b);
  if (consistent) {
    discuss ||= a !== b;
    distance += Math.abs(levels.indexOf(a) - levels.indexOf(b));
    reasons.push('Self-reported consistency • you ' + a + ', them ' + b);
  }
  // A rare fast line is a warning, never a replacement for typical timing.
  function check(deck, rules, name) {
    const earliest = known(deck?.earliest, 20) ? deck.earliest : null;
    const threshold = thresholdFor(rules);
    const turn = earliestTurn(deck);
    if (turn && turn < threshold) {
      const avoid = rules.early === 'avoid';
      caution(name + ' could threaten a win on turn ' + turn + (avoid ? ', earlier than allowed.' : '. Check before playing.'), avoid);
    } else if (earliest) reasons.push(name + ' could threaten a win as early as turn ' + earliest + '.');
    if (!earliest) {
      missing++;
      const message = name + ' has no reliable earliest threat estimate.';
      if (rules.early === 'avoid' || threshold !== 4) caution(message);
      else reasons.push(message);
    }

    // Frequency is a play preference. It never increases estimated power.
    const amount = intensity.indexOf(deck?.disruptionLevel);
    const limit = intensity.indexOf(rules.maxDisruption);
    if (amount !== -1) {
      const avoid = limit !== -1 && amount > limit;
      const description = name + ' has ' + intensity[amount] + ' disruption';
      if (avoid) caution(description + ', above the selected limit.', true);
      else reasons.push(description + '.');
    } else if (limit !== -1) caution(name + ' has no overall disruption estimate. Ask before playing.');

    const tags = deck?.disruption;
    for (const type of categories) {
      const choice = rules.disruption?.[type];
      if (!Array.isArray(tags) || !tags.includes(type)) continue;
      const label = type.replace('-', ' ');
      if (choice === 'avoid') caution(name + ' uses ' + label + ', which is on the avoid list.', true);
      else {
        reasons.push(name + ' uses ' + label + (choice === 'enjoy' ? '. The other player enjoys this.' : '.'));
        if (choice === 'enjoy') welcomed++;
      }
    }
    // Public summaries use [] for unspecified. Only the private table editor
    // can explicitly say none of the listed categories apply.
    if ((!Array.isArray(tags) || !tags.length) && categories.some(type => rules.disruption?.[type] === 'avoid')) {
      caution(name + ' has no disruption details. Check the avoid list together.');
    }
    const combo = deck?.combo;
    if (combo === 'supported' || combo === 'incidental') {
      const avoid = avoidsCombo(combo, rules);
      const line = combo === 'supported' ? ' is built around an infinite combo' : ' has an incidental infinite combo';
      if (avoid) caution(name + line + ' outside the selected preferences.', true);
      else reasons.push(name + line + '.');
    } else if (!comboKnown(combo)) {
      missing++;
      const message = name + ' has incomplete combo information. Ask about infinite combos.';
      if (restrictsCombos(rules)) caution(message);
      else reasons.push(message);
    }
  }
  const power = known(mine?.power, 100) && known(theirs?.power, 100);
  if (power) {
    const difference = Math.abs(mine.power - theirs.power);
    gap ||= difference >= gapSize.power;
    discuss ||= difference >= 10;
    distance += Math.floor(difference / 5);
    reasons.push(difference >= gapSize.power ? 'Estimated power differs substantially.' :
      difference >= 10 ? 'Discuss the difference in estimated power.' : 'Estimated power is similar.');
  } else if (mine?.power !== undefined || theirs?.power !== undefined) caution('Power estimates are incomplete.');

  if (!legacy) {
    // A partial card check is a lower-bound warning, never a calibrated rating.
    if (known(mine?.minimum, 5) && [mine.bracket, theirs?.bracket].some(value => known(value, 5) && value < mine.minimum)) {
      caution('Your private list suggests bracket ' + mine.minimum + ' or higher. Check both estimates.');
    }
    check(theirs, prefs, 'Their deck');
    check(mine, theirPrefs ?? {}, 'Your deck');
    if (prefs.similarSkill === true || theirPrefs?.similarSkill === true) {
      if (!known(mine?.skill, 5) || !known(theirs?.skill, 5)) reasons.push('Player skill is unknown. New players remain eligible.');
      else if (!similarExperience(mine.skill, theirs.skill)) caution('Player skill is outside the requested range.', true);
    }
  }
  if (!comparable && !power) reasons.push('No shared bracket or win timing estimates. Ask how each deck usually wins.');
  else if (comparable < 2 || !consistent) caution('Some pilot estimates are missing. Check expectations before playing.');
  const label = gap ? 'Likely power gap' : !comparable && !power ? 'Unrated' : discuss ? 'Talk first' : 'Good fit';
  const widened = prefs.range === 'wide' && (theirPrefs === undefined || theirPrefs.range === 'wide');
  const eligible = !excluded && (!gap || widened);
  return { fit: { label, reasons, eligible }, distance, missing: 2 - comparable + Number(!consistent) + missing,
    rank: [Number(!eligible), gaps.indexOf(label), 2 - comparable, Number(!consistent), distance, missing, -welcomed] };
}

// Keep the original three-field Nearby projection and wording intact.
export function deckFit(mine, theirs, prefs) {
  const legacy = prefs === undefined && [mine, theirs].every(deck =>
    deck?.earliest === undefined && deck?.combo === undefined && deck?.disruption === undefined && deck?.disruptionLevel === undefined);
  const { label, reasons } = assess(mine, theirs, prefs, undefined, legacy).fit;
  return { label, reasons };
}

export function compareDecks(mine, theirs, prefs, theirPrefs) {
  return assess(mine, theirs, prefs, theirPrefs).fit;
}

// Compare people by their best available pair. Keep prior time/area ordering
// for true ties. A separate private list warning can only lower a good fit.
export function nearbyPairPriority(mine, theirs, prefs, warning = false) {
  const { rank } = assess(mine, theirs, prefs);
  const [excluded, group, ...rest] = rank;
  return [1, excluded, warning ? Math.max(group, 1) : group, ...rest];
}

// Call once per player using only their consented, currently selected decks.
// [] means none eligible. [{}] explicitly represents a player without a list.
export function rankDeckPairs(myDecks, theirDecks, prefs, theirPrefs) {
  const pairs = [];
  myDecks.forEach((left, mine) => theirDecks.forEach((right, theirs) => {
    const { fit, rank } = assess(left, right, prefs, theirPrefs);
    if (fit.eligible) pairs.push({ mine, theirs, label: fit.label, reasons: fit.reasons, rank });
  }));
  return pairs.sort(byRank).map(({ rank, ...pair }) => pair);
}

function evaluate(seats, changedSeat) {
  const pairs = [];
  let incomplete = 0, worst = 0, total = 0;
  seats.forEach((left, a) => {
    for (let b = a + 1; b < seats.length; b++) {
      const right = seats[b];
      const { fit, distance, missing } = assess(left.deck, right.deck, left.preferences, right.preferences ?? {});
      if (a === changedSeat || b === changedSeat) {
        incomplete += missing;
        worst = Math.max(worst, distance);
        total += distance;
      }
      pairs.push({ a, b, ...fit });
    }
  });
  // A single incompatible seat cannot disappear into a table average.
  const count = label => pairs.filter(pair => pair.label === label).length;
  const blocked = pairs.filter(pair => !pair.eligible).length;
  const rank = [blocked, count('Likely power gap'), count('Unrated'), count('Talk first')];
  const label = !pairs.length ? 'Unrated' : rank[1] ? 'Likely power gap' : blocked ? 'Talk first'
    : rank[2] ? 'Unrated' : rank[3] ? 'Talk first' : 'Good fit';
  return { rank, pairs, label, eligible: !blocked, tie: { rank: [incomplete, worst, total] } };
}

// Omitting an estimate that exposed a gap does not resolve that gap.
function hidesGap(before, after, other) {
  const missing = (field, max) => known(before?.[field], max) && known(other?.[field], max)
    && Math.abs(before[field] - other[field]) >= gapSize[field] && !known(after?.[field], max);
  return missing('bracket', 5) || missing('pace', 20) || missing('power', 100);
}

// A deck with incomplete details stays available for discussion, but it
// cannot resolve a specific conflict by omitting the relevant estimate.
function hidesAvoidance(before, after, rules = {}) {
  const turn = earliestTurn(before);
  if (rules.early === 'avoid' && turn && turn < thresholdFor(rules) && !known(after?.earliest, 20)) return true;
  if (avoidsCombo(before?.combo, rules) && !comboKnown(after?.combo)) return true;
  const limit = intensity.indexOf(rules.maxDisruption);
  if (limit >= 0 && intensity.indexOf(before?.disruptionLevel) > limit && !intensity.includes(after?.disruptionLevel)) return true;
  return !after?.disruption?.length && categories.some(tag =>
    rules.disruption?.[tag] === 'avoid' && before?.disruption?.includes(tag));
}

// Widening permits a gap, but a suggested swap should never move
// that gap onto another seat or hide it behind a missing estimate.
function safeSolo(seats, current, next, seat, deck) {
  return !next.pairs.some((pair, i) => {
    if (pair.a !== seat && pair.b !== seat) return false;
    const prior = current.pairs[i];
    const other = seats[pair.a === seat ? pair.b : pair.a];
    // A prior power gap can already make this pair ineligible. Check the
    // proposed deck alone against the other seat's explicit exclusions.
    if (!pair.eligible && (prior.eligible || !compareDecks({}, deck, other.preferences).eligible)) return true;
    if (pair.label !== prior.label && (pair.label === 'Unrated' || pair.label === 'Likely power gap')) return true;
    return prior.label === 'Likely power gap' && hidesGap(seats[seat].deck, deck, other.deck)
      || !prior.eligible && hidesAvoidance(seats[seat].deck, deck, other.preferences);
  });
}

export function tableFit(seats) {
  const current = evaluate(seats);
  const suggestions = [];
  seats.forEach((row, seat) => {
    let best = current, choice;
    row.alternatives?.forEach((deck, alternative) => {
      const next = evaluate(seats.map((entry, i) => i === seat ? { ...entry, deck } : entry), seat);
      if (!safeSolo(seats, current, next, seat, deck)) return;
      // Only break ties between actual improvements. Never prompt a swap
      // solely for a smaller numeric distance. Keep exact ties in list order.
      const order = byRank(next, best);
      if (order > 0 || order === 0 && (!choice || byRank(next.tie, best.tie) >= 0)) return;
      best = next;
      choice = { seat, alternative, label: next.label };
    });
    if (choice) suggestions.push(choice);
  });
  return { label: current.label, eligible: current.eligible, pairs: current.pairs, suggestions };
}

// A coordinated plan must stand on its own evidence. In particular, two
// players dropping the same field cannot make a known difference disappear.
function usableBackup(before, after, opponents) {
  if (!known(after?.bracket, 5) || !known(after.pace, 20) || !levels.includes(after.consistency)) return false;
  if (known(before?.power, 100) && !known(after.power, 100)
    || known(before?.minimum, 5) && !known(after.minimum, 5)
    || known(before?.earliest, 20) && !known(after.earliest, 20)
    || comboKnown(before?.combo) && !comboKnown(after.combo)
    || intensity.includes(before?.disruptionLevel) && !intensity.includes(after.disruptionLevel)
    || before?.disruption?.length && !after.disruption?.length) return false;
  const turn = earliestTurn(before);
  return opponents.every(({ preferences = {} }) =>
    !missingPreferenceDetails(after, preferences).length
    && !(turn && turn < thresholdFor(preferences) && !known(after.earliest, 20)));
}

// Private scratchpad only. Each seat has one primary and at most one
// backup, so even a full table requires at most 64 evaluations including
// the original and single-seat options. Preferences and skill stay seated.
export function coordinatedTableFit(seats) {
  if (!Array.isArray(seats) || seats.length < 2 || seats.length > 6) return null;
  const options = [];
  for (const [index, row] of seats.entries()) {
    if (!row || row.alternatives !== undefined && (!Array.isArray(row.alternatives) || row.alternatives.length > 1)) return null;
    const backup = row.alternatives?.[0];
    if (backup) options.push({ index, deck: { ...backup, skill: row.deck?.skill } });
  }
  if (options.length < 2) return null;
  const usable = new Set(options.filter(({ index, deck }) =>
    usableBackup(seats[index].deck, deck, seats.filter((_, i) => i !== index))).map(option => option.index));
  if (usable.size < 2) return null;
  const current = evaluate(seats);
  let best = current, swaps = [];
  for (let mask = 1; mask < 2 ** options.length; mask++) {
    const plan = seats.slice(), changed = [];
    options.forEach(({ index, deck }, bit) => {
      if (!(mask & (1 << bit))) return;
      changed.push(index);
      plan[index] = { ...seats[index], deck };
    });
    const solo = changed.length === 1;
    if (!solo && changed.some(index => !usable.has(index))) continue;
    const next = evaluate(plan);
    if (!next.eligible) continue;
    if (solo) {
      if (!safeSolo(seats, current, next, changed[0], plan[changed[0]].deck)) continue;
    } else if (next.pairs.some((pair, i) => gaps.indexOf(pair.label) > gaps.indexOf(current.pairs[i].label))) continue;
    const order = byRank(next, best);
    // Equal outcomes favor no change, then a solo change, then fewer
    // backups. Equal-sized plans keep the first mask in seat order.
    if (order < 0 || order === 0 && changed.length < swaps.length) {
      best = next;
      swaps = changed;
    }
  }
  return swaps.length > 1 ? { seats: swaps, label: best.label, pairs: best.pairs } : null;
}
