import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');

// Use the mounted dispatch/response guards; credential discovery is controlled by
// this fixture's existing delayed token and profile retirement boundaries.
const personalGuardSource = app.slice(app.indexOf('function accountRecoveryError('), app.indexOf('function retireAccountView('))
  + app.slice(app.indexOf('async function personalFetch('), app.indexOf('function isAccountDeleteViewCurrent('));
function installPersonalGate(context) {
  const sessionKey = Object.freeze({}); let access = 'authorized';
  Object.assign(context, { accountHostEpoch: 0, accountViewGeneration: 0, accountDeleteView: null,
    accountDeleteTask: null, accountDiscovery: null, accountAdmission: null, discoveredTarget: 'acct_fixture',
    personalSession: { uid: 'fixture', token: 'fixture', sessionKey },
    isAccountSessionCurrent: session => Boolean(session && session.sessionKey === sessionKey),
    accountRecovery: { currentAccess: () => ({ status: access, uid: 'fixture', targetAccountId: 'acct_fixture' }),
      retire() { access = 'blocked'; }, retireView() {} },
    async personalAccountLease() {
      const profileEpoch = context.awardProfileEpoch, hostEpoch = context.accountHostEpoch, viewGeneration = context.accountViewGeneration;
      const token = await context.currentAccountToken();
      if (!token) return null;
      const session = Object.freeze({ uid: 'fixture', token, sessionKey });
      if (profileEpoch === context.awardProfileEpoch && hostEpoch === context.accountHostEpoch) { context.personalSession = session; access = 'authorized'; }
      return { status: 'authorized', uid: 'fixture', targetAccountId: 'acct_fixture', sessionKey, session, profileEpoch, hostEpoch, viewGeneration };
    },
    renderAccountRecovery() {},
  });
  context.$ ||= selector => context[selector.slice(1)] ||= { hidden: false, value: '', checked: false };
  context.personalAccountToken = async () => (await context.personalAccountLease())?.session.token || null;
  context.registration ||= {};
  context.registration.hasCapturedSession ||= () => false;
  context.myGamesContent ||= { hidden: false };
  context.exportAccountButton ||= { hidden: false }; context.deleteAccountButton ||= { hidden: false };
  context.retireAccountView = () => { context.accountViewGeneration++; context.accountDeleteView = null; context.accountDeleteTask = null; };
  runInContext(personalGuardSource + app.slice(app.indexOf('function retirePrivateSettings('), app.indexOf('subscribeAccountSessionInvalidation(')), context);
}
const segment = (from, to) => app.slice(app.indexOf(from), app.indexOf(to));
const source = segment('function victoryKey(', 'function winnerFromResult(') +
  segment('function resetAwardProfile(', 'function renderSavedTables(');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function browserFixture({ accountToken = async () => 'test-profile' } = {}) {
  const requests = [];
  const unlocked = new Map();
  const context = createContext({
    state: { podCode: 'ABC123', gameResult: { gameId: 'completed-first', saveEligible: true } },
    selectedDeckId: 'deck-first',
    selectedDeckForGame() { return context.selectedDeckId; },
    transport: { seatId: 1, connectionId: 'seat-connection', sessionEpoch: 1 },
    dom: { saveGameButton: {}, victoryDialog: { open: true } },
    currentAccountToken: accountToken,
    googleAccountToken: async () => 'test-profile',
    savedGameKey: null, savingGameKey: null, savedGameMoment: null, awardProfileEpoch: 0,
    accountSkinChoices: [], refreshAccountSkinChoices() { context.skinRefreshes++; }, skinRefreshes: 0,
    findDeckColorsButton: { disabled: false }, retireAccountExport() {},
    unlockedAchievementsByGame: unlocked, dismissedVictoryKeys: new Set(),
    appearanceCatchUp: { reset() { context.catchUpReset = true; } },
    async fetch(path, options) {
      requests.push({ path, headers: options.headers, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ moment: { id: 'late-chapter' }, unlockedAchievements: [{ id: 'settling-in' }] }) };
    },
  });
  installPersonalGate(context);
  runInContext(source, context);
  return { context, requests, unlocked, save: () => runInContext('saveGameToHistory({ automatic: true })', context) };
}

test('an automatic save sends the pinned completion reference and seat credential once', async () => {
  const browser = browserFixture();
  await Promise.all([browser.save(), browser.save()]);
  assert.equal(browser.requests.length, 1);
  const request = browser.requests[0];
  assert.equal(request.path, '/api/account/games');
  assert.equal(request.headers['x-connection-id'], 'seat-connection');
  assert.deepEqual(request.body, { roomCode: 'ABC123', gameId: 'completed-first', deckId: 'deck-first' });
  assert.equal(browser.unlocked.get('completed-first')[0].id, 'settling-in');
  assert.equal(browser.context.skinRefreshes, 0);
});

test('a newly earned step refreshes the private skin choices before the full skin unlock', async () => {
  const browser = browserFixture();
  browser.context.accountSkinChoices = [{ progress: [{ id: 'settling-in', earned: false }] }];
  await browser.save();
  assert.equal(browser.context.skinRefreshes, 1);
});

test('switching rooms while the account token resolves cancels that save', async () => {
  const token = deferred();
  const browser = browserFixture({ accountToken: () => token.promise });
  const pending = browser.save();
  browser.context.state = { podCode: 'DEF456', gameResult: { gameId: 'completed-second', saveEligible: true } };
  browser.context.transport.sessionEpoch++;
  browser.context.transport.connectionId = 'other-seat-connection';
  token.resolve('test-profile');
  assert.equal(await pending, null);
  assert.deepEqual(browser.requests, []);
});

test('the same seat may finish a late save after the next result without showing its reveal on the new game', async () => {
  const token = deferred();
  const browser = browserFixture({ accountToken: () => token.promise });
  const pending = browser.save();
  browser.context.state.gameResult = { gameId: 'completed-second', saveEligible: true };
  browser.context.selectedDeckId = 'deck-second';
  token.resolve('test-profile');
  assert.equal(await pending, null);
  assert.equal(browser.requests[0].body.gameId, 'completed-first');
  assert.equal(browser.requests[0].body.deckId, 'deck-first');
  assert.equal(browser.unlocked.size, 0);
});

test('changing profiles cancels a pending automatic save and clears old reveal state', async () => {
  const token = deferred();
  const browser = browserFixture({ accountToken: () => token.promise });
  const pending = browser.save();
  browser.unlocked.set('old-game', [{ id: 'old-award' }]);
  runInContext('resetAwardProfile()', browser.context);
  token.resolve('first-profile');
  assert.equal(await pending, null);
  assert.equal(browser.requests.length, 0);
  assert.equal(browser.unlocked.size, 0);
  assert.equal(browser.context.catchUpReset, true);
});
