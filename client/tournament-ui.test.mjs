import { meetupTimes } from './meetup-clock.mjs';
import { validNearbyAreaId } from './nearby-areas.mjs';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { finishedTableTransition, finishingChoices, parseCompetitionFragment, tournamentAttendance, setupObservationKey, contextObservationKey } from './competition-model.mjs';
import { createTournamentRefresh } from './tournament-refresh.mjs';
import * as spectator from './tournament-spectator.mjs';
import { mountPodGroupView } from './pod-group-view.mjs';
import { createPodDiscussionsRequest, createPodGroupRequest, validateCommunityPodPage } from './pod-group-request.mjs';

const source = (await readFile(new URL('./competition-ui.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
function extract(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing UI function ${from}`);
  return source.slice(start, end);
}
const escape = value => String(value ?? '').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const button = (id, text) => `<button id="${id}">${text}</button>`;
const field = (name, label, options) => `<label>${label}<input name="${name}" ${options}></label>`;

for (const kind of ['agreed_tie', 'timed_draw']) test(`actual game result labels ${kind} and explains its tied top placement`, async () => {
  let html;
  const game = { completedAt: 1, status: 'pending', hostId: 'host', starterIds: ['a', 'b', 'c'],
    players: ['a', 'b', 'c'].map(id => ({ id, name: id, kind: 'member' })),
    original: { kind, reason: kind, winnerId: null, inferredOrder: [['a', 'b'], ['c']] },
    provenance: 'Recorded at Table', revisions: [], ratingChanges: [] };
  const context = createContext({
    request: async path => path.endsWith('/games/game_one') ? game : { role: 'admin', me: 'host' },
    route: (scopeKind, id, suffix = '') => `${scopeKind}/${id}/${suffix}`,
    draw(title, value) { html = value; }, dateLabel: () => 'Today', finishingChoices,
    escape, button, bind() {}, submit() {}, crypto: webcrypto,
    content: { querySelector: () => null },
  });
  const screen = runInContext(extract('  async function gameScreen(', '  async function eventScreen(') + 'gameScreen;', context);
  await screen('tournament', 'event_one', 'game_one', () => {});
  const label = kind === 'agreed_tie' ? 'Agreed tie' : 'Timed draw';
  assert.ok(html.includes(`${label}: the recorded surviving players must remain tied at the top.`));
  assert.ok(html.includes(`Original finish: ${label.toLowerCase()}`));
  assert.doesNotMatch(html, /Original finish: last player standing/);
});

test('spectator fetch sends only the viewer capability and never account, entrant or connection credentials', async () => {
  const requests = [];
  const context = createContext({
    route: (kind, id, suffix) => `${kind}/${id}/${suffix}`,
    fetch: async (url, options) => { requests.push({ url, options }); return { ok: true, json: async () => ({ name: 'Private event' }) }; },
    token() { throw new Error('Spectator mode must not request an account token'); },
    guests: { event_one: { guestToken: 'entrant_secret' } },
    session() { throw new Error('Spectator mode must not inspect a Table seat'); },
    localStorage: { setItem() { throw new Error('No viewer capability storage'); } },
  });
  const request = runInContext(extract('  async function spectatorRequest(', '  async function openSpectator(') + 'spectatorRequest;', context);
  await request({ eventId: 'event_one', viewerToken: 'viewer_secret' });
  assert.equal(requests[0].url, '/api/competitions/tournament/event_one/spectator');
  assert.deepEqual(Object.keys(requests[0].options.headers), ['x-event-viewer-token']);
  assert.equal(requests[0].options.headers['x-event-viewer-token'], 'viewer_secret');
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(requests[0].options.cache, 'no-store');
  assert.equal(requests[0].options.referrerPolicy, 'no-referrer');
  await request({ eventId: 'event_one', viewerToken: 'viewer_secret' }, { round: 1, table: 2 });
  assert.equal(requests[1].url, '/api/competitions/tournament/event_one/spectator/table?round=1&table=2');
  assert.deepEqual(Object.keys(requests[1].options.headers), ['x-event-viewer-token']);
});

function privateViewerHarness({ hash = '', configPending = null, accountAccess, waitForInitialAccount, currentSession, pendingLink = null, guestAccess = {}, tokenProvider, responseFor, getPendingSeatAssociation, onCompetitionContext, mountPodConversation, mountPodFeed, mountPodDiscussions, mountCommunityUpdates, mountPrivateChallenges, mountNearby, mountNearbyPlayerReport, mountNearbyPodReport, mountCommunitySocial, renderPersonalPost, openCommunitySocial } = {}) {
  const requests = [], timeouts = new Map(), intervals = new Map(), documentEvents = new Map(), windowEvents = new Map();
  let nextTimer = 0, tableFailure = false, tablePending = null, now = Date.now();
  const addEvent = (events, type, listener) => { if (!events.has(type)) events.set(type, new Set()); events.get(type).add(listener); };
  const removeEvent = (events, type, listener) => events.get(type)?.delete(listener);
  const emit = (events, type) => { for (const listener of [...events.get(type) ?? []]) listener(); };
  let accountToken = tokenProvider || (() => assert.fail('Viewer must not get an account token'));
  let access = accountAccess;
  class ViewerDate extends Date { static now() { return now; } }
  class Element {
    constructor() { this.open = false; this.hidden = false; this.scrollTop = 0; this.textContent = ''; this.listeners = new Map(); this.nodes = new Map(); this.names = new Map(); this.dataset = {}; this.isConnected = true; this.attributes = new Map(); }
    set innerHTML(html) {
      for (const previous of this.nodes.values()) previous.isConnected = false;
      this.html = html; this.nodes = new Map();
      const attributes = (node, source) => { for (const [, name, value] of source.matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(name, value); node.ownerDocument = document; };
      for (const match of html.matchAll(/<(div|section)\b([^>]*)>/g)) {
        const id = /\bid="([^"]+)"/.exec(match[2])?.[1];
        if (id) { const node = new Element(); attributes(node, match[2]); node.tagName = match[1].toUpperCase(); this.nodes.set(id, node); }
      }
      for (const match of html.matchAll(/<(button|p|details|summary)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
        const node = new Element(); node.textContent = match[3]; attributes(node, match[2]);
        node.id = /\bid="([^"]+)"/.exec(match[2])?.[1]; node.tagName = match[1].toUpperCase();
        for (const data of match[2].matchAll(/data-([\w-]+)="([^"]*)"/g)) node.dataset[data[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = data[2];
        this.nodes.set(node.id || `node${this.nodes.size}`, node);
      }
      for (const match of html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)) {
        const form = new Element(); form.innerHTML = match[2];
        for (const field of match[2].matchAll(/<(?:input|select)\b([^>]*)>/g)) {
          const name = /\bname="([^"]+)"/.exec(field[1])?.[1];
          if (name) form.names.set(name, { value: /\bvalue="([^"]*)"/.exec(field[1])?.[1] || '' });
        }
        this.nodes.set(/\bid="([^"]+)"/.exec(match[1])?.[1], form);
      }
    }
    get innerHTML() { return this.html || ''; }
    replaceChildren() { this.innerHTML = ''; }
    querySelector(selector) {
      const [first, ...rest] = selector.split(' ');
      if (rest.length) return this.querySelector(first)?.querySelector(rest.join(' ')) || null;
      if (selector.startsWith('#')) return this.nodes.get(selector.slice(1)) || null;
      const name = /^\[name=([^\]]+)\]$/.exec(selector)?.[1];
      return name ? this.names.get(name) || null : null;
    }
    querySelectorAll(selector) {
      if (selector === '[data-watch-round]') return [...this.nodes.values()].filter(node => node.dataset.watchRound);
      if (selector === '[data-open]') return [...this.nodes.values()].filter(node => node.dataset.open);
      return [];
    }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
    click() { this.listeners.get('click')?.({ currentTarget: this }); }
    focus() { document.activeElement = this; }
    contains(node) { return node === this || [...this.nodes.values()].some(child => child === node || child.contains(node)); }
    setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === 'id') this.id = String(value); if (name === 'class') this.className = String(value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    insertAdjacentHTML(position, html) { this.innerHTML += html; }
    showModal() { this.open = true; }
    cancel() {
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      this.listeners.get('cancel')?.(event);
      if (!event.defaultPrevented) this.close();
      return event;
    }
    close() { this.open = false; this.listeners.get('close')?.(); }
  }
  const elements = new Map();
  for (const id of ['competitionDialog', 'competitionContent', 'competitionTitle', 'competitionStatus', 'competitionBack', 'competitionClose', 'competitionContextButton', 'competitionSetupStatus', 'competitionIntermissionButton', 'competitionLobbyButton', 'communityButton', 'myPodsButton', 'tournamentsButton']) elements.set(`#${id}`, new Element());
  const browserWindow = { addEventListener: (type, listener) => addEvent(windowEvents, type, listener), removeEventListener: (type, listener) => removeEvent(windowEvents, type, listener) };
  const document = { hidden: false, activeElement: null, defaultView: browserWindow, querySelector: selector => elements.get(selector),
    addEventListener: (type, listener) => addEvent(documentEvents, type, listener), removeEventListener: (type, listener) => removeEvent(documentEvents, type, listener) };
  const board = { name: 'Private Friday', status: 'playing', roundNumber: 1, plannedRounds: 2, serverNow: Date.now(), expiresAt: Date.now() + 86400000,
    timing: {}, resultCounts: {}, standings: [], rounds: [{ number: 1, status: 'playing', assignments: [{ tableNumber: 2, status: 'playing', participants: ['Private Alice', 'Bob'] }] }] };
  const table = { ...board, tableNumber: 2, hasLiveTotals: true, seats: [{ seatNumber: 1, alias: 'Private Alice', counters: { life: 37 }, commanders: [], commanderDamageReceived: [] }],
    turn: { trackingEnabled: true, activeSeatNumber: 1, turnNumber: 2, gameElapsedMs: 10000, turnElapsedMs: 1000 } };
  const timer = { setTimeout(fn, delay) { const id = ++nextTimer; timeouts.set(id, { fn, delay }); return id; }, clearTimeout: id => timeouts.delete(id) };
  const stored = new Map();
  if (pendingLink) stored.set('fivefold-arc:pending-competition', JSON.stringify(pendingLink));
  if (Object.keys(guestAccess).length) stored.set('fivefold-arc:event-access', JSON.stringify(guestAccess));
  const storage = { getItem: key => stored.get(key) ?? null,
    setItem(key, value) { if (!accountAccess && !pendingLink && !Object.keys(guestAccess).length) assert.fail('Viewer does not store capabilities'); stored.set(key, value); },
    removeItem: key => stored.delete(key) };
  const location = { hash, pathname: '/index.html', search: '' };
  const context = createContext({ document, window: browserWindow, localStorage: storage, sessionStorage: storage, Date: ViewerDate,
    meetupTimes, validNearbyAreaId, readPrivateSnapshot, validateCommunityPodPage, ...spectator, finishedTableTransition, parseCompetitionFragment, tournamentAttendance, setupObservationKey, contextObservationKey, AbortController, location, crypto: webcrypto, TextEncoder, TextDecoder,
    FormData: class extends Map { constructor(form) { super(Object.entries(form.fields)); } },
    history: { replaceState() { location.hash = ''; } },
    createTournamentRefresh: options => createTournamentRefresh({ ...options, timer }),
    setInterval(fn) { const id = ++nextTimer; intervals.set(id, fn); return id; }, clearInterval: id => intervals.delete(id),
    setTimeout: timer.setTimeout, clearTimeout: timer.clearTimeout,
    fetch: async (url, options) => {
      requests.push({ url, options });
      const response = await responseFor?.(url, options);
      if (response) return response;
      if (url === '/api/competitions/config') {
        if (configPending) await configPending;
        return { ok: true, json: async () => ({ enabled: true }) };
      }
      if (url.includes('/spectator/table')) {
        if (tablePending) await tablePending;
        return tableFailure ? { ok: false, status: 403, json: async () => ({ code: 'EVENT_VIEWER_ACCESS' }) } : { ok: true, json: async () => table };
      }
      return { ok: true, json: async () => board };
    },
  });
  const createHub = runInContext(source.replace(/^import .*;\n/gm, '').replace('export function createCompetitionHub', 'function createCompetitionHub') + '\ncreateCompetitionHub;', context);
  const hub = createHub({ getAccountToken: lease => accountToken(lease), waitForInitialAccount,
    ...(accountAccess ? { getAccountAccess: () => access, isAccountAccessCurrent: lease => lease === access } : {}),
    getSession() { if (currentSession) return { ...currentSession }; assert.fail('Viewer must not inspect a seat'); },
    getPendingSeatAssociation, onCompetitionContext, mountPodConversation, mountPodFeed, mountPodDiscussions, mountCommunityUpdates, mountPrivateChallenges, mountNearby, mountNearbyPlayerReport, mountNearbyPodReport, mountCommunitySocial, renderPersonalPost, openCommunitySocial, closeTableMenu() {}, getPreferredName: () => 'Guest name', onClose() {} });
  const settle = async () => { for (let count = 0; count < 8; count++) await new Promise(resolve => setImmediate(resolve)); };
  const content = elements.get('#competitionContent');
  return { hub, requests, timeouts, intervals, content, elements, settle, board, location, stored, document,
    setAccess(value) { access = value; },
    setTokenProvider(value) { accountToken = value; },
    advance(milliseconds) { now += milliseconds; for (const tick of intervals.values()) tick(); },
    failTable() { tableFailure = true; }, deferTable(promise) { tablePending = promise; },
    navigateToTournaments(tokenProvider) { accountToken = tokenProvider; elements.get('#tournamentsButton').click(); },
    async watch() { content.querySelectorAll('[data-watch-round]')[0]?.click(); await settle(); },
    async poll() { const [id, timeout] = [...timeouts][0]; timeouts.delete(id); await timeout.fn(); await settle(); },
    hidden(value) { document.hidden = value; emit(documentEvents, 'visibilitychange'); },
    online() { emit(windowEvents, 'online'); },
    pagehide() { emit(windowEvents, 'pagehide'); },
  };
}

test('online restores Home after an offline config miss without reopening an invite or replacing its error', async () => {
  const pending = Promise.withResolvers();
  let offline = true;
  const f = privateViewerHarness({ hash: '#watch=event_one&viewer=viewer_secret', responseFor() {
    if (offline) throw new Error('offline');
    return pending.promise;
  } });
  const buttons = ['#communityButton', '#myPodsButton', '#tournamentsButton'].map(id => f.elements.get(id));
  for (const button of buttons) button.hidden = true;
  await f.hub.init();
  const message = f.content.innerHTML;
  assert.ok(f.hub.isOpen());
  assert.match(message, /offline/);
  offline = false;
  f.online(); f.online(); await f.settle();
  assert.ok(buttons.every(button => button.hidden));
  assert.equal(f.requests.length, 2);
  pending.resolve(recoveryResponse({ enabled: true, podFeedEnabled: true, podConversationEnabled: true }));
  await f.settle();
  f.online(); await f.settle();
  assert.ok(buttons.every(button => !button.hidden));
  assert.equal(f.content.innerHTML, message);
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(row => row.url === '/api/competitions/config'));
});

test('online during a failing config read keeps all gates closed when retry returns disabled', async () => {
  const held = Promise.withResolvers();
  let reads = 0;
  const f = privateViewerHarness({ responseFor: () => ++reads === 1 ? held.promise
    : recoveryResponse({ enabled: false, podFeedEnabled: true, podConversationEnabled: true }) });
  const init = f.hub.init();
  f.online();
  held.reject(new Error('offline'));
  await init; await f.settle();
  f.online(); await f.settle();
  assert.equal(reads, 2);
  for (const id of ['#communityButton', '#myPodsButton', '#tournamentsButton']) assert.equal(f.elements.get(id).hidden, true);
});

test('private viewer entry opens before pending configuration so saved-seat recovery remains blocked', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const f = privateViewerHarness({ hash: '#watch=event_one&viewer=viewer_secret', configPending: promise });
  const opening = f.hub.init();
  try {
    assert.equal(f.location.hash, '', 'The capability leaves the address bar before the configuration read');
    assert.equal(f.hub.isOpen(), true, 'The existing app recovery guard must see the pending viewer entry');
    assert.match(f.content.innerHTML, /Opening this private read-only view/);
    assert.deepEqual(f.requests.map(request => request.url), ['/api/competitions/config']);
  } finally { resolve(); await opening; }
  assert.match(f.content.innerHTML, /Private event board/);
  f.elements.get('#competitionClose').click();
});

test('closing private viewer entry while configuration is pending prevents its late completion from reopening', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const f = privateViewerHarness({ hash: '#watch=event_one&viewer=viewer_secret', configPending: promise });
  const opening = f.hub.init();
  try {
    assert.equal(f.hub.isOpen(), true);
    f.elements.get('#competitionClose').click();
    assert.equal(f.hub.isOpen(), false);
  } finally { resolve(); await opening; }
  assert.equal(f.hub.isOpen(), false);
  assert.deepEqual(f.requests.map(request => request.url), ['/api/competitions/config']);
  assert.equal(f.timeouts.size, 0); assert.equal(f.intervals.size, 0);
});

test('actual private hub navigates from event board to live Table with capability-only reads and returns to 15-second board refresh', async () => {
  const f = privateViewerHarness(); await f.hub.openSpectator({ eventId: 'event_one', viewerToken: 'viewer_secret' });
  assert.match(f.content.innerHTML, /Private event board/); assert.equal([...f.timeouts.values()][0].delay, 15000);
  await f.watch();
  assert.equal(f.requests.at(-1).url, '/api/competitions/tournament/event_one/spectator/table?round=1&table=2');
  assert.deepEqual(Object.keys(f.requests.at(-1).options.headers), ['x-event-viewer-token']);
  assert.match(f.content.innerHTML, /Watch Table 2/); assert.match(f.content.innerHTML, />37</);
  assert.equal([...f.timeouts.values()][0].delay, 2000);
  assert.match(f.content.querySelector('#eventFreshness').textContent, /2 seconds while visible/);
  f.advance(1000); assert.match(f.content.querySelector('#spectatorTableTurn').textContent, /Game elapsed 0:11/);
  assert.match(f.content.querySelector('#spectatorTableTurn').textContent, /0:02/);
  f.advance(7000); assert.match(f.content.querySelector('#eventFreshness').textContent, /Stale/);
  f.hidden(true); assert.equal(f.timeouts.size, 0); assert.equal(f.intervals.size, 0);
  f.hidden(false); assert.equal([...f.timeouts.values()][0].delay, 2000);
  f.elements.get('#competitionBack').click(); await f.settle();
  assert.match(f.content.innerHTML, /Private event board/); assert.equal([...f.timeouts.values()][0].delay, 15000);
  f.elements.get('#competitionClose').click(); assert.equal(f.timeouts.size, 0); assert.equal(f.intervals.size, 0);
});

test('actual private Table clears old totals and stops refresh and clocks when access is revoked', async () => {
  const f = privateViewerHarness(); await f.hub.openSpectator({ eventId: 'event_one', viewerToken: 'viewer_secret' }); await f.watch();
  assert.match(f.content.innerHTML, />37</); f.failTable(); await f.poll();
  assert.doesNotMatch(f.content.innerHTML, /Private Alice|>37<|competition-watch-seat/);
  const announcement = f.elements.get('#competitionStatus').textContent;
  assert.match(announcement, /unavailable|expired|revoked/);
  assert.equal((f.content.innerHTML + announcement).split(announcement).length - 1, 1, 'The live status announces the error without repeating it in the content');
  assert.equal(f.timeouts.size, 0); assert.equal(f.intervals.size, 0);
});

test('actual private Table ignores a late selected-game response after the viewer closes', async () => {
  const f = privateViewerHarness(); await f.hub.openSpectator({ eventId: 'event_one', viewerToken: 'viewer_secret' });
  let release; f.deferTable(new Promise(resolve => { release = resolve; }));
  f.content.querySelectorAll('[data-watch-round]')[0]?.click(); await f.settle();
  assert.match(f.requests.at(-1).url, /spectator\/table/);
  f.elements.get('#competitionClose').click(); const closedHtml = f.content.innerHTML;
  assert.equal(f.requests.at(-1).options.signal.aborted, true);
  release(); await f.settle(); assert.equal(f.content.innerHTML, closedHtml); assert.equal(f.timeouts.size, 0); assert.equal(f.intervals.size, 0);
});

test('a late failed Table request cannot interrupt a pending navigation away from private viewing', async () => {
  const f = privateViewerHarness(); await f.hub.openSpectator({ eventId: 'event_one', viewerToken: 'viewer_secret' });
  let releaseTable, releaseAccount;
  f.deferTable(new Promise(resolve => { releaseTable = resolve; })); f.failTable();
  await f.watch();
  f.navigateToTournaments(() => new Promise(resolve => { releaseAccount = resolve; }));
  releaseTable(); await f.settle();
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Watch Table 2');
  assert.doesNotMatch(f.content.innerHTML, /Ask the host for a new link/);
  releaseAccount(null); await f.settle(); assert.equal(f.elements.get('#competitionTitle').textContent, 'Tournaments');
  assert.equal(f.timeouts.size, 0); assert.equal(f.intervals.size, 0);
});

test('Tournament invite has an explicit guest choice, keeps Back in Tournaments, and preserves the typed sign-in name', async () => {
  const bindings = new Map(); let html = '', back, signedIn = false, resume, backKind;
  const nameInput = { value: 'Name typed before sign-in' };
  const context = createContext({
    stopInviteScanner() {}, navigationEpoch: 0, currentInvite: null,
    request: async () => ({ name: 'Friday', inviter: 'Host', kind: 'tournament', id: 'event_one' }),
    token: async () => signedIn ? 'account_token' : null,
    crypto: webcrypto, TextEncoder, TextDecoder, joinIds: {}, joinIdsKey: 'unused', sessionStorage: {}, writeLocal() {},
    content: { querySelector(selector) { return selector === '#hubJoinForm' ? { querySelector: selector => selector === '[name=displayName]' ? nameInput : null } : nameInput; } },
    adapter: { getPreferredName: () => 'Default name' }, guests: {}, escape, button, field,
    draw(title, nextHtml, previous) { html = nextHtml; back = previous; }, bind: (id, action) => bindings.set(id, action), submit() {},
    signInThen(next) { resume = next; }, inviteForm(kind) { backKind = kind; },
  });
  const preview = runInContext(extract('  const accountAccess = ', '  async function token(')
    + extract('  async function invitePreview(', '  async function scopeScreen(') + 'invitePreview;', context);
  await preview('tournament.event_one.secret', '', 'tournament');
  assert.match(html, /Continue as guest/); assert.match(html, /Sign in and join with my account/);
  back(); assert.equal(backKind, 'tournament');
  bindings.get('#eventInviteSignIn')(); signedIn = true; await resume();
  assert.match(html, /Name typed before sign-in/); assert.match(html, /My signed-in account/);
});

test('the next assignment keeps the finished seat until the player confirms leaving it', async () => {
  let current = { code: 'OLD', snapshot: { lifecycle: { status: 'intermission' } } }, confirm;
  const actions = [];
  const context = createContext({
    session: () => current, finishedTableTransition, button,
    draw(title, html) { assert.match(html, /Leave finished Table and continue/); },
    bind(selector, action) { assert.equal(selector, '#leaveFinishedContinue'); confirm = action; },
    adapter: { async leaveFinishedTable() { actions.push('leave'); current = { code: null }; }, joinTable(code) { actions.push(`join:${code}`); } },
    eventScreen() {}, rememberRoom(code, id) { actions.push(`remember:${id}:${code}`); }, close(next) { next(); },
  });
  const join = runInContext(extract('  function leaveFinishedToContinue(', '  async function launchTable(') + 'joinAssignedTable;', context);
  join({ id: 'event_one' }, 'NEXT'); assert.deepEqual(actions, []);
  await confirm(); assert.deepEqual(actions, ['leave', 'remember:event_one:NEXT', 'join:NEXT']);
});

test('a live current seat blocks the next assignment without invoking leave or join', () => {
  let html;
  const context = createContext({
    session: () => ({ code: 'LIVE', snapshot: { lifecycle: { status: 'playing' }, turn: { gameStarted: true } } }),
    finishedTableTransition, button, draw(title, value) { html = value; }, bind() {},
    adapter: { leaveFinishedTable() { assert.fail('Cannot release a live seat'); }, joinTable() { assert.fail('Cannot join from a live seat'); } },
  });
  const join = runInContext(extract('  function leaveFinishedToContinue(', '  async function launchTable(') + 'joinAssignedTable;', context);
  join({ id: 'event_one' }, 'NEXT'); assert.match(html, /seat stays connected/);
});

test('an already expired board clock does not leave a ticking background timer after it closes its view', () => {
  let intervals = 0;
  const context = createContext({ viewClock: null, viewClockTick: null, document: { hidden: false }, dialog: { open: true },
    clearInterval() {}, setInterval() { intervals++; },
  });
  const start = runInContext(extract('  const startViewClock = ', '  const roomScopes = ') + 'startViewClock;', context);
  start(() => { context.viewClockTick = null; });
  assert.equal(intervals, 0);
});

function attendanceScreen(event, hostMenu = false) {
  let html;
  const context = createContext({
    request: async () => event, route: () => 'event', tournamentAttendance,
    draw(title, value) { html = value; }, button, escape, statusLabel: status => status,
    bind() {}, submit() {}, bindAssignments() {}, watchEvent() {}, crypto: webcrypto,
    content: { querySelector() { return { insertAdjacentHTML() {} }; }, querySelectorAll() { return []; } },
  });
  const code = hostMenu ? extract('  function eventMenu(', '  async function spectatorLinks(')
    : extract('  async function eventScreen(', '  function assignmentHtml(');
  const render = runInContext(code + (hostMenu ? 'eventMenu;' : 'eventScreen;'), context);
  return { render: () => render(hostMenu ? event : event.id), html: () => html };
}
function attendanceEvent(status = 'registration', roundStatus = null) {
  return { id: 'event_one', name: 'Friday', status, me: 'host', role: 'admin', creatorId: 'host',
    members: [
      { id: 'host', name: 'Host', participating: true, status: 'active', kind: 'member', role: 'admin' },
      { id: 'pending', name: 'Late entrant', participating: true, status: 'pending', kind: 'member' },
      { id: 'left', name: 'Returning entrant', participating: true, status: 'left', kind: 'member' },
    ], rounds: roundStatus ? [{ id: 'round_one', number: 1, status: roundStatus, assignments: [] }] : [],
    settings: { rounds: 3, preferredSize: 4 }, rules: 'Rules', standings: [] };
}

test('actual Tournament screen hides leave-play after completion while preserving live withdrawal', async () => {
  for (const [status, roundStatus] of [['registration', null], ['playing', 'playing'], ['completed', 'complete']]) {
    const screen = attendanceScreen(attendanceEvent(status, roundStatus)); await screen.render();
    assert.equal(screen.html().includes('id="eventLeave"'), status !== 'completed', status);
    assert.match(screen.html(), /Standings/);
  }
});

test('actual host menu permits pending approval and restored attendance only before or between rounds', () => {
  for (const [status, roundStatus] of [['registration', null], ['between_rounds', 'draft'], ['between_rounds', 'complete'], ['playing', 'playing'], ['completed', 'complete']]) {
    const screen = attendanceScreen(attendanceEvent(status, roundStatus), true); screen.render();
    const mayChange = status !== 'completed' && roundStatus !== 'playing';
    assert.equal(screen.html().includes('data-approve="pending"'), mayChange, `approve: ${status}/${roundStatus}`);
    assert.equal(screen.html().includes('data-restore="left"'), mayChange, `restore: ${status}/${roundStatus}`);
    assert.equal(screen.html().includes('data-withdraw="host"'), status !== 'completed', `withdraw: ${status}/${roundStatus}`);
    assert.match(screen.html(), /Late entrant/); assert.match(screen.html(), /Returning entrant/);
  }
});

function releasedTableFlow({ failLeave = false } = {}) {
  let current = { code: 'OLD111', seatId: 0, connectionId: 'old_connection', snapshot: { hostSeatId: 0, lifecycle: { status: 'lobby' }, turn: { gameStarted: false } } };
  const actions = [], bindings = new Map(); let title, html;
  const context = createContext({
    session: () => current, finishedTableTransition, roomScopes: new Map(), escape, button,
    request: async () => ({ linked: true, released: true, kind: 'tournament', id: 'event_one', assignmentId: null }),
    draw(nextTitle, nextHtml) { title = nextTitle; html = nextHtml; }, bind: (id, action) => bindings.set(id, action),
    adapter: {
      onCompetitionContext(value) { actions.push(`released:${value.released}`); },
      async leaveReplacedTable(code) { actions.push(`leave:${code}`); if (failLeave) throw new Error('The Table changed.'); current = { code: null }; },
      createTable(link) { actions.push(`create:${link.assignmentId}`); },
    },
    setPending(link) { actions.push(`pending:${link.assignmentId}`); }, close(next) { next(); }, scopeScreen() {},
  });
  const launch = runInContext(extract('  const sameSeat = ', '  const hasPendingTableBinding = ')
    + extract('  async function launchTable(', '  async function syncSetup(') + 'launchTable;', context);
  return { actions, bindings, launch: () => launch({ kind: 'tournament', id: 'event_one', name: 'Friday', assignmentId: 'assignment_one' }), title: () => title, html: () => html };
}

test('released unstarted host Table offers explicit departure before creating its replacement', async () => {
  const flow = releasedTableFlow(); await flow.launch();
  assert.equal(flow.title(), 'Create the replacement Table?');
  assert.match(flow.html(), /cannot start/); assert.match(flow.html(), /Leave replaced Table and continue/);
  assert.deepEqual(flow.actions, ['released:true']);
  await flow.bindings.get('#leaveReleasedContinue')();
  assert.deepEqual(flow.actions, ['released:true', 'leave:OLD111', 'pending:assignment_one', 'create:assignment_one']);
});

test('failed departure from a replaced Table never creates a replacement', async () => {
  const flow = releasedTableFlow({ failLeave: true }); await flow.launch();
  assert.equal(flow.title(), 'Create the replacement Table?');
  await assert.rejects(flow.bindings.get('#leaveReleasedContinue')(), /changed/);
  assert.deepEqual(flow.actions, ['released:true', 'leave:OLD111']);
});

function setupContext({ released = false } = {}) {
  const requests = [], published = [], parent = {};
  const element = () => ({ hidden: true, textContent: '', parentElement: parent });
  const context = createContext({
    enabled: true, syncing: null, observation: null, contextAttempt: null, authEpoch: 0, retrySetup: null,
    session: () => ({ code: 'OLD111', seatId: 0, connectionId: 'connection_one', snapshot: { lifecycle: { status: 'lobby' } } }),
    setupObservationKey: () => 'setup', contextObservationKey: () => 'context', clearTimeout() {},
    pending: null, pendingRevision: 0, guests: {}, roomScopes: new Map(), context: null,
    async request(path) {
      requests.push(path);
      if (path === 'tables/claim' && released) throw Object.assign(new Error('This Table was replaced.'), { code: 'EVENT_TABLE_RELEASED' });
      return { id: 'event_one', name: 'Friday', kind: 'tournament', linked: true, canAccess: true, released,
        seatLinked: path === 'tables/claim' };
    },
    adapter: { onCompetitionContext: value => published.push(value) }, rememberRoom() {},
    contextButton: element(), intermissionButton: element(), lobbyButton: element(), setupStatus: element(),
    document: { querySelector: () => parent },
  });
  const sync = runInContext(extract('  const accountAccess = ', '  async function request(')
    + extract('  async function syncSetup(', '  async function tableScreen(') + 'syncSetup;', context);
  return { requests, published, context, sync };
}

for (const completion of ['success', 'TABLE_ALREADY_LINKED']) test(`late setup ${completion} cannot retire a replacement pending group or overwrite its status`, async () => {
  const f = setupContext(), held = deferredRecovery();
  const original = { ...pendingCompetition, forRoomCode: 'OLD111' };
  const replacement = { ...original, id: 'pod_replacement', name: 'Replacement group' };
  f.context.pending = original;
  f.context.setPending = value => { f.context.pending = value; f.context.pendingRevision++; };
  f.context.request = async () => {
    await held.promise;
    if (completion !== 'success') throw Object.assign(new Error('An earlier link conflicts.'), { code: completion });
    return { id: original.id, kind: 'pod', linked: true, canAccess: true, seatLinked: true };
  };
  const operation = f.sync(true);
  f.context.setPending(replacement); f.context.setupStatus.textContent = 'Replacement group recovery';
  held.resolve(); await operation.catch(() => {});
  assert.equal(f.context.pending, replacement);
  assert.equal(f.context.setupStatus.textContent, 'Replacement group recovery');
  assert.equal(f.published.length, 0);
});

const recoverySession = () => ({ code: 'PLAY11', seatId: 0, connectionId: 'seat_connection',
  snapshot: { code: 'PLAY11', hostSeatId: 0, lifecycle: { status: 'lobby' }, turn: { gameStarted: false }, seats: [{ seatId: 0, claimed: true }] } });
const pendingCompetition = { kind: 'pod', id: 'pod_original', name: 'Original group', forRoomCode: 'PLAY11' };
const deferredRecovery = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const recoveryResponse = data => ({ ok: true, json: async () => data });

for (const entrant of [false, true]) test(`guest-to-account change respects a created Table's captured entrant=${entrant} binding`, async () => {
  const link = { ...pendingCompetition, kind: entrant ? 'tournament' : 'pod', forRoomCode: null };
  const f = privateViewerHarness({ accountAccess: { status: 'guest' }, currentSession: recoverySession(), pendingLink: link,
    guestAccess: entrant ? { [link.id]: { guestToken: 'original-entrant' } } : {}, tokenProvider: async () => 'new-account',
    responseFor: url => url.endsWith('/tables/bind') ? recoveryResponse({ ...link, linked: true, canAccess: true, seatLinked: true }) : null });
  await f.hub.init(); const creation = f.hub.captureTableCreation(); f.setAccess({ status: 'authorized' });
  if (entrant) {
    await f.hub.tableCreated('PLAY11', creation);
    const bind = f.requests.find(row => row.url.endsWith('/tables/bind'));
    assert.equal(bind.options.headers['x-event-token'], 'original-entrant'); assert.equal(bind.options.headers.authorization, undefined);
  } else {
    await assert.rejects(f.hub.tableCreated('PLAY11', creation), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
    assert.equal(f.requests.some(row => row.url.endsWith('/tables/bind')), false);
    assert.deepEqual(JSON.parse(f.stored.get('fivefold-arc:pending-competition')), link);
  }
});

test('explicit Start retains a flat-code conflict and retries the same group', async () => {
  const f = privateViewerHarness({ accountAccess: { status: 'authorized' }, currentSession: recoverySession(), pendingLink: pendingCompetition,
    tokenProvider: async () => 'same-account', responseFor: url => url.endsWith('/tables/bind')
      ? { ok: false, status: 409, json: async () => ({ code: 'TABLE_ALREADY_LINKED', message: 'Another group owns this Table.' }) } : null });
  await f.hub.init();
  await assert.rejects(f.hub.beforeStart(), { code: 'TABLE_ALREADY_LINKED' });
  await assert.rejects(f.hub.beforeStart(), { code: 'TABLE_ALREADY_LINKED' });
  assert.equal(f.requests.filter(row => row.url.endsWith('/tables/bind')).length, 2);
  assert.deepEqual(JSON.parse(f.stored.get('fivefold-arc:pending-competition')), pendingCompetition);
});

test('an optional pending seat blocks automatic claims until its exact retry, including after account change', async () => {
  const session = { ...recoverySession(), sessionEpoch: 1 }, lease = { status: 'authorized' };
  const association = { code: session.code, seatId: session.seatId, sessionEpoch: session.sessionEpoch };
  const f = privateViewerHarness({ accountAccess: lease, currentSession: session, getPendingSeatAssociation: () => association,
    tokenProvider: async () => 'authorized-owner',
    responseFor: url => url.includes('/tables/') ? recoveryResponse({ linked: true, canAccess: true, seatLinked: url.endsWith('/claim'), id: 'pod_member', kind: 'pod' }) : null });
  await f.hub.init(); f.hub.observeTable(session.snapshot); await f.settle();
  f.hub.authChanged(true, { restored: true }); await f.settle();
  assert.equal(f.requests.filter(row => row.url.endsWith('/tables/claim')).length, 0);
  const observations = f.requests.filter(row => row.url.includes('/tables/context?'));
  assert.ok(observations.length >= 2); assert.ok(observations.every(row => !row.options.headers.authorization));
  await f.hub.retrySeatAssociation(association, lease);
  assert.equal(f.requests.filter(row => row.url.endsWith('/tables/claim') && row.options.headers.authorization === 'Bearer authorized-owner').length, 1);
});

for (const result of ['matching', 'other group', 'other assignment', 'released', 'unlinked', 'seat not linked']) test(`group Start requires a matching bind and seat observation: ${result}`, async () => {
  const pending = { ...pendingCompetition, kind: 'tournament', id: 'event_group', assignmentId: 'assignment_one' };
  const expected = { kind: pending.kind, id: pending.id, assignmentId: pending.assignmentId, linked: true, canAccess: true, seatLinked: true };
  const context = { ...expected, ...({ 'other group': { id: 'event_other' }, 'other assignment': { assignmentId: 'assignment_other' },
    released: { released: true }, unlinked: { linked: false }, 'seat not linked': { seatLinked: false } }[result] || {}) };
  const f = privateViewerHarness({ accountAccess: { status: 'authorized' }, currentSession: recoverySession(), pendingLink: pending,
    tokenProvider: async () => 'authorized-owner', responseFor: url => url.endsWith('/tables/bind') ? recoveryResponse(context)
      : url.endsWith('/tables/claim') ? recoveryResponse({ linked: false }) : null });
  await f.hub.init();
  if (result === 'matching') {
    await f.hub.beforeStart(); assert.equal(f.stored.has('fivefold-arc:pending-competition'), false);
  } else {
    await assert.rejects(f.hub.beforeStart(), { code: 'TABLE_BINDING_UNCONFIRMED' });
    assert.deepEqual(JSON.parse(f.stored.get('fivefold-arc:pending-competition')), pending);
    assert.equal(f.requests.filter(row => row.url.endsWith('/tables/claim')).length, result === 'seat not linked' ? 1 : 0);
  }
});

for (const changed of ['seat', 'session', 'intent']) test(`a pending seat retry cannot claim after its ${changed} changes during token acquisition`, async () => {
  const session = { ...recoverySession(), sessionEpoch: 4 }, lease = { status: 'authorized' };
  let association = { code: session.code, seatId: session.seatId, sessionEpoch: session.sessionEpoch }, reads = 0;
  const entered = deferredRecovery(), held = deferredRecovery();
  const f = privateViewerHarness({ accountAccess: lease, currentSession: session, getPendingSeatAssociation: () => association,
    async tokenProvider() { if (++reads === 2) { entered.resolve(); await held.promise; } return 'current-owner'; },
    responseFor: url => url.includes('/tables/') ? recoveryResponse({ linked: true, canAccess: true, seatLinked: false, id: 'pod_member', kind: 'pod' }) : null });
  await f.hub.init();
  const retry = f.hub.retrySeatAssociation(association, lease); await entered.promise;
  if (changed === 'seat') session.seatId++; else if (changed === 'session') session.sessionEpoch++; else association = { ...association };
  held.resolve(); await retry;
  assert.equal(f.requests.some(row => row.url.endsWith('/tables/claim')), false);
});

for (const rejection of [false, true]) test(`a Table detail response for the old seat cannot publish to the next seat, rejection=${rejection}`, async () => {
  const session = { ...recoverySession(), sessionEpoch: 1 }, published = [], entered = deferredRecovery(), held = deferredRecovery();
  const f = privateViewerHarness({ accountAccess: { status: 'authorized' }, currentSession: session, tokenProvider: async () => 'owner',
    onCompetitionContext: (value, seat) => published.push({ value, seat }), async responseFor(url) {
      if (!url.includes('/tables/context?')) return;
      entered.resolve(); await held.promise; if (rejection) throw new Error('Old group error');
      return recoveryResponse({ linked: true, canAccess: true, seatLinked: true, id: 'pod_old', kind: 'pod', name: 'Old group' });
    } });
  await f.hub.init(); f.elements.get('#competitionContextButton').click(); await entered.promise;
  session.seatId = 1; session.sessionEpoch++; held.resolve(); await f.settle();
  assert.equal(published.length, 0); assert.doesNotMatch(f.content.innerHTML, /Old group/);
  assert.doesNotMatch(f.elements.get('#competitionStatus').textContent, /Old group/);
});

test('ordinary real hub Start never waits for unresolved personal recovery or background setup', async () => {
  const held = deferredRecovery(); let tokenCalls = 0;
  const f = privateViewerHarness({ accountAccess: { status: 'blocked' }, currentSession: recoverySession(),
    tokenProvider() { tokenCalls++; return held.promise; },
    responseFor: url => url.includes('/tables/context?') ? recoveryResponse({ linked: false, canAccess: false }) : null });
  await f.hub.init(); f.hub.observeTable(recoverySession().snapshot);
  let settled = false; void f.hub.beforeStart().then(() => { settled = true; }); await f.settle();
  assert.equal(settled, true, 'Ordinary Start must settle while personal recovery stays unresolved.');
  assert.equal(tokenCalls, 0);
  assert.equal(f.requests.some(row => row.url.endsWith('/tables/claim') || row.url.endsWith('/tables/bind')), false);
  const contextReads = f.requests.filter(row => row.url.includes('/tables/context?'));
  assert.ok(contextReads.length > 0, 'Background context may still use connection authority.');
  for (const row of contextReads) assert.equal(row.options.headers.authorization, undefined);
});

for (const status of ['blocked', 'authorized']) test(`explicit real hub Start cannot bypass a pending group while configuration and ${status} access are unresolved`, async () => {
  const held = deferredRecovery();
  const f = privateViewerHarness({ configPending: held.promise, accountAccess: { status, uid: 'A', sessionKey: {}, targetAccountId: 'acct_A', profileEpoch: 1 },
    currentSession: recoverySession(), pendingLink: pendingCompetition,
    tokenProvider() { assert.fail('Pending configuration must settle with a blocker before requesting a token.'); } });
  const initialization = f.hub.init(); await f.settle();
  try {
    await assert.rejects(f.hub.beforeStart(), { code: status === 'blocked' ? 'ACCOUNT_RECOVERY_BLOCKED' : 'COMPETITION_SETUP_UNAVAILABLE' });
    assert.deepEqual(JSON.parse(f.stored.get('fivefold-arc:pending-competition')), pendingCompetition);
    assert.equal(f.requests.some(row => row.url.includes('/tables/')), false);
    assert.equal(f.elements.get('#competitionSetupStatus').hidden, false);
  } finally { held.resolve(); await initialization; }
});

for (const entry of ['beforeStart', 'tableCreated']) test(`explicit real hub ${entry} blocks visibly without downgrading or losing its pending group`, async () => {
  let tokenCalls = 0;
  const f = privateViewerHarness({ accountAccess: { status: 'blocked' }, currentSession: recoverySession(), pendingLink: pendingCompetition,
    tokenProvider() { tokenCalls++; throw Object.assign(new Error('Recovery is blocked.'), { code: 'ACCOUNT_RECOVERY_BLOCKED' }); },
    responseFor: url => url.includes('/tables/') ? recoveryResponse({ linked: true, canAccess: true, seatLinked: true, kind: 'pod', id: pendingCompetition.id }) : null });
  await f.hub.init();
  await assert.rejects(f.hub[entry]('PLAY11'), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  assert.equal(tokenCalls, 0, 'A blocked snapshot must not launch a token request.');
  assert.deepEqual(JSON.parse(f.stored.get('fivefold-arc:pending-competition')), pendingCompetition);
  assert.equal(f.requests.some(row => row.url.includes('/tables/')), false);
  assert.equal(f.elements.get('#competitionSetupStatus').hidden, false);
  assert.match(f.elements.get('#competitionSetupStatus').textContent, /recovery|recover/i);
  f.setAccess({ status: 'authorized', uid: 'B', sessionKey: {}, targetAccountId: 'acct_B', profileEpoch: 1 });
  f.setTokenProvider(async () => 'paired_token');
  await f.hub[entry]('PLAY11');
  assert.equal(f.stored.has('fivefold-arc:pending-competition'), false);
  const binds = f.requests.filter(row => row.url.endsWith('/tables/bind'));
  assert.equal(binds.length, 1); assert.equal(JSON.parse(binds[0].options.body).id, pendingCompetition.id);
});

test('real hub private entry reports blocked recovery without requesting tokens or showing guest sign-in', async () => {
  let tokenCalls = 0;
  const f = privateViewerHarness({ accountAccess: { status: 'blocked' }, tokenProvider() { tokenCalls++; return null; } });
  await f.hub.init(); f.navigateToTournaments(() => { tokenCalls++; return null; }); await f.settle();
  assert.equal(tokenCalls, 0);
  assert.match(f.elements.get('#competitionStatus').textContent, /recovery|recover/i);
  assert.equal(f.requests.some(row => row.url.endsWith('/mine')), false);
  assert.doesNotMatch(f.content.innerHTML, /Sign in to create or join/);
});

test('real hub entrant capability binds independently of blocked account recovery', async () => {
  let tokenCalls = 0;
  const link = { ...pendingCompetition, kind: 'tournament', id: 'event_guest' };
  const f = privateViewerHarness({ accountAccess: { status: 'blocked' }, currentSession: recoverySession(), pendingLink: link,
    guestAccess: { event_guest: { id: 'event_guest', guestToken: 'entrant_capability' } },
    tokenProvider() { tokenCalls++; throw new Error('Guest entry must not ask for a personal token.'); },
    responseFor: url => url.includes('/tables/') ? recoveryResponse({ linked: true, canAccess: true, seatLinked: true, kind: 'tournament', id: 'event_guest' }) : null });
  await f.hub.init(); await f.hub.beforeStart();
  assert.equal(tokenCalls, 0);
  const bind = f.requests.find(row => row.url.endsWith('/tables/bind'));
  assert.equal(bind.options.headers['x-event-token'], 'entrant_capability');
  assert.equal(bind.options.headers.authorization, undefined);
  assert.equal(f.stored.has('fivefold-arc:pending-competition'), false);
});

for (const phase of ['token', 'fetch', 'json']) test(`real hub private ${phase} completion cannot publish after its exact access lease changes`, async () => {
  const held = deferredRecovery(), lease = { status: 'authorized', uid: 'A', sessionKey: {}, targetAccountId: 'acct_A', profileEpoch: 1 };
  const privateMine = { pods: [], tournaments: [{ id: 'event_private', name: 'PRIVATE A NAME' }] };
  const f = privateViewerHarness({ accountAccess: lease,
    responseFor: async url => {
      if (!url.endsWith('/mine')) return null;
      if (phase === 'fetch') await held.promise;
      return { ok: true, json: async () => { if (phase === 'json') await held.promise; return privateMine; } };
    } });
  await f.hub.init();
  f.navigateToTournaments(async () => { if (phase === 'token') await held.promise; return 'token_A'; });
  await f.settle();
  f.setAccess({ status: 'authorized', uid: 'B', sessionKey: {}, targetAccountId: 'acct_B', profileEpoch: 2 });
  held.resolve(); await f.settle();
  assert.doesNotMatch(f.content.innerHTML, /PRIVATE A NAME/);
  if (phase === 'token') assert.equal(f.requests.some(row => row.url.endsWith('/mine')), false);
});

test('real hub refuses an authorized lease whose token acquisition returns no token', async () => {
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', uid: 'A', sessionKey: {}, targetAccountId: 'acct_A', profileEpoch: 1 } });
  await f.hub.init(); f.navigateToTournaments(async () => null); await f.settle();
  assert.match(f.elements.get('#competitionStatus').textContent, /recovery|recover/i);
  assert.equal(f.requests.some(row => row.url.endsWith('/mine')), false);
});

for (const result of ['authorized', 'blocked', 'guest', 'closed']) test('Pod invite waits for initial account discovery · ' + result, async () => {
  const ready = deferredRecovery();
  const f = privateViewerHarness({ hash: '#invite=pod.fixture.secret', accountAccess: { status: 'blocked' },
    waitForInitialAccount: () => ready.promise, tokenProvider: async () => 'token_A',
    responseFor: url => url.endsWith('/invite-preview') ? recoveryResponse({ kind: 'pod', id: 'pod_fixture', name: 'Friday', inviter: 'Host' }) : null });
  const opening = f.hub.init();
  await f.settle();
  assert.ok(f.requests.some(row => row.url.endsWith('/invite-preview')));
  assert.doesNotMatch(f.content.innerHTML, /Account recovery needs attention|Sign in to join|Accept and join/);
  if (result === 'closed') f.elements.get('#competitionClose').click();
  f.setAccess({ status: result === 'closed' ? 'authorized' : result, uid: 'A', sessionKey: {}, targetAccountId: 'acct_A', profileEpoch: 1 });
  ready.resolve();
  await opening;
  if (result === 'closed') assert.doesNotMatch(f.content.innerHTML, /Accept and join/);
  else assert.match(f.content.innerHTML, result === 'authorized' ? /Accept and join/ : result === 'guest' ? /Sign in to join/ : /Account recovery needs attention/);
  assert.equal(f.requests.some(row => row.url.endsWith('/join')), false);
});

test('real hub tournament preview requires an explicit guest choice while account recovery is blocked', async () => {
  let tokenCalls = 0;
  const f = privateViewerHarness({ hash: '#invite=tournament.fixture.secret', accountAccess: { status: 'blocked' },
    waitForInitialAccount() { assert.fail('Guest tournament entry must not wait for Pod recovery.'); },
    tokenProvider() { tokenCalls++; throw new Error('Guest choice must bypass personal recovery.'); },
    responseFor: url => url.endsWith('/invite-preview') ? recoveryResponse({ kind: 'tournament', id: 'event_guest', name: 'Friday', inviter: 'Host' })
      : url.endsWith('/join') ? recoveryResponse({ id: 'event_guest', name: 'Friday', guestToken: 'entrant_capability' })
        : url.endsWith('/tournaments/event_guest') ? recoveryResponse({ id: 'event_guest', name: 'Friday', rounds: [], members: [{ id: 'guest_one', name: 'Guest', participating: true, status: 'active', kind: 'guest' }],
          me: 'guest_one', settings: { rounds: 1, preferredSize: 4, priority: 'new_opponents' } }) : null });
  await f.hub.init();
  assert.match(f.content.innerHTML, /Account recovery needs attention/);
  const form = f.content.querySelector('#hubJoinForm'); assert.ok(form);
  form.fields = { displayName: 'Explicit guest', entry: '' };
  form.listeners.get('submit')({ preventDefault() {}, currentTarget: form }); await f.settle();
  assert.equal(f.requests.some(row => row.url.endsWith('/join')), false);
  form.fields.entry = 'guest';
  form.listeners.get('submit')({ preventDefault() {}, currentTarget: form }); await f.settle();
  assert.equal(tokenCalls, 0);
  const join = f.requests.find(row => row.url.endsWith('/join')); assert.ok(join);
  assert.equal(join.options.headers.authorization, undefined);
  assert.equal(JSON.parse(f.stored.get('fivefold-arc:event-access')).event_guest.guestToken, 'entrant_capability');
});

test('actual setup reload of a replaced Table skips seat claim and publishes its tournament route and warning', async () => {
  const f = setupContext({ released: true }); await f.sync(true);
  assert.deepEqual(f.requests, ['tables/context?code=OLD111']);
  assert.equal(f.published.length, 1); assert.equal(f.published[0].released, true);
  assert.equal(f.context.lobbyButton.hidden, false); assert.equal(f.context.lobbyButton.textContent, 'Open tournament');
  assert.equal(f.context.setupStatus.hidden, false); assert.match(f.context.setupStatus.textContent, /Table was replaced/);
  assert.doesNotMatch(f.context.setupStatus.textContent, /needs attention/);
});

test('actual setup still links an unclaimed seat in an active tournament Table', async () => {
  const f = setupContext(); await f.sync(true);
  assert.deepEqual(f.requests, ['tables/context?code=OLD111', 'tables/claim']);
  assert.equal(f.published.length, 1); assert.equal(f.published[0].seatLinked, true);
});

test('actual replaced Table screen keeps tournament navigation and hides guest seat-link controls', async () => {
  let html;
  const context = createContext({
    session: () => ({ code: 'OLD111', seatId: 0, snapshot: { hostSeatId: 0, turn: { gameStarted: false } } }),
    roomScopes: new Map(), context: null,
    request: async () => ({ id: 'event_one', name: 'Friday', kind: 'tournament', linked: true, released: true, canAccess: true,
      roster: [{ seatId: 0, name: 'Guest', kind: 'guest' }], assignedGuests: [{ id: 'entrant_guest', name: 'Guest' }] }),
    adapter: { onCompetitionContext() {} }, draw(title, value) { html = value; }, escape, button, bind() {}, submit() {},
  });
  const screen = runInContext(extract('  const sameSeat = ', '  const hasPendingTableBinding = ')
    + extract('  async function tableScreen(', "  backButton.addEventListener(") + 'tableScreen;', context);
  await screen();
  assert.match(html, /id="openTableScope"/); assert.match(html, /cannot start a game/);
  assert.doesNotMatch(html, /id="attestEventGuest"/);
});


const conversationPod = (id = 'pod_conversation') => ({ id, name: 'Friday Pod', kind: 'pod', me: 'member_alice', role: 'member', pendingGames: 0,
  members: [{ id: 'member_alice', name: 'Alice', status: 'active', provisional: true, ratedGames: 0, gamesPlayed: 0, wins: 0, rating: 1000 }] });

for (const departure of ['close', 'cancel', 'pagehide', 'account']) test(`private Home keeps its owner while hidden, then retires on ${departure}`, async () => {
  let owned, closes = 0;
  const f = privateViewerHarness({ currentSession: { code: null }, tokenProvider: async () => 'fixture',
    accountAccess: { status: 'authorized', targetAccountId: 'acct_alice' },
    mountPrivateChallenges: options => { owned = options; return { close() { closes++; }, back: () => true }; } });
  f.hub.openPrivateChallenges(); await f.settle();
  const root = owned.root;
  f.hidden(true); assert.equal(closes, 0); assert.equal(owned.isForeground(), true);
  f.hidden(false); assert.equal(owned.root, root); assert.equal(owned.isForeground(), true);
  f.hidden(true);
  if (departure === 'close') f.elements.get('#competitionClose').click();
  if (departure === 'cancel') f.elements.get('#competitionDialog').listeners.get('cancel')();
  if (departure === 'pagehide') f.pagehide();
  if (departure === 'account') f.hub.authChanged(false);
  await f.settle(); assert.equal(closes, 1); assert.equal(owned.isForeground(), false);
});

test('only an active private Discussions child keeps hub ownership while hidden', async () => {
  let owned, active = true, closes = 0;
  const f = await conversationHub({ flag: true, feedFlag: true,
    mount: () => assert.fail('Legacy Messages'), feedMount: () => assert.fail('Legacy Feed'),
    discussionsMount: options => { owned = options; return { close() { closes++; }, hasPrivateChallenge: () => active }; } });
  f.content.querySelector('#podConversation').click(); await f.settle();
  f.hidden(true); assert.equal(closes, 0); assert.equal(owned.isForeground(), true);
  f.hidden(false); assert.equal(closes, 0);
  f.hidden(true); f.hub.authChanged(false); await f.settle();
  assert.equal(closes, 1); assert.equal(owned.isForeground(), false);
  f.hidden(false); await f.openPod(); f.content.querySelector('#podConversation').click(); await f.settle();
  active = false; f.hidden(true); assert.equal(closes, 2); assert.equal(owned.isForeground(), false);
});

test('Venue event links only appear in signed-in My Pods with their literal capability', async () => {
  const lease = { status: 'authorized', targetAccountId: 'acct_alice' };
  for (const [flag, access, expected] of [[undefined, lease, false], ['true', lease, false], [true, { status: 'guest' }, false], [true, lease, true]]) {
    const f = privateViewerHarness({ accountAccess: access, tokenProvider: async () => 'fixture',
      responseFor: url => url.endsWith('/config') ? recoveryResponse({ enabled: true, storeReferencesEnabled: flag })
        : url.endsWith('/mine') ? recoveryResponse({ pods: [], tournaments: [] }) : null });
    await f.hub.init(); f.elements.get('#myPodsButton').click(); await f.settle();
    assert.equal(Boolean(f.content.querySelector('#hubVenueEventLinks')), expected);
    assert.equal(f.requests.some(call => call.url === '/api/community/store-references'), false);
  }
});

test('Community Updates can load current Pod memberships without first opening My Pods and rejects late account changes', async () => {
  const accountAccess = { status: 'authorized', targetAccountId: 'acct_alice' };
  const held = Promise.withResolvers();
  let reads = 0, mounted;
  const f = privateViewerHarness({ accountAccess, tokenProvider: async () => 'fixture', currentSession: { code: null },
    mountCommunityUpdates(options) { mounted = options; return { close() {} }; },
    responseFor(url) {
      if (url.endsWith('/config')) return recoveryResponse({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communityUpdatesEnabled: true });
      if (url === '/api/community/feed') return recoveryResponse({ targetAccountId: accountAccess.targetAccountId, data: { entries: [] } });
      assert.equal(url, '/api/competitions/mine');
      reads++;
      if (reads === 1) return recoveryResponse({ pods: [conversationPod()] });
      if (reads === 2) return recoveryResponse({ pods: [conversationPod(), conversationPod()] });
      return held.promise;
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  f.content.querySelector('#feedInbox').click(); await f.settle();
  assert.equal(reads, 0);
  assert.equal(mounted.podNames.size, 0);
  const names = await mounted.loadPodNames();
  assert.equal(names.size, 1);
  assert.equal(names.get('pod_conversation'), 'Friday Pod');
  await assert.rejects(mounted.loadPodNames());
  const pending = mounted.loadPodNames(); await f.settle();
  f.setAccess({ status: 'authorized', targetAccountId: 'acct_other' });
  held.resolve(recoveryResponse({ pods: [conversationPod()] }));
  await assert.rejects(pending);
  await assert.rejects(mounted.loadPodNames());
  assert.equal(reads, 3);
});

for (const flag of [undefined, false, true, 'true']) test(`actual Updates entry requires literal capability ${String(flag)} and retires with its screen`, async () => {
  const lease = { status: 'authorized', targetAccountId: 'acct_alice' }, mounts = [];
  const f = privateViewerHarness({ accountAccess: lease, tokenProvider: async () => 'fixture', currentSession: { code: null },
    mountCommunityUpdates: options => { const owned = { ...options, closes: 0, child: false }; mounts.push(owned); return { close() { owned.closes++; }, back() { return owned.child; } }; },
    responseFor: async url => url === '/api/competitions/config' ? recoveryResponse({ enabled: true, communityUpdatesEnabled: flag })
      : url === '/api/competitions/mine' ? recoveryResponse({ pods: [], tournaments: [] }) : null });
  await f.hub.init(); f.elements.get('#myPodsButton').click(); await f.settle();
  assert.equal(Boolean(f.content.querySelector('#hubUpdates')), flag === true);
  if (flag !== true) return;
  f.content.querySelector('#hubUpdates').click(); await f.settle();
  assert.equal(mounts.length, 1); assert.equal(f.elements.get('#competitionTitle').textContent, 'Updates');
  assert.equal(mounts[0].isForeground(), true);
  mounts[0].child = true; f.elements.get('#competitionBack').click(); await f.settle(); assert.equal(mounts[0].closes, 0); mounts[0].child = false;
  f.hidden(true); assert.equal(mounts[0].closes, 1); assert.equal(mounts[0].isForeground(), false);
  f.hidden(false); f.elements.get('#competitionBack').click(); await f.settle();
  f.content.querySelector('#hubUpdates').click(); await f.settle(); assert.equal(mounts.length, 2);
  mounts[0].onUnavailable(); assert.equal(mounts[1].closes, 0);
  f.elements.get('#competitionClose').click(); assert.equal(mounts[1].closes, 1);
});
async function conversationHub({ flag, mount, responseFor, seat = { code: null }, feedFlag, feedMount, discussionsMount } = {}) {
  const pods = [conversationPod(), conversationPod('pod_other')], lease = { status: 'authorized', uid: 'alice', targetAccountId: 'acct_alice', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const f = privateViewerHarness({ accountAccess: lease, tokenProvider: async () => 'account-token', currentSession: seat, mountPodConversation: mount, mountPodFeed: feedMount, mountPodDiscussions: discussionsMount,
    responseFor: async (url, options) => {
      const result = await responseFor?.(url, options); if (result) return result;
      if (url === '/api/competitions/config') return recoveryResponse({ enabled: true, ...(flag === undefined ? {} : { podConversationEnabled: flag }), ...(feedFlag === undefined ? {} : { podFeedEnabled: feedFlag }) });
      if (url === '/api/competitions/mine') return recoveryResponse({ pods, tournaments: [] });
      const pod = pods.find(pod => url === `/api/competitions/pod/${pod.id}`); return pod ? recoveryResponse(pod) : null;
    } });
  await f.hub.init(); f.lease = lease;
  f.openPod = async (index = 0) => { f.elements.get('#myPodsButton').click(); await f.settle();
    const node = f.content.querySelectorAll('[data-open]')[index]; assert.ok(node); node.click(); await f.settle(); };
  await f.openPod(); return f;
}

for (const flag of [undefined, false, true, 'true']) {
  for (const callback of [false, true]) {
    test(`actual Pod conversation entry requires literal config flag=${JSON.stringify(flag)} and callback=${callback}`, async () => {
      let mounted = 0; const f = await conversationHub({ flag, mount: callback ? () => { mounted++; return { close() {} }; } : undefined });
      assert.equal(Boolean(f.content.querySelector('#podConversation')), flag === true && callback);
      assert.ok(f.content.querySelector('#podPlay')); assert.ok(f.content.querySelector('#podHistory'));
      assert.equal(f.requests.filter(row => row.url === '/api/competitions/config').length, 1);
      assert.equal(mounted, 0); assert.equal(f.requests.some(row => row.url.includes('/conversation')), false);
      f.content.querySelector('#podPlay').click(); await f.settle();
      assert.ok(f.content.querySelector('#podCreateTable')); assert.ok(f.content.querySelector('#podJoinTable'));
      assert.equal(mounted, 0); assert.equal(f.requests.some(row => row.url.includes('/conversation')), false);
    });
  }
}

test('actual Pod conversation uses only its mount callback despite an active gameplay seat and restores existing hub Back', async () => {
  const mounts = []; const f = await conversationHub({ flag: true, seat: recoverySession(), mount: args => { const entry = { ...args, closes: 0 }; mounts.push(entry); return { close() { entry.closes++; } }; } });
  f.content.querySelector('#podConversation').click(); await f.settle();
  assert.equal(mounts.length, 1); assert.equal(mounts[0].root, f.content.querySelector('#podConversationSurface')); assert.equal(mounts[0].podId, 'pod_conversation');
  assert.equal(f.requests.some(row => row.url.includes('tables/context')), false); assert.equal(f.requests.some(row => row.url.includes('/conversation')), false);
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Friday Pod'); assert.equal(f.elements.get('#competitionBack').hidden, false);
  mounts[0].onBack(); await f.settle(); assert.equal(mounts[0].closes, 1); assert.ok(f.content.querySelector('#podPlay'));
  assert.equal(f.elements.get('#competitionBack').hidden, false);
  f.content.querySelector('#podConversation').click(); await f.settle(); assert.equal(mounts.length, 2);
  mounts[1].onBack(); await f.settle(); assert.equal(mounts[1].closes, 1); assert.ok(f.content.querySelector('#podPlay'));
});

for (const departure of ['close', 'cancel', 'hidden', 'pagehide', 'account', 'Pod switch']) {
  test(`actual Pod conversation closes its exact mount on ${departure} and ignores its stale Back callback`, async () => {
    const mounts = []; const f = await conversationHub({ flag: true, mount: args => { const entry = { ...args, closes: 0 }; mounts.push(entry); return { close() { entry.closes++; } }; } });
    f.content.querySelector('#podConversation').click(); await f.settle();
    if (departure === 'close') f.elements.get('#competitionClose').click();
    if (departure === 'cancel') f.elements.get('#competitionDialog').listeners.get('cancel')();
    if (departure === 'hidden') f.hidden(true);
    if (departure === 'pagehide') f.pagehide();
    if (departure === 'account') f.hub.authChanged(false);
    if (departure === 'Pod switch') { await f.openPod(1); f.content.querySelector('#podConversation').click(); await f.settle(); }
    await f.settle(); assert.equal(mounts[0].closes, 1);
    const requests = f.requests.length; mounts[0].onBack(); await f.settle(); assert.equal(f.requests.length, requests);
    if (departure === 'Pod switch') { assert.equal(mounts[1].podId, 'pod_other'); assert.equal(mounts[1].closes, 0); }
    f.elements.get('#competitionClose').click();
  });
}

for (const [kind, adapter] of [
  ['nearby-player-report', 'mountNearbyPlayerReport'],
  ['nearby-pod-report', 'mountNearbyPodReport'],
]) test(kind + ' guards Close and native cancel until the pending decision settles', async () => {
  let canClose = false, checks = 0, closes = 0, isCurrent;
  const f = privateViewerHarness({
    accountAccess: { status: 'authorized', targetAccountId: 'acct_reviewer' },
    tokenProvider: async () => 'fixture',
    [adapter](options) {
      isCurrent = options.isCurrent;
      return { canClose() { checks++; return canClose; }, close() { closes++; } };
    },
  });
  await f.hub.init();
  f.hub.openNearbyReport({ kind, reportId: 'fixture_report' });
  await f.settle();
  const dialog = f.elements.get('#competitionDialog');
  assert.equal(dialog.open, true);
  assert.equal(isCurrent(), true);
  f.elements.get('#competitionClose').click();
  assert.equal(checks, 1);
  assert.equal(dialog.open, true);
  assert.equal(dialog.cancel().defaultPrevented, true);
  assert.equal(checks, 2);
  assert.equal(closes, 0);
  assert.equal(isCurrent(), true);

  canClose = true;
  assert.equal(dialog.cancel().defaultPrevented, false);
  assert.equal(dialog.open, false);
  assert.equal(checks, 3);
  assert.equal(closes, 1);
  assert.equal(isCurrent(), false);
});

test('actual Pod conversation synchronous Back during mount closes only the stale returned controller', async () => {
  let closes = 0; const f = await conversationHub({ flag: true, mount: args => { args.onBack(); return { close() { closes++; } }; } });
  f.content.querySelector('#podConversation').click(); await f.settle();
  assert.equal(closes, 1); assert.ok(f.content.querySelector('#podPlay'));
  f.elements.get('#competitionClose').click(); assert.equal(closes, 1);
});

test('actual Pod conversation callback Back cannot reopen its Pod after a newer mount takes ownership', async () => {
  const mounts = [], gate = deferredRecovery(); let hold = false;
  const f = await conversationHub({ flag: true, mount: args => { const entry = { ...args, closes: 0 }; mounts.push(entry); return { close() { entry.closes++; } }; },
    responseFor: async url => { if (hold && url === '/api/competitions/pod/pod_conversation') { await gate.promise; return recoveryResponse(conversationPod()); } return null; } });
  f.content.querySelector('#podConversation').click(); await f.settle(); hold = true;
  mounts[0].onBack(); await f.settle(); await f.openPod(1); f.content.querySelector('#podConversation').click(); await f.settle();
  gate.resolve(); await f.settle(); assert.equal(mounts[1].closes, 0); assert.equal(mounts[1].podId, 'pod_other');
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Friday Pod'); assert.equal(f.elements.get('#competitionBack').hidden, false);
  f.elements.get('#competitionClose').click(); assert.equal(mounts[1].closes, 1);
});


// The existing hub harness models native nodes here only for the injected view.
function conversationDOM(root, document) {
  class Node {
    constructor(tag) { this.tagName = tag.toUpperCase(); this.ownerDocument = document; this.children = []; this.attributes = new Map(); this.listeners = new Map(); this.dataset = {}; this.value = ''; this.hidden = false; this.disabled = false; this._text = ''; }
    set textContent(value) { this._text = String(value); this.replaceChildren(); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    append(...children) { for (const child of children) { child.remove(); child.parentNode = this; this.children.push(child); } }
    insertBefore(child, reference) {
      if (child === reference) return child;
      if (reference === null) { this.append(child); return child; }
      if (reference.parentNode !== this) throw new Error('Reference must be a child of this node.');
      child.remove(); this.children.splice(this.children.indexOf(reference), 0, child); child.parentNode = this;
      return child;
    }
    replaceChildren(...children) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...children); }
    remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null; }
    contains(child) { return child === this || this.children.some(node => node.contains(child)); }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    removeAttribute(name) { this.attributes.delete(name); }
    addEventListener(type, listener) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(listener); }
    click() { if (!this.disabled && !this.hidden) for (const listener of this.listeners.get('click') ?? []) listener({ currentTarget: this }); }
    focus() { document.activeElement = this; }
    scrollIntoView() {}
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  }
  document.createElement = tag => new Node(tag);
  root.ownerDocument = document; root.children = []; root.append = Node.prototype.append;
  const descendants = node => (node.children ?? []).flatMap(child => [child, ...descendants(child)]);
  return { descendants: () => descendants(root) };
}

for (const outcome of ['allowed', 'revoked', 'signed out', 'no draft']) test('Pod hub restores a private draft only after authorization · ' + outcome, async t => {
  let f, tree, mounted, respond;
  const calls = [], success = { targetAccountId: 'acct_alice', data: { podId: 'pod_conversation', entries: [], nextCursor: null } };
  const client = createPodDiscussionsRequest({
    getAccountAccess: () => f.lease, isAccountAccessCurrent: lease => lease === f.lease,
    getAccountToken: async () => 'fixture', fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (url.endsWith('/open')) return Response.json(success);
      if (url.endsWith('/history')) return new Promise(resolve => { respond = resolve; });
      throw new Error('Unexpected write');
    },
  });
  t.after(() => mounted?.close());
  f = await conversationHub({ flag: true, feedFlag: true, mount() {}, feedMount() {}, discussionsMount(args) {
    tree = conversationDOM(args.root, f.document);
    const handle = client.open(args.podId, { limit: 1, firstReadable: true });
    mounted = mountPodGroupView({ ...args, handle: { ...handle, subscribe: undefined }, discussions: true });
    return mounted;
  } });
  const title = f.elements.get('#competitionTitle');
  f.content.querySelector('#podConversation').click(); await f.settle(); await mounted.ready;
  tree.descendants().find(el => el.tagName === 'BUTTON' && el.textContent === 'Share a post').click();
  const editor = () => tree.descendants().find(el => el.tagName === 'TEXTAREA');
  const input = editor();
  if (outcome !== 'no draft') input.value = 'Unsent only';
  input.setSelectionRange(2, 4);
  f.hidden(true); assert.equal(editor(), undefined);
  if (outcome === 'no draft') {
    assert.equal(title.textContent, 'Conversation closed'); assert.equal(calls.length, 1); return;
  }
  assert.equal(title.textContent, 'Discussions');
  f.hidden(false); await f.settle();
  assert.equal(editor(), undefined); assert.equal(calls.length, 2);
  assert.equal(calls[1].url, '/api/competitions/pods/pod_conversation/discussions/history');
  assert.equal(calls[1].options.cache, 'no-store');
  assert.deepEqual(JSON.parse(calls[1].options.body), { targetAccountId: 'acct_alice', limit: 1 });
  if (outcome === 'signed out') f.hub.authChanged(false);
  respond(outcome === 'revoked' ? Response.json({ error: { code: 'COMPETITION_ACCESS', message: 'Denied' } }, { status: 403 }) : Response.json(success));
  await f.settle();
  assert.equal(calls.length, 2);
  if (outcome === 'allowed') {
    assert.equal(title.textContent, 'Friday Pod'); assert.equal(editor(), input); assert.equal(input.value, 'Unsent only');
    assert.equal(f.document.activeElement, input); assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 4]);
    f.pagehide();
  }
  assert.equal(editor(), undefined); assert.equal(input.value, '');
});

test('actual Pod hub callback mounts the real message view with the captured client and returns through header Back', async t => {
  let f, rendered, handle, tree; const requests = [];
  t.after(() => handle?.close());
  const client = createPodGroupRequest({ getAccountAccess: () => f.lease, isAccountAccessCurrent: lease => lease === f.lease,
    getAccountToken: async lease => { assert.equal(lease, f.lease); return 'captured-token'; }, fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/events')) {
        const body = new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"ready"}\n\n'));
          options.signal.addEventListener('abort', () => controller.close(), { once: true });
        } });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      }
      return { status: 200, ok: true, text: async () => JSON.stringify({ targetAccountId: 'acct_alice', data: { podId: 'pod_conversation', nextCursor: null,
        entries: [{ id: 'message_' + 'a'.repeat(64), kind: 'message', isMine: false, createdAt: 1000, updatedAt: 1000, revision: 1,
          content: { text: 'Actual mounted conversation' }, author: { label: 'Bob' }, actions: { edit: false, cancel: false, remove: false } }] } }) };
    } });
  f = await conversationHub({ flag: true, mount: args => {
    tree = conversationDOM(args.root, f.document); handle = client.open(args.podId, { latest: true, limit: 1 });
    rendered = mountPodGroupView({ ...args, handle });
    return rendered;
  } });
  f.content.querySelector('#podConversation').click(); await f.settle(); await rendered.ready;
  assert.equal(handle.isCurrent(), true);
  assert.deepEqual(requests.map(call => call.url), ['/api/competitions/pods/pod_conversation/conversation/open',
    '/api/competitions/pods/pod_conversation/conversation/events']);
  assert.equal(requests[1].options.signal.aborted, false);
  assert.deepEqual(JSON.parse(requests[0].options.body), { latest: true, limit: 1 });
  assert.equal(requests[0].options.headers.authorization, 'Bearer captured-token');
  const nodes = tree.descendants(); assert.ok(nodes.some(node => node.tagName === 'P' && node.textContent === 'Actual mounted conversation'));
  assert.equal(nodes.filter(node => node.tagName === 'H3' && node.textContent === 'Messages').length, 1);
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Friday Pod'); assert.equal(f.elements.get('#competitionBack').hidden, false);
  assert.equal(nodes.filter(node => node.tagName === 'FORM').length, 2);
  assert.equal(nodes.some(node => node.tagName === 'BUTTON' && node.textContent === 'Back'), false);
  f.elements.get('#competitionBack').click(); await f.settle();
  assert.equal(handle.isCurrent(), false); assert.equal(requests[1].options.signal.aborted, true); assert.ok(f.content.querySelector('#podPlay'));
  assert.equal(f.elements.get('#competitionBack').hidden, false); assert.equal(requests.length, 2);
});

for (const result of [null, {}, 'async-controller']) test(`actual Pod conversation malformed mount ${String(result)} leaves a safe way back`, async () => {
  let staleBack, partialRoot; const f = await conversationHub({ flag: true, mount: args => { staleBack = args.onBack; partialRoot = args.root; args.root.innerHTML = '<p>PRIVATE_PARTIAL_MOUNT</p>'; if (result === 'async-controller') throw new Error('PRIVATE_MOUNT_ERROR'); return result; } });
  f.content.querySelector('#podConversation').click(); await f.settle();
  assert.match(f.elements.get('#competitionStatus').textContent, /could not open/i); assert.doesNotMatch(f.elements.get('#competitionStatus').textContent, /PRIVATE/);
  assert.equal(f.elements.get('#competitionBack').hidden, false); assert.equal(f.elements.get('#competitionTitle').textContent, 'Conversation closed');
  assert.doesNotMatch(f.content.innerHTML, /PRIVATE/); assert.equal(partialRoot.innerHTML, ''); const requests = f.requests.length;
  staleBack(); await f.settle(); assert.equal(f.requests.length, requests);
  f.elements.get('#competitionBack').click(); await f.settle(); assert.ok(f.content.querySelector('#podPlay'));
});


for (const interruption of ['pagehide', 'restored auth']) test(`actual Pod conversation provisional owner retires during synchronous mount ${interruption}`, async () => {
  let f, closes = 0, staleBack;
  f = await conversationHub({ flag: true, mount: args => {
    staleBack = args.onBack; args.root.innerHTML = '<p>PRIVATE_BEFORE_INTERRUPTION</p>';
    if (interruption === 'pagehide') f.pagehide(); else f.hub.authChanged(true, { restored: true });
    args.root.innerHTML = '<p>PRIVATE_AFTER_INTERRUPTION</p>';
    return { close() { closes++; } };
  } });
  f.content.querySelector('#podConversation').click(); await f.settle();
  assert.equal(closes, 1); assert.doesNotMatch(f.content.innerHTML, /PRIVATE/);
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Conversation closed'); assert.equal(f.elements.get('#competitionBack').hidden, false);
  const requests = f.requests.length; staleBack(); await f.settle(); assert.equal(f.requests.length, requests);
  f.elements.get('#competitionBack').click(); await f.settle(); assert.ok(f.content.querySelector('#podPlay')); assert.equal(closes, 1);
});


test('actual Pod hub superseded header Back releases its control after another Pod navigation wins', async () => {
  const gate = deferredRecovery(); let armed = false, mineReads = 0;
  const f = await conversationHub({ flag: true, mount: () => ({ close() {} }), responseFor: async url => {
    if (armed && url === '/api/competitions/mine' && ++mineReads === 1) await gate.promise;
    return null;
  } });
  const back = f.elements.get('#competitionBack'); armed = true; back.click(); await f.settle(); assert.equal(back.disabled, true);
  await f.openPod(1); gate.resolve(); await f.settle();
  assert.equal(back.disabled, false); assert.ok(f.content.querySelector('#podPlay'));
  back.click(); await f.settle(); assert.equal(f.content.querySelectorAll('[data-open]').length, 2);
});

test('actual Pod conversation failed old mount cannot overwrite a reentrant private viewer screen', async () => {
  let f, opening;
  f = await conversationHub({ flag: true, mount: () => { opening = f.hub.openSpectator({ eventId: 'event_one', viewerToken: 'viewer_secret' }); throw new Error('PRIVATE_OLD_MOUNT'); } });
  f.content.querySelector('#podConversation').click(); await f.settle(); await opening;
  assert.match(f.content.innerHTML, /Private event board/); assert.doesNotMatch(f.elements.get('#competitionStatus').textContent, /Conversation could not open/);
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Private Friday'); f.elements.get('#competitionClose').click();
});


for (const failure of [403, 503]) test(`actual Pod hub real captured open failure ${failure} restores safe navigation without another read`, async () => {
  let f, rendered, args, handle; const requests = [];
  const client = createPodGroupRequest({ getAccountAccess: () => f.lease, isAccountAccessCurrent: lease => lease === f.lease,
    getAccountToken: async () => 'captured-token', fetchImpl: async (url, options) => {
      requests.push({ url, options }); return { status: failure, ok: false, text: async () => JSON.stringify({ error: {
        code: failure === 403 ? 'COMPETITION_ACCESS' : 'GROUP_SERVICE_UNAVAILABLE', message: 'PRIVATE_INITIAL_OPEN_FAILURE' } }) };
    } });
  f = await conversationHub({ flag: true, mount: captured => {
    args = captured; conversationDOM(args.root, f.document); handle = client.open(args.podId);
    rendered = mountPodGroupView({ ...args, handle }); return rendered;
  } });
  const before = f.requests.length; f.content.querySelector('#podConversation').click(); await f.settle(); await rendered.ready;
  assert.equal(handle.isCurrent(), false); assert.equal(requests.length, 1); assert.equal(f.requests.length, before);
  assert.equal(f.elements.get('#competitionTitle').textContent, 'Conversation closed'); assert.equal(f.elements.get('#competitionBack').hidden, false);
  assert.match(f.elements.get('#competitionStatus').textContent, /unavailable|closed/i); assert.doesNotMatch(f.elements.get('#competitionStatus').textContent, /PRIVATE/);
  await f.openPod(1); const title = f.elements.get('#competitionTitle').textContent, status = f.elements.get('#competitionStatus').textContent;
  args.onUnavailable(); await f.settle(); assert.equal(f.elements.get('#competitionTitle').textContent, title); assert.equal(f.elements.get('#competitionStatus').textContent, status);
  assert.ok(f.content.querySelector('#podPlay')); assert.equal(requests.length, 1);
});

test('actual Pod hub handles synchronous invalid view setup once and leaves its own Back usable', async () => {
  let f, rendered, signals = 0, closes = 0;
  f = await conversationHub({ flag: true, mount: args => {
    conversationDOM(args.root, f.document);
    rendered = mountPodGroupView({ ...args, onUnavailable: () => { signals++; args.onUnavailable(); }, handle: {
      isCurrent: () => false, close() { closes++; }, opened: Promise.resolve({ data: { entries: [], nextCursor: null } }) } });
    return rendered;
  } });
  f.content.querySelector('#podConversation').click(); await f.settle(); await rendered.ready;
  assert.equal(signals, 1); assert.equal(closes, 1); assert.equal(f.elements.get('#competitionTitle').textContent, 'Conversation closed');
  assert.equal(f.elements.get('#competitionBack').hidden, false); f.elements.get('#competitionBack').click(); await f.settle(); assert.ok(f.content.querySelector('#podPlay'));
});

for(const flag of [undefined,false,true,'true'])for(const callback of [false,true])test(`actual deliberate Feed needs its independent literal flag=${JSON.stringify(flag)} and callback=${callback}`,async()=>{
  const mounts=[];const f=await conversationHub({flag:true,mount:()=>({close(){}}),feedFlag:flag,feedMount:callback?args=>{const item={...args,closed:0};mounts.push(item);return{close(){item.closed++;}};}:undefined});
  assert.equal(f.content.querySelector('#podFeed'),null);assert.equal(mounts.length,0);
  assert.ok(f.content.querySelector('#podPlay'));assert.ok(f.content.querySelector('#podConversation'));assert.ok(f.content.querySelector('#podHistory'));
  f.content.querySelector('#podConversation').click();await f.settle();assert.equal(mounts.length,flag===true&&callback?1:0);
  if(mounts.length)assert.equal(mounts[0].root,f.content.querySelector('#podConversationSurface'));
  f.elements.get('#competitionBack').click();await f.settle();if(mounts.length)assert.equal(mounts[0].closed,1);
  f.content.querySelector('#podPlay').click();await f.settle();assert.ok(f.content.querySelector('#podCreateTable'));
  f.elements.get('#competitionClose').click();
});
for(const departure of ['close','cancel','hidden','pagehide','account','Pod switch'])test(`actual deliberate Feed releases its exact owner on ${departure}`,async()=>{
  const mounts=[];const f=await conversationHub({feedFlag:true,feedMount:args=>{const item={...args,closed:0};mounts.push(item);return{close(){item.closed++;}};}});
  assert.equal(mounts.length,0);assert.ok(f.content.querySelector('#podConversation'));f.content.querySelector('#podConversation').click();await f.settle();
  assert.equal(mounts.length,1);assert.equal(mounts[0].podId,'pod_conversation');
  if(departure==='close')f.elements.get('#competitionClose').click();if(departure==='cancel')f.elements.get('#competitionDialog').listeners.get('cancel')();if(departure==='hidden')f.hidden(true);if(departure==='pagehide')f.pagehide();if(departure==='account')f.hub.authChanged(false);if(departure==='Pod switch'){await f.openPod(1);assert.equal(mounts.length,1);f.content.querySelector('#podConversation').click();await f.settle();}
  await f.settle();assert.equal(mounts[0].closed,1);const requests=f.requests.length;mounts[0].onUnavailable();mounts[0].onBack();await f.settle();assert.equal(f.requests.length,requests);
  if(departure==='Pod switch'){assert.equal(mounts[1].podId,'pod_other');assert.equal(mounts[1].closed,0);}f.elements.get('#competitionClose').click();
});

test('actual app opens Feed and Messages on their bounded recent pages with separate mounts', async () => {
  const { HISTORY_OPEN_SIZE } = await import('./pod-history-loading.mjs');
  assert.equal(HISTORY_OPEN_SIZE, 1);
  const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(app, /handle:\s*podFeedRequests\.open\(podId,\s*\{\s*limit:\s*HISTORY_OPEN_SIZE\s*\}\)/);
  assert.match(app, /handle:\s*podConversationRequests\.open\(podId,\s*\{\s*latest:\s*true,\s*limit:\s*HISTORY_OPEN_SIZE\s*\}\)/);
  assert.match(app, /podDiscussionsRequests\.open\(podId,\s*\{\s*limit:\s*HISTORY_OPEN_SIZE,\s*firstReadable:\s*true\s*\}\)/);
  assert.match(app, /mountPodConversation:/); assert.match(app, /mountPodFeed:/);
});

for (const flag of [undefined, false, true, 'true']) for (const owner of [false, true]) test(`represented Discussions context needs literal capability=${String(flag)} and current owner=${owner}`, async () => {
  let mounted;
  const pod = { ...conversationPod(), ownerId: owner ? 'member_alice' : 'member_other' };
  const f = await conversationHub({ flag: true, feedFlag: true, mount: () => ({ close() {} }), feedMount: () => ({ close() {} }), discussionsMount: options => { mounted = options; return { close() {} }; },
    responseFor: async url => url === '/api/competitions/config'
      ? recoveryResponse({ enabled: true, podConversationEnabled: true, podFeedEnabled: true, podFriendlyChallengesEnabled: true, podToPodHandoffEnabled: flag })
      : url === '/api/competitions/pod/pod_conversation' ? recoveryResponse(pod) : null });
  f.content.querySelector('#podConversation').click(); await f.settle();
  assert.equal(Boolean(mounted.podToPodContext), flag === true && owner);
  if (mounted.podToPodContext) assert.deepEqual(structuredClone(mounted.podToPodContext), { podId: pod.id, podName: pod.name });
  assert.equal(mounted.playerToPodContext, undefined); f.elements.get('#competitionClose').click();
});

for (const [role, ownerId, flag, eligible] of [
  ['member', 'member_owner', true, []],
  ['admin', 'member_owner', true, ['member_peer']],
  ['admin', null, true, ['member_peer']],
  ['admin', 'member_alice', true, ['member_peer', 'member_admin']],
  ['admin', 'member_alice', 'true', []],
]) test(`Pod challenge restriction choices for ${role}, owner ${ownerId}, flag ${JSON.stringify(flag)}`, async () => {
  let options;
  const pod = { ...conversationPod(), role, ownerId, ownershipNeedsReview: !ownerId };
  pod.members[0].role = role;
  for (const [name, peerRole, status = 'active'] of [['peer', 'member'], ['admin', 'admin'], ['left', 'member', 'left']]) {
    pod.members.push({ ...pod.members[0], id: 'member_' + name, name, role: peerRole, status });
  }
  if (ownerId === 'member_owner') pod.members.push({ ...pod.members[0], id: ownerId, name: 'Owner', role: 'admin' });
  const f = await conversationHub({ mount: () => ({ close() {} }), feedMount: () => ({ close() {} }),
    discussionsMount: input => { options = input; return { close() {} }; },
    responseFor: async url => url === '/api/competitions/config'
      ? recoveryResponse({ enabled: true, podConversationEnabled: true, podFeedEnabled: true, podFriendlyChallengesEnabled: flag })
      : url === '/api/competitions/pod/pod_conversation' ? recoveryResponse(pod) : null });
  f.content.querySelector('#podConversation').click(); await f.settle();
  assert.deepEqual(Array.from(options.friendlyChallengeMembers ?? []).filter(m => m.canRestrict).map(m => m.id), eligible);
  assert.ok(options.attendanceMembers.every(member => !Object.hasOwn(member, 'canRestrict')));
  assert.equal(f.requests.some(row => row.url.endsWith('/restriction')), false);
  f.elements.get('#competitionClose').click();
});

test('both enabled Community sources open one Discussions owner without a Feed Messages choice', async () => {
  let mounted, closed = 0;
  const f = await conversationHub({ flag: true, feedFlag: true, mount: () => assert.fail('Legacy Messages mounted'), feedMount: () => assert.fail('Legacy Feed mounted'),
    discussionsMount: value => { mounted = value; return { close() { closed++; } }; } });
  const trigger = f.content.querySelector('#podConversation'); assert.equal(trigger.textContent, 'Discussions'); trigger.click(); await f.settle();
  assert.equal(mounted.podId, 'pod_conversation'); assert.equal(mounted.showBack, false);
  assert.equal(f.content.querySelector('#podConversationFeed'), null); assert.equal(f.content.querySelector('#podConversationMessages'), null);
  f.hub.retirePodFeed(); assert.equal(closed, 1); assert.equal(mounted.isForeground(), false);
});

test('Pod discussion navigation defers Feed until Conversation and switches a single owner with scoped focus', async () => {
  const mounts = [], mount = kind => args => { const item = { kind, ...args, closed: 0 }; mounts.push(item); return { close() { item.closed++; } }; };
  const f = await conversationHub({ flag: true, mount: mount('messages'), feedFlag: true, feedMount: mount('feed') });
  assert.equal(mounts.length, 0); assert.equal(f.content.querySelector('#podFeed'), null);
  const trigger = f.content.querySelector('#podConversation'); assert.ok(trigger); assert.ok(f.content.querySelector('#podPlay'));
  trigger.click(); await f.settle(); assert.deepEqual(mounts.map(item => item.kind), ['feed']);
  assert.equal(mounts[0].root, f.content.querySelector('#podConversationSurface')); assert.equal(f.elements.get('#competitionBack').hidden, false);
  assert.equal(f.content.querySelector('#podConversationFeed').getAttribute('aria-pressed'), 'true');
  assert.equal(f.content.querySelector('#podConversationMessages').getAttribute('aria-pressed'), 'false');
  assert.equal(f.document.activeElement, f.content.querySelector('#podConversationFeed'));
  const retiredFeed = mounts[0]; f.content.querySelector('#podConversationMessages').click(); await f.settle();
  assert.equal(retiredFeed.closed, 1); assert.deepEqual(mounts.map(item => item.kind), ['feed', 'messages']);
  assert.equal(mounts[1].showBack, false); assert.equal(mounts[1].isForeground(), true);
  assert.equal(f.document.activeElement, f.content.querySelector('#podConversationMessages'));
  assert.equal(f.content.querySelector('#podConversationMessages').getAttribute('aria-pressed'), 'true');
  retiredFeed.onUnavailable(); retiredFeed.onBack?.(); await f.settle(); assert.equal(mounts[1].closed, 0);
  f.content.querySelector('#podConversationMessages').click(); await f.settle(); assert.equal(mounts.length, 2);
  f.content.querySelector('#podConversationFeed').click(); await f.settle(); assert.equal(mounts[1].closed, 1); assert.equal(mounts.length, 3);
  f.elements.get('#competitionBack').click(); await f.settle(); assert.equal(mounts[2].closed, 1); assert.ok(f.content.querySelector('#podPlay'));
  assert.equal(f.document.activeElement, f.content.querySelector('#podConversation')); assert.equal(mounts.length, 3); f.elements.get('#competitionClose').click();
});

for (const eligible of ['feed', 'messages']) test(`Pod discussion navigation enters its only eligible ${eligible} surface directly`, async () => {
  const mounts = []; const mount = args => { mounts.push(args); return { close() {} }; };
  const f = await conversationHub({ flag: eligible === 'messages', mount, feedFlag: eligible === 'feed', feedMount: mount });
  assert.equal(mounts.length, 0); f.content.querySelector('#podConversation').click(); await f.settle(); assert.equal(mounts.length, 1);
  assert.equal(f.content.querySelector('#podConversationFeed'), null); assert.equal(f.content.querySelector('#podConversationMessages'), null);
  assert.equal(mounts[0].root, f.content.querySelector('#podConversationSurface')); assert.equal(f.elements.get('#competitionBack').hidden, false);
  f.elements.get('#competitionBack').click(); await f.settle(); assert.equal(f.document.activeElement, f.content.querySelector('#podConversation')); f.elements.get('#competitionClose').click();
});


test('Pod discussion targeted retirement hooks leave the other selected surface alive', async () => {
  for (const selected of ['feed', 'messages']) {
    const mounts = [], mount = args => { const item = { ...args, closed: 0 }; mounts.push(item); return { close() { item.closed++; } }; };
    const f = await conversationHub({ flag: true, mount, feedFlag: true, feedMount: mount });
    f.content.querySelector('#podConversation').click(); await f.settle();
    if (selected === 'messages') { f.content.querySelector('#podConversationMessages').click(); await f.settle(); }
    const active = mounts.at(-1), requests = f.requests.length;
    if (selected === 'feed') f.hub.retirePodConversation(); else f.hub.retirePodFeed();
    assert.equal(active.closed, 0); assert.equal(active.isForeground(), true); assert.ok(f.content.querySelector('#podConversationSurface'));
    if (selected === 'feed') f.hub.retirePodFeed(); else f.hub.retirePodConversation();
    assert.equal(active.closed, 1); assert.equal(f.elements.get('#competitionTitle').textContent, 'Conversation closed');
    assert.equal(f.elements.get('#competitionBack').hidden, false); assert.equal(f.requests.length, requests); f.elements.get('#competitionClose').click();
  }
});


test('Pod discussion delayed Back cannot move focus from a newer Pod overview', async () => {
  const gate = deferredRecovery(), mounts = []; let held = false;
  const f = await conversationHub({ flag: true, mount: args => { mounts.push(args); return { close() {} }; },
    responseFor: async url => { if (held && url === '/api/competitions/pod/pod_conversation') { await gate.promise; return recoveryResponse(conversationPod()); } return null; } });
  f.content.querySelector('#podConversation').click(); await f.settle(); held = true; mounts[0].onBack(); await f.settle();
  await f.openPod(1); const play = f.content.querySelector('#podPlay'); play.focus(); gate.resolve(); await f.settle();
  assert.equal(f.document.activeElement, play); assert.equal(f.content.querySelector('#podPlay'), play); assert.ok(f.content.querySelector('#podConversation'));
  f.elements.get('#competitionClose').click();
});


test('enclosing Discussions Back lets the compose screen return before retiring its owner', async () => {
  let composeOpen = true, closed = 0, handled = 0;
  const f = await conversationHub({ flag: true, feedFlag: true, mount: () => assert.fail('Legacy Messages'), feedMount: () => assert.fail('Legacy Feed'),
    discussionsMount: () => ({ close() { closed++; }, blocksBack() { handled++; if (!composeOpen) return false; composeOpen = false; return true; } }) });
  f.content.querySelector('#podConversation').click(); await f.settle();
  const surface = f.content.querySelector('#podConversationSurface'), back = f.elements.get('#competitionBack');
  back.click(); await f.settle();
  assert.equal(handled, 1); assert.equal(composeOpen, false); assert.equal(closed, 0);
  assert.equal(f.content.querySelector('#podConversationSurface'), surface);
  back.click(); await f.settle();
  assert.equal(handled, 2); assert.equal(closed, 1); assert.ok(f.content.querySelector('#podPlay'));
  f.elements.get('#competitionClose').click();
});

for (const mode of ['open', 'empty', 'changed', 'hidden', 'filter']) test('Community personal feed ' + mode, async () => {
  let mounted;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_alice' },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    mountPodFeed() {}, mountPodConversation() {},
    mountPodDiscussions(options) { mounted = options; return { close() {} }; },
    responseFor(url, options) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true });
      if (url.endsWith('/mine')) return ok({ pods: [conversationPod()] });
      if (url === '/api/community/feed') {
        assert.equal(JSON.parse(options.body).targetAccountId, 'acct_alice');
        if (mode === 'changed') f.setAccess({ status: 'guest' });
        if (mode === 'hidden') f.hidden(true);
        return ok({ targetAccountId: 'acct_alice', data: { hasMore: mode === 'filter', entries: mode === 'empty' ? [] : [{
          podId: 'pod_conversation', podName: 'Friday', entry: { id: 'post_one', kind: 'post',
            author: { label: 'Alice' }, createdAt: 123, content: { text: 'private <test>' } } }] } });
      }
      if (url.endsWith('/pod/pod_conversation')) return ok(conversationPod());
      assert.fail(url);
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  if (mode === 'empty') return assert.match(f.content.innerHTML, /Use an invite/);
  if (mode === 'filter') {
    f.content.querySelector('#feedFilter').click(); await f.settle();
    f.content.querySelector('#filterPod0').click(); await f.settle();
    assert.match(f.content.innerHTML, /All Pods/);
    f.content.querySelector('#feedReset').click(); await f.settle();
    return assert.match(f.content.innerHTML, /Filter by Pod/);
  }
  if (mode !== 'open') return assert.doesNotMatch(f.content.innerHTML, /private/);
  assert.match(f.content.innerHTML, /private &lt;test&gt;/);
  f.content.querySelector('#filterMeetups').click();
  assert.doesNotMatch(f.content.innerHTML, /private/);
  f.content.querySelector('#filterAll').click();
  f.content.querySelector('#thread0').click(); await f.settle();
  assert.ok(mounted, f.elements.get('#competitionStatus').textContent); assert.equal(mounted.focusEntryId, 'post_one');
  assert.equal(mounted.podId, 'pod_conversation');
});

test('Community remembers device feed order per account, keeps Latest chronological and clears retired views', async () => {
  let account = 'acct_1';
  const access = () => ({ status: 'authorized', targetAccountId: account });
  const f = privateViewerHarness({ accountAccess: access(), currentSession: { code: null }, tokenProvider: async () => 'fixture',
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true });
      if (url.endsWith('/mine')) return ok({ pods: [conversationPod()] });
      if (url === '/api/community/feed') return ok({ targetAccountId: account, data: {
        entries: ['New', 'Old'].map((label, i) => ({ podId: 'pod_' + i, podName: 'Secret ' + label,
          entry: { id: 'post_' + i, kind: 'post', author: { label: 'Member' }, createdAt: 123 - i, content: { text: label } } })) } });
      assert.fail(url);
    } });
  await f.hub.init();
  const open = async () => { f.elements.get('#communityButton').click(); await f.settle(); };
  const first = () => f.content.querySelector('#source0').textContent;
  await open();
  assert.equal(first(), 'Secret New');
  f.content.querySelector('#favorite1').click();
  assert.equal(first(), 'Secret New');
  f.content.querySelector('#feedRecommended').click();
  assert.equal(first(), 'Secret Old');
  assert.doesNotMatch(JSON.stringify([...f.stored]), /Secret|Member/);
  f.hub.retirePodFeed();
  assert.equal(f.content.innerHTML, '');
  await open();
  assert.equal(first(), 'Secret Old');
  f.content.querySelector('#feedFilter').click(); await f.settle();
  assert.match(f.content.innerHTML, /Friday Pod/);
  f.setAccess({ status: 'guest' });
  f.hub.retirePodFeed();
  assert.equal(f.content.innerHTML, '');
  account = 'acct_2'; f.setAccess(access()); await open();
  assert.equal(first(), 'Secret New');
  assert.equal(f.content.querySelector('#favorite1').getAttribute('aria-pressed'), 'false');
  f.hub.clearFeedPreferences('acct_1');
  account = 'acct_1'; f.setAccess(access()); await open();
  assert.equal(first(), 'Secret New');
});

test('Community discards a retired stream after sorting and does not let a stale close retire a different feed', async () => {
  const streams = [];
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_alice' },
    tokenProvider: async () => 'fixture', currentSession: { code: null },
    responseFor(url, options) {
      if (url.endsWith('/config')) return { ok: true, json: async () => ({ enabled: true, podFeedEnabled: true, podConversationEnabled: true }) };
      assert.equal(url, '/api/community/feed');
      assert.equal(options.headers.accept, 'text/event-stream');
      const receipt = { targetAccountId: 'acct_alice', data: { entries: [{ podId: 'pod_x', podName: 'Test Pod',
        entry: { kind: 'message', author: { label: 'Bob' }, createdAt: 1, content: { text: 'Private post' } } }] } };
      const body = new ReadableStream({ start(controller) {
        streams.push({ controller, signal: options.signal });
        for (const piece of ['data: ', JSON.stringify(receipt), '\n', '\n']) controller.enqueue(new TextEncoder().encode(piece));
      } });
      return { ok: true, headers: new Headers({ 'content-type': 'text/event-stream' }), body };
    } });
  await f.hub.init(); f.elements.get('#communityButton').click(); await f.settle();
  assert.match(f.content.innerHTML, /Private post/);
  f.content.querySelector('#feedRecommended').click();
  assert.equal(streams[0].signal.aborted, false);
  f.content.querySelector('#feedRefresh').click(); await f.settle();
  assert.equal(streams[0].signal.aborted, true);
  streams[0].controller.close(); await f.settle();
  assert.match(f.content.innerHTML, /Private post/);
  streams[1].controller.enqueue(new TextEncoder().encode('data: {"type":"closed"}\n\n'));
  await f.settle();
  assert.equal(f.content.innerHTML, '');
  assert.equal(streams[1].signal.aborted, true);
});
test('Pod menu reserves role assignment for the owner and membership controls for admins', () => {
  const members = ['owner', 'admin', 'moderator', 'member'].map(id => ({
    id, name: id, status: 'active', role: ['owner', 'admin'].includes(id) ? 'admin' : 'member', moderator: id === 'moderator'
  }));
  function render(me, settings = false, historyPolicy = 'full', podPolicyWritesEnabled) {
    let html = '';
    const viewer = members.find(row => row.id === me);
    const content = { querySelectorAll: () => [], querySelector: () => ({
      insertAdjacentHTML(_where, fragment) { html += fragment; }
    }) };
    const context = createContext({ adapter: {}, content, escape, button, bind() {}, socialEnabled: () => false, podReportsEnabled: true, podFeedEnabled: true,
      podDeletionEnabled: true, draw(_title, fragment) { html = fragment; } });
    runInContext(extract('  function podMenu(', '  function stopReportReview('), context);
    const open = settings ? context.podSettings : context.podMenu;
    open({ me, historyPolicy, podPolicyWritesEnabled, visibility: 'private', ownerId: 'owner', canManageAdmins: me === 'owner', canDelete: me === 'owner',
      role: viewer.role, moderator: viewer.moderator, audit: [], members: [...members,
        { id: 'former', name: 'former', status: 'removed', banned: true }] });
    return html;
  }
  for (const me of ['owner', 'admin']) {
    const menu = render(me, false, 'full', false);
    assert.doesNotMatch(menu, /data-(ban|unban|moderator)=|appoint admins or moderators/);
    assert.match(menu, /data-remove="member"/);
    assert.match(menu, /podSettings/);
    assert.match(menu, /podReviewReports/);
    const settings = render(me, true, 'full', false);
    assert.doesNotMatch(settings, /podHistoryPolicy|podVisibility/);
    assert.match(settings, /podRename/);
    if (me === 'owner') {
      assert.match(menu, /data-admin="admin" data-enabled="false"/);
      assert.match(menu, /data-admin="member" data-enabled="true"/);
      assert.match(settings, /podDelete/);
    } else assert.doesNotMatch(menu, /data-admin=|data-remove="owner"/);
  }
  const owner = render('owner'), admin = render('admin'), moderator = render('moderator'), member = render('member');
  for (const html of [owner, admin]) {
    assert.match(html, /podSettings/);
    assert.doesNotMatch(html, /podHistoryPolicy|podVisibility|podRename|podDelete/);
  }
  for (const html of [moderator, member]) assert.doesNotMatch(html, /podSettings/);
  const settings = render('owner', true);
  assert.match(settings, /podHistoryPolicy.*Full history/);
  assert.match(settings, /podVisibility.*Private/);
  assert.match(settings, /podDelete/);
  assert.match(render('owner', true, 'since-joining'), /podHistoryPolicy.*Since joining/);
  assert.doesNotMatch(render('owner', true, null), /podHistoryPolicy/);
  assert.match(render('admin', true), /podRename/);
  for (const role of ['admin', 'moderator', 'member']) assert.doesNotMatch(render(role, true), /podHistoryPolicy|podVisibility|podDelete/);
  assert.match(owner, /data-moderator="moderator" data-enabled="false"/);
  assert.match(owner, /data-moderator="member" data-enabled="true"/);
  assert.match(owner, /data-ban="admin"/);
  assert.doesNotMatch(owner, /data-ban="owner"/);
  assert.doesNotMatch(admin, /data-(admin|moderator)=|data-ban="(owner|admin)"|podDelete/);
  assert.match(admin, /data-ban="member"/);
  assert.match(admin, /data-unban="former"/);
  for (const html of [owner, admin, moderator]) assert.match(html, /podReviewReports/);
  assert.doesNotMatch(member, /podReviewReports/);
  for (const html of [member, moderator]) assert.doesNotMatch(html, /data-(admin|moderator|ban|unban|remove)=|podRename|podDelete|former/);
});

test('report review keeps a single seat watch through detail and decision and ignores an older stream', async () => {
  const calls = [], pod = { id: 'pod_fixture' };
  let cleared = 0;
  const context = createContext({
    reportScreen: false, reportWatch: null, navigationEpoch: 0, AbortController,
    accountAccess: () => ({ status: 'authorized', targetAccountId: 'acct_fixture' }),
    dialog: { open: true }, document: { hidden: false }, adapter: { isAccountAccessCurrent: () => true },
    content: { replaceChildren() { cleared++; }, removeAttribute() {} }, message() {},
    async request(path, options) { calls.push(options); return { data: {} }; },
    validatePodReportResult: response => response,
  });
  runInContext(extract('  function stopReportReview(', '  async function podReportQueue('), context);
  await context.podReportRequest(pod, 'reportQueue');
  await context.podReportRequest(pod, 'reportOpen', 'report');
  await context.podReportRequest(pod, 'reportDecision', 'report', { decision: 'dismiss' });
  assert.equal(calls[0].watch.signal.aborted, false);
  assert.equal(calls[1].watch, undefined);
  assert.equal(calls[2].watch, undefined);
  context.stopReportReview();
  assert.equal(calls[0].watch.signal.aborted, true);
  await context.podReportRequest(pod, 'reportQueue');
  calls[0].watch.retire();
  assert.equal(cleared, 0);
  calls[3].watch.retire();
  assert.equal(cleared, 1);
  assert.equal(context.reportScreen, false);
  assert.equal(calls[3].watch.signal.aborted, true);
});

test('Pod policy writes off still submits ordinary admin and removal actions after confirmation', async () => {
  const pod = { id: 'pod_fixture', podPolicyWritesEnabled: false, me: 'owner', role: 'admin',
    canManageAdmins: true, ownerId: 'owner', audit: [], members: [
      { id: 'owner', name: 'Owner', status: 'active', role: 'admin' },
      { id: 'peer', name: 'Peer', status: 'active', role: 'member' },
    ] };
  const actions = [], clicks = {};
  let confirm;
  const content = { querySelector: () => ({ insertAdjacentHTML() {} }), querySelectorAll(selector) {
    assert.doesNotMatch(selector, /ban|moderator/);
    const role = selector === '[data-admin]' ? 'admin' : 'remove';
    return [{ dataset: { [role]: 'peer', enabled: 'true' }, setAttribute() {},
      addEventListener(_event, click) { clicks[role] = click; } }];
  } };
  const context = createContext({ adapter: {}, content, escape, button, draw() {}, bind() {}, message() {},
    socialEnabled: () => false, podReportsEnabled: true, route: (...parts) => parts.join('/'),
    run: next => next(), confirmScreen(_heading, _text, approve) { confirm = approve; },
    async request(path, options) {
      if (options) actions.push({ path, body: { ...options.body } });
      return pod;
    },
  });
  runInContext(extract('  function podMenu(', '  function stopReportReview('), context);
  context.podMenu(pod);
  for (const action of ['admin', 'remove']) {
    confirm = null;
    const before = actions.length;
    clicks[action]();
    assert.equal(actions.length, before);
    await confirm();
    assert.deepEqual(actions.at(-1), { path: 'pod/pod_fixture/members',
      body: { action, targetId: 'peer', ...(action === 'admin' ? { enabled: true } : {}) } });
  }
});

test('Pod policy writes off preserves Nearby listing management without a public post grant', () => {
  const mounts = [];
  const context = createContext({
    adapter: { mountNearbyPublication(options) { mounts.push(options); } },
    content: { querySelector: () => ({}) }, dialog: { open: true }, draw() {},
    navigationEpoch: 0, viewStamp: 1, conversation: null,
  });
  runInContext(extract('  function podPublicListing(', '  async function createForm('), context);
  for (const podPolicyWritesEnabled of [false, true, undefined]) {
    context.podPublicListing({ id: 'pod_fixture', publicFromVersion: 11, podPolicyWritesEnabled });
    assert.equal(mounts.at(-1).podId, 'pod_fixture');
    assert.equal(mounts.at(-1).publicFromVersion, podPolicyWritesEnabled === false ? undefined : 11);
  }
  assert.equal(mounts.length, 3);
});

test('Pod policy writes off hides visibility acknowledgement even with a prior notice', async () => {
  const f = await visibilityHub(() => assert.fail('No acknowledgement expected'), false);
  assert.doesNotMatch(f.content.innerHTML, /Visibility changed|podAckVisibility/);
  assert.match(f.content.innerHTML, /podManage/);
  assert.deepEqual(f.calls, []);
});

async function visibilityHub(acknowledge, podPolicyWritesEnabled) {
  const pod = { ...conversationPod(), podPolicyWritesEnabled, visibility: 'public', visibilityNotice: { visibility: 'public', version: 11 } };
  const calls = [];
  const f = await conversationHub({ responseFor: async (url, options) => {
    if (url === '/api/competitions/mine') return recoveryResponse({ pods: [
      { id: pod.id, name: pod.name, visibilityNotice: pod.visibilityNotice },
      { ...conversationPod('pod_other'), visibilityNotice: { visibility: 'hidden', version: 0 } },
    ], tournaments: [] });
    if (url === '/api/competitions/pod/' + pod.id) return recoveryResponse({ ...pod });
    if (url === '/api/competitions/pod/' + pod.id + '/members') {
      calls.push(JSON.parse(options.body));
      return acknowledge(pod, calls.length);
    }
  } });
  return { ...f, calls, pod };
}

test('Pod visibility notice appears only in the affected Pod, waits for exact acknowledgement and uses the refreshed detail', async () => {
  const gate = Promise.withResolvers();
  const f = await visibilityHub(async pod => {
    await gate.promise;
    delete pod.visibilityNotice;
    return recoveryResponse({ ...pod });
  });
  assert.match(f.content.innerHTML, /Visibility changed to Public/);
  assert.match(f.content.innerHTML, /Only new posts the owner explicitly shares/);
  assert.match(f.content.innerHTML, /Earlier private discussions and direct messages stay private/);
  f.elements.get('#competitionBack').click(); await f.settle();
  const [changed, other] = f.content.querySelectorAll('[data-open]');
  assert.match(changed.textContent, /pod-visibility-change.*Visibility changed to Public/);
  assert.doesNotMatch(other.textContent, /Visibility changed/);
  assert.equal(f.content.querySelector('#podAckVisibility'), null);
  changed.click(); await f.settle();
  const button = f.content.querySelector('#podAckVisibility');
  const count = f.requests.length;
  button.click(); button.click(); await f.settle();
  assert.equal(button.disabled, true);
  assert.match(f.content.innerHTML, /Visibility changed/);
  assert.deepEqual(f.calls, [{ action: 'ackVisibility', version: 11 }]);
  gate.resolve(); await f.settle();
  assert.equal(f.requests.length, count + 1);
  assert.doesNotMatch(f.content.innerHTML, /Visibility changed|podAckVisibility/);
  assert.ok(f.content.querySelector('#podPlay'));
  assert.match(f.content.innerHTML, /This Pod is public/);
});

test('Pod visibility stale acknowledgement refreshes a newer notice and never dismisses it automatically', async () => {
  const f = await visibilityHub((pod, number) => {
    if (number === 1) {
      pod.visibility = 'hidden'; pod.visibilityNotice = { visibility: 'hidden', version: 17 };
      return { ok: false, status: 409, json: async () => ({ error: { code: 'POD_VISIBILITY_NOTICE_CHANGED' } }) };
    }
    return { ok: false, status: 503, json: async () => ({ message: 'Try again later.' }) };
  });
  const original = f.content.querySelector('#podAckVisibility');
  original.click(); await f.settle();
  assert.match(f.content.innerHTML, /Visibility changed to Hidden/);
  assert.match(f.content.innerHTML, /invite-only and no longer appears in Nearby/);
  assert.equal(f.calls.length, 1);
  const fresh = f.content.querySelector('#podAckVisibility');
  fresh.click(); await f.settle();
  assert.equal(f.calls[1].version, 17);
  assert.equal(fresh.disabled, false);
  assert.match(f.content.innerHTML, /Visibility changed to Hidden/);
  f.pod.visibility = 'private'; f.pod.visibilityNotice = { visibility: 'private', version: 18 };
  await f.openPod();
  assert.match(f.content.innerHTML, /Visibility changed to Private/);
  assert.match(f.content.innerHTML, /Only members can read Pod discussions/);
});

test('Pod visibility acknowledgement cannot change a replacement account or reopen a closed Pod', async () => {
  for (const action of ['replace', 'close', 'switch']) {
    const gate = Promise.withResolvers();
    const f = await visibilityHub(async pod => {
      await gate.promise;
      return recoveryResponse({ ...pod, name: 'Old account response', visibilityNotice: undefined });
    });
    if (action === 'replace') f.setAccess({ ...f.lease, uid: 'other' });
    f.content.querySelector('#podAckVisibility').click(); await f.settle();
    if (action === 'close') f.elements.get('#competitionClose').click();
    if (action === 'switch') { f.setAccess({ ...f.lease, uid: 'other' }); f.hub.authChanged(true); }
    gate.resolve(); await f.settle();
    assert.equal(f.calls.length, action === 'replace' ? 0 : 1);
    assert.notEqual(f.elements.get('#competitionTitle').textContent, 'Old account response');
    if (action === 'close') assert.equal(f.hub.isOpen(), false);
  }
});

function socialPilotFixture(start, options = {}) {
  let access = start;
  const opens = [], reads = [], closes = [], nearby = [];
  const f = privateViewerHarness({ accountAccess: access, currentSession: { code: null }, tokenProvider: async () => 'fixture',
    openCommunitySocial() {
      const lease = access, index = opens.push(lease.targetAccountId);
      const opened = options.capability?.(lease, index) ?? Promise.resolve({ enabled: true, syntheticOnly: true });
      return { opened, close() { closes.push(index); }, isCurrent: () => access === lease,
        async read() { await opened; reads.push(lease.targetAccountId); return options.read?.() ?? { posts: [] }; } };
    },
    mountNearby(value) { nearby.push(value); return { close() {} }; },
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true,
        communitySocialEnabled: options.enabled !== false, communitySocialPilot: true });
      if (url.endsWith('/mine')) return ok({ pods: [], tournaments: [] });
      if (url === '/api/community/feed') return ok({ targetAccountId: access.targetAccountId, data: { entries: [
        { podId: 'pod_game', podName: 'Game Pod', entry: { id: 'post_one', kind: 'post',
          author: { label: 'Host' }, createdAt: 123, content: { text: 'Private gathering' } } },
      ] } });
      assert.fail(url);
    } });
  return { ...f, opens, reads, closes, nearby, change(lease) { access = lease; f.setAccess(lease); },
    async feed() { f.elements.get('#communityButton').click(); await f.settle(); } };
}

test('Community pilot requires both flags and a current synthetic capability before exposing personal controls', async () => {
  const lease = { status: 'authorized', targetAccountId: 'acct_alice' };
  for (const options of [{ enabled: false }, { capability: async () => null },
    { capability: async () => ({ enabled: true, syntheticOnly: false }) },
    { capability: async () => { throw Object.assign(new Error('Unavailable'), { status: 403 }); } },
    { capability() { throw new Error('Could not open'); } }]) {
    const f = socialPilotFixture(lease, options);
    await f.hub.init();
    await f.feed();
    assert.match(f.content.innerHTML, /Private gathering/);
    assert.doesNotMatch(f.content.innerHTML, /feedFriends|feedCompose/);
    f.hub.openNearby(); await f.settle();
    assert.equal(f.nearby.at(-1).openSocial, undefined);
    assert.deepEqual(f.reads, []);
    if (options.enabled === false) assert.deepEqual(f.opens, []);
  }
});

test('Community pilot rechecks on restored login and profile retirement and ignores late success from another account', async () => {
  const gate = Promise.withResolvers();
  const alice = { status: 'authorized', targetAccountId: 'acct_alice' };
  const bob = { status: 'authorized', targetAccountId: 'acct_bob' };
  const f = socialPilotFixture({ status: 'guest' }, { capability: (lease, index) => index === 1 ? gate.promise
    : Promise.resolve(lease === bob ? null : { enabled: true, syntheticOnly: true }) });
  await f.hub.init();
  assert.deepEqual(f.opens, []);
  f.change(alice); f.hub.authChanged(true, { restored: true });
  f.change(bob); f.hub.authChanged(true);
  gate.resolve({ enabled: true, syntheticOnly: true });
  await f.feed();
  assert.deepEqual(f.opens, ['acct_alice', 'acct_bob']);
  assert.deepEqual(f.closes, [1, 2]);
  assert.deepEqual(f.reads, []);
  assert.doesNotMatch(f.content.innerHTML, /feedFriends/);
  f.change(alice); f.hub.authChanged(true, { restored: true });
  await f.feed();
  assert.match(f.content.innerHTML, /feedFriends/);
  assert.deepEqual(f.reads, ['acct_alice']);
  f.hub.retireCommunitySocial();
  assert.doesNotMatch(f.content.innerHTML, /feedFriends|Private gathering/);
  f.change({ ...alice, viewGeneration: 2 });
  f.hub.openNearby(); await f.settle();
  assert.equal(typeof f.nearby.at(-1).openSocial, 'function');
  assert.equal(f.opens.length, 4);
  f.change({ status: 'guest' }); f.hub.authChanged(false); await f.settle();
  assert.equal(f.opens.length, 4);
  assert.deepEqual(f.closes, [1, 2, 3, 4]);
});

test('Community pilot bounds both a shared pending capability and a stalled personal snapshot without losing Pod access', async () => {
  const lease = { status: 'authorized', targetAccountId: 'acct_alice' };
  for (const probe of [true, false]) {
    const gate = Promise.withResolvers();
    const f = socialPilotFixture(lease, probe ? { capability: () => gate.promise } : { read: () => gate.promise });
    await f.hub.init();
    await f.feed();
    assert.equal(f.opens.length, 1);
    assert.equal(f.timeouts.size, 1);
    await f.poll();
    assert.match(f.content.innerHTML, /Private gathering/);
    assert.doesNotMatch(f.content.innerHTML, /feedFriends/);
    gate.resolve(probe ? { enabled: true, syntheticOnly: true } : { posts: [] });
    await f.settle();
    assert.doesNotMatch(f.content.innerHTML, /feedFriends/);
    assert.deepEqual(f.closes, [1]);
  }
});

test('Community pilot keeps the Pod preview if opening personal posts throws after approval and can retry', async () => {
  const lease = { status: 'authorized', targetAccountId: 'acct_alice' };
  const f = socialPilotFixture(lease, { capability(_, index) {
    if (index === 2) throw new Error('Opening failed');
    return Promise.resolve({ enabled: true, syntheticOnly: true });
  } });
  await f.hub.init();
  await f.feed();
  assert.deepEqual(f.opens, ['acct_alice']);
  assert.deepEqual(f.reads, ['acct_alice']);
  f.content.querySelector('#feedRefresh').click(); await f.settle();
  assert.match(f.content.innerHTML, /Private gathering/);
  assert.match(f.content.innerHTML, /Personal posts are unavailable/);
  assert.doesNotMatch(f.content.innerHTML, /feedFriends/);
  assert.deepEqual(f.reads, ['acct_alice']);
  f.content.querySelector('#feedRefresh').click(); await f.settle();
  assert.match(f.content.innerHTML, /feedFriends/);
  assert.deepEqual(f.reads, ['acct_alice', 'acct_alice']);
  assert.equal(f.timeouts.size, 0);
});

test('Community can keep an authorized Pod snapshot when the personal stream fails, but never after account retirement', async () => {
  for (const changed of [false, true]) {
    let privateWatch, closes = 0;
    const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_alice' },
      currentSession: { code: null }, tokenProvider: async () => 'fixture',
      openCommunitySocial: () => ({ isCurrent: () => !changed, close: () => { closes++; }, async read(watch) {
        privateWatch = watch;
        if (changed) f.setAccess({ status: 'guest' });
        throw new Error('Offline');
      } }),
      responseFor(url) {
        const ok = value => ({ ok: true, json: async () => value });
        if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
        if (url === '/api/community/feed') return ok({ targetAccountId: 'acct_alice', data: { entries: [
          { podId: 'pod_game', podName: 'Game Pod', entry: { id: 'post_one', kind: 'post',
            author: { label: 'Host' }, createdAt: 123, content: { text: 'Private gathering' } } },
        ] } });
        assert.fail(url);
      } });
    await f.hub.init();
    f.elements.get('#communityButton').click(); await f.settle();
    privateWatch.retire();
    assert.ok(closes > 0);
    assert.equal(f.content.innerHTML.includes('Private gathering'), !changed);
    assert.equal(f.content.innerHTML.includes('Personal posts are unavailable'), !changed);
    assert.doesNotMatch(f.content.innerHTML, /feedCompose/);
  }
});

test('Community Latest preview keeps timeline order and fetches only saved posts for older saves', async () => {
  const posts = Array.from({ length: 13 }, (_, i) => ({ createdAt: 40 - i, saved: i === 12 }));
  const calls = [];
  let podReads = 0, actions, stream;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_alice' },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    renderPersonalPost(input) { actions = input; input.root.textContent = String(input.entry.createdAt); return input.root; },
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { calls.push('latest'); return { posts: posts.slice(0, 12), hasMore: true }; },
      async readFiltered(body, watch) {
        stream = watch;
        calls.push(body.filter);
        return { posts: posts.filter(item => item.saved) };
      },
      async read() { calls.push('full'); return { posts }; } }),
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      assert.equal(url, '/api/community/feed');
      podReads++;
      return ok({ targetAccountId: 'acct_alice', data: { entries: [45, 20].map(createdAt => ({
        podId: 'pod_game', podName: 'Game Pod', entry: { kind: 'post', author: { label: 'Host' },
          createdAt, content: { text: 'Pod message ' + createdAt } } })) } });
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  assert.match(f.content.innerHTML, /Pod message 45/);
  assert.doesNotMatch(f.content.innerHTML, /Pod message 20/);
  f.content.querySelector('#filterPods').click();
  assert.match(f.content.innerHTML, /Pod message 20/);
  f.content.querySelector('#filterAll').click();
  f.content.querySelector('#feedMorePersonal').click(); await f.settle();
  assert.match(f.content.innerHTML, /Pod message 20/);
  assert.equal(f.content.querySelector('#personal13').textContent, '28');
  f.content.querySelector('#feedRefresh').click(); await f.settle();
  f.content.querySelector('#filterSaved').click(); await f.settle();
  assert.equal(f.content.querySelector('#personal0').textContent, '28');
  assert.doesNotMatch(f.content.innerHTML, /Pod message/);
  assert.deepEqual(calls, ['latest', 'full', 'latest', 'Saved']);
  const finish = actions.onBeforeRemove('save');
  stream.retire();
  posts[12].saved = false;
  finish(); await f.settle();
  assert.deepEqual(calls, ['latest', 'full', 'latest', 'Saved', 'Saved']);
  assert.match(f.content.innerHTML, /No recent items for this filter/);
  assert.doesNotMatch(f.content.innerHTML, /personal0|Pod message/);
  assert.equal(podReads, 3);
  f.content.querySelector('#filterPods').click(); await f.settle();
  assert.match(f.content.innerHTML, /Pod message 45/);
  f.content.querySelector('#filterDiscussions').click(); await f.settle();
  assert.match(f.content.innerHTML, /Pod message 20/);
  assert.equal(podReads, 4);
  assert.deepEqual(calls, ['latest', 'full', 'latest', 'Saved', 'Saved']);
  f.content.querySelector('#filterAll').click(); await f.settle();
  assert.equal(calls.at(-1), 'latest');
  assert.equal(f.content.querySelector('#personal1').textContent, '40');
});

test('Community Recommended prioritizes an authorized favorite Pod outside the Latest time boundary on this page', async () => {
  const targetAccountId = 'acct_alice';
  const posts = Array.from({ length: 32 }, (_, i) => ({ createdAt: 100 - i }));
  let podReads = 0;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    renderPersonalPost({ root, entry }) { root.textContent = String(entry.createdAt); return root; },
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { return { posts: posts.slice(0, 12), hasMore: true }; },
      async readPage() { return { posts, hasMore: true }; } }),
    responseFor(url, options) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      assert.equal(url, '/api/community/feed');
      assert.deepEqual(JSON.parse(options.body), { targetAccountId });
      podReads++;
      return ok({ targetAccountId, data: { entries: [{ podId: 'pod_quiet', podName: 'Quiet Pod',
        entry: { kind: 'post', author: { label: 'Host' }, createdAt: 1, content: { text: 'Older post' } } }] } });
    } });
  f.stored.set('fivefold-arc:feed-order:' + targetAccountId, JSON.stringify({ pods: ['pod_quiet'] }));
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  assert.doesNotMatch(f.content.innerHTML, /Older post/);
  f.content.querySelector('#feedRecommended').click(); await f.settle();
  assert.equal(f.content.querySelector('#source0').textContent, 'Quiet Pod');
  assert.match(f.content.innerHTML, /On this page, favorite.*get priority/);
  assert.equal(f.content.querySelector('#personal1').textContent, '100');
  f.content.querySelector('#feedLatest').click();
  assert.doesNotMatch(f.content.innerHTML, /Older post/);
  assert.equal(f.content.querySelector('#personal0').textContent, '100');
  assert.equal(podReads, 2);
});

test('Friends favorites share feed preferences, preserve other choices and reject retired account access', async () => {
  let account = 'acct_1', controls;
  const ref = 'b'.repeat(64);
  const access = () => ({ status: 'authorized', targetAccountId: account });
  const f = privateViewerHarness({ accountAccess: access(), currentSession: { code: null }, tokenProvider: async () => 'fixture',
    openCommunitySocial: () => ({ isCurrent: () => true, close() {}, async read() { return { posts: [] }; } }),
    mountCommunitySocial({ friendFavorites }) { controls = friendFavorites; return { close() {} }; },
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      assert.equal(url, '/api/community/feed');
      return ok({ targetAccountId: account, data: { entries: [] } });
    } });
  await f.hub.init();
  const open = async () => {
    f.elements.get('#communityButton').click(); await f.settle();
    f.content.querySelector('#feedFriends').click(); await f.settle();
  };
  await open();
  const key = 'fivefold-arc:feed-order:acct_1';
  f.stored.set(key, JSON.stringify({ recommended: true, pods: ['pod_old'] }));
  assert.equal(controls.set('private name', true), false);
  assert.equal(controls.set(ref, true), true);
  assert.deepEqual(JSON.parse(f.stored.get(key)), { recommended: true, pods: ['pod_old'], friends: [ref] });
  assert.equal(controls.has(ref), true);
  const old = controls;
  account = 'acct_2'; f.setAccess(access());
  assert.equal(old.has(ref), false);
  assert.equal(old.set(ref, false), false);
  await open();
  assert.equal(controls.has(ref), false);
  assert.equal(old.set(ref, false), false);
  account = 'acct_1'; f.setAccess(access());
  await open();
  assert.equal(controls.has(ref), true);
  assert.equal(controls.set(ref, false), true);
  assert.deepEqual(JSON.parse(f.stored.get(key)), { recommended: true, pods: ['pod_old'] });
});

test('crowded feed scopes filters before display and does not reveal unrelated posts on an empty or denied author read', async () => {
  let postsLink, podReads = 0, denied = false, active, postActions;
  const calls = [], ref = 'a'.repeat(64);
  const game = { authorRef: ref, friend: true, author: 'Friend', topic: 'game', createdAt: 1 };
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_1' },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { return { hasMore: true, posts: Array.from({ length: 12 }, (_, i) => ({ createdAt: 50 - i, mine: true })) }; },
      async readFiltered(body, watch) {
        active = watch;
        calls.push({ ...body });
        if (denied) throw new Error('Removed');
        return { posts: body.filter === 'Games' || body.authorRef ? [game] : [] };
      } }),
    mountCommunitySocial({ onPosts }) { postsLink = onPosts; return { close() {} }; },
    renderPersonalPost(options) {
      const { root, entry } = options;
      postActions = options;
      root.textContent = entry.author ?? 'Recent';
      return root;
    },
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      assert.equal(url, '/api/community/feed');
      podReads++;
      return ok({ targetAccountId: 'acct_1', data: { entries: [] } });
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  const click = async id => { f.content.querySelector('#' + id).click(); await f.settle(); };
  await click('filterGames');
  assert.equal(f.content.querySelector('#personal0').textContent, 'Friend');
  await click('filterFollowing');
  assert.match(f.content.innerHTML, /No recent items for this filter/);
  assert.equal(podReads, 1);
  await click('filterEvents');
  assert.equal(podReads, 2);
  await click('filterAll');
  assert.equal(f.content.querySelector('#personal0').textContent, 'Recent');
  await click('feedFriends');
  postsLink({ filter: 'Following', authorRef: ref }); await f.settle();
  assert.equal(calls.length, 3);
  postsLink({ filter: 'Friends', authorRef: ref }); await f.settle();
  assert.equal(f.content.querySelector('#personal0').textContent, 'Friend');
  assert.deepEqual(calls.at(-1), { filter: 'Friends', authorRef: ref });
  assert.doesNotMatch(f.content.innerHTML, /filterAll/);
  const settleSave = postActions.onBeforeRemove('save');
  active.retire();
  settleSave(); await f.settle();
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.at(-1), { filter: 'Friends', authorRef: ref });
  denied = true;
  await click('postsRefresh');
  assert.match(f.content.innerHTML, /These posts are unavailable/);
  assert.doesNotMatch(f.content.innerHTML, /personal0|Friend|Recent/);
  assert.equal(podReads, 3);
});

test('leaving Nearby restores the original accessible name of Close', async () => {
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_1' },
    currentSession: { code: null }, mountNearby() { return { close() {} }; } });
  await f.hub.init();
  const close = f.elements.get('#competitionClose');
  for (const label of [null, 'Close Community']) {
    if (label !== null) close.setAttribute('aria-label', label);
    f.hub.openNearby();
    await f.settle();
    assert.equal(close.getAttribute('aria-label'), 'Close Nearby');
    close.click();
    await f.settle();
    assert.equal(close.getAttribute('aria-label'), label);
  }
});

test('Nearby saved areas stay on device per account and stale pickers cannot change them', async () => {
  let controls;
  const access = targetAccountId => ({ status: 'authorized', targetAccountId });
  const f = privateViewerHarness({ accountAccess: access('acct_1'), currentSession: { code: null },
    mountNearby({ areaFavorites }) { controls = areaFavorites; return { close() {} }; } });
  await f.hub.init();
  const open = async () => { f.hub.openNearby(); await f.settle(); };
  await open();
  const id = 'fixture-salem', key = 'fivefold-arc:nearby-areas:acct_1';
  const before = f.requests.length;
  assert.equal(controls.set('45.1,-122.9', true), false);
  assert.equal(controls.set('00001', true), false);
  assert.equal(controls.set(id, true), true);
  assert.deepEqual(JSON.parse(f.stored.get(key)), [id]);
  assert.equal(f.requests.length, before);
  const old = controls;
  f.setAccess(access('acct_2'));
  assert.equal(old.has(id), false);
  assert.equal(old.set(id, false), false);
  await open();
  assert.equal(controls.has(id), false);
  f.setAccess(access('acct_1'));
  await open();
  assert.equal(controls.has(id), true);
  assert.equal(controls.set(id, false), true);
  assert.equal(f.stored.has(key), false);
});

test('Community older player pages replace each snapshot, preserve cursor order and return to the current feed', async () => {
  let podReads = 0, active, denied = false, action;
  const calls = [], posts = Array.from({ length: 67 }, (_, i) => ({
    postId: 'personal_post_' + String(i).padStart(64, '0'), createdAt: 100 - Math.floor(i / 3),
    friend: true, authorRef: (i === 31 ? 'b' : 'a').repeat(64), text: 'Row ' + i,
  }));
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId: 'acct_1' },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { return { posts: posts.slice(0, 12), hasMore: true }; },
      async readPage(query, watch) {
        calls.push(structuredClone(query));
        active = watch;
        if (denied) throw new Error('Lost access');
        const start = query.before ? 1 + posts.findIndex(p => p.postId === query.before.postId) : 0;
        return { posts: posts.slice(start, start + 32), hasMore: posts.length > start + 32 };
      } }),
    renderPersonalPost(options) {
      action = options;
      // The viewer harness normally builds only nodes found in shell markup.
      // The favorite button is created dynamically inside a personal card.
      options.root.ownerDocument.createElement = () => new options.root.constructor();
      options.root.append = node => f.content.nodes.set(node.id, node);
      options.root.textContent = options.entry.text;
      return options.root;
    },
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      assert.equal(url, '/api/community/feed');
      podReads++;
      return ok({ targetAccountId: 'acct_1', data: { entries: [] } });
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  const click = async id => { f.content.querySelector('#' + id).click(); await f.settle(); };
  const at = i => ({ postId: posts[i].postId, createdAt: posts[i].createdAt });
  const first = () => f.content.querySelector('#personal0').textContent;
  await click('feedMorePersonal');
  assert.deepEqual(calls, [{}]);
  const stream = active, stale = f.content.querySelector('#feedMorePersonal');
  await click('friendFavorite31');
  await click('feedRecommended');
  assert.equal(first(), 'Row 31');
  await click('feedMorePersonal');
  assert.equal(stream.signal.aborted, true);
  assert.equal(first(), 'Row 32');
  assert.deepEqual(calls.at(-1), { before: at(31) });
  stale.click(); await f.settle();
  assert.equal(calls.length, 2);
  await click('feedMorePersonal');
  assert.deepEqual(calls.at(-1), { before: at(63) });
  assert.equal(first(), 'Row 64');
  assert.doesNotMatch(f.content.innerHTML, /feedMorePersonal/);
  assert.equal(podReads, 2);
  await click('feedNewerPersonal');
  assert.equal(first(), 'Row 32');
  const finish = action.onBeforeRemove('save');
  active.retire(); finish(); await f.settle();
  assert.deepEqual(calls.at(-1), { before: at(31) });
  assert.equal(first(), 'Row 32');
  await click('filterFriends');
  assert.deepEqual(calls.at(-1), { filter: 'Friends' });
  denied = true;
  await click('feedMorePersonal');
  assert.deepEqual(calls.at(-1), { filter: 'Friends', before: at(31) });
  assert.match(f.content.innerHTML, /Older posts are unavailable/);
  assert.doesNotMatch(f.content.innerHTML, /personal0/);
  denied = false;
  await click('postsRefresh');
  assert.equal(first(), 'Row 32');
  await click('feedNewerPersonal');
  assert.deepEqual(calls.at(-1), { filter: 'Friends' });
  assert.equal(podReads, 2);
});

test('Community Pod picker favorites include quiet memberships, preserve other preferences and open only the selected Pod', async () => {
  const targetAccountId = 'acct_alice', key = 'fivefold-arc:feed-order:' + targetAccountId;
  const pods = [{ id: 'pod_first', name: 'Busy Pod' }, { id: 'pod_quiet', name: 'Friday & friends' }];
  const friend = 'a'.repeat(64), calls = [];
  let lists = 0;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    openCommunitySocial: () => ({ isCurrent: () => true, close() {}, async read() { return { posts: [] }; } }),
    responseFor(url, options) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      if (url.endsWith('/mine')) { lists++; return ok({ pods }); }
      assert.equal(url, '/api/community/feed');
      const body = JSON.parse(options.body);
      calls.push(body);
      return ok({ targetAccountId, data: { entries: [], hasMore: false, ...(body.podId ? { nextCursor: null } : {}) } });
    } });
  f.stored.set(key, JSON.stringify({ recommended: false, pods: ['pod_departed'] }));
  await f.hub.init();
  const find = id => f.content.querySelector('#' + id);
  const click = async id => { find(id).click(); await f.settle(); };
  f.elements.get('#communityButton').click(); await f.settle();
  assert.equal(lists, 0);
  await click('feedFilter');
  assert.equal(find('filterPod1').textContent, 'Friday &amp; friends');
  assert.equal(find('filterFavorite1').getAttribute('aria-pressed'), 'false');
  assert.doesNotMatch(f.content.innerHTML, /pod_departed|filterPod2/);
  const current = { recommended: true, pods: ['pod_departed'], friends: [friend] };
  f.stored.set(key, JSON.stringify(current));
  const oldButton = find('filterFavorite1');
  await click('filterFavorite1');
  assert.equal(find('filterFavorite1').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(JSON.parse(f.stored.get(key)), { ...current, pods: ['pod_departed', 'pod_quiet'] });
  assert.equal(lists, 1);
  assert.deepEqual(calls, [{ targetAccountId }]);
  await click('filterPod1');
  assert.deepEqual(calls.at(-1), { targetAccountId, podId: 'pod_quiet', limit: 6 });
  oldButton.click();
  assert.equal(find('feedReset').textContent, 'All Pods');
  await click('feedReset');
  assert.deepEqual(calls.at(-1), { targetAccountId });
  await click('feedFilter');
  assert.equal(find('filterPod0').textContent, 'Friday &amp; friends');
  assert.equal(find('filterFavorite0').getAttribute('aria-pressed'), 'true');
  await click('filterFavorite0');
  assert.deepEqual(JSON.parse(f.stored.get(key)), current);
});

test('Community Pod picker keeps the prior star on a storage failure and ignores stale account actions', async () => {
  const targetAccountId = 'acct_reader', key = 'fivefold-arc:feed-order:' + targetAccountId;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId }, currentSession: { code: null },
    tokenProvider: async () => 'fixture', responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true });
      if (url.endsWith('/mine')) return ok({ pods: [conversationPod()] });
      assert.equal(url, '/api/community/feed');
      return ok({ targetAccountId, data: { entries: [], hasMore: false } });
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  f.content.querySelector('#feedFilter').click(); await f.settle();
  const toggle = f.content.querySelector('#filterFavorite0'), open = f.content.querySelector('#filterPod0');
  const status = f.elements.get('#competitionStatus');
  const save = f.stored.set;
  f.stored.set = () => { throw new Error('Quota exceeded'); };
  toggle.click();
  assert.match(status.textContent, /Could not save this favorite/);
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(f.stored.has(key), false);
  f.stored.set = save;
  toggle.click();
  assert.equal(status.textContent, '');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  const count = f.requests.length;
  f.setAccess({ status: 'authorized', targetAccountId: 'acct_other' });
  toggle.click(); open.click(); await f.settle();
  assert.equal(f.requests.length, count);
  assert.deepEqual(JSON.parse(f.stored.get(key)), { recommended: false, pods: ['pod_conversation'] });
  assert.equal(f.stored.has('fivefold-arc:feed-order:acct_other'), false);
  f.hub.retirePodFeed();
  assert.equal(f.content.innerHTML, '');
});

test('short Community filters survive a post change and backing out of a share', async () => {
  const targetAccountId = 'acct_alice', reads = [];
  let card, composer;
  const posts = [{ topic: 'game', createdAt: 20 }, { topic: 'event', createdAt: 15 }];
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    renderPersonalPost(options) {
      card = options;
      card.root.textContent = card.entry.topic;
      return card.root;
    },
    mountCommunitySocial(options) { composer = options; return { close() {} }; },
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { return { posts, hasMore: false }; },
      async readPage({ filter }) {
        reads.push(filter);
        return { posts: [posts[1]], hasMore: false };
      } }),
    responseFor(url) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      assert.equal(url, '/api/community/feed');
      return ok({ targetAccountId, data: { entries: [] } });
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  f.content.querySelector('#filterEvents').click(); await f.settle();
  assert.equal(card.entry.topic, 'event');
  card.onChange('save'); await f.settle();
  assert.deepEqual(reads, ['Events']);
  assert.equal(f.content.querySelector('#personal1'), null);
  card.onShare({ postId: 'a'.repeat(64) }); await f.settle();
  assert.equal(composer.mode, 'compose');
  composer.onBack(); await f.settle();
  assert.deepEqual(reads, ['Events', 'Events']);
  assert.equal(f.content.querySelector('#personal0').textContent, 'event');
  assert.equal(f.content.querySelector('#personal1'), null);
});

test('Community Events opens filtered Pod meetups across empty windows and returns to Events without unrelated rows', async () => {
  const targetAccountId = 'acct_alice', podId = 'pod_conversation', calls = [];
  const cursor = 'cp1.' + 'a'.repeat(731);
  const row = (n, kind) => ({ podId, podName: 'Friday Pod', entry: {
    id: (kind === 'meetup' ? 'plan_' : 'message_') + String(n).padStart(64, '0'), kind,
    createdAt: n, updatedAt: n, revision: 1, isMine: false, author: { label: 'Host' },
    actions: { edit: false, cancel: false, remove: false },
    content: kind === 'meetup' ? { status: 'cancelled', title: 'Friday meetup', startsAt: 1000,
      timeZone: 'UTC', place: { kind: 'remote', label: 'Online' } } : { text: 'Unrelated message' },
  } });
  let lost = false, preview = false;
  const posts = [{ topic: 'game', createdAt: 20 }, { topic: 'event', createdAt: 15 }];
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    renderPersonalPost({ root, entry }) { root.textContent = entry.topic; return root; },
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { return { posts, hasMore: false }; },
      async readPage({ filter }) { return { posts: posts.filter(p => p.topic === (filter === 'Events' ? 'event' : 'game')), hasMore: false }; } }),
    responseFor(url, options) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      if (url.endsWith('/mine')) return ok({ pods: [conversationPod()] });
      assert.equal(url, '/api/community/feed');
      const body = JSON.parse(options.body);
      if (!body.podId) return ok({ targetAccountId, data: { entries: [row(10, 'message'), ...(preview ? [row(9, 'meetup')] : [])], hasMore: false } });
      calls.push(body);
      if (lost) return { ok: false, status: 403, json: async () => ({ error: { code: 'COMPETITION_ACCESS' } }) };
      const entries = body.cursor ? [row(8, 'meetup'), row(7, 'message')] : [row(10, 'message')];
      return ok({ targetAccountId, data: { entries, hasMore: !body.cursor, nextCursor: body.cursor ? null : cursor } });
    } });
  await f.hub.init();
  const find = id => f.content.querySelector('#' + id);
  const click = async id => { find(id).click(); await f.settle(); };
  const back = async () => { f.elements.get('#competitionBack').click(); await f.settle(); };
  f.elements.get('#communityButton').click(); await f.settle();
  await click('filterGames');
  assert.equal(find('personal0').textContent, 'game');
  await click('filterEvents');
  assert.equal(find('personal0').textContent, 'event');
  assert.equal(find('personal1'), null);
  assert.equal(find('feedFilter').textContent, 'Pod meetups');
  await click('feedFilter');
  preview = true;
  await back();
  assert.equal(find('personal0').textContent, 'event');
  assert.match(f.content.innerHTML, /Meetup .*1970-01-01 00:00:01 UTC/);
  assert.match(f.content.innerHTML, /Cancelled · Friday meetup/);
  assert.doesNotMatch(f.content.innerHTML, /Unrelated message/);
  await click('feedFilter');
  await click('filterPod0');
  assert.match(f.content.innerHTML, /No visible items/);
  assert.doesNotMatch(f.content.innerHTML, /Unrelated message|personal0/);
  await click('feedMorePod');
  assert.deepEqual(calls, [{ targetAccountId, podId, limit: 6 }, { targetAccountId, podId, limit: 6, cursor }]);
  assert.match(f.content.innerHTML, /Cancelled · Friday meetup/);
  assert.doesNotMatch(f.content.innerHTML, /Unrelated message/);
  await back();
  assert.match(f.content.innerHTML, /No visible items/);
  await back();
  assert.equal(find('personal0').textContent, 'event');
  await click('filterDiscussions');
  await click('feedFilter');
  await click('filterPod0');
  await click('feedMorePod');
  assert.match(f.content.innerHTML, /Unrelated message/);
  assert.doesNotMatch(f.content.innerHTML, /Friday meetup/);
  await click('filterMeetups');
  assert.match(f.content.innerHTML, /Cancelled · Friday meetup/);
  lost = true;
  await click('feedNewerPod');
  assert.match(f.content.innerHTML, /Pod activity is unavailable/);
  assert.doesNotMatch(f.content.innerHTML, /Unrelated message|Friday Pod|Friday meetup/);
  await click('feedReset');
  assert.equal(find('personal0').textContent, 'game');
});

test('Community selected Pod pages keep scope, cross an empty window and clear on access loss', async () => {
  const podId = 'pod_conversation', targetAccountId = 'acct_alice', calls = [];
  const cursor = n => 'cp1.' + (n === 9 ? 'a' : 'b').repeat(730) + 'A';
  const post = n => ({ podId, podName: 'Friday', entry: {
    id: 'message_' + String(n).padStart(64, '0'), kind: 'message', isMine: false, revision: 1,
    createdAt: n, updatedAt: n, content: { text: 'Pod entry ' + n }, author: { label: 'Bob' },
    actions: { edit: false, cancel: false, remove: false } } });
  let lost = false, personal = 0;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    openCommunitySocial: () => ({ isCurrent: () => true, close() {}, async read() { personal++; return { posts: [] }; } }),
    responseFor(url, options) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      if (url.endsWith('/mine')) return ok({ pods: [conversationPod()] });
      assert.equal(url, '/api/community/feed');
      const input = JSON.parse(options.body);
      if (!input.podId) return ok({ targetAccountId, data: { hasMore: true, entries: [post(10)] } });
      calls.push(input);
      if (lost) return { ok: false, status: 403, json: async () => ({ error: { code: 'COMPETITION_ACCESS' } }) };
      const nextCursor = !input.cursor ? cursor(9) : input.cursor === cursor(9) ? cursor(5) : null;
      const entries = !input.cursor ? [post(10)] : nextCursor ? [] : [post(4)];
      return ok({ targetAccountId, data: { hasMore: !!nextCursor, entries, nextCursor } });
    } });
  await f.hub.init();
  f.elements.get('#communityButton').click(); await f.settle();
  const click = async id => { f.content.querySelector('#' + id).click(); await f.settle(); };
  await click('feedFilter');
  await click('filterPod0');
  assert.deepEqual(calls, [{ targetAccountId, podId, limit: 6 }]);
  assert.match(f.content.innerHTML, /Pod entry 10/);
  await click('filterDiscussions');
  await click('feedMorePod');
  assert.match(f.content.innerHTML, /No visible items/);
  assert.doesNotMatch(f.content.innerHTML, /Pod entry 10/);
  await click('feedMorePod');
  assert.match(f.content.innerHTML, /Pod entry 4/);
  assert.doesNotMatch(f.content.innerHTML, /feedMorePod/);
  await click('feedNewerPod');
  assert.deepEqual(calls.slice(1).map(c => c.cursor), [cursor(9), cursor(5), cursor(9)]);
  lost = true;
  await click('feedNewerPod');
  assert.match(f.content.innerHTML, /Pod activity is unavailable/);
  assert.doesNotMatch(f.content.innerHTML, /Friday|Pod entry/);
  assert.equal(personal, 1);
});

test('Community checks the exact older meetup and returns to its filtered page after a change', async () => {
  const targetAccountId = 'acct_alice', podId = 'pod_conversation', planId = 'plan_' + '3'.repeat(64);
  const cursor = 'cp1.' + 'a'.repeat(731), pages = [];
  let mounted, cancelled = false;
  const f = privateViewerHarness({ accountAccess: { status: 'authorized', targetAccountId },
    currentSession: { code: null }, tokenProvider: async () => 'fixture',
    mountPodFeed() {}, mountPodConversation() {},
    mountPodDiscussions(options) { mounted = options; return { close() {} }; },
    openCommunitySocial: () => ({ isCurrent: () => true, close() {},
      async readLatest() { return { posts: [], hasMore: false }; } }),
    responseFor(url, options) {
      const ok = value => ({ ok: true, json: async () => value });
      if (url.endsWith('/config')) return ok({ enabled: true, podFeedEnabled: true, podConversationEnabled: true, communitySocialEnabled: true });
      if (url.endsWith('/mine')) return ok({ pods: [conversationPod()] });
      if (url.endsWith('/pod/' + podId)) return ok(conversationPod());
      assert.equal(url, '/api/community/feed');
      const query = JSON.parse(options.body);
      const row = { podId, podName: 'Friday Pod', entry: {
        id: planId, kind: 'meetup', revision: cancelled ? 4 : 3, isMine: false, createdAt: 100, updatedAt: 200,
        author: { label: 'Host' }, actions: { edit: false, cancel: false, remove: false },
        content: { status: cancelled ? 'cancelled' : 'scheduled', title: 'Earlier meetup', startsAt: 1900000000000,
          timeZone: 'UTC', place: { kind: 'remote', label: 'Online' } },
      } };
      if (!query.podId) return ok({ targetAccountId, data: { entries: [row], hasMore: false } });
      pages.push(query.cursor);
      return ok({ targetAccountId, data: { entries: query.cursor ? [row] : [],
        hasMore: !query.cursor, nextCursor: query.cursor ? null : cursor } });
    } });
  await f.hub.init();
  const find = id => f.content.querySelector('#' + id);
  const click = async id => { find(id).click(); await f.settle(); };
  f.elements.get('#communityButton').click(); await f.settle();
  await click('filterEvents');
  await click('feedFilter');
  await click('filterPod0');
  await click('feedMorePod');
  assert.equal(find('thread0').textContent, 'Check seats and decks');
  await click('thread0');
  assert.deepEqual({ ...mounted.selectedCommunityMeetup }, { podId, planId, revision: 3 });
  assert.equal(mounted.focusEntryId, undefined);
  assert.equal(mounted.venueMeetup, undefined);
  assert.equal(mounted.plannedDecksEnabled, true);
  cancelled = true;
  mounted.onUnavailable('MEETUP_UNAVAILABLE');
  assert.match(f.elements.get('#competitionStatus').textContent, /meetup changed or is unavailable/);
  assert.doesNotMatch(f.content.innerHTML, /Earlier meetup/);
  f.elements.get('#competitionBack').click(); await f.settle();
  assert.deepEqual(pages, [undefined, cursor, cursor]);
  assert.match(f.content.innerHTML, /Cancelled · Earlier meetup/);
  assert.equal(find('thread0').textContent, 'View meetup');
});
