import { appendManaIcons } from './mana-symbols.js?v=1';
import { personalMomentValue } from './personal-moment-values.mjs?v=1';
import { captureDeckNoteIntent, capturePublicDeckNote, deckNoteFactLabel } from './deck-field-note-values.mjs?v=1';
export const GAME_STORY_FIELDS = Object.freeze(['commanderName', 'gameFormat', 'tableSize', 'result', 'place', 'durationMs']);
const invalid = () => new TypeError('Game story data is unavailable.');
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fields = (input, names) => {
  if (!plain(input) || Reflect.ownKeys(input).length !== names.length) throw invalid(); const saved = {};
  for (const name of names) { const field = Object.getOwnPropertyDescriptor(input, name); if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid(); saved[name] = field.value; } return saved;
};
const gameId = value => typeof value === 'string' && /^game_[A-Za-z0-9-]{1,80}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
function facts(input) {
  if (!plain(input) || !Reflect.ownKeys(input).length || Reflect.ownKeys(input).length > GAME_STORY_FIELDS.length) throw invalid();
  const selected = GAME_STORY_FIELDS.filter(name => Object.hasOwn(input, name)), result = fields(input, selected);
  for (const [field, value] of Object.entries(result)) {
    if (field === 'commanderName' ? typeof value !== 'string' || !value.trim() || value.length > 486 || [...value].length > 243 || /[\p{Cc}\p{Cf}]/u.test(value)
      : field === 'gameFormat' ? !['commander', 'casual', 'custom'].includes(value)
        : field === 'result' ? !['won', 'lost', 'tied'].includes(value)
          : field === 'tableSize' ? !Number.isInteger(value) || value < 2 || value > 8
            : field === 'place' ? !Number.isInteger(value) || value < 1 || value > 8 : !Number.isSafeInteger(value) || value < 0) throw invalid();
  }
  if (result.place !== undefined && (result.tableSize !== undefined && result.place > result.tableSize || result.result === 'won' && result.place !== 1 || result.result === 'lost' && result.place === 1)) throw invalid();
  return result;
}
export function captureGameStory(input) {
  if (input?.kind === 'deck-field-note') return capturePublicDeckNote(input);
  if (input?.kind === 'personal-moment') { const value = fields(input, Object.hasOwn(input, 'attachment') ? ['kind', 'attachment'] : ['kind']);
    if (!Object.hasOwn(value, 'attachment')) return value; const attachment = personalMomentValue(value.attachment); if (!attachment) throw invalid(); return { kind: value.kind, attachment }; }
  const value = fields(input, Object.hasOwn(input ?? {}, 'attachment') ? ['kind', 'attachment'] : ['kind']); if (value.kind !== 'game-story') throw invalid();
  if (!Object.hasOwn(value, 'attachment')) return value;
  const copy = fields(value.attachment, ['kind', 'schemaVersion', 'facts']); if (copy.kind !== 'saved-game' || copy.schemaVersion !== 1) throw invalid();
  return { kind: 'game-story', attachment: { kind: copy.kind, schemaVersion: 1, facts: facts(copy.facts) } };
}
export function captureGameStorySelection(input) {
  const value = fields(input, ['gameId', 'fields']); if (!gameId(value.gameId) || !Array.isArray(value.fields) || value.fields.length > GAME_STORY_FIELDS.length || Reflect.ownKeys(value.fields).length !== value.fields.length + 1) throw invalid();
  const chosen = [];
  for (let index = 0; index < value.fields.length; index++) { const field = Object.getOwnPropertyDescriptor(value.fields, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !GAME_STORY_FIELDS.includes(field.value) || chosen.includes(field.value)) throw invalid(); chosen.push(field.value); }
  return { gameId: value.gameId, fields: GAME_STORY_FIELDS.filter(field => chosen.includes(field)) };
}
export function capturePodStoryIntent(input) {
  if (input?.kind === 'deck-field-note') return captureDeckNoteIntent(input);
  if (input?.kind !== 'personal-moment') return captureGameStorySelection(input);
  const value = fields(input, Object.hasOwn(input, 'selection') ? ['kind', 'selection'] : ['kind']);
  if (!Object.hasOwn(value, 'selection')) return value;
  const selection = fields(value.selection, ['gameId']); if (!gameId(selection.gameId)) throw invalid(); return { kind: value.kind, selection };
}
const key = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const scalar = value => value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value);
const rank = value => value === null ? 0 : value === false ? 1 : value === true ? 2 : 3;
const integer = key => /^-?0*\d{1,10}$/.test(key) && Number(key) >= -2147483648 && Number(key) <= 2147483647;
const keyCompare = (a, b) => a === b ? 0 : integer(a) && integer(b) ? Number(a) - Number(b) || a.length - b.length : integer(a) !== integer(b) ? integer(a) ? -1 : 1 : a < b ? -1 : 1;
const physical = (a, b) => rank(a.value) - rank(b.value) || (typeof a.value === 'number' ? a.value - b.value : 0) || keyCompare(a.key, b.key);
const compare = (a, b) => -physical(a.position, b.position) || (a.position.branch < b.position.branch ? -1 : a.position.branch > b.position.branch ? 1 : 0);
function position(cursor) {
  if (cursor === null) return { accountKey: null, native: null, recovered: null };
  if (typeof cursor !== 'string' || cursor.length > 1024 || !/^gs2\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  const value = fields(JSON.parse(atob(cursor.slice(4).replace(/-/g, '+').replace(/_/g, '/'))), ['accountKey', 'native', 'recovered']);
  if (!/^[a-f0-9]{64}$/.test(value.accountKey) || value.native === false && value.recovered === false) throw invalid();
  for (const branch of ['native', 'recovered']) {
    if (value[branch] === false) continue; const point = fields(value[branch], ['value', 'key', 'inclusive']);
    if (!scalar(point.value) || !key(point.key) || typeof point.inclusive !== 'boolean') throw invalid(); value[branch] = point;
  }
  const canonical = btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'); if (cursor !== 'gs2.' + canonical) throw invalid(); return value;
}
export const validateGameStorySources = (input, options, assertCurrent) => validateOwnedSources(input, options, assertCurrent, false);
export const validatePersonalMomentSources = (input, options, assertCurrent) => validateOwnedSources(input, options, assertCurrent, true);
async function validateOwnedSources(input, { targetAccountId, podId, limit = 20, cursor = null }, assertCurrent, moment) {
  const value = fields(input, ['targetAccountId', 'data']), data = fields(value.data, ['schemaVersion', 'podId', 'items', 'nextCursor']);
  if (value.targetAccountId !== targetAccountId || data.schemaVersion !== 2 || data.podId !== podId || !Number.isInteger(limit) || limit < 1 || limit > 20 || !Array.isArray(data.items) || data.items.length > limit || typeof assertCurrent !== 'function') throw invalid();
  const before = position(cursor), after = position(data.nextCursor), ids = new Set(), field = moment ? 'moment' : 'facts'; let previous;
  const items = Array.from({ length: data.items.length }, (_, index) => {
    const own = Object.getOwnPropertyDescriptor(data.items, String(index)); if (!own?.enumerable || !Object.hasOwn(own, 'value')) throw invalid();
    const item = fields(own.value, ['gameId', 'completedAt', field, 'position']), point = fields(item.position, ['branch', 'value', 'key']); item.position = point;
    if (!gameId(item.gameId) || ids.has(item.gameId) || item.completedAt !== null && (!time(item.completedAt) || item.completedAt <= 0)
      || !['native', 'recovered'].includes(point.branch) || !key(point.key) || point.value !== item.completedAt || previous && compare(previous, item) >= 0) throw invalid();
    const bound = before[point.branch]; if (bound === false || bound && (physical(point, bound) > 0 || !bound.inclusive && physical(point, bound) === 0)) throw invalid();
    const saved = moment ? personalMomentValue(item.moment) : facts(item.facts); if (!saved) throw invalid();
    ids.add(item.gameId); previous = item; return { gameId: item.gameId, completedAt: item.completedAt, [field]: saved, position: point }; });
  if (data.nextCursor !== null) {
    if (data.nextCursor === cursor) throw invalid();
    for (const branch of ['native', 'recovered']) { const old = before[branch], next = after[branch];
      if (old === false && next !== false || old && next && (physical(next, old) > 0 || physical(next, old) === 0 && !old.inclusive && next.inclusive)) throw invalid();
      for (const item of items.filter(item => item.position.branch === branch)) if (next && (physical(next, item.position) > 0 || physical(next, item.position) === 0 && next.inclusive)) throw invalid();
    }
  }
  if (cursor !== null || data.nextCursor !== null) {
    assertCurrent(); const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(targetAccountId)); assertCurrent();
    const accountKey = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
    if (cursor !== null && before.accountKey !== accountKey || data.nextCursor !== null && after.accountKey !== accountKey) throw invalid();
  }
  assertCurrent(); return { targetAccountId, data: { schemaVersion: 2, podId, items, nextCursor: data.nextCursor } };
}
export function gameStoryFactLabel(field, value) {
  return field === 'commanderName' ? ['Commander', value] : field === 'gameFormat' ? ['Format', { commander: 'Commander', casual: 'Casual', custom: 'Custom' }[value]]
    : field === 'tableSize' ? ['Player count', `${value} players`] : field === 'result' ? ['Recorded result', { won: 'Win', lost: 'Loss', tied: 'Draw' }[value]]
      : field === 'place' ? ['Recorded place', String(value)] : ['Recorded duration', `${Math.floor(value / 60000)} min ${Math.floor(value / 1000) % 60} sec recorded`];
}
export function renderGameStory(doc, input) {
  const story = captureGameStory(input), section = doc.createElement('section');
  if (story.kind === 'personal-moment') { section.className = 'pod-personal-moment'; const title = doc.createElement('p'); title.textContent = 'My moment'; section.append(title);
    if (story.attachment) { const card = story.attachment, image = doc.createElement('img'); image.src = 'assets/accolades/' + card.art + '.png'; image.alt = ''; image.width = 144; image.height = 192; image.loading = 'lazy'; image.decoding = 'async'; section.append(image);
      for (const [tag, text] of [['h3', card.title], ...(card.title === card.category ? [] : [['p', card.category]]), ['p', card.line], ['p', card.fact]]) { const node = doc.createElement(tag); node.textContent = text; section.append(node); } } return section; }
  section.className = 'pod-game-story-facts';
  const deckNote = story.kind === 'deck-field-note';
  const title = doc.createElement('p');
  title.textContent = deckNote ? 'Deck field note' : story.attachment ? 'Game story · From my saved game' : 'Game story';
  section.append(title);
  if (story.attachment) { const list = doc.createElement('dl'); for (const [field, value] of Object.entries(story.attachment.facts)) {
    const row = doc.createElement('div'), name = doc.createElement('dt'), body = doc.createElement('dd'), label = deckNote ? deckNoteFactLabel(field, value) : gameStoryFactLabel(field, value); name.textContent = label[0]; body.textContent = label[1];
    if (deckNote && field === 'colors') appendManaIcons(doc, body, value);
    row.append(name, body); list.append(row); } section.append(list); } return section;
}
export function capturePodStoryExportEntries(input) {
  if (!Array.isArray(input) || input.length > 20) throw invalid();
  return Array.from({ length: input.length }, (_, index) => {
    const own = Object.getOwnPropertyDescriptor(input, String(index)); if (!own?.enumerable || !Object.hasOwn(own, 'value') || !plain(own.value)) throw invalid();
    const entry = structuredClone(own.value);
    const storyFields = ['story', 'personalMomentStory', 'deckFieldNoteStory'].filter(field => Object.hasOwn(entry, field));
    if (storyFields.length > 1 || storyFields.length && entry.kind !== 'post') throw invalid();
    for (const field of storyFields) {
      entry[field] = captureGameStory(entry[field]);
      if (field === 'personalMomentStory' && entry[field].kind !== 'personal-moment'
        || field === 'deckFieldNoteStory' && entry[field].kind !== 'deck-field-note') throw invalid();
    }
    return entry;
  });
}
let sequence = 0;
export function createGameStoryComposer({ doc, handle, podName, live, canSubmit, submit, createId } = {}) {
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const form = node('form'), status = node('p'), picker = node('select'), text = node('textarea'), choices = node('fieldset'), preview = node('section'), post = node('button', 'Review post');
  form.className = 'pod-feed-form pod-game-story-composer'; form.setAttribute('aria-label', 'Share a Game story'); form.hidden = true; status.setAttribute('role', 'status');
  const label = (title, input) => { const el = node('label', title); input.id = 'game-story-input-' + ++sequence; el.htmlFor = input.id; el.setAttribute('for', input.id); form.append(el, input); };
  picker.name = 'storyGame'; picker.required = true; text.name = 'storyText'; text.rows = 3; text.required = true; text.maxLength = 8192;
  label('Choose a saved game', picker); label('Commentary', text); choices.append(node('legend', 'Optional saved game facts')); form.append(choices);
  preview.setAttribute('aria-label', 'Game story preview'); preview.tabIndex = -1; preview.hidden = true;
  post.type = 'submit'; form.append(node('p', 'Choose any facts to attach. Leave them unchecked to share only your commentary.'), status, preview, post);
  let closed = false, loading = false, blocked = false, items = [], nextCursor = null, trail = [null], loaded = false, review = null;
  const checks = new Map(), controls = [post, picker];
  const model = { form, submit: post, kind: 'post', inputs: { text, game: picker }, composing: false, version: 0,
    get hasDrafts() { return model.composing || Boolean(text.value || picker.value); }, controls: updateControls, close,
    reveal() { form.hidden = false; if (!loaded) void load([null]); else picker.focus(); } };
  function current() { return !closed && live(); }
  function button(title, action) { const el = node('button', title); el.type = 'button'; el.addEventListener('click', () => { if (current() && !blocked && !loading && canSubmit()) void action(); }); controls.push(el); return el; }
  const nav = node('div'); nav.className = 'competition-actions';
  const newer = button('Newer saved games', () => load(trail.slice(0, -1))), older = button('Older saved games', () => load([...trail, nextCursor].slice(-20))), refresh = button('Refresh saved games', () => load([null])); nav.append(newer, refresh, older); form.insertBefore(nav, choices);
  function updateControls(value = blocked) { blocked = value; if (closed) return; for (const control of [...controls, ...checks.values()]) control.disabled = blocked || loading;
    newer.hidden = trail.length < 2; older.hidden = nextCursor === null; }
  function invalidate() { model.version++; review = null; preview.replaceChildren(); preview.hidden = true; post.textContent = 'Review post'; }
  function drawChoices() {
    invalidate(); checks.clear(); choices.replaceChildren(node('legend', 'Optional saved game facts'));
    const item = items.find(item => item.gameId === picker.value); if (!item) return;
    for (const [field, value] of Object.entries(item.facts)) { const input = node('input'), label = node('label'), title = gameStoryFactLabel(field, value); input.type = 'checkbox'; input.name = 'storyFact_' + field; input.checked = false;
      label.append(input, node('span', title[0] + ': ' + title[1])); choices.append(label); checks.set(field, input); } updateControls();
  }
  async function load(nextTrail) {
    if (!current() || loading || blocked || !canSubmit()) return; loading = true; updateControls(); status.textContent = 'Loading your saved games…';
    try { const page = await handle.gameStorySources({ limit: 20, cursor: nextTrail.at(-1) }); if (!current()) return;
      items = page.data.items; nextCursor = page.data.nextCursor; trail = nextTrail; loaded = true; picker.replaceChildren();
      const empty = node('option', 'Choose a saved game'); empty.value = ''; picker.append(empty);
      items.forEach((item, index) => { const option = node('option', `${index + 1}. ${item.facts.commanderName ?? 'Saved game'}${item.completedAt ? ' · ' + new Date(item.completedAt).toLocaleDateString() : ''}`); option.value = item.gameId; picker.append(option); });
      picker.value = ''; drawChoices(); status.textContent = items.length ? 'Choose one of your completed games.' : 'No eligible saved games on this page.';
    } catch { if (current()) status.textContent = 'Could not load saved games. Choose Refresh saved games.'; }
    finally { loading = false; if (current()) updateControls(); }
  }
  const signature = () => JSON.stringify([picker.value, text.value, [...checks].filter(([, input]) => input.checked).map(([field]) => field)]);
  picker.addEventListener('change', drawChoices); form.addEventListener('input', invalidate); form.addEventListener('change', invalidate);
  form.addEventListener('compositionstart', () => { model.composing = true; invalidate(); }); form.addEventListener('compositionend', () => { model.composing = false; invalidate(); });
  form.addEventListener('submit', event => {
    event.preventDefault(); if (!current() || blocked || loading || model.composing || !canSubmit()) return;
    const item = items.find(item => item.gameId === picker.value);
    if (!item) { status.textContent = 'Choose one of your saved games.'; picker.setAttribute('aria-invalid', 'true'); picker.focus(); return; }
    if (!text.value.trim()) { status.textContent = 'Write your own commentary before sharing.'; text.setAttribute('aria-invalid', 'true'); text.focus(); return; }
    const chosen = [...checks].filter(([, input]) => input.checked).map(([field]) => field), selection = captureGameStorySelection({ gameId: item.gameId, fields: chosen });
    if (!review || review.signature !== signature()) {
      const story = { kind: 'game-story', ...(chosen.length ? { attachment: { kind: 'saved-game', schemaVersion: 1, facts: Object.fromEntries(selection.fields.map(field => [field, item.facts[field]])) } } : {}) };
      preview.replaceChildren(node('h3', 'Posting to ' + podName), node('p', text.value), renderGameStory(doc, story), node('p', 'This is a separate copy in ' + podName + '. Deleting the saved game will not remove this post. You can remove the post separately.'));
      preview.hidden = false; review = { signature: signature(), selection, text: text.value }; post.textContent = 'Post to ' + podName; preview.focus();
      const height = form.closest?.('.competition-content')?.clientHeight ?? doc.defaultView?.innerHeight;
      if (height && preview.getBoundingClientRect().height + post.getBoundingClientRect().height + 32 <= height) post.scrollIntoView({ block: 'nearest' });
      return;
    }
    const captured = review, version = model.version, input = { kind: 'post', createRequestId: createId(), content: { text: captured.text }, story: captured.selection };
    submit({ operation: 'create', composer: model, preview: captured.text, send: () => handle.create(input),
      canReveal: () => model.version === version && !model.composing, done: () => {
        if (!current() || model.version !== version || model.composing || captured.signature !== signature()) return;
        text.value = ''; picker.value = ''; drawChoices(); status.textContent = 'Game story posted.';
      } });
  });
  function close() { closed = true; items = []; review = null; checks.clear(); text.value = ''; picker.value = ''; preview.replaceChildren(); picker.replaceChildren(); choices.replaceChildren(); status.textContent = ''; form.replaceChildren(); }
  updateControls(); return model;
}
