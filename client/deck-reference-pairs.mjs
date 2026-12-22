import { deckNameKey } from './deck-match-rules.mjs?v=1';

// Optional, local-only catalog supplied alongside the card index. This module
// never requests a list or appends a card, pair or deck ID to an external URL.
const cache = new WeakMap();
const outcomes = new Map([['win', 'Possible win'], ['loop', 'Possible infinite effect'], ['other', 'Other interaction']]);
const key = name => deckNameKey(name.normalize('NFC')).split(' // ')[0];
const validName = name => typeof name === 'string' && name.length <= 240 && !!name.trim() && !/[\p{Cc}\p{Cf}\p{Cs}<>]/u.test(name);

export function compileReferencePairs(source) {
  if (!source || source.version !== 1 || typeof source.asOf !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(source.asOf)
    || !Array.isArray(source.pairs) || !source.pairs.length || source.pairs.length > 50000) throw new TypeError('Invalid pair catalog');
  const byCard = new Map();
  for (const row of source.pairs) {
    if (!Array.isArray(row) || row.length !== 4) throw new TypeError('Invalid pair');
    const [left, right, id, outcome] = row;
    if (!validName(left) || !validName(right) || typeof id !== 'string' || !/^\d{1,12}-\d{1,12}$/.test(id)
      || !outcomes.has(outcome)) throw new TypeError('Invalid pair fields');
    const a = key(left), b = key(right);
    if (!a || !b || a === b) continue;
    if (!byCard.has(a)) byCard.set(a, []);
    byCard.get(a).push({ b, left, right, outcome, id });
  }
  return names => {
    const matches = [], seen = new Set();
    for (const name of names) {
      for (const { b, left, right, outcome, id } of byCard.get(name) ?? []) {
        if (!names.has(b)) continue;
        const pair = [name, b].sort().join('\n');
        if (seen.has(pair)) continue;
        seen.add(pair);
        matches.push({ cards: [left, right], outcome, id });
      }
    }
    const priority = [...outcomes.keys()];
    matches.sort((a, b) => priority.indexOf(a.outcome) - priority.indexOf(b.outcome) || a.id.localeCompare(b.id));
    return { asOf: source.asOf, total: matches.length, matches: matches.slice(0, 20) };
  };
}

export function referencePairs(source, names) {
  if (!source || typeof source !== 'object') return;
  if (!cache.has(source)) {
    try { cache.set(source, compileReferencePairs(source)); }
    catch { cache.set(source, null); }
  }
  return cache.get(source)?.(names);
}

export function appendReferencePairs(result, node, check) {
  if (!check) return;
  const panel = node('details');
  const link = node('a', 'Commander Spellbook');
  link.href = 'https://commanderspellbook.com/';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const source = node('p');
  source.append(link, node('span', ' · Local snapshot ' + check.asOf));
  panel.append(node('summary', 'Possible two-card interactions · ' + check.total), source,
    node('p', 'Names only. Check mana, card states and other requirements before assuming a combo works. A resource loop may not win the game.'),
    node('p', 'Partial coverage. No change to your estimates or matches.'));
  if (check.total > check.matches.length) panel.append(node('p', 'Showing the first 20, with possible wins first.'));
  for (const { cards, outcome, id } of check.matches) {
    panel.append(node('strong', cards.join(' + ')), node('p', outcomes.get(outcome) + ' · Reference ' + id));
  }
  result.append(panel);
}
