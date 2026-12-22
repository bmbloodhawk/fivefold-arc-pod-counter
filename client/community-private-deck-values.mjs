import { knownPunctuation } from './deck-punctuation.mjs?v=1';
// One format for the editor and the server. Never silently drop a sideboard,
// a private annotation, or an invalid card line and save the remaining rows.
export const privateDeckListBytes = 16_384;

export function normalizePrivateDeckList(input) {
  if (typeof input !== 'string' || input.length > privateDeckListBytes
    || new TextEncoder().encode(input).length > privateDeckListBytes) {
    throw new Error('Use a plain text list up to 16 KB.');
  }
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const rows = [];
  let section, inSection = 0, total = 0;
  for (const [index, raw] of lines.entries()) {
    const fail = () => { throw new Error('Check line ' + (index + 1) + '. Use a quantity and card name, for example 1 Sol Ring.'); };
    if (/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\uFFFD<>]/u.test(raw)) fail();
    const line = raw.trim().replace(/ +/g, ' ');
    if (!line) continue;
    if (rows.length === 500) throw new Error('Use at most 500 nonblank lines.');
    if (/^(commander|deck):?$/i.test(line)) {
      const next = /^commander/i.test(line) ? 'Commander' : 'Deck';
      if (rows.length && (next !== 'Deck' || section !== 'Commander' || !inSection)) fail();
      section = next;
      inSection = 0;
      rows.push(next);
      continue;
    }
    const entry = /^([1-9]\d{0,2})x? (.+)$/i.exec(line);
    if (!entry) fail();
    const [, amount, name] = entry;
    if (name.length > 160 || !/\p{L}/u.test(name) || name.includes(':') && !knownPunctuation(name)
      || /^\d+ |[#\[\]]|(?:^| )\/\/[^ ]/u.test(name)
      || /(?:www\.|moxfield\.com|archidekt\.com)/i.test(name)) fail();
    total += Number(amount);
    if (total > 1000) throw new Error('Use at most 1,000 cards.');
    rows.push(amount + ' ' + name);
    inSection++;
  }
  if (!inSection) throw new Error('Add at least one card to the list or section.');
  return rows.join('\n');
}
