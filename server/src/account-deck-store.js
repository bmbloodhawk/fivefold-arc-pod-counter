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
const decodedFlatColors = value => value === '' ? [] : value;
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
      for (const [key, item] of Object.entries(decks)) {
        // RTDB prunes empty arrays. Only raw flat storage uses this encoding;
        // ordinary deck DTOs and versioned JSON envelopes retain the array.
        if (plain(item) && Object.hasOwn(item, 'colors')) item.colors = decodedFlatColors(item.colors);
        metadata(item, id(key), true);
      }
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
export function encodeLegacyDeckRows(decks) {
  if (decks === null) return null;
  return Object.fromEntries(Object.entries(decks).map(([key, deck]) => [key,
    Array.isArray(deck.colors) && deck.colors.length === 0 ? { ...deck, colors: '' } : deck]));
}
// Pure v2 codec. Row tags choose validation only; they confer no origin/admission authority.
// The default reader and writer retain their v1 contract.
const stringifyDeckCodecRow = value => JSON.stringify(value, (_key, item) => Object.is(item, -0) ? JSON.rawJSON('-0') : item);
function encodeDeckCodecRow(target, value, rowType) {
  id(target);
  const body = metadata(detached(value), target, rowType === 'compatible');
  return stringifyDeckCodecRow({ rowType, metadata: body });
}
export const encodeNormalizedDeckRow = (target, value) => encodeDeckCodecRow(target, value, 'normalized');
export const encodeCompatibleDeckRow = (target, value) => encodeDeckCodecRow(target, value, 'compatible');

function parseV2DeckRow(json) {
  const wrapper = JSON.parse(json);
  fields(wrapper, ['rowType', 'metadata']);
  if (!['normalized', 'compatible'].includes(wrapper.rowType)) throw corrupt();
  return wrapper;
}

// The Deck field note picker only needs evidence for independently selectable
// facts. It shares the storage formats with the full deck codec while avoiding
// a dependency on private fields or on an optional fact passing validation.
export function decodeDeckNoteEvidence(raw, target, schemaVersion) {
  id(target);
  try {
    if (schemaVersion !== null && (![1, 2].includes(schemaVersion) || typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > ACCOUNT_DECK_LIMITS.bytes)) return null;
    const value = schemaVersion === 2 ? parseV2DeckRow(raw).metadata
      : schemaVersion === 1 ? JSON.parse(raw) : raw;
    if (!plain(value) || !Object.hasOwn(value, 'deckId')) return null;
    const read = key => {
      const own = Object.getOwnPropertyDescriptor(value, key);
      if (!own?.enumerable || !Object.hasOwn(own, 'value')) throw invalid();
      return detached(own.value);
    };
    if (read('deckId') !== target) return null;
    const archived = Object.hasOwn(value, 'archived') ? read('archived') : false;
    if (typeof archived !== 'boolean') return null;
    const evidence = { deckId: target, archived };
    for (const field of ['name', 'commanderName', 'commanderNames', 'colors', 'updatedAt']) {
      if (!Object.hasOwn(value, field)) continue;
      let saved;
      try { saved = read(field); } catch { saved = null; }
      evidence[field] = field === 'colors' && schemaVersion === null ? decodedFlatColors(saved) : saved;
    }
    return evidence;
  } catch { return null; }
}

// Full private decode retains tagged closing bodies. Ordinary views must never drive serialization/ACKs.
function decodeDeckCodec(raw, accountId) {
  try {
    const value = raw === null ? null : detached(raw);
    if (!plain(value) || value.schemaVersion !== 2) return decode(value, accountId);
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
      const wrapper = parseV2DeckRow(json);
      wrapper.metadata = metadata(detached(wrapper.metadata), key, wrapper.rowType === 'compatible');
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
  // The HTTP-facing reader owns that projection; this pure view retains literal metadata.
  return ordinaryState(current);
}
export function reencodeDeckEnvelopeV2(rawEnvelope, accountId) {
  accountDeckPath(accountId);
  const current = decodeDeckCodec(rawEnvelope, accountId);
  if (current.format !== 'envelope') throw corrupt(); // No initialization/conversion authority for legacy/null/{}.
  return serializeDeckState(current, 2);
}
function wireDeckRows(current, schemaVersion) {
  return Object.fromEntries(Object.entries(current.decks).map(([key, row]) => {
    const stored = current.schemaVersion === 1 && schemaVersion === 2 ? { rowType: 'normalized', metadata: row } : row;
    return [key, stringifyDeckCodecRow(stored)];
  }));
}
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
function serializeDeckState(current, schemaVersion) {
  bounds(current);
  const decks = wireDeckRows(current, schemaVersion);
  // Includes wrapper/escaping and negative-zero bytes; no capacity increase, eviction or repair.
  if (jsonBytes(decks) > ACCOUNT_DECK_LIMITS.bytes) throw limit();
  return { schemaVersion, accountId: current.accountId, revision: current.revision, closed: current.closed,
    decks, closedDecks: { ...current.closedDecks } };
}
function acknowledgedEnvelope(expectedCandidate, result, accountId) {
  try {
    accountDeckPath(accountId);
    const expected = decodeDeckCodec(expectedCandidate, accountId);
    if (expected.format !== 'envelope') return null;
    const acknowledged = decodeDeckCodec(result, accountId);
    if (isDeepStrictEqual(acknowledged, expected)) return acknowledged;
  } catch { /* Uncomputed, malformed or mismatched receipts cannot confirm an operation. */ }
  return null;
}

export function matchesDeckEnvelopeAck(expectedCandidate, result, accountId) {
  return acknowledgedEnvelope(expectedCandidate, result, accountId) !== null;
}

const closed = (current, target) => current.closed || Object.hasOwn(current.closedDecks, target);
const conflict = () => error('DECK_REVISION_CONFLICT', 'Decks changed; review the current revision.');
const notClosed = () => error('DECK_NOT_CLOSED', 'Only a permanently closed target can be purged.');

// The opt-in store keeps tagged v2 bodies private. Legacy and v1 rows are always flat.
const commitDeckChange = Symbol('commitDeckChange');
const storedBody = (current, key) => current.schemaVersion === 2 ? current.decks[key]?.metadata : current.decks[key];
const storedRow = (schemaVersion, body, rowType) => schemaVersion === 2 ? { rowType, metadata: body } : body;

function setStoredBody(current, key, body, rowType = 'normalized') {
  current.decks[key] = storedRow(current.schemaVersion, body, rowType);
}

// The default v1 writer treats both signs of zero as the same revision.
const sameNumericRevision = (stored, expected) => stored === expected;

function requireEditable(current, target, expected, sameRevision = Object.is) {
  if (current.closed) throw error('DECK_ACCOUNT_CLOSED', 'This account deck store is permanently closed.');
  if (Object.hasOwn(current.closedDecks, target)) throw error('DECK_CLOSED', 'This source deck is permanently closed.');
  if (!sameRevision(current.revision, expected)) throw conflict();
}

class AccountDeckOperations {
  constructor({ store }) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function') throw invalid();
    this.store = store;
  }
  async create(accountId, target, request) {
    accountDeckPath(accountId); id(target); const input = detached(request);
    fields(input, ['revision', 'metadata']); const expected = revision(input.revision);
    const body = metadata(input.metadata, target);
    return this[commitDeckChange](accountId, (current, sameRevision) => {
      requireEditable(current, target, expected, sameRevision);
      if (Object.hasOwn(current.decks, target)) throw error('DECK_EXISTS', 'This deck already exists.');
      setStoredBody(current, target, body);
    });
  }
  async patch(accountId, target, request) {
    accountDeckPath(accountId); id(target); const input = detached(request);
    fields(input, ['revision', 'changes']); const expected = revision(input.revision);
    fields(input.changes, [], [...ROW_OPTIONAL, 'commanderName', 'updatedAt', 'favorite']);
    if (!Object.keys(input.changes).length) throw invalid();
    return this[commitDeckChange](accountId, (current, sameRevision) => {
      requireEditable(current, target, expected, sameRevision);
      if (!Object.hasOwn(current.decks, target)) throw error('DECK_MISSING', 'Choose an existing deck.', 404);
      const body = metadata({ ...storedBody(current, target), ...input.changes }, target);
      setStoredBody(current, target, body, current.decks[target].rowType);
    });
  }
  // TRUSTED fixed-target terminal primitives; no browser/identity authority is conferred.
  // Admission and original account/deck binding MUST occur in a separate canonical intent owner.
  async closeDeck(accountId, target, expectedRevision) {
    accountDeckPath(accountId); id(target); if (expectedRevision !== undefined) revision(expectedRevision);
    return this[commitDeckChange](accountId, (current, sameRevision) => {
      if (closed(current, target)) return false; // Already attained: never restore a purged body.
      if (Object.hasOwn(current.decks, target) && expectedRevision === undefined) throw invalid();
      if (expectedRevision !== undefined && !sameRevision(current.revision, expectedRevision)) throw conflict();
      current.closedDecks[target] = true;
    }, true);
  }
  async purgeClosedDeck(accountId, target) {
    accountDeckPath(accountId); id(target);
    return this[commitDeckChange](accountId, current => {
      if (!closed(current, target)) throw notClosed();
      if (!Object.hasOwn(current.decks, target)) return false;
      delete current.decks[target];
    }, true);
  }
  async closeAccount(accountId, expectedRevision) {
    accountDeckPath(accountId); if (expectedRevision !== undefined) revision(expectedRevision);
    return this[commitDeckChange](accountId, (current, sameRevision) => {
      if (current.closed) return false;
      if (Object.keys(current.decks).length && expectedRevision === undefined) throw invalid();
      if (expectedRevision !== undefined && !sameRevision(current.revision, expectedRevision)) throw conflict();
      current.closed = true;
    }, true);
  }
  async purgeClosedAccount(accountId) {
    return this[commitDeckChange](accountId, current => {
      if (!current.closed) throw notClosed();
      if (!Object.keys(current.decks).length) return false;
      current.decks = {};
    }, true);
  }
}

export class AccountDeckStore extends AccountDeckOperations {
  async read(accountId) { return classifyAccountDeckRoot(await this.store.read(accountDeckPath(accountId)), accountId); }

  // TRUSTED INTERNAL closing-body access only. Ordinary reads hide terminal content immediately.
  async readClosingDeck(accountId, target) {
    const path = accountDeckPath(accountId); id(target);
    const current = decode(await this.store.read(path), accountId);
    if (!closed(current, target)) throw notClosed();
    return current.decks[target] ?? null;
  }

  async [commitDeckChange](accountId, change, terminal = false) {
    const path = accountDeckPath(accountId); let candidate;
    const result = await this.store.update(path, raw => {
      let current = decode(raw, accountId);
      if (current.format === 'legacy') {
        if (!terminal || Object.keys(current.decks).length) throw conversion();
        current = { format: 'envelope', schemaVersion: 1, accountId, revision: 0, closed: false, decks: {}, closedDecks: {} };
      }
      const changed = change(current, sameNumericRevision);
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
}

function ordinaryState(state) {
  const result = visible(state);
  if (state.schemaVersion === 2) {
    result.decks = Object.fromEntries(Object.entries(result.decks).map(([key, wrapper]) => [key, wrapper.metadata]));
  }
  return result;
}

function storedProfile(state, target) {
  if (!Object.hasOwn(state.decks, target)) return null;
  if (state.schemaVersion === 2) return state.decks[target].rowType;
  return state.format === 'legacy' ? 'compatible' : 'normalized';
}

function historyProfile(schemaVersion, originalTag, body, target) {
  // Both grammars share the same identity, timestamps and commander validation.
  metadata(body, target, true);
  if (schemaVersion === 2 && originalTag === 'compatible') return 'compatible';
  try { metadata(body, target); }
  catch (failure) {
    if (failure.code !== 'INVALID_DECK_REQUEST') throw failure;
    if (schemaVersion === 1) throw conversion();
    return 'compatible';
  }
  return 'normalized';
}

// Server composition selects this store explicitly. It cannot create envelopes from raw or absent roots.
export class VersionedAccountDeckStore extends AccountDeckOperations {
  async read(accountId) {
    return classifyDeckCodecRoot(await this.store.read(accountDeckPath(accountId)), accountId);
  }

  async capture(accountId, target) {
    id(target);
    const raw = await this.store.read(accountDeckPath(accountId));
    const state = decodeDeckCodec(raw, accountId);
    const view = ordinaryState(state);
    const rowType = Object.hasOwn(view.decks, target) ? storedProfile(state, target) : null;
    const capture = { ...view, target, rowType };
    if (state.format === 'envelope' && rowType !== null) {
      // PATCH replaces one value. All keys, hidden rows and reserved markers keep their space.
      const rows = wireDeckRows(state, state.schemaVersion);
      capture.patchRowBytes = ACCOUNT_DECK_LIMITS.bytes - jsonBytes(rows) + jsonBytes(rows[target]);
    }
    return capture;
  }

  async readClosingDeck(accountId, target) {
    id(target);
    const state = decodeDeckCodec(await this.store.read(accountDeckPath(accountId)), accountId);
    if (state.format !== 'envelope') throw conversion();
    if (!closed(state, target)) throw notClosed();
    return storedBody(state, target) ?? null;
  }

  async [commitDeckChange](accountId, change, terminal = false, expectedVersion) {
    const path = accountDeckPath(accountId);
    let expected, original;
    const result = await this.store.update(path, raw => {
      expected = undefined;
      const state = decodeDeckCodec(raw, accountId);
      // A native retry after 412 cannot cross a format/revision or silently refresh the original state.
      if ((expectedVersion !== undefined && expectedVersion !== state.schemaVersion)
          || (original && !isDeepStrictEqual(original, state))) throw conflict();
      if (state.format !== 'envelope') throw conversion();
      original ??= detached(state);
      if (change(state, Object.is) === false) {
        expected = detached(raw);
        return raw;
      }
      if (state.revision < Number.MAX_SAFE_INTEGER) state.revision++;
      else if (!terminal) throw limit();
      const candidate = serializeDeckState(state, state.schemaVersion);
      expected = detached(candidate);
      return candidate;
    });
    const acknowledged = acknowledgedEnvelope(expected, result, accountId);
    if (!acknowledged) {
      throw error('DECK_ACK_UNCONFIRMED', 'Deck storage did not confirm the captured operation.', 503);
    }
    return ordinaryState(acknowledged);
  }

  validateHistoryPatch(capture, target, value) {
    const captured = detached(capture), body = detached(value);
    id(target);
    if (captured.target !== target || captured.format !== 'envelope' || ![1, 2].includes(captured.schemaVersion)) throw invalid();
    requireEditable(captured, target, captured.revision);
    if (!Object.hasOwn(captured.decks, target)) throw error('DECK_MISSING', 'Choose an existing deck.', 404);
    if (!Object.is(captured.decks[target].createdAt, body.createdAt)) throw invalid();
    const tag = historyProfile(captured.schemaVersion, captured.rowType, body, target);
    if (revision(captured.revision) === Number.MAX_SAFE_INTEGER) throw limit();
    const wireRow = stringifyDeckCodecRow(storedRow(captured.schemaVersion, body, tag));
    if (!Number.isSafeInteger(captured.patchRowBytes)) throw invalid();
    if (jsonBytes(wireRow) > captured.patchRowBytes) throw limit();
  }

  async createFromHistory(accountId, target, capture, body) {
    return this.#saveHistory(accountId, target, capture, body, true);
  }

  async patchFromHistory(accountId, target, capture, body) {
    return this.#saveHistory(accountId, target, capture, body, false);
  }

  #saveHistory(accountId, target, capture, value, creating) {
    accountDeckPath(accountId); id(target);
    const captured = detached(capture), body = detached(value);
    if (captured.accountId !== accountId || captured.target !== target || captured.format !== 'envelope'
        || ![1, 2].includes(captured.schemaVersion)) throw invalid();
    revision(captured.revision);
    requireEditable(captured, target, captured.revision);
    if (creating) {
      metadata(body, target);
      if (Object.hasOwn(captured.decks, target)) throw conflict();
    } else {
      if (!Object.hasOwn(captured.decks, target)) throw conflict();
      if (!Object.is(captured.decks[target].createdAt, body.createdAt)) throw invalid();
    }
    const tag = creating ? 'normalized' : historyProfile(captured.schemaVersion, captured.rowType, body, target);
    return this[commitDeckChange](accountId, current => {
      requireEditable(current, target, captured.revision);
      if (storedProfile(current, target) !== captured.rowType
          || !isDeepStrictEqual(storedBody(current, target), captured.decks[target])) {
        throw conflict();
      }
      setStoredBody(current, target, body, tag);
    }, false, captured.schemaVersion);
  }
}
