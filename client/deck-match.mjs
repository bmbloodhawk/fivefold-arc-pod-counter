import { knownPunctuation } from './deck-punctuation.mjs?v=1';
import { referencePairs, appendReferencePairs } from './deck-reference-pairs.mjs?v=1';
import { landDraws } from './deck-land-draws.mjs?v=1';
import { deckNameKey as key, roleRules } from './deck-match-rules.mjs?v=1';
// Wizards Commander Brackets beta, 2026-12-14. Recheck when the guidance changes.
// https://magic.wizards.com/en/news/announcements/commander-brackets-beta-update-december-14-2026
const changers = [
  "Drannith Magistrate",
  "Enlightened Tutor",
  "Farewell",
  "Humility",
  "Serra's Sanctum",
  "Smothering Tithe",
  "Teferi's Protection",
  "Cyclonic Rift",
  "Displacer Kitten",
  "Fierce Guardianship",
  "Force of Will",
  "Gifts Ungiven",
  "Intuition",
  "Mana Drain",
  "Mystical Tutor",
  "Narset, Parter of Veils",
  "Rhystic Study",
  "Thassa's Oracle",
  "Ad Nauseam",
  "Bolas's Citadel",
  "Braids, Cabal Minion",
  "Demonic Consultation",
  "Demonic Tutor",
  "Entomb",
  "Griselbrand",
  "Imperial Seal",
  "Necropotence",
  "Opposition Agent",
  "Orcish Bowmasters",
  "Tainted Pact",
  "Tergrid, God of Fright",
  "Vampiric Tutor",
  "Gamble",
  "Jeska's Will",
  "Underworld Breach",
  "Crop Rotation",
  "Gaea's Cradle",
  "Natural Order",
  "Seedborn Muse",
  "Survival of the Fittest",
  "Sylvan Primordial",
  "Worldly Tutor",
  "Aura Shards",
  "Grand Arbiter Augustin IV",
  "Notion Thief",
  "Ancient Tomb",
  "Chrome Mox",
  "Field of the Dead",
  "Gemstone Caverns",
  "Glacial Chasm",
  "Grim Monolith",
  "Lion's Eye Diamond",
  "Mana Vault",
  "Mishra's Workshop",
  "Mox Amber",
  "Mox Diamond",
  "Mox Opal",
  "The One Ring",
  "The Tabernacle at Pendrell Vale"
];
const fastMana = new Set(["Ancient Tomb","Chrome Mox","Gaea's Cradle","Gemstone Caverns","Grim Monolith","Lion's Eye Diamond","Mana Vault","Mishra's Workshop","Mox Amber","Mox Diamond","Mox Opal","Serra's Sanctum"]);
function bracketSignals(names) {
  const cards = changers.filter(name => names.has(key(name)));
  const fast = cards.filter(name => fastMana.has(name));
  const minimum = cards.length > 6 || fast.length > 3 ? 5 : cards.length > 3 || fast.length ? 4 : cards.length ? 3 : 0;
  return { cards, fast, minimum };
}

const limit = 65536;
const examples = [
  ['Mana acceleration', ['Sol Ring', 'Arcane Signet', 'Mana Vault', 'Chrome Mox', 'Dark Ritual', 'Cultivate', 'Farseek', 'Nature’s Lore', 'Three Visits', 'Llanowar Elves', 'Birds of Paradise']],
  ['Searching for specific cards', ['Demonic Tutor', 'Vampiric Tutor', 'Mystical Tutor', 'Enlightened Tutor', 'Worldly Tutor', 'Gamble', 'Chord of Calling', 'Fabricate']],
  ['Interaction', ['Swords to Plowshares', 'Path to Exile', 'Beast Within', 'Chaos Warp', 'Counterspell', 'Swan Song', 'Force of Will', 'Negate', 'Generous Gift', 'Assassin’s Trophy', 'Anguished Unmaking', 'Pongify']],
  ['Board disruption', ['Cyclonic Rift', 'Wrath of God', 'Farewell', 'Blasphemous Act', 'Toxic Deluge', 'Damnation', 'Vandalblast']],
  ['Possible finishers', ['Craterhoof Behemoth', 'Torment of Hailfire', 'Thassa’s Oracle', 'Approach of the Second Sun', 'Exsanguinate']],
];
const finishPairs = [
  ['Thassa’s Oracle', 'Demonic Consultation'], ['Thassa’s Oracle', 'Tainted Pact'],
];
const pairs = [...finishPairs,
  ['Sanguine Bond', 'Exquisite Blood'], ['Walking Ballista', 'Heliod, Sun-Crowned'],
  ['Dualcaster Mage', 'Twinflame'], ['Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'],
];
// Opening hands and up to 11 distinct pieces across the six curated pairs.
// Even the intermediate products for C(99, 11) fit in safe integer precision.
function combinations(n, k) {
  if (k > n) return 0;
  let count = 1;
  for (let i = 1; i <= k; i++) count = count * (n - i + 1) / i;
  return count;
}

const drawTurns = [3, 6, 9];
function pairChance(requirements) {
  // Inclusion-exclusion over at most 63 nonempty subsets. Intersections
  // require each distinct library piece once, even when two pairs share it.
  const coefficients = new Map();
  function include(start, required, sign) {
    for (let i = start; i < requirements.length; i++) {
      const cards = new Set([...required, ...requirements[i]]);
      coefficients.set(cards.size, (coefficients.get(cards.size) ?? 0) + sign);
      include(i + 1, cards, -sign);
    }
  }
  include(0, new Set(), 1);
  return (population, draws) => {
    let probability = 0;
    for (const [needed, coefficient] of coefficients) {
      probability += coefficient * combinations(draws, needed) / combinations(population, needed);
    }
    return probability;
  };
}

function combinedPairDraws(library, requirements) {
  if (!requirements.length) return [];
  const chance = pairChance(requirements);
  return drawTurns.map(turn => ({ turn, probability: chance(library, 7 + turn) }));
}

function pairLandDraws({ library, lands, probabilities }, chance) {
  const nonlands = library - lands;
  const rejected = probabilities[0] + probabilities[1] + probabilities[5] + probabilities[6] + probabilities[7];
  return [3, 6].map(turn => {
    const draws = 7 + turn;
    const openings = combinations(draws, 7);
    let probability = 0, keptSuccess = 0;
    // With one draw each turn, having t lands by turn t guarantees every
    // earlier drop: at most t - k of those lands arrived after turn k.
    for (let k = Math.max(turn, draws - nonlands); k <= Math.min(draws, lands); k++) {
      // Probability of k lands followed by the remaining nonlands, times
      // all arrangements. Condition pair odds on those nonland slots only.
      let weight = combinations(draws, k);
      for (let i = 0; i < draws; i++) {
        weight *= (i < k ? lands - i : nonlands - (i - k)) / (library - i);
      }
      const joint = weight * chance(nonlands, draws - k);
      probability += joint;
      // Every seven-card subset of these draws was equally likely to open.
      // Keep only the successful hands that started with two to four lands.
      for (let h = 2; h <= 4; h++) {
        keptSuccess += joint * combinations(k, h) * combinations(draws - k, 7 - h) / openings;
      }
    }
    // A rejected seven is fully shuffled back. Keep the second hand unconditionally.
    return { turn, probability: Math.min(1, probability), redraw: Math.min(1, keptSuccess + rejected * probability) };
  });
}

// These four unrestricted searches put one card into hand. This scenario
// measures draws only, before paying costs or actually resolving any spells.
const flexibleTutors = ['Demonic Tutor', 'Grim Tutor', 'Diabolic Tutor', 'Dark Petition'];
function avoidAll(library, targets, draws) {
  let probability = 1;
  for (let i = 0; i < draws; i++) probability *= (library - targets - i) / (library - i);
  return probability;
}

function tutorScenario(opening, requirements, names, commandZone, nonlands, landEligible) {
  if (!requirements.length || requirements.some(cards => !cards.length)) return;
  const tutors = flexibleTutors.filter(name => names.has(key(name)) && !commandZone.has(key(name)));
  if (!tutors.length) return;
  const count = tutors.length, pieces = new Set(requirements.flat()).size;
  const single = requirements.some(cards => cards.length === 1);
  // Partition hands by the number of tutors. With none, condition the
  // natural draw calculation on a library without the tutors. One tutor
  // needs any piece (or a commander). Two suffice for any of these pairs.
  const natural = pairChance(requirements);
  function withTutors(population, draws) {
    // For the land scenario the population contains only nonlands, so
    // even one tutor can be forced into a small sample.
    if (draws < (single ? 1 : 2)) return 0;
    const other = population - count;
    const zero = draws > other ? 0 : avoidAll(population, count, draws);
    const one = draws - 1 > other ? 0
      : count * draws / population * avoidAll(population - 1, count - 1, draws - 1);
    const missWithOne = single || !one ? 0 : avoidAll(other, pieces, draws - 1);
    const missWithNone = zero ? 1 - natural(other, draws) : 0;
    return Math.max(0, Math.min(1, 1 - zero * missWithNone - one * missWithOne));
  }
  const chances = drawTurns.map(turn => ({ turn, probability: withTutors(opening.library, 7 + turn) }));
  const includeLands = landEligible && tutors.every(name => nonlands.has(key(name)));
  return { tutors, chances, ...(includeLands ? { landDrops: pairLandDraws(opening, withTutors) } : {}) };
}

function openingHand(library, lands) {
  const total = combinations(library, 7);
  const probabilities = Array.from({ length: 8 }, (_, k) =>
    combinations(lands, k) * combinations(library - lands, 7 - k) / total);
  return { library, lands, probabilities };
}

const basics = /^(?:(?:snow-covered )?(?:plains|island|swamp|mountain|forest)|wastes)$/;

export function inspectDeckList(text, index, catalog) {
  if (typeof text !== 'string' || text.length > limit || /[\0\uFFFD]/.test(text)) {
    throw new Error('Use a plain text deck list up to 64 KB.');
  }
  const libraryNames = new Map();
  const recognized = catalog ? new Set() : null;
  const names = new Set(), commandZone = new Set(), nonlands = new Set();
  let matched = 0, lands = 0, mana = 0;
  let inCommandZone = false, commanders = 0, ambiguous = false;
  const roles = roleRules.map(() => new Set());
  let excluded = false, count = 0, skipped = 0;
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const heading = line.replace(/^(?:\/\/|#)\s*/, '').replace(/:$/, '');
    if (/^(?:sideboard|maybeboard|considering|tokens|companion)$/i.test(heading)) { excluded = true; continue; }
    if (/^(?:commanders?|deck|mainboard|main deck)$/i.test(heading)) {
      inCommandZone = /^commanders?$/i.test(heading);
      excluded = false;
      continue;
    }
    if (excluded || /^(?:#|\/\/|SB:)/i.test(line)) continue;
    if (line.length > 512) { skipped++; continue; }
    const entry = /^(?:([1-9]\d{0,2})x?\s+)?(.+)$/i.exec(line);
    const name = entry?.[2].replace(/\s+(?:\([a-z0-9]{2,8}\)\s+\S+|#|\*F\*|\[).*/i, '').trim();
    if (!name || name.length > 160 || !/\p{L}/u.test(name) || name.includes(':') && !knownPunctuation(name) || /[<>\t]|^\d+\s/.test(name)) { skipped++; continue; }
    const quantity = Number(entry[1] ?? 1);
    count += quantity;
    const id = key(name);
    const front = id.split(' // ')[0];
    if (inCommandZone) { commanders += quantity; commandZone.add(front); }
    else libraryNames.set(front, quantity + (libraryNames.get(front) ?? 0));
    // The index has no copy-limit exceptions. Withhold odds on unusual
    // repeats rather than assume an accidental double paste was intentional.
    if ((quantity > 1 || names.has(front)) && !basics.test(front)) ambiguous = true;
    names.add(front);
    if (!index || !Object.hasOwn(index, id)) continue;
    recognized?.add(front);
    const [value, flags] = index[id];
    matched += quantity;
    if (value === -1) {
      if (inCommandZone) ambiguous = true;
      lands += quantity;
      continue;
    }
    if (Number.isFinite(value) && value >= 0) nonlands.add(front);
    mana += value * quantity;
    roles.forEach((group, i) => { if (flags & (1 << i)) group.add(name); });
  }
  if (!count) throw new Error('Paste one card per line, for example 1 Sol Ring.');
  const hits = (index ? examples.slice(-1) : examples).map(([label, cards]) => [label, cards.filter(card => names.has(key(card)))])
    .filter(([, cards]) => cards.length);
  if (index) {
    roles.forEach((group, i) => {
      if (group.size) hits.push([roleRules[i][0], [...group]]);
    });
  }
  const foundPairs = pairs.filter(pair => pair.every(card => names.has(key(card))));
  for (const pair of foundPairs) hits.push(['Possible combo to discuss', pair]);
  // Drawing both pieces and clearing the library are different events.
  // https://mtg.wtf/card/sta/33/Tainted-Pact
  let pactWarning;
  if (names.has(key('Tainted Pact')) && names.has(key('Thassa’s Oracle'))) {
    const repeated = [...libraryNames.values()].filter(copies => copies > 1).length;
    if (repeated) pactWarning = 'Tainted Pact can stop early. ' +
      (repeated === 1 ? 'One card name appears' : repeated + ' card names appear') +
      ' more than once in the starting library. Exiling a second card with the same name can leave cards in the library when Thassa’s Oracle resolves.';
  }
  if (!index) return { count, skipped, hits, ...(pactWarning ? { pactWarning } : {}) };
  // Spell pairs that can finish the game need not contain an infinite loop.
  // Count distinct supported searches in the library without inferring intent.
  const finishes = foundPairs.filter(pair => finishPairs.includes(pair)).length;
  const pairHints = foundPairs.length ? { finishes, loops: foundPairs.length - finishes,
    tutors: flexibleTutors.filter(name => libraryNames.has(key(name))).length } : undefined;
  const average = matched > lands ? (mana / (matched - lands)).toFixed(2) : null;
  const opening = count === 100 && matched === count && !skipped && !ambiguous && [1, 2].includes(commanders)
    ? openingHand(count - commanders, lands) : null;
  // Each required singleton occupies a distinct position in a shuffled library.
  const requirements = opening ? foundPairs.map(pair => pair.map(key).filter(card => !commandZone.has(card))) : [];
  const pairDraws = requirements.map((cards, index) => {
    const needed = cards.length;
    const chances = drawTurns.map(turn => ({
      turn, probability: combinations(7 + turn, needed) / combinations(opening.library, needed),
    }));
    return { pair: foundPairs[index], needed, chances };
  });
  const anyPairDraws = requirements.length > 1 ? combinedPairDraws(opening.library, requirements) : [];
  const landEligible = pairDraws.length > 0 && foundPairs.every(pair => pair.every(card => nonlands.has(key(card))));
  const tutorDraws = opening && tutorScenario(opening, requirements, names, commandZone, nonlands, landEligible);
  const references = referencePairs(catalog, recognized);
  return { count, skipped, hits, ...(pairHints ? { pairHints } : {}), ...(pactWarning ? { pactWarning } : {}), matched, lands, average, ...(references ? { references } : {}), signals: bracketSignals(names), opening, pairDraws, anyPairDraws,
    ...(landEligible ? { pairLandDraws: pairLandDraws(opening, pairChance(requirements)) } : {}),
    ...(tutorDraws ? { tutorDraws } : {}),
    ...(opening ? { landDraws: landDraws(opening.library, opening.lands) } : {}) };
}

export function mountDeckMatch({ doc, root, library = false, onMinimum = () => {} }) {
  const node = (tag, text = '') => {
    const el = doc.createElement(tag);
    el.textContent = text;
    return el;
  };
  const panel = node('details'), paste = node('textarea'), file = node('input'), result = node('div');
  const analyze = node('button', 'Check cards'), clear = node('button', 'Clear list');
  const pasteLabel = node('label', 'Paste your deck list'), fileLabel = node('label', 'Or choose a text file');
  panel.className = 'private-deck';
  analyze.className = 'primary-action';
  clear.className = 'secondary-action';
  paste.rows = 4;
  paste.placeholder = 'Commander\n1 Norin the Wary\nDeck\n1 Sol Ring';
  paste.autocomplete = 'off';
  paste.spellcheck = false;
  file.type = 'file';
  file.accept = '.txt,.dec,text/plain';
  for (const field of [paste, file]) field.style.maxWidth = '100%';
  pasteLabel.append(paste);
  fileLabel.append(file);
  analyze.type = clear.type = 'button';
  result.setAttribute('role', 'status');
  panel.append(node('summary', 'Check a deck privately'),
    node('p', library ? 'Paste or open a list to check it on this device. Edits update the results automatically. The list is discarded when you close My decks or open the editor.'
      : 'Optional. This list stays on this device for this view only. Use the results to choose your preferences. Game Changer warnings apply to a single general estimate. They stay separate from deck rosters. Your listing stays unchanged.'),
    pasteLabel, fileLabel, analyze, clear, result);
  root.append(panel);
  let version = 0, timer;
  function reset() {
    clearTimeout(timer);
    onMinimum(0);
    version++;
    paste.value = file.value = '';
    result.replaceChildren();
  }
  async function inspect() {
    clearTimeout(timer);
    const current = ++version;
    result.replaceChildren();
    try {
      result.textContent = 'Loading card index…';
      const index = await import('./deck-match-index.mjs?v=1').catch(() => null);
      if (current !== version) return;
      result.replaceChildren();
      const { count, skipped, hits, matched, lands, average, signals, opening, references, pactWarning } = inspectDeckList(paste.value, index?.cards, index?.spellbook);
      result.append(node('p', 'Estimated cards from the list • ' + count + (skipped ? ' · Lines skipped • ' + skipped : '')));
      if (index) {
        const { cards, fast, minimum } = signals;
        onMinimum(minimum);
        result.append(node('strong', minimum ? 'Game Changers suggest bracket ' + minimum + ' or higher' : 'No Game Changers recognized'),
          node('p', 'December 2026 beta · ' + cards.length + ' Game Changers · ' + fast.length + ' permanent fast mana. ' +
            'This checks only those limits. Combos, strategy and intent can change the fit.'));
        if (cards.length) result.append(node('p', cards.join(', ')));
        result.append(node('p', 'MTGJSON · ' + index.date + ' · Matched ' + matched + ' of ' + count +
          ' · Lands ' + lands + (average === null ? '' : ' · Average nonland mana value ' + average)));
        if (opening) {
          const odds = node('details');
          const percent = probability => (probability * 100).toFixed(1) + '%';
          const middle = opening.probabilities.slice(2, 5).reduce((sum, value) => sum + value, 0);
          odds.append(node('summary', 'Opening seven · ' + percent(middle) + ' chance of 2–4 lands'),
            node('p', opening.lands + ' front-face lands in a ' + opening.library +
              '-card library. Assumes a random shuffle before mulligans. Ignores colors and alternate land faces. Deck legality is unchecked.'));
          const distribution = node('ul');
          opening.probabilities.forEach((value, k) =>
            distribution.append(node('li', k + (k === 1 ? ' land' : ' lands') + ' · ' + percent(value))));
          odds.append(distribution);
          result.append(odds);
        } else {
          result.append(node('p', 'For opening odds, use 100 recognized cards. Put Commander on its own line before one or two commanders and Deck before the library. Skipped lines and repeats other than basic lands disable odds.'));
        }
      } else result.append(node('p', 'Card index unavailable. Checking a small built-in sample only.'));
      if (pactWarning) result.append(node('p', pactWarning));
      for (const [label, names] of hits) {
        const row = node('p');
        row.append(node('strong', label), node('br'), node('span', names.slice(0, 8).join(', ') + (names.length > 8 ? ' and ' + (names.length - 8) + ' more' : '')));
        result.append(row);
      }
      appendReferencePairs(result, node, references);
      if (!hits.length && !references?.total) result.append(node('p', 'No role or combo hints found. You can still play with an unrated deck.'));
      result.append(node('p', 'Statistics cover matched cards only. Role hints use common nonland wording on the first face and a few named examples. They may overlap, miss cards or be wrong. This cannot establish a bracket, game speed, consistency or whether a combo works in your deck.'));
    } catch (error) {
      result.textContent = error.message;
    }
  }
  paste.addEventListener('input', () => {
    clearTimeout(timer);
    version++; onMinimum(0); file.value = ''; result.replaceChildren();
    if (paste.value.trim()) timer = setTimeout(inspect, 450);
  });
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    reset();
    const current = version;
    if (chosen.size > limit) { result.textContent = 'Choose a file up to 64 KB.'; return; }
    result.textContent = 'Reading list…';
    try {
      const text = await chosen.text();
      if (current !== version) return;
      paste.value = text;
      await inspect();
    } catch {
      if (current === version) result.textContent = 'Could not read the file. Try pasting the list.';
    }
  });
  analyze.addEventListener('click', inspect);
  clear.addEventListener('click', () => { reset(); paste.focus(); });
  return { clear() { reset(); panel.open = false; }, close() { reset(); panel.remove(); } };
}
