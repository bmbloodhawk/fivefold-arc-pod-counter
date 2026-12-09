import { createHash } from 'node:crypto';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { DECK_NOTE_FIELDS, captureDeckNoteIntent, captureDeckNotePage, captureDeckNoteSnapshot, deckNoteCursor, deckNoteCursorKey, deckNoteFact } from '../../client/deck-field-note-values.mjs';

const error = (code, status) => Object.assign(new Error('That saved deck or selected fact is unavailable.'), { code: 'DECK_NOTE_' + code, status });
const updatedAt = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000 ? value : null;
const factsFor = deck => {
  const names = deck.commanderNames;
  const consistentCommander = !Object.hasOwn(deck, 'commanderNames') || (Array.isArray(names) && names.length >= 1 && names.length <= 2
    && names.every(name => deckNoteFact('deckName', name) !== null) && deck.commanderName === names.join(' / '));
  const values = { deckName: deck.name, commanderName: consistentCommander ? deck.commanderName : null, colors: deck.colors };
  return Object.fromEntries(DECK_NOTE_FIELDS.flatMap(field => {
    const saved = deckNoteFact(field, values[field]);
    return saved === null ? [] : [[field, saved]];
  }));
};
function source(deck) {
  if (!deck) return null;
  const { deckId, archived } = deck, facts = factsFor(deck);
  if (!Object.keys(facts).length) return null;
  const revision = createHash('sha256').update(JSON.stringify({ schemaVersion: 1, deckId, facts })).digest('hex');
  return { deckId, updatedAt: updatedAt(deck.updatedAt), archived: archived === true, revision, facts };
}
async function read(action) {
  try { return await action(); } catch { throw error('SOURCE_UNAVAILABLE', 503); }
}

export class DeckFieldNoteSources {
  constructor({ accountHistory }) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.history = accountHistory;
  }

  async list(subject, target, options) {
    const { limit, cursor } = captureDeckNotePage(options);
    const key = deckNoteCursorKey(cursor, target);
    const { data } = await this.authority.run(subject, target, { capture: false }, async owner => {
      const { rows, nextKey } = await read(() => this.history.ownedDeckNotePage(owner, { limit, key }));
      return { schemaVersion: 1, items: rows.map(source).filter(Boolean), nextCursor: nextKey === null ? null : deckNoteCursor(owner, nextKey) };
    });
    return { data };
  }

  async resolve(subject, target, input) {
    const { selection } = captureDeckNoteIntent({ kind: 'deck-field-note', selection: input });
    // The outer create flow fences publication. This earlier observation
    // protects the first erasable snapshot before it is placed in the Pod.
    const { data } = await this.authority.run(subject, target, { capture: false }, async owner => {
      const saved = source(await read(() => this.history.ownedDeckNote(owner, selection.deckId)));
      if (!saved) throw error('UNAVAILABLE', 404);
      if (saved.revision !== selection.revision || selection.fields.some(field => !Object.hasOwn(saved.facts, field))) throw error('CONFLICT', 409);
      const facts = Object.fromEntries(selection.fields.map(field => [field, saved.facts[field]]));
      return captureDeckNoteSnapshot({ kind: 'saved-deck', schemaVersion: 1, facts }, selection.fields);
    });
    return data;
  }
}
