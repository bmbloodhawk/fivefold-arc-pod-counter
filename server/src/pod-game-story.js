import { createHash } from 'node:crypto';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { childCompare, childKey, childValue } from './database-child-query.js';
import { personalMomentValue, captureMomentIntent, captureStoredMoment, publicMoment } from './personal-moment-values.js';
import { captureDeckNoteIntent, capturePublicDeckNote } from '../../client/deck-field-note-values.mjs';
import { captureStoredDeckNote, publicDeckNote, storeDeckNote } from './deck-field-note-values.js';

export const STORY_FIELDS = Object.freeze(['commanderName', 'gameFormat', 'tableSize', 'result', 'place', 'durationMs']);
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => {
  const field = Object.getOwnPropertyDescriptor(value, key); return field?.enumerable && Object.hasOwn(field, 'value');
});
const failure = (code, status) => Object.assign(new Error(status === 400 ? 'Choose a saved game and its available facts.' : 'That saved game or selected fact is unavailable.'), { code: 'GAME_STORY_' + code, status });
const invalid = () => failure('INPUT', 400);
const gameId = value => typeof value === 'string' && /^game_[A-Za-z0-9-]{1,80}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const hash = value => createHash('sha256').update(value).digest('hex');
export function captureStorySelection(input) {
  if (!exact(input, ['gameId', 'fields']) || !gameId(input.gameId) || !Array.isArray(input.fields) || input.fields.length > STORY_FIELDS.length
    || Reflect.ownKeys(input.fields).length !== input.fields.length + 1) throw invalid();
  const selected = [];
  for (let index = 0; index < input.fields.length; index++) {
    const field = Object.getOwnPropertyDescriptor(input.fields, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !STORY_FIELDS.includes(field.value) || selected.includes(field.value)) throw invalid(); selected.push(field.value);
  }
  return { gameId: input.gameId, fields: STORY_FIELDS.filter(field => selected.includes(field)) };
}
export function captureStoryIntent(input) {
  if (input?.kind === 'personal-moment') return captureMomentIntent(input);
  if (input?.kind === 'deck-field-note') return captureDeckNoteIntent(input);
  return captureStorySelection(input);
}
export function storedStoryIntent(input) {
  if (input.kind === 'game-story') return captureStorySelection({ gameId: input.selection.gameId, fields: input.selection.fields ?? [] });
  return captureStoryIntent({ kind: input.kind, ...(input.attachment ? { selection: input.attachment.selection } : {}) });
}
export const selectedStorySource = intent => intent.kind ? intent.selection : intent;
export function storeStory(intent, snapshot) {
  if (intent.kind === 'deck-field-note') return storeDeckNote(intent, snapshot);
  if (intent.kind === 'personal-moment') return captureStoredMoment({ kind: intent.kind, ...(intent.selection ? { attachment: { selection: intent.selection, snapshot } } : {}) });
  if (!snapshot || snapshot.kind !== 'saved-game' || snapshot.schemaVersion !== 1) throw invalid();
  return captureStoredStory({ kind: 'game-story', selection: intent, ...(intent.fields.length ? { attachment: snapshot } : {}) });
}
export function captureStoryFacts(input, selected = Object.keys(input ?? {})) {
  if (!exact(input, selected) || !selected.every(field => STORY_FIELDS.includes(field))) throw invalid();
  const facts = {};
  for (const field of STORY_FIELDS.filter(field => selected.includes(field))) {
    const value = input[field];
    if (field === 'commanderName' ? typeof value !== 'string' || !value.trim() || value.length > 486 || [...value].length > 243 || /[\p{Cc}\p{Cf}]/u.test(value)
      : field === 'gameFormat' ? !['commander', 'casual', 'custom'].includes(value)
        : field === 'result' ? !['won', 'lost', 'tied'].includes(value)
          : field === 'tableSize' ? !Number.isInteger(value) || value < 2 || value > 8
            : field === 'place' ? !Number.isInteger(value) || value < 1 || value > 8
              : !Number.isSafeInteger(value) || value < 0) throw invalid();
    facts[field] = value;
  }
  if (facts.place !== undefined && (facts.tableSize !== undefined && facts.place > facts.tableSize || facts.result === 'won' && facts.place !== 1 || facts.result === 'lost' && facts.place === 1)) throw invalid();
  return facts;
}
export function capturePublicStory(input) {
  if (input?.kind === 'deck-field-note') return capturePublicDeckNote(input);
  if (input?.kind === 'personal-moment') {
    if (!exact(input, Object.hasOwn(input, 'attachment') ? ['kind', 'attachment'] : ['kind'])) throw invalid();
    const attachment = Object.hasOwn(input, 'attachment') ? personalMomentValue(input.attachment) : undefined;
    if (Object.hasOwn(input, 'attachment') && !attachment) throw invalid(); return { kind: input.kind, ...(attachment ? { attachment } : {}) };
  }
  if (!exact(input, Object.hasOwn(input ?? {}, 'attachment') ? ['kind', 'attachment'] : ['kind']) || input.kind !== 'game-story') throw invalid();
  if (!Object.hasOwn(input, 'attachment')) return { kind: 'game-story' };
  if (!exact(input.attachment, ['kind', 'schemaVersion', 'facts']) || input.attachment.kind !== 'saved-game' || input.attachment.schemaVersion !== 1 || !Object.keys(input.attachment.facts ?? {}).length) throw invalid();
  return { kind: 'game-story', attachment: { kind: 'saved-game', schemaVersion: 1, facts: captureStoryFacts(input.attachment.facts) } };
}
export function captureStoredStory(input) {
  if (input?.kind === 'deck-field-note') return captureStoredDeckNote(input);
  if (input?.kind === 'personal-moment') return captureStoredMoment(input);
  if (!exact(input, Object.hasOwn(input ?? {}, 'attachment') ? ['kind', 'selection', 'attachment'] : ['kind', 'selection']) || input.kind !== 'game-story') throw invalid();
  const selection = captureStorySelection(exact(input.selection, ['gameId']) ? { gameId: input.selection.gameId, fields: [] } : input.selection);
  if (!selection.fields.length) { if (Object.hasOwn(input, 'attachment')) throw invalid(); return { kind: 'game-story', selection: { gameId: selection.gameId } }; }
  const story = capturePublicStory({ kind: input.kind, attachment: input.attachment });
  captureStoryFacts(story.attachment.facts, selection.fields); return { kind: 'game-story', selection, attachment: story.attachment };
}
export function publicStory(stored) {
  if (stored.kind === 'personal-moment') return publicMoment(stored);
  if (stored.kind === 'deck-field-note') return publicDeckNote(stored);
  const { selection, ...story } = captureStoredStory(stored);
  return story;
}
const representationVersion = Object.freeze({ 'game-story': 1, 'personal-moment': 2, 'deck-field-note': 3 });
const canReadTypedStory = (story, version) => version >= representationVersion[story.kind];
export function wantsStoryRepresentation(headers = {}) {
  const value = headers['x-pod-story-representation']; if (value === undefined) return 0;
  if (!['0', '1', '2', '3'].includes(value)) throw invalid(); return Number(value);
}
export function storyEntryRepresentation(entry, includeStory) {
  if (!Object.hasOwn(entry, 'story') || canReadTypedStory(entry.story, includeStory)) return entry;
  const { story, ...legacy } = entry; return legacy;
}
function availableFacts(game) {
  const candidate = { commanderName: game.commanderName, gameFormat: game.gameFormat, tableSize: game.tableSize,
    ...(game.tied === true ? { result: 'tied' } : typeof game.won === 'boolean' && (game.tied === undefined || game.tied === false) ? { result: game.won ? 'won' : 'lost' } : {}),
    place: game.place, durationMs: game.achievementFacts?.durationMs };
  const facts = {};
  for (const field of STORY_FIELDS) { try { Object.assign(facts, captureStoryFacts({ [field]: candidate[field] })); } catch { /* Unavailable optional fact. */ } }
  if (facts.place !== undefined && (facts.tableSize === undefined || facts.place > facts.tableSize || facts.result === 'won' && facts.place !== 1 || facts.result === 'lost' && facts.place === 1)) delete facts.place;
  return facts;
}
const compare = (left, right) => -childCompare(left.position, right.position) || (left.position.branch < right.position.branch ? -1 : left.position.branch > right.position.branch ? 1 : 0);
const point = value => exact(value, ['value', 'key', 'inclusive']) && childValue(value.value) && childKey(value.key) && typeof value.inclusive === 'boolean';
const cursorFor = (account, positions) => 'gs2.' + Buffer.from(JSON.stringify({ accountKey: hash(account), native: positions.native, recovered: positions.recovered })).toString('base64url');
export function captureStorySourcePage(input = {}) {
  if (!plain(input)) throw invalid(); const saved = {};
  for (const key of Reflect.ownKeys(input)) { const field = Object.getOwnPropertyDescriptor(input, key); if (!['limit', 'cursor'].includes(key) || !field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid(); saved[key] = field.value; }
  const limit = Object.hasOwn(saved, 'limit') ? saved.limit : 20, cursor = Object.hasOwn(saved, 'cursor') ? saved.cursor : null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || cursor !== null && (typeof cursor !== 'string' || cursor.length > 1024 || !/^gs2\.[A-Za-z0-9_-]+$/.test(cursor))) throw invalid();
  return { limit, cursor };
}
function cursorPosition(cursor, target) {
  if (cursor === null) return { native: null, recovered: null }; let value;
  if (typeof cursor !== 'string' || cursor.length > 1024 || !/^gs2\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!exact(value, ['accountKey', 'native', 'recovered']) || value.accountKey !== hash(target)
    || !['native', 'recovered'].every(branch => value[branch] === false || point(value[branch])) || value.native === false && value.recovered === false
    || cursorFor(target, value) !== cursor) throw invalid();
  return { native: value.native, recovered: value.recovered };
}
export function validateStorySourcePage(input, target, podId, options = {}, moment = false) {
  const { limit, cursor } = captureStorySourcePage(options), boundaries = cursorPosition(cursor, target), field = moment ? 'moment' : 'facts';
  if (!exact(input, ['targetAccountId', 'data']) || input.targetAccountId !== target || !exact(input.data, ['schemaVersion', 'podId', 'items', 'nextCursor']) || input.data.schemaVersion !== 2 || input.data.podId !== podId
    || !Array.isArray(input.data.items) || input.data.items.length > limit) throw invalid();
  let previous; const ids = new Set(), items = Array.from({ length: input.data.items.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(input.data.items, String(index)); if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) throw invalid(); const item = descriptor.value;
    if (!exact(item, ['gameId', 'completedAt', field, 'position']) || !gameId(item.gameId) || ids.has(item.gameId) || item.completedAt !== null && (!time(item.completedAt) || item.completedAt <= 0)
      || !exact(item.position, ['branch', 'value', 'key']) || !['native', 'recovered'].includes(item.position.branch) || !childKey(item.position.key) || item.position.value !== item.completedAt
      || (moment ? !personalMomentValue(item.moment) : !Object.keys(item.facts ?? {}).length) || previous && compare(previous, item) >= 0) throw invalid();
    const bound = boundaries[item.position.branch];
    if (bound === false || bound && (childCompare(item.position, bound) > 0 || !bound.inclusive && childCompare(item.position, bound) === 0)) throw invalid();
    ids.add(item.gameId); previous = item; return { gameId: item.gameId, completedAt: item.completedAt, [field]: moment ? personalMomentValue(item.moment) : captureStoryFacts(item.facts), position: { ...item.position } };
  });
  if (input.data.nextCursor !== null) {
    const after = cursorPosition(input.data.nextCursor, target); if (input.data.nextCursor === cursor) throw invalid();
    for (const branch of ['native', 'recovered']) { const before = boundaries[branch], next = after[branch];
      if (before === false && next !== false || before && next && (childCompare(next, before) > 0 || childCompare(next, before) === 0 && !before.inclusive && next.inclusive)) throw invalid();
      for (const item of items.filter(item => item.position.branch === branch)) if (next && (childCompare(next, item.position) > 0 || childCompare(next, item.position) === 0 && next.inclusive)) throw invalid();
    }
  }
  return { targetAccountId: target, data: { schemaVersion: 2, podId, items, nextCursor: input.data.nextCursor } };
}
export class PodGameStorySources {
  constructor({ accountHistory } = {}) {
    this.authority = new ExistingAccountAuthority({ accountHistory }); this.history = accountHistory;
    if (typeof accountHistory.ownedVerifiedGamePage !== 'function' || typeof accountHistory.ownedVerifiedGame !== 'function') throw new TypeError('Bounded owned verified game history is required.');
  }
  async list(subject, target, input = {}) { return this.#list(subject, target, input, false); }
  async listMoments(subject, target, input = {}) { return this.#list(subject, target, input, true); }
  async #list(subject, target, input, moment) {
    const { limit, cursor } = captureStorySourcePage(input), positions = cursorPosition(cursor, target);
    const completed = await this.authority.run(subject, target, { capture: false }, async owner => {
      let page; try { page = await this.history.ownedVerifiedGamePage(owner, { limit, positions }); } catch { throw failure('SOURCE_UNAVAILABLE', 503); }
      const items = page.items.flatMap(({ game, position }) => {
        const value = moment ? personalMomentValue(game.personalMoment) : availableFacts(game);
        if (!value || moment && game.accoladeId !== value.id || !Object.keys(value).length) return [];
        return [{ gameId: game.gameId, completedAt: game.completedAt ?? null, [moment ? 'moment' : 'facts']: value, position }];
      });
      return { schemaVersion: 2, items, nextCursor: page.positions === null ? null : cursorFor(owner, page.positions) };
    });
    return { targetAccountId: completed.accountId, data: completed.data };
  }
  async resolve(subject, target, input) {
    const selection = captureStorySelection(input), completed = await this.authority.run(subject, target, { capture: false }, async owner => {
      let source; try { source = await this.history.ownedVerifiedGame(owner, selection.gameId); } catch { throw failure('SOURCE_UNAVAILABLE', 503); }
      if (!source) throw failure('UNAVAILABLE', 404); const facts = availableFacts(source.game);
      if (!Object.keys(facts).length) throw failure('UNAVAILABLE', 404);
      if (selection.fields.some(field => !Object.hasOwn(facts, field))) throw failure('CONFLICT', 409);
      return { kind: 'saved-game', schemaVersion: 1, facts: Object.fromEntries(selection.fields.map(field => [field, facts[field]])) };
    });
    return completed.data;
  }
  async resolveMoment(subject, target, input) {
    const { selection } = captureMomentIntent({ kind: 'personal-moment', selection: input });
    const completed = await this.authority.run(subject, target, { capture: false }, async owner => {
      let source; try { source = await this.history.ownedVerifiedGame(owner, selection.gameId); } catch { throw failure('SOURCE_UNAVAILABLE', 503); }
      const saved = source && personalMomentValue(source.game.personalMoment);
      if (!saved || source.game.accoladeId !== saved.id) throw failure('UNAVAILABLE', 404);
      return saved;
    });
    return completed.data;
  }

}
