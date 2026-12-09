export const DECK_NOTE_FIELDS = Object.freeze(['deckName', 'commanderName', 'colors']);
const colorOrder = ['W', 'U', 'B', 'R', 'G'];
const colorNames = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
export function deckNoteFactLabel(field, value) {
  if (field === 'colors') return ['Colors', value.length ? value.map(color => colorNames[color]).join(', ') : 'Colorless'];
  return [field === 'deckName' ? 'Deck name' : 'Commander(s)', value];
}
const belongs = (value, key) => Object.hasOwn(value, key);
const record = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => record(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && belongs(descriptor, 'value');
});
const dense = (value, max) => Array.isArray(value) && value.length <= max
  && Reflect.ownKeys(value).length === value.length + 1
  && Array.from({ length: value.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    return descriptor?.enumerable && belongs(descriptor, 'value');
  }).every(Boolean);
const invalid = () => Object.assign(new TypeError('Choose a saved deck and its available facts.'), { code: 'DECK_NOTE_INPUT', status: 400 });
export const deckNoteId = value => typeof value === 'string' && /^deck_[A-Za-z0-9-]{1,80}$/.test(value);
const revision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validDate = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;

function literal(value, limit) {
  return typeof value === 'string' && value.length <= limit * 2 && value.trim().length > 0
    && [...value].length <= limit && !/[\p{Cc}\p{Cf}]/u.test(value);
}
export function deckNoteFact(field, value) {
  if (!DECK_NOTE_FIELDS.includes(field)) return null;
  if (field !== 'colors') return literal(value, field === 'deckName' ? 120 : 243) ? value : null;
  if (!dense(value, colorOrder.length) || new Set(value).size !== value.length || !value.every(color => colorOrder.includes(color))) return null;
  return colorOrder.filter(color => value.includes(color));
}

export function captureDeckNoteFacts(value, required = Object.keys(value ?? {})) {
  if (!required.length || !exact(value, required) || !required.every(field => DECK_NOTE_FIELDS.includes(field))) throw invalid();
  const facts = {};
  for (const field of DECK_NOTE_FIELDS.filter(field => required.includes(field))) {
    const saved = deckNoteFact(field, value[field]);
    if (saved === null) throw invalid();
    facts[field] = saved;
  }
  return facts;
}

export function captureDeckNoteIntent(value) {
  if (exact(value, ['kind']) && value.kind === 'deck-field-note') return { kind: value.kind };
  if (!exact(value, ['kind', 'selection']) || value.kind !== 'deck-field-note') throw invalid();
  const input = value.selection;
  if (!exact(input, ['deckId', 'fields', 'revision']) || !deckNoteId(input.deckId) || !revision(input.revision)
    || !dense(input.fields, DECK_NOTE_FIELDS.length) || !input.fields.length || new Set(input.fields).size !== input.fields.length
    || !input.fields.every(field => DECK_NOTE_FIELDS.includes(field))) throw invalid();
  const fields = DECK_NOTE_FIELDS.filter(field => input.fields.includes(field));
  return { kind: value.kind, selection: { deckId: input.deckId, fields, revision: input.revision } };
}

export function captureDeckNoteSnapshot(value, required) {
  if (!exact(value, ['kind', 'schemaVersion', 'facts']) || value.kind !== 'saved-deck' || value.schemaVersion !== 1) throw invalid();
  return { kind: value.kind, schemaVersion: 1, facts: captureDeckNoteFacts(value.facts, required) };
}

export function capturePublicDeckNote(value) {
  if (exact(value, ['kind']) && value.kind === 'deck-field-note') return { kind: value.kind };
  if (!exact(value, ['kind', 'attachment']) || value.kind !== 'deck-field-note') throw invalid();
  return { kind: value.kind, attachment: captureDeckNoteSnapshot(value.attachment) };
}

const token = value => typeof value === 'string' && value.length <= 2304 && /^dn1\.[A-Za-z0-9_-]+$/.test(value);
const storageKey = key => typeof key === 'string' && key > 'deck_' && new TextEncoder().encode(key).length <= 768
  && !/[.#$\[\]/\u0000-\u001f\u007f]/u.test(key);
export function deckNoteCursor(targetAccountId, key) {
  const bytes = new TextEncoder().encode(JSON.stringify({ targetAccountId, key }));
  return 'dn1.' + btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}
export function deckNoteCursorKey(cursor, targetAccountId) {
  if (cursor === null) return null;
  if (!token(cursor)) throw invalid();
  let decoded;
  try {
    const binary = atob(cursor.slice(4).replace(/-/g, '+').replace(/_/g, '/'));
    decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, char => char.charCodeAt(0))));
  } catch { throw invalid(); }
  if (!exact(decoded, ['targetAccountId', 'key']) || decoded.targetAccountId !== targetAccountId || !storageKey(decoded.key)
    || deckNoteCursor(targetAccountId, decoded.key) !== cursor) throw invalid();
  return decoded.key;
}

export function captureDeckNotePage(input = {}) {
  if (!record(input) || !exact(input, Reflect.ownKeys(input)) || Reflect.ownKeys(input).some(key => !['limit', 'cursor'].includes(key))) throw invalid();
  const { limit = 20, cursor = null } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || cursor !== null && !token(cursor)) throw invalid();
  return { limit, cursor };
}

export function validateDeckNotePage(value, { targetAccountId, podId, limit, cursor }) {
  const data = value?.data;
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== targetAccountId
    || !exact(data, ['schemaVersion', 'podId', 'items', 'nextCursor']) || data.schemaVersion !== 1 || data.podId !== podId
    || !dense(data.items, limit)) throw invalid();
  const before = deckNoteCursorKey(cursor, targetAccountId), after = deckNoteCursorKey(data.nextCursor, targetAccountId);
  if (after !== null && before !== null && after <= before) throw invalid();
  let previous = before;
  const items = data.items.map(item => {
    if (!exact(item, ['deckId', 'updatedAt', 'archived', 'revision', 'facts']) || !deckNoteId(item.deckId)
      || item.updatedAt !== null && !validDate(item.updatedAt) || typeof item.archived !== 'boolean' || !revision(item.revision)
      || previous !== null && item.deckId <= previous || after !== null && item.deckId > after) throw invalid();
    previous = item.deckId;
    return { ...item, facts: captureDeckNoteFacts(item.facts) };
  });
  return { targetAccountId, data: { schemaVersion: 1, podId, items, nextCursor: data.nextCursor } };
}
