import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPodGroupView, resolveMeetupTime } from './pod-group-view.mjs';
import { createPodGroupRequest } from './pod-group-request.mjs';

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
  for (const label of ['Back', 'Refresh', 'Older', 'Newer', 'Post message', 'Post meetup']) assert.ok(viewButton(f.root, label), label);
  assert.equal(descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Edit').length, 2);
  assert.equal(descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Cancel meetup').length, 1);
  assert.equal(descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Remove').length, 4);
  assert.equal(f.calls.history.length, 0, 'A complete ascending initial page was fetched again.');
  mounted.close();
});

test('conversation view fetches the latest descending page when the initial ascending page is incomplete', async () => {
  const earlier = viewEntry('a', 'Older captured row'), latest = viewEntry('b', 'Latest canonical row', { createdAt: 2000 }), f = viewFixture([earlier], { nextCursor: 'initial-physical-cursor' });
  f.behavior.history = async options => { assert.equal(options.direction, 'desc'); return viewDTO([latest], 'latest-physical-cursor'); };
  const mounted = f.mount(); await mounted.ready; assert.equal(f.calls.history.length, 1); assert.ok(f.root.textContent.includes('Latest canonical row')); assert.equal(f.root.textContent.includes('Older captured row'), false);
  assert.equal(viewButton(f.root, 'Older').disabled, false); mounted.close();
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
  const f = viewFixture([], { nextCursor: 'open-asc' }), ack = deferredView(), nextPage = deferredView();
  f.behavior.history = async ({ cursor }) => cursor === 'physical-20' ? nextPage.promise : viewDTO(rows, 'physical-20');
  f.behavior.create = () => ack.promise;
  const mounted = f.mount(); await mounted.ready;
  const draft = viewField(f.root, 'Message'); draft.value = saved.content.text; draft.form.requestSubmit();
  assert.match(f.root.textContent, /Sending/); assert.ok(f.root.textContent.includes(saved.content.text));
  assert.equal(f.root.querySelectorAll('article').length, 20);
  ack.resolve({ targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: saved } }); await settleView();
  assert.equal(f.calls.history.length, 1); assert.equal(f.root.textContent.includes('Sending'), false);
  assert.equal(f.root.querySelectorAll('article').length, 21);
  assert.deepEqual(f.root.querySelectorAll('article').map(el => el.dataset.entryId), [saved.id, ...rows.map(row => row.id)]);
  viewButton(f.root, 'Older').click(); await settleView();
  assert.equal(f.calls.history.at(-1)[0].cursor, 'physical-20');
  assert.ok(f.root.textContent.includes(saved.content.text));
  nextPage.resolve(viewDTO([viewEntry('dd', 'Older history')], null)); await settleView();
  assert.equal(f.root.querySelectorAll('article').length, 1);
  f.behavior.history = async () => viewDTO([saved, ...rows.slice(0, 19)], 'new-boundary');
  viewButton(f.root, 'Newer').click(); await settleView(); viewButton(f.root, 'Refresh').click(); await settleView();
  assert.equal(f.root.querySelectorAll('article').length, 20);
  assert.equal(f.root.querySelectorAll('article').filter(el => el.dataset.entryId === saved.id).length, 1);
  mounted.close();
});

test('an older page keeps its position and confirmed send without an automatic latest-page read', async () => {
  const f = viewFixture([], { nextCursor: 'open-asc' });
  let reads = 0;
  f.behavior.history = async () => ++reads === 1 ? viewDTO([viewEntry('a', 'First')], 'older') : viewDTO([viewEntry('b', 'Older page')], null);
  const mounted = f.mount(); await mounted.ready; viewButton(f.root, 'Older').click(); await settleView();
  const message = viewField(f.root, 'Message'); message.value = 'Posted while browsing older messages'; message.form.requestSubmit(); await settleView();
  assert.ok(f.root.textContent.includes('Older page'));
  assert.ok(f.root.textContent.includes('Posted while browsing older messages'), 'The verified receipt is visible on the retained older page.');
  assert.equal(f.calls.history.length, 2); assert.equal(f.calls.history.at(-1)[0].cursor, 'older');
  assert.equal(f.root.textContent.split('Posted while browsing older messages').length - 1, 1);
  assert.equal(viewButton(f.root, 'Newer').disabled, false); mounted.close();
});

test('history growth keeps the focused draft at its previous position in the scrolling hub', async () => {
  const f = viewFixture([viewEntry('a', 'First')]), mounted = f.mount();
  await mounted.ready;
  const draft = viewField(f.root, 'Message'), history = f.root.querySelector('.pod-group-history');
  draft.focus(); f.root.scrollTop = 120;
  draft.getBoundingClientRect = () => ({ top: 100 + history.children.length * 40 - f.root.scrollTop });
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

test('conversation view Older and Newer retain physical cursors including an empty page without refilling', async () => {
  const f = viewFixture([viewEntry('a', 'Initial old row')], { nextCursor: 'initial-asc-cursor' }); let reads = 0;
  f.behavior.history = async options => {
    assert.equal(options.direction, 'desc'); assert.equal(options.limit, 20);
    if (++reads === 1) { assert.equal(options.cursor, null); return viewDTO([viewEntry('d', 'Latest row')], 'physical-latest'); }
    if (reads === 2) { assert.equal(options.cursor, 'physical-latest'); return viewDTO([], 'physical-empty'); }
    if (reads === 3) { assert.equal(options.cursor, 'physical-empty'); return viewDTO([viewEntry('b', 'Older survivor')], null); }
    assert.equal(options.cursor, 'physical-latest'); return viewDTO([], 'physical-empty');
  };
  const mounted = f.mount(); await mounted.ready; viewButton(f.root, 'Older').click(); await settleView(); assert.equal(f.calls.history.length, 2); assert.equal(viewButton(f.root, 'Older').disabled, false);
  viewButton(f.root, 'Older').click(); await settleView(); assert.equal(f.calls.history.length, 3); assert.ok(f.root.textContent.includes('Older survivor'));
  viewButton(f.root, 'Newer').click(); await settleView(); assert.equal(f.calls.history.length, 4); mounted.close();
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
  const handle = controller.open('pod_view'); await handle.opened; const mounted = mountPodGroupView({ root: f.root, handle, onBack() {}, createId: () => 'actual_view_request_01', timer: f.timer }); await mounted.ready;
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
  f.behavior.history = async () => viewDTO([viewEntry('d', 'Older row')]); viewButton(f.root, 'Older').click(); await settleView();
  streams[0].onEntry(viewEntry('e', 'Unseen latest peer')); assert.equal(f.root.textContent.includes('Unseen latest peer'), false);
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
