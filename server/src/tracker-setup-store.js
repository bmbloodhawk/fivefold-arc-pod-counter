import { normalizeTrackerProfile } from './tracker-profile.js';

// Unexposed domain only: no account lookup, billing, HTTP, canonical lifecycle wiring or runtime admission.
// These are provisional measurement guards, never advertised tier limits or eviction policies.
export const TRACKER_SETUP_LIMITS = Object.freeze({ profiles: 100, bytes: 1024 * 1024, closedDecks: 1024, closureBytes: 128 * 1024 });
const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const invalid = () => error('INVALID_TRACKER_REQUEST', 'Use a valid setup request and revision.', 400);
const corrupt = () => error('INVALID_TRACKER_STATE', 'Saved setup state is invalid; no changes were made.', 503);
const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function keys(value, required, optional = []) {
  if (!plain(value) || required.some(key => !Object.hasOwn(value, key))
    || Reflect.ownKeys(value).some(key => ![...required, ...optional].includes(key)
      || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))) throw invalid();
}
function deckId(value) {
  if (typeof value !== 'string' || !/^deck_[A-Za-z0-9-]{1,80}$/.test(value)) throw invalid();
  return value;
}
function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}
export function trackerSetupPath(accountId) {
  if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)) throw invalid();
  return `account-history/tracker-setups/${accountId}.json`;
}
function withinBounds(raw) {
  // Content and permanent marker bytes have separate measured reserves. No marker eviction.
  return Buffer.byteLength(JSON.stringify({ ...raw, closedDecks: {} }), 'utf8') <= TRACKER_SETUP_LIMITS.bytes
    && Buffer.byteLength(JSON.stringify(raw.closedDecks ?? {}), 'utf8') <= TRACKER_SETUP_LIMITS.closureBytes;
}
function state(raw, accountId) {
  if (raw == null) return { schemaVersion: 1, accountId, revision: 0, closed: false, freeDeckId: null, profiles: {}, closedDecks: {}, erased: false };
  try {
    keys(raw, ['schemaVersion', 'accountId', 'revision', 'closed'], ['freeDeckId', 'profiles', 'closedDecks', 'erased']);
    if (raw.schemaVersion !== 1 || raw.accountId !== accountId || typeof raw.closed !== 'boolean') throw corrupt();
    revision(raw.revision);
    const markerMap = raw.closedDecks ?? {};
    if (!plain(markerMap) || Reflect.ownKeys(markerMap).length > TRACKER_SETUP_LIMITS.closedDecks) throw corrupt();
    const closedDecks = Object.fromEntries(Reflect.ownKeys(markerMap).map(id => {
      deckId(id);
      const entry = Object.getOwnPropertyDescriptor(markerMap, id);
      if (!Object.hasOwn(entry, 'value') || entry.value !== true) throw corrupt();
      return [id, true];
    }));
    const erased = Object.hasOwn(raw, 'erased') ? raw.erased : false;
    if (typeof erased !== 'boolean') throw corrupt();
    const stored = raw.profiles ?? {};
    if (!plain(stored) || Reflect.ownKeys(stored).length > TRACKER_SETUP_LIMITS.profiles) throw corrupt();
    // Validate every own data descriptor before JSON measurement can encounter getters/toJSON.
    const entries = Reflect.ownKeys(stored).map(id => {
      deckId(id);
      const value = Object.getOwnPropertyDescriptor(stored, id);
      if (!Object.hasOwn(value, 'value') || typeof value.value !== 'string') throw corrupt();
      return [id, value.value];
    });
    if (!withinBounds(raw)) throw corrupt();
    const profiles = Object.fromEntries(entries.map(([id, text]) => {
      const definition = normalizeTrackerProfile(JSON.parse(text));
      if (JSON.stringify(definition) !== text) throw corrupt();
      return [id, definition];
    }));
    const selected = raw.freeDeckId ?? null;
    if (selected !== null && (!Object.hasOwn(profiles, deckId(selected)))) throw corrupt();
    if (Object.keys(profiles).some(id => Object.hasOwn(closedDecks, id))
      || erased && (!raw.closed || selected !== null || Object.keys(profiles).length)) throw corrupt();
    return { schemaVersion: 1, accountId, revision: raw.revision, closed: raw.closed, freeDeckId: selected, profiles, closedDecks, erased };
  } catch { throw corrupt(); }
}
function encoded(current) {
  // JSON strings prevent RTDB empty/null/numeric-key rewriting inside definitions.
  const result = { ...current, profiles: Object.fromEntries(Object.entries(current.profiles)
    .map(([id, definition]) => [id, JSON.stringify(definition)])) };
  if (Object.keys(result.profiles).length > TRACKER_SETUP_LIMITS.profiles
    || Object.keys(result.profiles).length + Object.keys(result.closedDecks).length > TRACKER_SETUP_LIMITS.closedDecks
    || !withinBounds(result)) {
    throw error('TRACKER_STORAGE_LIMIT', 'Setup storage guard reached; existing data was preserved.', 413);
  }
  return result;
}

export class TrackerSetupStore {
  constructor({ store, authorize, eligibility = async () => null, coordinateSelection = () => undefined, now = Date.now }) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function' || typeof authorize !== 'function'
      || typeof eligibility !== 'function' || typeof coordinateSelection !== 'function' || typeof now !== 'function') throw invalid();
    this.store = store; this.authorize = authorize; this.eligibility = eligibility;
    this.coordinateSelection = coordinateSelection; this.now = now;
  }

  async read(accountId) {
    const path = trackerSetupPath(accountId);
    if (await this.authorize(accountId, null, 'read') !== true) throw error('TRACKER_OWNER_REQUIRED', 'Owned setup access is required.', 403);
    return state(await this.store.read(path), accountId);
  }

  // authorize is an injected existing-account/deck authority seam, not a new account boundary.
  // It cannot fence deletion in another root; lifecycle wiring must precede exposure.
  async #change(accountId, expectedRevision, decks, action, edit, needsEligibility = false) {
    const path = trackerSetupPath(accountId); revision(expectedRevision); decks.forEach(deckId);
    for (const id of decks.length ? decks : [null]) {
      if (await this.authorize(accountId, id, action) !== true) throw error('TRACKER_OWNER_REQUIRED', 'Owned setup access is required.', 403);
    }
    const grant = needsEligibility ? await this.eligibility(accountId) : null;
    const paidThrough = grant?.paidThrough; // Snapshot the trusted primitive before conditional retries.
    const result = await this.store.update(path, raw => {
      const current = state(raw, accountId);
      if (current.closed) throw error('TRACKER_STORE_CLOSED', 'This setup store is closed.');
      if (decks.some(id => Object.hasOwn(current.closedDecks, id))) throw error('TRACKER_DECK_CLOSED', 'This setup source is permanently closed.');
      if (current.revision !== expectedRevision) throw error('TRACKER_REVISION_CONFLICT', 'Saved setups changed; review the current revision.');
      if (current.revision === Number.MAX_SAFE_INTEGER) throw error('TRACKER_STORAGE_LIMIT', 'Setup revision guard reached.', 413);
      const clock = this.now();
      const paid = Number.isSafeInteger(clock) && Number.isSafeInteger(paidThrough) && paidThrough > clock;
      if (edit(current, paid) === false) return raw;
      current.revision += 1;
      return encoded(current);
    });
    // No auto replay on an unknown PUT acknowledgement. A read is observation, not an operation receipt.
    return state(result, accountId);
  }

  #pointer(current, target, action) {
    if (current.freeDeckId === target) return false;
    const context = Object.freeze({ accountId: current.accountId, revision: current.revision, action,
      fromDeckId: current.freeDeckId, toDeckId: target });
    // Synchronous, side-effect-free fixture decision, reevaluated inside each CAS callback.
    // This is NOT a transaction with a runtime root. Real admission/movement requires later coordination.
    const decision = this.coordinateSelection(context);
    if (decision !== true) throw error(decision === false ? 'TRACKER_SELECTION_DENIED' : 'TRACKER_COORDINATION_UNKNOWN',
      'Free setup selection was not confirmed; existing data was preserved.');
    current.freeDeckId = target;
    return true;
  }

  async save(accountId, target, request) {
    keys(request, ['revision', 'definition']);
    const expected = revision(request.revision); deckId(target);
    const definition = normalizeTrackerProfile(request.definition); // Detach before ANY awaited authority/policy I/O.
    return this.#change(accountId, expected, [target], 'save', (current, paid) => {
      const ids = Object.keys(current.profiles);
      const free = current.freeDeckId === target || (current.freeDeckId === null
        && (ids.length === 0 || (ids.length === 1 && Object.hasOwn(current.profiles, target))));
      if (!paid && !free) throw error('TRACKER_PLUS_REQUIRED', 'Another independent saved setup requires trusted Plus eligibility.', 403);
      current.profiles[target] = definition;
      // Definition saves, including first creation, NEVER select or promote a Free profile.
    }, true);
  }

  async select(accountId, target, expected) {
    return this.#change(accountId, expected, [target], 'select', current => {
      if (!Object.hasOwn(current.profiles, target)) throw error('TRACKER_SETUP_MISSING', 'Choose an existing owned setup.', 404);
      return this.#pointer(current, target, 'select');
    });
  }

  async move(accountId, source, target, expected) {
    return this.#change(accountId, expected, [source, target], 'move', current => {
      if (current.freeDeckId !== source || !Object.hasOwn(current.profiles, source)) throw error('TRACKER_SETUP_MISSING', 'Choose the selected Free setup.', 404);
      if (Object.hasOwn(current.profiles, target)) throw error('TRACKER_TARGET_EXISTS', 'The destination already has a saved setup.');
      this.#pointer(current, target, 'move');
      current.profiles[target] = current.profiles[source]; delete current.profiles[source];
    });
  }

  async remove(accountId, target, expected) {
    return this.#change(accountId, expected, [target], 'remove', current => {
      if (!Object.hasOwn(current.profiles, target)) throw error('TRACKER_SETUP_MISSING', 'Choose an existing owned setup.', 404);
      if (current.freeDeckId === target) this.#pointer(current, null, 'remove');
      delete current.profiles[target]; // No promotion, eviction or revision reset when the root becomes empty.
    });
  }

  // Trusted fixed-target lifecycle primitives only; normal owner APIs must not expose these.
  // No account/paid/selection lookup: canonical identities may already be gone during cleanup.
  async #erase(accountId, source) {
    const path = trackerSetupPath(accountId);
    if (source !== null) deckId(source);
    const result = await this.store.update(path, raw => {
      const current = state(raw, accountId);
      if (current.erased || source !== null && Object.hasOwn(current.closedDecks, source)) return raw;
      if (source === null) {
        current.closed = true; current.erased = true;
        current.profiles = {}; current.freeDeckId = null;
      } else {
        current.closedDecks[source] = true;
        delete current.profiles[source];
        if (current.freeDeckId === source) current.freeDeckId = null;
      }
      // At the revision guard ordinary mutations are disabled; terminal cleanup may still fence/purge.
      // Never wrap or reset this revision. Repeated terminal state is a no-op.
      if (current.revision < Number.MAX_SAFE_INTEGER) current.revision += 1;
      return encoded(current);
    });
    const acknowledged = state(result, accountId);
    const terminal = source === null
      ? acknowledged.closed && acknowledged.erased && acknowledged.freeDeckId === null && Object.keys(acknowledged.profiles).length === 0
      : acknowledged.erased || Object.hasOwn(acknowledged.closedDecks, source)
        && !Object.hasOwn(acknowledged.profiles, source) && acknowledged.freeDeckId !== source;
    if (!terminal) throw error('TRACKER_ERASURE_UNCONFIRMED', 'The erasure outcome was not confirmed. Reconcile the same captured target.', 503);
    return acknowledged;
  }

  async eraseAccount(accountId) { return this.#erase(accountId, null); }
  async eraseDeck(accountId, source) { deckId(source); return this.#erase(accountId, source); }

  async close(accountId, expected) {
    // Internal write fence only, NOT account erasure: acknowledged raw data/pointer remain for later lifecycle work.
    return this.#change(accountId, expected, [], 'close', current => { current.closed = true; });
  }
}