import { knownPunctuation } from './deck-punctuation.mjs?v=1';
import { normalizePrivateDeckList, privateDeckListBytes } from './community-private-deck-values.mjs?v=2';

// Only recognized metadata can be discarded. A custom category can describe
// another board or contain a private note, so require review of those rows.
const categories = new Set([
  'artifact', 'battle', 'creature', 'enchantment', 'instant', 'land', 'planeswalker', 'sorcery',
  'board wipe', 'burn', 'combo', 'counterspell', 'draw', 'finisher', 'lifegain', 'mill', 'protection',
  'ramp', 'recursion', 'removal', 'tutor', 'win condition',
]);
const decoration = /[()[\]{}*^#]/;
const otherBoard = /^(?:side\s*board|maybe(?:\s*board)?|considering|companion|tokens?|sb)\b/i;

function fail(line, message) {
  throw new Error('Check line ' + line + '. ' + message);
}

function card(line, index) {
  const match = /^([1-9]\d{0,2})x? (.+)$/i.exec(line);
  if (!match) fail(index, 'Use a quantity and name, or a Commander or Deck heading.');
  const quantity = Number(match[1]);
  const original = match[2];
  // Parse from the right. Every suffix needs a space and may appear once.
  let name = original.replace(/ \^Have,#[a-f0-9]{6}\^$/i, '');
  const tag = / \[([^[\]]+)\]$/.exec(name);
  let commander = false;
  if (tag) {
    const label = tag[1].toLowerCase();
    commander = label === 'commander' || label === 'commander{top}';
    if (!commander && !categories.has(label)) fail(index, 'Remove unsupported tags, notes or extra boards.');
    name = name.slice(0, tag.index);
  }
  name = name.replace(/ \*F\*$/, '').replace(/ \([a-z0-9]{2,8}\) \d{1,6}[a-z]?$/i, '');
  if (!knownPunctuation(name) && (decoration.test(name) || /[\p{L}\d]\.[\p{L}\d]|[:;|]|^[=+@-]| --| \/\/ notes?\b/iu.test(name) || otherBoard.test(name))) {
    fail(index, 'Remove notes or unsupported annotations. Use a set and collector number like (CMM) 410.');
  }
  return { text: quantity + ' ' + name, quantity, commander, annotated: name !== original };
}

export function parseDeckTextExport(input) {
  if (typeof input !== 'string' || input.length > privateDeckListBytes
    || new TextEncoder().encode(input).length > privateDeckListBytes) throw new Error('Use a text export up to 16 KB.');
  if (!decoration.test(input)) return null;
  const lines = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n');
  for (const [i, raw] of lines.entries()) {
    if (/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\uFFFD<>]|\/\/\S|:\/\//u.test(raw)) {
      fail(i + 1, 'Remove links or invalid characters.');
    }
    if (/^(?:notes?\b|\/\/)| -- | \/\/ notes?\b/i.test(raw.trim())) fail(i + 1, 'Remove comments and notes.');
    if (otherBoard.test(raw.trim())) fail(i + 1, 'Use only Commander and Deck sections.');
  }

  const commanders = [], deck = [];
  let heading, inSection = 0, cardCount = 0, annotatedRows = 0;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim().replace(/ +/g, ' ');
    if (!line) continue;
    if (/^(commander|deck):?$/i.test(line)) {
      const next = /^commander/i.test(line) ? 'Commander' : 'Deck';
      if (cardCount || heading) {
        if (next !== 'Deck' || heading !== 'Commander' || !inSection) fail(i + 1, 'Check the section order and empty sections.');
      }
      heading = next;
      inSection = 0;
      continue;
    }
    const row = card(line, i + 1);
    if (heading && row.commander) fail(i + 1, 'Use Commander tags or headings, without mixing them.');
    if (row.commander || heading === 'Commander') {
      if (row.quantity !== 1 || commanders.length >= 2) fail(i + 1, 'Use one or two single commanders and mark the Deck section.');
      commanders.push(row.text);
    } else deck.push(row.text);
    if (row.annotated) annotatedRows++;
    cardCount += row.quantity;
    inSection++;
  }
  if (!inSection) throw new Error('Add at least one card to each section.');
  const rows = [...(commanders.length ? ['Commander', ...commanders] : []),
    ...(deck.length && (commanders.length || heading) ? ['Deck'] : []), ...deck];
  return { text: normalizePrivateDeckList(rows.join('\n')), cardCount, annotatedRows };
}
