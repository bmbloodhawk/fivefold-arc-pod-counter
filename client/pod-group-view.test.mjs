import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPodGroupView, resolveMeetupTime } from './pod-group-view.mjs';
import { createPodGroupRequest } from './pod-group-request.mjs';
import { HISTORY_BATCH_SIZE } from './pod-history-loading.mjs';

const deferredView = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const settleView = async () => { for (let count = 0; count < 10; count++) await Promise.resolve(); };

test('meetup time rejects a nonexistent US spring-forward civil time', () => {
  assert.throws(() => resolveMeetupTime('2026-03-08', '02:30', 'America/Los_Angeles'));
});
class ViewEvents {
  listeners = new Map();
  addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(callback); }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback); }
  dispatchEvent(event) {
    if (!event || typeof event.type !== 'string') throw new TypeError('Fixture event requires a type.');
    event.target ??= this; event.preventDefault ??= function() { this.defaultPrevented = true; }; event.stopPropagation ??= function() { this.cancelBubble = true; };
    event.currentTarget = this; for (const callback of [...this.listeners.get(event.type) || []]) callback.call(this, event);
    this['on' + event.type]?.(event);
    if (event.bubbles !== false && !event.cancelBubble && this.parentNode) this.parentNode.dispatchEvent(event);
    return !event.defaultPrevented;
  }
}
function viewMatches(node, selector) {
  if (selector.includes(',')) return selector.split(',').some(part => viewMatches(node, part.trim()));
  const last = selector.trim().split(/\s+/).at(-1), tag = /^([a-z][\w-]*)/i.exec(last)?.[1];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  if (last.startsWith('#') && node.id !== last.slice(1)) return false;
  for (const name of [...last.matchAll(/\.([\w-]+)/g)].map(value => value[1])) if (!node.className.split(/\s+/).includes(name)) return false;
  for (const [, name, quoted, plain] of last.matchAll(/\[([\w-]+)(?:=(?:["']([^"']*)["']|([^\]]+)))?\]/g)) {
    if (!node.hasAttribute(name) || (quoted ?? plain) !== undefined && node.getAttribute(name) !== (quoted ?? plain)) return false;
  }
  if (last.endsWith(':disabled') && !node.disabled) return false;
  return true;
}
class ViewNode extends ViewEvents {
  constructor(tag, document) { super(); this.tagName = tag.toUpperCase(); this.nodeName = this.tagName; this.ownerDocument = document; this.parentNode = null; this.children = []; this.attributes = new Map(); this.dataset = {}; this.style = {}; this._text = ''; this.value = ''; this.disabled = false; this.hidden = false; this.className = ''; this.id = ''; this.type = ''; this.name = ''; this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 100; this.selectionStart = 0; this.selectionEnd = 0; }
  get childNodes() { return this.children; } get firstChild() { return this.children[0] ?? null; } get lastChild() { return this.children.at(-1) ?? null; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { for (const child of this.children) child.parentNode = null; this.children = []; this._text = String(value ?? ''); }
  set innerHTML(value) { if (value !== '') throw new Error('View fixture forbids HTML interpretation.'); this.replaceChildren(); } get innerHTML() { return this.textContent; }
  append(...nodes) { for (let node of nodes) { if (typeof node === 'string') { const text = new ViewNode('#text', this.ownerDocument); text.textContent = node; node = text; } node.remove(); node.parentNode = this; this.children.push(node); } }
  appendChild(node) { this.append(node); return node; }
  insertBefore(node, reference) { if (reference === null) return this.appendChild(node); node.remove(); const index = this.children.indexOf(reference); if (index < 0) throw new Error('Missing reference'); this.children.splice(index, 0, node); node.parentNode = this; return node; }
  prepend(...nodes) { const old = [...this.children]; this.replaceChildren(...nodes, ...old); }
  replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this._text = ''; this.append(...nodes); }
  remove() { if (this.parentNode) { const index = this.parentNode.children.indexOf(this); if (index >= 0) this.parentNode.children.splice(index, 1); this.parentNode = null; } }
  removeChild(node) { node.remove(); return node; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  get isConnected() { return this === this.ownerDocument.body || this.parentNode?.isConnected === true; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (['id', 'name', 'type', 'class'].includes(name)) this[name === 'class' ? 'className' : name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = String(value); }
  getAttribute(name) { if (['id', 'name', 'type', 'class'].includes(name)) return this[name === 'class' ? 'className' : name] || null; if (name.startsWith('data-')) return this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] ?? null; return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.getAttribute(name) !== null; } removeAttribute(name) { this.attributes.delete(name); }
  querySelectorAll(selector) { return descendants(this).filter(node => viewMatches(node, selector)); } querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { for (let node = this; node; node = node.parentNode) if (viewMatches(node, selector)) return node; return null; }
  get form() { return this.closest('form'); }
  get elements() { const controls = this.querySelectorAll('input,select,textarea,button'); controls.namedItem = name => controls.find(node => node.name === name || node.id === name) ?? null; return controls; }
  focus() { this.ownerDocument.activeElement = this; } blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  requestSubmit() { this.dispatchEvent({ type: 'submit', bubbles: true }); }
  click() { if (this.disabled) return; const event = { type: 'click', bubbles: true }; this.dispatchEvent(event); if (!event.defaultPrevented && this.tagName === 'BUTTON' && this.type !== 'button') this.form?.requestSubmit(); }
  scrollIntoView() {} getBoundingClientRect() { return { top: 0, bottom: this.clientHeight, height: this.clientHeight }; }
}
class ViewDocument extends ViewEvents {
  constructor() { super(); this.defaultView = new ViewEvents(); this.defaultView.Event = class { constructor(type, options = {}) { this.type = type; Object.assign(this, options); } }; this.visibilityState = 'visible'; this.hidden = false; this.body = new ViewNode('body', this); this.activeElement = this.body; }
  createElement(tag) { return new ViewNode(tag, this); }
  createTextNode(value) { const node = new ViewNode('#text', this); node.textContent = value; return node; }
  getElementById(id) { return this.body.querySelector('#' + id); }
  querySelectorAll(selector) { return this.body.querySelectorAll(selector); }
}
const descendants = root => root.children.flatMap(child => [child, ...descendants(child)]);
const viewButton = (root, name) => descendants(root).find(node => node.tagName === 'BUTTON' && node.textContent === name);
function viewField(root, label) {
  const nodes = descendants(root), control = nodes.find(node => ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName) && node.getAttribute('aria-label') === label);
  if (control) return control;
  const tag = nodes.find(node => node.tagName === 'LABEL' && (node._text + node.children.filter(child => !['INPUT', 'TEXTAREA', 'SELECT'].includes(child.tagName)).map(child => child.textContent).join('')) === label);
  return tag && (tag.htmlFor ? root.ownerDocument.getElementById(tag.htmlFor) : descendants(tag).find(node => ['INPUT', 'TEXTAREA', 'SELECT'].includes(node.tagName)));
}
function viewTimer() {
  let sequence = 0; const jobs = new Map();
  return { jobs, setTimeout(callback) { const id = ++sequence; jobs.set(id, callback); return id; }, clearTimeout(id) { jobs.delete(id); },
    fire() { const next = jobs.entries().next().value; if (!next) return Promise.resolve(); jobs.delete(next[0]); return Promise.resolve(next[1]()); } };
}
const viewId = (kind, letter) => (kind === 'meetup' ? 'plan_' : 'message_') + letter.repeat(64);
const viewMeeting = (title = 'Friday Commander') => ({ title, startsAt: Date.UTC(2026, 11, 3, 3), timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled' });
function viewEntry(letter, text, { kind = 'message', isMine = true, createdAt = 1000, revision = 1, actions } = {}) {
  return { id: viewId(kind, letter), kind, isMine, createdAt, updatedAt: createdAt, revision,
    content: kind === 'message' ? { text } : viewMeeting(text), author: { label: isMine ? 'Alice' : 'Bob' },
    actions: actions ?? { edit: isMine, cancel: isMine && kind === 'meetup', remove: isMine } };
}
const viewDTO = (entries = [], nextCursor = null) => ({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entries: structuredClone(entries), nextCursor } });
function viewFixture(entries = [], { nextCursor = null, root: suppliedRoot, opened } = {}) {
  const document = suppliedRoot?.ownerDocument ?? new ViewDocument(), root = suppliedRoot ?? document.createElement('main'); if (!root.isConnected) document.body.append(root);
  const calls = { history: [], create: [], edit: [], cancel: [], remove: [], retry: [], close: 0 }, behavior = {}; let current = true;
  const handle = { opened: opened ?? Promise.resolve(viewDTO(entries, nextCursor)), isCurrent: () => current,
    close() { calls.close++; current = false; } };
  for (const name of ['history', 'create', 'edit', 'cancel', 'remove', 'retry']) handle[name] = async (...args) => {
    calls[name].push(structuredClone(args)); if (behavior[name]) return behavior[name](...args);
    if (name === 'history') return viewDTO(entries.toReversed(), null);
    if (name === 'remove') return { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', id: args[0], removed: true } };
    const entry = name === 'create' ? viewEntry('c', args[0].kind === 'meetup' ? args[0].content.title : args[0].content.text, { kind: args[0].kind }) : structuredClone(entries.find(row => row.id === args[0]) ?? entries[0]);
    if (name === 'create') entry.content = structuredClone(args[0].content);
    if (name === 'edit') { entry.content = structuredClone(args[1].content); entry.revision = args[1].expectedRevision + 1; }
    if (name === 'cancel') { entry.content.status = 'cancelled'; entry.revision = args[1].expectedRevision + 1; }
    return { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry } };
  };
  const timer = viewTimer(); let ids = 0, backs = 0;
  const mount = options => mountPodGroupView({ root, handle, timer, createId: () => `view_request_${++ids}`, onBack: () => { backs++; }, ...options });
  return { document, root, handle, calls, behavior, timer, mount, setCurrent: value => { current = value; }, get backs() { return backs; } };
}

test('Discussions composers start hidden and their named buttons reveal only the matching form', async () => {
  const f = viewFixture(), mounted = f.mount({ discussions: true });
  const post = f.root.querySelector('.pod-group-composer'), meetup = f.root.querySelector('.pod-group-meetup');
  const share = viewButton(f.root, 'Share a post'), announce = viewButton(f.root, 'Announce a meetup');
  assert.ok(share); assert.ok(announce); assert.equal(post.hidden, true); assert.equal(meetup.hidden, true);
  await mounted.ready;
  for (const [trigger, form] of [[share, post], [announce, meetup]]) {
    assert.equal(trigger.type, 'button'); assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(f.document.getElementById(trigger.getAttribute('aria-controls')), form);
  }
  assert.notEqual(post.id, meetup.id);
  share.click(); assert.equal(post.hidden, false); assert.equal(meetup.hidden, true);
  assert.equal(share.getAttribute('aria-expanded'), 'true'); assert.equal(f.document.activeElement, viewField(post, 'Post'));
  share.click(); announce.click(); assert.equal(post.hidden, true); assert.equal(meetup.hidden, false);
  assert.equal(announce.getAttribute('aria-expanded'), 'true'); assert.equal(f.document.activeElement, viewField(meetup, 'Meetup title'));
  assert.equal(f.calls.create.length, 0); assert.equal(f.calls.history.length, 0); mounted.close();
});

test('Discussions toggling and switching composers retains the same nodes and independent unsent drafts', async () => {
  const f = viewFixture(), mounted = f.mount({ discussions: true }); await mounted.ready;
  const share = viewButton(f.root, 'Share a post'), announce = viewButton(f.root, 'Announce a meetup');
  share.click(); const post = viewField(f.root, 'Post'); post.value = 'Unsent post'; post.setSelectionRange(2, 6);
  share.click(); assert.equal(post.form.hidden, true); assert.equal(f.document.activeElement, share);
  announce.click(); const title = viewField(f.root, 'Meetup title'); title.value = 'Unsent meetup';
  const fields = title.form.querySelectorAll('input,select'); const values = fields.map((field, index) => field.value = 'draft_' + index);
  announce.click(); assert.equal(title.form.hidden, true); assert.equal(f.document.activeElement, announce);
  share.click(); assert.equal(viewField(f.root, 'Post'), post); assert.equal(post.value, 'Unsent post');
  assert.deepEqual([post.selectionStart, post.selectionEnd], [2, 6]);
  announce.click(); assert.equal(viewField(f.root, 'Meetup title'), title); assert.deepEqual(fields.map(field => field.value), values);
  assert.equal(post.form.hidden, false); assert.equal(title.form.hidden, false); mounted.close();
});

for (const gesture of ['Refresh', 'Load older']) test(`Discussions live updates and held ${gesture} settle rows while retaining disclosure and focused draft`, async () => {
  const f = viewFixture([viewEntry('a', 'Root')], { nextCursor: 'older_1' }), held = deferredView(); let hooks;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  const share = viewButton(f.root, 'Share a post'), announce = viewButton(f.root, 'Announce a meetup');
  share.click(); const post = viewField(f.root, 'Post'); post.value = 'Keep writing'; post.setSelectionRange(3, 3);
  hooks.onEntry(viewEntry('b', 'Live root')); assert.equal(f.document.activeElement, post);
  f.behavior.history = () => held.promise; viewButton(f.root, gesture).click();
  announce.click(); announce.click(); held.resolve(viewDTO([viewEntry('c', 'Refreshed root')])); await settleView();
  assert.equal(f.root.querySelector('.pod-group-history').textContent.includes('Refreshed root'), true);
  assert.equal(f.root.textContent.includes('Loading messages'), false); assert.equal(f.root.textContent.includes('Loading older messages'), false);
  assert.equal(viewField(f.root, 'Post'), post); assert.equal(post.value, 'Keep writing'); assert.equal(post.form.hidden, false);
  assert.equal(viewField(f.root, 'Meetup title').form.hidden, true); assert.equal(share.getAttribute('aria-expanded'), 'true');
  assert.equal(announce.getAttribute('aria-expanded'), 'false'); assert.equal(f.document.activeElement, announce);
  share.click(); hooks.onEntry(viewEntry('d', 'Next live root')); assert.equal(post.form.hidden, true);
  assert.equal(f.document.activeElement, share); mounted.close();
});

test('Discussions collapsed pending post preserves a newer draft and existing edit behavior', async () => {
  const parent = viewEntry('a', 'Original root'), f = viewFixture([parent]), held = deferredView();
  f.behavior.create = () => held.promise; const mounted = f.mount({ discussions: true }); await mounted.ready;
  const share = viewButton(f.root, 'Share a post'); share.click(); const post = viewField(f.root, 'Post');
  post.value = 'Submitted post'; post.form.requestSubmit(); share.click();
  post.value = 'Newer unsent post'; post.dispatchEvent({ type: 'input' });
  held.resolve({ ...viewDTO(), data: { podId: 'pod_view', entry: { ...viewEntry('c', 'Submitted post'), kind: 'post' } } }); await settleView();
  assert.equal(post.form.hidden, true); assert.equal(post.value, 'Newer unsent post'); assert.equal(f.calls.create.length, 1);
  share.click(); assert.equal(post.value, 'Newer unsent post');
  viewButton(f.root.querySelector('article'), 'Edit').click(); const editor = f.root.querySelector('.pod-group-editor').querySelector('form');
  assert.equal(editor.hidden, false); const text = viewField(editor, 'Post'); text.value = 'Edited root'; editor.requestSubmit(); await settleView();
  assert.equal(f.calls.edit.length, 1); assert.equal(f.root.querySelector('.pod-group-editor').children.length, 0);
  assert.equal(post.form.hidden, false); assert.equal(post.value, 'Newer unsent post'); mounted.close();
});

test('Discussions post error stays in compose and confirmed retry returns to the saved post', async () => {
  const f = viewFixture(), mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const post = viewField(f.root, 'Post'); post.value = 'Send this post';
  f.behavior.create = async () => { throw Object.assign(new Error(), { code: 'POD_GROUP_INPUT' }); };
  post.form.requestSubmit(); await settleView(); assert.equal(post.form.hidden, false); assert.equal(post.value, 'Send this post');
  assert.ok(f.root.textContent.includes('Check the fields'));
  delete f.behavior.create; post.form.requestSubmit(); await settleView();
  assert.equal(post.form.hidden, true); assert.equal(postScreen(f).hidden, true); assert.equal(post.value, ''); assert.equal(f.calls.create[1][0].kind, 'post'); mounted.close();
});

test('Discussions meetup validation and successful send retain disclosure and existing field reset behavior', async () => {
  const f = viewFixture(), mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Announce a meetup').click(); const title = viewField(f.root, 'Meetup title'), form = title.form;
  title.value = 'Friday Commander'; viewField(form, 'Time zone').value = 'UTC';
  form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0); assert.equal(form.hidden, false); assert.equal(title.value, 'Friday Commander');
  viewField(form, 'Date').value = '2026-12-11'; viewField(form, 'Time').value = '19:00'; viewField(form, 'Place').value = 'Local game shop';
  form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1); assert.equal(f.calls.create[0][0].kind, 'meetup');
  assert.equal(form.hidden, false); assert.equal(title.value, ''); assert.equal(viewField(form, 'Date').value, '');
  assert.equal(viewField(form, 'Time zone').value, 'UTC'); mounted.close();
});

test('Discussions account retirement wipes collapsed drafts and a replacement mount starts closed with unique controls', async () => {
  const f = viewFixture(); let authChange;
  const mounted = f.mount({ discussions: true, onAuthChange: callback => { authChange = callback; } }); await mounted.ready;
  const share = viewButton(f.root, 'Share a post'), announce = viewButton(f.root, 'Announce a meetup');
  share.click(); const post = viewField(f.root, 'Post'); post.value = 'PRIVATE_POST_DRAFT'; share.click();
  announce.click(); const title = viewField(f.root, 'Meetup title'); title.value = 'PRIVATE_MEETUP_DRAFT'; announce.click();
  const oldId = post.form.id; f.setCurrent(false); authChange(); await settleView();
  assert.equal(post.value, ''); assert.equal(title.value, ''); assert.equal(post.isConnected, false); assert.equal(f.root.children.length, 0);
  share.click(); announce.click(); assert.equal(post.form.hidden, true); assert.equal(title.form.hidden, true); assert.equal(f.calls.create.length, 0);
  const replacement = viewFixture([], { root: f.root }), next = replacement.mount({ discussions: true }); await next.ready;
  const nextPost = viewField(f.root, 'Post'); assert.equal(nextPost.form.hidden, true); assert.notEqual(nextPost.form.id, oldId);
  assert.equal(viewField(f.root, 'Meetup title').form.hidden, true); next.close(); mounted.close();
});

test('Discussions keeps anonymous markers in original physical order between mixed roots', async () => {
  const first = viewEntry('a', 'Newest', { createdAt: 3000 }), last = { ...viewEntry('c', 'Old post', { createdAt: 1000 }), kind: 'post', id: 'post_' + 'c'.repeat(64) };
  const marker = { id: 'plan_' + 'b'.repeat(64), kind: 'meetup', removed: true }, f = viewFixture([first, marker, last]);
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  assert.deepEqual(f.root.querySelector('.pod-group-history').children.map(el => el.dataset.entryId), [first.id, marker.id, last.id]);
  assert.ok(viewButton(f.root, 'Replies')); assert.ok(f.root.textContent.includes('Discussions')); mounted.close();
});

test('Discussions refresh preserves a legacy reply composer node, draft, focus and caret', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]);
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved: false, entries: [], nextCursor: null } });
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Replies').click(); await settleView();
  const input = viewField(f.root, 'Reply'); assert.ok(input); input.value = 'Unsent independent reply'; input.focus(); input.setSelectionRange(7, 7);
  input.dispatchEvent({ type: 'input' });
  f.behavior.history = async () => viewDTO([{ ...parent, revision: 2, content: { text: 'Changed root' } }]);
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(viewField(f.root, 'Reply'), input); assert.equal(input.value, 'Unsent independent reply'); assert.equal(f.document.activeElement, input);
  assert.equal(input.selectionStart, 7); mounted.close(); assert.equal(input.value, '');
});

test('Discussions live root removal redacts the root while retaining the independent reply panel', async () => {
  const parent = viewEntry('a', 'PRIVATE_REMOVED_ROOT'), f = viewFixture([parent]); let hooks;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved: false,
    entries: [{ ...viewEntry('b', 'Independent public reply'), id: 'comment_' + 'b'.repeat(64), kind: 'comment', parentId }], nextCursor: null } });
  const mounted = f.mount({ discussions: true }); await mounted.ready; viewButton(f.root, 'Replies').click(); await settleView();
  const panel = f.root.querySelector('.pod-replies'); assert.ok(panel);
  hooks.onEntry({ id: parent.id, kind: 'message', removed: true }); await settleView();
  assert.equal(f.root.querySelector('.pod-replies'), panel); assert.equal(panel.hidden, false);
  assert.equal(f.root.textContent.includes('PRIVATE_REMOVED_ROOT'), false); assert.ok(f.root.textContent.includes('Independent public reply'));
  assert.equal(viewField(f.root, 'Reply').disabled, true); mounted.close();
});

test('Discussions local root removal keeps the public reply thread and reply mutations use the shared owner', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), child = { ...viewEntry('b', 'Independent reply'), id: 'comment_' + 'b'.repeat(64), kind: 'comment', parentId: parent.id };
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved: false, entries: [child], nextCursor: null } });
  const created = [];
  f.handle.createComment = async (parentId, input) => { created.push({ parentId, input }); return { ...viewDTO([]), data: { podId: 'pod_view', parentId,
    entry: { ...child, id: 'comment_' + 'c'.repeat(64), content: input.content } } }; };
  f.handle.removeComment = async (parentId, id) => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, id, removed: true } });
  const mounted = f.mount({ discussions: true }); await mounted.ready; viewButton(f.root, 'Replies').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'New reply'; input.dispatchEvent({ type: 'input' }); input.form.requestSubmit(); await settleView();
  assert.equal(created[0].parentId, parent.id); assert.equal(input.value, ''); assert.ok(f.root.textContent.includes('New reply'));
  viewButton(f.root, 'Remove reply').click(); await settleView(); assert.equal(f.root.textContent.includes('Independent reply'), false);
  const panel = f.root.querySelector('.pod-replies'); viewButton(f.root, 'Remove').click(); await settleView();
  assert.equal(f.root.querySelector('.pod-replies'), panel); assert.equal(panel.hidden, false); assert.ok(f.root.textContent.includes('New reply')); mounted.close();
});

test('Discussions selected-parent live reply survives an older held reply-page response and keeps focused controls connected', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), held = deferredView(); let hooks;
  f.handle.comments = () => held.promise; f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const mounted = f.mount({ discussions: true }); await mounted.ready; viewButton(f.root, 'Replies').click();
  const child = { ...viewEntry('b', 'Live reply'), id: 'comment_' + 'b'.repeat(64), kind: 'comment', parentId: parent.id };
  hooks.onEntry(child); held.resolve({ ...viewDTO([]), data: { podId: 'pod_view', parentId: parent.id, parentRemoved: false, entries: [], nextCursor: null } }); await settleView();
  assert.ok(f.root.textContent.includes('Live reply'));
  const edit = viewButton(f.root, 'Edit reply'); edit.focus();
  hooks.onEntry({ ...child, id: 'comment_' + 'c'.repeat(64), content: { text: 'Another live reply' } }); await settleView();
  assert.equal(f.document.activeElement, edit); assert.equal(edit.isConnected, true); mounted.close();
});

test('Discussions latest history settlement keeps a reply draft that became protected while the read waited', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), held = deferredView();
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved: false, entries: [], nextCursor: null } });
  const mounted = f.mount({ discussions: true }); await mounted.ready; viewButton(f.root, 'Replies').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'Protected draft'; input.dispatchEvent({ type: 'input' });
  f.behavior.history = () => held.promise; viewButton(f.root, 'Refresh').click();
  held.resolve(viewDTO([viewEntry('d', 'Other root')])); await settleView();
  assert.equal(viewField(f.root, 'Reply'), input); assert.equal(input.value, 'Protected draft'); assert.ok(f.root.textContent.includes('Close replies')); mounted.close();
});

for (const sequence of ['body-marker', 'marker-body', 'body-marker-body']) test(`Discussions held history keeps removal terminal across ${sequence}`, async () => {
  const parent = viewEntry('a', 'PRIVATE_ORIGINAL_ROOT'), f = viewFixture([parent]), held = deferredView(); let hooks;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  f.behavior.history = () => held.promise; viewButton(f.root, 'Refresh').click();
  const stale = { ...parent, revision: 2, content: { text: 'PRIVATE_QUEUED_ROOT' } }, marker = { id: parent.id, kind: parent.kind, removed: true };
  for (const kind of sequence.split('-')) hooks.onEntry(kind === 'marker' ? marker : stale);
  held.resolve(viewDTO([parent])); await settleView();
  assert.equal(f.root.textContent.includes('PRIVATE_'), false); assert.ok(f.root.textContent.includes('Post removed'));
  f.behavior.history = async () => viewDTO([stale]); viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.root.textContent.includes('PRIVATE_'), false); mounted.close();
});

for (const delivery of ['live', 'older-page', 'latest-page', 'parentRemoved']) test(`Discussions ${delivery} marker clears only the removed root editor and preserves reply/global drafts`, async () => {
  const parent = viewEntry('a', 'PRIVATE_ROOT_EDITOR'), f = viewFixture([parent], { nextCursor: 'older_1' }); let hooks, parentRemoved = false;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved, entries: [], nextCursor: null } });
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Edit').click(); const rootEditor = f.root.querySelector('.pod-group-editor').querySelector('textarea'); assert.equal(rootEditor.value, 'PRIVATE_ROOT_EDITOR');
  viewButton(f.root, 'Replies').click(); await settleView();
  const panel = f.root.querySelector('.pod-replies'), reply = viewField(f.root, 'Reply'); reply.value = 'Independent reply draft'; reply.dispatchEvent({ type: 'input' }); reply.focus(); reply.setSelectionRange(6, 6);
  const global = f.root.querySelectorAll('form').find(form => form.getAttribute('aria-label') === 'Share a post').querySelector('textarea'); global.value = 'Unrelated global draft';
  const marker = { id: parent.id, kind: parent.kind, removed: true };
  if (delivery === 'live') hooks.onEntry(marker);
  else if (delivery === 'parentRemoved') { parentRemoved = true; viewButton(f.root, 'Refresh replies').click(); }
  else { f.behavior.history = async () => viewDTO([marker]); viewButton(f.root, delivery === 'older-page' ? 'Load older' : 'Refresh').click(); }
  await settleView();
  assert.equal(rootEditor.value, ''); assert.equal(rootEditor.isConnected, false); assert.equal(f.root.querySelector('.pod-group-editor').children.length, 0);
  assert.equal(f.root.textContent.includes('PRIVATE_ROOT_EDITOR'), false); assert.equal(f.root.querySelector('.pod-replies'), panel);
  assert.equal(reply.value, 'Independent reply draft'); assert.equal(f.document.activeElement, reply); assert.equal(reply.selectionStart, 6);
  assert.equal(reply.readOnly, true); assert.equal(reply.disabled, false); assert.equal(global.value, 'Unrelated global draft');
  f.behavior.history = async () => viewDTO([parent]); viewButton(f.root, 'Refresh').click(); await settleView(); assert.equal(f.root.textContent.includes('PRIVATE_ROOT_EDITOR'), false);
  mounted.close();
});

test('Discussions removing another root preserves the unrelated root edit fields', async () => {
  const removed = viewEntry('a', 'Removed root'), edited = viewEntry('b', 'Unrelated root edit'), f = viewFixture([removed, edited]); let hooks;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  const other = f.root.querySelectorAll('article').find(article => article.dataset.entryId === edited.id);
  viewButton(other, 'Edit').click(); const input = f.root.querySelector('.pod-group-editor').querySelector('textarea');
  input.value = 'Keep this unrelated draft'; input.focus(); input.setSelectionRange(5, 5);
  hooks.onEntry({ id: removed.id, kind: removed.kind, removed: true }); await settleView();
  assert.equal(input.isConnected, true); assert.equal(input.value, 'Keep this unrelated draft'); assert.equal(f.document.activeElement, input); assert.equal(input.selectionStart, 5);
  mounted.close();
});
test('meetup time resolves US repeated time only with an explicit earlier or later choice', () => {
  assert.throws(() => resolveMeetupTime('2026-11-01', '01:30', 'America/Los_Angeles'));
  assert.equal(resolveMeetupTime('2026-11-01', '01:30', 'America/Los_Angeles', 'earlier'), Date.UTC(2026, 10, 1, 8, 30));
  assert.equal(resolveMeetupTime('2026-11-01', '01:30', 'America/Los_Angeles', 'later'), Date.UTC(2026, 10, 1, 9, 30));
  assert.throws(() => resolveMeetupTime('2026-11-01', '01:30', 'America/Los_Angeles', 'both'));
});

test('meetup time handles Lord Howe half-hour gaps and folds', () => {
  assert.throws(() => resolveMeetupTime('2026-10-04', '02:15', 'Australia/Lord_Howe'));
  assert.throws(() => resolveMeetupTime('2026-04-05', '01:45', 'Australia/Lord_Howe'));
  assert.equal(resolveMeetupTime('2026-04-05', '01:45', 'Australia/Lord_Howe', 'earlier'), Date.UTC(2026, 3, 4, 14, 45));
  assert.equal(resolveMeetupTime('2026-04-05', '01:45', 'Australia/Lord_Howe', 'later'), Date.UTC(2026, 3, 4, 15, 15));
});

test('meetup time uses explicit zones across UTC dates and quarter-hour offsets', () => {
  assert.equal(resolveMeetupTime('2026-12-02', '19:00', 'America/Los_Angeles'), Date.UTC(2026, 11, 3, 3));
  assert.equal(resolveMeetupTime('2026-12-02', '19:00', 'Asia/Kathmandu'), Date.UTC(2026, 11, 2, 13, 15));
  assert.equal(resolveMeetupTime('2026-03-08', '03:30', 'America/Los_Angeles'), Date.UTC(2026, 2, 8, 10, 30));
});

test('meetup time rejects invalid dates clock values and zones instead of normalizing them', () => {
  for (const [date, time, zone] of [['2026-02-30', '12:00', 'UTC'], ['2025-02-29', '12:00', 'UTC'], ['2026-13-01', '12:00', 'UTC'],
    ['2026-00-01', '12:00', 'UTC'], ['2026-2-01', '12:00', 'UTC'], ['2026-12-02', '24:00', 'UTC'], ['2026-12-02', '12:60', 'UTC'],
    ['2026-12-02', '12:00', 'PRIVATE/Invalid']]) assert.throws(() => resolveMeetupTime(date, time, zone), `${date} ${time} ${zone}`);
});

test('Messages inside the Pod discussion leaves Back to its host and names the selected surface', async () => {
  const f = viewFixture(), mounted = f.mount({ showBack: false });
  try {
    await mounted.ready;
    const nodes = descendants(f.root);
    assert.equal(nodes.some(el => el.tagName === 'BUTTON' && el.textContent === 'Back'), false);
    assert.ok(nodes.some(el => /^H[1-6]$/.test(el.tagName) && el.textContent === 'Messages'));
    assert.ok(viewButton(f.root, 'Post meetup'));
  } finally { mounted.close(); }
});

test('conversation view renders literal text native composers and only permitted row controls', async () => {
  const f = viewFixture([viewEntry('a', '<img src=x onerror=PRIVATE()>'), viewEntry('b', 'Other author', { isMine: false, actions: { edit: false, cancel: false, remove: true } }),
    viewEntry('d', 'Own meeting', { kind: 'meetup' }), viewEntry('e', 'No edit', { revision: 128, actions: { edit: false, cancel: false, remove: true } })]), mounted = f.mount(); await mounted.ready;
  assert.ok(f.root.textContent.includes('<img src=x onerror=PRIVATE()>')); assert.equal(descendants(f.root).some(node => node.tagName === 'IMG'), false);
  assert.equal(viewField(f.root, 'Message').tagName, 'TEXTAREA'); assert.equal(viewField(f.root, 'Meetup title').tagName, 'INPUT');
  assert.equal(viewField(f.root, 'Date').type, 'date'); assert.equal(viewField(f.root, 'Time').type, 'time');
  for (const label of ['Time zone', 'Place type', 'Place', 'Repeated time']) assert.ok(viewField(f.root, label), label);
  for (const label of ['Back', 'Refresh', 'Load older', 'Newer messages', 'Post message', 'Post meetup']) assert.ok(viewButton(f.root, label), label);
  assert.equal(descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Edit').length, 2);
  assert.equal(descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Cancel meetup').length, 1);
  assert.equal(descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Remove').length, 4);
  assert.equal(f.calls.history.length, 0, 'A descending initial page was fetched again.');
  mounted.close();
});

test('conversation view preserves the descending initial page and its physical continuation without another read', async () => {
  const latest = viewEntry('b', 'Latest canonical row', { createdAt: 2000 }), f = viewFixture([latest], { nextCursor: 'latest-physical-cursor' });
  f.behavior.history = async options => { assert.equal(options.direction, 'desc'); assert.equal(options.cursor, 'latest-physical-cursor'); return viewDTO([]); };
  const mounted = f.mount(); await mounted.ready; assert.equal(f.calls.history.length, 0); assert.ok(f.root.textContent.includes('Latest canonical row'));
  assert.equal(viewButton(f.root, 'Load older').disabled, false); viewButton(f.root, 'Load older').click(); await settleView(); assert.equal(f.calls.history.length, 1); mounted.close();
});

test('conversation view native message submission captures text and preserves the separate meetup draft', async () => {
  const f = viewFixture(), mounted = f.mount(); await mounted.ready;
  const message = viewField(f.root, 'Message'), meetupTitle = viewField(f.root, 'Meetup title'); message.value = 'Literal <b>message</b>'; meetupTitle.value = 'Separate meetup draft';
  message.form.requestSubmit(); await settleView();
  assert.equal(f.calls.create.length, 1); assert.deepEqual(f.calls.create[0][0], { kind: 'message', createRequestId: 'view_request_1', content: { text: 'Literal <b>message</b>' } });
  assert.equal(message.value, ''); assert.equal(meetupTitle.value, 'Separate meetup draft'); mounted.close();
});

test('conversation view native meetup submission converts explicit civil time and typed place into one canonical input', async () => {
  const f = viewFixture(), mounted = f.mount(); await mounted.ready;
  for (const [label, value] of [['Meetup title', 'Wednesday Commander'], ['Date', '2026-12-02'], ['Time', '19:00'], ['Time zone', 'Asia/Kathmandu'], ['Place type', 'remote'], ['Place', 'SpellTable']]) viewField(f.root, label).value = value;
  viewField(f.root, 'Meetup title').form.requestSubmit(); await settleView();
  assert.equal(f.calls.create.length, 1); assert.deepEqual(f.calls.create[0][0], { kind: 'meetup', createRequestId: 'view_request_1', content: { title: 'Wednesday Commander', startsAt: Date.UTC(2026, 11, 2, 13, 15), timeZone: 'Asia/Kathmandu', place: { kind: 'remote', label: 'SpellTable' }, status: 'scheduled' } });
  mounted.close();
});
test('conversation view refresh preserves composer identity focus selection IME drafts and scroll', async () => {
  const f = viewFixture([viewEntry('a', 'Existing row')]), mounted = f.mount(); await mounted.ready;
  const message = viewField(f.root, 'Message'), meetup = viewField(f.root, 'Meetup title'), messageForm = message.form, meetupForm = meetup.form;
  message.value = 'Unsent 日本 draft'; meetup.value = 'Separate plan draft'; message.focus(); message.setSelectionRange(7, 9); message.dispatchEvent({ type: 'compositionstart', bubbles: true });
  const scroller = f.root.querySelector('.pod-group-history'); scroller.scrollTop = 37; f.root.scrollTop = 23; f.behavior.history = async () => viewDTO([viewEntry('b', 'Fresh canonical row', { createdAt: 2000 })]);
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(viewField(f.root, 'Message'), message); assert.equal(message.form, messageForm); assert.equal(viewField(f.root, 'Meetup title').form, meetupForm);
  assert.equal(message.value, 'Unsent 日本 draft'); assert.equal(meetup.value, 'Separate plan draft'); assert.equal(f.document.activeElement, message);
  assert.deepEqual([message.selectionStart, message.selectionEnd], [7, 9]); assert.equal(scroller.scrollTop, 37); assert.equal(f.root.scrollTop, 23);
  message.form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0, 'IME composition submitted an unfinished message.');
  message.dispatchEvent({ type: 'compositionend', bubbles: true }); message.form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1); mounted.close();
});

test('conversation view a pending message admits one submit and preserves newer writing after its acknowledgement', async () => {
  const f = viewFixture(), gate = deferredView(); f.behavior.create = () => gate.promise; const mounted = f.mount(); await mounted.ready;
  const message = viewField(f.root, 'Message'); message.value = 'Submitted draft'; message.form.requestSubmit(); await settleView(); message.form.requestSubmit(); await settleView();
  assert.equal(f.calls.create.length, 1); assert.equal(message.disabled, false); message.value = 'Newer writing'; message.setSelectionRange(5, 5);
  gate.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('c', 'Submitted draft') } }); await settleView();
  assert.equal(message.value, 'Newer writing'); assert.deepEqual([message.selectionStart, message.selectionEnd], [5, 5]); mounted.close();
});

test('a full latest page shows Sending then one confirmed row before any history read and keeps its physical continuation', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => viewEntry(String(i).padStart(2, '0'), 'Existing ' + i, { createdAt: 900 - i }));
  const saved = viewEntry('ff', 'New literal <post>', { createdAt: 1000 });
  const f = viewFixture(rows, { nextCursor: 'physical-20' }), ack = deferredView(), nextPage = deferredView();
  f.behavior.history = async ({ cursor }) => cursor === 'physical-20' ? nextPage.promise : viewDTO(rows, 'physical-20');
  f.behavior.create = () => ack.promise;
  const mounted = f.mount(); await mounted.ready;
  const draft = viewField(f.root, 'Message'); draft.value = saved.content.text; draft.form.requestSubmit();
  assert.match(f.root.textContent, /Sending/); assert.ok(f.root.textContent.includes(saved.content.text));
  assert.equal(f.root.querySelectorAll('article').length, 20);
  ack.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: saved } }); await settleView();
  assert.equal(f.calls.history.length, 0); assert.equal(f.root.textContent.includes('Sending'), false);
  assert.equal(f.root.querySelectorAll('article').length, 21);
  assert.deepEqual(f.root.querySelectorAll('article').map(el => el.dataset.entryId), [saved.id, ...rows.map(row => row.id)]);
  viewButton(f.root, 'Load older').click(); await settleView();
  assert.equal(f.calls.history.at(-1)[0].cursor, 'physical-20');
  assert.ok(f.root.textContent.includes(saved.content.text));
  nextPage.resolve(viewDTO([viewEntry('dd', 'Older history')], null)); await settleView();
  assert.equal(f.root.querySelectorAll('article').length, 22); assert.ok(f.root.textContent.includes('Older history'));
  f.behavior.history = async () => viewDTO([saved, ...rows.slice(0, 19)], 'new-boundary');
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.root.querySelectorAll('article').length, 20);
  assert.equal(f.root.querySelectorAll('article').filter(el => el.dataset.entryId === saved.id).length, 1);
  mounted.close();
});

test('appended older history and a confirmed send retain published rows without another read', async () => {
  const f = viewFixture([viewEntry('a', 'First')], { nextCursor: 'older' });
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Older page')], null);
  const mounted = f.mount(); await mounted.ready; viewButton(f.root, 'Load older').click(); await settleView();
  const message = viewField(f.root, 'Message'); message.value = 'Posted while browsing older messages'; message.form.requestSubmit(); await settleView();
  assert.ok(f.root.textContent.includes('Older page')); assert.ok(f.root.textContent.includes('First'));
  assert.ok(f.root.textContent.includes('Posted while browsing older messages'), 'The verified receipt is visible alongside appended history.');
  assert.equal(f.calls.history.length, 1); assert.equal(f.calls.history.at(-1)[0].cursor, 'older');
  assert.equal(f.root.textContent.split('Posted while browsing older messages').length - 1, 1);
  assert.equal(viewButton(f.root, 'Newer messages').hidden, true); mounted.close();
});

test('history growth keeps the focused draft at its previous position in the scrolling hub', async () => {
  const f = viewFixture([viewEntry('a', 'First')]), mounted = f.mount();
  await mounted.ready;
  const draft = viewField(f.root, 'Message'), history = f.root.querySelector('.pod-group-history');
  draft.focus(); f.root.scrollTop = 120;
  draft.getBoundingClientRect = () => ({ top: 100 + history.children.length * 40 - f.root.scrollTop, bottom: 140 + history.children.length * 40 - f.root.scrollTop });
  const top = draft.getBoundingClientRect().top;
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Second'), viewEntry('a', 'First')]);
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.document.activeElement, draft); assert.equal(draft.getBoundingClientRect().top, top);
  mounted.close();
});

test('conversation explicit Refresh admits one bounded read and idle time never fetches history', async () => {
  const f = viewFixture(), entered = deferredView(), gate = deferredView(); f.behavior.history = () => { entered.resolve(); return gate.promise; };
  const mounted = f.mount(); await mounted.ready; assert.equal(f.timer.jobs.size, 0); await f.timer.fire(); assert.equal(f.calls.history.length, 0);
  viewButton(f.root, 'Refresh').click(); await entered.promise;
  viewButton(f.root, 'Refresh').click(); viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.calls.history.length, 1); assert.equal(f.timer.jobs.size, 0);
  gate.resolve(viewDTO([])); await settleView(); assert.equal(f.timer.jobs.size, 0); mounted.close();
});

test('conversation view unknown mutation and a 429 retry retain the exact attempt and a newer draft', async () => {
  const f = viewFixture(); f.behavior.create = async () => { throw Object.assign(new Error('The change may have applied. Check the same request.'), { code: 'POD_GROUP_UNKNOWN' }); };
  let retries = 0; f.behavior.retry = async () => { if (++retries === 1) throw Object.assign(new Error('Try the same request later.'), { code: 'GROUP_HTTP_RATE_LIMIT' });
    return { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('c', 'Original uncertain draft') } }; };
  const mounted = f.mount(); await mounted.ready; const message = viewField(f.root, 'Message'); message.value = 'Original uncertain draft'; message.form.requestSubmit(); await settleView();
  const retry = viewButton(f.root, 'Retry same request'); assert.ok(retry && !retry.hidden); assert.equal(f.calls.create.length, 1); message.value = 'Newer unsent writing';
  retry.click(); await settleView(); assert.equal(f.calls.retry.length, 1); assert.ok(!viewButton(f.root, 'Retry same request').disabled); assert.equal(message.value, 'Newer unsent writing');
  viewButton(f.root, 'Retry same request').click(); await settleView(); assert.equal(f.calls.retry.length, 2); assert.equal(f.calls.create.length, 1); assert.equal(message.value, 'Newer unsent writing');
  assert.equal(f.calls.create[0][0].content.text, 'Original uncertain draft'); mounted.close();
});

test('conversation view edit keeps the captured revision and independent composers across a refresh', async () => {
  const original = viewEntry('a', 'Original meetup', { kind: 'meetup', revision: 4 }), f = viewFixture([original]), mounted = f.mount(); await mounted.ready;
  const composerMessage = viewField(f.root, 'Message'), composerTitle = viewField(f.root, 'Meetup title'); composerMessage.value = 'Unsent message'; composerTitle.value = 'Unsent meetup';
  viewButton(f.root, 'Edit').click(); await settleView(); const editor = viewButton(f.root, 'Save changes').form, title = viewField(editor, 'Meetup title');
  assert.equal(title.value, 'Original meetup'); title.value = 'Draft correction'; title.focus(); title.setSelectionRange(3, 7);
  const newer = structuredClone(original); newer.revision = 5; newer.content.title = 'Concurrent correction'; f.behavior.history = async () => viewDTO([newer]);
  viewButton(f.root, 'Refresh').click(); await settleView(); assert.equal(viewButton(f.root, 'Save changes').form, editor); assert.equal(title.value, 'Draft correction'); assert.deepEqual([title.selectionStart, title.selectionEnd], [3, 7]);
  f.behavior.edit = async () => { throw Object.assign(new Error('The saved revision changed.'), { code: 'GROUP_CONTENT_CONFLICT' }); };
  editor.requestSubmit(); await settleView(); assert.equal(f.calls.edit.length, 1); assert.equal(f.calls.edit[0][0], original.id); assert.equal(f.calls.edit[0][1].expectedRevision, 4);
  assert.equal(f.calls.edit[0][1].content.title, 'Draft correction'); assert.equal(composerMessage.value, 'Unsent message'); assert.equal(composerTitle.value, 'Unsent meetup');
  viewButton(f.root, 'Discard edit').click(); await settleView(); assert.equal(viewButton(f.root, 'Save changes'), undefined); assert.equal(composerTitle.value, 'Unsent meetup'); mounted.close();
});

test('conversation view cancel and remove use the canonical ID and revision without carrying edited content', async () => {
  const meeting = viewEntry('a', 'Owned plan', { kind: 'meetup', revision: 4 }), f = viewFixture([meeting]), mounted = f.mount(); await mounted.ready;
  viewButton(f.root, 'Cancel meetup').click(); await settleView(); assert.equal(f.calls.cancel.length, 1); assert.equal(f.calls.cancel[0][0], meeting.id);
  assert.deepEqual(Object.keys(f.calls.cancel[0][1]).sort(), ['expectedRevision', 'requestId']); assert.equal(f.calls.cancel[0][1].expectedRevision, 4);
  viewButton(f.root, 'Remove').click(); await settleView(); assert.deepEqual(f.calls.remove, [[meeting.id]]); mounted.close();
});

for (const lifecycle of ['Back', 'close', 'hidden', 'pagehide', 'auth']) {
  test(`conversation view ${lifecycle} ends owned work timers and subscriptions`, async () => {
    const f = viewFixture(); let authChange, unsubscribed = 0, unavailable = 0;
    const mounted = f.mount({ onAuthChange: callback => { authChange = callback; return () => { unsubscribed++; }; },
      onUnavailable: () => { assert.equal(f.root.textContent, ''); unavailable++; } }); await mounted.ready;
    if (lifecycle === 'Back') viewButton(f.root, 'Back').click();
    if (lifecycle === 'close') mounted.close();
    if (lifecycle === 'hidden') { f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' }); }
    if (lifecycle === 'pagehide') f.document.defaultView.dispatchEvent({ type: 'pagehide' });
    if (lifecycle === 'auth') { f.setCurrent(false); authChange(); }
    await settleView(); assert.equal(f.calls.close, 1); assert.equal(f.timer.jobs.size, 0); assert.equal(unsubscribed, 1);
    assert.equal(f.backs, lifecycle === 'Back' ? 1 : 0); const before = f.calls.history.length; viewButton(f.root, 'Refresh')?.click(); await f.timer.fire(); assert.equal(f.calls.history.length, before); mounted.close(); assert.equal(f.calls.close, 1);
    assert.equal(unavailable, ['hidden', 'pagehide', 'auth'].includes(lifecycle) ? 1 : 0);
  });
}

test('conversation teardown wipes private rows and drafts even when the host unsubscribe fails', async () => {
  const f = viewFixture([viewEntry('a', 'PRIVATE_ROW')]);
  const mounted = f.mount({ onAuthChange: () => () => { throw new Error('PRIVATE_HOST_ERROR'); } });
  await mounted.ready;
  const draft = viewField(f.root, 'Message'); draft.value = 'PRIVATE_DRAFT';
  assert.doesNotThrow(() => mounted.close());
  assert.equal(f.calls.close, 1); assert.equal(f.timer.jobs.size, 0);
  assert.equal(draft.value, ''); assert.equal(f.root.textContent, '');
});

test('conversation subscription setup failure retires the handle and leaves the host clear', async () => {
  const f = viewFixture([viewEntry('a', 'PRIVATE_OPEN')]);
  const mounted = f.mount({ onAuthChange: () => { throw new Error('PRIVATE_SUBSCRIPTION'); } });
  await mounted.ready;
  assert.equal(f.root.textContent, ''); assert.equal(f.calls.close, 1); assert.equal(f.timer.jobs.size, 0);
});

test('explicit Refresh keeps a focused row action keyboard-accessible while blocking duplicate work', async () => {
  const row = viewEntry('a', 'First row'), f = viewFixture([row]), gate = deferredView();
  const mounted = f.mount(); await mounted.ready;
  const edit = viewButton(f.root, 'Edit'); edit.focus();
  f.behavior.history = () => gate.promise;
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(edit.disabled, false); assert.equal(edit.getAttribute('aria-disabled'), 'true');
  edit.click(); assert.equal(viewButton(f.root, 'Save changes'), undefined);
  gate.resolve(viewDTO([row])); await settleView();
  assert.equal(f.document.activeElement, viewButton(f.root, 'Edit'));
  assert.notEqual(f.document.activeElement.getAttribute('aria-disabled'), 'true'); mounted.close();
});

for (const outcome of ['success', 'failure']) {
  test(`conversation view late ${outcome} and finally from an older root owner cannot repaint or unlock a newer mutation`, async () => {
    const first = viewFixture(), oldGate = deferredView(); first.behavior.create = () => oldGate.promise; const older = first.mount(); await older.ready;
    viewField(first.root, 'Message').value = 'Old pending draft'; viewField(first.root, 'Message').form.requestSubmit(); await settleView();
    const second = viewFixture([viewEntry('b', 'New view canonical row')], { root: first.root }), newGate = deferredView(); second.behavior.create = () => newGate.promise;
    const newer = second.mount(); await newer.ready; const message = viewField(second.root, 'Message'); message.value = 'New pending draft'; message.form.requestSubmit(); await settleView();
    assert.equal(viewButton(second.root, 'Post message').disabled, true);
    if (outcome === 'success') oldGate.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('g', 'PRIVATE_OLD_ACK') } });
    else oldGate.reject(Object.assign(new Error('Old request failed.'), { code: 'POD_GROUP_UNAVAILABLE' })); await settleView();
    assert.equal(first.calls.close, 1); assert.equal(first.timer.jobs.size, 0); assert.equal(second.root.textContent.includes('PRIVATE_OLD_ACK'), false);
    assert.equal(message.value, 'New pending draft'); assert.equal(viewButton(second.root, 'Post message').disabled, true);
    older.close(); assert.equal(second.calls.close, 0);
    newGate.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('f', 'New pending draft') } }); await settleView(); assert.equal(viewButton(second.root, 'Post message').disabled, false); newer.close();
  });
}
async function waitView(predicate) { for (let count = 0; count < 100 && !predicate(); count++) await settleView(); assert.ok(predicate(), 'Expected view state did not settle.'); }

test('conversation appended older pages retain physical cursors through empty pages without refilling', async () => {
  const f = viewFixture([viewEntry('d', 'Latest row')], { nextCursor: 'physical-latest' }); let reads = 0;
  f.behavior.history = async options => {
    assert.equal(options.direction, 'desc'); assert.equal(options.limit, HISTORY_BATCH_SIZE);
    if (++reads === 1) { assert.equal(options.cursor, 'physical-latest'); return viewDTO([], 'physical-empty'); }
    if (reads === 2) { assert.equal(options.cursor, 'physical-empty'); return viewDTO([viewEntry('b', 'Older survivor')], null); }
    assert.equal(options.cursor, null); return viewDTO([viewEntry('d', 'Latest row')], 'physical-latest');
  };
  const mounted = f.mount(); await mounted.ready; viewButton(f.root, 'Load older').click(); await settleView(); assert.equal(f.calls.history.length, 1); assert.equal(viewButton(f.root, 'Load older').disabled, false);
  assert.ok(f.root.textContent.includes('Latest row')); viewButton(f.root, 'Load older').click(); await settleView(); assert.equal(f.calls.history.length, 2); assert.ok(f.root.textContent.includes('Older survivor'));
  viewButton(f.root, 'Refresh').click(); await settleView(); assert.equal(f.calls.history.length, 3); assert.equal(f.root.textContent.includes('Older survivor'), false); mounted.close();
});

test('conversation view meetup form blocks a gap and requires a deliberate repeated-time choice', async () => {
  const f = viewFixture(), mounted = f.mount(); await mounted.ready;
  const values = [['Meetup title', 'DST meeting'], ['Date', '2026-03-08'], ['Time', '02:30'], ['Time zone', 'America/Los_Angeles'], ['Place', 'Local game shop']];
  for (const [label, value] of values) viewField(f.root, label).value = value;
  const form = viewField(f.root, 'Meetup title').form; form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0);
  viewField(f.root, 'Date').value = '2026-11-01'; viewField(f.root, 'Time').value = '01:30'; form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0);
  viewField(f.root, 'Repeated time').value = 'later'; form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.create[0][0].content.startsAt, Date.UTC(2026, 10, 1, 9, 30)); mounted.close();
});

test('conversation view a title-only edit of an existing folded instant preserves its exact canonical instant', async () => {
  const row = viewEntry('a', 'Folded meetup', { kind: 'meetup' }); row.content.startsAt = Date.UTC(2026, 10, 1, 9, 30);
  const f = viewFixture([row]), mounted = f.mount(); await mounted.ready; viewButton(f.root, 'Edit').click(); await settleView();
  const form = viewButton(f.root, 'Save changes').form; viewField(form, 'Meetup title').value = 'Only a title correction';
  form.requestSubmit(); await settleView(); assert.equal(f.calls.edit.length, 1); assert.equal(f.calls.edit[0][1].content.startsAt, row.content.startsAt); mounted.close();
});

test('conversation view a pending edit acknowledgement rebases its revision without changing a newer time draft', async () => {
  const row = viewEntry('a', 'Original meetup', { kind: 'meetup' }), f = viewFixture([row]), gate = deferredView(); let edits = 0;
  f.behavior.edit = async (id, input) => { if (++edits === 1) return gate.promise; return { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: { ...row, revision: 3, content: structuredClone(input.content) } } }; };
  const mounted = f.mount(); await mounted.ready; viewButton(f.root, 'Edit').click(); await settleView();
  const form = viewButton(f.root, 'Save changes').form, time = viewField(form, 'Time');
  time.value = '20:00'; time.dispatchEvent({ type: 'input', bubbles: true }); form.requestSubmit(); await settleView();
  assert.equal(f.calls.edit[0][1].content.startsAt, Date.UTC(2026, 11, 3, 4));
  time.value = '19:00'; time.dispatchEvent({ type: 'input', bubbles: true });
  gate.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: { ...row, revision: 2, content: { ...row.content, startsAt: Date.UTC(2026, 11, 3, 4) } } } }); await settleView();
  assert.equal(viewButton(f.root, 'Save changes').form, form); assert.equal(time.value, '19:00'); form.requestSubmit(); await settleView();
  assert.equal(f.calls.edit[1][1].expectedRevision, 2); assert.equal(f.calls.edit[1][1].content.startsAt, row.content.startsAt); mounted.close();
});

test('conversation view uses the actual accepted request handle for lost acknowledgement rate retry and a newer draft', async () => {
  const f = viewFixture(), lease = Object.freeze({ status: 'authorized', uid: 'alice', targetAccountId: 'acct_viewer', sessionKey: Object.freeze({}), hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
  const sent = [], creates = [], rows = []; let phase = 0;
  const reply = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  const controller = createPodGroupRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'local-fixture-token',
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body); sent.push({ url, body: options.body });
      if (url.endsWith('/open') || url.endsWith('/history')) return reply(200, viewDTO([...rows].reverse()));
      assert.ok(url.endsWith('/entries')); creates.push(options.body);
      if (++phase === 1) { const row = viewEntry('c', body.content.text); row.content = structuredClone(body.content); rows.push(row); throw new Error('Synthetic lost acknowledgement'); }
      if (phase === 2) return reply(429, { error: { code: 'GROUP_HTTP_RATE_LIMIT', message: 'Please retry later.' } });
      return reply(201, { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: structuredClone(rows[0]) } });
    } });
  const handle = controller.open('pod_view', { latest: true }); await handle.opened; const mounted = mountPodGroupView({ root: f.root, handle, onBack() {}, createId: () => 'actual_view_request_01', timer: f.timer }); await mounted.ready;
  const message = viewField(f.root, 'Message'); message.value = 'Original actual transport draft'; message.form.requestSubmit();
  await waitView(() => viewButton(f.root, 'Retry same request')?.hidden === false); message.value = 'Newer actual transport writing';
  viewButton(f.root, 'Retry same request').click(); await waitView(() => phase === 2 && !viewButton(f.root, 'Retry same request').disabled);
  viewButton(f.root, 'Retry same request').click(); await waitView(() => phase === 3 && !viewButton(f.root, 'Post message').disabled);
  assert.equal(message.value, 'Newer actual transport writing'); assert.equal(rows.length, 1); assert.equal(creates.length, 3); assert.ok(creates.every(body => body === creates[0]));
  assert.equal(JSON.parse(creates[0]).createRequestId, 'actual_view_request_01'); assert.equal(f.root.textContent.includes('Original actual transport draft'), true); mounted.close();
});
for (const phase of ['opened', 'history', 'create']) for (const outcome of ['success', 'failure']) {
  test(`conversation view late ${phase} ${outcome} cannot restore a retired owner or draft`, async () => {
    const gate = deferredView(), f = viewFixture([], phase === 'opened' ? { opened: gate.promise } : {});
    if (phase !== 'opened') f.behavior[phase] = () => gate.promise;
    const mounted = f.mount(); if (phase !== 'opened') await mounted.ready;
    const message = viewField(f.root, 'Message'); message.value = 'Retired private draft';
    if (phase === 'history') { viewButton(f.root, 'Refresh').click(); await settleView(); }
    if (phase === 'create') { message.form.requestSubmit(); await settleView(); }
    viewButton(f.root, 'Back').click(); assert.equal(message.value, ''); assert.equal(f.calls.close, 1); assert.equal(f.backs, 1);
    if (outcome === 'failure') gate.reject(Object.assign(new Error('This conversation changed.'), { code: 'POD_GROUP_STALE' }));
    else gate.resolve(phase === 'create' ? { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('d', 'PRIVATE_LATE_VIEW_BODY') } } : viewDTO([viewEntry('d', 'PRIVATE_LATE_VIEW_BODY')]));
    await mounted.ready; await settleView(); assert.equal(f.root.textContent.includes('PRIVATE_LATE_VIEW_BODY'), false); assert.equal(f.timer.jobs.size, 0); assert.equal(f.calls.close, 1);
  });
}

test('conversation view a failed handle guard after a held read clears drafts and retires without a separate lifecycle event', async () => {
  const f = viewFixture(), gate = deferredView(); f.behavior.history = () => gate.promise; const mounted = f.mount(); await mounted.ready;
  const message = viewField(f.root, 'Message'); message.value = 'Private obsolete draft'; viewButton(f.root, 'Refresh').click(); await settleView();
  f.setCurrent(false); gate.resolve(viewDTO([viewEntry('d', 'PRIVATE_STALE_HISTORY')])); await settleView();
  assert.equal(f.calls.close, 1); assert.equal(message.value, ''); assert.equal(f.root.textContent.includes('PRIVATE_STALE_HISTORY'), false); assert.equal(f.timer.jobs.size, 0); mounted.close();
});

test('conversation view preserves a newer intentional same-text draft after an older acknowledgement', async () => {
  const f = viewFixture(), gate = deferredView(); f.behavior.create = () => gate.promise; const mounted = f.mount(); await mounted.ready;
  const message = viewField(f.root, 'Message'); message.value = 'Same text'; message.form.requestSubmit(); await settleView();
  message.value = 'Different draft'; message.dispatchEvent({ type: 'input', bubbles: true }); message.value = 'Same text'; message.dispatchEvent({ type: 'input', bubbles: true });
  gate.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('c', 'Same text') } }); await settleView();
  assert.equal(message.value, 'Same text'); mounted.close();
});

test('conversation view changes to date time or zone require a fresh repeated-time choice', async () => {
  const f = viewFixture(), mounted = f.mount(); await mounted.ready; const fold = viewField(f.root, 'Repeated time');
  for (const label of ['Date', 'Time', 'Time zone']) { fold.value = 'later'; viewField(f.root, label).dispatchEvent({ type: 'input', bubbles: true }); assert.equal(fold.value, '', label); }
  mounted.close();
});

test('conversation foreground stream delivers peers and sender receipts without idle reads or duplicate rows', async () => {
  const f = viewFixture([viewEntry('a', 'Existing row')]), streams = [], ack = deferredView();
  f.handle.subscribe = (options, callbacks) => { const stream = { options, callbacks, closed: 0 }; streams.push(stream); return { close() { stream.closed++; } }; };
  const mounted = f.mount(); await mounted.ready;
  assert.equal(streams.length, 1); assert.deepEqual(streams[0].options, {}); assert.equal(f.timer.jobs.size, 0);
  const draft = viewField(f.root, 'Message'); draft.value = 'Newer draft'; draft.focus(); draft.setSelectionRange(2, 4);
  streams[0].callbacks.onEntry(viewEntry('b', 'Peer <literal> row', { isMine: false }));
  streams[0].callbacks.onEntry(viewEntry('d', 'Peer meetup', { kind: 'meetup', isMine: false }));
  assert.ok(f.root.textContent.includes('Peer <literal> row')); assert.ok(f.root.textContent.includes('Peer meetup'));
  assert.equal(f.document.activeElement, draft); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [2, 4]);
  f.behavior.create = () => ack.promise; draft.value = 'Sender row'; draft.form.requestSubmit(); await settleView();
  assert.ok(f.root.textContent.includes('Sending')); const saved = viewEntry('c', 'Sender row');
  streams[0].callbacks.onEntry(saved); ack.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: saved } }); await settleView();
  assert.equal(f.root.querySelectorAll('article').filter(el => el.dataset.entryId === saved.id).length, 1);
  streams[0].callbacks.onMissed(); await f.timer.fire(); await settleView(); assert.equal(f.calls.history.length, 0);
  assert.equal(viewButton(f.root, 'Post message').disabled, false);
  for (let index = 0; index < 25; index++) streams[0].callbacks.onEntry({ ...viewEntry('f', 'Bounded peer ' + index, { isMine: false }), id: 'message_' + index.toString(16).padStart(64, '0') });
  assert.equal(f.root.querySelectorAll('article').length, 21); assert.ok(f.root.textContent.includes('Choose Refresh')); assert.ok(f.root.textContent.includes('Existing row'));
  streams[0].callbacks.onClosed(); assert.equal(f.root.textContent, ''); assert.equal(f.calls.close, 1); assert.equal(streams[0].closed, 1);
  streams[0].callbacks.onEntry(viewEntry('e', 'PRIVATE_LATE_STREAM')); assert.equal(f.root.textContent, ''); mounted.close();
});

test('conversation explicit page reads retain intervening stream rows and older-page sends never fetch history', async () => {
  const f = viewFixture([viewEntry('a', 'Original page')]), streams = [], read = deferredView();
  f.handle.subscribe = (options, callbacks) => { streams.push(callbacks); return { close() {} }; };
  const mounted = f.mount(); await mounted.ready; f.behavior.history = () => read.promise;
  viewButton(f.root, 'Refresh').click(); await settleView(); const peer = viewEntry('b', 'Peer while page held'); streams[0].onEntry(peer);
  read.resolve(viewDTO([viewEntry('a', 'Original page')], 'physical-older')); await settleView();
  assert.ok(f.root.textContent.includes('Peer while page held'));
  f.behavior.history = async () => viewDTO([viewEntry('d', 'Older row')]); viewButton(f.root, 'Load older').click(); await settleView();
  streams[0].onEntry(viewEntry('e', 'Unseen latest peer')); assert.equal(f.root.textContent.includes('Unseen latest peer'), true);
  const before = f.calls.history.length; viewField(f.root, 'Message').value = 'Own older-page send'; viewField(f.root, 'Message').form.requestSubmit(); await settleView();
  assert.equal(f.calls.history.length, before); assert.ok(f.root.textContent.includes('Older row')); assert.ok(f.root.textContent.includes('Own older-page send'));
  const created = f.root.querySelectorAll('article').find(el => el.dataset.entryId === viewId('message', 'c'));
  viewButton(created, 'Remove').click(); await settleView(); streams[0].onEntry(viewEntry('c', 'Own older-page send'));
  assert.equal(f.root.querySelectorAll('article').some(el => el.dataset.entryId === viewId('message', 'c')), false); mounted.close();
});

test('Private meetup controls load only the chosen row and clear a late reply after account switch', async () => {
  const row = viewEntry('a', 'Friday plan', { kind: 'meetup', isMine: false }), f = viewFixture([row]);
  const waiting = deferredView(); let reads = 0;
  f.handle.challengeState = async (id, options) => { reads++; assert.equal(id, row.id); assert.deepEqual(options, { planRevision: row.revision }); return waiting.promise; };
  const mounted = f.mount({ challengeContext: { viewerMemberId: 'member_b', members: [] } }); await mounted.ready;
  assert.equal(reads, 0);
  viewButton(f.root, 'Private invitation').click();
  assert.equal(reads, 1);
  f.setCurrent(false);
  waiting.resolve({ data: { state: 'invited', version: 2, memberId: 'member_b' } }); await settleView();
  assert.equal(f.root.textContent, ''); assert.equal(f.calls.close, 1);
});

test('An organizer picks one active player before the private invitation lookup', async () => {
  const row = viewEntry('a', 'Friday plan', { kind: 'meetup', isMine: true }), f = viewFixture([row]);
  const reads = [], writes = [];
  f.handle.challengeState = async (id, options) => { reads.push([id, options]); return { data: { memberId: options.memberId, state: 'available', version: 1 } }; };
  f.handle.changeChallenge = async (id, input) => { writes.push([id, input]); return { data: { memberId: input.memberId, state: 'invited', version: 2 } }; };
  const mounted = f.mount({ challengeContext: { viewerMemberId: 'member_a', members: [{ id: 'member_b', name: 'Bob' }] } }); await mounted.ready;
  viewButton(f.root, 'Invite a player').click();
  assert.equal(reads.length, 0);
  const pick = f.root.querySelector('select[name="challengeMember"]'); pick.value = 'member_b'; pick.dispatchEvent({ type: 'change' }); await settleView();
  assert.deepEqual(reads, [[row.id, { planRevision: row.revision, memberId: 'member_b' }]]);
  viewButton(f.root, 'Send invitation').click(); assert.match(f.root.textContent, /Updating private invitation/); await settleView();
  assert.deepEqual(writes, [[row.id, { planRevision: row.revision, memberId: 'member_b', operation: 'invite', expectedVersion: 1, requestId: 'view_request_1' }]]);
  assert.match(f.root.textContent, /Invitation sent/); mounted.close();
});

test('A private ambiguous reply offers the same attempt in its own panel and clears on revised history', async () => {
  const row = viewEntry('a', 'Friday plan', { kind: 'meetup', isMine: false }), f = viewFixture([row]);
  f.handle.challengeState = async () => ({ data: { memberId: 'member_b', state: 'invited', version: 2 } });
  let writes = 0;
  f.handle.changeChallenge = async () => { writes++; throw Object.assign(new Error(), { code: 'POD_GROUP_UNKNOWN' }); };
  f.behavior.retry = async () => ({ data: { memberId: 'member_b', state: 'interested', version: 3 } });
  const mounted = f.mount({ challengeContext: { viewerMemberId: 'member_b', members: [] } }); await mounted.ready;
  viewButton(f.root, 'Private invitation').click(); await settleView();
  viewButton(f.root, 'Interested').click(); await settleView();
  const panel = f.root.querySelector('fieldset'); assert.match(panel.textContent, /may have applied/);
  const again = viewButton(panel, 'Retry same invitation update'); assert.equal(again.hidden, false); again.click();
  assert.match(panel.textContent, /Retrying the same private invitation update/); await settleView();
  assert.match(panel.textContent, /You marked yourself interested/); assert.equal(writes, 1); assert.equal(f.calls.retry.length, 1);
  f.behavior.history = async () => viewDTO([{ ...row, revision: row.revision + 1, content: { ...row.content, startsAt: row.content.startsAt + 3600000 } }]);
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.root.querySelector('fieldset'), null); assert.doesNotMatch(f.root.textContent, /You marked yourself interested/);
  mounted.close();
});

function bufferedMessagesFixture(entries, { rowHeight = 180, ...options } = {}) {
  const f = viewFixture(entries, options), frames = new Map(); let sequence = 0;
  f.root.className = 'competition-content'; f.root.getBoundingClientRect = () => ({ top: 0, bottom: 600 });
  f.document.defaultView.requestAnimationFrame = callback => { frames.set(++sequence, callback); return sequence; };
  f.document.defaultView.cancelAnimationFrame = id => frames.delete(id);
  const create = f.document.createElement.bind(f.document); f.document.createElement = tag => {
    const el = create(tag), original = el.getBoundingClientRect.bind(el);
    el.getBoundingClientRect = () => {
      const rows = f.root.querySelectorAll('article');
      if (tag === 'article') { const top = 100 + rows.indexOf(el) * rowHeight - f.root.scrollTop; return { top, bottom: top + rowHeight }; }
      if (el.textContent === 'Load older') { const top = 100 + rows.length * rowHeight - f.root.scrollTop; return { top, bottom: top + 44 }; }
      return original();
    };
    return el;
  };
  const paint = async () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); await settleView(); };
  const fill = async () => { for (let i = 0; i < 16; i++) await paint(); };
  return { ...f, paint, fill, frames };
}

test('Messages shows both of two messages automatically after first-row paint and preserves draft focus', async () => {
  const first = viewEntry('a', 'Newest', { createdAt: 2000 }), second = viewEntry('b', 'Second', { createdAt: 1000 });
  const f = bufferedMessagesFixture([first], { nextCursor: 'second' }), gate = deferredView(); f.behavior.history = () => gate.promise;
  const mounted = f.mount(); await mounted.ready;
  assert.equal(f.root.querySelectorAll('article').length, 1); assert.equal(f.calls.history.length, 0);
  const draft = viewField(f.root, 'Message'); draft.value = 'Unsent 日本'; draft.focus(); draft.setSelectionRange(2, 5);
  await f.paint(); assert.equal(f.calls.history.length, 0); await f.paint(); assert.equal(f.calls.history.length, 1);
  viewButton(f.root, 'Load older').click(); await f.paint(); assert.equal(f.calls.history.length, 1);
  gate.resolve(viewDTO([second])); await f.fill();
  assert.deepEqual(f.root.querySelectorAll('article').map(el => el.dataset.entryId), [first.id, second.id]);
  assert.equal(viewButton(f.root, 'Load older').hidden, true); assert.equal(f.calls.history.length, 1);
  assert.equal(f.document.activeElement, draft); assert.equal(draft.value, 'Unsent 日本'); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [2, 5]); mounted.close();
});

test('Messages automatic buffer adapts to long rows and caps short or empty pages at four reads', async t => {
  for (const [name, rowHeight, empty, expected] of [['long', 700, false, 1], ['short', 40, false, 4], ['empty', 40, true, 4]]) await t.test(name, async () => {
    const f = bufferedMessagesFixture([viewEntry('a', 'Newest', { createdAt: 20000 })], { nextCursor: 'page-1', rowHeight });
    f.behavior.history = async () => viewDTO(empty ? [] : Array.from({ length: 3 }, (_, i) => viewEntry(String.fromCharCode(98 + f.calls.history.length * 3 + i), 'Older', { createdAt: 19000 - f.calls.history.length * 100 - i })), 'page-' + (f.calls.history.length + 1));
    const mounted = f.mount(); await mounted.ready; await f.fill(); assert.equal(f.calls.history.length, expected);
    assert.equal(f.root.querySelectorAll('article').length, empty ? 1 : 1 + expected * 3); await f.fill(); assert.equal(f.calls.history.length, expected); mounted.close();
  });
});

test('Messages automatic failure waits for manual retry and keeps the exact cursor', async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Newest')], { nextCursor: 'failed-cursor' });
  f.behavior.history = async () => { throw new Error('Controlled failure'); };
  const mounted = f.mount(); await mounted.ready; await f.fill(); assert.equal(f.calls.history.length, 1);
  assert.ok(f.root.textContent.includes('Could not load older')); await f.fill(); assert.equal(f.calls.history.length, 1);
  f.behavior.history = async options => { assert.equal(options.cursor, 'failed-cursor'); return viewDTO([viewEntry('b', 'Manual retry')]); };
  viewButton(f.root, 'Load older').click(); await settleView(); await f.fill(); assert.equal(f.calls.history.length, 2); assert.ok(f.root.textContent.includes('Manual retry')); mounted.close();
});

test('Messages stale automatic read cannot restart a chain after a newer send changes the epoch', async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Newest')], { nextCursor: 'old-cursor' }), gate = deferredView(); f.behavior.history = () => gate.promise;
  const mounted = f.mount(); await mounted.ready; await f.paint(); await f.paint(); assert.equal(f.calls.history.length, 1);
  const draft = viewField(f.root, 'Message'); draft.value = 'New send'; draft.form.requestSubmit(); await settleView();
  gate.resolve(viewDTO([viewEntry('b', 'Stale older')], 'next-cursor')); await f.fill();
  assert.equal(f.calls.history.length, 1); assert.equal(f.root.textContent.includes('Stale older'), false); assert.ok(f.root.textContent.includes('New send')); mounted.close();
});

test('Messages history notices keep a focused draft fixed through two automatic reads', async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Newest')], { nextCursor: 'older-1', rowHeight: 40 });
  const gates = [deferredView(), deferredView()]; f.behavior.history = () => gates[f.calls.history.length - 1].promise;
  const mounted = f.mount(); await mounted.ready;
  const draft = viewField(f.root, 'Message'), notice = f.root.querySelector('.pod-group-history-status');
  draft.getBoundingClientRect = () => { const top = 300 + f.root.querySelectorAll('article').length * 40 + (notice.textContent ? 48 : 0) - f.root.scrollTop; return { top, bottom: top + 80 }; };
  draft.value = 'Unsent 日本 draft'; draft.focus(); draft.setSelectionRange(2, 5); draft.dispatchEvent({ type: 'compositionstart', bubbles: true });
  const before = draft.getBoundingClientRect().top;
  await f.paint(); await f.paint(); assert.equal(f.calls.history.length, 1);
  assert.equal(notice.textContent, 'Loading older messages…'); assert.equal(draft.getBoundingClientRect().top, before);
  gates[0].resolve(viewDTO([viewEntry('b', 'Older one', { createdAt: 900 })], 'older-2'));
  for (let count = 0; count < 5 && f.calls.history.length < 2; count++) await f.paint();
  assert.equal(f.calls.history.length, 2); assert.equal(draft.getBoundingClientRect().top, before);
  assert.equal(f.calls.history[1][0].cursor, 'older-2'); assert.equal(notice.textContent, 'Loading older messages…');
  gates[1].resolve(viewDTO([viewEntry('c', 'Older two', { createdAt: 800 })])); await f.fill();
  assert.equal(notice.textContent, ''); assert.equal(draft.getBoundingClientRect().top, before);
  assert.equal(viewField(f.root, 'Message'), draft); assert.equal(f.document.activeElement, draft);
  assert.equal(draft.value, 'Unsent 日本 draft'); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [2, 5]);
  assert.equal(f.calls.history.length, 2); draft.dispatchEvent({ type: 'compositionend', bubbles: true }); mounted.close();
});

test('Messages history notices keep a focused draft fixed through failure and retry', async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Newest')], { nextCursor: 'retry-cursor', rowHeight: 40 });
  const failed = deferredView(), retried = deferredView(); f.behavior.history = () => failed.promise;
  const mounted = f.mount(); await mounted.ready;
  const draft = viewField(f.root, 'Message'), notice = f.root.querySelector('.pod-group-history-status');
  draft.getBoundingClientRect = () => { const top = 300 + f.root.querySelectorAll('article').length * 40
    + (notice.textContent.startsWith('Could not') ? 96 : notice.textContent ? 48 : 0) - f.root.scrollTop; return { top, bottom: top + 80 }; };
  draft.value = 'Keep error draft'; draft.focus(); draft.setSelectionRange(4, 7); const before = draft.getBoundingClientRect().top;
  await f.paint(); await f.paint(); assert.equal(draft.getBoundingClientRect().top, before);
  failed.reject(new Error('Controlled failure')); await f.fill();
  assert.match(notice.textContent, /Could not load older/); assert.equal(draft.getBoundingClientRect().top, before); assert.equal(f.calls.history.length, 1);
  f.behavior.history = options => { assert.equal(options.cursor, 'retry-cursor'); return retried.promise; };
  viewButton(f.root, 'Load older').click(); assert.equal(draft.getBoundingClientRect().top, before);
  retried.resolve(viewDTO([viewEntry('b', 'Recovered older')])); await f.fill();
  assert.equal(notice.textContent, ''); assert.equal(draft.getBoundingClientRect().top, before); assert.equal(f.calls.history.length, 2);
  assert.equal(f.document.activeElement, draft); assert.equal(draft.value, 'Keep error draft'); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [4, 7]); mounted.close();
});

for (const offscreenDraft of [false, true]) test(`History notices retain the reader anchor when no visible draft takes priority (offscreen focus ${offscreenDraft})`, async () => {
  const first = viewEntry('a', 'Reader row', { createdAt: 1000 }), f = bufferedMessagesFixture([first], { nextCursor: 'older', rowHeight: 40 });
  const held = deferredView(); let stream; f.behavior.history = () => held.promise;
  f.handle.subscribe = (_scope, hooks) => { stream = hooks; return { close() {} }; };
  const mounted = f.mount(); await mounted.ready;
  if (offscreenDraft) { const draft = viewField(f.root, 'Message'); draft.focus(); draft.getBoundingClientRect = () => ({ top: 800, bottom: 880 }); }
  const reader = f.root.querySelector('article'), before = reader.getBoundingClientRect().top;
  await f.paint(); await f.paint(); assert.equal(reader.getBoundingClientRect().top, before);
  stream.onEntry(viewEntry('b', 'Newer live row', { createdAt: 2000 }));
  held.resolve(viewDTO([viewEntry('c', 'Older row', { createdAt: 900 })])); await f.fill();
  assert.equal(reader.getBoundingClientRect().top, before); assert.equal(f.root.scrollTop, 40); mounted.close();
});

test('Messages captures anchor priority before a loading notice moves a focused draft', async t => {
  for (const visible of [false, true]) await t.test('draft initially visible=' + visible, async () => {
  const first = viewEntry('a', 'Reading newest', { createdAt: 3000 }), peer = viewEntry('b', 'Live peer', { createdAt: 4000 }), older = viewEntry('c', 'Older', { createdAt: 2000 });
  const f = bufferedMessagesFixture([first], { nextCursor: 'older' }), gate = deferredView(); let stream;
  f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; }; f.behavior.history = () => gate.promise;
  const mounted = f.mount(); await mounted.ready; await f.paint(); await f.paint(); assert.equal(f.calls.history.length, 1);
  const status = f.root.querySelectorAll('[role="status"]')[1], draft = viewField(f.root, 'Message'), list = f.root.querySelector('.pod-group-history');
  draft.getBoundingClientRect = () => { const top = (visible ? 300 : 400) + list.children.length * 180 + (status.textContent ? 48 : 0) - f.root.scrollTop; return { top, bottom: top + 80 }; };
  draft.value = 'Retained near-edge draft'; draft.focus(); draft.setSelectionRange(9, 9);
  const reader = list.children[0], before = reader.getBoundingClientRect().top, draftBefore = draft.getBoundingClientRect().top; assert.equal(draftBefore, visible ? 528 : 628);
  stream.onEntry(peer); gate.resolve(viewDTO([older])); await f.fill();
  if (visible) assert.equal(draft.getBoundingClientRect().top, draftBefore);
  else { assert.equal(reader.getBoundingClientRect().top, before); assert.equal(f.root.scrollTop, 180); }
  assert.equal(f.document.activeElement, draft); assert.equal(draft.value, 'Retained near-edge draft'); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [9, 9]); mounted.close();
  });
});

test('Messages held automatic reads cannot repaint or continue after account, navigation or visibility retirement', async t => {
  for (const kind of ['account', 'navigation', 'hidden', 'background']) await t.test(kind, async () => {
    const f = bufferedMessagesFixture([viewEntry('a', 'Private newest')], { nextCursor: 'old-cursor' }), gate = deferredView(); f.behavior.history = () => gate.promise;
    let foreground = true; const mounted = f.mount({ isForeground: () => foreground }); await mounted.ready; await f.paint(); await f.paint(); assert.equal(f.calls.history.length, 1);
    if (kind === 'account') f.setCurrent(false);
    if (kind === 'navigation') mounted.close();
    if (kind === 'hidden') { f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' }); }
    if (kind === 'background') foreground = false;
    gate.resolve(viewDTO([viewEntry('b', 'Private late')], 'next-cursor')); await f.fill();
    assert.equal(f.calls.history.length, 1); assert.equal(f.root.textContent, ''); assert.equal(f.frames.size, 0); assert.equal(f.calls.close, 1);
  });
});

test('Messages renders an already descending latest open immediately without a second physical read', { timeout: 5000 }, async () => {
  const newest = viewEntry('a', 'Latest first', { createdAt: 3000 }), older = viewEntry('b', 'Latest second', { createdAt: 2000 });
  const f = viewFixture([newest, older], { nextCursor: 'physical-open' }); f.behavior.history = () => assert.fail('Opening fetched history again.');
  const mounted = f.mount(); await mounted.ready;
  assert.equal(f.calls.history.length, 0); assert.deepEqual(f.root.querySelectorAll('article').map(el => el.dataset.entryId), [newest.id, older.id]);
  const load = viewButton(f.root, 'Load older'); assert.ok(load); assert.equal(load.disabled, false);
  assert.ok(descendants(f.root).indexOf(load) > descendants(f.root).indexOf(f.root.querySelector('.pod-group-history'))); mounted.close();
});

test('Messages appends physical older pages and retains its exact cursor through empty pages and errors', { timeout: 5000 }, async () => {
  const first = viewEntry('a', 'Published latest', { createdAt: 3000 }), last = viewEntry('b', 'Published older', { createdAt: 1000 });
  const f = viewFixture([first], { nextCursor: 'physical-first' }); let reads = 0;
  f.behavior.history = async options => {
    if (++reads === 1) { assert.equal(options.cursor, 'physical-first'); return viewDTO([], 'physical-empty'); }
    assert.equal(options.cursor, 'physical-empty'); if (reads === 2) throw new Error('PRIVATE_OLDER_FAILURE');
    return viewDTO([last, first]);
  };
  const mounted = f.mount(); await mounted.ready;
  viewButton(f.root, 'Load older').click(); await settleView(); assert.ok(f.root.textContent.includes('Published latest')); assert.equal(viewButton(f.root, 'Load older').disabled, false);
  viewButton(f.root, 'Load older').click(); await settleView(); assert.ok(f.root.textContent.includes('Published latest')); assert.equal(viewButton(f.root, 'Load older').disabled, false); assert.equal(f.root.textContent.includes('PRIVATE'), false);
  viewButton(f.root, 'Load older').click(); await settleView();
  assert.deepEqual(f.root.querySelectorAll('article').map(el => el.dataset.entryId), [first.id, last.id]); assert.equal(viewButton(f.root, 'Load older').hidden, true);
  assert.equal(f.calls.history.length, 3); mounted.close();
});

test('Messages merges buffered live rows with a held older page without double reads or disturbing drafts', { timeout: 5000 }, async () => {
  const first = viewEntry('a', 'Published latest', { createdAt: 3000 }), peer = viewEntry('b', 'Live while older waits', { createdAt: 4000 }), last = viewEntry('d', 'Older retained', { createdAt: 1000 });
  const f = viewFixture([first], { nextCursor: 'physical-older' }), gate = deferredView(); let stream;
  f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; }; f.behavior.history = () => gate.promise;
  const mounted = f.mount(); await mounted.ready; const draft = viewField(f.root, 'Message'); draft.value = 'Unsent 日本'; draft.focus(); draft.setSelectionRange(2, 5); f.root.scrollTop = 61;
  const load = viewButton(f.root, 'Load older'); load.click(); load.click(); await settleView(); assert.equal(f.calls.history.length, 1); stream.onEntry(peer);
  gate.resolve(viewDTO([last, peer])); await settleView();
  assert.deepEqual(f.root.querySelectorAll('article').map(el => el.dataset.entryId), [peer.id, first.id, last.id]); assert.equal(f.document.activeElement, draft); assert.equal(draft.value, 'Unsent 日本'); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [2, 5]); assert.equal(f.root.scrollTop, 61);
  draft.form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1); assert.equal(f.calls.history.length, 1); mounted.close();
});

test('Messages bounded windows need explicit continuation and preserve edits plus composer drafts', { timeout: 5000 }, async () => {
  const first = viewEntry('a', 'Window latest', { createdAt: 5000 }), f = viewFixture([first], { nextCursor: 'physical-1' });
  f.behavior.history = async options => options.cursor === null ? viewDTO([first], 'physical-1') : viewDTO([viewEntry(String(f.calls.history.length), 'Older page ' + f.calls.history.length, { createdAt: 5000 - 100 * f.calls.history.length })], 'physical-' + (f.calls.history.length + 1));
  const mounted = f.mount(); await mounted.ready; const draft = viewField(f.root, 'Message'); draft.value = 'Global unsent draft';
  for (let page = 0; page < 4; page++) { viewButton(f.root, 'Load older').click(); await settleView(); }
  assert.equal(f.calls.history.length, 4); assert.equal(f.root.querySelectorAll('article').length, 5); assert.equal(viewButton(f.root, 'Load older').hidden, false);
  const continueButton = viewButton(f.root, 'Continue to older messages'); assert.ok(continueButton);
  viewButton(f.root, 'Edit').click(); const edit = viewButton(f.root, 'Save changes').form; continueButton.click(); await settleView(); assert.equal(f.calls.history.length, 4); assert.equal(viewButton(f.root, 'Save changes').form, edit);
  viewButton(f.root, 'Discard edit').click(); continueButton.click(); await settleView(); assert.equal(f.calls.history.length, 5); assert.equal(f.root.textContent.includes('Window latest'), false); assert.equal(draft.value, 'Global unsent draft');
  viewButton(f.root, 'Newer messages').click(); await settleView(); assert.equal(f.calls.history.at(-1)[0].cursor, null); assert.ok(f.root.textContent.includes('Window latest')); assert.equal(draft.value, 'Global unsent draft'); mounted.close();
});

test('Messages bounded newer navigation still admits authorized live overlays in an older window', { timeout: 5000 }, async () => {
  const f = viewFixture([viewEntry('a', 'Initial latest', { createdAt: 9000 })], { nextCursor: 'physical-start' }); let stream;
  f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; };
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Retained older window', { createdAt: 1000 })], 'physical-' + f.calls.history.length);
  const mounted = f.mount(); await mounted.ready;
  for (let window = 0; window < 21; window++) { for (let page = 0; page < 4; page++) { viewButton(f.root, 'Load older').click(); await settleView(); } viewButton(f.root, 'Continue to older messages').click(); await settleView(); }
  while (!viewButton(f.root, 'Newer messages').hidden) { viewButton(f.root, 'Newer messages').click(); await settleView(); }
  stream.onEntry(viewEntry('f', 'Authorized latest overlay', { createdAt: 10000 }));
  assert.equal(f.root.textContent.includes('Authorized latest overlay'), true); assert.equal(f.root.querySelectorAll('article').filter(el => el.dataset.entryId === viewId('message', 'f')).length, 1); mounted.close();
});

test('Messages deliberate scroll admits one older batch and native composer shortcuts never read history', { timeout: 5000 }, async () => {
  const f = viewFixture([viewEntry('a', 'Latest')], { nextCursor: 'physical-older' }), frames = new Map(), gate = deferredView(); let sequence = 0;
  f.root.className = 'competition-content'; f.document.defaultView.requestAnimationFrame = callback => { frames.set(++sequence, callback); return sequence; }; f.document.defaultView.cancelAnimationFrame = id => frames.delete(id);
  const flush = () => { const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(); };
  f.behavior.history = () => f.calls.history.length === 1 ? gate.promise : Promise.resolve(viewDTO([], 'physical-next'));
  const mounted = f.mount(); await mounted.ready; const message = viewField(f.root, 'Message'), meetup = viewField(f.root, 'Meetup title'); message.value = 'Preserved message'; meetup.value = 'Preserved meetup';
  viewButton(f.root, 'Write message').click(); assert.equal(f.document.activeElement, message); viewButton(f.root, 'Announce meetup').click(); assert.equal(f.document.activeElement, meetup);
  f.root.dispatchEvent({ type: 'scroll', timeStamp: 100 }); flush(); await settleView(); assert.equal(f.calls.history.length, 0);
  f.root.dispatchEvent({ type: 'wheel', deltaY: 40, deltaX: 0, timeStamp: 1000 }); flush(); await settleView(); assert.equal(f.calls.history.length, 1);
  f.root.dispatchEvent({ type: 'wheel', deltaY: 40, deltaX: 0, timeStamp: 1010 }); flush(); assert.equal(f.calls.history.length, 1);
  gate.resolve(viewDTO([viewEntry('b', 'Older')], 'physical-next')); await settleView(); f.root.dispatchEvent({ type: 'scroll', timeStamp: 1020 }); flush(); await settleView(); assert.equal(f.calls.history.length, 1);
  f.root.dispatchEvent({ type: 'wheel', deltaY: 40, deltaX: 0, timeStamp: 1500 }); flush(); await settleView(); assert.equal(f.calls.history.length, 2);
  assert.equal(viewField(f.root, 'Message'), message); assert.equal(viewField(f.root, 'Meetup title'), meetup); assert.equal(message.value, 'Preserved message'); assert.equal(meetup.value, 'Preserved meetup');
  mounted.close(); f.root.dispatchEvent({ type: 'wheel', deltaY: 40, deltaX: 0, timeStamp: 2000 }); flush(); await settleView(); assert.equal(f.calls.history.length, 2); assert.equal(frames.size, 0);
});

test('Messages live prepend preserves the stable visible row anchor in the real host scroller', async () => {
  const first = viewEntry('a', 'First', { createdAt: 3000 }), second = viewEntry('b', 'Second', { createdAt: 2000 }), f = viewFixture([first, second]); let stream;
  f.root.className = 'competition-content'; f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; };
  const mounted = f.mount(); await mounted.ready; const list = f.root.querySelector('.pod-group-history');
  for (const article of list.children) article.getBoundingClientRect = () => ({ top: list.children.indexOf(article) * 40 - f.root.scrollTop, bottom: list.children.indexOf(article) * 40 + 40 - f.root.scrollTop });
  f.root.scrollTop = 45; const anchor = list.children[1], before = anchor.getBoundingClientRect().top;
  stream.onEntry(viewEntry('c', 'New live first', { createdAt: 4000 })); assert.equal(list.children[2], anchor); assert.equal(anchor.getBoundingClientRect().top, before); assert.equal(f.root.scrollTop, 85); mounted.close();
});

test('Messages append retains the exact open invitation picker and its focus while paging older', async () => {
  const plan = viewEntry('a', 'Current meetup', { kind: 'meetup', createdAt: 3000 }), f = viewFixture([plan], { nextCursor: 'physical-older' });
  f.handle.challengeState = async (_id, input) => ({ data: { memberId: input.memberId, state: 'available', version: 1 } });
  const mounted = f.mount({ challengeContext: { viewerMemberId: 'member_a', members: [{ id: 'member_b', name: 'Bob' }] } }); await mounted.ready;
  viewButton(f.root, 'Invite a player').click(); const picker = f.root.querySelector('select[name="challengeMember"]'), panel = picker.closest('fieldset'); picker.value = 'member_b'; picker.dispatchEvent({ type: 'change' }); await settleView(); picker.focus();
  const remove = panel.remove.bind(panel); panel.remove = () => { if (panel.contains(f.document.activeElement)) f.document.activeElement = f.document.body; remove(); };
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Older message', { createdAt: 1000 })]); viewButton(f.root, 'Load older').click(); await settleView();
  assert.equal(f.root.querySelector('select[name="challengeMember"]'), picker); assert.equal(f.document.activeElement, picker); assert.equal(picker.value, 'member_b'); assert.equal(panel.isConnected, true); assert.ok(f.root.textContent.includes('Current meetup')); mounted.close();
});

test('Messages held older reads retain the highest buffered revision and preserve a missed-live notice', async () => {
  const f = viewFixture([viewEntry('a', 'Latest')], { nextCursor: 'physical-older' }), gate = deferredView(); let stream;
  f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; }; f.behavior.history = () => gate.promise;
  const mounted = f.mount(); await mounted.ready; stream.onMissed(); viewButton(f.root, 'Load older').click(); await settleView();
  stream.onEntry(viewEntry('b', 'Highest observed revision', { revision: 3 })); stream.onEntry(viewEntry('b', 'Delayed stale revision', { revision: 1 }));
  gate.resolve(viewDTO([viewEntry('b', 'Intermediate physical revision', { revision: 2 })], 'physical-next')); await settleView();
  assert.ok(f.root.textContent.includes('Highest observed revision')); assert.equal(f.root.textContent.includes('Delayed stale revision'), false); assert.equal(f.root.textContent.includes('Intermediate physical revision'), false);
  assert.ok(f.root.textContent.includes('Live updates may be missing.')); f.behavior.history = async () => viewDTO([viewEntry('b', 'Highest observed revision', { revision: 3 })]); viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.root.textContent.includes('Live updates may be missing.'), false); mounted.close();
});

test('Messages passive older append keeps compose usable and cannot replace a newer pending send', async t => {
  for (const outcome of ['success', 'failure']) await t.test(outcome, async () => {
    const f = viewFixture([viewEntry('a', 'Existing')], { nextCursor: 'physical-older' }), read = deferredView(), write = deferredView();
    f.behavior.history = () => read.promise; f.behavior.create = () => write.promise; const mounted = f.mount(); await mounted.ready;
    const boundary = viewButton(f.root, 'Load older'); boundary.click(); await settleView();
    const localStatus = boundary.parentNode.children[boundary.parentNode.children.indexOf(boundary) - 1]; assert.equal(localStatus.textContent, 'Loading older messages…'); assert.equal(viewButton(f.root, 'Load older'), boundary);
    assert.equal(viewButton(f.root, 'Post message').disabled, false); assert.equal(viewButton(f.root, 'Post meetup').disabled, false);
    const draft = viewField(f.root, 'Message'); draft.value = 'New pending send'; draft.form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1); assert.ok(f.root.textContent.includes('Sending…'));
    if (outcome === 'success') read.resolve(viewDTO([viewEntry('b', 'Superseded older result')], 'obsolete-cursor')); else read.reject(new Error('PRIVATE_OLD_FAILURE'));
    await settleView(); assert.equal(viewButton(f.root, 'Post message').disabled, true); assert.ok(f.root.textContent.includes('Sending…')); assert.equal(f.root.textContent.includes('Superseded older result'), false);
    write.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: viewEntry('c', 'New pending send') } }); await settleView();
    assert.ok(f.root.textContent.includes('Saved.')); assert.equal(viewButton(f.root, 'Post message').disabled, false); assert.equal(f.calls.history.length, 1); mounted.close();
  });
});

test('Messages remove ACK supersedes a held older page and a delayed old row cannot return', async () => {
  const row = viewEntry('a', 'Removed while older waits'), f = viewFixture([row], { nextCursor: 'original-cursor' }), read = deferredView(), write = deferredView();
  f.behavior.history = () => read.promise; f.behavior.remove = () => write.promise; const mounted = f.mount(); await mounted.ready;
  viewButton(f.root, 'Load older').click(); await settleView(); viewButton(f.root, 'Remove').click(); await settleView(); assert.equal(f.calls.remove.length, 1);
  write.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', id: row.id, removed: true } }); await settleView(); assert.ok(f.root.textContent.includes('Removed.'));
  read.resolve(viewDTO([row], 'obsolete-cursor')); await settleView(); assert.equal(f.root.textContent.includes(row.content.text), false); assert.ok(f.root.textContent.includes('Removed.'));
  f.behavior.history = async options => { assert.equal(options.cursor, 'original-cursor'); return viewDTO([row, viewEntry('b', 'Current older row')]); };
  viewButton(f.root, 'Load older').click(); await settleView(); assert.equal(f.root.textContent.includes(row.content.text), false); assert.ok(f.root.textContent.includes('Current older row')); mounted.close();
});

test('Messages offscreen focused composer preserves the visible card through held older and live layout changes', async t => {
  for (const nativeAnchor of [false, true]) await t.test(`native scroll anchoring=${nativeAnchor}`, async () => {
    const first = viewEntry('a', 'Tall preceding card', { createdAt: 3000 }), selected = viewEntry('b', 'Card being read', { createdAt: 2000 });
    const latest = viewEntry('c', 'New live card', { createdAt: 4000 }), older = viewEntry('d', 'Long older card', { createdAt: 1000 });
    const f = viewFixture([first, selected], { nextCursor: 'physical-older' }), gate = deferredView(); let stream;
    f.root.className = 'competition-content'; f.root.getBoundingClientRect = () => ({ top: 0, bottom: 600 });
    f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; }; f.behavior.history = () => gate.promise;
    const mounted = f.mount(); await mounted.ready; const list = f.root.querySelector('.pod-group-history'), draft = viewField(f.root, 'Message');
    const heights = new Map([[first.id, 1500], [selected.id, 200], [latest.id, 166], [older.id, 1146]]);
    const height = node => heights.get(node.dataset.entryId) ?? 0;
    const top = node => [...list.children].slice(0, [...list.children].indexOf(node)).reduce((sum, child) => sum + height(child), 0) - f.root.scrollTop;
    for (const card of list.children) card.getBoundingClientRect = () => ({ top: top(card), bottom: top(card) + height(card) });
    draft.getBoundingClientRect = () => { const y = [...list.children].reduce((sum, child) => sum + height(child), 600) - f.root.scrollTop; return { top: y, bottom: y + 80 }; };
    const insert = list.insertBefore.bind(list); list.insertBefore = (node, reference) => {
      const result = insert(node, reference);
      if (nativeAnchor && node.dataset.entryId === latest.id) f.root.scrollTop += heights.get(latest.id);
      return result;
    };
    draft.value = 'Retained typed draft'; draft.focus(); draft.setSelectionRange(9, 9); f.root.scrollTop = 1413;
    const card = list.children[1], before = card.getBoundingClientRect().top; assert.equal(before, 87); assert.ok(draft.getBoundingClientRect().top > 600);
    viewButton(f.root, 'Load older').click(); await settleView(); stream.onEntry(latest); gate.resolve(viewDTO([older])); await settleView();
    assert.equal(card.getBoundingClientRect().top, before); assert.equal(list.children[2], card); assert.equal(f.root.scrollTop, 1579);
    assert.equal(f.document.activeElement, draft); assert.equal(draft.value, 'Retained typed draft'); assert.deepEqual([draft.selectionStart, draft.selectionEnd], [9, 9]);
    assert.ok(f.root.textContent.includes('Long older card')); assert.ok(f.root.textContent.includes('New live card')); mounted.close();
  });
});

function rollingMessagesFixture({ meetup = false } = {}) {
  const initial = viewEntry('a', 'Newest physical page', { createdAt: 10000, kind: meetup ? 'meetup' : 'message' }), f = viewFixture([initial], { nextCursor: 'physical-1' }), frames = new Map(); let sequence = 0;
  f.root.className = 'competition-content'; f.root.getBoundingClientRect = () => ({ top: 0, bottom: 600 });
  f.document.defaultView.requestAnimationFrame = callback => { frames.set(++sequence, callback); return sequence; }; f.document.defaultView.cancelAnimationFrame = id => frames.delete(id);
  const create = f.document.createElement.bind(f.document); f.document.createElement = tag => {
    const el = create(tag);
    if (tag === 'article') el.getBoundingClientRect = () => { const list = f.root.querySelector('.pod-group-history'), index = [...list?.children ?? []].indexOf(el), top = index * 100 - f.root.scrollTop; return { top, bottom: top + 100 }; };
    return el;
  };
  let stream; f.handle.subscribe = (_scope, callbacks) => { stream = callbacks; return { close() {} }; };
  const page = number => viewEntry('b', 'Physical page ' + number, { createdAt: 10000 - number * 100 });
  f.behavior.history = async () => { const value = page(f.calls.history.length); value.id = 'message_' + f.calls.history.length.toString(16).padStart(64, '0'); return viewDTO([value], 'physical-' + (f.calls.history.length + 1)); };
  const gesture = async stamp => { f.root.dispatchEvent({ type: 'wheel', deltaY: 40, deltaX: 0, timeStamp: stamp }); const callbacks = [...frames.values()]; frames.clear(); for (const callback of callbacks) callback(); await settleView(); };
  const fill = async () => { for (let i = 0; i < 12; i++) { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(callback => callback()); await settleView(); } assert.equal(f.calls.history.length, 4); };
  return { ...f, initial, gesture, fill, stream: () => stream };
}

test('Messages a fifth fresh older gesture rolls one safely offscreen physical page with stable overlap', { timeout: 5000 }, async () => {
  const f = rollingMessagesFixture(), mounted = f.mount(); await mounted.ready;
  await f.fill();
  const list = f.root.querySelector('.pod-group-history'); f.root.scrollTop = 400; const reader = list.children[4], before = reader.getBoundingClientRect().top, gate = deferredView();
  f.behavior.history = () => gate.promise; await f.gesture(4000); assert.equal(f.calls.history.length, 5); assert.equal(list.children.length, 5); assert.ok(f.root.textContent.includes('Newest physical page'));
  gate.resolve(viewDTO([viewEntry('c', 'Next rolling page', { createdAt: 9000 })], 'physical-6')); await settleView();
  assert.equal(list.children.length, 5); assert.equal(f.root.textContent.includes('Newest physical page'), false); assert.equal(reader.getBoundingClientRect().top, before); assert.ok(f.root.textContent.includes('Next rolling page')); assert.equal(viewButton(f.root, 'Newer messages').hidden, false);
  f.stream().onEntry(viewEntry('e', 'Authorized live after rolling', { createdAt: 11000 })); assert.ok(f.root.textContent.includes('Authorized live after rolling'));
  for (let index = 0; index < 25; index++) f.stream().onEntry({ ...viewEntry('f', 'Bounded rolling live ' + index, { createdAt: 12000 + index }), id: 'message_' + (900 + index).toString(16).padStart(64, '0') });
  assert.equal(list.children.length, 25); assert.equal(reader.getBoundingClientRect().top, before); mounted.close();
});

test('Messages rolling trim pauses for a protected newest-page edit until a new deliberate gesture', async () => {
  const f = rollingMessagesFixture(), mounted = f.mount(); await mounted.ready;
  await f.fill();
  viewButton(f.root, 'Edit').click(); const editor = viewButton(f.root, 'Save changes').form; viewField(editor, 'Message').value = 'Protected draft'; f.root.scrollTop = 400;
  await f.gesture(4000); assert.equal(f.calls.history.length, 4); assert.equal(viewButton(f.root, 'Load older').hidden, false); assert.ok(f.root.textContent.includes('paused')); assert.equal(viewButton(f.root, 'Save changes').form, editor);
  viewButton(f.root, 'Discard edit').click(); await settleView(); assert.equal(f.calls.history.length, 4); await f.gesture(5000); assert.equal(f.calls.history.length, 5); mounted.close();
});

test('Messages a held rolling read rechecks visibility and keeps its original cursor when eviction becomes unsafe', async () => {
  const f = rollingMessagesFixture(), mounted = f.mount(); await mounted.ready;
  await f.fill();
  f.root.scrollTop = 400; const gate = deferredView(); f.behavior.history = () => gate.promise; await f.gesture(4000); assert.equal(f.calls.history.length, 5);
  f.root.scrollTop = 0; gate.resolve(viewDTO([viewEntry('c', 'Deferred rolling page')], 'physical-6')); await settleView();
  assert.ok(f.root.textContent.includes('Newest physical page')); assert.equal(f.root.textContent.includes('Deferred rolling page'), false); assert.ok(f.root.textContent.includes('paused'));
  f.root.scrollTop = 400; f.behavior.history = async options => { assert.equal(options.cursor, 'physical-5'); return viewDTO([viewEntry('c', 'Retried rolling page', { createdAt: 9000 })], 'physical-6'); }; await f.gesture(5000); assert.equal(f.calls.history.length, 6); assert.ok(f.root.textContent.includes('Retried rolling page')); mounted.close();
});

test('Messages rolling cannot evict an offscreen focused retained row control', async () => {
  const f = rollingMessagesFixture(), mounted = f.mount(); await mounted.ready;
  await f.fill();
  const focused = viewButton(f.root, 'Edit'); focused.focus(); f.root.scrollTop = 400; await f.gesture(4000);
  assert.equal(f.calls.history.length, 4); assert.equal(f.document.activeElement, focused); assert.equal(focused.isConnected, true); assert.ok(f.root.textContent.includes('paused'));
  const composer = viewField(f.root, 'Message'); composer.value = 'Preserved global draft'; composer.focus(); composer.setSelectionRange(9, 9); await f.gesture(5000);
  assert.equal(f.calls.history.length, 5); assert.equal(f.root.textContent.includes('Newest physical page'), false); assert.equal(composer.value, 'Preserved global draft'); assert.deepEqual([composer.selectionStart, composer.selectionEnd], [9, 9]); mounted.close();
});

test('Messages rolling rechecks a private invitation opened while the safe older read is held', async () => {
  const f = rollingMessagesFixture({ meetup: true }), mounted = f.mount({ challengeContext: { viewerMemberId: 'member_a', members: [{ id: 'member_b', name: 'Bob' }] } }); await mounted.ready;
  f.handle.challengeState = async (_id, input) => ({ data: { memberId: input.memberId, state: 'available', version: 1 } });
  await f.fill();
  f.root.scrollTop = 400; const gate = deferredView(); f.behavior.history = () => gate.promise; await f.gesture(4000); assert.equal(f.calls.history.length, 5);
  viewButton(f.root, 'Invite a player').click(); const picker = f.root.querySelector('select[name="challengeMember"]'); picker.value = 'member_b'; picker.focus();
  gate.resolve(viewDTO([viewEntry('e', 'Unsafe invitation eviction')], 'physical-6')); await settleView();
  assert.equal(f.root.textContent.includes('Unsafe invitation eviction'), false); assert.equal(picker.isConnected, true); assert.equal(f.document.activeElement, picker); assert.equal(picker.value, 'member_b'); assert.ok(f.root.textContent.includes('Newest physical page')); assert.ok(f.root.textContent.includes('paused'));
  viewButton(f.root, 'Close invitation').click(); viewButton(f.root, 'Write message').click(); f.root.scrollTop = 400; f.behavior.history = async options => { assert.equal(options.cursor, 'physical-5'); return viewDTO([viewEntry('e', 'Safe invitation rolling', { createdAt: 9000 })]); }; await f.gesture(5000); assert.equal(f.calls.history.length, 6); mounted.close();
});

for (const holdWrite of [false, true]) {
  test(`Messages keeps an active invitation on a live-only meetup at the overlay limit (held write ${holdWrite})`, async () => {
    const f = viewFixture(), gate = deferredView(); let stream, writes = 0;
    f.handle.subscribe = (_scope, hooks) => { stream = hooks; return { close() {} }; };
    f.handle.challengeState = async () => ({ data: { memberId: 'member_b', state: 'available', version: 1 } });
    f.handle.changeChallenge = () => { writes++; return gate.promise; };
    const view = f.mount({ challengeContext: { viewerMemberId: 'member_a', members: [{ id: 'member_b', name: 'Bob' }] } });
    await view.ready;
    stream.onEntry(viewEntry('a', 'Live plan', { kind: 'meetup' }));
    viewButton(f.root, 'Invite a player').click();
    const picker = f.root.querySelector('select[name="challengeMember"]'); picker.value = 'member_b'; picker.focus();
    picker.dispatchEvent({ type: 'change' }); await settleView();
    if (holdWrite) viewButton(f.root, 'Send invitation').click();
    for (let index = 0; index < 20; index++) {
      const entry = viewEntry('b', 'Live message ' + index, { createdAt: 1100 + index });
      entry.id = 'message_' + index.toString(16).padStart(64, '0'); stream.onEntry(entry);
    }
    assert.equal(f.calls.close, 0); assert.equal(picker.isConnected, true); assert.equal(picker.value, 'member_b');
    assert.equal(f.root.querySelector('.pod-group-history').children.length, 20);
    if (holdWrite) {
      gate.resolve({ data: { memberId: 'member_b', state: 'invited', version: 2 } }); await settleView();
      assert.equal(writes, 1); assert.match(f.root.textContent, /Invitation sent|Invited/i);
    }
    view.close();
  });
}

function postScreen(f) { return f.root.querySelector('.pod-post-compose'); }
function screenBack(f) { return viewButton(postScreen(f), 'Back'); }
function confirmedPost(text, letter = 'c') { return { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: {
  ...viewEntry(letter, text), id: 'post_' + letter.repeat(64), kind: 'post', content: { text } } } }; }

test('compose screen Back preserves the field draft selection reader and live mount', async () => {
  const f = viewFixture([viewEntry('a', 'Current root')]), mounted = f.mount({ discussions: true }); await mounted.ready;
  const screen = postScreen(f), panel = f.root.querySelector('.pod-group-list-panel');
  assert.ok(screen, 'Post has a dedicated screen'); assert.equal(screen.hidden, true);
  f.root.scrollTop = 190; viewButton(f.root, 'Share a post').click();
  const field = viewField(f.root, 'Post'); field.value = 'Keep this draft'; field.setSelectionRange(3, 8);
  assert.equal(screen.hidden, false); assert.equal(panel.hidden, true); assert.equal(f.root.hidden, false);
  assert.equal(field.form.contains(viewButton(screen, 'Post')), true, 'Header Post stays in the existing form');
  assert.equal(f.root.scrollTop, 0);
  screenBack(f).click();
  assert.equal(screen.hidden, true); assert.equal(panel.hidden, false); assert.equal(f.root.scrollTop, 190);
  assert.equal(f.calls.close, 0); assert.equal(viewField(f.root, 'Post'), field); assert.equal(field.value, 'Keep this draft');
  viewButton(f.root, 'Share a post').click();
  assert.equal(viewField(f.root, 'Post'), field); assert.deepEqual([field.selectionStart, field.selectionEnd], [3, 8]);
  mounted.close();
});

test('compose screen consumes the enclosing Back before allowing the Pod to close', async () => {
  const f = viewFixture(), mounted = f.mount({ discussions: true }); await mounted.ready;
  assert.equal(mounted.blocksBack(), false);
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Keep enclosing Back draft';
  assert.equal(mounted.blocksBack(), true); assert.equal(postScreen(f).hidden, true);
  assert.equal(field.value, 'Keep enclosing Back draft'); assert.equal(f.calls.close, 0);
  assert.equal(mounted.blocksBack(), false); mounted.close();
});

test('compose screen confirmed Post reveals its canonical row without a history reload even after touch blur', async () => {
  const held = deferredView(), f = viewFixture([viewEntry('a', 'Earlier root')], { nextCursor: 'kept_cursor' });
  f.behavior.create = () => held.promise; const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Posted from phone';
  field.form.requestSubmit(); f.document.activeElement = f.document.body;
  held.resolve(confirmedPost('Posted from phone')); await settleView();
  assert.equal(postScreen(f).hidden, true); assert.equal(f.root.querySelector('.pod-group-list-panel').hidden, false);
  assert.equal(field.value, ''); assert.equal(f.root.querySelector('.pod-group-history').textContent.includes('Posted from phone'), true);
  assert.equal(f.calls.history.length, 0); assert.equal(f.calls.create.length, 1);
  f.behavior.history = async options => { assert.equal(options.cursor, 'kept_cursor'); return viewDTO([]); };
  viewButton(f.root, 'Load older').click(); await settleView();
  assert.equal(f.calls.history.length, 1); assert.equal(f.root.querySelector('.pod-group-history').textContent.includes('Posted from phone'), true);
  mounted.close();
});

for (const returnToCompose of [false, true]) test('compose screen late ACK after Back' + (returnToCompose ? ' and reopening' : '') + ' keeps the original draft and current view', async () => {
  const held = deferredView(), f = viewFixture(); f.behavior.create = () => held.promise;
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Same draft';
  field.form.requestSubmit(); screenBack(f).click();
  if (returnToCompose) viewButton(f.root, 'Share a post').click();
  const active = f.document.activeElement;
  held.resolve(confirmedPost('Same draft')); await settleView();
  assert.equal(field.value, 'Same draft'); assert.equal(postScreen(f).hidden, !returnToCompose);
  assert.equal(f.document.activeElement, active); assert.equal(f.calls.create.length, 1);
  mounted.close();
});

test('compose screen retains A to B to A typing and composition during a held write', async () => {
  const held = deferredView(), f = viewFixture(); f.behavior.create = () => held.promise;
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'A'; field.form.requestSubmit();
  field.value = 'B'; field.dispatchEvent({ type: 'input' }); field.value = 'A'; field.dispatchEvent({ type: 'input' });
  held.resolve(confirmedPost('A')); await settleView();
  assert.equal(postScreen(f).hidden, false); assert.equal(field.value, 'A');
  field.form.dispatchEvent({ type: 'compositionstart' }); field.form.requestSubmit(); await settleView();
  assert.equal(f.calls.create.length, 1, 'IME cannot send unfinished text');
  field.form.dispatchEvent({ type: 'compositionend' }); mounted.close();
});

test('compose screen keeps unknown delivery and same-request retry with the form', async () => {
  const f = viewFixture(); f.behavior.create = async () => { throw Object.assign(new Error(), { code: 'POD_GROUP_UNKNOWN' }); };
  f.behavior.retry = async () => confirmedPost('Retry once');
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Retry once';
  field.form.requestSubmit(); await settleView();
  const screen = postScreen(f), retry = viewButton(screen, 'Retry same request');
  assert.equal(screen.hidden, false); assert.ok(retry); assert.equal(retry.hidden, false);
  assert.ok(screen.textContent.includes('may have applied')); assert.equal(field.value, 'Retry once');
  retry.click(); await settleView();
  assert.equal(f.calls.create.length, 1); assert.equal(f.calls.retry.length, 1); assert.equal(screen.hidden, true); assert.equal(field.value, '');
  mounted.close();
});

test('compose screen unknown retry after Back and reopening retains the original visit and draft', async () => {
  const f = viewFixture(); f.behavior.create = async () => { throw Object.assign(new Error(), { code: 'POD_GROUP_UNKNOWN' }); };
  f.behavior.retry = async () => confirmedPost('Original uncertain draft');
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Original uncertain draft';
  field.form.requestSubmit(); await settleView(); screenBack(f).click(); viewButton(f.root, 'Share a post').click();
  viewButton(postScreen(f), 'Retry same request').click(); await settleView();
  assert.equal(f.calls.create.length, 1); assert.equal(f.calls.retry.length, 1);
  assert.equal(postScreen(f).hidden, false); assert.equal(field.value, 'Original uncertain draft');
  assert.equal(f.root.querySelectorAll('article').filter(el => el.textContent.includes('Original uncertain draft')).length, 1);
  mounted.close();
});

for (const fails of [false, true]) test('compose screen pauses new automatic reads and retains a draft through held history ' + (fails ? 'failure and retry' : 'settlement'), async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Newest')], { nextCursor: 'older-one', rowHeight: 40 });
  const first = deferredView(), second = deferredView(); f.behavior.history = () => first.promise;
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  await f.paint(); await f.paint(); assert.equal(f.calls.history.length, 1);
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post');
  field.value = 'Unsent 日本 draft'; field.setSelectionRange(2, 5); field.dispatchEvent({ type: 'compositionstart' });
  const screen = postScreen(f), notice = f.root.querySelector('.pod-group-history-status'), scroll = f.root.scrollTop;
  if (fails) first.reject(new Error('Controlled failure'));
  else first.resolve(viewDTO([viewEntry('b', 'Older one', { createdAt: 900 })], 'older-two'));
  await f.fill();
  assert.equal(f.calls.history.length, 1, 'Compose pauses another automatic page');
  assert.equal(screen.hidden, false); assert.equal(field.form.hidden, false); assert.equal(f.root.scrollTop, scroll);
  assert.equal(f.document.activeElement, field); assert.equal(field.value, 'Unsent 日本 draft');
  assert.deepEqual([field.selectionStart, field.selectionEnd], [2, 5]);
  if (fails) assert.match(notice.textContent, /Could not load older/);
  f.behavior.history = options => { assert.equal(options.cursor, fails ? 'older-one' : 'older-two'); return second.promise; };
  screenBack(f).click();
  if (fails) viewButton(f.root, 'Load older').click();
  else for (let count = 0; count < 5 && f.calls.history.length < 2; count++) await f.paint();
  assert.equal(f.calls.history.length, 2);
  viewButton(f.root, 'Share a post').click();
  second.resolve(viewDTO([viewEntry('c', 'Recovered older', { createdAt: 800 })])); await f.fill();
  assert.equal(screen.hidden, false); assert.equal(viewField(f.root, 'Post'), field);
  assert.equal(field.value, 'Unsent 日本 draft'); assert.equal(f.document.activeElement, field);
  assert.deepEqual([field.selectionStart, field.selectionEnd], [2, 5]); assert.equal(notice.textContent, '');
  field.dispatchEvent({ type: 'compositionend' }); mounted.close();
});

test('compose screen privacy retirement wipes both panels and ignores late acknowledgement', async () => {
  const held = deferredView(), f = viewFixture(); let retire;
  f.behavior.create = () => held.promise;
  const mounted = f.mount({ discussions: true, onAuthChange: callback => { retire = callback; } }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'PRIVATE_COMPOSE_BODY'; field.form.requestSubmit();
  f.setCurrent(false); retire();
  assert.equal(field.value, ''); assert.equal(f.root.children.length, 0);
  held.resolve(confirmedPost('PRIVATE_COMPOSE_BODY')); await settleView();
  assert.equal(f.root.children.length, 0); assert.equal(f.root.textContent.includes('PRIVATE_COMPOSE_BODY'), false);
  assert.equal(f.calls.create.length, 1); mounted.close();
});
