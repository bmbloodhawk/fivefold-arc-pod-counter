import { isDeepStrictEqual } from 'node:util';

// Envelope mutations remain an UNUSED domain. The pure ordinary view also serves canonical legacy preparation.
// No authority, paid policy, setup hook, initialization or conversion is supplied here.
// All legacy raw writers/readers/null purgers must retire together BEFORE converting this path.
// Provisional engineering guards; no tier limit, truncation, eviction or marker expiry.
export const ACCOUNT_DECK_LIMITS = Object.freeze({ ids: 1024, bytes: 1024 * 1024, closureBytes: 128 * 1024 });
const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const invalid = () => error('INVALID_DECK_REQUEST', 'Use validated metadata, IDs and a captured revision.', 400);
const corrupt = () => error('INVALID_DECK_STATE', 'Saved deck state is invalid; no changes were made.', 503);
const limit = () => error('DECK_STORAGE_LIMIT', 'Deck storage guard reached; existing data was preserved.', 413);
const conversion = () => error('DECK_CONVERSION_REQUIRED', 'Legacy deck storage is read only until coordinated conversion.', 503);
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function id(value) {
  if (typeof value !== 'string' || !/^deck_[A-Za-z0-9-]{1,80}$/.test(value)) throw invalid();
  return value;
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}
export function accountDeckPath(accountId) {
  if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)) throw invalid();
  return `account-history/decks/${encodeURIComponent(accountId)}.json`;
}

// Inspect ALL descriptors before any spread, array iterator or JSON.stringify. Clone only JSON data;
// getters, symbols, sparse/extended arrays, functions/toJSON and cyclic/nonplain objects are rejected.
function detached(value, seen = new Set(), depth = 0) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (depth > 12 || !value || typeof value !== 'object' || seen.has(value)) throw invalid();
  const array = Array.isArray(value);
  if (array ? Object.getPrototypeOf(value) !== Array.prototype : !plain(value)) throw invalid();
  seen.add(value);
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== 'string' || !Object.hasOwn(descriptors[key], 'value')
    || (key !== 'length' || !array) && !descriptors[key].enumerable)) throw invalid();
  if (array && (keys.length !== value.length + 1 || keys.some(key => key !== 'length' && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)))) throw invalid();
  const result = array ? [] : {};
  for (const key of keys) {
    if (array && key === 'length') continue;
    Object.defineProperty(result, key, { value: detached(descriptors[key].value, seen, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  seen.delete(value);
  return result;
}
// Shared structural detachment only; business normalization stays with AccountHistory.
export const detachAccountDeckData = value => detached(value);

function fields(value, required, optional = []) {
  if (!plain(value) || required.some(key => !Object.hasOwn(value, key))
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) throw invalid();
}
function text(value, max) {
  // Validate stored invariants only. This store never normalizes/repairs business input.
  if (typeof value !== 'string' || !value || [...value].length > max || value !== value.normalize('NFC')
    || /[\p{Cc}\p{Cf}]|^\s|\s$|\s{2}|[^\S ]/u.test(value)) throw invalid();
}
function colors(value) {
  if (!Array.isArray(value) || value.some(color => !['W', 'U', 'B', 'R', 'G'].includes(color)) || new Set(value).size !== value.length) throw invalid();
}
const ROW_REQUIRED = ['deckId', 'commanderName', 'favorite', 'createdAt', 'updatedAt'];
const ROW_OPTIONAL = ['commanderNames', 'commanderColors', 'name', 'colors', 'notes', 'archived'];
function metadata(value, target, legacy = false) {
  fields(value, legacy ? ROW_REQUIRED.filter(key => key !== 'favorite') : ROW_REQUIRED,
    legacy ? [...ROW_OPTIONAL, 'favorite'] : ROW_OPTIONAL);
  if (value.deckId !== id(target)) throw invalid();
  const names = value.commanderNames;
  if (names !== undefined) {
    if (!Array.isArray(names) || names.length < 1 || names.length > 2) throw invalid();
    names.forEach(name => text(name, 120));
    if (value.commanderName !== names.join(' / ')) throw invalid();
  } else text(value.commanderName, 120); // Historical single-commander fallback; never split slash text.
  const count = names?.length ?? 1, paired = value.commanderColors;
  if (paired !== undefined) {
    if (!Array.isArray(paired) || paired.length > count || (!legacy && paired.length !== count)) throw invalid();
    paired.forEach(item => { if (!(legacy && item === null)) colors(item); });
  }
  if (value.colors !== undefined) colors(value.colors);
  for (const [key, max] of [['name', 120], ['notes', 500]]) if (value[key] !== undefined && value[key] !== null) text(value[key], max);
  for (const key of ['favorite', 'archived']) {
    // The existing writer permits null; RTDB omits it. Legacy reads preserve either shape.
    if (legacy && value[key] == null || key === 'archived' && value[key] === undefined) continue;
    if (typeof value[key] !== 'boolean') throw invalid();
  }
  revision(value.createdAt); revision(value.updatedAt);
  return value;
}
const encodedRows = decks => Object.fromEntries(Object.entries(decks).map(([key, item]) => [key, JSON.stringify(item)]));
function bounds(current) {
  // Reserve permanent marker capacity for EVERY admitted live ID. A closing body + marker is one ID.
  const union = [...new Set([...Object.keys(current.decks), ...Object.keys(current.closedDecks)])];
  if (union.length > ACCOUNT_DECK_LIMITS.ids
    || Buffer.byteLength(JSON.stringify(Object.fromEntries(union.map(key => [key, true]))), 'utf8') > ACCOUNT_DECK_LIMITS.closureBytes
    || Buffer.byteLength(JSON.stringify(encodedRows(current.decks)), 'utf8') > ACCOUNT_DECK_LIMITS.bytes) throw limit();
}
function decode(raw, accountId) {
  try {
    const value = raw === null ? null : detached(raw);
    if (value === null || plain(value) && !Object.hasOwn(value, 'schemaVersion')) {
      const decks = value ?? {};
      for (const [key, item] of Object.entries(decks)) metadata(item, id(key), true);
      return { format: 'legacy', schemaVersion: null, accountId, revision: null, closed: false, decks, closedDecks: {} };
    }
    fields(value, ['schemaVersion', 'accountId', 'revision', 'closed'], ['decks', 'closedDecks']);
    if (value.schemaVersion !== 1 || value.accountId !== accountId || typeof value.closed !== 'boolean') throw corrupt();
    revision(value.revision);
    const stored = value.decks ?? {}, closedDecks = value.closedDecks ?? {};
    if (!plain(stored) || !plain(closedDecks)) throw corrupt();
    const entries = Object.entries(stored);
    for (const [key, json] of entries) { id(key); if (typeof json !== 'string') throw corrupt(); }
    // detached() has validated all own data descriptors. Bound the ACTUAL stored strings
    // before parsing: legal JSON whitespace must not disappear from the storage budget.
    if (Buffer.byteLength(JSON.stringify(stored), 'utf8') > ACCOUNT_DECK_LIMITS.bytes) throw corrupt();
    const decks = Object.fromEntries(entries.map(([key, json]) => [key, metadata(detached(JSON.parse(json)), key)]));
    for (const [key, marker] of Object.entries(closedDecks)) if (id(key) && marker !== true) throw corrupt();
    const current = { format: 'envelope', schemaVersion: 1, accountId, revision: value.revision, closed: value.closed, decks, closedDecks };
    bounds(current); return current;
  } catch { throw corrupt(); }
}
function encoded(current) {
  bounds(current);
  return { schemaVersion: 1, accountId: current.accountId, revision: current.revision, closed: current.closed,
    decks: encodedRows(current.decks), closedDecks: { ...current.closedDecks } };
}
function visible(current) {
  return { ...current, decks: Object.fromEntries(Object.entries(current.decks).filter(([key]) => !current.closed && !Object.hasOwn(current.closedDecks, key))) };
}
// Pure ordinary view for both reads and synchronous native CAS callbacks. Never exposes closing bodies.
export function classifyAccountDeckRoot(raw, accountId) {
  accountDeckPath(accountId);
  return visible(decode(raw, accountId));
}
// Pure UNUSED v2 codec. Row tags choose validation only; they confer no origin/admission authority.
// Current decode/classifier/encoder/store stay v1-only until a separately coordinated adapter exists.
const stringifyDeckCodecRow = value => JSON.stringify(value, (_key, item) => Object.is(item, -0) ? JSON.rawJSON('-0') : item);
function encodeDeckCodecRow(target, value, rowType) {
  id(target);
  const body = metadata(detached(value), target, rowType === 'compatible');
  return stringifyDeckCodecRow({ rowType, metadata: body });
}
export const encodeNormalizedDeckRow = (target, value) => encodeDeckCodecRow(target, value, 'normalized');
export const encodeCompatibleDeckRow = (target, value) => encodeDeckCodecRow(target, value, 'compatible');

// Full private decode retains tagged closing bodies. Ordinary views must never drive serialization/ACKs.
function decodeDeckCodec(raw, accountId) {
  try {
    const value = raw === null ? null : detached(raw);
    if (!plain(value) || value.schemaVersion !== 2) {
      const current = decode(value, accountId);
      return { ...current, decks: Object.fromEntries(Object.entries(current.decks).map(([key, body]) =>
        [key, { rowType: current.format === 'legacy' ? 'compatible' : 'normalized', metadata: body }])) };
    }
    fields(value, ['schemaVersion', 'accountId', 'revision', 'closed'], ['decks', 'closedDecks']);
    if (value.accountId !== accountId || typeof value.closed !== 'boolean') throw corrupt();
    revision(value.revision);
    const stored = value.decks ?? {}, closedDecks = value.closedDecks ?? {};
    if (!plain(stored) || !plain(closedDecks)) throw corrupt();
    const entries = Object.entries(stored);
    for (const [key, json] of entries) { id(key); if (typeof json !== 'string') throw corrupt(); }
    for (const [key, marker] of Object.entries(closedDecks)) if (id(key) && marker !== true) throw corrupt();
    // Own descriptors above precede all measurement. Count actual wire whitespace BEFORE parsing.
    if (Buffer.byteLength(JSON.stringify(stored), 'utf8') > ACCOUNT_DECK_LIMITS.bytes) throw corrupt();
    const decks = Object.fromEntries(entries.map(([key, json]) => {
      const wrapper = detached(JSON.parse(json));
      fields(wrapper, ['rowType', 'metadata']);
      if (!['normalized', 'compatible'].includes(wrapper.rowType)) throw corrupt();
      metadata(wrapper.metadata, key, wrapper.rowType === 'compatible');
      return [key, wrapper];
    }));
    const current = { format: 'envelope', schemaVersion: 2, accountId, revision: value.revision, closed: value.closed, decks, closedDecks };
    bounds(current); return current;
  } catch { throw corrupt(); }
}
export function classifyDeckCodecRoot(raw, accountId) {
  accountDeckPath(accountId);
  const current = decodeDeckCodec(raw, accountId);
  // Literal internal metadata differs from H's immediate normalized DTO and native GET omission.
  // A future HTTP adapter must own that projection; this pure view never repairs stored metadata.
  return visible({ ...current, decks: Object.fromEntries(Object.entries(current.decks).map(([key, wrapper]) => [key, wrapper.metadata])) });
}
export function reencodeDeckEnvelopeV2(rawEnvelope, accountId) {
  accountDeckPath(accountId);
  const current = decodeDeckCodec(rawEnvelope, accountId);
  if (current.format !== 'envelope') throw corrupt(); // No initialization/conversion authority for legacy/null/{}.
  bounds(current);
  const decks = Object.fromEntries(Object.entries(current.decks).map(([key, wrapper]) => [key, stringifyDeckCodecRow(wrapper)]));
  // Includes wrapper/escaping and negative-zero bytes; no capacity increase, eviction or repair.
  if (Buffer.byteLength(JSON.stringify(decks), 'utf8') > ACCOUNT_DECK_LIMITS.bytes) throw limit();
  return { schemaVersion: 2, accountId: current.accountId, revision: current.revision, closed: current.closed,
    decks, closedDecks: { ...current.closedDecks } };
}
export function matchesDeckEnvelopeAck(expectedCandidate, result, accountId) {
  try {
    accountDeckPath(accountId);
    const expected = decodeDeckCodec(expectedCandidate, accountId);
    if (expected.format !== 'envelope') return false; // Undefined/uncomputed/legacy/null is never an envelope receipt.
    const acknowledged = decodeDeckCodec(result, accountId);
    return acknowledged.format === 'envelope' && isDeepStrictEqual(acknowledged, expected);
  } catch { return false; }
}

const closed = (current, target) => current.closed || Object.hasOwn(current.closedDecks, target);
const conflict = () => error('DECK_REVISION_CONFLICT', 'Decks changed; review the current revision.');
const notClosed = () => error('DECK_NOT_CLOSED', 'Only a permanently closed target can be purged.');

export class AccountDeckStore {
  constructor({ store }) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function') throw invalid();
    this.store = store;
  }
  async read(accountId) { return classifyAccountDeckRoot(await this.store.read(accountDeckPath(accountId)), accountId); }

  // TRUSTED INTERNAL closing-body access only. Ordinary reads hide terminal content immediately.
  async readClosingDeck(accountId, target) {
    const path = accountDeckPath(accountId); id(target);
    const current = decode(await this.store.read(path), accountId);
    if (!closed(current, target)) throw notClosed();
    return current.decks[target] ?? null;
  }

  async #update(accountId, change, terminal = false) {
    const path = accountDeckPath(accountId); let candidate;
    const result = await this.store.update(path, raw => {
      let current = decode(raw, accountId);
      if (current.format === 'legacy') {
        if (!terminal || Object.keys(current.decks).length) throw conversion();
        current = { format: 'envelope', schemaVersion: 1, accountId, revision: 0, closed: false, decks: {}, closedDecks: {} };
      }
      const changed = change(current);
      if (changed === false) { candidate = detached(current); return raw; }
      // Ordinary writes cannot advance at MAX_SAFE. Terminal cleanup saturates, never wraps;
      // native ETags still arbitrate physical writes, and all ordinary writers are then disabled.
      if (current.revision === Number.MAX_SAFE_INTEGER && !terminal) throw limit();
      if (current.revision < Number.MAX_SAFE_INTEGER) current.revision++;
      candidate = detached(current); return encoded(current);
    });
    // A successful native update returns its candidate. Injected/future adapters must prove the
    // complete exact candidate (semantic maps, ordered arrays, all bodies AND markers), not a revision.
    // An unknown/lost ACK propagates once; no read-back inference or automatic operation replay.
    let acknowledged;
    try { acknowledged = decode(result, accountId); } catch { /* unconfirmed below */ }
    if (!candidate || !isDeepStrictEqual(acknowledged, candidate)) {
      throw error('DECK_ACK_UNCONFIRMED', 'The deck operation was not confirmed. Reconcile the same captured target.', 503);
    }
    return visible(acknowledged);
  }
  async create(accountId, target, request) {
    accountDeckPath(accountId); id(target); const input = detached(request);
    fields(input, ['revision', 'metadata']); const expected = revision(input.revision);
    const body = metadata(input.metadata, target);
    return this.#update(accountId, current => {
      this.#editable(current, target, expected);
      if (Object.hasOwn(current.decks, target)) throw error('DECK_EXISTS', 'This deck already exists.');
      current.decks[target] = body;
    });
  }
  async patch(accountId, target, request) {
    accountDeckPath(accountId); id(target); const input = detached(request);
    fields(input, ['revision', 'changes']); const expected = revision(input.revision);
    fields(input.changes, [], [...ROW_OPTIONAL, 'commanderName', 'updatedAt', 'favorite']);
    if (!Object.keys(input.changes).length) throw invalid();
    return this.#update(accountId, current => {
      this.#editable(current, target, expected);
      if (!Object.hasOwn(current.decks, target)) throw error('DECK_MISSING', 'Choose an existing deck.', 404);
      current.decks[target] = metadata({ ...current.decks[target], ...input.changes }, target);
    });
  }
  #editable(current, target, expected) {
    if (current.closed) throw error('DECK_ACCOUNT_CLOSED', 'This account deck store is permanently closed.');
    if (Object.hasOwn(current.closedDecks, target)) throw error('DECK_CLOSED', 'This source deck is permanently closed.');
    if (current.revision !== expected) throw conflict();
  }

  // TRUSTED fixed-target terminal primitives; no browser/identity authority is conferred.
  // Admission and original account/deck binding MUST occur in a separate canonical intent owner.
  async closeDeck(accountId, target, expectedRevision) {
    accountDeckPath(accountId); id(target); if (expectedRevision !== undefined) revision(expectedRevision);
    return this.#update(accountId, current => {
      if (closed(current, target)) return false; // Already attained: never restore a purged body.
      if (Object.hasOwn(current.decks, target) && expectedRevision === undefined) throw invalid();
      if (expectedRevision !== undefined && current.revision !== expectedRevision) throw conflict();
      current.closedDecks[target] = true;
    }, true);
  }
  async purgeClosedDeck(accountId, target) {
    accountDeckPath(accountId); id(target);
    return this.#update(accountId, current => {
      if (!closed(current, target)) throw notClosed();
      if (!Object.hasOwn(current.decks, target)) return false;
      delete current.decks[target];
    }, true);
  }
  async closeAccount(accountId, expectedRevision) {
    accountDeckPath(accountId); if (expectedRevision !== undefined) revision(expectedRevision);
    return this.#update(accountId, current => {
      if (current.closed) return false;
      if (Object.keys(current.decks).length && expectedRevision === undefined) throw invalid();
      if (expectedRevision !== undefined && current.revision !== expectedRevision) throw conflict();
      current.closed = true;
    }, true);
  }
  async purgeClosedAccount(accountId) {
    return this.#update(accountId, current => {
      if (!current.closed) throw notClosed();
      if (!Object.keys(current.decks).length) return false;
      current.decks = {};
    }, true);
  }
}
