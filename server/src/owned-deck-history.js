import { accountDeckPath, decodeDeckNoteEvidence } from './account-deck-store.js';
import { deckNoteId } from '../../client/deck-field-note-values.mjs';

const unavailable = () => new Error('Bounded owned deck storage is unavailable.');
const leaf = (root, key) => root + '/' + key + '.json';

// Reads the existing envelope header by leaf. A legacy collection has no header.
// Comparing both observations hides closures/conversions during an awaited read.
async function header(store, root, accountId) {
  const schemaVersion = await store.read(leaf(root, 'schemaVersion'));
  if (schemaVersion === null) return null;
  if (![1, 2].includes(schemaVersion)) throw unavailable();
  const [owner, revision, closed] = await Promise.all(['accountId', 'revision', 'closed'].map(key => store.read(leaf(root, key))));
  if (owner !== accountId || !Number.isSafeInteger(revision) || revision < 0 || typeof closed !== 'boolean') throw unavailable();
  return { schemaVersion, accountId, revision, closed };
}

async function observe(store, accountId, read) {
  const root = accountDeckPath(accountId).slice(0, -5);
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await header(store, root, accountId);
    const data = before?.closed ? null : await read(root, before);
    const after = await header(store, root, accountId);
    if (JSON.stringify(before) === JSON.stringify(after)) return data;
  }
  throw unavailable();
}

async function deckAt(store, root, head, key, row) {
  if (!deckNoteId(key) || row === null) return null;
  const marker = head ? await store.read(leaf(root, 'closedDecks/' + key)) : null;
  if (marker !== null) return null;
  return decodeDeckNoteEvidence(row, key, head?.schemaVersion ?? null);
}

export async function ownedDeckPage(store, accountId, { limit, key }) {
  if (typeof store.page !== 'function') throw unavailable();
  return await observe(store, accountId, async (root, head) => {
    const collection = head ? root + '/decks' : root;
    const page = await store.page(collection + '.json', { limit, cursor: key ?? 'deck_', direction: 'asc' });
    const candidates = await Promise.all(page.items.map(({ key, value }) => deckAt(store, root, head, key, value)));
    return { rows: candidates.filter(Boolean), nextKey: page.nextCursor };
  }) ?? { rows: [], nextKey: null };
}

export async function ownedDeck(store, accountId, deckId) {
  if (!deckNoteId(deckId)) throw unavailable();
  return observe(store, accountId, async (root, head) => {
    const collection = head ? root + '/decks' : root;
    const path = leaf(collection, deckId);
    const observed = await store.read(path);
    // A flat row has no envelope revision. Re-observe that same point so a
    // removal or edit during the first read does not stage an outdated copy.
    const current = head || observed === null ? observed : await store.read(path);
    return deckAt(store, root, head, deckId, current);
  });
}
