import { knownPunctuation } from './deck-punctuation.mjs?v=1';
import { normalizePrivateDeckList } from './community-private-deck-values.mjs?v=2';

export const deckCsvBytes = 128 * 1024;

function fail() {
  throw new Error('Check the CSV rows, quotes and column counts. Use Quantity and Name with optional Commander and Board.');
}

// Delimiters inside quotes belong to the field, including line breaks in
// discarded metadata. Never recover from a malformed row by skipping it.
function* records(input) {
  let row = [], field = '', quoted = false, endedQuote = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (input[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; endedQuote = true; }
    } else if (char === ',' || char === '\n') {
      row.push(field);
      field = '';
      endedQuote = false;
      if (char === '\n') { yield row; row = []; }
    } else if (endedQuote) fail();
    else if (char === '"') {
      if (field) fail();
      quoted = true;
    } else field += char;
  }
  if (quoted) fail();
  if (row.length || field || endedQuote) yield [...row, field];
}

const label = value => value.trim().toLowerCase().replace(/ +/g, ' ');
function columns(row) {
  if (!row || row.some(value => !value.trim() || value.includes('\n'))) fail();
  const headers = row.map(label);
  if (new Set(headers).size !== headers.length) fail();
  const fields = {};
  for (const [index, header] of headers.entries()) {
    let key;
    if (['quantity', 'count', 'qty'].includes(header)) key = 'quantity';
    else if (['name', 'card name'].includes(header)) key = 'name';
    else if (header === 'commander') key = 'commander';
    else if (['board', 'section'].includes(header)) key = 'board';
    else {
      // A second interpretation of card, count or section is not metadata.
      const compact = header.replace(/[ _-]/g, '');
      if (/board|section|commander|commandzone|categor|companion|considering|maindeck/.test(compact)
        || /^(deck|card|amount|copies|cardname|cardquantity|cardcount|cardqty)$/.test(compact)) fail();
      continue;
    }
    if (Object.hasOwn(fields, key)) fail();
    fields[key] = index;
  }
  if (fields.quantity === undefined || fields.name === undefined) fail();
  return fields;
}

function isCommander(row, fields) {
  let flag;
  if (fields.commander !== undefined) {
    const value = label(row[fields.commander]);
    if (['yes', 'true', '1'].includes(value)) flag = true;
    else if (['no', 'false', '0'].includes(value)) flag = false;
    else fail();
  }
  if (fields.board === undefined) return flag === true;
  const board = label(row[fields.board]);
  const commander = ['commander', 'command zone'].includes(board);
  if (!commander && !['main', 'mainboard', 'main board', 'deck'].includes(board)) fail();
  if (flag !== undefined && flag !== commander) fail();
  return commander;
}

export function parseDeckCsv(input) {
  if (typeof input !== 'string' || input.length > deckCsvBytes || new TextEncoder().encode(input).length > deckCsvBytes) {
    throw new Error('Choose a UTF-8 CSV file up to 128 KB.');
  }
  const csv = input.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029\uFFFD]/u.test(csv.replaceAll('\n', ''))) fail();
  const rows = records(csv), header = rows.next().value, fields = columns(header);
  const commanders = [], deck = [];
  let cardCount = 0;
  for (const row of rows) {
    if (row.length !== header.length || Object.values(fields).some(index => row[index].includes('\n'))) fail();
    const quantity = row[fields.quantity].trim(), name = row[fields.name].trim();
    if (!/^[1-9]\d{0,2}$/.test(quantity) || !name || !knownPunctuation(name) && /^[=+@-]|[\p{L}\d]\.[\p{L}\d]|\/\/\S/u.test(name)) fail();
    const group = isCommander(row, fields) ? commanders : deck;
    group.push(quantity + ' ' + name);
    cardCount += Number(quantity);
  }
  if (commanders.length) {
    commanders.unshift('Commander');
    if (deck.length) deck.unshift('Deck');
  }
  const text = normalizePrivateDeckList([...commanders, ...deck].join('\n'));
  return { text, cardCount, ignoredColumns: header.length - Object.keys(fields).length };
}
