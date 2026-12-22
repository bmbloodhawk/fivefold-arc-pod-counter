import { meetupTimes } from './meetup-clock.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPodGroupView, resolveMeetupTime } from './pod-group-view.mjs';
import { createPodFriendlyChallengesView } from './pod-friendly-challenges-view.mjs';
import { attachSelectedAudience, createPodGroupRequest } from './pod-group-request.mjs';
import { HISTORY_BATCH_SIZE } from './pod-history-loading.mjs';
import { mountPrivateChallengeView } from './private-challenge-view.mjs';
import { mountExternalAttendance } from './external-attendance-view.mjs';

const deferredView = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };
const settleView = async () => { for (let count = 0; count < 10; count++) await Promise.resolve(); };

test('meetup times label both dates when necessary and preserve the offset on a repeated hour', () => {
  const event = { timeZone: 'America/Los_Angeles', startsAt: Date.UTC(2026, 10, 1, 8, 30) };
  assert.deepEqual(meetupTimes(event, 'America/Vancouver'), ['Meetup · 2026-11-01 01:30:00 America/Los_Angeles (GMT-7)']);
  event.startsAt += 3600000;
  assert.deepEqual(meetupTimes(event, 'Pacific/Honolulu'), [
    'Meetup · 2026-11-01 01:30:00 America/Los_Angeles (GMT-8)',
    'Device · 2026-10-31 23:30:00 Pacific/Honolulu (GMT-10)',
  ]);
  assert.deepEqual(meetupTimes(event, 'Unavailable'), meetupTimes(event, event.timeZone));
});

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
  get childElementCount() { return this.children.length; }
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

for (const outcome of ['requested', 'none', 'unknown']) test('Guest seat request checks a conflict without replay · ' + outcome, async () => {
  const doc = new ViewDocument(), root = doc.body;
  Object.assign(doc.defaultView, { crypto, clearTimeout });
  let reads = 0, writes = 0;
  const handle = {
    opened: Promise.resolve(true), isCurrent: () => true, close() {},
    async read() {
      const requested = ++reads > 1 && outcome === 'requested';
      return { meetup: { title: 'Game', timeZone: 'UTC', startsAt: 1000 }, status: 'open', termsRevision: 1,
        seat: { state: requested ? 'requested' : 'none', version: requested ? 1 : 0 }, seatReference: requested ? 'ABCD-1234-5678' : null };
    },
    async change() {
      writes++;
      const code = outcome === 'unknown' ? 'EXTERNAL_ATTENDANCE_UNKNOWN' : 'EXTERNAL_ATTENDANCE_CONFLICT';
      throw Object.assign(new Error(code), { code });
    },
  };
  const view = mountExternalAttendance({ root, handle, reference: { inviteId: 'fixture' } });
  await view.ready;
  viewButton(root, 'Request a seat').click();
  await settleView();
  assert.equal(writes, 1);
  assert.equal(reads, outcome === 'unknown' ? 1 : 2);
  assert.equal(view.canClose(), outcome !== 'unknown');
  if (outcome === 'requested') assert.match(root.textContent, /Waiting for the host.*ABCD-1234-5678/);
  else assert.ok(viewButton(root, outcome === 'unknown' ? 'Retry same action' : 'Request a seat'));
  view.close();
});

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

test('A last-seat conflict retires stale host choices and keeps unsaved settings', async () => {
  const f = viewFixture([viewEntry('a', 'Last seat', { kind: 'meetup' })]);
  const guest = (prefix, suffix) => ({ externalId: 'external_' + prefix.repeat(52) + suffix, version: 1 });
  const first = guest('a', '12345678abcd'), second = guest('b', '12345678def0');
  const state = { isHost: true, status: 'open', planRevision: 1, capacity: 1, occupied: 0, requests: [first, second], termsRevision: 1, configVersion: 1 };
  f.handle.attendanceState = async () => ({ data: state });
  let attempted;
  f.handle.changeAttendance = async (id, input) => {
    attempted = input;
    throw Object.assign(new Error('Full'), { code: 'GROUP_CONTENT_ATTENDANCE_FULL' });
  };
  const view = f.mount({ discussions: true });
  await view.ready;
  viewButton(f.root, 'Manage seats').click();
  await settleView();
  const byLabel = label => descendants(f.root).find(node => node.getAttribute('aria-label') === label);
  const panel = byLabel('Planned-game seats');
  const logistics = () => panel.querySelector('[name=logistics]');
  logistics().value = 'Unsent directions';
  byLabel('Confirm seat for Guest 1234-5678-DEF0').click();
  await settleView();
  assert.equal(attempted.externalId, second.externalId);
  assert.equal(logistics().value, 'Unsent directions');
  assert.match(panel.textContent, /All seats are reserved/);
  assert.doesNotMatch(panel.textContent, /0 of 1 seats reserved|Confirm seat/);
  state.occupied = 1; state.requests = [second];
  viewButton(panel, 'Check seats').click();
  await settleView();
  assert.match(panel.textContent, /1 of 1 seats reserved.*Guest 1234-5678-DEF0/);
  assert.equal(logistics().value, 'Unsent directions');
  assert.equal(viewButton(panel, 'Confirm seat'), undefined);
  const read = f.handle.attendanceState;
  f.handle.attendanceState = async () => { throw new Error('Offline'); };
  for (let attempt = 0; attempt < 2; attempt++) {
    viewButton(panel, 'Check seats').click();
    await settleView();
    assert.match(panel.textContent, /Could not check seats/);
    assert.equal(panel.querySelector('form'), null);
    assert.doesNotMatch(panel.textContent, /seats reserved|Guest 1234|Unsent directions/);
  }
  f.handle.attendanceState = read;
  viewButton(panel, 'Check seats').click();
  await settleView();
  assert.equal(logistics().value, 'Unsent directions');
  state.occupied = 0; state.requests = [first, guest('c', '12345678abcd')];
  state.configVersion++; state.logistics = 'Updated in another tab';
  viewButton(panel, 'Check seats').click();
  await settleView();
  assert.match(panel.textContent, /Two requests share this reference/);
  assert.equal(logistics().value, 'Updated in another tab');
  assert.equal(viewButton(panel, 'Confirm seat'), undefined);
  view.close();
});

test('Community meetup checks seats directly, limits comparison to eligible players and rechecks on Back', async () => {
  for (const role of ['host', 'confirmed', 'requested', 'none']) {
    const row = viewEntry('a', 'Selected plan', { kind: 'meetup', isMine: role === 'host' });
    const selectedCommunityMeetup = { podId: 'pod_view', planId: row.id, revision: row.revision };
    const f = viewFixture([row]);
    let checks = 0, writes = 0, child, hooks, unavailable;
    const state = { isHost: row.isMine, status: 'open', planRevision: row.revision, capacity: 2, occupied: 1,
      requests: [], configVersion: 1, termsRevision: 1, mySeat: { state: role, version: 1 } };
    f.handle.subscribe = (_, value) => { hooks = value; return { close() {} }; };
    f.handle.attendanceState = async id => { checks++; assert.equal(id, row.id); return { data: state }; };
    f.handle.changeAttendance = async () => { writes++; };
    const view = f.mount({ discussions: true, selectedCommunityMeetup, onUnavailable: reason => { unavailable = reason; },
      openPlannedDecks(options) { child = options; return { close() {}, back() { child.onBack(); return true; } }; } });
    await view.ready;
    await settleView();
    assert.equal(checks, 1);
    assert.equal(child, undefined);
    assert.match(f.root.textContent, /Selected plan/);
    assert.ok(viewButton(f.root, 'Check seats'));
    for (const action of ['Refresh', 'Cancel meetup', 'Edit', 'Load older']) assert.equal(viewButton(f.root, action), undefined);
    hooks.onEntry(viewEntry('b', 'Another discussion'));
    assert.doesNotMatch(f.root.textContent, /Another discussion/);
    const compare = viewButton(f.root, 'Compare planned decks');
    if (role === 'host' || role === 'confirmed') {
      compare.click();
      assert.equal(child.postId, row.id);
      assert.equal(view.blocksBack(), true);
      await settleView();
      assert.equal(checks, 2);
      assert.equal(child.isCurrent(), false);
    } else {
      assert.equal(compare, undefined);
      if (role === 'none') assert.ok(viewButton(f.root, 'Request a seat'));
    }
    hooks.onEntry({ ...row, revision: 2 });
    assert.equal(unavailable, 'MEETUP_UNAVAILABLE');
    assert.equal(f.root.textContent, '');
    assert.equal(writes, 0);
    assert.deepEqual(f.calls.history, []);
    view.close();
  }
});

test('Community meetup rejects replaced, cancelled or unrelated rows and stale attendance', async () => {
  const row = viewEntry('a', 'Selected plan', { kind: 'meetup' });
  const selectedCommunityMeetup = { podId: 'pod_view', planId: row.id, revision: row.revision };
  for (const entries of [[], [{ ...row, revision: 2 }], [{ ...row, content: { ...row.content, status: 'cancelled' } }],
    [row, viewEntry('b', 'Other discussion')], [row]]) {
    const f = viewFixture(entries);
    let unavailable, checks = 0;
    f.handle.attendanceState = async () => { checks++; return { data: { planRevision: 2 } }; };
    f.handle.changeAttendance = async () => assert.fail();
    const view = f.mount({ discussions: true, selectedCommunityMeetup, onUnavailable: reason => { unavailable = reason; } });
    await view.ready;
    await settleView();
    assert.equal(checks, entries.length === 1 && entries[0] === row ? 1 : 0);
    assert.equal(unavailable, 'MEETUP_UNAVAILABLE');
    assert.equal(f.root.textContent, '');
  }
});

test('Community meetup clears a denied seat refresh or a comparison whose live authorization ends', async () => {
  const row = viewEntry('a', 'Limited access', { kind: 'meetup', isMine: false });
  const selectedCommunityMeetup = { podId: 'pod_view', planId: row.id, revision: row.revision };
  for (const denied of [true, false]) {
    const f = viewFixture([row]);
    let unavailable, hooks, closed = 0;
    f.handle.subscribe = (_, value) => { hooks = value; return { close() {} }; };
    f.handle.attendanceState = async () => {
      if (denied) throw Object.assign(new Error(), { code: 'GROUP_CONTENT_UNAVAILABLE' });
      return { data: { status: 'open', planRevision: row.revision, capacity: 2, occupied: 1,
        mySeat: { state: 'confirmed', version: 1 } } };
    };
    f.handle.changeAttendance = async () => assert.fail();
    const view = f.mount({ discussions: true, selectedCommunityMeetup,
      openPlannedDecks: () => ({ close() { closed++; } }), onUnavailable: reason => { unavailable = reason; } });
    await view.ready;
    await settleView();
    if (!denied) {
      viewButton(f.root, 'Compare planned decks').click();
      hooks.onClosed();
      assert.equal(closed, 1);
    }
    assert.equal(unavailable, 'MEETUP_UNAVAILABLE');
    assert.equal(f.root.textContent, '');
  }
});

test('a venue meetup opens and focuses only the exact scheduled meetup in the authorized first page', async () => {
  const row = viewEntry('a', 'Venue Commander', { kind: 'meetup', isMine: false });
  const reference = { podId: 'pod_view', planId: row.id, revision: row.revision };
  const exact = viewFixture([row]);
  const mounted = exact.mount({ discussions: true, selectedMeetup: reference });
  await mounted.ready;
  assert.equal(exact.document.activeElement.textContent, 'Venue Commander');
  mounted.close();

  const cancelled = { ...row, content: { ...row.content, status: 'cancelled' } };
  for (const initialPage of [[{ ...row, revision: 2 }], [cancelled], [viewEntry('b', 'Other discussion')]]) {
    const fixture = viewFixture(initialPage);
    let unavailable = 0;
    const view = fixture.mount({ discussions: true, selectedMeetup: reference, onUnavailable: () => unavailable++ });
    await view.ready;
    assert.equal(fixture.root.textContent, '');
    assert.equal(unavailable, 1);
    assert.deepEqual(fixture.calls.history, []);
  }
});

test('A full challenge permission list explains the limit and still lets the player free a slot', async () => {
  const f = viewFixture(), writes = [], reads = [], allowed = new Set(['member_a']);
  f.handle.friendly = {
    pending: async () => ({ data: { items: [] } }),
    async contact(id) {
      reads.push(id);
      return { data: { enabled: allowed.has(id), revision: 'r' + reads.length } };
    },
    async setContact(id, { enabled, expectedRevision }) {
      writes.push([id, enabled, expectedRevision]);
      if (enabled && allowed.size) throw { code: 'GROUP_CONTENT_LIMIT', message: 'Hidden detail' };
      if (enabled) allowed.add(id); else allowed.delete(id);
      return { data: { enabled, revision: 'saved' } };
    },
  };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [
    { id: 'member_a', name: 'Rory' }, { id: 'member_b', name: 'Sam' }] });
  await mounted.ready;
  viewButton(f.root, 'Private challenges').click(); await settleView();
  const panel = f.root.querySelector('.pod-private-challenges');
  viewButton(panel, 'Challenge permissions').click();
  const select = viewField(panel, 'Choose a player'), form = panel.querySelector('.pod-private-challenge-form');
  const choose = async id => { select.value = id; select.dispatchEvent({ type: 'change' }); await settleView(); };
  const submit = async () => { form.requestSubmit(); await settleView(); };
  await choose('member_b'); await submit();
  assert.match(panel.textContent, /challenge permissions are full for you or this Pod/i);
  assert.doesNotMatch(panel.textContent, /Try again|Hidden detail/i);
  assert.equal(viewButton(panel, 'Check permission').hidden, false);
  assert.equal(viewButton(panel, 'Retry same request').hidden, true);
  assert.equal(select.disabled, false);
  await submit();
  assert.deepEqual(reads, ['member_b']);
  assert.equal(writes.length, 1);
  await choose('member_a');
  assert.doesNotMatch(panel.textContent, /permissions are full/i);
  assert.equal(viewButton(panel, 'Stop allowing challenges').hidden, false);
  await submit();
  await choose('member_b'); await submit();
  assert.deepEqual(writes, [['member_b', true, 'r1'], ['member_a', false, 'r2'], ['member_b', true, 'r3']]);
  assert.match(panel.textContent, /Sam can send you private challenges/);
  mounted.close();
});

test('Pod restrictions require confirmation for the selected player and a fresh check after conflicting retry', async () => {
  const f = viewFixture(), late = deferredView(), writes = [], reads = [], members = [
    { id: 'member_a', name: 'Rory', canRestrict: true }, { id: 'member_b', name: 'Sam', canRestrict: true },
    { id: 'member_owner', name: 'Lee' }];
  f.handle.friendly = {
    pending: async () => ({ data: { items: [] } }),
    async restriction(id) {
      reads.push(id);
      if (id === 'member_a') return late.promise;
      return { data: { enabled: reads.length === 3, revision: 'r' + reads.length } };
    },
    async setRestriction(id, input) {
      writes.push({ id, ...input });
      if (writes.length === 1) throw { code: 'POD_GROUP_UNKNOWN' };
      return { data: { enabled: input.enabled, revision: 'r4' } };
    },
    async retry() { throw { code: 'GROUP_CONTENT_CONFLICT' }; },
  };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: members }); await mounted.ready;
  const tap = async label => {
    const el = viewButton(label === 'Private challenges' ? f.root : f.root.querySelector('.pod-private-challenges'), label);
    assert.ok(el && !el.hidden, label); el.click(); await settleView();
  };
  await tap('Private challenges'); await tap('Manage challenge restrictions');
  const select = viewField(f.root, 'Choose a player');
  assert.deepEqual(select.children.map(o => o.value), ['', 'member_a', 'member_b']);
  const choose = async id => { select.value = id; select.dispatchEvent({ type: 'change' }); await settleView(); };
  await choose('member_a'); await choose('member_b');
  late.resolve({ data: { enabled: true, revision: 'r1' } }); await settleView();
  await tap('Restrict challenges'); assert.match(f.root.textContent, /Sam/); assert.equal(writes.length, 0);
  await tap('Cancel'); assert.equal(writes.length, 0);
  await tap('Restrict challenges'); await tap('Confirm restriction');
  assert.deepEqual(writes, [{ id: 'member_b', enabled: true, expectedRevision: 'r2' }]);
  assert.equal(select.disabled, true);
  await tap('Retry same request'); await tap('Check restriction');
  assert.deepEqual(reads, ['member_a', 'member_b', 'member_b']);
  await tap('Lift restriction'); await tap('Confirm lift');
  assert.deepEqual(writes[1], { id: 'member_b', enabled: false, expectedRevision: 'r3' });
  assert.match(f.root.textContent, /permission again/);
  await tap('Back to Private challenges'); await tap('Back to Discussions');
  assert.equal(f.root.ownerDocument.activeElement, viewButton(f.root, 'Private challenges'));
  mounted.close();
});

test('Pod handoff is separately gated and a host reviews the destination before explicit send', async () => {
  const own = viewEntry('a', 'Private date', { kind: 'meetup' }), peer = viewEntry('b', 'Peer date', { kind: 'meetup', isMine: false });
  const f = viewFixture([own, peer]), calls = [], approvalCode = 'pa1.pod_receiver.' + 'b'.repeat(64);
  f.handle.friendly = {};
  f.handle.playerToPod = {
    async request(input) { calls.push(['request', input]); return { data: { requestCode: 'pc1.' + 'c'.repeat(64) + '.' + 'd'.repeat(32) } }; },
    async reviewApproval(input) { calls.push(['review', input]); return { data: { destination: { id: 'pod_receiver', name: 'Receiving Pod' } } }; },
    async send(input) { calls.push(['send', input]); return { data: { id: 'challenge_' + 'e'.repeat(64) } }; },
    async open() { return { data: { role: 'sender', plan: { content: own.content }, replies: [] } }; },
  };
  const disabled = f.mount({ discussions: true, friendlyChallengeMembers: [] }); await disabled.ready;
  assert.equal(viewButton(f.root, 'Request a Pod challenge'), undefined); assert.equal(viewButton(f.root, 'Pod challenges'), undefined); disabled.close(); f.setCurrent(true);
  const enabled = f.mount({ discussions: true, friendlyChallengeMembers: [], playerToPodContext: { podId: 'pod_view', canApprove: false } }); await enabled.ready;
  const requests = descendants(f.root).filter(node => node.tagName === 'BUTTON' && node.textContent === 'Request a Pod challenge');
  assert.equal(requests.length, 1); assert.ok(viewButton(f.root, 'Pod challenges'));
  const draft = viewField(f.root, 'Post'); draft.value = 'Unsent discussion'; draft.dispatchEvent({ type: 'input' });
  requests[0].click(); await settleView(); assert.equal(calls.length, 1);
  const field = viewField(f.root, 'Approval code'); field.value = approvalCode; field.form.requestSubmit(); await settleView();
  assert.match(f.root.textContent, /Receiving Pod/); assert.equal(calls.length, 2);
  viewButton(f.root, 'Send challenge').click(); await settleView(); assert.equal(calls.length, 3);
  assert.deepEqual(calls[2][1], { planId: own.id, planRevision: own.revision, approvalCode, requestId: 'view_request_1' });
  viewButton(f.root, 'Back to Discussions').click(); assert.equal(draft.value, 'Unsent discussion'); assert.equal(f.document.activeElement, requests[0]); enabled.close();
});

test('represented handoff waits for exact preflight and previews both Pods before an explicit send', async () => {
  const own = viewEntry('a', 'Represented date', { kind: 'meetup' }), f = viewFixture([own]), gate = deferredView(), calls = [];
  const representation = { direction: 'pod-to-pod', actingSourcePodId: 'pod_view', source: { id: 'pod_view', name: 'Source Pod' }, destination: { id: 'pod_receiver', name: 'Receiving Pod' } };
  const approvalCode = 'ga1.pod_receiver.' + 'b'.repeat(64);
  f.handle.friendly = {};
  f.handle.podToPod = {
    preflight(input) { calls.push(['preflight', input]); return gate.promise; },
    async request(input) { calls.push(['request', input]); return { data: { requestCode: 'gc1.' + 'c'.repeat(64) + '.' + 'd'.repeat(32), representation: { ...representation, destination: undefined } } }; },
    async reviewApproval(input) { calls.push(['review', input]); return { data: { destination: representation.destination, representation } }; },
    async send(input) { calls.push(['send', input]); return { data: { id: 'challenge_' + 'e'.repeat(64) } }; },
    async open() { return { data: { role: 'sender', plan: { content: own.content }, representation, replies: [] } }; },
  };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } });
  await mounted.ready; await settleView();
  assert.equal(viewButton(f.root, 'Request a Pod-to-Pod challenge')?.hidden, true);
  assert.deepEqual(calls, [['preflight', { planId: own.id, planRevision: 1 }]]);
  gate.resolve({ data: { podId: 'pod_view', planId: own.id, planRevision: 1, eligible: true } }); await settleView();
  const trigger = viewButton(f.root, 'Request a Pod-to-Pod challenge'); assert.ok(trigger);
  const draft = viewField(f.root, 'Post'); draft.value = 'Preserved discussion draft'; draft.focus(); draft.setSelectionRange(2, 8);
  trigger.click(); await settleView();
  assert.match(f.root.querySelector('.pod-private-challenges').textContent, /Representing Source Pod/);
  const field = viewField(f.root, 'Pod approval code'); field.value = approvalCode; field.form.requestSubmit(); await settleView();
  const panel = f.root.querySelector('.pod-private-challenges'); assert.match(panel.textContent, /Source Pod/); assert.match(panel.textContent, /Receiving Pod/);
  assert.equal(calls.filter(([operation]) => operation === 'send').length, 0);
  viewButton(f.root, 'Send Pod-to-Pod challenge').click(); await settleView();
  assert.deepEqual(calls.at(-1), ['send', { planId: own.id, planRevision: 1, approvalCode, requestId: 'view_request_1' }]);
  assert.match(panel.textContent, /Source Pod.*Receiving Pod/);
  viewButton(f.root, 'Back to Discussions').click(); assert.equal(draft.value, 'Preserved discussion draft'); assert.equal(draft.selectionStart, 2); assert.equal(f.document.activeElement, trigger);
  mounted.close();
});

test('represented preflight stays bounded and cannot reveal a late retired row or account result', async () => {
  const rows = 'abcdef'.split('').map(letter => viewEntry(letter, letter, { kind: 'meetup' })), f = viewFixture(rows), calls = [];
  f.handle.friendly = {}; f.handle.podToPod = { preflight(input) { const gate = deferredView(); calls.push({ input, gate }); return gate.promise; } };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } });
  await mounted.ready; await settleView(); assert.equal(calls.length, 2);
  mounted.close();
  for (const { input, gate } of calls) gate.resolve({ data: { podId: 'pod_view', ...input, eligible: true } });
  await settleView(); assert.equal(calls.length, 2); assert.equal(viewButton(f.root, 'Request a Pod-to-Pod challenge'), undefined);
});

test('receiving owner explicitly approves and revokes after seeing both represented Pods and safe meetup', async () => {
  const f = viewFixture(), calls = [], requestCode = 'gc1.' + 'a'.repeat(64) + '.' + 'b'.repeat(32);
  const representation = { direction: 'pod-to-pod', actingSourcePodId: 'pod_source', source: { id: 'pod_source', name: 'Visiting Pod' }, destination: { id: 'pod_view', name: 'Home Pod' } };
  f.handle.friendly = {}; f.handle.podToPod = {
    async pending() { return { data: { items: [], nextCursor: null } }; },
    async reviewRequest(code) { calls.push(['review', code]); return { data: { plan: { content: viewMeeting('Safe meetup') }, enabled: false, revision: 'r1', representation } }; },
    async approve(code, revision) { calls.push(['approve', code, revision]); return { data: { enabled: true, revision: 'r2', approvalCode: 'ga1.pod_view.' + 'c'.repeat(64), representation } }; },
    async revoke(code, revision) { calls.push(['revoke', code, revision]); return { data: { enabled: false, revision: 'r3' } }; },
  };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Home Pod' } }); await mounted.ready;
  viewButton(f.root, 'Pod-to-Pod challenges').click(); await settleView();
  const field = viewField(f.root, 'Pod request code'); field.value = requestCode; field.form.requestSubmit(); await settleView();
  const panel = f.root.querySelector('.pod-private-challenges'); assert.match(panel.textContent, /Visiting Pod/); assert.match(panel.textContent, /Home Pod/); assert.match(panel.textContent, /Safe meetup/); assert.match(panel.textContent, /America\/Los_Angeles/);
  assert.deepEqual(calls, [['review', requestCode]]);
  viewButton(f.root, 'Approve Pod-to-Pod request').click(); await settleView(); assert.deepEqual(calls.at(-1), ['approve', requestCode, 'r1']);
  assert.ok(viewField(f.root, 'Pod approval code'));
  viewButton(f.root, 'Revoke Pod approval').click(); await settleView(); assert.deepEqual(calls.at(-1), ['revoke', requestCode, 'r2']);
  assert.equal(viewField(f.root, 'Pod approval code') == null, true); mounted.close();
});

for (const change of ['revision', 'cancelled', 'removed', 'replaced page', 'account']) test(`represented preflight retires its exact row on ${change}`, async () => {
  const row = viewEntry('a', 'Original', { kind: 'meetup' }), f = viewFixture([row]), reads = [], requests = [];
  f.handle.friendly = {}; f.handle.podToPod = {
    preflight(input) { const gate = deferredView(); reads.push({ input, gate }); return gate.promise; },
    async request(input) { requests.push(input); throw new Error('Must not request from retired result'); },
  };
  let hooks; f.handle.subscribe = (_scope, callbacks) => { hooks = callbacks; return { close() {} }; };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } }); await mounted.ready;
  assert.equal(reads.length, 1);
  const oldTrigger = viewButton(f.root, 'Request a Pod-to-Pod challenge');
  if (change === 'revision') hooks.onEntry({ ...row, revision: 2, content: { ...row.content, title: 'Revised' } });
  if (change === 'cancelled') hooks.onEntry({ ...row, revision: 2, content: { ...row.content, status: 'cancelled' } });
  if (change === 'removed') hooks.onEntry({ id: row.id, kind: row.kind, removed: true });
  if (change === 'replaced page') { f.behavior.history = async () => viewDTO([viewEntry('b', 'Replacement', { kind: 'meetup' })]); viewButton(f.root, 'Refresh').click(); await settleView(); }
  if (change === 'account') f.setCurrent(false);
  reads[0].gate.resolve({ data: { podId: 'pod_view', ...reads[0].input, eligible: true } }); await settleView();
  oldTrigger.click(); await settleView(); assert.equal(requests.length, 0);
  assert.equal(descendants(f.root).filter(node => node.dataset.privateRepresentedChallengePlan === row.id && !node.hidden).length, 0);
  mounted.close(); for (const read of reads.slice(1)) read.gate.reject(new Error('retired test request')); await settleView();
});

for (const target of ['player', 'Pod']) test('Replying keeps the unchanged meetup challenge to a ' + target + ' usable without new checks', async () => {
  const row = viewEntry('a', 'Meetup', { kind: 'meetup' }), f = viewFixture([row]);
  const checks = [], visits = [];
  f.handle.comments = async parentId => ({ data: { parentId, parentRemoved: false, entries: [], nextCursor: null } });
  f.handle.createComment = async (parentId, input) => ({ data: { parentId, entry: {
    ...viewEntry('b', input.content.text), id: 'comment_' + 'b'.repeat(64), kind: 'comment', parentId } } });
  f.handle.friendly = {};
  f.handle.podToPod = {
    async preflight(input) { checks.push('Pod'); return { data: { podId: 'pod_view', ...input, eligible: true } }; },
    async request(input) { visits.push(input.planId); return { data: { requestCode: 'gc1.' + 'c'.repeat(64) + '.' + 'd'.repeat(32), representation: { source: { name: 'Source Pod' } } } }; },
  };
  const privateChallenges = { sourcePodId: 'pod_view', probe: () => ({
    opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true,
    async preflight() { checks.push('player'); }, close() {},
  }), mount({ source }) { visits.push(source.planId); return { close() {} }; } };
  const mounted = f.mount({ discussions: true, privateChallenges, friendlyChallengeMembers: [],
    podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } });
  await mounted.ready; await settleView();
  viewButton(f.root, 'Replies').click(); await settleView();
  const input = viewField(f.root, 'Reply');
  input.value = 'Still playing'; input.dispatchEvent({ type: 'input' }); input.form.requestSubmit(); await settleView();
  assert.match(f.root.textContent, /Still playing/);
  const trigger = viewButton(f.root, target === 'Pod' ? 'Request a Pod-to-Pod challenge' : 'Challenge a player as this Pod');
  assert.equal(trigger.hidden, false); trigger.click(); await settleView();
  assert.deepEqual(visits, [row.id]); assert.deepEqual(checks.sort(), ['Pod', 'player']);
  mounted.close();
});

test('Only approaching owned meetups trigger plan checks, once per current row', async () => {
  const rows = ['a', 'b'].map(letter => viewEntry(letter, letter, { kind: 'meetup' }));
  const f = viewFixture(rows), observed = new Set(), checks = [], probes = [];
  let notify, hooks, disconnected = false;
  f.document.defaultView.IntersectionObserver = class {
    constructor(callback) { notify = callback; }
    observe(item) { observed.add(item); }
    unobserve(item) { observed.delete(item); }
    disconnect() { disconnected = true; observed.clear(); }
  };
  f.handle.subscribe = (_, value) => { hooks = value; return { close() {} }; };
  f.handle.friendly = {};
  f.handle.podToPod = { async preflight(input) { checks.push(['pod', input.planId]); return { data: { podId: 'pod_view', ...input, eligible: true } }; } };
  const option = name => ({ sourcePodId: 'pod_view', probe() {
    probes.push(name);
    return { opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true,
      async preflight(input) { checks.push(['player', input.planId]); }, close() {} };
  }, mount() {} });
  const mounted = f.mount({ discussions: true, privateChallenges: option('private'), comePlay: option('public'),
    friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } });
  await mounted.ready; await settleView();
  assert.deepEqual(probes, []); assert.deepEqual(checks, []); assert.equal(observed.size, 2);
  const [first, second] = [...observed];
  notify([{ target: first, isIntersecting: true }]); await settleView();
  assert.deepEqual(probes.sort(), ['private', 'public']);
  assert.deepEqual(checks, [['pod', first.dataset.entryId], ['player', first.dataset.entryId]]);
  notify([{ target: first, isIntersecting: false }]);
  notify([{ target: first, isIntersecting: true }]); await settleView();
  assert.equal(checks.length, 2);
  hooks.onEntry({ id: second.dataset.entryId, kind: 'meetup', removed: true });
  assert.equal(observed.has(second), false);
  notify([{ target: second, isIntersecting: true }]); await settleView();
  assert.equal(checks.length, 2);
  mounted.close(); assert.equal(disconnected, true);
  notify([{ target: first, isIntersecting: true }]); await settleView();
  assert.equal(checks.length, 2);
});

test('represented preflight checks only loaded own scheduled meetups and refills its two read slots', async () => {
  const own = 'abc'.split('').map(letter => viewEntry(letter, letter, { kind: 'meetup' }));
  const peer = viewEntry('d', 'Peer', { kind: 'meetup', isMine: false }), cancelled = viewEntry('e', 'Cancelled', { kind: 'meetup' }); cancelled.content.status = 'cancelled';
  const f = viewFixture([...own, peer, cancelled, viewEntry('f', 'Post')]), reads = [];
  f.handle.friendly = {}; f.handle.podToPod = { preflight(input) { const gate = deferredView(); reads.push({ input, gate }); return gate.promise; } };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } }); await mounted.ready;
  assert.equal(reads.length, 2); reads[0].gate.reject(new Error('Not original host')); await settleView(); assert.equal(reads.length, 3);
  assert.deepEqual(new Set(reads.map(read => read.input.planId)), new Set(own.map(row => row.id)));
  for (const read of reads.slice(1)) read.gate.resolve({ data: { podId: 'pod_view', ...read.input, eligible: true } }); await settleView();
  assert.equal(descendants(f.root).filter(node => node.dataset.privateRepresentedChallengePlan && !node.hidden).length, 2); mounted.close();
});

test('a new view mutation epoch replaces its preflight control without leaving stale duplicate actions', async () => {
  const row = viewEntry('a', 'Meetup', { kind: 'meetup' }), f = viewFixture([row]);
  f.handle.friendly = {}; f.handle.podToPod = { async preflight(input) { return { data: { podId: 'pod_view', ...input, eligible: true } }; } };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } }); await mounted.ready; await settleView();
  const post = viewField(f.root, 'Post'); post.value = 'New post'; post.form.requestSubmit(); await settleView();
  assert.equal(descendants(f.root).filter(node => node.dataset.privateRepresentedChallengePlan === row.id).length, 1); mounted.close();
});

test('represented Back restores scroll and visible menu focus while revised meetup eligibility is pending', async () => {
  const row = viewEntry('a', 'Meetup', { kind: 'meetup' }), f = viewFixture([row]), held = deferredView(); let hooks, reads = 0;
  f.handle.subscribe = (_scope, callbacks) => { hooks = callbacks; return { close() {} }; };
  f.handle.friendly = {}; f.handle.podToPod = {
    preflight(input) { return ++reads === 1 ? Promise.resolve({ data: { podId: 'pod_view', ...input, eligible: true } }) : held.promise; },
    async request() { return { data: { requestCode: 'gc1.' + 'c'.repeat(64) + '.' + 'd'.repeat(32), representation: { source: { name: 'Source Pod' } } } }; },
  };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' } }); await mounted.ready; await settleView();
  f.root.scrollTop = 79; viewButton(f.root, 'Request a Pod-to-Pod challenge').click(); await settleView();
  hooks.onEntry({ ...row, revision: 2 }); await settleView();
  const hidden = viewButton(f.root, 'Request a Pod-to-Pod challenge'); assert.equal(hidden.hidden, true);
  hidden.focus = () => { if (!hidden.hidden) f.document.activeElement = hidden; };
  f.root.scrollTop = 0; viewButton(f.root, 'Back to Discussions').click();
  assert.equal(f.document.activeElement === viewButton(f.root, 'Pod-to-Pod challenges'), true); assert.equal(f.root.scrollTop, 79);
  mounted.close(); held.reject(new Error('retired')); await settleView();
});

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

test('Game story composer requires own game/commentary and previews only checked facts for the named Pod', async () => {
  const f = viewFixture(), story = { kind: 'game-story', attachment: { kind: 'saved-game', schemaVersion: 1, facts: { result: 'tied' } } };
  f.handle.gameStorySources = async () => ({ targetAccountId: 'acct_viewer', data: { schemaVersion: 2, podId: 'pod_view', items: [{ gameId: 'game_owned', completedAt: 1000, facts: { commanderName: 'Literal <Commander>', result: 'tied', durationMs: 0 }, position: { branch: 'native', value: 1000, key: 'owned' } }], nextCursor: null } });
  f.behavior.create = input => ({ ...viewDTO([]), data: { podId: 'pod_view', entry: { ...viewEntry('d', input.content.text), id: 'post_' + 'd'.repeat(64), kind: 'post', content: input.content, story } } });
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' }); await mounted.ready;
  viewButton(f.root, 'Game story').click(); await settleView(); const form = f.root.querySelectorAll('form').find(form => form.getAttribute('aria-label') === 'Share a Game story');
  const picker = viewField(form, 'Choose a saved game'), commentary = viewField(form, 'Commentary'); picker.value = 'game_owned'; picker.dispatchEvent({ type: 'change' });
  assert.ok(form.querySelectorAll('input[type="checkbox"]').every(input => input.checked === false));
  commentary.value = 'My own commentary'; commentary.dispatchEvent({ type: 'input' }); form.requestSubmit(); await settleView();
  const preview = form.querySelectorAll('section').find(section => section.getAttribute('aria-label') === 'Game story preview'); assert.match(preview.textContent, /Posting to Friday Pod/); assert.doesNotMatch(preview.textContent, /Commander|From my saved game|game_owned/);
  const result = form.querySelector('input[name="storyFact_result"]'); result.checked = true; result.dispatchEvent({ type: 'change' }); form.requestSubmit(); await settleView();
  assert.match(preview.textContent, /Draw/); assert.doesNotMatch(preview.textContent, /Literal <Commander>/);
  form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1);
  assert.deepEqual(f.calls.create[0][0].story, { gameId: 'game_owned', fields: ['result'] }); assert.equal(commentary.value, '');
  assert.match(f.root.textContent, /Game story · From my saved game/); mounted.close();
});

test('My moment starts with a blank caption and unchecked whole card, then reviews the named Pod without sending', async () => {
  const f = viewFixture(), card = { schemaVersion: 1, id: 'arc-complete', category: 'Arc Complete', title: 'Arc Complete', variant: 0,
    line: 'You finished this game at the table.', fact: 'Game finished', art: 'arc-complete' }; let reads = 0;
  f.handle.personalMomentSources = async () => { reads++; return { targetAccountId: 'acct_viewer', data: { schemaVersion: 2, podId: 'pod_view', items: [{ gameId: 'game_owned', completedAt: 1000, moment: card, position: { branch: 'native', value: 1000, key: 'owned' } }], nextCursor: null } }; };
  f.behavior.create = input => ({ ...viewDTO([]), data: { podId: 'pod_view', entry: { ...viewEntry('e', input.content.text), id: 'post_' + 'e'.repeat(64), kind: 'post', content: input.content,
    story: { kind: 'personal-moment', ...(input.story.selection ? { attachment: card } : {}) } } } });
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' }); await mounted.ready;
  viewButton(f.root, 'My moment').click(); const form = f.root.querySelectorAll('form').find(form => form.getAttribute('aria-label') === 'Share My moment');
  const caption = viewField(form, 'Caption (required)'), attach = form.querySelector('input[name="momentAttach"]'); assert.equal(caption.value, ''); assert.equal(attach.checked, false); assert.equal(reads, 0);
  caption.value = 'My own moment'; caption.dispatchEvent({ type: 'input' }); form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0); assert.equal(reads, 0);
  const preview = form.querySelectorAll('section').find(section => section.getAttribute('aria-label') === 'My moment preview'); assert.match(preview.textContent, /Posting to Friday Pod/); assert.equal(f.document.activeElement, preview);
  form.requestSubmit(); await settleView(); assert.deepEqual(f.calls.create[0][0].story, { kind: 'personal-moment' }); assert.equal(caption.value, '');
  assert.equal(form.hidden, true); viewButton(f.root, 'My moment').click();
  attach.checked = true; attach.dispatchEvent({ type: 'change' }); await settleView(); const picker = viewField(form, 'Choose a preserved moment'); picker.value = 'game_owned'; picker.dispatchEvent({ type: 'change' });
  caption.value = 'Another own caption'; caption.dispatchEvent({ type: 'input' }); form.requestSubmit(); await settleView(); assert.match(preview.textContent, /Game finished/); assert.doesNotMatch(preview.textContent, /game_owned|selection/);
  form.requestSubmit(); await settleView(); assert.deepEqual(f.calls.create.at(-1)[0].story, { kind: 'personal-moment', selection: { gameId: 'game_owned' } }); assert.equal(reads, 1); mounted.close();
});

test('My moment IME blocks preview submission and a held save keeps the newer caption draft', async () => {
  const f = viewFixture(); f.handle.personalMomentSources = () => assert.fail('Caption-only read a game'); let release;
  f.behavior.create = input => new Promise(done => { release = () => done({ ...viewDTO([]), data: { podId: 'pod_view', entry: { ...viewEntry('f', input.content.text), id: 'post_' + 'f'.repeat(64), kind: 'post', content: input.content, story: { kind: 'personal-moment' } } } }); });
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' }); await mounted.ready; viewButton(f.root, 'My moment').click();
  const form = f.root.querySelectorAll('form').find(form => form.getAttribute('aria-label') === 'Share My moment'), caption = viewField(form, 'Caption (required)');
  caption.value = 'First caption'; caption.dispatchEvent({ type: 'input' }); caption.dispatchEvent({ type: 'compositionstart' }); form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0);
  caption.dispatchEvent({ type: 'compositionend' }); form.requestSubmit(); await settleView(); form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1);
  caption.value = 'Newer caption'; caption.dispatchEvent({ type: 'input' }); release(); await settleView(); assert.equal(caption.value, 'Newer caption'); assert.equal(mounted.hasDrafts(), true); mounted.close(); assert.equal(caption.value, '');
});

test('Discussions selected reply mounts the validated initial window once and protects its draft', async () => {
  const parent = { ...viewEntry('a', 'Canonical parent'), id: 'post_' + 'a'.repeat(64), kind: 'post' };
  const reply = { ...viewEntry('b', 'Exact selected reply'), id: 'comment_' + 'b'.repeat(64), kind: 'comment', parentId: parent.id };
  const f = viewFixture([parent]); f.handle.comments = () => assert.fail('Selected window refetched its initial reply page');
  const subscriptions = [];
  f.handle.subscribe = scope => { subscriptions.push(scope); return { close() {} }; };
  const mounted = f.mount({ discussions: true, selectedReply: { parentId: parent.id, selectedReplyId: reply.id, entries: [reply], nextCursor: null, parentRemoved: false } });
  await mounted.ready;
  assert.deepEqual(subscriptions, [{ parentId: parent.id }]);
  const panel = f.root.querySelector('.pod-replies'); assert.equal(panel.hidden, false);
  assert.match(panel.textContent, /Selected reply/); assert.match(panel.textContent, /Exact selected reply/);
  assert.equal(f.document.activeElement.dataset.replyId, reply.id); assert.equal(mounted.hasDrafts(), false);
  const input = viewField(panel, 'Reply'); input.value = 'Unsent reply'; assert.equal(mounted.hasDrafts(), true);
  mounted.focusDraft(); assert.equal(f.document.activeElement, input); assert.equal(input.value, 'Unsent reply'); mounted.close();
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

test('Discussions expired unpublished reply keeps its text and a new explicit submit uses a new ID', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), calls = [];
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved: false, entries: [], nextCursor: null } });
  f.handle.createComment = async (parentId, input) => { calls.push(input); throw Object.assign(new Error('PRIVATE'), { code: 'GROUP_CONTENT_ABORTED' }); };
  const mounted = f.mount({ discussions: true }); await mounted.ready; viewButton(f.root, 'Replies').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'Kept reply'; input.dispatchEvent({ type: 'input' }); input.form.requestSubmit(); await settleView();
  assert.equal(input.value, 'Kept reply'); assert.match(f.root.textContent, /That reply wasn’t saved. Send it again./);
  input.form.requestSubmit(); await settleView(); assert.equal(calls.length, 2); assert.notEqual(calls[0].createRequestId, calls[1].createRequestId);
  assert.equal(input.value, 'Kept reply'); mounted.close();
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

test('Discussions appends the original older page after a reply without a second request', async () => {
  const parent = viewEntry('a', 'Current message');
  const f = viewFixture([parent], { nextCursor: 'older_cursor' });
  const history = deferredView(), sent = [];
  f.behavior.history = () => history.promise;
  f.handle.comments = async parentId => {
    assert.equal(parentId, parent.id);
    return viewDTO([]);
  };
  f.handle.createComment = async (parentId, { content }) => {
    sent.push({ parentId, content });
    const entry = { ...viewEntry('b', content.text), kind: 'comment', id: 'comment_' + 'b'.repeat(64), parentId };
    return { data: { entry } };
  };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Load older').click();
  assert.equal(f.calls.history.length, 1);
  viewButton(f.root, 'Replies').click();
  await settleView();
  assert.equal(f.root.querySelector('.pod-replies').hidden, false);
  const input = viewField(f.root, 'Reply');
  input.value = 'I can play';
  viewButton(f.root, 'Post reply').click();
  await settleView();
  assert.deepEqual(sent, [{ parentId: parent.id, content: { text: 'I can play' } }]);
  assert.equal(input.value, '');
  input.focus();
  input.value = 'Second draft';
  history.resolve(viewDTO([viewEntry('c', 'Earlier message')], 'next_cursor'));
  await settleView();
  assert.match(f.root.textContent, /Earlier message/);
  assert.equal(f.calls.history.length, 1);
  assert.match(f.root.textContent, /I can play/);
  assert.equal(f.document.activeElement, input);
  assert.equal(input.value, 'Second draft');
  f.behavior.history = async () => viewDTO([viewEntry('d', 'Oldest message')]);
  viewButton(f.root, 'Load older').click();
  await settleView();
  assert.deepEqual(f.calls.history.map(([page]) => page.cursor), ['older_cursor', 'next_cursor']);
  assert.match(f.root.textContent, /Oldest message/);
  assert.equal(viewField(f.root, 'Reply'), input);
  mounted.close();
});

test('older messages can arrive during a reply send without clearing the next draft or allowing a duplicate send', async () => {
  const parent = viewEntry('a', 'Current message'), f = viewFixture([parent], { nextCursor: 'older_cursor' });
  const history = deferredView(), send = deferredView();
  f.behavior.history = () => history.promise;
  f.handle.comments = async () => viewDTO([]);
  let sends = 0;
  f.handle.createComment = () => { sends++; return send.promise; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Load older').click();
  viewButton(f.root, 'Replies').click();
  await settleView();
  const input = viewField(f.root, 'Reply');
  input.value = 'First reply';
  input.form.requestSubmit();
  input.focus();
  input.value = 'Next draft';
  input.dispatchEvent({ type: 'input' });
  history.resolve(viewDTO([viewEntry('b', 'Earlier message')]));
  await settleView();
  assert.match(f.root.textContent, /Earlier message/);
  assert.equal(viewButton(f.root, 'Post reply').disabled, true);
  input.form.requestSubmit();
  assert.equal(sends, 1);
  const entry = { ...viewEntry('c', 'First reply'), kind: 'comment', id: 'comment_' + 'c'.repeat(64), parentId: parent.id };
  send.resolve({ data: { entry } });
  await settleView();
  assert.match(f.root.textContent, /First reply/);
  assert.equal(f.document.activeElement, input);
  assert.equal(input.value, 'Next draft');
  assert.equal(f.calls.history.length, 1);
  mounted.close();
});

test('a reply cannot restore an older request already invalidated by a root removal', async () => {
  const parent = viewEntry('a', 'Removable message'), f = viewFixture([parent], { nextCursor: 'older_cursor' });
  const history = deferredView();
  const reply = { ...viewEntry('b', 'Independent reply'), kind: 'comment', id: 'comment_' + 'b'.repeat(64), parentId: parent.id };
  f.behavior.history = () => history.promise;
  f.handle.comments = async () => viewDTO([reply]);
  f.handle.removeComment = async (parentId, id) => ({ data: { parentId, id, removed: true } });
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Replies').click();
  await settleView();
  viewButton(f.root, 'Load older').click();
  viewButton(f.root, 'Remove').click();
  await settleView();
  viewButton(f.root, 'Remove reply').click();
  await settleView();
  history.resolve(viewDTO([viewEntry('c', 'Invalidated page')]));
  await settleView();
  assert.match(f.root.textContent, /Post removed/);
  assert.doesNotMatch(f.root.textContent, /Invalidated page|Independent reply|Removable message/);
  assert.equal(viewButton(f.root, 'Load older').hidden, false);
  mounted.close();
});

test('Discussions preserves a pending reply read when the older timeline settles first', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent], { nextCursor: 'older_cursor' });
  const history = deferredView(), comments = deferredView();
  f.behavior.history = () => history.promise;
  f.handle.comments = () => comments.promise;
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Load older').click();
  viewButton(f.root, 'Replies').click();
  assert.match(f.root.textContent, /Loading replies/);
  history.resolve(viewDTO([viewEntry('b', 'Earlier message')]));
  await settleView();
  assert.match(f.root.textContent, /Earlier message/);
  assert.equal(viewButton(f.root, 'Post reply').disabled, true);
  const reply = { ...viewEntry('c', 'Pending reply'), id: 'comment_' + 'c'.repeat(64), kind: 'comment', parentId: parent.id };
  comments.resolve(viewDTO([reply]));
  await settleView();
  assert.match(f.root.textContent, /Pending reply/);
  assert.equal(viewButton(f.root, 'Post reply').disabled, false);
  mounted.close();
});

test('an older Discussions page cannot replay a live reply after its confirmed removal', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent], { nextCursor: 'older_cursor' });
  const child = { ...viewEntry('b', 'Deleted reply'), kind: 'comment', id: 'comment_' + 'b'.repeat(64), parentId: parent.id };
  const history = deferredView();
  let stream;
  f.handle.subscribe = (scope, hooks) => { stream = hooks; return { close() {} }; };
  f.behavior.history = () => history.promise;
  f.handle.comments = async () => viewDTO([child]);
  f.handle.removeComment = async (parentId, id) => ({ data: { parentId, id, removed: true } });
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Replies').click();
  await settleView();
  viewButton(f.root, 'Load older').click();
  stream.onEntry(child);
  viewButton(f.root, 'Remove reply').click();
  await settleView();
  assert.doesNotMatch(f.root.textContent, /Deleted reply/);
  history.resolve(viewDTO([]));
  await settleView();
  assert.doesNotMatch(f.root.textContent, /Deleted reply/);
  mounted.close();
});

test('the focused Replies toggle stays with its parent when a removal arrives during older paging', async () => {
  const parent = viewEntry('a', 'Root'), sibling = viewEntry('b', 'Another message');
  const f = viewFixture([parent, sibling], { nextCursor: 'older_cursor' });
  const history = deferredView();
  let stream;
  f.behavior.history = () => history.promise;
  f.handle.subscribe = (scope, hooks) => { stream = hooks; return { close() {} }; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Load older').click();
  const toggle = viewButton(f.root, 'Replies');
  toggle.focus();
  stream.onEntry({ id: parent.id, kind: parent.kind, removed: true });
  history.resolve(viewDTO([]));
  await settleView();
  assert.match(f.root.textContent, /Post removed/);
  assert.equal(f.document.activeElement === toggle, true);
  assert.equal(toggle.closest('article').dataset.entryId, parent.id);
  mounted.close();
});

test('Discussions keeps the selected live thread when another thread collapses', async () => {
  const a = viewEntry('a', 'First'), b = viewEntry('b', 'Second'), f = viewFixture([a, b]), streams = [];
  f.handle.comments = async parentId => ({ data: { parentId, entries: [], nextCursor: null } });
  f.handle.subscribe = (scope, hooks) => {
    const stream = { scope, hooks, closed: false };
    streams.push(stream); return { close() { stream.closed = true; } };
  };
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  const toggle = row => viewButton(f.root.querySelectorAll('article').find(el => el.dataset.entryId === row.id), 'Replies');
  toggle(a).click(); await settleView();
  toggle(b).click(); await settleView();
  toggle(a).click(); await settleView();
  assert.deepEqual(streams.map(s => s.scope), [{}, { parentId: a.id }, { parentId: b.id }]);
  assert.deepEqual(streams.map(s => s.closed), [true, true, false]);
  streams[2].hooks.onEntry({ ...viewEntry('c', 'Still receiving'), id: 'comment_' + 'c'.repeat(64), kind: 'comment', parentId: b.id });
  assert.match(f.root.textContent, /Still receiving/);
  toggle(b).click(); await settleView();
  assert.equal(streams[2].closed, true);
  assert.deepEqual(streams.slice(3).map(s => s.scope), [{}]);
  mounted.close();
});

test('Discussions refresh cannot clear a missed reply or settle a gap during an earlier reply read', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), streams = [], held = deferredView();
  const page = { data: { parentId: parent.id, entries: [], nextCursor: null } };
  f.root.className = 'competition-content'; f.root.clientHeight = 600;
  let reads = 0;
  f.handle.comments = async () => ++reads === 2 ? held.promise : page;
  f.handle.subscribe = (scope, hooks) => { streams.push(hooks); return { close() {} }; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Replies').click(); await settleView();
  const panel = f.root.querySelector('.pod-replies'), notice = panel.querySelector('[role=status]');
  const input = viewField(panel, 'Reply');
  input.value = 'Draft 東京'; input.focus(); input.setSelectionRange(8, 8); input.dispatchEvent({ type: 'compositionstart' });
  f.root.scrollTop = 100;
  input.getBoundingClientRect = () => {
    const top = 410 + (notice.textContent ? 45 : 0) - f.root.scrollTop;
    return { top, bottom: top + 80 };
  };
  streams[0].onMissed();
  assert.equal(notice.textContent, '');
  streams.at(-1).onMissed(); streams.at(-1).onMissed();
  assert.match(notice.textContent, /Refresh replies/);
  assert.equal(f.root.scrollTop, 145);
  assert.equal(f.calls.history.length, 0);
  assert.equal(reads, 1);
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.doesNotMatch(f.root.textContent, /Live updates may be missing/);
  assert.match(notice.textContent, /Refresh replies/);
  assert.equal(reads, 1);
  viewButton(panel, 'Refresh replies').click();
  streams.at(-1).onMissed();
  held.resolve(page); await settleView();
  assert.match(notice.textContent, /Refresh replies/);
  viewButton(panel, 'Refresh replies').click(); await settleView();
  assert.equal(notice.textContent, '');
  assert.equal(reads, 3);
  assert.equal(f.document.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['Draft 東京', 8, 8]);
  assert.equal(f.root.scrollTop, 100);
  mounted.close();
});

test('A missed update below the viewport does not scroll the visible discussion', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]); let stream;
  f.root.className = 'competition-content'; f.root.clientHeight = 600;
  f.handle.comments = async () => ({ data: { entries: [], nextCursor: null } });
  f.handle.subscribe = (scope, hooks) => { stream = hooks; return { close() {} }; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Replies').click(); await settleView();
  const panel = f.root.querySelector('.pod-replies'), notice = panel.querySelector('[role=status]');
  f.root.scrollTop = 100;
  panel.querySelector('li').getBoundingClientRect = () => {
    const top = 1000 + (notice.textContent ? 60 : 0) - f.root.scrollTop;
    return { top, bottom: top + 80 };
  };
  stream.onMissed();
  assert.match(notice.textContent, /Refresh replies/);
  assert.equal(f.root.scrollTop, 100);
  mounted.close();
});

test('Replies page forward to newer messages without appending a live reply across a gap', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), cursors = []; let stream;
  const reply = n => ({ ...viewEntry('b', 'Response ' + n, { createdAt: 1000 + n }),
    id: 'comment_' + String(n).repeat(64), kind: 'comment', parentId: parent.id });
  f.handle.comments = async (parentId, { cursor }) => {
    cursors.push(cursor);
    return { data: { parentId, entries: (cursor ? [6, 7] : [1, 2, 3, 4, 5]).map(reply), nextCursor: cursor ? null : 'later' } };
  };
  f.handle.subscribe = (scope, hooks) => { stream = hooks; return { close() {} }; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Replies').click(); await settleView();
  const panel = f.root.querySelector('.pod-replies'), input = viewField(panel, 'Reply');
  input.value = 'Keep this draft';
  const newer = viewButton(panel, 'Newer replies'), older = viewButton(panel, 'Older replies');
  assert.equal(newer.hidden, false); assert.equal(older.hidden, true);
  stream.onEntry(reply(7));
  assert.doesNotMatch(panel.textContent, /Response 7/);
  assert.match(panel.querySelector('[role=status]').textContent, /Newer replies/);
  assert.deepEqual(cursors, [null]);
  newer.focus(); newer.click(); await settleView();
  assert.equal(newer.hidden, true); assert.equal(older.hidden, false);
  assert.equal(f.document.activeElement === viewButton(panel, 'Refresh replies'), true);
  stream.onEntry({ ...reply(2), revision: 2 });
  stream.onEntry(reply(4));
  assert.doesNotMatch(panel.textContent, /Response [24]/);
  stream.onEntry(reply(9));
  stream.onEntry(reply(8));
  stream.onEntry({ ...reply(7), revision: 2, content: { text: 'Edited 7' } });
  assert.match(panel.textContent, /Response 6.*Edited 7.*Response 8.*Response 9/);
  viewButton(panel, 'Refresh replies').click(); await settleView();
  older.click(); await settleView();
  assert.match(panel.textContent, /Response 1.*Response 5/);
  assert.deepEqual(cursors, [null, 'later', 'later', null]);
  assert.equal(viewField(panel, 'Reply'), input);
  assert.equal(input.value, 'Keep this draft');
  mounted.close();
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

for (const mode of ['reply', 'edit', 'outside viewport']) test('Live reply preserves the visible typing position · ' + mode, async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]);
  f.root.className = 'competition-content';
  f.root.clientHeight = 600;
  const child = { ...viewEntry('b', 'First reply'), id: 'comment_' + 'b'.repeat(64), kind: 'comment', parentId: parent.id };
  let hooks;
  f.handle.comments = async () => ({ data: { parentId: parent.id, entries: mode === 'edit' ? [child] : [], nextCursor: null } });
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  viewButton(f.root, 'Replies').click();
  await settleView();
  if (mode === 'edit') viewButton(f.root, 'Edit reply').click();
  const input = viewField(f.root, mode === 'edit' ? 'Edit reply' : 'Reply');
  input.value = 'Draft 東京'; input.focus(); input.setSelectionRange(8, 8);
  input.dispatchEvent({ type: 'compositionstart' });
  f.root.scrollTop = 100;
  input.getBoundingClientRect = () => {
    const start = mode === 'outside viewport' ? 810 : 410;
    const top = start + (f.root.textContent.includes('Incoming reply') ? 165 : 0) - f.root.scrollTop;
    return { top, bottom: top + 80 };
  };
  hooks.onEntry({ ...child, id: 'comment_' + 'c'.repeat(64), content: { text: 'Incoming reply' } });
  await settleView();
  assert.match(f.root.textContent, /Incoming reply/);
  assert.equal(f.root.scrollTop, mode === 'outside viewport' ? 100 : 265);
  assert.equal(f.document.activeElement, input);
  assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['Draft 東京', 8, 8]);
  mounted.close();
});

function switchDiscussionApp(f, mounted, hidden, restored) {
  f.document.hidden = hidden;
  f.document.visibilityState = hidden ? 'hidden' : 'visible';
  if (hidden) assert.equal(mounted.pauseDraft(restored), true);
  f.document.dispatchEvent({ type: 'visibilitychange' });
}

test('Discussions app switch protects the draft and cursor until a fresh read, including a switch during open', async () => {
  const opening = deferredView(), check = deferredView(), f = viewFixture([], { opened: opening.promise });
  const streams = []; let restored = 0;
  f.handle.subscribe = () => { const stream = { close() { this.closed = true; } }; streams.push(stream); return stream; };
  f.behavior.history = () => check.promise;
  const mounted = f.mount({ discussions: true });
  viewButton(f.root, 'Share a post').click();
  const input = viewField(f.root, 'Post'); input.value = 'one two three'; input.setSelectionRange(4, 7);
  input.dispatchEvent({ type: 'compositionstart' }); f.root.scrollTop = 45;
  switchDiscussionApp(f, mounted, true, () => restored++);
  assert.equal(viewField(f.root, 'Post'), undefined); assert.equal(f.calls.history.length, 0);
  assert.equal(f.document.activeElement, f.document.body); input.form.requestSubmit();
  opening.resolve(viewDTO([viewEntry('a', 'PRIVATE')])); await mounted.ready;
  assert.equal(f.root.textContent.includes('PRIVATE'), false); assert.equal(streams.length, 0);
  switchDiscussionApp(f, mounted, false); await settleView();
  assert.deepEqual(f.calls.history, [[{ limit: 1 }]]);
  assert.equal(viewField(f.root, 'Post'), undefined); assert.equal(restored, 0);
  check.resolve(viewDTO([viewEntry('a', 'PRIVATE')])); await settleView();
  assert.equal(restored, 1); assert.equal(viewField(f.root, 'Post'), input);
  assert.equal(f.document.activeElement, input); assert.equal(input.value, 'one two three');
  assert.deepEqual([input.selectionStart, input.selectionEnd, f.root.scrollTop], [4, 7, 45]);
  input.form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 0);
  input.dispatchEvent({ type: 'compositionend' });
  switchDiscussionApp(f, mounted, true); assert.equal(streams.length, 1); assert.equal(streams[0].closed, true);
  input.form.requestSubmit(); assert.equal(f.calls.create.length, 0);
  switchDiscussionApp(f, mounted, false); await settleView();
  assert.equal(streams.length, 2); assert.equal(f.calls.create.length, 0);
  input.form.requestSubmit(); await settleView(); assert.equal(f.calls.create.length, 1);
  assert.equal(f.calls.create[0][0].content.text, 'one two three');
  mounted.close(); assert.equal(input.value, '');
});

test('Discussions preserves a reply and its parent through an offline return and a second app switch', async () => {
  const parent = viewEntry('a', 'Root'), f = viewFixture([parent]), held = deferredView();
  f.handle.comments = async parentId => ({ ...viewDTO([]), data: { podId: 'pod_view', parentId, parentRemoved: false, entries: [], nextCursor: null } });
  const mounted = f.mount({ discussions: true }); await mounted.ready; viewButton(f.root, 'Replies').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'Draft reply'; input.focus(); input.setSelectionRange(3, 3);
  const blur = input.blur.bind(input);
  let finished = false;
  input.dispatchEvent({ type: 'compositionstart' });
  input.blur = () => {
    if (input.isConnected) { input.dispatchEvent({ type: 'compositionend' }); finished = true; }
    blur();
  };
  f.behavior.history = () => held.promise;
  switchDiscussionApp(f, mounted, true); switchDiscussionApp(f, mounted, false); await settleView();
  assert.ok(finished);
  switchDiscussionApp(f, mounted, true);
  f.behavior.history = async () => { throw new Error('offline'); };
  switchDiscussionApp(f, mounted, false); await settleView();
  held.resolve(viewDTO([parent])); await settleView();
  assert.equal(viewField(f.root, 'Reply'), undefined); assert.equal(f.root.textContent.includes('Root'), false);
  const middle = viewEntry('b', 'While away'), newest = viewEntry('c', 'Newest');
  f.behavior.history = () => viewDTO([newest], 'more');
  input.getBoundingClientRect = () => ({ top: 120 - f.root.scrollTop, bottom: 170 - f.root.scrollTop });
  viewButton(f.root, 'Try again').click(); await settleView();
  assert.ok(viewField(f.root, 'Reply') === input, f.root.textContent); assert.equal(input.value, 'Draft reply'); assert.equal(input.selectionStart, 3);
  assert.equal(input.getBoundingClientRect().top, 0);
  assert.match(f.root.textContent, /Live updates may be missing/);
  assert.match(f.root.textContent, /Refresh replies to check/);
  assert.equal(f.calls.retry.length, 0); assert.equal(f.calls.history.length, 3);
  f.behavior.history = () => viewDTO([newest, middle, parent]);
  viewButton(f.root, 'Refresh').click(); await settleView();
  assert.match(f.root.textContent, /While away/); assert.ok(f.root.contains(input)); assert.equal(input.value, 'Draft reply');
  assert.equal(input.closest('article').dataset.entryId, parent.id);
  mounted.close();
});

test('Discussions returning from a switch never resends an uncertain post', async () => {
  const f = viewFixture(), write = deferredView();
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click();
  const input = viewField(f.root, 'Post'); input.value = 'One attempt';
  f.behavior.create = () => write.promise;
  input.form.requestSubmit(); await settleView();
  switchDiscussionApp(f, mounted, true);
  write.reject({ code: 'POD_GROUP_UNKNOWN' }); await settleView();
  switchDiscussionApp(f, mounted, false); await settleView();
  assert.equal(f.calls.create.length, 1); assert.equal(f.calls.retry.length, 0);
  assert.equal(viewField(f.root, 'Post'), input); assert.equal(input.value, 'One attempt');
  assert.equal(viewButton(f.root, 'Retry same request').hidden, false);
  mounted.close();
});

for (const cause of ['account', 'pagehide', 'access denied', 'navigation']) test('Discussions discards hidden draft on ' + cause, async () => {
  const f = viewFixture(), check = deferredView(); let restored = 0;
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  assert.equal(mounted.pauseDraft(), false);
  viewButton(f.root, 'Share a post').click();
  const input = viewField(f.root, 'Post'); input.value = 'Private';
  f.behavior.history = () => check.promise;
  switchDiscussionApp(f, mounted, true, () => restored++); switchDiscussionApp(f, mounted, false); await settleView();
  if (cause === 'account') f.setCurrent(false);
  if (cause === 'pagehide') f.document.defaultView.dispatchEvent({ type: 'pagehide' });
  if (cause === 'navigation') mounted.close();
  if (cause === 'access denied') { f.setCurrent(false); check.reject({ code: 'COMPETITION_ACCESS' }); }
  else check.resolve(viewDTO([]));
  await settleView();
  assert.equal(restored, 0); assert.equal(input.value, ''); assert.equal(f.root.textContent, '');
  assert.equal(f.calls.close, 1); assert.equal(f.calls.create.length, 0);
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

test('a full block list on an invitation explains that the host was not blocked', async () => {
  const row = viewEntry('a', 'Friday plan', { kind: 'meetup', isMine: false }), f = viewFixture([row]);
  let attempts = 0;
  f.handle.challengeState = async () => ({ data: { memberId: 'member_b', state: 'invited', version: 2 } });
  f.handle.blockMeetupInvitations = async () => { attempts++; throw { code: 'GROUP_CONTENT_LIMIT' }; };
  const mounted = f.mount({ challengeContext: { viewerMemberId: 'member_b', members: [] } });
  await mounted.ready;
  viewButton(f.root, 'Private invitation').click(); await settleView();
  viewButton(f.root, 'Block this host').click(); viewButton(f.root, 'Confirm block').click(); await settleView();
  assert.equal(attempts, 1);
  assert.match(f.root.textContent, /block list is full.*wasn’t blocked.*Blocked players and game hosts/i);
  assert.doesNotMatch(f.root.textContent, /Choose Check invitation|Host blocked/);
  mounted.close();
});

test('An ambiguous meetup invitation block sends the owner to settings and cannot be replayed', async () => {
  const row = viewEntry('a', 'Friday plan', { kind: 'meetup', isMine: false }), f = viewFixture();
  const lease = { status: 'authorized', uid: 'viewer', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const envelope = data => Response.json({ targetAccountId: lease.targetAccountId,
    data: { podId: 'pod_view', planId: row.id, planRevision: row.revision, ...data } });
  const invitation = { memberId: 'member_b', state: 'invited', version: 2 };
  let blocks = 0, blocked = false;
  const handle = createPodGroupRequest({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture',
    async fetchImpl(path) {
      if (path.endsWith('/open') || path.endsWith('/history')) return Response.json(viewDTO([row]));
      if (path.endsWith('/challenge/state')) return envelope(invitation);
      if (path.endsWith('/challenge/change')) return envelope({ ...invitation, state: 'interested', version: 3 });
      assert.ok(path.endsWith('/challenge/block'));
      blocked = true;
      if (++blocks === 1) throw new Error('Fixture dropped the reply after saving the block');
      return envelope({ blocked: true });
    },
  }).open('pod_view');
  const mounted = f.mount({ handle: { ...handle, subscribe: undefined }, challengeContext: { viewerMemberId: 'member_b', members: [] } });
  await mounted.ready;
  viewButton(f.root, 'Private invitation').click(); await settleView();
  const block = viewButton(f.root, 'Block this host');
  block.focus(); block.click();
  assert.match(f.root.textContent, /no longer see each other/);
  viewButton(f.root, 'Cancel block').click();
  assert.equal(blocks, 0);
  block.click(); viewButton(f.root, 'Confirm block').click(); await settleView();
  assert.equal(blocked, true);
  assert.equal(f.root.querySelector('fieldset'), null);
  assert.match(f.root.textContent, /My profile → Settings → Blocked players and game hosts/);
  assert.match(f.document.activeElement.textContent, /Could not confirm/);
  assert.ok(!f.root.textContent.includes('Friday plan'));
  blocked = false;
  await assert.rejects(handle.retry(), { code: 'POD_GROUP_BUSY' });
  block.click(); await settleView();
  assert.equal(blocked, false);
  assert.equal(blocks, 1);
  viewButton(f.root, 'Refresh').click(); await settleView();
  viewButton(f.root, 'Private invitation').click(); await settleView();
  viewButton(f.root, 'Block this host').click();
  viewButton(f.root, 'Confirm block').click(); await settleView();
  assert.equal(blocks, 2);
  assert.equal(blocked, true);
  assert.match(f.root.textContent, /Host blocked/);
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

for (const first of ['empty', 'removed', 'current']) test('Discussions first readable row · opening page ' + first, async () => {
  const row = viewEntry('a', 'Newest', { createdAt: 3000 });
  const opening = first === 'empty' ? [] : first === 'removed' ? [{ id: row.id, kind: row.kind, removed: true }] : [row];
  const f = bufferedMessagesFixture(opening, { nextCursor: 'second' });
  f.behavior.history = async ({ cursor }) => cursor === 'second'
    ? viewDTO([viewEntry('b', 'Earlier', { createdAt: 2000 })], 'third')
    : viewDTO([viewEntry('c', 'Oldest')]);
  const view = f.mount({ discussions: true });
  await view.ready;
  await f.fill();
  assert.deepEqual(f.calls.history.map(([{ cursor, limit, firstReadable }]) => [cursor, limit, firstReadable]),
    [['second', HISTORY_BATCH_SIZE, first === 'current' ? undefined : true], ['third', HISTORY_BATCH_SIZE, undefined]]);
  assert.match(f.root.textContent, /Earlier.*Oldest/);
  if (first === 'removed') {
    assert.doesNotMatch(f.root.textContent, /Newest/);
    assert.equal(f.root.querySelector('.pod-group-history').firstChild.dataset.entryId, row.id);
  }
  view.close();
});

test('a bundled first continuation shows its body immediately and uses one automatic page', async () => {
  const newest = viewEntry('a', 'Deleted'), marker = { id: newest.id, kind: newest.kind, removed: true };
  const saved = viewDTO([marker], 'second');
  saved.data.following = { entries: [viewEntry('b', 'Available', { createdAt: 2000 })], nextCursor: 'third' };
  const f = bufferedMessagesFixture([], { opened: Promise.resolve(saved), rowHeight: 20 });
  let next = 4;
  f.behavior.history = async () => viewDTO([], String(next++));
  const view = f.mount({ discussions: true }); await view.ready;
  assert.match(f.root.textContent, /Available/);
  assert.equal(f.root.querySelector('.pod-group-history').firstChild.dataset.entryId, newest.id);
  await f.fill();
  assert.deepEqual(f.calls.history.map(([page]) => page.cursor), ['third', '4', '5']);
  assert.ok(f.calls.history.every(([page]) => page.firstReadable === undefined));
  view.close();
});

test('Discussions keeps its full automatic history window through a run of removals', async () => {
  const marker = letter => ({ id: viewId('message', letter), kind: 'message', removed: true });
  const f = bufferedMessagesFixture([marker('a')], { nextCursor: 'second', rowHeight: 20 });
  let remaining = [...'bcdefghijklmn'];
  f.behavior.history = async ({ cursor, limit }) => {
    if (!cursor) remaining = [...'abcdefghijklmn'];
    return viewDTO(remaining.splice(0, limit).map(marker), remaining[0] ?? null);
  };
  const view = f.mount({ discussions: true });
  await view.ready;
  await f.fill();
  const sizes = () => f.calls.history.map(([{ limit }]) => limit);
  assert.deepEqual(sizes(), [3, 3, 3, 3]);
  assert.deepEqual(f.calls.history.map(([page]) => page.firstReadable), [true, undefined, undefined, undefined]);
  assert.equal(viewButton(f.root, 'Continue to older posts').hidden, false);
  viewButton(f.root, 'Refresh').click();
  await settleView();
  viewButton(f.root, 'Load older').click();
  await settleView();
  assert.deepEqual(sizes().slice(-2), [3, 3]);
  assert.equal(f.calls.history.at(-1)[0].cursor, 'd');
  assert.equal(f.calls.history.at(-1)[0].firstReadable, undefined);
  view.close();
});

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

for (const gesture of ['wheel', 'touch', 'keyboard', 'button']) test('Discussions waits for ' + gesture + ' before reading past a full screen', async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Tall post', { createdAt: 3000 })], { nextCursor: 'second', rowHeight: 700 });
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Older', { createdAt: 2000 })], 'third');
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  await f.fill();
  assert.equal(f.calls.history.length, 0);
  if (gesture === 'button') viewButton(f.root, 'Load older').click();
  if (gesture === 'wheel') f.root.dispatchEvent({ type: 'wheel', deltaY: 70, deltaX: 0, timeStamp: 1000 });
  if (gesture === 'keyboard') f.root.dispatchEvent({ type: 'keydown', key: 'PageDown', timeStamp: 1000 });
  if (gesture === 'touch') {
    f.root.dispatchEvent({ type: 'touchstart', touches: [{ identifier: 1, clientX: 15, clientY: 140 }] });
    f.root.dispatchEvent({ type: 'touchmove', touches: [{ identifier: 1, clientX: 15, clientY: 65 }], timeStamp: 1000 });
  }
  await f.fill();
  assert.deepEqual(f.calls.history.map(([page]) => page.cursor), ['second']);
  assert.match(f.root.textContent, /Older/);
  mounted.close();
});

test('Discussions keeps looking past a tall removal until it has a readable post', async () => {
  const marker = { id: viewId('message', 'a'), kind: 'message', removed: true };
  const f = bufferedMessagesFixture([marker], { nextCursor: 'second', rowHeight: 700 });
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Available')], 'third');
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  await f.fill();
  assert.deepEqual(f.calls.history.map(([page]) => [page.cursor, page.firstReadable]), [['second', true]]);
  assert.match(f.root.textContent, /Available/);
  mounted.close();
});

test('Discussions automatically fills the visible space and stops after the first full screen', async () => {
  const f = bufferedMessagesFixture([viewEntry('a', 'Current', { createdAt: 3000 })], { nextCursor: 'second', rowHeight: 300 });
  f.behavior.history = async () => viewDTO([viewEntry('b', 'Another', { createdAt: 2000 })], 'third');
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  await f.fill();
  assert.deepEqual(f.calls.history.map(([page]) => page.cursor), ['second']);
  assert.match(f.root.textContent, /Another/);
  mounted.close();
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

for (const ending of ['closed', 'revised', 'disconnect', 'missing receipt', 'later receipt']) {
  test('selected invitation watches only its original meetup and retires on ' + ending, async t => {
    const f = viewFixture(), streams = [];
    const entry = viewEntry('e', 'Original meetup', { kind: 'meetup', isMine: false });
    const lease = { status: 'authorized', uid: 'viewer', targetAccountId: 'acct_viewer', sessionKey: {},
      hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
    const selection = { targetAccountId: lease.targetAccountId, data: { kind: 'pod-invitation', podId: 'pod_view',
      planId: entry.id, planRevision: entry.revision, invitationId: 'inv_' + 'a'.repeat(64), entry,
      participation: { memberId: 'member_viewer', state: 'invited', version: 2 } } };
    if (ending !== 'later receipt') attachSelectedAudience(selection, lease, 'original_receipt');
    const requests = createPodGroupRequest({
      getAccountAccess() { throw Error('Unexpected account recapture'); },
      isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture',
      async fetchImpl(url, options) {
        const stream = { url, options, body: JSON.parse(options.body) };
        streams.push(stream);
        return new Response(new ReadableStream({ start(controller) {
          stream.emit = event => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
          stream.end = () => controller.close();
          stream.emit({ type: 'ready' });
        } }), { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const handle = requests.fromInvitation(lease, selection);
    let retired = 0;
    const view = mountPodGroupView({ root: f.root, handle, selectedInvitation: selection.data,
      challengeContext: { viewerMemberId: 'member_viewer' }, onUnavailable() { retired++; } });
    t.after(view.close);
    await view.ready;
    await settleView();
    if (ending === 'later receipt') {
      assert.equal(streams.length, 0);
      const signed = structuredClone(selection);
      attachSelectedAudience(signed, lease, 'original_receipt');
      handle.trackSelection(signed);
      await settleView();
    }
    const first = streams[0];
    assert.equal(first.url, '/api/competitions/pods/pod_view/conversation/events');
    assert.deepEqual(first.body, { targetAccountId: lease.targetAccountId, audience: ['original_receipt'],
      watchPlan: { id: entry.id, revision: entry.revision } });
    const interested = viewButton(f.root, 'Interested');
    first.emit({ type: 'entry', entry: viewEntry('b', 'Unrelated private row'), audience: 'unrelated' });
    first.emit({ type: 'entry', entry, audience: 'duplicate' });
    first.emit({ type: 'missed' });
    await settleView();
    assert.equal(viewButton(f.root, 'Interested'), interested);
    assert.doesNotMatch(f.root.textContent, /Unrelated private row|receipt|Live updates/);
    const fresh = structuredClone(selection);
    attachSelectedAudience(fresh, lease, 'fresh_receipt');
    handle.trackSelection(fresh);
    await settleView();
    assert.ok(first.options.signal.aborted);
    first.emit({ type: 'closed' });
    await settleView();
    assert.equal(retired, 0);
    assert.match(f.root.textContent, /Original meetup/);
    const last = streams[1];
    assert.deepEqual(last.body.audience, ['original_receipt', 'fresh_receipt']);
    if (ending === 'closed' || ending === 'later receipt') last.emit({ type: 'closed' });
    if (ending === 'revised') last.emit({ type: 'entry', entry: { ...entry, revision: 2 }, audience: 'changed' });
    if (ending === 'disconnect') last.end();
    if (ending === 'missing receipt') assert.throws(() => handle.trackSelection(structuredClone(selection)));
    await settleView();
    assert.equal(retired, 1);
    assert.equal(last.options.signal.aborted, true);
    assert.doesNotMatch(f.root.textContent, /Original meetup|Interested/);
    assert.equal(handle.isCurrent(), false);
  });
}

test('Updates opens the selected meetup with its existing actions and returns to the same invitation row', async () => {
  const { mountCommunityUpdatesFlow } = await import('./community-updates-flow.mjs');
  const f = viewFixture(), entry = viewEntry('e', 'Canonical meetup', { kind: 'meetup', isMine: false });
  const participation = { memberId: 'member_viewer', state: 'invited', version: 2 };
  const lease = { status: 'authorized', uid: 'viewer', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const selection = { targetAccountId: lease.targetAccountId, data: { kind: 'pod-invitation', podId: 'pod_view', planId: entry.id, planRevision: 1,
    invitationId: 'inv_' + 'a'.repeat(64), entry, participation } };
  const notice = { id: 'notice_' + 'a'.repeat(64), kind: 'pod-invitation', podId: 'pod_view', createdAt: 1000, read: false };
  const page = { targetAccountId: lease.targetAccountId, data: { items: [notice], nextCursor: null } };
  const payloads = [], podRequests = createPodGroupRequest({ getAccountAccess() { throw Error('Unexpected account recapture'); },
    isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture',
    async fetchImpl(url, options) {
      payloads.push([url, JSON.parse(options.body)]);
      return new Response(JSON.stringify({ targetAccountId: lease.targetAccountId, data: { ...participation, state: 'interested', version: 3,
        planId: entry.id, planRevision: entry.revision, podId: 'pod_view' } }), { status: 200 });
    } });
  let current = true, stale = false, opens = 0, updatesEnabled = false;
  const owner = mountCommunityUpdatesFlow({ root: f.root, podNames: new Map([['pod_view', 'Friday Pod']]), invitationRequests: podRequests,
    inboxRequests: { open: () => ({ opened: Promise.resolve(page), isCurrent: () => current, pinnedLease: () => lease,
      close() { current = false; }, history: async () => page, markRead: async () => {},
      preferences: async () => ({ data: { preferences: { mode: 'quiet', ownPostReplies: true, pods: { pod_view: { privateInvitations: updatesEnabled } } },
        privateInvitationsAvailable: true } }),
      async setPreferences(change) { assert.deepEqual(change, { podId: 'pod_view', privateInvitations: true }); updatesEnabled = true; },
      async openNotice(id) {
        opens++; assert.equal(id, notice.id);
        if (stale) throw Object.assign(new Error('Unavailable'), { code: 'UPDATES_TARGET_UNAVAILABLE' });
        return selection;
      },
    }) } });
  await owner.ready;
  viewButton(f.root, 'Load update settings').click(); await settleView();
  let checkbox = viewField(f.root, 'Private invitation updates from Friday Pod');
  assert.equal(checkbox.checked, false); checkbox.checked = true; checkbox.dispatchEvent({ type: 'change' }); await settleView();
  checkbox = viewField(f.root, 'Private invitation updates from Friday Pod'); assert.equal(checkbox.checked, true);
  f.root.scrollTop = 63;
  viewButton(f.root, 'Open invitation').click(); await settleView();
  assert.match(f.root.textContent, /Canonical meetup/);
  assert.ok(viewButton(f.root, 'Back to Updates'));
  assert.equal(f.root.querySelector('form'), null);
  viewButton(f.root, 'Interested').click(); await new Promise(done => setImmediate(done));
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0][1].expectedVersion, 2);
  assert.equal(payloads[0][1].targetAccountId, lease.targetAccountId);
  assert.match(f.root.textContent, /You marked yourself interested/);
  stale = true; viewButton(f.root, 'Check invitation').click(); await settleView();
  assert.equal(opens, 2);
  assert.ok(viewButton(f.root, 'Open invitation'));
  assert.equal(f.document.activeElement.tagName, 'LI'); assert.equal(f.root.scrollTop, 63);
  assert.doesNotMatch(f.root.textContent, /Canonical meetup/);
  owner.close();
});

test('Updates announcement, mention and reply views keep their exact live source through Refresh and Back', async () => {
  const { mountCommunityUpdatesFlow } = await import('./community-updates-flow.mjs');
  for (const [kind, action] of [
    ['pod-meetup-announcement', 'Open meetup'], ['pod-mention', 'Open post'], ['pod-reply', 'Open reply'],
  ]) {
    const meetup = kind === 'pod-meetup-announcement', reply = kind === 'pod-reply';
    const entry = meetup ? viewEntry('a', 'Selected source', { kind: 'meetup', isMine: false })
      : { ...viewEntry('a', 'Selected source', { isMine: false }), kind: 'post', id: 'post_' + 'a'.repeat(64) };
    const f = viewFixture([entry]), streams = [];
    const comment = (letter, text) => ({ ...viewEntry(letter, text, { isMine: false }), id: 'comment_' + letter.repeat(64),
      kind: 'comment', parentId: entry.id });
    const initial = comment('b', 'Selected reply');
    const lease = { targetAccountId: 'acct_viewer' }, id = 'notice_' + 'a'.repeat(64), podId = 'pod_view';
    const page = { targetAccountId: lease.targetAccountId, data: { items: [{ id, kind, podId, createdAt: 1000, read: false }], nextCursor: null } };
    const data = reply ? { podId, parentId: entry.id, root: entry, selectedReplyId: initial.id, entries: [initial], parentRemoved: false, nextCursor: null }
      : { kind, podId, ...(meetup ? { planId: entry.id } : { postId: entry.id }), entry };
    f.handle.comments = async () => ({ data: { podId, parentId: entry.id, entries: [], parentRemoved: false, nextCursor: null } });
    f.handle.subscribe = (scope, callbacks) => { streams.push({ scope, callbacks }); return { close() {} }; };
    const owner = mountCommunityUpdatesFlow({ root: f.root, discussionsRequests: {
      fromMeetupAnnouncement: () => f.handle, fromMention: () => f.handle, fromSelection: () => f.handle,
    }, inboxRequests: { open: () => ({
      opened: Promise.resolve(page), isCurrent: () => true, pinnedLease: () => lease, close() {},
      history: async () => page, openNotice: async selected => {
        assert.equal(selected, id);
        return { targetAccountId: lease.targetAccountId, data };
      },
    }) } });
    try {
      await owner.ready;
      viewButton(f.root, action).click(); await settleView();
      const history = f.root.querySelector('.pod-group-history');
      assert.match(history.textContent, /Selected source/);
      const emit = row => streams.at(-1).callbacks.onEntry(row);
      const unrelated = viewEntry('c', 'Other Pod discussion', { isMine: false });
      emit(unrelated);
      assert.doesNotMatch(history.textContent, /Other Pod discussion/, kind);

      viewButton(f.root, 'Refresh').click(); await settleView();
      emit(unrelated);
      assert.doesNotMatch(history.textContent, /Other Pod discussion/, kind);
      emit({ ...entry, revision: 2, content: { ...entry.content, [meetup ? 'title' : 'text']: 'Edited selected source' } });
      assert.match(history.textContent, /Edited selected source/);
      if (!reply) { viewButton(f.root, 'Replies').click(); await settleView(); }
      assert.equal(streams.at(-1).scope.parentId, entry.id);
      emit(comment('d', 'Live reply to the selected source'));
      assert.match(history.textContent, /Live reply to the selected source/);
      emit({ id: entry.id, kind: entry.kind, removed: true });
      assert.match(history.textContent, /Post removed/);
      viewButton(f.root, 'Back to Updates').click(); await settleView();
      assert.ok(viewButton(f.root, action));
    } finally { owner.close(); }
  }
});

for (const at of ['open', 'live refresh', 'late input', 'send', 'retry', 'rejection']) test('private challenge reaches 40 replies at ' + at, async () => {
  const { root, document } = viewFixture();
  const discussions = document.createElement('section'), trigger = document.createElement('button');
  discussions.append(trigger); root.append(discussions);
  const id = 'challenge_' + 'a'.repeat(64), content = viewMeeting('Private Friday plan');
  const replies = Array.from({ length: 40 }, (_, i) => ({ id: 'challenge_reply_' + i.toString(16).padStart(64, '0'),
    text: 'Private reply ' + (i + 1), createdAt: i + 1, isMine: false }));
  let count = at === 'open' ? 40 : 39, writes = 0, hooks;
  const api = {
    pending: async () => ({ data: { items: [{ id, role: 'recipient', title: content.title, memberId: 'member_sender', startsAt: content.startsAt }] } }),
    open: async () => ({ data: { id, role: 'recipient', plan: { id: viewId('meetup', 'f'), revision: 1, content }, replies: replies.slice(0, count) } }),
    async reply() {
      writes++; count = 40;
      if (at === 'retry') throw { code: 'POD_GROUP_UNKNOWN' };
      if (at === 'rejection') throw { code: 'GROUP_CONTENT_LIMIT' };
      return { data: { reply: replies[39] } };
    },
    async retry() { return { data: { reply: replies[39] } }; },
    subscribe(_id, stream) { hooks = stream; return { close() {} }; },
  };
  const view = createPodFriendlyChallengesView({ root, discussions, api, members: [], live: () => true, createId: () => 'final_local_reply' });
  view.pending(trigger); await settleView();
  viewButton(root, content.title).click(); await settleView();
  if (at !== 'open') {
    const input = viewField(root, 'Reply'), form = input.form;
    input.focus();
    const type = () => { input.value = 'Keep this draft'; input.dispatchEvent({ type: 'input' }); input.setSelectionRange(4, 8); };
    if (at !== 'late input') type();
    if (at === 'live refresh' || at === 'late input') {
      input.dispatchEvent({ type: 'compositionstart' });
      count = 40; hooks.onRefresh(); await settleView();
      assert.equal(document.activeElement, input);
      assert.ok(!input.readOnly);
      input.dispatchEvent({ type: 'compositionend' });
      if (at === 'late input') { assert.ok(!input.readOnly && !form.hidden); type(); }
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(document.activeElement, input);
      assert.deepEqual([input.selectionStart, input.selectionEnd], [4, 8]);
    } else {
      form.requestSubmit(); await settleView();
      if (at === 'retry') {
        hooks.onRefresh(); await settleView();
        const retry = viewButton(root, 'Retry same request'); retry.focus(); retry.click(); await settleView();
      }
    }
    if (at !== 'send' && at !== 'retry') {
      assert.equal(input.value, 'Keep this draft'); assert.ok(input.isConnected && input.readOnly);
      assert.equal(form.hidden, false); assert.equal(view.hasDrafts(), true);
      form.requestSubmit(); await settleView();
      const discard = viewButton(root, 'Discard reply draft'); discard.focus(); discard.click();
    } else assert.equal(input.value, '');
    assert.equal(form.hidden, true);
    assert.equal(view.hasDrafts(), false);
    assert.equal(document.activeElement.getAttribute('role'), 'status');
    assert.match(document.activeElement.textContent, /40-reply limit/);
  }
  assert.equal(writes, ['send', 'retry', 'rejection'].includes(at) ? 1 : 0);
  assert.match(root.textContent, /40-reply limit/);
  assert.match(root.textContent, /Private reply 40/);
  assert.equal(viewButton(root, 'Send reply'), undefined);
  assert.equal(viewButton(root, 'Decline challenge').disabled, false);
  assert.equal(viewButton(root, 'Refresh thread').disabled, false);
  view.close();
});

test('private live refresh preserves the reply composer and reconnects a queued manual refresh', async () => {
  const { root, document } = viewFixture();
  const discussions = document.createElement('section'), trigger = document.createElement('button');
  discussions.append(trigger); root.append(discussions);
  const id = 'challenge_' + 'a'.repeat(64), content = viewMeeting('Private Friday plan');
  const streamHooks = [], held = deferredView();
  const remote = { id: 'challenge_reply_' + 'b'.repeat(64), text: 'A new private reply', createdAt: 10, isMine: false };
  const thread = replies => ({ data: { id, role: 'recipient', plan: { id: viewId('meetup', 'f'), revision: 1, content }, replies } });
  let reads = 0, writes = 0;
  const api = {
    pending: async () => ({ data: { items: [{ id, role: 'recipient', title: content.title, memberId: 'member_sender', startsAt: content.startsAt }] } }),
    open: () => (++reads === 2 ? held.promise : Promise.resolve(thread(reads > 2 ? [remote] : []))),
    reply: async () => { writes++; },
    subscribe(_id, hooks) { streamHooks.push(hooks); return { close() {} }; },
  };
  const view = createPodFriendlyChallengesView({ root, discussions, api, members: [], live: () => true, createId: () => 'live_reply_local' });
  view.pending(trigger); await settleView();
  viewButton(root, content.title).click(); await settleView();
  const input = viewField(root, 'Reply');
  input.value = 'Keep this draft'; input.focus(); input.setSelectionRange(4, 8);
  input.dispatchEvent({ type: 'compositionstart' });
  input.dispatchEvent({ type: 'input' });
  streamHooks[0].onRefresh();
  await settleView();
  streamHooks[0].onUnavailable();
  viewButton(root, 'Refresh thread').click(); await settleView();
  held.resolve(thread([remote]));
  await settleView();
  assert.equal(streamHooks.length, 2);
  assert.equal(viewField(root, 'Reply'), input);
  assert.equal(document.activeElement, input);
  assert.equal(input.value, 'Keep this draft');
  assert.equal(input.selectionStart, 4);
  assert.equal(input.selectionEnd, 8);
  assert.ok(root.textContent.includes(remote.text));
  input.form.requestSubmit(); await settleView();
  assert.equal(writes, 0);
  streamHooks[1].onClosed();
  assert.ok(root.textContent.includes('This challenge is unavailable.'));
  assert.ok(!root.textContent.includes(remote.text));
  assert.equal(input.isConnected, false);
  view.close();
});

function postScreen(f) { return f.root.querySelector('.pod-post-compose'); }
function screenBack(f) { return viewButton(postScreen(f), 'Back'); }
function confirmedPost(text, letter = 'c') { return { targetAccountId: 'acct_viewer', data: { podId: 'pod_view', entry: {
  ...viewEntry(letter, text), id: 'post_' + letter.repeat(64), kind: 'post', content: { text } } } }; }

test('Back uses the Discussions scroller that became scrollable during a post draft', async () => {
  const f = viewFixture([viewEntry('a', 'Original root')]);
  f.document.scrollingElement = f.document.body;
  f.root.className = 'competition-content';
  let hooks;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const mounted = f.mount({ discussions: true });
  await mounted.ready;
  const item = f.root.querySelector('.pod-group-history').firstChild;
  item.getBoundingClientRect = () => {
    const top = (f.root.textContent.includes('New live post') ? 186 : 20) - f.root.scrollTop;
    return { top, bottom: top + 50 };
  };
  viewButton(f.root, 'Share a post').click();
  const field = viewField(f.root, 'Post');
  field.value = 'Unsent';
  hooks.onEntry({ ...confirmedPost('New live post').data.entry, createdAt: 2000 });
  await settleView();
  f.root.scrollHeight = 346;
  screenBack(f).click();
  assert.match(f.root.textContent, /New live post/);
  assert.equal(item.getBoundingClientRect().top, 20);
  assert.equal(f.document.scrollingElement.scrollTop, 0);
  assert.equal(field.value, 'Unsent');
  mounted.close();
});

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

for (const [label, field, sources] of [
  ['Game story', 'Commentary', 'gameStorySources'],
  ['My moment', 'Caption (required)', 'personalMomentSources'],
  ['Deck field note', 'Note (required)', 'deckFieldNoteSources'],
]) test(label + ' shares the dedicated frame, exact Back target and retained draft', async () => {
  const f = viewFixture([viewEntry('a', 'Current root')]);
  f.handle[sources] = async () => ({ data: { items: [], nextCursor: null } });
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' });
  await mounted.ready;
  const frame = postScreen(f), list = f.root.querySelector('.pod-group-list-panel'), trigger = viewButton(f.root, label);
  f.root.scrollTop = 170; trigger.click(); await settleView();
  const input = viewField(frame, field);
  assert.equal(frame.hidden, false); assert.equal(list.hidden, true); assert.equal(input.form.hidden, false);
  assert.equal(frame.querySelector('h3').textContent, label); assert.match(frame.textContent, /Only members of this Pod/);
  assert.equal(f.root.scrollTop, 0); assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  input.value = 'Retained draft'; input.setSelectionRange(2, 6);
  screenBack(f).click();
  assert.equal(frame.hidden, true); assert.equal(list.hidden, false); assert.equal(f.root.scrollTop, 170);
  assert.equal(trigger.getAttribute('aria-expanded'), 'false'); assert.equal(f.document.activeElement, trigger);
  assert.equal(mounted.hasDrafts(), true);
  mounted.focusDraft();
  assert.equal(frame.hidden, false); assert.equal(f.document.activeElement, input);
  assert.equal(viewField(frame, field), input); assert.equal(input.value, 'Retained draft');
  assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 6]);
  assert.equal(mounted.blocksBack(), true); assert.equal(f.document.activeElement, trigger);
  assert.equal(mounted.blocksBack(), false); assert.equal(f.calls.close, 0);
  assert.equal(f.calls.create.length, 0); mounted.close();
});

for (const edited of [false, true]) test('a My moment acknowledgement from a previous visit ' +
  (edited ? 'keeps a changed draft and focus' : 'clears only the unchanged sent draft without navigating'), async () => {
  const held = deferredView(), f = viewFixture();
  f.handle.personalMomentSources = () => assert.fail('Caption-only read a game');
  f.behavior.create = () => held.promise;
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' });
  await mounted.ready;
  const trigger = viewButton(f.root, 'My moment');
  trigger.click();
  const text = viewField(postScreen(f), 'Caption (required)');
  text.value = 'Retain this caption'; text.form.requestSubmit(); text.form.requestSubmit(); await settleView();
  screenBack(f).click(); trigger.click(); assert.equal(f.document.activeElement, text);
  if (edited) { text.value = 'A newer caption'; text.dispatchEvent({ type: 'input' }); }
  text.setSelectionRange(1, 7);
  held.resolve(confirmedPost('Retain this caption')); await settleView();
  assert.equal(postScreen(f).hidden, false); assert.equal(f.document.activeElement, text);
  assert.equal(text.value, edited ? 'A newer caption' : '');
  if (edited) assert.deepEqual([text.selectionStart, text.selectionEnd], [1, 7]);
  assert.equal(f.calls.create.length, 1);
  assert.equal(f.root.querySelector('.pod-group-history').querySelectorAll('article').length, 1);
  mounted.close();
});

test('a held deck source read does not refocus the picker in a different compose visit', async () => {
  const held = deferredView(), f = viewFixture();
  f.handle.deckFieldNoteSources = () => held.promise;
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' });
  await mounted.ready;
  const trigger = viewButton(f.root, 'Deck field note');
  trigger.click();
  const note = viewField(postScreen(f), 'Note (required)'), attach = note.form.querySelector('input[name="deckNoteAttach"]');
  note.value = 'My current deck note'; attach.checked = true; attach.focus(); attach.dispatchEvent({ type: 'change' });
  await settleView(); screenBack(f).click(); trigger.click();
  assert.equal(f.document.activeElement, note);
  note.setSelectionRange(2, 4);
  held.resolve({ data: { items: [], nextCursor: null } }); await settleView();
  assert.equal(f.document.activeElement, note); assert.equal(note.value, 'My current deck note');
  assert.deepEqual([note.selectionStart, note.selectionEnd], [2, 4]);
  assert.equal(attach.checked, true); assert.equal(f.calls.create.length, 0);
  mounted.close();
});

for (const surface of [false, true]) test('the dedicated deck composer holds Back and retries with ' + (surface ? 'surface' : 'body') + ' focus', async () => {
  const held = deferredView(), f = viewFixture();
  f.handle.deckFieldNoteSources = () => assert.fail('Note-only read a deck');
  f.behavior.create = () => held.promise;
  f.behavior.retry = async () => confirmedPost('Deck note to retry');
  const mounted = f.mount({ discussions: true, gameStoriesEnabled: true, podName: 'Friday Pod' });
  await mounted.ready;
  viewButton(f.root, 'Deck field note').click();
  const note = viewField(postScreen(f), 'Note (required)');
  note.value = 'Deck note to retry';
  note.form.requestSubmit(); note.form.requestSubmit(); await settleView();
  screenBack(f).click();
  assert.equal(mounted.blocksBack(), true); assert.equal(postScreen(f).hidden, false);
  held.reject(Object.assign(new Error(), { code: 'POD_GROUP_UNKNOWN' })); await settleView();
  const retry = viewButton(postScreen(f), 'Retry same request');
  assert.equal(retry.hidden, false);
  if (surface) f.root.focus();
  retry.click();
  if (!surface) f.document.activeElement = f.document.body;
  await settleView();
  assert.equal(f.calls.create.length, 1); assert.equal(f.calls.retry.length, 1);
  assert.equal(postScreen(f).hidden, true); assert.equal(note.value, '');
  assert.equal(f.root.querySelector('.pod-group-history').querySelectorAll('article').length, 1);
  mounted.close();
});

for (const focus of ['surface', 'elsewhere', 'later surface']) test('confirmed Post respects ' + focus + ' focus after a WebKit tap', async () => {
  const held = deferredView(), f = viewFixture();
  f.behavior.create = () => held.promise;
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click();
  const field = viewField(f.root, 'Post');
  field.value = 'Tapped Post';
  if (focus !== 'later surface') f.root.focus();
  viewButton(field.form, 'Post').click();
  const other = f.document.createElement('button'); f.document.body.append(other);
  if (focus === 'elsewhere') other.focus();
  if (focus === 'later surface') f.root.focus();
  held.resolve(confirmedPost('Tapped Post')); await settleView();
  const article = f.root.querySelector('.pod-group-history').querySelector('article');
  assert.ok(article.textContent.includes('Tapped Post'));
  assert.equal(field.value, ''); assert.equal(f.calls.create.length, 1);
  assert.equal(postScreen(f).hidden, focus === 'surface');
  assert.equal(f.document.activeElement, focus === 'surface' ? article : focus === 'elsewhere' ? other : f.root);
  mounted.close();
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

for (const returnToCompose of [false, true]) test('compose screen late ACK after Back' + (returnToCompose ? ' and reopening' : '') + ' clears the confirmed draft without moving the current view', async () => {
  const held = deferredView(), f = viewFixture(); f.behavior.create = () => held.promise;
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Same draft';
  field.form.requestSubmit(); screenBack(f).click();
  if (returnToCompose) viewButton(f.root, 'Share a post').click();
  const active = f.document.activeElement;
  held.resolve(confirmedPost('Same draft')); await settleView();
  assert.equal(field.value, ''); assert.equal(postScreen(f).hidden, !returnToCompose);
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

test('compose screen unknown retry after Back and reopening clears the confirmed draft in place', async () => {
  const f = viewFixture(); f.behavior.create = async () => { throw Object.assign(new Error(), { code: 'POD_GROUP_UNKNOWN' }); };
  f.behavior.retry = async () => confirmedPost('Original uncertain draft');
  const mounted = f.mount({ discussions: true }); await mounted.ready;
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Original uncertain draft';
  field.form.requestSubmit(); await settleView(); screenBack(f).click(); viewButton(f.root, 'Share a post').click();
  const active = f.document.activeElement;
  viewButton(postScreen(f), 'Retry same request').click(); await settleView();
  assert.equal(f.calls.create.length, 1); assert.equal(f.calls.retry.length, 1);
  assert.equal(postScreen(f).hidden, false); assert.equal(field.value, '');
  assert.equal(f.document.activeElement, active);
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


test('compose screen consumes the enclosing Back before allowing the Pod to close', async () => {
  const f = viewFixture(), mounted = f.mount({ discussions: true }); await mounted.ready;
  assert.equal(mounted.blocksBack(), false);
  viewButton(f.root, 'Share a post').click(); const field = viewField(f.root, 'Post'); field.value = 'Keep enclosing Back draft';
  assert.equal(mounted.blocksBack(), true); assert.equal(postScreen(f).hidden, true);
  assert.equal(field.value, 'Keep enclosing Back draft'); assert.equal(f.calls.close, 0);
  assert.equal(mounted.blocksBack(), false); mounted.close();
});

const privatePreview = { source: { name: 'Friday Pod' }, meetup: { title: 'Friday game', startsAt: 1900000000000, timeZone: 'UTC', status: 'scheduled' } };
const privatePointer = { sourcePodId: 'pod_private', id: 'challenge_' + 'a'.repeat(64) };
function privateViewFixture({ source, paused = false, root: suppliedRoot, isForeground, onUnavailable } = {}) {
  const doc = suppliedRoot?.ownerDocument ?? new ViewDocument(), root = suppliedRoot ?? doc.createElement('div'); if (!root.isConnected) doc.body.append(root);
  const calls = []; let active = true;
  const handle = { opened: Promise.resolve({ enabled: true, newInvitesEnabled: !paused }), isCurrent: () => active, close() { active = false; }, hasUncertain: () => false };
  const answer = (method, data) => { handle[method] = async input => { calls.push([method, structuredClone(input)]); return { data: structuredClone(data) }; }; };
  answer('pending', { items: [], nextCursor: null }); answer('preflight', { preview: privatePreview });
  answer('prepareRequest', { preview: privatePreview, preparedAction: 'request_opaque' });
  answer('commitRequest', { preview: privatePreview, requestCode: 'tc1.fixture' });
  answer('reviewRequest', { preview: privatePreview });
  answer('prepareApproval', { preview: privatePreview, preparedAction: 'approval_opaque', ownReference: { sourcePodId: 'pod_private', contactId: 'b'.repeat(64) } });
  answer('commitApproval', { preview: privatePreview, approvalCode: 'ta1.fixture', ownReference: { sourcePodId: 'pod_private', contactId: 'b'.repeat(64) } });
  answer('reviewApproval', { preview: privatePreview, privateLabel: 'A friend' });
  answer('prepareSend', { preview: privatePreview, privateLabel: 'A friend', preparedAction: 'send_opaque' });
  answer('commitSend', privatePointer);
  answer('openThread', { ...privatePointer, role: 'recipient', preview: privatePreview, replies: [] });
  let serial = 0, backs = 0;
  const view = mountPrivateChallengeView({ root, handle, source, isForeground, onUnavailable, createId: () => 'private_view_' + ++serial, onBack: () => backs++ });
  return { doc, root, handle, view, calls, answer, backs: () => backs };
}
test('private source review requires explicit Send after chosen-label preview', async () => {
  const f = privateViewFixture({ source: { sourcePodId: 'pod_private', planId: 'plan_' + 'c'.repeat(64), planRevision: 1 } }); await f.view.ready;
  viewField(f.root, 'Approval code').value = 'ta1.fixture'; viewButton(f.root, 'Review approval').click(); await settleView();
  assert.match(f.root.textContent, /A friend/); assert.equal(f.calls.some(([method]) => method === 'commitSend'), false);
  viewButton(f.root, 'Send challenge').click(); await settleView();
  assert.equal(f.calls.filter(([method]) => method === 'commitSend').length, 1);
});
test('private recipient can review and deliberately approve without any Pod context', async () => {
  const f = privateViewFixture(); await f.view.ready;
  viewField(f.root, 'Request code').value = 'tc1.fixture'; viewButton(f.root, 'Review request').click(); await settleView();
  const label = viewField(f.root, 'Name this Pod will see'); label.value = 'A friend';
  viewButton(f.root, 'Review permission').click(); await settleView();
  assert.equal(f.calls.some(([method]) => method === 'commitApproval'), false);
  assert.match(f.root.textContent, /does not join|doesn’t join|does not reserve/);
  viewButton(f.root, 'Allow this Pod').click(); await settleView();
  assert.equal(f.calls.filter(([method]) => method === 'commitApproval').length, 1);
  assert.equal(viewField(f.root, 'Approval code').value, 'ta1.fixture');
});
test('private reply draft survives Back and refresh without replacing its focused textarea or submitting IME', async () => {
  const f = privateViewFixture(); f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  const field = viewField(f.root, 'Reply'); field.value = 'Keep this draft'; field.dispatchEvent({ type: 'input' }); field.focus(); field.setSelectionRange(4, 4);
  viewButton(f.root, 'Refresh replies').click(); await settleView();
  assert.equal(viewField(f.root, 'Reply'), field); assert.equal(f.doc.activeElement, field); assert.equal(field.selectionStart, 4);
  field.dispatchEvent({ type: 'compositionstart' }); field.form.requestSubmit(); await settleView();
  assert.equal(f.calls.some(([method]) => method === 'reply'), false); field.dispatchEvent({ type: 'compositionend' });
  f.view.back(); await settleView(); viewButton(f.root, 'Open challenge').click(); await settleView();
  assert.equal(viewField(f.root, 'Reply').value, 'Keep this draft'); f.view.close(); assert.equal(f.root.textContent, '');
});
test('private paused mode leaves pending available and hides new approval controls', async () => {
  const f = privateViewFixture({ paused: true }); await f.view.ready;
  assert.equal(viewField(f.root, 'Request code'), undefined); assert.ok(viewButton(f.root, 'Refresh challenges'));
  assert.match(f.root.textContent, /paused/); assert.equal(f.calls.some(([method]) => method === 'prepareApproval'), false);
});
test('observed private thread denial removes cached peer content and permits own draft discard', async () => {
  const f = privateViewFixture(); f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  f.answer('openThread', { ...privatePointer, role: 'recipient', preview: privatePreview, replies: [{ id: 'reply', text: 'PRIVATE PEER TEXT', isMine: false }] });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'My unsent draft'; input.dispatchEvent({ type: 'input' });
  f.handle.openThread = async () => { throw { code: 'PRIVATE_CHALLENGE_NOT_FOUND' }; };
  viewButton(f.root, 'Refresh replies').click(); await settleView();
  assert.doesNotMatch(f.root.textContent, /PRIVATE PEER TEXT|Friday Pod|Friday game/);
  assert.equal(viewField(f.root, 'Reply'), undefined); assert.equal(f.view.hasDrafts(), true);
  viewButton(f.root, 'Discard draft and leave').click(); assert.equal(f.backs(), 1); assert.equal(f.view.hasDrafts(), false);
});
test('uncertain reply denial clears peers and a later ACK cannot restore them', async () => {
  const f = privateViewFixture(); f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  f.answer('openThread', { ...privatePointer, role: 'recipient', preview: privatePreview, replies: [{ id: 'reply', text: 'PRIVATE PEER TEXT', isMine: false }] });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'Own reply\n'; input.dispatchEvent({ type: 'input' });
  f.handle.reply = async () => { throw { code: 'PRIVATE_CHALLENGE_UNKNOWN', observedUnavailable: true }; };
  f.handle.retry = async () => ({ data: { ...privatePointer, reply: { id: 'new_reply', text: 'Own reply\n', isMine: true } } });
  viewButton(f.root, 'Post reply').click(); await settleView();
  assert.doesNotMatch(f.root.textContent, /PRIVATE PEER TEXT|Friday Pod/);
  viewButton(f.root, 'Retry same request').click(); await settleView();
  assert.doesNotMatch(f.root.textContent, /PRIVATE PEER TEXT|Friday Pod/); assert.equal(f.view.hasDrafts(), false);
});
test('private full denial after observed unavailable settles retry without restoring peers', async () => {
  const f = privateViewFixture(); let pending = false;
  f.handle.hasUncertain = () => pending;
  f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  f.answer('openThread', { ...privatePointer, role: 'recipient', preview: privatePreview,
    replies: [{ id: 'reply', text: 'PRIVATE PEER TEXT', isMine: false }] });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'My unsent draft'; input.dispatchEvent({ type: 'input' });
  f.handle.reply = async () => { pending = true; throw { code: 'PRIVATE_CHALLENGE_UNKNOWN', observedUnavailable: true }; };
  f.handle.retry = async () => { pending = false; throw { code: 'PRIVATE_CHALLENGE_FULL' }; };
  viewButton(f.root, 'Post reply').click(); await settleView();
  assert.equal(f.root.textContent.includes('PRIVATE PEER TEXT'), false);
  assert.equal(viewButton(f.root, 'Retry same request').hidden, false);
  viewButton(f.root, 'Retry same request').click(); await settleView();
  assert.equal(f.handle.hasUncertain(), false);
  assert.equal(viewButton(f.root, 'Retry same request').hidden, true);
  assert.equal(f.root.textContent.includes('PRIVATE PEER TEXT'), false);
  assert.equal(f.root.textContent.includes('Friday Pod'), false);
  assert.equal(viewField(f.root, 'Your unsent draft').value, 'My unsent draft');
  f.view.back(); await settleView();
  assert.equal(f.root.textContent.includes('Finish or retry'), false);
});
test('private home permits draft discard after a challenge disappears from pending', async () => {
  const f = privateViewFixture(); f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'Own draft'; input.dispatchEvent({ type: 'input' });
  f.answer('pending', { items: [], nextCursor: null }); f.view.back(); await settleView();
  viewButton(f.root, 'Discard reply drafts and leave').click(); assert.equal(f.backs(), 1);
});
for (const source of ['older history', 'live']) test('Discussions checks optional actions once when a scheduled meetup appears from ' + source, async () => {
  const cancelled = viewEntry('b', 'Cancelled', { kind: 'meetup' });
  cancelled.content.status = 'cancelled';
  const f = viewFixture([viewEntry('a', 'Message'), cancelled, viewEntry('c', 'Peer meetup', { kind: 'meetup', isMine: false })],
    { nextCursor: 'earlier' });
  let hooks;
  f.handle.subscribe = (scope, value) => { hooks = value; return { close() {} }; };
  const probes = [], closed = [];
  const option = kind => ({ probe() {
    probes.push(kind);
    return { opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true,
      preflight: async () => ({}), close() { closed.push(kind); } };
  }, mount() {} });
  const mounted = f.mount({ discussions: true, privateChallenges: option('private'), comePlay: option('public') });
  await mounted.ready; await settleView();
  assert.deepEqual(probes, []);
  const own = viewEntry('d', 'My game', { kind: 'meetup', createdAt: source === 'live' ? 2000 : 500 });
  if (source === 'live') hooks.onEntry(own);
  else { f.behavior.history = async () => viewDTO([own]); viewButton(f.root, 'Load older').click(); }
  await settleView();
  assert.deepEqual(probes.sort(), ['private', 'public']);
  assert.ok(viewButton(f.root, 'Public come-play card'));
  assert.equal(viewButton(f.root, 'Challenge a player as this Pod').hidden, false);
  hooks.onEntry(viewEntry('e', 'Another game', { kind: 'meetup', createdAt: 3000 })); await settleView();
  assert.equal(probes.length, 2);
  mounted.close();
  assert.deepEqual(closed.sort(), ['private', 'public']);
});

test('account private source entry waits for preflight and restores the mounted Discussions draft and anchor', async () => {
  const row = viewEntry('a', 'Source meetup', { kind: 'meetup' }), f = viewFixture([row]), gate = deferredView(), calls = [];
  let probeClosed = 0, childClosed = 0;
  const privateChallenges = { sourcePodId: 'pod_view', probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }),
    isCurrent: () => true, close: () => probeClosed++, preflight: input => { calls.push(input); return gate.promise; } }),
    mount(options) {
      assert.deepEqual(options.source, { sourcePodId: 'pod_view', planId: row.id, planRevision: row.revision });
      const child = f.document.createElement('section'); child.textContent = 'Private source'; f.root.append(child);
      return { close() { childClosed++; child.remove(); }, back() { options.onBack(); return true; }, hasDrafts: () => false };
    } };
  const mounted = f.mount({ discussions: true, privateChallenges }); await mounted.ready; await settleView();
  const trigger = viewButton(f.root, 'Challenge a player as this Pod'); assert.equal(trigger.hidden, true);
  assert.deepEqual(calls, [{ sourcePodId: 'pod_view', planId: row.id, planRevision: row.revision }]);
  gate.resolve({ data: { preview: privatePreview } }); await settleView(); assert.equal(trigger.hidden, false);
  const draft = viewField(f.root, 'Post'); draft.value = 'Keep parent draft'; draft.dispatchEvent({ type: 'input' });
  f.root.scrollTop = 700; trigger.focus(); trigger.click(); assert.equal(f.calls.close, 0);
  assert.equal(mounted.blocksBack(), true); assert.equal(draft.value, 'Keep parent draft'); assert.equal(f.root.scrollTop, 700);
  assert.equal(f.document.activeElement, trigger); assert.equal(childClosed, 1); mounted.close(); assert.equal(probeClosed, 1);
});
for (const outcome of ['success', 'unknown']) test(`private source draft and held ${outcome} survive a visibility change in the same parent`, async () => {
  const row = viewEntry('a', 'Private source', { kind: 'meetup' }), f = viewFixture([row]), gate = deferredView(); let child;
  const mounted = f.mount({ discussions: true, privateChallenges: { sourcePodId: 'pod_view',
    probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true, close() {}, preflight: async () => ({}) }),
    mount(options) { child = privateViewFixture(options); return child.view; } } });
  await mounted.ready; await settleView(); viewButton(f.root, 'Challenge a player as this Pod').click(); await settleView();
  const input = viewField(f.root, 'Approval code'); input.value = 'Own approval draft'; input.dispatchEvent({ type: 'input' });
  f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(f.calls.close, 0); assert.equal(mounted.hasPrivateChallenge(), true);
  assert.equal(viewField(f.root, 'Approval code'), input); assert.equal(input.value, 'Own approval draft');
  f.document.hidden = false; f.document.visibilityState = 'visible'; f.document.dispatchEvent({ type: 'visibilitychange' });
  viewButton(f.root, 'Prepare request code').click(); await settleView();
  child.handle.commitRequest = () => gate.promise;
  viewButton(f.root, 'Create request code').click(); await settleView();
  f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' });
  if (outcome === 'success') gate.resolve({ data: { preview: privatePreview, requestCode: 'tc1.saved' } });
  else gate.reject({ code: 'PRIVATE_CHALLENGE_UNKNOWN' });
  await settleView();
  assert.equal(f.calls.close, 0); assert.equal(child.handle.isCurrent(), true);
  if (outcome === 'success') assert.equal(viewField(f.root, 'Request code').value, 'tc1.saved');
  else { const panel = f.root.querySelector('.pod-private-challenges'); assert.equal(viewButton(panel, 'Retry same request').hidden, false); assert.match(panel.textContent, /may have worked/); }
  f.document.hidden = false; f.document.visibilityState = 'visible'; f.document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(f.calls.close, 0); mounted.close(); assert.equal(child.handle.isCurrent(), false);
});

test('private child pauses new parent preflights until Back while held results can settle', async () => {
  const own = 'abc'.split('').map(letter => viewEntry(letter, letter, { kind: 'meetup' })), f = viewFixture(own), reads = [];
  f.handle.friendly = {}; f.handle.podToPod = { preflight(input) { const gate = deferredView(); reads.push({ input, gate }); return gate.promise; } };
  const mounted = f.mount({ discussions: true, friendlyChallengeMembers: [], podToPodContext: { podId: 'pod_view', podName: 'Source Pod' },
    privateChallenges: { sourcePodId: 'pod_view',
      probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true, close() {}, preflight: async () => ({}) }),
      mount: options => ({ close() {}, hasDrafts: () => false, back() { options.onBack(); return true; } }) } });
  await mounted.ready; await settleView(); assert.equal(reads.length, 2);
  viewButton(f.root, 'Challenge a player as this Pod').click();
  f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' });
  for (const read of reads.slice()) read.gate.resolve({ data: { podId: 'pod_view', ...read.input, eligible: true } });
  await settleView(); assert.equal(reads.length, 2); assert.equal(f.calls.close, 0);
  f.document.hidden = false; f.document.visibilityState = 'visible'; f.document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(mounted.blocksBack(), true); await settleView(); assert.equal(reads.length, 3);
  reads[2].gate.resolve({ data: { podId: 'pod_view', ...reads[2].input, eligible: true } }); await settleView();
  assert.equal(descendants(f.root).filter(node => node.dataset.privateRepresentedChallengePlan && !node.hidden).length, 3); mounted.close();
});

for (const retired of [false, true]) test(`held parent history leaves the hidden private child ${retired ? 'retired' : 'and its draft intact'}`, async () => {
  const row = viewEntry('a', 'Private source', { kind: 'meetup' }), f = viewFixture([row], { nextCursor: 'older' }), gate = deferredView(); let child;
  f.behavior.history = () => gate.promise;
  const mounted = f.mount({ discussions: true, privateChallenges: { sourcePodId: 'pod_view',
    probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true, close() {}, preflight: async () => ({}) }),
    mount(options) { child = privateViewFixture(options); return child.view; } } });
  await mounted.ready; await settleView(); viewButton(f.root, 'Load older').click(); await settleView();
  assert.equal(f.calls.history.length, 1); viewButton(f.root, 'Challenge a player as this Pod').click(); await settleView();
  const input = viewField(f.root, 'Approval code'); input.value = 'Own child draft'; input.dispatchEvent({ type: 'input' });
  f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' });
  if (retired) { f.setCurrent(false); f.document.dispatchEvent({ type: 'visibilitychange' }); }
  gate.resolve(viewDTO([viewEntry('b', 'Late parent history')])); await settleView();
  if (retired) { assert.equal(f.root.textContent, ''); assert.equal(child.handle.isCurrent(), false); }
  else { assert.equal(f.calls.close, 0); assert.equal(viewField(f.root, 'Approval code'), input); assert.equal(input.value, 'Own child draft');
    assert.ok(f.root.textContent.includes('Late parent history')); assert.equal(mounted.hasPrivateChallenge(), true); }
  mounted.close();
});

for (const retirement of ['account', 'pagehide']) test(`hidden private child clears on ${retirement} and rejects a late result`, async () => {
  const row = viewEntry('a', 'Old private source', { kind: 'meetup' }), f = viewFixture([row]), gate = deferredView(); let child;
  const mounted = f.mount({ discussions: true, privateChallenges: { sourcePodId: 'pod_view',
    probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true, close() {}, preflight: async () => ({}) }),
    mount(options) { child = privateViewFixture(options); return child.view; } } });
  await mounted.ready; await settleView(); viewButton(f.root, 'Challenge a player as this Pod').click(); await settleView();
  child.handle.prepareRequest = () => gate.promise; viewButton(f.root, 'Prepare request code').click(); await settleView();
  f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.dispatchEvent({ type: 'visibilitychange' });
  assert.equal(f.calls.close, 0);
  if (retirement === 'account') { f.setCurrent(false); f.document.dispatchEvent({ type: 'visibilitychange' }); }
  else f.document.defaultView.dispatchEvent({ type: 'pagehide' });
  assert.equal(f.calls.close, 1); assert.equal(child.handle.isCurrent(), false); assert.equal(f.root.textContent, '');
  gate.resolve({ data: { preview: privatePreview, preparedAction: 'late_private' } }); await settleView();
  assert.equal(f.root.textContent, '');
});

test('private child observed account replacement retires the retained Discussions parent', async () => {
  const row = viewEntry('a', 'Private old account', { kind: 'meetup' }), f = viewFixture([row]); let child;
  const mounted = f.mount({ discussions: true, privateChallenges: { sourcePodId: 'pod_view',
    probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true, close() {}, preflight: async () => ({}) }),
    mount(options) { child = options; return { close() {}, back: () => true, hasDrafts: () => false }; } } });
  await mounted.ready; await settleView(); viewButton(f.root, 'Challenge a player as this Pod').click();
  child.onUnavailable('PRIVATE_CHALLENGE_STALE'); assert.equal(f.calls.close, 1); assert.equal(f.root.textContent, '');
});
test('private source probe observed account replacement retires the Discussions parent', async () => {
  const f = viewFixture([viewEntry('a', 'Private old account', { kind: 'meetup' })]);
  const mounted = f.mount({ discussions: true, privateChallenges: { sourcePodId: 'pod_view',
    probe: () => ({ opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => true, close() {},
      preflight: async () => { throw { code: 'PRIVATE_CHALLENGE_STALE' }; } }), mount() { assert.fail('Stale actor entered private child'); } } });
  await mounted.ready; await settleView(); assert.equal(f.calls.close, 1); assert.equal(f.root.textContent, '');
});
for (const code of ['PRIVATE_CHALLENGE_AUTH', 'PRIVATE_CHALLENGE_STALE']) test('private initial capability ' + code + ' retires the Discussions parent', async () => {
  const f = viewFixture([viewEntry('a', 'Private old account', { kind: 'meetup' })]);
  const mounted = f.mount({ discussions: true, privateChallenges: { sourcePodId: 'pod_view',
    probe: () => ({ opened: Promise.reject({ code }), isCurrent: () => false, close() {} }), mount() { assert.fail('Retired actor entered private child'); } } });
  await mounted.ready; await settleView(); assert.equal(f.calls.close, 1); assert.equal(f.root.textContent, '');
});
test('full private thread keeps retained replies and refresh without a new reply composer', async () => {
  const f = privateViewFixture(), replies = Array.from({ length: 40 }, (_, i) => ({ id: 'full_reply_' + i, text: 'Retained reply ' + i, isMine: i % 2 === 0 }));
  f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  f.answer('openThread', { ...privatePointer, role: 'recipient', preview: privatePreview, replies });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  assert.equal(Boolean(viewField(f.root, 'Reply')), false); assert.equal(Boolean(viewButton(f.root, 'Post reply')), false);
  assert.ok(viewButton(f.root, 'Refresh replies')); assert.match(f.root.textContent, /40.reply limit/);
  assert.equal(f.root.querySelectorAll('article').length, 40);
});
test('a raced full private thread preserves its own unsent draft with an explicit discard path', async () => {
  const f = privateViewFixture(); f.answer('pending', { items: [{ ...privatePointer, role: 'recipient', preview: privatePreview }], nextCursor: null });
  await f.view.ready; viewButton(f.root, 'Open challenge').click(); await settleView();
  const input = viewField(f.root, 'Reply'); input.value = 'Own unsent draft\n'; input.dispatchEvent({ type: 'input' }); input.focus();
  f.handle.reply = async () => { throw { code: 'PRIVATE_CHALLENGE_FULL' }; };
  viewButton(f.root, 'Post reply').click(); await settleView();
  assert.equal(Boolean(viewButton(f.root, 'Post reply')), false); assert.equal(viewField(f.root, 'Your unsent draft').value, 'Own unsent draft\n');
  assert.equal(f.root.contains(f.doc.activeElement), true);
  assert.match(f.doc.activeElement.textContent, /40-reply limit/);
  assert.equal(f.view.hasDrafts(), true); viewButton(f.root, 'Discard reply draft').click(); assert.equal(f.view.hasDrafts(), false);
});


test('Discussions restores only fresh content around a draft and clears a newly inaccessible reply thread', async () => {
  const parent = viewEntry('a', 'Private root', { isMine: false }), f = viewFixture([parent]);
  const reply = { ...viewEntry('b', 'Private reply', { isMine: false }), id: 'comment_' + 'b'.repeat(64),
    kind: 'comment', parentId: parent.id };
  let blocked = false;
  f.handle.comments = async () => {
    if (blocked) throw { code: 'GROUP_CONTENT_UNAVAILABLE' };
    return { data: { parentId: parent.id, parentRemoved: false, entries: [reply], nextCursor: null } };
  };
  const view = f.mount({ discussions: true }); await view.ready;
  viewButton(f.root, 'Replies').click(); await settleView();
  const draft = viewField(f.root, 'Reply'); draft.value = 'Draft to old parent';
  assert.match(f.root.textContent, /Private reply/);
  switchDiscussionApp(f, view, true);
  blocked = true; f.behavior.history = () => viewDTO([viewEntry('c', 'Authorized')]);
  switchDiscussionApp(f, view, false); await settleView();
  assert.doesNotMatch(f.root.textContent, /Private root|Private reply/);
  assert.match(f.root.textContent, /Authorized/);
  assert.equal(draft.value, '');
  assert.equal(f.calls.create.length + f.calls.retry.length, 0);
  view.close();
});

test('Discussions preserves a new post draft without restoring hidden history after an app switch', async () => {
  const f = viewFixture([viewEntry('a', 'Previously visible')]);
  const view = f.mount({ discussions: true }); await view.ready;
  viewButton(f.root, 'Share a post').click();
  const input = viewField(f.root, 'Post'); input.value = 'Still typing';
  switchDiscussionApp(f, view, true);
  f.behavior.history = () => viewDTO([], 'next-visible-page');
  switchDiscussionApp(f, view, false); await settleView();
  assert.doesNotMatch(f.root.textContent, /Previously visible/);
  assert.equal(input.value, 'Still typing');
  assert.equal(viewButton(f.root, 'Load older').hidden, false);
  view.close();
});

test('Discussions keeps the exact cursor after two fully hidden pages and closes on stream retirement', async () => {
  const opening = viewDTO([], 'first');
  opening.data.following = { entries: [], nextCursor: 'second' };
  const f = viewFixture([], { opened: Promise.resolve(opening) });
  let stream;
  f.handle.subscribe = (_, callbacks) => { stream = callbacks; return { close() {} }; };
  f.behavior.history = ({ cursor }) => {
    assert.equal(cursor, 'second');
    return viewDTO([viewEntry('d', 'Readable')]);
  };
  const view = f.mount({ discussions: true }); await view.ready;
  assert.match(f.root.textContent, /Choose Load older/);
  viewButton(f.root, 'Load older').click(); await settleView();
  assert.match(f.root.textContent, /Readable/);
  stream.onClosed(); stream.onEntry(viewEntry('a', 'Stale'));
  assert.equal(f.root.textContent, '');
  assert.equal(f.calls.close, 1);
});


test('a post opens the Pod moderator report dialog and submits the observed revision', async () => {
  const post = { ...viewEntry('a', 'Post under review', { isMine: false, revision: 2 }), id: 'post_' + 'a'.repeat(64), kind: 'post' };
  const f = viewFixture([post]), calls = [];
  const create = f.document.createElement.bind(f.document);
  f.document.createElement = tag => {
    const el = create(tag);
    if (tag === 'dialog') { el.showModal = () => { el.open = true; }; el.close = () => { el.open = false; }; }
    return el;
  };
  f.handle.report = async (id, input) => { calls.push({ id, input }); return { data: { report: { state: 'open' } } }; };
  const view = f.mount({ discussions: true, reportsEnabled: true });
  await view.ready;
  viewButton(f.root, 'Report').click();
  assert.match(f.root.textContent, /Report postPod admins and moderators/);
  const dialog = f.root.querySelector('dialog');
  dialog.querySelector('select').value = 'spam';
  viewButton(dialog, 'Send report').click(); await settleView();
  assert.deepEqual(calls, [{ id: post.id, input: { requestId: 'view_request_1', reason: 'spam', observedRevision: 2 } }]);
  assert.match(f.root.textContent, /Report sent to Pod admins and moderators/);
  view.close();
});

test('planned deck comparison respects unsaved host settings, clears logistics and rejects stale buttons', async () => {
  const f = viewFixture([viewEntry('a', 'Seat test', { kind: 'meetup' })]);
  const state = { isHost: true, status: 'open', planRevision: 1, capacity: 1, occupied: 0,
    requests: [], termsRevision: 1, configVersion: 1, logistics: 'Secret directions' };
  f.handle.attendanceState = async () => ({ data: state });
  f.handle.changeAttendance = async () => assert.fail();
  let child, opens = 0;
  const view = f.mount({ discussions: true, openPlannedDecks(options) {
    child = options;
    opens++;
    return { close() {} };
  } });
  await view.ready;
  viewButton(f.root, 'Manage seats').click();
  await settleView();
  const field = f.root.querySelector('[name=logistics]');
  const compare = viewButton(f.root, 'Compare planned decks');
  field.value = 'Draft';
  compare.click();
  assert.equal(opens, 0);
  field.value = state.logistics;
  compare.click();
  assert.equal(opens, 1);
  assert.ok(child.isCurrent());
  assert.ok(!f.root.contains(field));
  child.onBack();
  await settleView();
  assert.equal(child.isCurrent(), false);
  compare.click();
  assert.equal(opens, 1);
  view.close();
});
