import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import * as competitionModel from './competition-model.mjs';
import { createTournamentRefresh } from './tournament-refresh.mjs';
const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const hubSource = (await readFile(new URL('./competition-ui.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const extract = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function startFixture() {
  const before = deferred(), response = deferred();
  const context = createContext({ state: { podCode: 'ABC123', turn: { gameStarted: false }, lifecycle: { status: 'lobby' } },
    gameStartRequest: null, calls: 0, errors: [], renderTurnFlow() {},
    competitionHub: { beforeStart: () => before.promise },
    transport: { sessionEpoch: 1, startGame() { context.calls++; return response.promise; } },
    showError: error => context.errors.push(error.message), showTableRequestError: error => context.errors.push(error.message),
    showTableActionError: message => context.errors.push(message),
  });
  runInContext(extract('async function startGame(', 'async function undoTurnHandoff('), context);
  return { context, before, response };
}
test('two initial Start taps submit one start while tournament setup is pending', async () => {
  const f = startFixture(), a = f.context.startGame(), b = f.context.startGame();
  f.before.resolve(); f.response.resolve({}); await Promise.all([a, b]);
  assert.equal(f.context.calls, 1); assert.deepEqual(f.context.errors, []);
});
test('an initial start cannot apply after the player leaves that Table during setup', async () => {
  const f = startFixture(), pending = f.context.startGame();
  f.context.transport.sessionEpoch++; f.context.state.podCode = 'OTHER1'; f.before.resolve(); f.response.resolve({}); await pending;
  assert.equal(f.context.calls, 0);
});
test('a failed initial Start allows a deliberate retry', async () => {
  const f = startFixture(), pending = f.context.startGame(); f.before.resolve(); f.response.reject(new Error('Offline')); await pending;
  f.context.transport.startGame = async () => { f.context.calls++; return {}; };
  await f.context.startGame(); assert.equal(f.context.calls, 2); assert.deepEqual(f.context.errors, ['Offline']);
});
test('an old Start failure does not show a connection error in a new Table', async () => {
  const f = startFixture(), pending = f.context.startGame(); f.before.resolve(); await new Promise(resolve => setImmediate(resolve));
  f.context.transport.sessionEpoch++; f.context.state.podCode = 'OTHER1'; f.response.reject(new Error('Old failure')); await pending;
  assert.deepEqual(f.context.errors, []);
});

function mountedStartFixture({ pendingGroup = false, failedRecovery = false } = {}) {
  const discovery = deferred(), contextRead = deferred(), elements = new Map(), stored = new Map(), requests = [], errors = [];
  const pending = { kind: 'pod', id: 'pod_explicit', name: 'Explicit group', forRoomCode: 'ABC123' };
  if (pendingGroup) stored.set('fivefold-arc:pending-competition', JSON.stringify(pending));
  let access = { status: 'blocked' }, tokenCalls = 0, starts = 0;
  const paired = Object.freeze({ uid: 'fixture-player', token: 'fixture-paired-token', sessionKey: Object.freeze({}) });
  const element = () => ({ hidden: true, open: false, textContent: '', innerHTML: '', parentElement: null,
    addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() {}, prepend() {},
    querySelector: () => null, querySelectorAll: () => [], showModal() { this.open = true; }, close() { this.open = false; } });
  const node = selector => { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); };
  const snapshot = { code: 'ABC123', hostSeatId: 0, lifecycle: { status: 'lobby' }, turn: { gameStarted: false }, seats: [{ seatId: 0, claimed: true }] };
  const session = { code: snapshot.code, seatId: 0, connectionId: 'fixture-seat-connection', snapshot };
  const storage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) };
  const timers = new Map(); let timerId = 0;
  const timer = { setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id; }, clearTimeout: id => timers.delete(id) };
  const context = createContext({ ...competitionModel,
    document: { hidden: false, activeElement: null, querySelector: node, addEventListener() {} }, window: { addEventListener() {} },
    localStorage: storage, sessionStorage: storage, location: { hash: '', pathname: '/', search: '' }, history: { replaceState() {} },
    setTimeout: timer.setTimeout, clearTimeout: timer.clearTimeout,
    createTournamentRefresh: options => createTournamentRefresh({ ...options, timer }),
    state: { podCode: snapshot.code, turn: snapshot.turn, lifecycle: snapshot.lifecycle }, gameStartRequest: null, renderTurnFlow() {},
    transport: { sessionEpoch: 1, async startGame() { starts++; return {}; } },
    showError: error => errors.push(error), showTableRequestError: error => errors.push(error), showTableActionError: message => errors.push(new Error(message)),
    async fetch(url, options) {
      requests.push({ url, options });
      if (url.endsWith('/config')) return { ok: true, json: async () => ({ enabled: true }) };
      if (url.includes('/tables/context?')) { await contextRead.promise; return { ok: true, json: async () => ({ linked: false, canAccess: false }) }; }
      if (url.endsWith('/tables/bind')) return { ok: true, json: async () => ({ id: pending.id, kind: pending.kind, linked: true, canAccess: true, seatLinked: true }) };
      throw new Error('Unexpected mounted Start request: ' + url);
    },
  });
  const createHub = runInContext(hubSource.replace(/^import .*;\n/gm, '').replace('export function createCompetitionHub', 'function createCompetitionHub') + '\ncreateCompetitionHub;', context);
  const hub = createHub({ getSession: () => session, getAccountAccess: () => access,
    isAccountAccessCurrent: lease => lease === access && lease.uid === paired.uid && lease.sessionKey === paired.sessionKey,
    async getAccountToken(lease) {
      tokenCalls++;
      if (lease.status === 'blocked') { if (failedRecovery) throw Object.assign(new Error('Recovery storage failed.'), { code: 'ACCOUNT_RECOVERY_BLOCKED' }); await discovery.promise; }
      return paired.token;
    },
  });
  context.competitionHub = hub;
  runInContext(extract('async function startGame(', 'async function undoTurnHandoff('), context);
  return { context, hub, requests, errors, stored, elements, contextRead, discovery, pending,
    get starts() { return starts; }, get tokenCalls() { return tokenCalls; },
    authorize() { access = { status: 'authorized', uid: paired.uid, sessionKey: paired.sessionKey, targetAccountId: 'acct_fixture', profileEpoch: 1 }; },
    async settle() { for (let n = 0; n < 8; n++) await new Promise(resolve => setImmediate(resolve)); },
  };
}

for (const failedRecovery of [false, true]) test(`actual Start and real hub leave an ordinary Table independent of ${failedRecovery ? 'failed' : 'held'} recovery`, async () => {
  const f = mountedStartFixture({ failedRecovery }); await f.hub.init();
  f.hub.observeTable({ code: 'ABC123', hostSeatId: 0, lifecycle: { status: 'lobby' }, seats: [{ seatId: 0, claimed: true }] });
  let finished = false; void f.context.startGame().then(() => { finished = true; }); await f.settle();
  assert.equal(finished, true); assert.equal(f.starts, 1); assert.equal(f.tokenCalls, 0); assert.deepEqual(f.errors, []);
  assert.equal(f.requests.some(row => row.url.endsWith('/tables/bind') || row.url.endsWith('/tables/claim')), false);
  const context = f.requests.find(row => row.url.includes('/tables/context?')); assert.ok(context);
  assert.equal(context.options.headers.authorization, undefined);
  f.contextRead.resolve(); await f.settle();
});

for (const failedRecovery of [false, true]) test(`actual Start and real hub retain explicit group intent under ${failedRecovery ? 'failed' : 'held'} recovery until deliberate retry`, async () => {
  const f = mountedStartFixture({ pendingGroup: true, failedRecovery }); await f.hub.init();
  await f.context.startGame();
  assert.equal(f.starts, 0); assert.equal(f.tokenCalls, 0); assert.equal(f.errors[0]?.code, 'ACCOUNT_RECOVERY_BLOCKED');
  assert.deepEqual(JSON.parse(f.stored.get('fivefold-arc:pending-competition')), f.pending);
  assert.equal(f.elements.get('#competitionSetupStatus').hidden, false);
  assert.match(f.elements.get('#competitionSetupStatus').textContent, /recovery/i);
  assert.equal(f.requests.some(row => row.url.endsWith('/tables/bind') || row.url.endsWith('/tables/claim')), false);
  f.authorize(); await f.context.startGame();
  assert.equal(f.starts, 1); assert.equal(f.stored.has('fivefold-arc:pending-competition'), false);
  const bind = f.requests.find(row => row.url.endsWith('/tables/bind')); assert.ok(bind);
  assert.equal(JSON.parse(bind.options.body).id, f.pending.id); assert.equal(bind.options.headers.authorization, 'Bearer fixture-paired-token');
});
function rollFixture() {
  const context = createContext({ state: { ownerPlayerId: 'P1', players: Array.from({ length: 8 }, (_, i) => ({ id: `P${i + 1}` })) },
    localStartingRollKey: null, pendingStartingRoll: null,
    dom: { startingRollDialog: { open: true }, rollMyD20Button: {}, startingRollStatus: {} },
    renderStartingRollDice() {}, displayName: player => player.id, render() {},
  });
  runInContext(extract('function showStartingPlayerRoll(', 'async function rollMyStartingD20('), context); return context;
}
test('the first d20 round with two claimed seats in eight slots does not announce a tie', () => {
  const c = rollFixture(); c.showStartingPlayerRoll({ startedAt: 1, status: 'rolling', rounds: [{ contenderSeatIds: [0, 1], rolls: [] }] });
  assert.equal(c.dom.startingRollStatus.textContent, 'ROLL WHEN YOU ARE READY');
});
test('a real second d20 round announces the reroll', () => {
  const c = rollFixture(); c.showStartingPlayerRoll({ startedAt: 1, status: 'rolling', rounds: [{ contenderSeatIds: [0, 1], rolls: [{ seatId: 0, value: 10 }, { seatId: 1, value: 10 }] }, { contenderSeatIds: [0, 1], rolls: [] }] });
  assert.equal(c.dom.startingRollStatus.textContent, 'TIE — ROLL AGAIN');
});
