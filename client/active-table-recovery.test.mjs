import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createContext, runInContext } from 'node:vm';
import { parseCompetitionFragment } from './competition-model.mjs';
import { parseIntroductionFragment } from './public-introduction-request.mjs';
import { parseComePlayFragment } from './public-come-play-request.mjs';
import { parsePlayingNowFragment } from './playing-now-request.mjs';
import { parseComePlayReportFragment, parseIntroductionReportFragment, parseNearbyPlayerReportFragment, parseNearbyPodReportFragment } from './public-introduction-report-request.mjs';
import { parseExternalAttendanceFragment } from './external-attendance-request.mjs';

const app = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');

test('the lobby exposes Leave table through the existing confirmation', () => {
  const lobby = html.slice(html.indexOf('<section id="lobbyView"'), html.indexOf('<section id="intermissionView"'));
  assert.match(lobby, /id="leaveLobbyButton"[^>]*>Leave table<\/button>/);
  const handler = app.match(/^\$\('#leaveLobbyButton'\).*$/m)?.[0];
  assert.ok(handler, 'the lobby exit needs its own handler');
  let click, confirmations = 0;
  const context = createContext({
    $: () => ({ addEventListener(type, listener) { assert.equal(type, 'click'); click = listener; } }),
    dom: { leaveTableDialog: { showModal() { confirmations++; } } },
  });
  runInContext(handler, context); click();
  assert.equal(confirmations, 1);
});
function segment(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  return start < 0 || end < 0 ? '' : app.slice(start, end);
}
const source = [
  app.match(/^const (?:SAVED_TABLES_KEY|ACTIVE_TABLE_KEY|LEGACY_ACTIVE_TABLE_KEY) = .*;$/gm).join('\n'),
  segment('function showView(view)', 'function latestRecoverableHostTable()'),
  segment('async function recoverActiveTable()', 'let joinQrScanner'),
  segment('function clearPastTables(event)', 'async function openJoinCode(code)'),
  segment('function beginLocalGame(config)', 'function clearDeepJoinCode()'),
  segment('function leaveTable()', 'async function leaveNextGameTable()'),
  segment('const deepJoinCode =', '\nif (!appearancePreviewMode) {\n  void loadGameDefaultLayout();'),
].join('\n');
const activeKey = 'fivefold-arc:active-table', legacyKey = 'fivefold-arc:last-active-table', historyKey = 'fivefold-arc:saved-tables';
const target = { code: 'NEW222', seatId: 1, updatedAt: 200 };
const previous = { code: 'OLD111', seatId: 0, lastUsedAt: 300 };
const confirmed = { code: target.code, seats: [{}, { counters: { life: 37 } }] };

function startPage({ active = target, activeRaw, legacy, legacyRaw, history = [previous], credentials = () => true, search = '', hash = '', claim = async () => confirmed } = {}) {
  const stored = new Map([[historyKey, JSON.stringify(history)]]);
  if (activeRaw !== undefined) stored.set(activeKey, activeRaw);
  else if (active) stored.set(activeKey, JSON.stringify(active));
  if (legacyRaw !== undefined) stored.set(legacyKey, legacyRaw);
  else if (legacy !== undefined) stored.set(legacyKey, JSON.stringify(legacy));
  const calls = [], shown = [], invites = [], listeners = new Map();
  const landing = { hidden: false }, create = {}, join = {}, game = {}, registrationView = {};
  const transport = {
    roomCode: null, seatId: 1, sessionEpoch: 0,
    async claimRoom(request) {
      this.sessionEpoch++;
      calls.push({ ...request });
      const snapshot = await claim();
      this.snapshot = snapshot;
      return { snapshot };
    },
    clearSession() { this.sessionEpoch++; this.roomCode = null; },
    useLocal() { this.clearSession(); },
    hasStoredReclaimToken: credentials,
  };
  const context = createContext({
    URLSearchParams, parseCompetitionFragment, parseIntroductionFragment, parseComePlayFragment, parsePlayingNowFragment,
    parseIntroductionReportFragment, parseComePlayReportFragment, parseNearbyPlayerReportFragment, parseNearbyPodReportFragment, parseExternalAttendanceFragment,
    location: { search, hash, pathname: '/' }, transport, state: null,
    pendingIntroductionLink: null, startupIntroductionPending: false,
    history: { replaceState() {} }, openPendingIntroduction() {},
    gameAlerts: { ready: false, tableReady() { this.ready = true; } },
    activeTableRecoveryEpoch: null, awaitingConfirmedResync: false, appearancePreviewMode: false,
    pendingTableCreation: null, backgroundTableEpoch: null, joinSetupRevision: 0, joinSubmitAttempt: null,
    dom: { landing, create, join, game, views: [landing, create, join, game, registrationView], gameMenu: {}, moreButton: { setAttribute() {} } }, registrationView,
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) },
    window: { addEventListener: (type, listener) => listeners.set(type, listener), scrollTo() {} },
    openJoinCode: code => invites.push(code), showSharedGame: snapshot => shown.push(snapshot),
    competitionHub: { isOpen: () => false }, dialLayout: { update() {} }, syncGameWakeLock() {},
    displayName: player => player.name, showTableView() {}, render() {}, applySelectedAppearance() {},
    createState: config => ({ localSimulation: true, ...config }), clearPastTablesDialog: { close() {} },
    latestRecoverableHostTable: () => null, renderSavedTables() {}, $: () => ({ focus() {} }),
    closeGameOverlays() {}, clearStartingRollTimers() {}, clearTimeout() {}, clearInterval() {},
    coinTossTimer: null, coinFlipTimer: null, turnTicker: null, lifeBatcher: { clear() {} }, optimisticLifeDelta: 0,
  });
  runInContext(source, context);
  return { stored, calls, shown, invites, listeners, context };
}
test('newer Come Play and Playing Now links preserve pending active Table recovery', async () => {
  let release; const held = new Promise(resolve => { release = resolve; });
  const first = 'come_play_' + 'a'.repeat(64), latest = 'come_play_' + 'b'.repeat(64);
  const page = startPage({ hash: '#come-play=' + first, claim: () => held });
  assert.equal(page.context.pendingIntroductionLink, first);
  page.context.location.hash = '#come-play=' + latest; page.listeners.get('hashchange')();
  assert.equal(page.context.pendingIntroductionLink, latest);
  const playing = { id: 'playing_now_' + 'c'.repeat(64), revision: 3 };
  page.context.location.hash = '#playing-now=' + playing.id + '&revision=3'; page.listeners.get('hashchange')();
  assert.deepEqual(page.context.pendingIntroductionLink, playing);
  await setImmediate();
  assert.equal(page.context.gameAlerts.ready, false);
  release(confirmed); await setImmediate();
  assert.equal(page.context.gameAlerts.ready, true);
  assert.deepEqual(page.shown, [confirmed]); assert.deepEqual(JSON.parse(page.stored.get(activeKey)), target);
});

test('reload returns to the exact active seat and authoritative life, not newest history', async () => {
  const page = startPage();
  await setImmediate();
  assert.deepEqual(page.calls, [{ code: 'NEW222', seatId: 1, reclaimOnly: true }]);
  assert.equal(page.shown[0].seats[1].counters.life, 37);
});

test('first upgrade returns the newest validated saved seat without manual Return', async () => {
  const page = startPage({ active: null, history: [{ ...target, lastUsedAt: 400 }, previous] });
  await setImmediate();
  assert.deepEqual(page.calls, [{ code: target.code, seatId: target.seatId, reclaimOnly: true }]);
  assert.equal(JSON.parse(page.stored.get(activeKey)).code, target.code);
});

test('first upgrade migrates the legacy active marker when it is newest', async () => {
  const page = startPage({ active: null, legacy: { ...target, updatedAt: 400 } });
  await setImmediate();
  assert.deepEqual(page.calls, [{ code: target.code, seatId: target.seatId, reclaimOnly: true }]);
  assert.equal(JSON.parse(page.stored.get(activeKey)).updatedAt, 400);
});

test('a stale legacy marker cannot override a newer saved seat', async () => {
  const page = startPage({ active: null, legacy: { code: 'OLD111', seatId: 0, updatedAt: 100 }, history: [{ ...target, lastUsedAt: 400 }] });
  await setImmediate();
  assert.deepEqual(page.calls, [{ code: target.code, seatId: target.seatId, reclaimOnly: true }]);
});

test('unreadable legacy metadata does not block valid saved-table migration', async () => {
  const page = startPage({ active: null, legacyRaw: '{broken', history: [{ ...target, lastUsedAt: 400 }] });
  await setImmediate();
  assert.deepEqual(page.calls, [{ code: target.code, seatId: target.seatId, reclaimOnly: true }]);
});

test('the latest real target losing its credential does not select an older table', async () => {
  const page = startPage({ active: null, history: [{ ...target, lastUsedAt: 400 }, previous], credentials: code => code !== target.code });
  await setImmediate();
  assert.deepEqual(page.calls, []);
  assert.equal(JSON.parse(page.stored.get(activeKey)), null);
});

test('invalid and recovery-only history entries do not become migration targets', async () => {
  const page = startPage({ active: null, history: [{ code: 'BAD111', seatId: 99, lastUsedAt: 900 }, { code: 'REC111', seatId: 0, recoveryOnly: true, lastUsedAt: 800 }, { ...target, lastUsedAt: 400 }] });
  await setImmediate();
  assert.deepEqual(page.calls, [{ code: target.code, seatId: target.seatId, reclaimOnly: true }]);
});

test('a null tombstone blocks both legacy and history migration', async () => {
  const page = startPage({ activeRaw: 'null', legacy: { ...target, updatedAt: 900 } });
  await setImmediate();
  assert.deepEqual(page.calls, []);
  assert.equal(page.stored.get(activeKey), 'null');
});

for (const entry of [{ search: '?join=QR0001' }, { hash: '#invite=pod.id.secret' }, { hash: '#event=event_one&guest=guest1234' }]) {
  test(`an explicit table or competition invite takes priority: ${JSON.stringify(entry)}`, async () => {
    const page = startPage(entry);
    await setImmediate();
    assert.deepEqual(page.calls, []);
    if (entry.search) assert.deepEqual(page.invites, ['QR0001']);
  });
}

test('a transient failure preserves the active target and retries when online', async () => {
  let attempts = 0;
  const page = startPage({ claim: async () => {
    if (++attempts === 1) throw new Error('Temporary network failure');
    return confirmed;
  } });
  await setImmediate();
  assert.deepEqual(JSON.parse(page.stored.get(activeKey)), target);
  assert.deepEqual(page.shown, []);
  await page.listeners.get('online')();
  assert.deepEqual(page.shown, [confirmed]);
});

for (const code of ['ROOM_NOT_FOUND', 'RECLAIM_UNAVAILABLE', 'SEAT_RESERVED', 'INVALID_INPUT']) {
  test(`a permanent recovery failure clears only automatic return: ${code}`, async () => {
    const page = startPage({ claim: async () => { throw Object.assign(new Error('Unavailable'), { code }); } });
    await setImmediate();
    assert.equal(JSON.parse(page.stored.get(activeKey)), null);
    assert.deepEqual(JSON.parse(page.stored.get(historyKey)), [previous]);
  });
}

for (const action of ['showView(dom.create)', 'showView(dom.join)', 'showView(registrationView)', 'beginLocalGame({})']) {
  test(`a late return cannot override deliberate navigation: ${action}`, async () => {
    const { promise, resolve } = Promise.withResolvers();
    const page = startPage({ claim: () => promise });
    runInContext(action, page.context);
    resolve(confirmed);
    await setImmediate();
    assert.equal(JSON.parse(page.stored.get(activeKey)), null);
    assert.deepEqual(page.shown, []);
  });
}

test('a new competition invite cancels an in-flight automatic return', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const page = startPage({ claim: () => promise });
  page.context.location.hash = '#invite=pod.id.secret';
  page.listeners.get('hashchange')?.();
  resolve(confirmed);
  await setImmediate();
  assert.equal(JSON.parse(page.stored.get(activeKey)), null);
  assert.deepEqual(page.shown, []);
});

test('opening a private viewing link preserves the saved player seat without reclaiming it', async () => {
  const page = startPage({ hash: '#watch=event_test&viewer=private_viewer_token' });
  await setImmediate();
  assert.deepEqual(JSON.parse(page.stored.get(activeKey)), target);
  assert.deepEqual(page.calls, []);
});

test('a viewing link cancels delayed automatic recovery without erasing the player return marker', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const page = startPage({ claim: () => promise });
  page.context.location.hash = '#watch=event_test&viewer=private_viewer_token';
  page.listeners.get('hashchange')?.(); resolve(confirmed); await setImmediate();
  assert.deepEqual(JSON.parse(page.stored.get(activeKey)), target);
  assert.deepEqual(page.shown, []);
});

test('saving the current shared seat records a separate active marker', async () => {
  const page = startPage({ active: null, history: [] });
  page.context.state = { localSimulation: false, podCode: 'OWN333', ownerPlayerId: 'P2', hostSeatId: 0, players: [{ id: 'P2', name: 'Player Two' }] };
  runInContext('saveTable()', page.context);
  const active = JSON.parse(page.stored.get(activeKey));
  assert.equal(active.code, 'OWN333');
  assert.equal(active.seatId, 1);
  assert.equal(Number.isFinite(active.updatedAt), true);
});

for (const action of ['leaveTable()', 'forgetCurrentTable()', "clearPastTables({submitter:{value:'confirm'},preventDefault(){}})"]) {
  test(`deliberate exit or forgetting clears automatic return: ${action}`, async () => {
    const page = startPage();
    await setImmediate();
    page.context.state = { localSimulation: false, podCode: target.code };
    runInContext(action, page.context);
    assert.equal(JSON.parse(page.stored.get(activeKey)), null);
  });
}

test('leaving a recovered intermission after its old celebration prevents another automatic return', async () => {
  const snapshot = {
    ...confirmed,
    gameResult: { gameId: 'finished-game', winnerSeatId: 0 },
    lifecycle: { status: 'intermission', seatIds: [0, 1], readySeatIds: [] },
  };
  const savedSeat = { ...target, lastUsedAt: target.updatedAt };
  const page = startPage({ history: [savedSeat, previous], claim: async () => snapshot });
  await setImmediate();
  assert.deepEqual(page.shown, [snapshot]);

  // The recovery harness captures showSharedGame; supply the recovered view state.
  Object.assign(page.context, {
    state: { ...page.shown[0], podCode: target.code, localSimulation: false },
    victoryKey: result => result?.gameId,
    victoryStage: 'winner',
    dismissedVictoryKeys: new Set(), automaticSavePromises: new Map(), personalMomentPromises: new Map(),
    showAchievementUnlocks: () => false,
    showTableActionError: message => assert.fail(message),
    showTableRequestError: error => assert.fail(error.message),
  });
  const { dom, transport } = page.context;
  dom.victoryDialog = {
    open: true, dataset: { stage: 'winner' }, setAttribute() {},
    close() { this.open = false; },
  };
  dom.achievementDialog = { open: false };
  dom.personalMatchMoment = { hidden: false };
  const requests = [];
  transport.roomCode = target.code;
  transport.beginIntermission = async () => { assert.fail('Recovered intermission must not begin again'); };
  transport.leaveIntermission = async () => { requests.push('leave'); return { left: true }; };
  runInContext([
    segment('function finishEndGameFlow(', 'async function loadSaveGameDecks('),
    segment('async function beginIntermission(', 'async function setNextGameReady('),
    segment('async function leaveNextGameTable()', 'async function leaveFinishedTournamentTable('),
  ].join('\n'), page.context);

  runInContext("advanceEndGameFlow('finished-game')", page.context);
  await setImmediate();
  assert.equal(dom.victoryDialog.dataset.stage, 'accolade');
  runInContext("advanceEndGameFlow('finished-game')", page.context);
  await setImmediate();
  assert.equal(dom.victoryDialog.open, false);

  await runInContext('leaveNextGameTable()', page.context);
  assert.deepEqual(requests, ['leave']);
  assert.equal(page.context.state, null);
  assert.equal(transport.roomCode, null);
  assert.equal(dom.landing.hidden, false);
  assert.equal(page.stored.get(activeKey), 'null');
  const remainingHistory = JSON.parse(page.stored.get(historyKey));
  assert.deepEqual(remainingHistory, [previous]);

  const reloaded = startPage({ activeRaw: page.stored.get(activeKey), history: remainingHistory, legacy: target });
  await setImmediate();
  assert.deepEqual(reloaded.calls, []);
  assert.deepEqual(reloaded.shown, []);
});
