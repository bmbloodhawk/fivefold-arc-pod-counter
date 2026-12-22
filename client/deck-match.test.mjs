import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectDeckList, mountDeckMatch } from './deck-match.mjs';

test('quantity, set suffix, comments and sideboard', () => {
  const list = inspectDeckList('Commander\r\n1 Norin the Wary\r\nDeck\n1x Sol Ring (CMM) 396 *F*\n20 Mountain\n# private\n1 Chaos Warp [Removal]\nSideboard:\n1 Counterspell');
  assert.equal(list.count, 23);
  assert.deepEqual(list.hits, [['Mana acceleration', ['Sol Ring']], ['Interaction', ['Chaos Warp']]]);
});

test('possible pair requires both names in included sections', () => {
  const list = inspectDeckList("1 Thassa's Oracle\n1 DEMONIC CONSULTATION\nMaybeboard\n1 Tainted Pact");
  assert.deepEqual(list.hits.at(-1), ['Possible combo to discuss', ['Thassa’s Oracle', 'Demonic Consultation']]);
  assert.deepEqual(inspectDeckList('1 Walking Ballista\nSB: 1 Heliod, Sun-Crowned').hits, []);
});

test('does not infer strength or echo unrecognized lines', () => {
  assert.deepEqual(inspectDeckList('99 Mountain\nPrivate note\n<script>\n0 Sol Ring'), { count: 100, skipped: 2, hits: [] });
  for (const text of ['', '\0', 'a'.repeat(65537), 'https://example.com']) assert.throws(() => inspectDeckList(text));
});

function fixture(options = {}) {
  const nodes = [];
  const doc = { createElement(tag) {
    const el = { tag, style: {}, children: [], value: '', append(...items) { this.children.push(...items); },
      addEventListener(name, handler) { this[name] = handler; }, replaceChildren() { this.children = []; this.textContent = ''; },
      setAttribute() {}, focus() {}, remove() { this.removed = true; } };
    nodes.push(el);
    return el;
  } };
  const root = doc.createElement('section');
  const widget = mountDeckMatch({ doc, root, ...options });
  const find = tag => nodes.find(node => node.tag === tag);
  return { widget, nodes, paste: find('textarea'), file: find('input'), result: find('div'), panel: find('details') };
}

test('local file shows evidence, fields are unnamed and controls never submit', async () => {
  const { file, paste, result, nodes } = fixture();
  file.files = [{ size: 10, text: async () => '1 Sol Ring' }];
  await file.change();
  assert.equal(paste.value, '1 Sol Ring');
  assert.ok(result.children.some(row => row.children[2]?.textContent === 'Sol Ring'));
  assert.ok(!file.name && !paste.name);
  assert.ok(nodes.filter(n => n.tag === 'button').every(n => n.type === 'button'));
  nodes.find(n => n.textContent === 'Clear list').click();
  assert.equal(paste.value, '');
  assert.equal(result.children.length, 0);
});

test('ignores stale file reads after typing or closing', async () => {
  for (const close of [false, true]) {
    const { widget, paste, file, panel, result } = fixture();
    file.files = [{ size: 10, text: async () => '1 Sol Ring' }];
    const pending = file.change();
    paste.value = '1 Forest';
    if (close) widget.close();
    else paste.input();
    await pending;
    assert.equal(paste.value, close ? '' : '1 Forest');
    assert.equal(Boolean(panel.removed), close);
    assert.equal(result.children.length, 0);
  }
});

test('oversized files rejected before reading', async () => {
  const { file, result } = fixture();
  file.files = [{ size: 65537, text: () => assert.fail() }];
  await file.change();
  assert.match(result.textContent, /64 KB/);
});

test('public index counts copies and excludes lands and unknowns from mana average', async () => {
  const { cards } = await import('./deck-match-index.mjs?v=1');
  const analysis = inspectDeckList('36 Forest\n1 Sol Ring\n1 Ponder\n1 Cultivate\n1 Counterspell\n1 Farewell\n1 Unknown fixture', cards);
  assert.equal(analysis.count, 42);
  assert.equal(analysis.matched, 41);
  assert.equal(analysis.lands, 36);
  assert.equal(analysis.average, '2.60');
  assert.deepEqual(analysis.hits, [
    ['Mana or land search', ['Sol Ring', 'Cultivate']], ['Card draw', ['Ponder']],
    ['Library search', ['Cultivate']], ['Targeted answers', ['Counterspell']], ['Mass removal', ['Farewell']],
  ]);
  assert.equal(inspectDeckList('1 Forest', cards).average, null);
  assert.equal(inspectDeckList('1 Bala Ged Recovery', cards).average, '3.00');
});

test('generated index has broad coverage and contains only numeric card details', async () => {
  const { cards } = await import('./deck-match-index.mjs?v=1');
  assert.ok(Object.keys(cards).length > 30000);
  assert.ok(Object.values(cards).every(row => row.length === 2 && Number.isFinite(row[0]) && Number.isInteger(row[1]) && row[1] >= 0 && row[1] < 32));
});

test('closing during lazy index loading retires the pending result', async () => {
  const { widget, paste, result, nodes } = fixture();
  paste.value = '1 Sol Ring';
  const pending = nodes.find(node => node.textContent === 'Check cards').click();
  widget.close();
  await pending;
  assert.equal(result.children.length, 0);
  assert.equal(result.textContent, '');
});

test('December 2026 Game Changer thresholds are lower bounds, independent of role hints', () => {
  const check = text => inspectDeckList(text, {}).signals.minimum;
  assert.equal(check('Sol Ring'), 0);
  assert.equal(check('Demonic Tutor'), 3);
  assert.equal(check('Tergrid, God of Fright // Tergrid’s Lantern'), 3);
  assert.equal(check('Ancient Tomb'), 4);
  assert.equal(check('Demonic Tutor\nGamble\nForce of Will\nFarewell'), 4);
  assert.equal(check('Chrome Mox\nMana Vault\nMox Amber\nMox Opal'), 5);
  assert.equal(check('Demonic Tutor\nGamble\nForce of Will\nFarewell\nEntomb\nImperial Seal\nCrop Rotation'), 5);
});

test('opening odds use all eight exact seven-card outcomes and exclude the commander', () => {
  const index = { leader: [3, 0], forest: [-1, 0] };
  const spells = Array.from({ length: 63 }, (_, i) => 'spell' + i);
  for (const name of spells) index[name] = [2, 0];
  const text = ['Commander', '1 Leader', 'Deck', '36 Forest', ...spells, 'Sideboard', '1 Unrecognized'].join('\n');
  const { opening } = inspectDeckList(text, index);
  // Reference counts computed independently with Python math.comb.
  const counts = [553270671, 2446038756, 4428173610, 4253048100, 2339176455, 736265376, 122710896, 8347680];
  assert.deepEqual(opening, { library: 99, lands: 36, probabilities: counts.map(count => count / 14887031544) });
});

test('two commanders stay outside the library and only front-face lands count', async () => {
  const { cards } = await import('./deck-match-index.mjs?v=1');
  const text = 'Commanders:\nRograkh, Son of Rohgahh\nSilas Renn, Seeker Adept\nMainboard\n97 Island\nBala Ged Recovery // Bala Ged Sanctuary';
  const { opening } = inspectDeckList(text, cards);
  assert.deepEqual(opening, { library: 98, lands: 97, probabilities: [0, 0, 0, 0, 0, 0, 7 / 98, 91 / 98] });
});

test('withhold opening odds on missing zones, incomplete matches, repeats and malformed lists', async () => {
  const { cards } = await import('./deck-match-index.mjs?v=1');
  const prefix = 'Commander\nNorin the Wary\nDeck\n';
  for (const text of ['Norin the Wary\n99 Mountain', prefix + '98 Mountain', prefix + '100 Mountain',
    prefix + '98 Mountain\nUnknown fixture', prefix + '99 Mountain\n<script>',
    prefix + '97 Mountain\n2 Sol Ring', prefix + '98 Mountain\nNorin the Wary',
    'Commander\n1 Mountain\nDeck\n99 Mountain', 'Commander\nNorin the Wary\nSol Ring\nPonder\nDeck\n97 Island']) {
    assert.equal(inspectDeckList(text, cards).opening, null, text);
  }
});

test('opening-hand disclosure is private and clears on edit', async () => {
  const { paste, result, nodes } = fixture();
  paste.value = 'Commander\nNorin the Wary\nDeck\n99 Mountain';
  await nodes.find(node => node.textContent === 'Check cards').click();
  const disclosure = result.children.find(row => row.tag === 'details');
  assert.match(disclosure.children[0].textContent, /Opening seven · 0.0%/);
  assert.match(disclosure.children[1].textContent, /before mulligans/);
  assert.equal(disclosure.children[2].children.length, 8);
  assert.equal(disclosure.children[2].children[7].textContent, '7 lands · 100.0%');
  paste.input();
  assert.equal(result.children.length, 0);
});

test('private library edits automatically refresh only the latest list and reset cancels late work', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { widget, paste, panel, result, file } = fixture({ library: true });
  assert.doesNotMatch(panel.children[1].textContent, /listing|player cards/);
  paste.value = 'Ancient Tomb';
  paste.input();
  t.mock.timers.tick(400);
  paste.value = '99 Forest';
  paste.input();
  t.mock.timers.tick(100);
  assert.equal(result.children.length, 0);
  t.mock.timers.tick(350);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(result.children.some(row => row.textContent.includes('No Game Changers recognized')));
  paste.value = 'Ancient Tomb';
  paste.input();
  t.mock.timers.tick(450);
  widget.clear();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.open, false);
  assert.equal(paste.value, '');
  assert.equal(result.children.length, 0);
  file.files = [{ size: 10, text: async () => 'Ancient Tomb' }];
  const pending = file.change();
  widget.clear();
  await pending;
  assert.equal(paste.value, '');
  assert.equal(result.children.length, 0);
});

test('pair draws separate command zone access from two library pieces and suppress incomplete estimates', () => {
  const index = { leader: [2, 0], plains: [-1, 0], 'walking ballista': [0, 0], 'heliod, sun-crowned': [3, 0] };
  const pair = '1 Heliod, Sun-Crowned\n1 Walking Ballista';
  const check = text => inspectDeckList('Commander\n' + text, index).pairDraws;
  const [both] = check('1 Leader\nDeck\n97 Plains\n' + pair);
  assert.equal(both.needed, 2);
  assert.deepEqual(both.chances, [3, 6, 9].map(turn => ({ turn, probability: (7 + turn) * (6 + turn) / (99 * 98) })));
  const [one] = check('1 Heliod, Sun-Crowned\nDeck\n98 Plains\n1 Walking Ballista');
  assert.equal(one.needed, 1);
  assert.equal(one.chances[0].probability, 10 / 99);
  assert.deepEqual(check('1 Leader\nDeck\n96 Plains\n' + pair), []);
  assert.deepEqual(check('1 Leader\nDeck\n96 Plains\n1 Unknown\n' + pair), []);
  assert.deepEqual(check('1 Leader\nDeck\n96 Plains\n1 Walking Ballista\n' + pair), []);
});

const oracle = "Thassa's Oracle";
const overlap = [oracle, 'Demonic Consultation', 'Tainted Pact'];
const disjoint = ['Sanguine Bond', 'Exquisite Blood', 'Walking Ballista', 'Heliod, Sun-Crowned'];
const allPieces = [...overlap, ...disjoint, 'Dualcaster Mage', 'Twinflame', 'Kiki-Jiki, Mirror Breaker', 'Zealous Conscripts'];
const pairIndex = Object.fromEntries(['Leader', ...allPieces].map(name => [name.toLowerCase(), [2, 0]]));
pairIndex.island = [-1, 0];
function pairList(cards, commanders = ['Leader']) {
  return ['Commander', ...commanders, 'Deck', (100 - cards.length - commanders.length) + ' Island', ...cards].join('\n');
}
function checkCombined(report, expected) {
  assert.deepEqual(report.anyPairDraws.map(row => row.turn), [3, 6, 9]);
  for (const { turn, probability } of report.anyPairDraws) {
    const wanted = expected(7 + turn);
    assert.ok(Math.abs(probability - wanted) < 1e-14, 'turn ' + turn + ' got ' + probability + ', expected ' + wanted);
  }
}

test('combined odds count a shared Oracle once when both partners are drawn', () => {
  const report = inspectDeckList(pairList(overlap), pairIndex);
  checkCombined(report, d => d / 99 * (1 - (99 - d) * (98 - d) / (98 * 97)));
  for (const row of report.pairDraws) {
    assert.deepEqual(row.chances, [3, 6, 9].map(turn => ({ turn, probability: (7 + turn) * (6 + turn) / (99 * 98) })));
  }
});

test('disjoint pairs subtract the four-piece intersection without assuming independence', () => {
  const report = inspectDeckList(pairList(disjoint), pairIndex);
  checkCombined(report, d => d * (d - 1) / (99 * 98) * (2 - (d - 2) * (d - 3) / (97 * 96)));
});

test('command zone access removes pieces from each intersection and accounts for both commanders', () => {
  const one = inspectDeckList(pairList(disjoint.slice(0, 3), [disjoint[3]]), pairIndex);
  checkCombined(one, d => d / 99 + (99 - d) / 99 * d * (d - 1) / (98 * 97));
  const two = inspectDeckList(pairList(disjoint.slice(0, 3), [disjoint[3], 'Leader']), pairIndex);
  checkCombined(two, d => d / 98 + (98 - d) / 98 * d * (d - 1) / (97 * 96));
  const shared = inspectDeckList(pairList(overlap.slice(1), [oracle]), pairIndex);
  checkCombined(shared, d => 1 - (99 - d) * (98 - d) / (99 * 98));
});

test('all six recognized pairs agree with independently counted hands', () => {
  // Hands missing every pair are coefficients of
  // (1 + x)^88 (1 + 3x + x^2) (1 + 2x)^4 for 10, 13 and 16 draws.
  const report = inspectDeckList(pairList(allPieces), pairIndex);
  assert.equal(report.pairDraws.length, 6);
  checkCombined(report, d => ({ 10: 0.05412959532911726, 13: 0.09208812641536487, 16: 0.1384373452677905 })[d]);
});

test('combined odds require an eligible opening and two complete recognized pairs', () => {
  const valid = pairList(overlap);
  for (const text of [pairList([]), pairList(overlap.slice(0, 2)), valid.replace('96 Island', '95 Island'),
    valid.replace('Leader', 'Unknown'), valid.replace('Commander', 'Deck'), valid + '\n<script>',
    valid.replace('96 Island', '95 Island\n' + oracle)]) {
    assert.deepEqual(inspectDeckList(text, pairIndex).anyPairDraws, []);
  }
  assert.equal(inspectDeckList(valid).anyPairDraws, undefined);
});

// Independent reference count: enumerate the actual subsets of pair pieces
// in hand, then choose enough lands and fill out the hand with ordinary cards.
function jointCase(pieces, commanders, lands, complete) {
  const library = 100 - commanders.length;
  const filler = Array.from({ length: library - pieces.length - lands }, (_, i) => 'Spell ' + i);
  const text = pairList([...pieces, ...filler], commanders);
  const index = { ...pairIndex, ...Object.fromEntries(filler.map(name => [name.toLowerCase(), [1, 0]])) };
  const report = inspectDeckList(text, index);
  const choose = (n, k) => {
    if (k < 0 || k > n) return 0n;
    let result = 1n;
    for (let i = 1; i <= k; i++) result = result * BigInt(n - i + 1) / BigInt(i);
    return result;
  };
  assert.deepEqual(report.pairLandDraws.map(row => row.turn), [3, 6]);
  const openings = choose(library, 7);
  const accepted = [2, 3, 4].reduce((sum, h) => sum + choose(lands, h) * choose(library - lands, 7 - h), 0n);
  for (const { turn, probability, redraw } of report.pairLandDraws) {
    const draws = 7 + turn;
    let count = 0n;
    const successful = Array(pieces.length + 1).fill(0n);
    for (let mask = 0; mask < 2 ** pieces.length; mask++) {
      const picked = pieces.filter((_, i) => mask & (1 << i));
      if (!complete(new Set([...commanders, ...picked]))) continue;
      successful[picked.length]++;
      for (let k = turn; k <= draws - picked.length; k++) {
        count += choose(lands, k) * choose(filler.length, draws - k - picked.length);
      }
    }
    const wanted = Number(count) / Number(choose(library, draws));
    assert.ok(Math.abs(wanted - probability) < 1e-14, 'turn ' + turn + ' expected ' + wanted + ', got ' + probability);
    // Count kept openings and later draws separately. For each winning
    // subset of n pieces, choose which p appear in the opening seven.
    let keptWins = 0n;
    for (let h = 2; h <= 4; h++) {
      for (const [n, subsets] of successful.entries()) {
        for (let p = 0; p <= Math.min(n, 7 - h); p++) {
          const spells = 7 - h - p;
          const first = choose(lands, h) * subsets * choose(n, p) * choose(filler.length, spells);
          for (let later = Math.max(0, turn - h); later <= turn; later++) {
            keptWins += first * choose(lands - h, later) * choose(filler.length - spells, turn - later - (n - p));
          }
        }
      }
    }
    const expected = Number(keptWins) / Number(openings * choose(library - 7, turn))
      + Number(openings - accepted) / Number(openings) * wanted;
    assert.ok(Math.abs(expected - redraw) < 1e-14, 'turn ' + turn + ' expected redraw ' + expected + ', got ' + redraw);
  }
  return report;
}

test('natural pair and land-drop odds use a joint hand, not independent marginal probabilities', () => {
  const report = jointCase(overlap.slice(0, 2), ['Leader'], 36, hand => hand.has(oracle) && hand.has(overlap[1]));
  for (const { turn, probability } of report.pairLandDraws) {
    const pair = report.pairDraws[0].chances.find(row => row.turn === turn).probability;
    const lands = report.landDraws.find(row => row.turn === turn).keep;
    assert.ok(probability < pair * lands);
  }
});

test('joint hand counts cover overlapping and disjoint pairs, command zone pieces and thin mana bases', () => {
  const shared = hand => hand.has(oracle) && (hand.has(overlap[1]) || hand.has(overlap[2]));
  jointCase(allPieces, ['Leader'], 37, hand => shared(hand)
    || [3, 5, 7, 9].some(i => hand.has(allPieces[i]) && hand.has(allPieces[i + 1])));
  jointCase(overlap.slice(1), [oracle, 'Leader'], 36, shared);
  const thin = jointCase(overlap, ['Leader'], 3, shared);
  assert.ok(thin.pairLandDraws[0].probability > 0);
  assert.equal(thin.pairLandDraws[1].probability, 0);
  assert.equal(thin.pairLandDraws[1].redraw, 0);
  const both = jointCase([], overlap.slice(0, 2), 36, shared);
  for (const { turn, probability, redraw } of both.pairLandDraws) {
    assert.ok(Math.abs(probability - both.landDraws[turn - 1].keep) < 1e-14);
    assert.ok(Math.abs(redraw - both.landDraws[turn - 1].redraw) < 1e-14);
  }
  jointCase([], overlap.slice(0, 2), 98, shared);
});

test('joint odds require a complete opening, a recognized pair and consistent nonland pieces', () => {
  const text = pairList(overlap);
  for (const report of [inspectDeckList(text), inspectDeckList(pairList([]), pairIndex),
    inspectDeckList(text.replace('96 Island', '95 Island'), pairIndex),
    inspectDeckList(text, { ...pairIndex, 'tainted pact': [-1, 0] }),
    inspectDeckList(text, { ...pairIndex, 'demonic consultation': [null, 0] })]) {
    assert.equal(Object.hasOwn(report, 'pairLandDraws'), false);
  }
});

test('Tainted Pact warning counts repeated library names without changing draw odds or claiming a failed combo', () => {
  const pair = "1 Thassa's Oracle\n1 Tainted Pact\n";
  const hint = text => inspectDeckList(text).pactWarning;
  assert.match(hint(pair + '2 Island'), /One card name appears/);
  assert.match(hint(pair + '1 Island (ABC) 1\n1 ISLAND (XYZ) 2\n2 Swamp'), /2 card names appear/);
  assert.equal(hint(pair + '1 Island\n1 Snow-Covered Island\nSideboard\n2 Island'), undefined);
  assert.equal(hint('Commander\n1 Leader\nDeck\n' + pair + '1 Leader'), undefined);
  assert.equal(hint('1 Tainted Pact\n2 Swamp'), undefined);
  assert.equal(hint(pair.replace('Tainted Pact', 'Demonic Consultation') + '2 Swamp'), undefined);
  const report = inspectDeckList(pairList([oracle, 'Tainted Pact']), pairIndex);
  assert.match(report.pactWarning, /can stop early/);
  assert.equal(report.pairDraws[0].chances[0].probability, 90 / (99 * 98));
});

test('private pair hints separate wins from loops and count distinct library tutors only', () => {
  const list = "Commander\n1 Heliod, Sun-Crowned\nDeck\n1 Walking Ballista\n1 Demonic Tutor\n1 Grim Tutor\n1 Grim Tutor";
  const oracle = "1 Thassa's Oracle\n1 Demonic Consultation\n1 Tainted Pact";
  assert.deepEqual(inspectDeckList(list + '\nSideboard\n1 Dark Petition', {}).pairHints, { finishes: 0, loops: 1, tutors: 2 });
  assert.deepEqual(inspectDeckList(oracle, {}).pairHints, { finishes: 2, loops: 0, tutors: 0 });
  assert.deepEqual(inspectDeckList(list + '\n' + oracle, {}).pairHints, { finishes: 2, loops: 1, tutors: 2 });
  assert.equal(inspectDeckList('1 Demonic Tutor\n1 Walking Ballista', {}).pairHints, undefined);
});
