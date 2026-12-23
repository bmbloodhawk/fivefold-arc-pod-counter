import { isDeepStrictEqual } from 'node:util';
import { inspectDeckList } from '../../client/deck-match.mjs';
import { deckNoteId } from '../../client/deck-field-note-values.mjs';
import { normalizePrivateDeckList } from '../../client/community-private-deck-values.mjs';
import { digest } from './competition-values.js';
import { exact } from './community-friendship-store.js';
import { ownedDeck } from './owned-deck-history.js';
import { beginReadInvalidation, updateWithInvalidation, watchPendingRead } from './pending-read.js';

const failure = (reason = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Private deck list unavailable.'), { code: 'COMMUNITY_SOCIAL_' + reason, status });
const conflict = () => failure('CONFLICT', 409);
const invalid = () => failure('INPUT', 400);
const limit = () => failure('LIMIT', 409);
const maxLists = 32, maxDecks = 128;
const closed = { state: 'closed' };
const owner = account => digest(['private-deck-lists-v1', account]);
const path = account => 'account-history/private-deck-lists-v1/' + owner(account) + '.json';
const revision = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000_000;
const entries = row => Object.entries(row?.lists ?? {});
const bounded = value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= 16384;
function normalize(value) {
  if (!bounded(value)) throw invalid();
  let text;
  try { text = normalizePrivateDeckList(value); } catch { throw invalid(); }
  if (!bounded(text)) throw invalid();
  return text;
}

function decode(raw, account) {
  if (raw === null) return null;
  if (isDeepStrictEqual(raw, closed)) throw conflict();
  if (!exact(raw, ['owner', 'generation', ...(raw?.lists ? ['lists'] : [])]) || raw.owner !== owner(account)
    || !revision(raw.generation) || !raw.generation || raw.lists && !exact(raw.lists, Object.keys(raw.lists))
    || entries(raw).length > maxDecks) throw failure();
  let count = 0;
  for (const [deckId, row] of entries(raw)) {
    if (!deckNoteId(deckId) || !exact(row, ['revision', ...(row?.text ? ['text'] : [])])
      || !revision(row.revision) || !row.revision) throw failure();
    if (row.text) {
      try { if (normalize(row.text) !== row.text || ++count > maxLists) throw failure(); }
      catch { throw failure(); }
    }
  }
  return raw;
}
function record(account, previous, lists) {
  return decode({ owner: owner(account), generation: (previous?.generation ?? 0) + 1,
    ...(Object.keys(lists).length ? { lists } : {}) }, account);
}

// The ordinary Saved Deck, game, Nearby profile and discovery records never
// include this text. Only the owner can read this separate bounded collection.
export class CommunityPrivateDeckLists {
  #rate;
  constructor(store, discovery, deckRating) {
    this.#rate = deckRating;
    this.store = store;
    this.discovery = discovery;
  }
  async pending(account) {
    const row = await this.store.read(path(account));
    return row !== null && !isDeepStrictEqual(row, closed);
  }
  async erase(account) {
    const location = path(account);
    const saved = await updateWithInvalidation(this.store, location, () => [location, account], () => closed);
    if (!isDeepStrictEqual(saved, closed)) throw failure();
    return { erased: true };
  }
  async export(account) {
    const location = path(account), finish = watchPendingRead(this.store, [account, location]);
    try {
      const raw = await this.store.read(location);
      if (isDeepStrictEqual(raw, closed)) return [];
      const lists = [];
      for (const [deckId, row] of entries(decode(raw, account))) {
        if (row.text && await ownedDeck(this.store, account, deckId)) lists.push({ deckId, ...row });
      }
      return lists;
    } finally { if (finish()) throw conflict(); }
  }

  async withMetadataChange(account, deckId, change, { retireShares = true } = {}) {
    if (!deckNoteId(deckId)) return change(); // The metadata route validates its own IDs.
    const location = path(account);
    const stopVersions = beginReadInvalidation(this.store, location);
    const stopEditor = beginReadInvalidation(this.store, location + '/delete/' + deckId);
    try {
      if (!retireShares) return await change();
      // Retire existing grants before archive, restore or deletion. Even if the metadata
      // write fails or an archive is undone, the old revision must stay dead.
      let expected;
      const saved = await updateWithInvalidation(this.store, location, () => [location + '/' + deckId], raw => {
        expected = raw;
        if (!raw || isDeepStrictEqual(raw, closed)) return raw;
        const row = decode(raw, account), list = row.lists?.[deckId];
        if (!list?.text) return raw;
        expected = record(account, row, { ...row.lists, [deckId]: { ...list, revision: list.revision + 1 } });
        return expected;
      });
      if (expected === undefined || !isDeepStrictEqual(saved, expected)) throw failure();
      return await change();
    }
    finally { stopEditor(); stopVersions(); }
  }

  // A repeated DELETE finishes interrupted cleanup. Advance an existing
  // reservation even without text to fence a delayed first write.
  async remove(account, deckId) {
    if (!deckNoteId(deckId)) throw invalid();
    const location = path(account), finish = beginReadInvalidation(this.store, location + '/delete/' + deckId);
    try {
      let expected;
      const saved = await updateWithInvalidation(this.store, location, () => [location], raw => {
        expected = raw;
        if (!raw || isDeepStrictEqual(raw, closed)) return raw;
        const row = decode(raw, account), lists = { ...row.lists };
        delete lists[deckId];
        expected = record(account, row, lists);
        return expected;
      });
      if (expected === undefined || !isDeepStrictEqual(saved, expected)) throw failure();
    } finally { finish(); }
  }

  async #run(subject, target, deckId, operation, watchAccess, expectedRevision) {
    const { authority } = this.discovery;
    if (!this.discovery.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    let finish;
    try {
      return await authority.run(subject, target, {}, async account => {
        if (!this.discovery.allowsPair(subject, account)) throw conflict();
        const location = path(account), key = location + '/' + deckId;
        const keys = [account, location + '/delete/' + deckId, ...(watchAccess || expectedRevision !== undefined ? [key] : [])];
        let invalidated = false;
        finish = watchPendingRead(this.store, keys, () => { invalidated = true; });
        watchAccess?.(this.store, keys);
        const check = async () => {
          const evidence = await ownedDeck(this.store, account, deckId);
          if (invalidated || !evidence || evidence.archived) throw conflict();
          if (expectedRevision !== undefined) {
            const list = decode(await this.store.read(location), account)?.lists?.[deckId];
            if (invalidated || !list?.text || list.revision !== expectedRevision) throw conflict();
            return list.text;
          }
        };
        const text = await check();
        const result = await operation(account, location, key, async () => {
          await authority.confirm(subject, account);
          await check();
        }, text);
        await check();
        return result;
      });
    } finally { if (finish?.()) throw conflict(); }
  }

  // Trusted only: the share service verifies the current match, grant and
  // exact immutable list revision. Never expose the owner or deck metadata.
  async shareSource(account, deckId, revision, track, watchAccess) {
    const location = path(account), keys = [account, location + '/delete/' + deckId, location + '/' + deckId];
    track(watchPendingRead(this.store, keys));
    const row = decode(await this.store.read(location), account)?.lists?.[deckId];
    if (!row?.text || row.revision !== revision) return null;
    const deck = await ownedDeck(this.store, account, deckId);
    if (!deck || deck.archived) return null;
    watchAccess?.(this.store, keys);
    return row.text;
  }

  async ['deck-versions'](subject, target, input, watchAccess, { captureWitness, rechecking = false } = {}) {
    const includePairs = input?.pairHints === true;
    if (!exact(input, includePairs ? ['pairHints'] : [])) throw invalid();
    if (!this.discovery.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    let finish;
    try {
      return await this.discovery.authority.run(subject, target, {}, async account => {
        if (!this.discovery.allowsPair(subject, account)) throw conflict();
        const location = path(account), versions = [];
        finish = watchPendingRead(this.store, [account, location]);
        watchAccess?.(this.store, [account, location]);
        const row = decode(await this.store.read(location), account);
        if (!captureWitness && !entries(row).length) return { versions };
        const decks = await this.discovery.history.decks(account);
        if (captureWitness) {
          // Matching also uses active decks without saved lists. Retain only a
          // digest of that metadata and the revision of the entire list store.
          const metadata = decks.map(({ deckId, updatedAt, commanderName, name }) => [deckId, updatedAt, commanderName, name]);
          metadata.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
          captureWitness(digest([account, row?.generation ?? 0, metadata]));
          if (rechecking) return { versions };
        }
        const active = new Set(decks.map(deck => deck.deckId));
        for (const [deckId, list] of entries(row)) {
          if (!active.has(deckId)) continue;
          // Keep the revision after clearing so an earlier estimate cannot revive.
          const report = list.text ? inspectDeckList(list.text, {}) : undefined;
          versions.push({ deckId, revision: list.revision, hasList: !!list.text, minimum: report?.signals?.minimum ?? 0,
            ...(includePairs && report?.pairHints ? { pairHints: report.pairHints } : {}) });
        }
        return { versions };
      });
    } finally { if (finish?.()) throw conflict(); }
  }

  #readRevision(subject, target, input, read) {
    if (!exact(input, ['deckId', 'revision']) || !deckNoteId(input.deckId)
      || !revision(input.revision) || input.revision === 0) throw invalid();
    const { deckId, revision: expected } = input;
    return this.#run(subject, target, deckId, (account, _location, _key, _confirm, text) =>
      read(account, deckId, expected, text), undefined, expected);
  }

  async ['deck-rating'](subject, target, input) {
    return this.#readRevision(subject, target, input, async (_, deckId, revision, text) =>
      ({ deckId, revision, rating: await this.#rate?.(text) ?? null }));
  }

  async ['deck-observation'](subject, target, input) {
    const result = await this.#readRevision(subject, target, input, (_, deckId, revision) => ({ deckId, revision }));
    const observedAt = this.discovery.now();
    if (!timestamp(observedAt)) throw failure();
    return { accountId: result.accountId, data: { ...result.data, observedAt } };
  }

  async ['deck-results'](subject, target, input) {
    return this.#readRevision(subject, target, input, async (account, deckId, revision) => {
      // The saved result associates a deck ID only. The revision identifies
      // the owner's current selection, never a historical version played.
      const page = await this.discovery.history.ownedVerifiedGamePage(account,
        { limit: 20, positions: { native: null, recovered: null } });
      const games = [];
      for (const { game } of page.items) {
        const { gameId, startedAt, completedAt, won, tied } = game;
        if (game.deckId !== deckId || !timestamp(startedAt) || !timestamp(completedAt) || startedAt >= completedAt
          || typeof won !== 'boolean' || tied !== undefined && typeof tied !== 'boolean') continue;
        const outcome = tied ? (won ? 'shared-win' : 'tie') : (won ? 'win' : 'loss');
        games.push({ gameId, startedAt, completedAt, outcome });
      }
      return { deckId, revision, games, hasMore: page.positions !== null };
    });
  }

  async ['deck-list'](subject, target, input, watchAccess = () => {}) {
    if (!exact(input, ['deckId']) || !deckNoteId(input.deckId)) throw invalid();
    const { deckId } = input;
    return this.#run(subject, target, deckId, async (account, location) => {
      const row = decode(await this.store.read(location), account)?.lists?.[deckId];
      return { deckId, revision: row?.revision ?? 0, text: row?.text ?? null };
    }, watchAccess);
  }

  async ['set-deck-list'](subject, target, input) {
    if (!exact(input, ['deckId', 'revision', 'action', ...(input?.action === 'save' ? ['text'] : [])])
      || !['save', 'clear'].includes(input.action) || !deckNoteId(input.deckId) || !revision(input.revision)) throw invalid();
    const { deckId, revision: expected } = input;
    const text = input.action === 'save' ? normalize(input.text) : undefined;
    return this.#run(subject, target, deckId, async (account, location, key, confirm) => {
      // Only the first save can need a reservation to fence a racing
      // deletion. A positive revision already requires an existing list
      // record in the conditional update below, even after clearing its text.
      if (text && expected === 0) await this.store.update(location, raw => raw ?? record(account, null, {}));
      let wanted;
      const saved = await updateWithInvalidation(this.store, location, () => [location, key], raw => {
        const row = decode(raw, account), prior = row?.lists?.[deckId], current = prior?.revision ?? 0;
        if (prior?.text === text && (expected === current || expected + 1 === current)) {
          wanted = raw;
          return raw;
        }
        if (expected !== current || !revision(current + 1) || !row) throw conflict();
        if (text && !prior?.text && entries(row).filter(([, item]) => item.text).length >= maxLists
          || !prior && entries(row).length >= maxDecks) throw limit();
        const next = { revision: current + 1, ...(text ? { text } : {}) };
        wanted = record(account, row, { ...row.lists, [deckId]: next });
        return wanted;
      }, { beforeWrite: confirm });
      if (wanted === undefined || !isDeepStrictEqual(saved, wanted)) throw failure();
      return { deckId, revision: saved?.lists?.[deckId]?.revision ?? 0 };
    });
  }
}
