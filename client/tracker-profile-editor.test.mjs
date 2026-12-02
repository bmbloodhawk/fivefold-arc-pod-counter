import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { normalizeTrackerProfile, trackerDefaults } from '../server/src/tracker-profile.js';

// Isolated DOM contract only: no browser layout, IME or accessibility claim.
class Element {
  constructor(tagName, ownerDocument) { this.tagName = tagName.toUpperCase(); this.ownerDocument = ownerDocument; this.children = []; this.attributes = {}; this.listeners = {}; this.value = ''; this.disabled = false; this.hidden = false; this.parentElement = null; this._text = ''; }
  set textContent(value) { this._text = String(value); this.replaceChildren(); }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  replaceChildren(...nodes) { for (const child of this.children) child.parentElement = null; this.children = []; this.append(...nodes); }
  addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
  focus() { this.ownerDocument.activeElement = this; }
  closest(selector) { return selector.split(',').some(tag => tag.trim().toUpperCase() === this.tagName) ? this : this.parentElement?.closest(selector) ?? null; }
  fire(type, extra = {}) { if (this.disabled) return; const event = { target: this, preventDefault() {}, ...extra }; for (const listener of this.listeners[type] ?? []) listener(event); }
}
function container() { const document = { createElement(tag) { return new Element(tag, this); }, activeElement: null }; return document.createElement('div'); }
const all = root => [root, ...root.children.flatMap(all)];
const button = (root, name) => all(root).find(node => node.tagName === 'BUTTON' && node.textContent === name);
const input = (root, name) => all(root).find(node => node.tagName === 'INPUT' && node.getAttribute('name') === name);
const copy = value => structuredClone(value);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const profile = (name = 'Manual 👩🏽‍🚀') => ({ name, trackers: [
  { id: 'r-count', kind: 'count', label: 'Storm <b>literal</b>', defaults: { count: -2 } },
  { id: 'r-token', kind: 'token', label: 'Myr', splitTapped: false, defaults: { count: 3 } },
  { id: 'r-split', kind: 'token', label: 'Servo', splitTapped: true, defaults: { ready: 2, tapped: 1 } },
  { id: 'r-mana', kind: 'mana', label: 'Mana', defaults: { W: 1, U: 2, B: 3, R: 4, G: 5, C: 6 } },
] });
const snapshot = (definition = profile(), revision = 4, accountId = 'A', deckId = 'deck') => ({ accountId, deckId, revision, definition, writeState: 'ready' });
function barrier() {
  const attempts = new Map(); const key = scope => JSON.stringify([scope.accountId, scope.deckId]);
  return {
    get(scope) { return attempts.has(key(scope)) ? 'unconfirmed' : 'ready'; },
    begin(attempt) { if (attempts.has(key(attempt.scope))) return false; attempts.set(key(attempt.scope), copy(attempt)); return true; },
    release(attempt) { const current = attempts.get(key(attempt.scope)); if (!current || current.requestToken !== attempt.requestToken || current.scope.openGeneration !== attempt.scope.openGeneration) return false; attempts.delete(key(attempt.scope)); return true; },
  };
}
async function fixture(options = {}) {
  const { createTrackerProfileEditor } = await import('./tracker-profile-editor.js');
  const root = container(); const writeBarrier = options.writeBarrier ?? barrier();
  const editor = createTrackerProfileEditor({ container: root, writeBarrier, ...options });
  await editor.open({ accountId: 'A', deckId: 'deck', deckName: 'Deck <img>', snapshot: snapshot() });
  return { editor, root, writeBarrier };
}
const acknowledged = request => ({ kind: 'acknowledged', scope: copy(request.scope), requestToken: request.requestToken, snapshot: snapshot(copy(request.definition), request.revision + 1, request.scope.accountId, request.scope.deckId) });

for (const name of ['all manual types', 'Unicode normalization', 'numeric boundaries', 'stable row order']) {
  test(`golden: ${name}`, async () => {
    const { normalizeTrackerDefinition } = await import('./tracker-profile-preview.js');
    const value = profile();
    if (name === 'Unicode normalization') { value.name = '  Cafe\u0301　👩🏽‍🚀  '; value.trackers[0].label = '😀'.repeat(60); }
    if (name === 'numeric boundaries') { value.trackers[0].defaults.count = Number.MIN_SAFE_INTEGER; value.trackers[3].defaults.C = Number.MAX_SAFE_INTEGER; }
    if (name === 'stable row order') value.trackers.reverse();
    assert.deepEqual(normalizeTrackerDefinition(value), normalizeTrackerProfile(value));
  });
}
test('golden: invalid shapes and exact numeric/Unicode/id/default boundaries reject like server', async () => {
  const { normalizeTrackerDefinition } = await import('./tracker-profile-preview.js');
  const mutations = [p => p.trackers[0].defaults.count = '', p => p.trackers[0].defaults.count = 1.5, p => p.trackers[0].defaults.count = Infinity,
    p => p.trackers[1].defaults.count = -1, p => delete p.trackers[3].defaults.C, p => p.trackers[3].defaults.X = 0,
    p => p.trackers.push(copy(p.trackers[3])), p => p.trackers[1].id = p.trackers[0].id, p => p.trackers[0].id = '1invalid',
    p => p.name = '😀'.repeat(81), p => p.trackers[0].label = '\u202eunsafe', p => p.name = '\ud800',
    p => p.extra = 1, p => p.trackers[0].extra = 1, p => p.trackers[1].splitTapped = 'false', p => p.trackers[0].defaults.count = Number.MAX_SAFE_INTEGER + 1,
    p => p.trackers.length = 0, p => p.trackers.length = 65, p => p.trackers.extra = true,
    p => Object.defineProperty(p.trackers[0], 'label', { get() { throw Error('accessor evaluated'); } }), p => p[Symbol('extra')] = 1];
  for (const mutate of mutations) { const value = profile(); mutate(value); assert.throws(() => normalizeTrackerProfile(value)); assert.throws(() => normalizeTrackerDefinition(value)); }
});
test('preview apply/adjust/reset/Clear mana never mutate definitions or other rows', async () => {
  const { createTrackerPreview } = await import('./tracker-profile-preview.js');
  const value = profile(), original = copy(value), preview = createTrackerPreview();
  preview.apply(value); value.trackers[0].label = 'later';
  preview.adjust('r-count', 'count', 1); preview.adjust('r-split', 'ready', -1); preview.clearMana();
  assert.equal(preview.getState().values['r-count'].count, -1);
  assert.deepEqual(preview.getState().values['r-mana'], { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 });
  assert.equal(preview.getState().values['r-token'].count, 3);
  assert.deepEqual(preview.getState().definition, original);
  preview.markStale(); assert.equal(preview.getState().stale, true);
  preview.reset(); assert.deepEqual(preview.getState().values, trackerDefaults(original));
  preview.clear(); assert.equal(preview.getState().definition, null);
});
test('submission detaches scope/definition, prevents duplicates and preserves newer typing', async () => {
  const response = deferred(); let submitted;
  const { editor } = await fixture({ saveSetup(request) { submitted = request; return response.promise; } });
  editor.setDraft(profile('submitted')); const pending = editor.save();
  assert.equal(editor.getState().pending, true); await editor.save();
  editor.setDraft(profile('newer')); assert.equal(submitted.definition.name, 'submitted');
  const ack = acknowledged(submitted); submitted.definition.name = 'callback mutated its input';
  response.resolve(ack); await pending;
  assert.equal(editor.getState().draft.name, 'newer'); assert.equal(editor.getState().dirty, true);
  assert.match(editor.getState().status, /unsaved/i); assert.equal(editor.getState().pending, false);
});
test('valid matching trusted ACK establishes baseline only for the submitted draft', async () => {
  const { editor } = await fixture({ saveSetup: async request => acknowledged(request) });
  editor.setDraft(profile('changed')); await editor.save();
  assert.equal(editor.getState().dirty, false); assert.equal(editor.getState().acknowledged.revision, 5);
});
for (const outcome of [undefined, null, false, {}, { kind: 'unknown' }, { kind: 'acknowledged' }]) {
  test(`unconfirmed ${JSON.stringify(outcome)} remains fenced across reopen and recreated controller`, async () => {
    let calls = 0; const shared = barrier();
    const { editor } = await fixture({ writeBarrier: shared, saveSetup: async () => { calls++; return outcome; } });
    editor.setDraft(profile('pending')); await editor.save(); assert.equal(editor.getState().blocked, true);
    editor.close({ discard: true }); await editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot() });
    await editor.save(); editor.dispose();
    const fresh = await fixture({ writeBarrier: shared, saveSetup: async () => { calls++; } });
    await fresh.editor.save(); assert.equal(calls, 1); assert.equal(fresh.editor.getState().blocked, true);
  });
}
test('A→B→A and close/reopen stale saves cannot overwrite or unlock a new draft', async () => {
  const response = deferred(); let submitted;
  const { editor } = await fixture({ saveSetup(request) { submitted = request; return response.promise; } });
  editor.setDraft(profile('old')); const pending = editor.save(); const oldGeneration = editor.getState().scope.openGeneration;
  editor.close({ discard: true }); await editor.open({ accountId: 'A', deckId: 'B', snapshot: snapshot(profile('B'), 0, 'A', 'B') });
  editor.close({ discard: true }); await editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot() });
  editor.setDraft(profile('current')); response.resolve(acknowledged(submitted)); await pending;
  assert.notEqual(editor.getState().scope.openGeneration, oldGeneration);
  assert.equal(editor.getState().draft.name, 'current'); assert.equal(editor.getState().blocked, true);
});
test('account switch/sign-out/dispose immediately clears private draft/preview/errors/DOM', async () => {
  const response = deferred(); let request;
  const { editor, root } = await fixture({ saveSetup(value) { request = value; return response.promise; } });
  editor.setDraft(profile('PRIVATE_SECRET')); editor.preview(); const pending = editor.save();
  editor.clearPrivate(); assert.equal(root.textContent, ''); assert.equal(editor.getState().draft, null); assert.equal(editor.getState().preview.definition, null);
  response.resolve(acknowledged(request)); await pending;
  assert.equal(root.textContent, ''); assert.equal(editor.getState().draft, null);
  await editor.open({ accountId: 'B', deckId: 'other', snapshot: snapshot(null, 0, 'B', 'other') });
  assert.doesNotMatch(root.textContent, /PRIVATE_SECRET/); editor.dispose(); assert.equal(root.textContent, '');
});
test('literal native form contract and unavailable save remain truthful', async () => {
  const { editor, root } = await fixture();
  assert.match(root.textContent, /Preview only — saving unavailable/); assert.match(root.textContent, /Deck <img>/);
  assert.equal(all(root).filter(n => n.tagName === 'FORM').length, 1);
  assert.equal(all(root).filter(n => n.getAttribute('role') === 'status').length, 1);
  for (const field of all(root).filter(n => n.tagName === 'INPUT' || n.tagName === 'SELECT')) assert.ok(all(root).some(n => n.tagName === 'LABEL' && n.getAttribute('for') === field.getAttribute('id')));
  for (const helper of all(root).filter(n => n.tagName === 'BUTTON' && n.textContent !== 'Save setup')) assert.equal(helper.getAttribute('type'), 'button');
  editor.preview(); assert.match(root.textContent, /Local preview — does not change your game\./);
  assert.equal(all(root).filter(n => n.tagName === 'IMG' || n.tagName === 'B').length, 0);
  assert.ok(button(root, 'Save setup').disabled);
});
test('raw partial numbers survive typing; submit focuses linked error; correction clears it', async () => {
  const { editor, root } = await fixture();
  const amount = input(root, 'r-count.count'); amount.value = '-'; amount.fire('input');
  assert.equal(editor.getState().draft.trackers[0].defaults.count, '-');
  editor.preview(); assert.equal(amount.getAttribute('aria-invalid'), 'true'); assert.equal(root.ownerDocument.activeElement, amount);
  amount.value = '-3'; amount.fire('input'); assert.equal(amount.getAttribute('aria-invalid'), 'false'); editor.preview();
  assert.equal(editor.getState().preview.values['r-count'].count, -3);
});
test('browser modules contain no Node/server/storage/network dependency; CSS is explicitly scoped', async () => {
  for (const name of ['tracker-profile-editor.js', 'tracker-profile-preview.js']) {
    const source = await readFile(new URL(name, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /node:|from ['"].*server|\bBuffer\b|\bfetch\s*\(|localStorage|sessionStorage|indexedDB|innerHTML|insertAdjacentHTML/);
  }
  const css = await readFile(new URL('tracker-profile-editor.css', import.meta.url), 'utf8');
  assert.match(css, /min-(?:block-size|height):\s*48px/); assert.match(css, /:focus-visible/);
  assert.doesNotMatch(css, /@import|position:\s*fixed|overflow-x:\s*hidden/);
});

test('editing preserves earlier preview values until explicit apply, including whole draft replacement', async () => {
  const { editor, root } = await fixture(); editor.preview();
  const increase = all(root).find(n => n.getAttribute('aria-label') === 'Increase Myr: Count'); increase.fire('click');
  assert.equal(editor.getState().preview.values['r-token'].count, 4);
  editor.setDraft(profile('later edit'));
  assert.equal(editor.getState().preview.values['r-token'].count, 4); assert.equal(editor.getState().preview.stale, true);
  assert.equal(editor.getState().draft.trackers[1].defaults.count, '3');
  button(root, 'Reset preview').fire('click'); assert.equal(editor.getState().preview.values['r-token'].count, 3);
});
test('retired form controls cannot mutate or submit a different account and are scrubbed', async () => {
  let calls = 0;
  const { editor, root } = await fixture({ saveSetup: async request => { calls++; return acknowledged(request); } });
  const retiredName = input(root, 'name'), retiredForm = all(root).find(n => n.tagName === 'FORM');
  editor.setDraft(profile('PRIVATE_SECRET')); const privateField = input(root, 'name');
  await editor.open({ accountId: 'B', deckId: 'other', snapshot: snapshot(profile('B'), 0, 'B', 'other') });
  retiredName.value = 'stale'; retiredName.fire('input'); retiredForm.fire('submit');
  assert.equal(editor.getState().draft.name, 'B'); assert.equal(calls, 0);
  assert.equal(privateField.value, '');
});
test('a load begun before a clean save cannot overwrite its ACK afterwards', async () => {
  const load = deferred(); const { createTrackerProfileEditor } = await import('./tracker-profile-editor.js');
  const editor = createTrackerProfileEditor({ container: container(), writeBarrier: barrier(), loadSetup: () => load.promise, saveSetup: async request => acknowledged(request) });
  const opening = editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot() });
  await editor.save(); load.resolve(snapshot(profile('older read'))); await opening;
  assert.equal(editor.getState().acknowledged.revision, 5); assert.notEqual(editor.getState().draft.name, 'older read');
});
for (const bad of [null, false, {}, { get: () => false, begin: () => true, release: () => true }, { get() { throw Error('fixture'); }, begin: () => true, release: () => true }, { get: () => 'ready', begin: () => false, release: () => true }, { get: () => 'ready', begin: () => true, release: () => true }]) {
  test('missing/malformed/failed/unretained host barrier sends no mutation and says unavailable', async () => {
    let calls = 0; const { editor } = await fixture({ writeBarrier: bad, saveSetup: async request => { calls++; return acknowledged(request); } });
    await editor.save(); assert.equal(calls, 0); assert.match(editor.getState().status, /unavailable/i);
  });
}
for (const mutate of [ack => delete ack.kind, ack => ack.requestToken = 'other', ack => ack.scope.openGeneration = 'other', ack => ack.snapshot.accountId = 'B', ack => ack.snapshot.definition.trackers.reverse(), ack => ack.snapshot.revision = 4, ack => ack.snapshot.writeState = 'unconfirmed']) {
  test('token/revision/current read or mismatched acknowledgement never proves exact-attempt success', async () => {
    const { editor } = await fixture({ saveSetup: async request => { const ack = acknowledged(request); mutate(ack); return ack; } });
    editor.setDraft(profile('submitted')); await editor.save(); assert.equal(editor.getState().blocked, true); assert.equal(editor.getState().dirty, true); assert.equal(editor.getState().acknowledged.revision, 4);
  });
}
test('stale loads, failures and dirty refreshes do not overwrite current text', async () => {
  const load = deferred(); const { createTrackerProfileEditor } = await import('./tracker-profile-editor.js');
  const editor = createTrackerProfileEditor({ container: container(), loadSetup: () => load.promise });
  const opening = editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot() }); editor.setDraft(profile('typed'));
  load.resolve(snapshot(profile('late load'))); await opening; assert.equal(editor.getState().draft.name, 'typed');
  const late = deferred(), loads = []; const other = createTrackerProfileEditor({ container: container(), loadSetup(request) { loads.push(request); return loads.length === 1 ? late.promise : Promise.resolve(snapshot(profile('new'), 2)); } });
  const oldOpen = other.open({ accountId: 'A', deckId: 'deck' }); other.close({ discard: true }); await other.open({ accountId: 'A', deckId: 'deck' });
  late.reject(Error('late failure')); await oldOpen; assert.equal(other.getState().draft.name, 'new'); assert.doesNotMatch(other.getState().status, /could not/);
});
test('terminal rejection preserves draft/preview and links current field errors without granting rights', async () => {
  const { editor, root } = await fixture({ saveSetup: async () => ({ kind: 'invalid', fieldErrors: { name: 'Choose a different setup name.' } }) });
  editor.setDraft(profile('mine')); editor.preview(); await editor.save();
  assert.equal(editor.getState().draft.name, 'mine'); assert.equal(editor.getState().preview.definition.name, 'mine');
  assert.equal(input(root, 'name').getAttribute('aria-invalid'), 'true'); assert.match(root.textContent, /Choose a different/); assert.equal(editor.getState().blocked, false);
});
test('vetted exact-attempt reconciliation only, ordinary resolved read stays fenced', async () => {
  let mode = 'read'; let saved;
  const { editor } = await fixture({ saveSetup: async request => { saved = request; return null; }, reconcileSave: async request => mode === 'read'
    ? { kind: 'resolved', scope: request.scope, snapshot: snapshot(saved.definition, 5) }
    : { kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken, resolution: 'acknowledged', snapshot: snapshot(saved.definition, 5) } });
  editor.setDraft(profile('submitted')); await editor.save(); await editor.reconcile(); assert.equal(editor.getState().blocked, true);
  editor.setDraft(profile('newer')); mode = 'receipt'; await editor.reconcile();
  assert.equal(editor.getState().blocked, false); assert.equal(editor.getState().draft.name, 'newer'); assert.equal(editor.getState().dirty, true);
});
test('row rename/order retain IDs; populated type replacement is explicit; one Mana pool', async () => {
  const { editor, root } = await fixture(); const ids = editor.getState().draft.trackers.map(row => row.id);
  const label = input(root, 'r-count.label'); label.value = 'renamed'; label.fire('input');
  const first = all(root).find(n => n.tagName === 'FIELDSET'); button(first, 'Move down').fire('click');
  assert.deepEqual(editor.getState().draft.trackers.map(row => row.id), [ids[1], ids[0], ids[2], ids[3]]);
  const select = all(root).find(n => n.getAttribute('name') === 'r-count.type'); select.value = 'split'; select.fire('change');
  assert.equal(editor.getState().draft.trackers[1].kind, 'count'); button(root, 'Replace tracker').fire('click');
  const row = editor.getState().draft.trackers[1]; assert.equal(row.splitTapped, true); assert.deepEqual(row.defaults, { ready: '0', tapped: '0' }); assert.notEqual(row.id, 'r-count');
});

test('saving unavailable or fenced remains visible after preview actions', async () => {
  const { editor, root } = await fixture(); editor.preview(); assert.match(root.textContent, /Preview only — saving unavailable/);
  button(root, 'Reset preview').fire('click'); assert.match(root.textContent, /Preview only — saving unavailable/);
});
test('keyboard reorder returns focus to the moved row', async () => {
  const { root } = await fixture(); const first = all(root).find(n => n.tagName === 'FIELDSET'); button(first, 'Move down').fire('click');
  assert.equal(root.ownerDocument.activeElement, input(root, 'r-count.label'));
});

test('golden: dense capacity, null-prototype maps, constructor IDs, negative zero and emoji maxima', async () => {
  const { normalizeTrackerDefinition } = await import('./tracker-profile-preview.js');
  const value = profile('😀'.repeat(80)); value.trackers = Array.from({ length: 64 }, (_, index) => ({ id: index === 0 ? 'constructor' : `r-${index}`, kind: 'count', label: '👩'.repeat(60), defaults: Object.assign(Object.create(null), { count: index === 0 ? -0 : Number.MAX_SAFE_INTEGER }) }));
  assert.deepEqual(normalizeTrackerDefinition(value), normalizeTrackerProfile(value)); assert.equal(Object.is(normalizeTrackerDefinition(value).trackers[0].defaults.count, -0), false);
  for (const mutate of [p => p.trackers.push({ ...p.trackers[1], id: 'extra' }), p => delete p.trackers[2], p => Object.setPrototypeOf(p.trackers[0], { inherited: true }), p => p.trackers[1].defaults.extra = 0, p => p.trackers[1].id = 'r'.repeat(49), p => p.trackers[1].label += 'x']) {
    const bad = copy(value); mutate(bad); assert.throws(() => normalizeTrackerProfile(bad)); assert.throws(() => normalizeTrackerDefinition(bad));
  }
});
test('Free and Plus fixtures emit the same complete manual definition without row-type restrictions', async () => {
  const results = [];
  for (const tier of ['free', 'plus']) { const { editor } = await fixture({ tier, saveSetup: async request => { results.push(copy(request.definition)); return acknowledged(request); } }); await editor.save(); }
  assert.deepEqual(results[0], profile()); assert.deepEqual(results[0], results[1]);
});
test('throwing begin dispatches nothing and release failure keeps the exact attempt fenced', async () => {
  let calls = 0; const first = await fixture({ writeBarrier: { get: () => 'ready', begin() { throw Error('begin'); }, release: () => true }, saveSetup: async () => { calls++; } });
  await first.editor.save(); assert.equal(calls, 0); assert.match(first.editor.getState().status, /unavailable/i);
  const shared = barrier(); shared.release = () => false;
  const second = await fixture({ writeBarrier: shared, saveSetup: async request => acknowledged(request) });
  await second.editor.save(); assert.equal(second.editor.getState().blocked, true); assert.equal(second.editor.getState().acknowledged.revision, 4);
});
test('duplicates dispatch once; callback input mutation cannot alter the retained submission', async () => {
  const response = deferred(); let calls = 0, request;
  const { editor } = await fixture({ saveSetup(value) { calls++; request = value; return response.promise; } });
  const pending = editor.save(); await editor.save(); assert.equal(calls, 1);
  const ack = acknowledged(request); request.scope.accountId = 'injected'; request.definition.trackers[0].defaults.count = 999;
  response.resolve(ack); await pending; assert.equal(editor.getState().dirty, false); assert.equal(editor.getState().acknowledged.definition.trackers[0].defaults.count, -2);
});
test('known denied/conflict and thrown or falsy rejections preserve work with truthful terminal state', async () => {
  for (const kind of ['denied', 'conflict', 'throw']) {
    const { editor, root } = await fixture({ saveSetup: async () => { if (kind === 'throw') throw false; return { kind }; } });
    editor.setDraft(profile('retained')); editor.preview(); await editor.save();
    assert.equal(editor.getState().draft.name, 'retained'); assert.equal(editor.getState().preview.definition.name, 'retained');
    assert.equal(editor.getState().blocked, kind === 'throw'); assert.doesNotMatch(root.textContent, /checkout|buy|upgrade/i);
  }
});
test('ordinary dirty close prompts but account switch/privacy teardown never prompts', async () => {
  const { editor, root } = await fixture(); editor.setDraft(profile('private')); assert.equal(editor.close(), false);
  assert.match(root.textContent, /Discard unsaved/); assert.equal(editor.getState().draft.name, 'private');
  await editor.open({ accountId: 'B', deckId: 'B', snapshot: snapshot(null, 0, 'B', 'B') });
  assert.equal(editor.getState().scope.accountId, 'B'); assert.equal(editor.getState().dirty, false);
  editor.setDraft(profile('another')); editor.dispose(); assert.equal(root.textContent, ''); assert.equal(await editor.open({ accountId: 'A', deckId: 'deck' }), false);
});
test('preview cannot underflow tokens/Mana, overflow safe counts or affect another row', async () => {
  const { createTrackerPreview } = await import('./tracker-profile-preview.js'); const preview = createTrackerPreview(); const value = profile();
  value.trackers[0].defaults.count = Number.MAX_SAFE_INTEGER; value.trackers[1].defaults.count = 0; preview.apply(value);
  assert.equal(preview.adjust('r-count', 'count', 1), false); assert.equal(preview.adjust('r-token', 'count', -1), false); assert.equal(preview.adjust('r-token', 'count', 2), false);
  assert.equal(preview.adjust('r-token', 'unknown', 1), false); assert.equal(preview.adjust('other', 'count', 1), false);
  assert.deepEqual(preview.getState().values, trackerDefaults(value));
});

test('callback envelopes reject arrays/accessors/extra fields safely and retain the barrier', async () => {
  const malformed = [() => Object.assign([], { kind: 'invalid' }), () => Object.defineProperty({}, 'kind', { get() { throw Error('kind getter'); } }),
    () => ({ kind: 'invalid', fieldErrors: Object.defineProperty({}, 'name', { get() { throw Error('field getter'); } }) }),
    request => ({ ...acknowledged(request), scope: Object.assign([], request.scope) }), request => ({ ...acknowledged(request), snapshot: Object.assign([], acknowledged(request).snapshot) }),
    request => ({ ...acknowledged(request), extra: 'malformed' })];
  for (const make of malformed) {
    const { editor } = await fixture({ saveSetup: async request => make(request) }); await assert.doesNotReject(editor.save());
    assert.equal(editor.getState().pending, false); assert.equal(editor.getState().blocked, true); assert.equal(editor.getState().acknowledged.revision, 4);
  }
});
test('a throwing barrier method accessor is unavailable without dispatch', async () => {
  let calls = 0; const host = Object.defineProperty({}, 'get', { get() { throw Error('get accessor'); } });
  const { editor } = await fixture({ writeBarrier: host, saveSetup: async () => { calls++; } }); await assert.doesNotReject(editor.save());
  assert.equal(calls, 0); assert.match(editor.getState().status, /unavailable/i);
});
test('clean delayed load never downgrades known revision or changes data at the same revision', async () => {
  const { createTrackerProfileEditor } = await import('./tracker-profile-editor.js');
  for (const revision of [3, 4]) {
    const load = deferred(), editor = createTrackerProfileEditor({ container: container(), loadSetup: () => load.promise });
    const opening = editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot(profile('known latest'), 4) });
    load.resolve(snapshot(profile('old observed state'), revision)); await opening;
    assert.equal(editor.getState().acknowledged.revision, 4); assert.equal(editor.getState().draft.name, 'known latest');
  }
});
test('clean delayed load marks retained preview as an earlier draft without resetting its values', async () => {
  const load = deferred(); const { createTrackerProfileEditor } = await import('./tracker-profile-editor.js'); const root = container();
  const editor = createTrackerProfileEditor({ container: root, loadSetup: () => load.promise });
  const opening = editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot(profile('before')) }); editor.preview();
  all(root).find(n => n.getAttribute('aria-label') === 'Increase Myr: Count').fire('click');
  load.resolve(snapshot(profile('after'), 5)); await opening;
  assert.equal(editor.getState().draft.name, 'after'); assert.equal(editor.getState().preview.definition.name, 'before'); assert.equal(editor.getState().preview.values['r-token'].count, 4); assert.equal(editor.getState().preview.stale, true);
});
test('vetted write-fence resolution cannot downgrade the known baseline', async () => {
  const response = deferred(); let request;
  const { editor } = await fixture({ saveSetup: async () => null, reconcileSave: value => { request = value; return response.promise; } });
  editor.setDraft(profile('pending')); await editor.save(); const checking = editor.reconcile();
  response.resolve({ kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken, resolution: 'write-fenced', snapshot: snapshot(profile('old'), 3) }); await checking;
  assert.equal(editor.getState().acknowledged.revision, 4); assert.equal(editor.getState().blocked, true);
});

test('stale reconciliation after reopen cannot release the previous barrier or mutate current state', async () => {
  const response = deferred(); let request;
  const { editor } = await fixture({ saveSetup: async () => null, reconcileSave: value => { request = value; return response.promise; } });
  editor.setDraft(profile('old')); await editor.save(); const checking = editor.reconcile();
  editor.close({ discard: true }); await editor.open({ accountId: 'A', deckId: 'deck', snapshot: snapshot(profile('current')) });
  response.resolve({ kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken, resolution: 'acknowledged', snapshot: snapshot(request.submitted.definition, 5) }); await checking;
  assert.equal(editor.getState().draft.name, 'current'); assert.equal(editor.getState().blocked, true); assert.equal(editor.getState().acknowledged.revision, 4);
});
test('a vetted write fence releases only its exact attempt and preserves unsaved text', async () => {
  const { editor } = await fixture({ saveSetup: async () => null, reconcileSave: async request => ({ kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken, resolution: 'write-fenced', snapshot: snapshot() }) });
  editor.setDraft(profile('keep me')); await editor.save(); await editor.reconcile();
  assert.equal(editor.getState().blocked, false); assert.equal(editor.getState().dirty, true); assert.equal(editor.getState().draft.name, 'keep me'); assert.doesNotMatch(editor.getState().status, /setup saved|cancelled/i);
});
test('malformed reconciliation and ordinary ready load never erase an unconfirmed write', async () => {
  const { editor } = await fixture({ saveSetup: async () => false, reconcileSave: async () => Object.defineProperty({}, 'kind', { get() { throw Error('kind'); } }) });
  await editor.save(); await assert.doesNotReject(editor.reconcile()); assert.equal(editor.getState().pending, false); assert.equal(editor.getState().blocked, true);
  const load = deferred(), { createTrackerProfileEditor } = await import('./tracker-profile-editor.js');
  const other = createTrackerProfileEditor({ container: container(), writeBarrier: barrier(), saveSetup: async request => acknowledged(request), loadSetup: () => load.promise });
  const opening = other.open({ accountId: 'A', deckId: 'deck', snapshot: { ...snapshot(), writeState: 'unconfirmed' } });
  load.resolve(snapshot()); await opening; assert.equal(other.getState().blocked, true);
});
test('matching ACK compares maps semantically while preserving tracker array order', async () => {
  const { editor } = await fixture({ saveSetup: async request => {
    const result = acknowledged(request); result.snapshot.definition = Object.fromEntries(Object.entries(result.snapshot.definition).reverse());
    result.snapshot.definition.trackers = result.snapshot.definition.trackers.map(row => ({ ...row, defaults: Object.fromEntries(Object.entries(row.defaults).reverse()) })); return result;
  } });
  await editor.save(); assert.equal(editor.getState().blocked, false); assert.equal(editor.getState().acknowledged.revision, 5);
});

test('detected release failure cannot be cleared by ordinary ready status from the host', async () => {
  for (const failure of ['false', 'throw']) {
    let calls = 0; const host = barrier(), actualRelease = host.release;
    host.release = marker => { actualRelease(marker); if (failure === 'throw') throw Error('release failed after write'); return false; };
    const { editor } = await fixture({ writeBarrier: host, saveSetup: async request => { calls++; return acknowledged(request); } });
    await editor.save(); assert.equal(editor.getState().pending, false); assert.equal(editor.getState().blocked, true);
    await editor.save(); assert.equal(calls, 1); assert.match(editor.getState().status, /unconfirmed/i);
  }
});

for (const outcome of ['acknowledged', 'invalid', 'denied', 'conflict', 'reconcile-acknowledged', 'reconcile-write-fenced']) {
  for (const transition of ['clearPrivate', 'account-switch', 'same-deck-reopen', 'new-pending']) {
    test(`release reentry: ${outcome} cannot overwrite ${transition}`, async () => {
      const host = barrier(), actualRelease = host.release, nextResponse = deferred();
      let editor, reentered = false, nextSave, nextRequest, calls = 0;
      const markers = [];
      host.release = marker => {
        markers.push(copy(marker));
        const released = actualRelease(marker);
        if (reentered) return released;
        reentered = true;
        if (transition === 'clearPrivate') editor.clearPrivate();
        else {
          const accountId = transition === 'same-deck-reopen' ? 'A' : 'B';
          const deckId = transition === 'same-deck-reopen' ? 'deck' : 'other';
          void editor.open({ accountId, deckId, discard: true, snapshot: snapshot(profile('New screen'), 20, accountId, deckId) });
          if (transition === 'new-pending') nextSave = editor.save();
        }
        return released;
      };
      const fixtureState = await fixture({
        writeBarrier: host,
        saveSetup: async request => {
          calls++;
          if (calls > 1) { nextRequest = request; return nextResponse.promise; }
          return outcome.startsWith('reconcile-') ? null : outcome === 'acknowledged' ? acknowledged(request) : { kind: outcome, fieldErrors: { name: 'Old field error' } };
        },
        reconcileSave: async request => ({ kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken,
          resolution: outcome.slice('reconcile-'.length), snapshot: snapshot(request.submitted.definition, 5) }),
      });
      editor = fixtureState.editor;
      editor.setDraft(profile('OLD_PRIVATE')); editor.preview();
      const oldGeneration = editor.getState().scope.openGeneration;
      await editor.save();
      if (outcome.startsWith('reconcile-')) await editor.reconcile();
      const state = editor.getState();
      assert.equal(markers.length, 1, 'The old completion releases only its captured marker once.');
      if (transition === 'clearPrivate') {
        assert.equal(state.scope, null); assert.equal(state.acknowledged, null); assert.equal(state.draft, null);
        assert.equal(state.status, ''); assert.equal(state.pending, false); assert.equal(fixtureState.root.textContent, '');
      } else {
        assert.notEqual(state.scope.openGeneration, oldGeneration); assert.equal(state.acknowledged.revision, 20);
        assert.equal(state.draft.name, 'New screen'); assert.equal(state.dirty, false); assert.equal(state.pending, transition === 'new-pending');
        assert.equal(state.preview.definition, null); assert.doesNotMatch(fixtureState.root.textContent, /OLD_PRIVATE|Old field error/);
        assert.equal(state.status, transition === 'new-pending' ? 'Saving setup…' : 'Setup ready.');
      }
      if (nextSave) {
        nextResponse.resolve(acknowledged(nextRequest)); await nextSave;
        assert.equal(editor.getState().acknowledged.revision, 21); assert.equal(editor.getState().pending, false);
        assert.equal(markers.length, 2); assert.notEqual(markers[0].requestToken, markers[1].requestToken);
      }
    });
  }
}
for (const operation of ['save', 'reconcile']) {
  for (const failure of ['false', 'throw']) {
    test(`release reentry: ${operation} ${failure} after teardown stays private`, async () => {
      const host = barrier(), actualRelease = host.release; let editor;
      host.release = marker => { actualRelease(marker); editor.clearPrivate(); if (failure === 'throw') throw Error('release after teardown'); return false; };
      const fixtureState = await fixture({ writeBarrier: host, saveSetup: async request => operation === 'save' ? acknowledged(request) : null,
        reconcileSave: async request => ({ kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken, resolution: 'acknowledged', snapshot: snapshot(request.submitted.definition, 5) }) });
      editor = fixtureState.editor; await editor.save(); if (operation === 'reconcile') await editor.reconcile();
      assert.equal(editor.getState().acknowledged, null); assert.equal(editor.getState().status, ''); assert.equal(editor.getState().draft, null); assert.equal(fixtureState.root.textContent, '');
    });
  }
}
for (const draftKind of ['clean-different-baseline', 'clean-same-baseline', 'invalid-partial', 'newer-typing']) {
  test(`write fence dirty state: ${draftKind}`, async () => {
    const response = deferred(); let request;
    const { editor, root } = await fixture({ saveSetup: async () => null, reconcileSave: value => { request = value; return response.promise; } });
    assert.equal(editor.getState().dirty, false); await editor.save(); const checking = editor.reconcile();
    if (draftKind === 'invalid-partial') { const amount = input(root, 'r-count.count'); amount.value = '-'; amount.fire('input'); }
    if (draftKind === 'newer-typing') editor.setDraft(profile('Newer typing'));
    const nextDefinition = draftKind === 'clean-same-baseline' ? profile() : profile('Other writer');
    response.resolve({ kind: 'resolved', scope: request.scope, requestToken: request.requestToken, attemptToken: request.submitted.requestToken, resolution: 'write-fenced', snapshot: snapshot(nextDefinition, 5) });
    await checking;
    const state = editor.getState(), expectedDirty = draftKind !== 'clean-same-baseline';
    assert.equal(state.acknowledged.definition.name, nextDefinition.name); assert.equal(state.dirty, expectedDirty);
    assert.doesNotMatch(state.status, /setup saved/i);
    if (draftKind === 'invalid-partial') assert.equal(state.draft.trackers[0].defaults.count, '-');
    if (draftKind === 'newer-typing') assert.equal(state.draft.name, 'Newer typing');
    assert.equal(editor.close(), !expectedDirty);
    if (expectedDirty) assert.match(root.textContent, /Discard unsaved/);
  });
}
