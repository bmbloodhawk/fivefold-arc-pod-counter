const account = id => typeof id === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(id);
const keyFor = id => 'fivefold-arc:deck-review-receipts:v1:' + id;
const version = n => Number.isSafeInteger(n) && n >= 0;
const sizeAllowed = n => version(n) && n <= 6;
const exact = (row, keys) => row && typeof row === 'object' && !Array.isArray(row)
  && Reflect.ownKeys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
const valid = ({ deckId, updatedAt, listRevision }) => typeof deckId === 'string'
  && /^deck_[A-Za-z0-9-]{1,80}$/.test(deckId) && version(updatedAt) && version(listRevision);
const source = row => exact(row, ['deckId', 'updatedAt', 'listRevision']) && valid(row);
function copySlots(sources) {
  if (!Array.isArray(sources) || !sizeAllowed(sources.length)) return null;
  const rows = [];
  for (let i = 0; i < sources.length; i++) {
    if (!Object.hasOwn(sources, i)) return null;
    const row = sources[i];
    if (row === null) { rows.push(null); continue; }
    if (!exact(row, ['deckId', 'updatedAt', 'listRevision'])) return null;
    const copy = { deckId: row.deckId, updatedAt: row.updatedAt, listRevision: row.listRevision };
    if (!valid(copy)) return null;
    rows.push(copy);
  }
  return rows;
}

export function clearDeckReviewReceipts(accountId, win = window) {
  if (!account(accountId)) return false;
  try { win.localStorage.removeItem(keyFor(accountId)); return true; }
  catch { return false; }
}

// A receipt identifies the exact version copied for each slot. It is never
// a source for publishing or for reconstructing a private deck.
export function createDeckReviewReceipts({ accountId, decks, isCurrent }, win = window) {
  if (!account(accountId) || !Array.isArray(decks) || typeof isCurrent !== 'function' || !isCurrent()) {
    throw new TypeError('Open My Decks with the current account.');
  }
  const key = keyFor(accountId), active = new Map();
  for (const { deckId, archived, updatedAt, listRevision = 0 } of decks) {
    if (!archived && valid({ deckId, updatedAt, listRevision })) active.set(deckId, { updatedAt, listRevision });
  }

  function read(revision, size) {
    if (!sizeAllowed(size)) return [];
    const empty = Array(size).fill(null);
    if (!version(revision) || !revision || !size || !isCurrent()) return empty;
    try {
      const saved = JSON.parse(win.localStorage.getItem(key));
      if (exact(saved, ['revision', 'sources']) && saved.revision === revision
        && saved.sources?.length === size && isCurrent()) return copySlots(saved.sources) ?? empty;
    } catch { /* Missing or unreadable receipts cannot establish provenance. */ }
    return empty;
  }

  function write(revision, sources) {
    if (!version(revision) || !revision || !isCurrent()) return false;
    try {
      const rows = copySlots(sources);
      if (!rows || !isCurrent()) return false;
      const storage = win.localStorage, raw = storage.getItem(key);
      const previous = raw == null ? null : JSON.parse(raw);
      if (previous?.revision > revision || !isCurrent()) return false;
      // Fence delayed saves after opting out. Never create a key for someone
      // who has not opted in on this device.
      const clear = rows.every(row => row === null);
      if (clear && raw == null) return true;
      storage.setItem(key, JSON.stringify({ revision, sources: clear ? [] : rows }));
      return true;
    } catch { return false; }
  }

  function status(row) {
    if (!isCurrent() || !source(row)) return 'missing';
    const deck = active.get(row.deckId);
    if (!deck) return 'missing';
    return row.updatedAt === deck.updatedAt && row.listRevision === deck.listRevision ? 'current' : 'changed';
  }
  return { read, write, status };
}
