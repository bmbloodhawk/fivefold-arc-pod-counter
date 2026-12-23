import assert from 'node:assert/strict';
import { clearDeckSelection } from './deck-selection.mjs';
import { clearDeckReviewReceipts } from './deck-review-receipts.mjs';
import { clearCommunityAvailability } from './community-availability.mjs';
import { forgetRequestActivity } from './community-request-activity.mjs';
import { forgetVenueFavorites } from './come-play-venue-favorites.mjs';
import { clearDeckGameNotes } from './deck-game-notes.mjs';
import { retireBrowserSubscription } from './game-alert-pause.mjs';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Script, createContext, runInContext } from 'node:vm';
import { createAccountSessionReader } from './account-auth.js';
import { createAccountDeletionRecovery } from './account-deletion-recovery.js';
import { AccountHistory, MemoryAccountHistoryStore } from '../server/src/account-history.js';
import { Competitions } from '../server/src/competitions.js';
import { createRealtimeServer } from '../server/src/app.js';
import { RealtimeAdapter } from './realtime.js';
import * as model from './competition-model.mjs';
import * as spectator from './tournament-spectator.mjs';
import { createTournamentRefresh } from './tournament-refresh.mjs';
import { createAccountScreen, saveRegistrationPreferredName } from './create-account.js';

const appSource = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const hubSource = (await readFile(new URL('./competition-ui.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
const nativeFetch = globalThis.fetch;
function appFunction(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(appSource);
  assert.ok(match, `actual app function ${name}`);
  for (let end = appSource.indexOf('}', match.index); end >= 0; end = appSource.indexOf('}', end + 1)) {
    const value = appSource.slice(match.index, end + 1);
    try { new Script(`(${value})`); return value; } catch { /* Find the full declaration. */ }
  }
  assert.fail(`complete app function ${name}`);
}
function appStatement(prefix) {
  const start = appSource.indexOf(prefix); assert.ok(start >= 0, prefix);
  for (let end = appSource.indexOf(';', start); end >= 0; end = appSource.indexOf(';', end + 1)) {
    const value = appSource.slice(start, end + 1);
    try { new Script(value); return value; } catch { /* Complete statement. */ }
  }
  assert.fail(`complete statement ${prefix}`);
}
function appCallback(prefix) {
  const start = appSource.indexOf(prefix) + prefix.length;
  for (let end = appSource.indexOf('}', start); end >= 0; end = appSource.indexOf('}', end + 1)) {
    const value = appSource.slice(start, end + 1);
    try { new Script(`(${value})`); return value; } catch { /* Complete callback. */ }
  }
  assert.fail(`complete callback ${prefix}`);
}
class Storage {
  values = new Map();
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}
const turn = () => new Promise(resolve => setImmediate(resolve));
function element() {
  const listeners = new Map();
  return { hidden: false, disabled: false, open: true, textContent: '', innerHTML: '', value: '',
    addEventListener(type, listener) { listeners.set(type, listener); },
    click() { return listeners.get('click')?.({ currentTarget: this }); },
    dispatch(type) { return listeners.get(type)?.({ preventDefault() {}, currentTarget: this }); },
    close() { this.open = false; listeners.get('close')?.(); }, showModal() { this.open = true; },
    querySelector() { return element(); }, querySelectorAll() { return []; }, replaceChildren() {}, append() {},
    setAttribute() {}, removeAttribute() {}, remove() {}, focus() {}, prepend() {}, scrollIntoView() {}, reportValidity: () => true,
    classList: { replace() {} },
  };
}
async function mounted(t, { confirm = false, store = new MemoryAccountHistoryStore(), storage = new Storage(), guest = false, initialNotification = true, responseFor } = {}) {
  const history = new AccountHistory({ store });
  const requests = [], order = [], nodes = new Map();
  const owner = { uid: 'owner', getIdToken: async () => 'owner-token' };
  const auth = { currentUser: guest ? null : owner };
  let next;
  const reader = createAccountSessionReader({ load: async () => ({ auth, subscribe(callback) { next = callback; if (initialNotification) callback(auth.currentUser); return () => {}; } }) });
  const backend = createRealtimeServer({ appEnv: 'test', accountHistory: history,
    appearanceSkins: [{ id: 'field-notes', name: 'Field Notes' }],
    competitionStore: new MemoryAccountHistoryStore(),
    competitionEraser: new Competitions({ store: new MemoryAccountHistoryStore() }),
    accountVerifier: { verify: async token => { assert.equal(token, 'owner-token'); return { providerSubject: 'owner' }; } },
  });
  await new Promise(resolve => backend.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${backend.server.address().port}`;
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), ...init }); order.push(String(url));
    const intercepted = await responseFor?.(url, init); if (intercepted) return intercepted;
    return nativeFetch(new URL(url, origin), init);
  };
  const controllerOptions = { storage, fetchImpl, getSession: () => reader.currentSession(),
    getRestoredSession: () => reader.restoredSession(), isSessionCurrent: session => reader.isCurrent(session) };
  const controller = createAccountDeletionRecovery(controllerOptions);
  const sessionStorage = new Storage();
  const context = createContext({ console, URL, URLSearchParams, Promise, Object, Map, Set,
    accountRecovery: controller, createAccountDeletionRecovery: options => createAccountDeletionRecovery({ ...options, ...controllerOptions }),
    currentAccountSession: () => reader.currentSession(), restoredAccountSession: () => reader.restoredSession(),
    isAccountSessionCurrent: session => reader.isCurrent(session), subscribeAccountSessionInvalidation: listener => reader.subscribeInvalidation(listener),
    currentAccountToken: async () => auth.currentUser?.getIdToken(), restoredAccountToken: async () => auth.currentUser?.getIdToken(),
    localStorage: storage, sessionStorage, fetch: fetchImpl,
    clearDeckGameNotes: accountId => clearDeckGameNotes(accountId, context.window),
    clearDeckSelection: accountId => clearDeckSelection(accountId, context.window),
    clearDeckReviewReceipts: accountId => clearDeckReviewReceipts(accountId, context.window),
    clearCommunityAvailability: accountId => clearCommunityAvailability(accountId, context.window),
    forgetRequestActivity, forgetVenueFavorites,
    $: selector => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); }, $$: () => [],
    dom: { createName: element(), joinName: element(), roundLimitMinutes: element(), landing: element(), joinSeatView: element() },
    myGamesDialog: element(), myGamesContent: element(), myGamesStatus: element(), myDecksDialog: element(),
    exportAccountButton: element(), deleteAccountButton: element(), signOutButton: element(), homeSignOutButton: element(), homeAccountMessage: element(),
    awardProfileEpoch: 0, profileLoadAttempt: 0, pendingSignInReturn: null, signOutInFlight: false, signOutAttempt: null, homeAccountSignedIn: true,
    homeEntryProbe: null, pendingIntroductionLink: null, AbortController, privateChallengeRequests: { close() {} }, privateChallengeOptions: {},
    nearbyRequests: { close() {} },
    introductionRequests: { close() {} }, comePlayRequests: { close() {} },
    introductionReportRequests: { close() {} }, nearbyPlayerReportRequests: { close() {} }, nearbyPodReportRequests: { close() {} },
    externalAttendanceRequests: { close() {} },
    comePlayBrowseHomeProbe: null, comePlayBrowseRequests: { close() {} }, refreshComePlayBrowseEntry() {},
    playingNowRequests: { close() {} },
    registration: { hasCapturedSession: () => false, retire() {} },
    document: { createElement: () => element() },
    clears: 0, resetAwardProfile() { context.awardProfileEpoch++; }, clearPrivateDeckState() { context.clears++; }, clearAccountAppearance() {},
    gameAlerts: { reconnect() {} }, retireBrowserSubscription,
    renderHomeAccount(value) { context.homeAccountSignedIn = value; }, applyAccountPreferences() {}, loadSetupDecks: async () => {},
    competitionHub: { authChanged() {} }, showView() {}, showJoinStep() {}, retireAccountExport() {},
    window: { localStorage: storage, sessionStorage, confirm() { order.push('confirm'); return confirm; } },
  });
  const start = appSource.indexOf('// Account recovery host.');
  if (start >= 0) runInContext(appSource.slice(start, appSource.indexOf('// End account recovery host.', start)), context);
  runInContext(appStatement('let decksDialogOpening =') + '\n' + ['refreshHomeEntries', 'finishAccountSignIn', 'restoreSavedAccountSession', 'deleteAccountData', 'resumeAccountDeletion', 'applyAccountDeletionResult'].map(appFunction).join('\n'), context);
  runInContext(appStatement("myGamesDialog.addEventListener('close'") + '\n' + appStatement("myGamesDialog.addEventListener('cancel'"), context);
  t.after(async () => { controller.dispose(); reader.dispose(); backend.server.closeAllConnections(); await new Promise(resolve => backend.server.close(resolve)); });
  return { context, history, store, storage, requests, order, reader, auth, owner, nodes, backend, origin,
    setCredential(user = owner) { auth.currentUser = user; }, notifyUser() { next(auth.currentUser); },
    switchUser(user) { auth.currentUser = user; next(user); } };
}

test('restoration notifies Community once before Home and leaves saved decks for table setup', async t => {
  const f = await mounted(t);
  await f.history.ensureAccount('owner');
  const events = [];
  f.context.competitionHub.authChanged = (signedIn, options) => {
    events.push([signedIn, options?.restored, f.context.currentPersonalAccess().status]);
  };
  f.context.renderHomeAccount = signedIn => { if (signedIn) events.push('home'); };
  f.context.applyAccountPreferences = () => events.push('preferences');
  f.context.loadSetupDecks = async () => { events.push('decks'); };
  await f.context.restoreSavedAccountSession();
  assert.deepEqual(events, [[true, true, 'authorized'], 'home', 'preferences']);
});

function mountProfileSignIn(f, operation) {
  for (const name of ['accountSkinRewards', 'myGamesSignInButton', 'emailSignInButton', 'emailSignInFields', 'forgotPasswordButton', 'createAccountButton',
    'accountPreferredNameField', 'accountDefaultPlayerCountField', 'accountDefaultRoundLimitField', 'accountInterfaceStyleField', 'accountPersonalSkinField',
    'accountUsePersonalSkinField', 'saveAccountPreferencesButton', 'accountEmail', 'accountPassword']) f.context[name] = f.context.$('#' + name);
  Object.assign(f.context, { emailAccountSession: operation, googleAccountSession: operation });
  f.context.resetEmails = 0; f.context.registrations = 0;
  f.context.sendAccountPasswordReset = async () => { f.context.resetEmails++; };
  f.context.registration.open = () => { f.context.registrations++; };
  f.context.registrationReturnView = null; f.context.registrationView = element(); f.context.dom.views = [f.context.dom.landing];
  const legacyEmailGate = appSource.includes('let emailSignInInFlight =') ? appStatement('let emailSignInInFlight =') : '';
  runInContext(appFunction('openSignIn') + '\n' + legacyEmailGate + '\n' + appFunction('signInWithEmailPassword'), f.context);
  runInContext(`myGamesSignInButton.addEventListener('click', ${appCallback("myGamesSignInButton.addEventListener('click', ")});`, f.context);
  runInContext(`emailSignInButton.addEventListener('click', ${appCallback("emailSignInButton.addEventListener('click', ")});`, f.context);
  runInContext(`forgotPasswordButton.addEventListener('click', ${appCallback("forgotPasswordButton.addEventListener('click', ")});`, f.context);
  runInContext(`createAccountButton.addEventListener('click', ${appCallback("createAccountButton.addEventListener('click', ")});`, f.context);
  f.context.openSignIn();
  f.context.accountEmail.value = 'synthetic@example.invalid'; f.context.accountPassword.value = 'synthetic password';
}

for (const method of ['email', 'Google']) test(`profile ${method} sign-in keeps expected transition pending without publishing recovery`, async t => {
  const provider = Promise.withResolvers(), token = Promise.withResolvers(), context = Promise.withResolvers();
  const tokenEntered = Promise.withResolvers(), contextEntered = Promise.withResolvers();
  const f = await mounted(t, { guest: true, responseFor: async url => {
    if (url === '/api/account/deletion-context') { contextEntered.resolve(); await context.promise; }
  } });
  await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  const user = { ...f.owner, getIdToken: () => { tokenEntered.resolve(); return token.promise; } };
  mountProfileSignIn(f, async () => { await provider.promise; f.setCredential(user); return f.reader.currentSession(user); });
  const writes = [], status = f.context.myGamesStatus;
  let text = status.textContent;
  Object.defineProperty(status, 'textContent', { get: () => text, set: value => { text = value; writes.push(value); } });
  const snapshot = () => ({ text: status.textContent, hidden: f.context.$('#accountRecoveryPanel').hidden,
    access: f.context.currentPersonalAccess().status, clears: f.context.clears });
  const clears = f.context.clears, phases = [];
  const signingIn = method === 'email' ? f.context.signInWithEmailPassword() : f.context.myGamesSignInButton.click();
  t.after(async () => { provider.resolve(); token.resolve('owner-token'); context.resolve(); await signingIn; });
  phases.push(snapshot());
  provider.resolve(); await tokenEntered.promise; phases.push(snapshot());
  token.resolve('owner-token'); await contextEntered.promise; phases.push(snapshot());
  context.resolve(); await signingIn;
  assert.deepEqual(phases.map(row => row.text), ['Signing in…', 'Signing in…', 'Signing in…']);
  assert.deepEqual(phases.map(row => row.hidden), [true, true, true]);
  assert.deepEqual(phases.map(row => row.access), ['guest', 'blocked', 'blocked']);
  assert.ok(phases[1].clears > clears, 'Expected transition still clears private state');
  assert.equal(writes.some(value => /session changed|recovery/i.test(value)), false, 'No hard warning is published during the successful pending flow');
  assert.equal(f.context.currentPersonalAccess().status, 'authorized'); assert.equal(f.context.myGamesDialog.open, false);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true); assert.equal(f.storage.length, 0);
});

for (const method of ['email', 'Google']) test(`pending profile ${method} sign-in owns feedback when empty email is resubmitted`, async t => {
  const provider = Promise.withResolvers(); let calls = 0;
  const f = await mounted(t, { guest: true }); await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  mountProfileSignIn(f, async () => { calls++; await provider.promise; f.setCredential(); return f.reader.currentSession(f.owner); });
  const task = method === 'email' ? f.context.signInWithEmailPassword() : f.context.myGamesSignInButton.click();
  t.after(async () => { provider.resolve(); await task; });
  await f.context.emailSignInButton.click(); const revealStatus = f.context.myGamesStatus.textContent;
  f.context.accountPassword.value = ''; await f.context.signInWithEmailPassword();
  await f.context.forgotPasswordButton.click(); f.context.createAccountButton.click();
  const status = f.context.myGamesStatus.textContent;
  const stillOpen = f.context.myGamesDialog.open;
  provider.resolve(); await task;
  assert.equal(revealStatus, 'Signing in…'); assert.equal(status, 'Signing in…'); assert.equal(calls, 1); assert.equal(f.context.myGamesDialog.open, false);
  assert.equal(stillOpen, true); assert.equal(f.context.resetEmails, 0); assert.equal(f.context.registrations, 0);
});

test('Create account remains reachable outside a pending profile sign-in', async t => {
  const f = await mounted(t, { guest: true }); await f.context.restoreSavedAccountSession();
  mountProfileSignIn(f, async () => {}); f.context.createAccountButton.click();
  assert.equal(f.context.registrations, 1); assert.equal(f.context.myGamesDialog.open, false);
});

for (const method of ['email', 'Google']) for (const failure of ['provider', 'token', 'context'])
test(`profile ${method} sign-in ends pending after ${failure} failure`, async t => {
  const f = await mounted(t, { guest: true, responseFor: url => failure === 'context' && url === '/api/account/deletion-context'
    ? new Response('{}', { status: 503 }) : null });
  await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  const user = { ...f.owner, getIdToken: async () => { if (failure === 'token') throw new Error('Token unavailable'); return 'owner-token'; } };
  mountProfileSignIn(f, async () => {
    if (failure === 'provider') throw new Error('Provider unavailable');
    f.setCredential(user); return f.reader.currentSession(user);
  });
  await (method === 'email' ? f.context.signInWithEmailPassword() : f.context.myGamesSignInButton.click());
  assert.equal(f.context.myGamesDialog.open, true); assert.notEqual(f.context.myGamesStatus.textContent, 'Signing in…');
  assert.equal(runInContext('profileSignInUI', f.context), null);
  assert.notEqual(f.context.currentPersonalAccess().status, 'authorized');
  if (failure === 'provider') assert.match(f.context.myGamesStatus.textContent, /Provider unavailable/);
  else {
    assert.match(f.context.myGamesStatus.textContent, /recovery/i);
    assert.equal(f.context.$('#accountRecoveryPanel').hidden, false);
  }
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true); assert.equal(f.storage.length, 0);
});

for (const unsafe of ['missing mapping', 'corrupt intent', 'pending deletion']) test(`profile pending presentation preserves denial for ${unsafe}`, async t => {
  const operation = { deletionId: crypto.randomUUID(), targetAccountId: 'acct_pending', step: 2, status: 'pending' };
  const f = await mounted(t, { guest: true, responseFor: url => unsafe === 'pending deletion' && url === '/api/account/deletion-context'
    ? Response.json({ targetAccountId: operation.targetAccountId, available: false, pendingDeletions: [operation] }) : null });
  if (unsafe === 'corrupt intent') {
    await f.history.ensureAccount('owner'); f.storage.setItem('fivefold-arc:account-deletion:v1:owner:bad', '{}');
  }
  await f.context.restoreSavedAccountSession();
  mountProfileSignIn(f, async () => { f.setCredential(); return f.reader.currentSession(f.owner); });
  await f.context.signInWithEmailPassword();
  assert.equal(f.context.currentPersonalAccess().status, 'blocked'); assert.equal(f.context.myGamesDialog.open, true);
  assert.match(f.context.myGamesStatus.textContent, /recovery/i); assert.equal(runInContext('profileSignInUI', f.context), null);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true);
  if (unsafe === 'missing mapping') assert.equal(await f.history.existingAccount('owner'), null);
  if (unsafe === 'pending deletion') assert.equal(f.context.$('#accountRecoveryPanel').hidden, false);
});

for (const method of ['email', 'Google']) for (const phase of ['provider rejection', 'context completion'])
test(`retired profile ${method} ${phase} cannot overwrite a newer sign-in`, async t => {
  const oldProvider = Promise.withResolvers(), oldContext = Promise.withResolvers(), entered = Promise.withResolvers(), newerProvider = Promise.withResolvers();
  let contextCount = 0;
  const f = await mounted(t, { guest: true, responseFor: async url => {
    if (phase === 'context completion' && url === '/api/account/deletion-context' && ++contextCount === 1) { entered.resolve(); await oldContext.promise; }
  } });
  await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  mountProfileSignIn(f, async () => {
    if (phase === 'provider rejection') await oldProvider.promise;
    f.setCredential(); return f.reader.currentSession(f.owner);
  });
  const oldTask = method === 'email' ? f.context.signInWithEmailPassword() : f.context.myGamesSignInButton.click();
  if (phase === 'context completion') await entered.promise;
  f.context.myGamesDialog.close(); f.context.openSignIn();
  f.context.googleAccountSession = async () => { await newerProvider.promise; f.setCredential(); return f.reader.currentSession(f.owner); };
  const newerTask = f.context.myGamesSignInButton.click();
  f.context.myGamesStatus.textContent = 'Newer sign-in status';
  t.after(async () => { oldProvider.resolve(); oldContext.resolve(); newerProvider.resolve(); await Promise.allSettled([oldTask, newerTask]); });
  if (phase === 'provider rejection') oldProvider.reject(new Error('Old provider failure')); else oldContext.resolve();
  await oldTask;
  assert.equal(f.context.myGamesStatus.textContent, 'Newer sign-in status'); assert.equal(f.context.myGamesDialog.open, true);
  assert.equal(runInContext('ownsProfileSignInUI()', f.context), true, 'Old cleanup retains the newer pending owner');
  newerProvider.resolve(); await newerTask;
  assert.equal(f.context.currentPersonalAccess().status, 'authorized'); assert.equal(f.context.myGamesDialog.open, false);
});

for (const method of ['email', 'Google']) test(`retired profile ${method} provider success cannot complete a newer opening`, async t => {
  const oldProvider = Promise.withResolvers(), newerProvider = Promise.withResolvers();
  const f = await mounted(t, { guest: true }); await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  mountProfileSignIn(f, async () => { await oldProvider.promise; f.setCredential(); return f.reader.currentSession(f.owner); });
  const oldTask = method === 'email' ? f.context.signInWithEmailPassword() : f.context.myGamesSignInButton.click();
  f.context.myGamesDialog.close(); f.context.openSignIn();
  f.context.accountPassword.value = 'Newer draft';
  f.context.googleAccountSession = async () => { await newerProvider.promise; f.setCredential(); return f.reader.currentSession(f.owner); };
  const newerTask = f.context.myGamesSignInButton.click();
  oldProvider.resolve(); await oldTask;
  assert.equal(f.context.myGamesDialog.open, true); assert.equal(f.context.accountPassword.value, 'Newer draft');
  assert.equal(runInContext('ownsProfileSignInUI()', f.context), true); assert.equal(f.requests.length, 0);
  f.context.myGamesDialog.close(); newerProvider.resolve(); await newerTask;
  assert.equal(f.requests.length, 0); assert.equal(runInContext('profileSignInUI', f.context), null);
});

for (const uid of ['owner', 'other']) test(`pending profile sign-in exposes a real replacement with uid=${uid}`, async t => {
  const token = Promise.withResolvers(), entered = Promise.withResolvers();
  const f = await mounted(t, { guest: true }); await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  const user = { ...f.owner, getIdToken: () => { entered.resolve(); return token.promise; } };
  mountProfileSignIn(f, async () => { f.setCredential(user); return f.reader.currentSession(user); });
  const task = f.context.signInWithEmailPassword(); await entered.promise;
  const clears = f.context.clears; f.switchUser({ uid, getIdToken: async () => 'replacement-token' });
  const status = f.context.myGamesStatus.textContent, hidden = f.context.$('#accountRecoveryPanel').hidden;
  token.resolve('owner-token'); await task;
  assert.match(status, /Account session changed/); assert.equal(hidden, false); assert.ok(f.context.clears > clears);
  assert.equal(f.context.myGamesStatus.textContent, status); assert.equal(f.context.currentPersonalAccess().status, 'blocked');
  assert.equal(f.requests.length, 0); assert.equal(runInContext('profileSignInUI', f.context), null);
});

test('completed profile sign-in does not hide a later real session loss', async t => {
  const f = await mounted(t, { guest: true }); await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession();
  mountProfileSignIn(f, async () => { f.setCredential(); return f.reader.currentSession(f.owner); });
  await f.context.signInWithEmailPassword(); const lease = await f.context.personalAccountLease();
  f.context.$('#accountPreferredName').value = 'Private name';
  const clears = f.context.clears; f.switchUser(null);
  assert.match(f.context.myGamesStatus.textContent, /Account session changed/); assert.equal(f.context.$('#accountRecoveryPanel').hidden, false);
  assert.equal(f.context.$('#accountPreferredName').value, ''); assert.ok(f.context.clears > clears);
  assert.equal(f.context.isPersonalLeaseCurrent(lease), false); assert.equal(runInContext('profileSignInUI', f.context), null);
});

for (const observerFirst of [false, true]) test(`fresh sign-in discovers the current credential with observer first=${observerFirst}`, async t => {
  const f = await mounted(t, { guest: true }), accountId = await f.history.ensureAccount('owner');
  await f.context.restoreSavedAccountSession(); assert.equal(f.context.currentPersonalAccess().status, 'guest');
  const restored = [];
  f.context.gameAlerts.reconnect = () => restored.push(f.context.currentPersonalAccess().targetAccountId);
  let deckReads = 0;
  f.context.loadSetupDecks = async () => { deckReads++; };
  f.setCredential(); if (observerFirst) f.notifyUser();
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await f.context.finishAccountSignIn(session);
  if (!observerFirst) f.notifyUser();
  assert.deepEqual(restored, [accountId]);
  assert.equal(deckReads, 0);
  assert.equal(f.context.currentPersonalAccess().status, 'authorized');
  assert.equal(f.context.currentPersonalAccess().targetAccountId, accountId); assert.equal(f.context.myGamesDialog.open, false);
  assert.deepEqual(f.requests.map(row => row.url), ['/api/account/deletion-context', '/api/account/preferences']);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true); assert.equal(f.storage.length, 0);
});

test('returning from sign-in to the Join form still loads saved decks before showing the chosen step', async t => {
  const f = await mounted(t), events = [], { context } = f;
  await f.history.ensureAccount('owner');
  context.pendingSignInReturn = { view: 'join', code: 'CEDAR', step: 4 };
  context.$('#podCode').value = 'cedar';
  context.loadSetupDecks = async () => { events.push('decks'); };
  context.showView = view => events.push(view === context.dom.joinSeatView ? 'join' : 'home');
  context.showJoinStep = step => events.push(step);
  const session = await context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await context.finishAccountSignIn(session);
  assert.deepEqual(events, ['decks', 'join', 4]);
});

test('fresh sign-in retries a resolved failed discovery for the same credential', async t => {
  let unavailable = true;
  const f = await mounted(t, { responseFor: url => url === '/api/account/deletion-context' && unavailable ? new Response('{}', { status: 503 }) : null });
  const accountId = await f.history.ensureAccount('owner');
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await assert.rejects(f.context.finishAccountSignIn(session), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  unavailable = false;
  await f.context.finishAccountSignIn(session);
  assert.equal(f.context.currentPersonalAccess().targetAccountId, accountId); assert.equal(f.context.currentPersonalAccess().status, 'authorized');
  assert.deepEqual(f.requests.map(row => row.url), ['/api/account/deletion-context', '/api/account/deletion-context', '/api/account/preferences']);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true);
});

for (const unsafe of ['missing mapping', 'corrupt intent', 'unavailable context']) test(`fresh sign-in stays blocked for ${unsafe} without account admission`, async t => {
  const f = await mounted(t, { guest: true, responseFor: url => unsafe === 'unavailable context' && url === '/api/account/deletion-context' ? new Response('{}', { status: 503 }) : null });
  if (unsafe !== 'missing mapping') await f.history.ensureAccount('owner');
  await f.context.restoreSavedAccountSession(); f.setCredential();
  if (unsafe === 'corrupt intent') f.storage.setItem('fivefold-arc:account-deletion:v1:owner:bad', '{}');
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await assert.rejects(f.context.finishAccountSignIn(session), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  assert.equal(f.context.currentPersonalAccess().status, 'blocked'); assert.equal(f.context.myGamesDialog.open, true);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true);
  if (unsafe === 'missing mapping') assert.equal(await f.history.existingAccount('owner'), null);
});

for (const timing of ['before discovery', 'during discovery']) test(`fresh sign-in rejects a replacement User object ${timing}`, async t => {
  const f = await mounted(t, { guest: true }); await f.history.ensureAccount('owner'); await f.context.restoreSavedAccountSession(); f.setCredential();
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  if (timing === 'during discovery') f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  if (timing === 'before discovery') f.switchUser({ ...f.owner });
  const finishing = f.context.finishAccountSignIn(session);
  if (timing === 'during discovery') { await entered.promise; f.switchUser({ ...f.owner }); release.resolve(); }
  await finishing.catch(() => {});
  assert.notEqual(f.context.currentPersonalAccess().status, 'authorized');
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  if (timing === 'before discovery') assert.equal(f.requests.length, 0);
});

test('fresh sign-in leaves a pending deletion blocked without resuming it', async t => {
  const operation = { deletionId: crypto.randomUUID(), targetAccountId: 'acct_pending', step: 2, status: 'pending' };
  const f = await mounted(t, { guest: true, responseFor: url => url === '/api/account/deletion-context'
    ? Response.json({ targetAccountId: operation.targetAccountId, available: false, pendingDeletions: [operation] }) : null });
  await f.context.restoreSavedAccountSession(); f.setCredential();
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await assert.rejects(f.context.finishAccountSignIn(session), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  assert.equal(f.context.currentPersonalAccess().status, 'blocked'); assert.equal(f.storage.length, 0);
  assert.deepEqual(f.requests.map(row => row.url), ['/api/account/deletion-context']);
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true);
});

// Exercise the real profile entry and acquisition path. The controlled history
// marker stops before rendering, so these checks make no profile-renderer claim.
function mountProfileEntry(f) {
  for (const name of ['accountSkinRewards', 'myGamesSignInButton', 'emailSignInButton', 'emailSignInFields', 'forgotPasswordButton', 'createAccountButton',
    'accountPreferredNameField', 'accountDefaultPlayerCountField', 'accountDefaultRoundLimitField', 'accountInterfaceStyleField', 'accountPersonalSkinField',
    'accountUsePersonalSkinField', 'saveAccountPreferencesButton', 'accountPassword']) f.context[name] = f.context.$('#' + name);
  runInContext(['prepareProfileLoading', 'showMyGames', 'openMyProfile'].map(appFunction).join('\n'), f.context);
}
const profileBoundary = url => { if (url === '/api/account/history') throw new Error('PROFILE_HISTORY_READ_REACHED'); };
async function openProfileBoundary(f) { f.context.openMyProfile(); await turn(); }

test('profile after fresh sign-in opens repeatedly before the auth observer catches up', async t => {
  const f = await mounted(t, { guest: true, responseFor: profileBoundary }); await f.history.ensureAccount('owner');
  await f.context.restoreSavedAccountSession(); f.setCredential();
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await f.context.finishAccountSignIn(session); mountProfileEntry(f);
  for (let count = 1; count <= 2; count++) {
    await openProfileBoundary(f);
    assert.equal(f.context.myGamesStatus.textContent, 'PROFILE_HISTORY_READ_REACHED');
    assert.equal(f.requests.filter(row => row.url === '/api/account/history').length, count);
  }
  const refreshed = await f.context.discoverPersonalAccount({ restore: true, fresh: true });
  assert.equal(refreshed.phase, 'ready');
  assert.equal(f.requests.filter(row => row.url === '/api/account/deletion-context').length, 2, 'Fresh reconciliation also uses the current pair');
  assert.equal(f.context.currentPersonalAccess().status, 'authorized');
  assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true); assert.equal(f.storage.length, 0);
});

test('initial profile acquisition still waits for its first restoration notification', async t => {
  const f = await mounted(t, { initialNotification: false, responseFor: profileBoundary }); await f.history.ensureAccount('owner'); mountProfileEntry(f);
  await openProfileBoundary(f); assert.equal(f.requests.length, 0); assert.equal(f.context.myGamesStatus.textContent, 'Loading your profile…');
  f.notifyUser();
  await eventually(() => f.context.myGamesStatus.textContent === 'PROFILE_HISTORY_READ_REACHED');
  assert.equal(f.requests.filter(row => row.url === '/api/account/history').length, 1);
});

for (const replacement of ['same UID', 'different UID']) for (const timing of ['before acquisition', 'during token'])
test(`profile acquisition rejects ${replacement} replacement ${timing}`, async t => {
  const f = await mounted(t, { guest: true, responseFor: profileBoundary }); await f.history.ensureAccount('owner');
  await f.context.restoreSavedAccountSession(); f.setCredential();
  await f.context.finishAccountSignIn(await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner)));
  const previous = f.context.currentPersonalAccess(), entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve('owner-token'));
  mountProfileEntry(f);
  const next = { ...f.owner, uid: replacement === 'same UID' ? 'owner' : 'other', getIdToken: async () => 'replacement-token' };
  if (timing === 'before acquisition') f.setCredential(next);
  else f.owner.getIdToken = () => { entered.resolve(); return release.promise; };
  f.context.openMyProfile();
  if (timing === 'during token') { await entered.promise; f.setCredential(next); release.resolve('owner-token'); }
  await turn();
  assert.equal(f.requests.some(row => row.url === '/api/account/history'), false);
  assert.equal(f.context.isPersonalLeaseCurrent(previous), false); assert.notEqual(f.context.currentPersonalAccess().status, 'authorized');
});

for (const blocked of ['missing mapping', 'corrupt intent', 'context503', 'pending deletion'])
test(`blocked profile remains unavailable after current-identity acquisition: ${blocked}`, async t => {
  const operation = { deletionId: crypto.randomUUID(), targetAccountId: 'acct_pending', step: 2, status: 'pending' };
  const f = await mounted(t, { guest: true, responseFor: url => {
    if (url === '/api/account/deletion-context' && blocked === 'context503') return new Response('{}', { status: 503 });
    if (url === '/api/account/deletion-context' && blocked === 'pending deletion') return Response.json({ targetAccountId: operation.targetAccountId, available: false, pendingDeletions: [operation] });
    return profileBoundary(url);
  } });
  if (blocked !== 'missing mapping') await f.history.ensureAccount('owner');
  await f.context.restoreSavedAccountSession(); f.setCredential();
  if (blocked === 'corrupt intent') f.storage.setItem('fivefold-arc:account-deletion:v1:owner:bad', '{}');
  const session = await f.context.acquireAccountSignIn(() => f.reader.currentSession(f.owner));
  await assert.rejects(f.context.finishAccountSignIn(session), { code: 'ACCOUNT_RECOVERY_BLOCKED' }); mountProfileEntry(f);
  await openProfileBoundary(f);
  assert.match(f.context.myGamesStatus.textContent, /Open Account recovery/);
  assert.equal(f.requests.some(row => row.url === '/api/account/history' || row.url === '/api/account/preferences'), false);
  assert.equal(f.context.currentPersonalAccess().status, 'blocked'); assert.equal(f.requests.every(row => !row.method || row.method === 'GET'), true);
  if (blocked === 'missing mapping') assert.equal(await f.history.existingAccount('owner'), null);
});

function actualHub(f, transport, onCompetitionContext = () => {}, location = { hash: '', pathname: '/', search: '' }) {
  const doc = { hidden: false, querySelector: selector => f.context.$(selector), addEventListener() {} };
  const context = createContext({ ...model, ...spectator, document: doc, window: { addEventListener() {} },
    localStorage: f.storage, sessionStorage: f.context.sessionStorage, location, history: { replaceState() { location.hash = ''; } },
    createTournamentRefresh, AbortController, URLSearchParams, crypto, TextEncoder,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    fetch: f.context.fetch,
  });
  // Expose the actual pending setter only to drive deliberate group selection in this VM harness.
  const createHub = runInContext(hubSource.replace(/^import .*;\n/gm, '').replace('export function createCompetitionHub', 'function createCompetitionHub')
    .replace('    init, isOpen:', '    __setPendingForTest: setPending, __pendingForTest: () => pending, init, isOpen:') + '\ncreateCompetitionHub;', context);
  return createHub({ getSession: () => ({ code: transport.roomCode, seatId: transport.seatId, connectionId: transport.connectionId, sessionEpoch: transport.sessionEpoch, snapshot: transport.snapshot }),
    getPendingSeatAssociation: () => f.context.currentSeatAssociation(),
    getAccountAccess: () => f.context.currentPersonalAccess(), getAccountToken: lease => f.context.personalAccountToken(lease),
    isAccountAccessCurrent: lease => f.context.isPersonalLeaseCurrent(lease), getPreferredName: () => '', onCompetitionContext,
  });
}
class LoopbackEventSource extends EventTarget {
  controller = new AbortController();
  constructor(url) {
    super(); this.url = url;
    this.done = this.read(url).catch(error => { if (!this.controller.signal.aborted) this.dispatchEvent(new Event('error')); });
  }
  async read(url) {
    const response = await nativeFetch(url, { signal: this.controller.signal });
    assert.equal(response.status, 200); this.dispatchEvent(new Event('open'));
    const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = '';
    while (!this.controller.signal.aborted) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
        const type = /^event: ?(.+)$/m.exec(frame)?.[1] || 'message';
        const data = [...frame.matchAll(/^data: ?(.*)$/gm)].map(match => match[1]).join('\n');
        if (data) this.dispatchEvent(new MessageEvent(type, { data }));
      }
    }
  }
  close() { this.controller.abort(); }
}
async function eventually(predicate) {
  for (let i = 0; i < 100; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(predicate(), 'local transport condition settled');
}

function mountPreferenceSave(f) {
  for (const id of ['accountPreferredName', 'accountDefaultPlayerCount', 'accountDefaultRoundLimit', 'accountPersonalSkin', 'accountUsePersonalSkin']) f.context[id] = f.context.$('#' + id);
  f.context.accountDefaultPlayerCount.value = '4'; f.context.interfaceStyle = 'dial';
  f.context.applySelectedAppearance = () => {}; f.context.accountPreferences = null;
  runInContext(appFunction('saveAccountPreferences'), f.context);
}

for (const target of ['unchanged', 'replacement', 'unverified']) test(`mounted Settings prepare handles ${target} target before any confirmation or editable data crosses targets`, async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner');
  await f.context.personalAccountLease(); mountPreferenceSave(f);
  f.context.accountPreferredName.value = 'Private A draft'; f.context.$('#accountPreferredNameField').hidden = false;
  f.context.$('#saveAccountPreferencesButton').hidden = false; f.context.myGamesContent.hidden = false;
  let b;
  if (target === 'replacement') {
    await f.history.detachDeletionTarget('owner', a); b = await f.history.ensureAccount('owner');
  } else if (target === 'unverified') {
    f.backend.server.prependListener('request', (req, res) => { if (req.url === '/api/account/deletion-context') req.socket.destroy(); });
  }
  runInContext(appStatement("deleteAccountButton.addEventListener('click'"), f.context);
  f.context.deleteAccountButton.click(); await runInContext('accountDeleteTask', f.context).catch(() => {});
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
  if (target === 'unchanged') {
    assert.ok(f.order.includes('confirm')); assert.equal(f.context.accountPreferredName.value, 'Private A draft');
    await f.context.saveAccountPreferences();
    assert.equal(JSON.parse(f.requests.find(r => r.method === 'PUT').body).preferredName, 'Private A draft');
  } else {
    assert.equal(f.order.includes('confirm'), false);
    assert.equal(f.context.$('#saveAccountPreferencesButton').hidden, true);
    assert.equal(f.context.$('#accountPreferredNameField').hidden, true);
    assert.equal(f.context.accountPreferredName.value, ''); assert.equal(f.context.myGamesContent.hidden, true);
    if (b) assert.equal(f.context.currentPersonalAccess().targetAccountId, b);
    else assert.equal(f.context.currentPersonalAccess().status, 'blocked');
    assert.equal(f.requests.some(r => r.method === 'PUT'), false);
  }
});

test('a superseded Settings prepare releases the same target after newer discovery', async t => {
  const f = await mounted(t, { confirm: true }), target = await f.history.ensureAccount('owner');
  await f.context.personalAccountLease(); mountPreferenceSave(f);
  f.context.accountPreferredName.value = 'Same owner draft';
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  let delay = true;
  f.backend.server.prependListener('request', (req, res) => {
    if (!delay || req.url !== '/api/account/deletion-context') return;
    delay = false;
    const end = res.end.bind(res);
    res.end = (...args) => { held.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  runInContext(appStatement("deleteAccountButton.addEventListener('click'"), f.context);
  f.context.deleteAccountButton.click();
  const preparation = runInContext('accountDeleteTask', f.context);
  await held.promise;
  const discover = f.context.discoverPersonalAccount; let retry;
  f.context.discoverPersonalAccount = (...args) => (retry = discover(...args));
  runInContext(appStatement("$('#retryAccountRecoveryButton').addEventListener('click'"), f.context);
  f.context.$('#retryAccountRecoveryButton').click(); await retry;
  release.resolve(); await preparation.catch(() => {});
  assert.equal(f.order.includes('confirm'), false);
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
  assert.equal(f.context.currentPersonalAccess().targetAccountId, target);
  await f.context.saveAccountPreferences();
  assert.equal(JSON.parse(f.requests.find(row => row.method === 'PUT').body).preferredName, 'Same owner draft');
});

test('mounted host blocks private dispatch during disagreement with strict controller observation', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner');
  await f.context.personalAccountLease(); mountPreferenceSave(f);
  f.context.accountPreferredName.value = 'Private A draft';
  await f.history.detachDeletionTarget('owner', a); const b = await f.history.ensureAccount('owner');
  const observation = await runInContext('accountRecovery.reconcile()', f.context);
  assert.equal(observation.targetAccountId, b);
  await f.context.saveAccountPreferences();
  assert.equal(f.requests.some(r => r.method === 'PUT'), false);
  assert.equal(f.context.currentPersonalAccess().status, 'blocked');
});

for (const stage of ['initial', 'confirmed']) for (const replacement of [false, true])
  test(`mounted Settings settles a ${stage} credential failure with ${replacement ? 'replacement B' : 'current A'}`, async t => {
    const f = await mounted(t), a = await f.history.ensureAccount('owner');
    await f.context.personalAccountLease();
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const user = f.auth.currentUser, normalToken = user.getIdToken;
    const failNextCredential = () => { user.getIdToken = () => { user.getIdToken = normalToken; entered.resolve(); return release.promise; }; };
    if (stage === 'initial') failNextCredential();
    else f.context.window.confirm = () => { f.order.push('confirm'); failNextCredential(); return true; };
    runInContext(appStatement("deleteAccountButton.addEventListener('click'"), f.context);
    f.context.deleteAccountButton.click(); const task = runInContext('accountDeleteTask', f.context);
    await entered.promise; let target = a;
    if (replacement) {
      await f.history.detachDeletionTarget('owner', a); target = await f.history.ensureAccount('owner');
      await f.context.discoverPersonalAccount({ fresh: true });
      f.context.myGamesStatus.textContent = 'B status'; f.context.$('#accountPreferredName').value = 'B draft';
    }
    release.reject(new Error('Credential unavailable')); await task.catch(() => {}); await turn();
    assert.equal(f.order.includes('confirm'), stage === 'confirmed');
    assert.equal(runInContext('accountDeleteView', f.context), null); assert.equal(runInContext('accountDeleteTask', f.context), null);
    assert.equal(f.context.currentPersonalAccess().targetAccountId, target);
    assert.equal(f.requests.some(r => r.method === 'DELETE'), false); assert.equal(f.storage.length, 0);
    if (replacement) {
      assert.equal(f.context.myGamesStatus.textContent, 'B status'); assert.equal(f.context.$('#accountPreferredName').value, 'B draft');
    } else {
      assert.match(f.context.myGamesStatus.textContent, stage === 'initial' ? /Credential unavailable/ : /could not start|did not start/i);
    }
  });

for (const close of [false, true]) test(`mounted preference acquisition credential rejection protects the ${close ? 'reopened' : 'current'} Profile`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease(); mountPreferenceSave(f);
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.auth.currentUser.getIdToken = () => { entered.resolve(); return release.promise; };
  const saving = f.context.saveAccountPreferences(); await entered.promise;
  if (close) { f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); f.context.myGamesStatus.textContent = 'New Profile'; }
  release.reject(new Error('Credential unavailable')); await saving;
  assert.equal(f.context.myGamesStatus.textContent, close ? 'New Profile' : 'Credential unavailable');
  assert.equal(f.requests.some(r => r.method === 'PUT'), false);
});

test('mounted Settings prepare still retires A when its fresh observation settles after Close', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner');
  await f.context.personalAccountLease(); mountPreferenceSave(f);
  f.context.accountPreferredName.value = 'A draft'; f.context.$('#saveAccountPreferencesButton').hidden = false;
  await f.history.detachDeletionTarget('owner', a); const b = await f.history.ensureAccount('owner');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const oldPrepare = f.context.deleteAccountData(); await entered.promise;
  f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); release.resolve(); await oldPrepare;
  assert.equal(f.context.accountPreferredName.value, ''); assert.equal(f.context.$('#saveAccountPreferencesButton').hidden, true);
  assert.equal(f.context.currentPersonalAccess().targetAccountId, b);
  assert.equal(f.order.includes('confirm'), false); assert.equal(f.requests.some(r => r.method === 'DELETE'), false);
});

for (const surface of ['Profile', 'My Decks']) for (const transition of [
  'observed guest', 'sampled guest', 'acknowledged', 'guest then B', 'guest then rejection',
  'reopened after guest', 'opened during pending', 'reopened before acknowledgement', 'direct B',
]) test(`mounted sign-out acknowledges only the original ${surface}: ${transition}`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  f.context.myGamesDialog.open = false; f.context.myDecksDialog.open = false;
  let checkedList = true;
  f.context.libraryCheck = { clear() { checkedList = false; } };
  f.context.deckEditorOpen = false; f.context.showDeckLibrary = () => {}; f.context.showMyDecks = async () => {};
  runInContext(appFunction('openMyDecks') + '\n' + appFunction('signOut'), f.context);
  runInContext(appStatement("myDecksDialog.addEventListener('close'"), f.context);
  const profile = surface === 'Profile', dialog = profile ? f.context.myGamesDialog : f.context.myDecksDialog;
  function openOrigin() {
    if (profile) dialog.showModal();
    else { checkedList = true; f.context.openMyDecks(); assert.equal(checkedList, false); }
  }
  if (transition !== 'opened during pending') openOrigin();
  const acknowledgement = Promise.withResolvers();
  f.context.signOutAccount = () => acknowledgement.promise;
  const actualSignOut = f.context.signOut; let pending;
  f.context.signOut = () => (pending = actualSignOut());
  const button = profile && dialog.open ? 'signOutButton' : 'homeSignOutButton';
  runInContext(appStatement(button + ".addEventListener('click'"), f.context); f.context[button].click();
  if (transition === 'sampled guest') f.auth.currentUser = null;
  else if (transition === 'opened during pending') openOrigin();
  else if (transition === 'reopened before acknowledgement') { dialog.close(); openOrigin(); }
  else if (!['acknowledged', 'direct B'].includes(transition)) f.switchUser(null);
  assert.equal(dialog.open, true, 'Provider notification alone must not close an origin before acknowledgement.');
  if (transition === 'reopened after guest') { dialog.close(); openOrigin(); }
  if (['direct B', 'guest then B'].includes(transition)) {
    f.switchUser({ uid: 'next', getIdToken: async () => 'next-token' });
    f.context.myGamesStatus.textContent = 'Replacement status'; f.context.signOutButton.disabled = true;
  }
  if (transition === 'guest then rejection') acknowledgement.reject(new Error('Provider refused'));
  else acknowledgement.resolve();
  await pending;
  assert.equal(dialog.open, !['observed guest', 'sampled guest', 'acknowledged'].includes(transition));
  if (['direct B', 'guest then B'].includes(transition)) {
    assert.equal(f.context.myGamesStatus.textContent, 'Replacement status'); assert.equal(f.context.signOutButton.disabled, true);
  }
});

for (const change of ['current', 'reopened Profile', 'new provider without notification']) test(`sign-out rechecks its origin after a held guest acknowledgement read: ${change}`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  f.context.myDecksDialog.open = false;
  const provider = Promise.withResolvers(), entered = Promise.withResolvers(), release = Promise.withResolvers();
  const read = f.context.currentAccountSession;
  f.context.currentAccountSession = async () => {
    const guest = await read(); assert.equal(guest, null);
    entered.resolve(); await release.promise; return guest;
  };
  f.context.signOutAccount = () => provider.promise;
  runInContext(appFunction('signOut'), f.context);
  const pending = f.context.signOut(); f.switchUser(null); provider.resolve(); await entered.promise;
  if (change === 'reopened Profile') { f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); }
  if (change === 'new provider without notification') f.auth.currentUser = { uid: 'next', getIdToken: async () => 'next-token' };
  release.resolve(); await pending;
  assert.equal(f.context.myGamesDialog.open, change !== 'current');
  const confirmedGuest = change !== 'new provider without notification';
  assert.equal(f.context.currentPersonalAccess().status, confirmedGuest ? 'guest' : 'blocked');
  assert.equal(f.context.$('#accountRecoveryPanel').hidden, confirmedGuest);
});

for (const outcome of ['failure', 'success']) test(`mounted Sign out ${outcome} after Profile Close and reopen releases account controls`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const provider = Promise.withResolvers(); let calls = 0;
  f.context.signOutAccount = async () => { if (++calls === 1) await provider.promise; };
  runInContext(appFunction('signOut'), f.context);
  f.context.myGamesContent.innerHTML = 'Owned draft';
  const signingOut = f.context.signOut(); await turn(); f.context.myGamesDialog.close();
  f.context.myGamesDialog.showModal(); f.context.myGamesStatus.textContent = 'Reopened profile';
  if (outcome === 'failure') provider.reject(new Error('provider failed')); else provider.resolve();
  await signingOut;
  assert.equal(f.context.signOutButton.disabled, false); assert.equal(f.context.homeSignOutButton.textContent, 'Sign out');
  assert.equal(f.context.homeAccountSignedIn, outcome === 'failure');
  if (outcome === 'failure') {
    assert.equal(f.context.homeSignOutButton.disabled, false); assert.equal(f.context.clears, 0);
    assert.equal(f.context.myGamesContent.innerHTML, 'Owned draft'); assert.equal(f.context.myGamesStatus.textContent, 'Reopened profile');
    assert.match(f.context.homeAccountMessage.textContent, /provider failed/);
    await f.context.signOut(); assert.equal(calls, 2); assert.equal(f.context.homeAccountSignedIn, false);
  } else {
    assert.ok(f.context.clears > 0); assert.equal(f.context.myGamesContent.hidden, true);
  }
});

for (const result of ['complete', 'unknown']) test(`mounted Resume of A with available B repaints only its exact ${result} operation`, async t => {
  const f = await mounted(t, { confirm: true }), a = await f.history.ensureAccount('owner');
  await f.history.createDeck(a, { commanderName: 'A' });
  const decksPath = `account-history/decks/${a}.json`;
  const update = f.store.update.bind(f.store);
  let failPurge = true, purgeFailures = 0;
  f.store.update = (path, change) => path === decksPath ? update(path, current => {
    const next = change(current);
    if (failPurge && next === null) { purgeFailures++; throw new Error('temporarily unavailable'); }
    return next;
  }) : update(path, change);
  await f.context.deleteAccountData();
  assert.equal(purgeFailures, 1);
  const intent = JSON.parse([...f.storage.values.values()][0]);
  await f.history.detachDeletionTarget('owner', a); const b = await f.history.ensureAccount('owner');
  const ops = f.context.$('#accountRecoveryOperations');
  ops.children = []; ops.replaceChildren = () => { ops.children = []; }; ops.append = node => ops.children.push(node);
  await f.context.discoverPersonalAccount({ fresh: true }); assert.equal(ops.children.length, 1);
  const bLease = f.context.currentPersonalAccess(); assert.equal(bLease.targetAccountId, b);
  const oldButton = ops.children[0];
  mountPreferenceSave(f); f.context.accountPreferredName.value = 'B draft'; f.context.myGamesStatus.textContent = 'B profile';
  f.context.$('#saveAccountPreferencesButton').hidden = false;
  failPurge = result === 'unknown';
  // Observe settlement of the actual click callback, including its outer catch.
  const resume = f.context.resumeAccountDeletion; let settled;
  f.context.resumeAccountDeletion = (...args) => (settled = resume(...args));
  oldButton.click(); await settled.catch(() => {}); await turn();
  assert.equal(purgeFailures, result === 'complete' ? 1 : 2);
  assert.equal(ops.children.length, result === 'complete' ? 0 : 1);
  assert.equal(f.context.$('#accountRecoveryPanel').hidden, result === 'complete');
  assert.equal(runInContext('accountDeleteView', f.context), null);
  assert.equal(f.context.isPersonalLeaseCurrent(bLease), true);
  assert.equal(f.context.accountPreferredName.value, 'B draft'); assert.equal(f.context.myGamesStatus.textContent, 'B profile');
  assert.equal(f.context.$('#saveAccountPreferencesButton').hidden, false);
  assert.equal(await f.history.existingAccount('owner'), b);
  if (result === 'complete') {
    oldButton.click(); await assert.doesNotReject(settled); await turn();
    assert.equal(f.context.myGamesStatus.textContent, 'B profile');
    assert.equal(f.requests.filter(r => r.method === 'DELETE').length, 2);
  } else {
    assert.deepEqual(JSON.parse([...f.storage.values.values()][0]), intent);
    assert.equal(ops.children[0].textContent, 'Check and resume account deletion');
  }
});

for (const close of [false, true]) test(`mounted deliberate Setup settles its second GET in the ${close ? 'reopened' : 'original'} Profile`, async t => {
  const f = await mounted(t), entered = Promise.withResolvers(), release = Promise.withResolvers(); let reads = 0, opens = 0;
  t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context' || ++reads !== 2) return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  f.context.showMyGames = () => opens++;
  runInContext(appStatement("$('#setupAccountButton').addEventListener('click'"), f.context);
  const acquire = f.context.personalAccountLease; let pending;
  f.context.personalAccountLease = (...args) => (pending = acquire(...args));
  f.context.$('#setupAccountButton').click(); await entered.promise;
  assert.ok(await f.history.existingAccount('owner'));
  if (close) { f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); f.context.myGamesStatus.textContent = 'New Profile'; }
  release.resolve(); await pending.catch(() => {}); await turn();
  assert.equal(opens, close ? 0 : 1); assert.equal(f.requests.filter(r => r.url === '/api/account/preferences').length, 1);
  if (close) assert.equal(f.context.myGamesStatus.textContent, 'New Profile');
});

for (const close of [false, true]) test(`mounted failed creating request after ${close ? 'Close and reopen' : 'current Setup'} keeps the result with the initiating view`, async t => {
  const f = await mounted(t), entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/preferences') return;
    res.end = () => { entered.resolve(); void release.promise.then(() => req.socket.destroy()); return res; };
  });
  f.context.showMyGames = () => assert.fail('A lost creation response cannot open a Profile.');
  runInContext(appStatement("$('#setupAccountButton').addEventListener('click'"), f.context);
  const acquire = f.context.personalAccountLease; let pending;
  f.context.personalAccountLease = (...args) => (pending = acquire(...args));
  f.context.$('#setupAccountButton').click(); await entered.promise;
  if (close) { f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); f.context.myGamesStatus.textContent = 'New Profile'; }
  release.resolve(); await assert.rejects(pending); await turn();
  assert.ok(await f.history.existingAccount('owner'), 'The creating request may already have taken effect.');
  if (close) assert.equal(f.context.myGamesStatus.textContent, 'New Profile');
  else assert.match(f.context.myGamesStatus.textContent, /fetch failed/);
});

for (const close of [false, true]) test(`mounted response body parse failure after headers ${close ? 'preserves the reopened Profile' : 'reaches the current Settings owner'}`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  mountPreferenceSave(f);
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  const originalFetch = f.context.fetch;
  f.context.fetch = async (...args) => {
    const response = await originalFetch(...args), json = response.json.bind(response);
    response.json = () => { entered.resolve(); return json(); }; return response;
  };
  f.backend.server.prependListener('request', (req, res) => {
    if (req.method !== 'PUT') return;
    const end = res.end.bind(res);
    res.end = () => { res.write('{'); void release.promise.then(() => end('invalid json')); return res; };
  });
  f.context.myGamesStatus.textContent = 'Initial status';
  const saving = f.context.saveAccountPreferences(); await entered.promise;
  if (close) { f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); f.context.myGamesStatus.textContent = 'New Profile'; }
  release.resolve(); await saving;
  if (close) assert.equal(f.context.myGamesStatus.textContent, 'New Profile');
  else assert.match(f.context.myGamesStatus.textContent, /JSON|property name/);
});

test('actual reload discovers missing mapping without a creating preferences request', async t => {
  const f = await mounted(t);
  await f.context.restoreSavedAccountSession();
  assert.equal(await f.history.existingAccount('owner'), null);
  assert.ok(f.requests.some(row => row.url === '/api/account/deletion-context'));
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
});

test('actual Settings reads fresh context before confirmation and cancel sends no DELETE', async t => {
  const f = await mounted(t); const a = await f.history.ensureAccount('owner');
  await f.context.deleteAccountData();
  assert.equal(f.order[0], '/api/account/deletion-context');
  assert.ok(f.order.includes('confirm'));
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
  assert.equal(await f.history.existingAccount('owner'), a);
});

test('deliberate setup coalesces one creating path and reconciles before private access', async t => {
  const f = await mounted(t);
  const [a, b] = await Promise.all([f.context.personalAccountLease({ explicitSetup: true }), f.context.personalAccountLease({ explicitSetup: true })]);
  assert.equal(a.targetAccountId, b.targetAccountId);
  assert.equal(a.targetAccountId, await f.history.existingAccount('owner'));
  assert.equal(f.requests.filter(row => row.url === '/api/account/preferences').length, 1);
  const first = f.order.indexOf('/api/account/preferences');
  assert.ok(first > 0); assert.equal(f.order[first + 1], '/api/account/deletion-context');
});

test('actual restore, concurrent personal entry and independent hub initialization share one discovery', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const restoring = f.context.restoreSavedAccountSession(), reading = f.context.personalAccountLease();
  const hub = actualHub(f, { roomCode: null, snapshot: null }); await hub.init(); await entered.promise;
  assert.equal(f.requests.filter(row => row.url === '/api/account/deletion-context').length, 1);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  assert.equal(f.context.currentPersonalAccess().status, 'blocked');
  release.resolve(); await Promise.all([restoring, reading]);
  assert.equal(f.requests.filter(row => row.url === '/api/account/deletion-context').length, 1);
  assert.equal(f.context.currentPersonalAccess().status, 'authorized');
});

test('corrupt local intent cannot authorize deliberate creation', async t => {
  const f = await mounted(t);
  f.storage.setItem('fivefold-arc:account-deletion:v1:owner:bad', '{}');
  await assert.rejects(f.context.personalAccountLease({ explicitSetup: true }), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  assert.equal(await f.history.existingAccount('owner'), null);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
});

test('a closed setup view during discovery cannot create a mapping after discovery returns', async t => {
  const f = await mounted(t), entered = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const pending = f.context.personalAccountLease({ explicitSetup: true });
  await entered.promise; f.context.myGamesDialog.close(); release.resolve();
  await pending.catch(() => {});
  assert.equal(await f.history.existingAccount('owner'), null);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
});

test('actual duplicate Settings confirmations dispatch one durable exact pair', async t => {
  const f = await mounted(t, { confirm: true }); await f.history.ensureAccount('owner');
  await Promise.all([f.context.deleteAccountData(), f.context.deleteAccountData()]);
  const deletes = f.requests.filter(row => row.method === 'DELETE');
  assert.equal(deletes.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(deletes[0].body)).sort(), ['deletionId', 'targetAccountId']);
  assert.equal(f.storage.length, 0);
  assert.equal(await f.history.existingAccount('owner'), null);
});

test('retiring the mounted Settings view while prepare GET is held sends no DELETE', async t => {
  const f = await mounted(t, { confirm: true }); await f.history.ensureAccount('owner');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const pending = f.context.deleteAccountData(); await entered.promise; f.context.myGamesDialog.close(); release.resolve(); await pending;
  assert.equal(f.order.includes('confirm'), false); assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
});

test('Resume cannot send DELETE after Close during its initial discovery', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner');
  const intent = { deletionId: crypto.randomUUID(), targetAccountId: a };
  f.storage.setItem(`fivefold-arc:account-deletion:v1:owner:${intent.deletionId}`, JSON.stringify(intent));
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (!req.url.startsWith('/api/account/deletion-context?')) return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const pending = f.context.resumeAccountDeletion(intent); await entered.promise; f.context.myGamesDialog.close(); release.resolve(); await pending.catch(() => {});
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
  assert.equal(await f.history.existingAccount('owner'), a);
});

test('a stale raw-token completion cannot clear the current private draft', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner');
  f.context.myGamesStatus.textContent = 'B status';
  await f.context.finishAccountSignIn('old-other-provider-token').catch(() => {});
  assert.equal(f.context.clears, 0); assert.equal(f.context.myGamesStatus.textContent, 'B status');
});

test('provider invalidation hides sibling Settings fields and clears their private values immediately', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const field = f.context.$('#accountPreferredName'), save = f.context.$('#saveAccountPreferencesButton');
  field.value = 'Private A name'; field.hidden = false; save.hidden = false;
  f.switchUser(null);
  assert.equal(field.value, ''); assert.equal(f.context.$('#accountPreferredNameField').hidden, true); assert.equal(save.hidden, true);
  assert.equal(f.context.myGamesContent.hidden, true);
});

test('failed provider signout preserves same-owner draft but old authority stays retired', async t => {
  const f = await mounted(t); const a = await f.history.ensureAccount('owner'), lease = await f.context.personalAccountLease();
  f.context.myGamesContent.innerHTML = 'Owned draft'; f.context.signOutAccount = async () => { throw new Error('Provider unavailable'); };
  runInContext(appFunction('signOut'), f.context); await f.context.signOut();
  assert.equal(f.context.clears, 0); assert.equal(f.context.myGamesContent.innerHTML, 'Owned draft');
  assert.equal(f.context.homeAccountSignedIn, true); assert.match(f.context.myGamesStatus.textContent, /Provider unavailable/);
  assert.equal(f.context.isPersonalLeaseCurrent(lease), false);
  const fresh = await f.context.personalAccountLease(); assert.equal(fresh.targetAccountId, a); assert.notEqual(fresh.hostEpoch, lease.hostEpoch);
});

test('acknowledged signout leaves the profile signout control reusable for the next signed-in profile', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  let calls = 0; f.context.signOutAccount = async () => { calls++; };
  runInContext(appFunction('signOut'), f.context); await f.context.signOut();
  assert.equal(f.context.homeAccountSignedIn, false); assert.equal(f.context.signOutButton.disabled, false);
  f.context.myGamesDialog.showModal(); f.context.signOutButton.hidden = false;
  runInContext(appStatement("signOutButton.addEventListener('click'"), f.context);
  await f.context.signOutButton.click(); assert.equal(calls, 2);
});

test('observed provider loss clears private draft; late signout error/finally cannot touch B controls', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const release = Promise.withResolvers(); f.context.signOutAccount = async () => { await release.promise; throw new Error('old provider failure'); };
  runInContext(appFunction('signOut'), f.context); const pending = f.context.signOut();
  await turn(); f.switchUser(null); assert.ok(f.context.clears > 0);
  f.context.myGamesStatus.textContent = 'B status'; f.context.signOutButton.disabled = true;
  release.resolve(); await pending;
  assert.equal(f.context.myGamesStatus.textContent, 'B status'); assert.equal(f.context.signOutButton.disabled, true);
});

test('same-UID target replacement retires stale Settings fields and their write controls', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  f.context.$('#accountPreferredName').value = 'Private A'; f.context.$('#accountPreferredNameField').hidden = false;
  f.context.$('#saveAccountPreferencesButton').hidden = false;
  await f.history.detachDeletionTarget('owner', a); const b = await f.history.ensureAccount('owner');
  await f.context.discoverPersonalAccount({ fresh: true });
  assert.equal(f.context.currentPersonalAccess().targetAccountId, b);
  assert.equal(f.context.$('#accountPreferredName').value, ''); assert.equal(f.context.$('#accountPreferredNameField').hidden, true);
  assert.equal(f.context.$('#saveAccountPreferencesButton').hidden, true);
});

test('late registration completion cannot adopt B through an old A admission lease', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner'), lease = await f.context.personalAccountLease();
  await f.history.detachDeletionTarget('owner', a); await f.history.ensureAccount('owner'); await f.context.discoverPersonalAccount({ fresh: true });
  f.context.myGamesStatus.textContent = 'B status'; f.context.myGamesContent.innerHTML = 'B profile'; const clears = f.context.clears;
  await f.context.finishAccountSignIn(lease.session, lease).catch(() => {});
  assert.equal(f.context.clears, clears); assert.equal(f.context.myGamesStatus.textContent, 'B status'); assert.equal(f.context.myGamesContent.innerHTML, 'B profile');
});

test('same-UID B target replacement prevents late A signout finally from changing B controls', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const release = Promise.withResolvers(); f.context.signOutAccount = async () => { await release.promise; throw new Error('A provider failure'); };
  runInContext(appFunction('signOut'), f.context); const pending = f.context.signOut(); await turn();
  await f.history.detachDeletionTarget('owner', a); await f.history.ensureAccount('owner'); await f.context.discoverPersonalAccount({ fresh: true });
  f.context.myGamesStatus.textContent = 'B status'; f.context.signOutButton.disabled = true;
  release.resolve(); await pending;
  assert.equal(f.context.myGamesStatus.textContent, 'B status'); assert.equal(f.context.signOutButton.disabled, true);
});

test('a delayed preference error cannot overwrite the reopened same-target view', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  for (const id of ['accountPreferredName', 'accountDefaultPlayerCount', 'accountDefaultRoundLimit', 'accountPersonalSkin', 'accountUsePersonalSkin']) f.context[id] = f.context.$('#'+id);
  f.context.accountPreferredName.value = 'A'; f.context.accountDefaultPlayerCount.value = '4'; f.context.interfaceStyle = 'dial';
  f.context.applySelectedAppearance = () => {}; f.context.accountPreferences = null;
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => { if (req.method !== 'PUT') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  runInContext(appFunction('saveAccountPreferences'), f.context); const pending = f.context.saveAccountPreferences(); await entered.promise;
  f.context.myGamesDialog.close(); f.context.myGamesDialog.showModal(); f.context.myGamesStatus.textContent = 'New view status';
  release.resolve(); await pending; assert.equal(f.context.myGamesStatus.textContent, 'New view status');
});

test('actual lost response keeps the pair and reload inspects completion without another DELETE', async t => {
  const f = await mounted(t, { confirm: true }); await f.history.ensureAccount('owner');
  f.backend.server.prependListener('request', (req, res) => { if (req.method === 'DELETE') res.end = () => { req.socket.destroy(); return res; }; });
  await f.context.deleteAccountData();
  assert.equal(f.storage.length, 1);
  const saved = JSON.parse([...f.storage.values.values()][0]);
  const reloaded = await mounted(t, { store: f.store, storage: f.storage });
  await reloaded.context.restoreSavedAccountSession();
  assert.equal(f.storage.length, 0);
  assert.equal(f.requests.filter(row => row.method === 'DELETE').length, 1);
  assert.equal(reloaded.requests.some(row => row.method === 'DELETE'), false);
  assert.ok(reloaded.requests.some(row => row.url.includes(saved.deletionId)));
});

test('server-only pending deletion resumes explicitly with its original pair after reload', async t => {
  const f = await mounted(t, { confirm: true }), a = await f.history.ensureAccount('owner');
  await f.history.createDeck(a, { commanderName: 'A' });
  const decksPath = `account-history/decks/${a}.json`;
  const update = f.store.update.bind(f.store);
  let failed = false;
  f.store.update = (path, change) => path === decksPath ? update(path, current => {
    const next = change(current);
    if (!failed && next === null) { failed = true; throw new Error('temporary purge failure'); }
    return next;
  }) : update(path, change);
  await f.context.deleteAccountData();
  assert.equal(failed, true);
  const intent = JSON.parse([...f.storage.values.values()][0]); f.storage.values.clear();
  const reloaded = await mounted(t, { store: f.store, storage: f.storage });
  const state = await reloaded.context.discoverPersonalAccount({ restore: true });
  assert.equal(state.operations.length, 1); assert.equal(state.operations[0].status, 'pending');
  assert.equal(reloaded.requests.some(row => row.method === 'DELETE'), false);
  await reloaded.context.resumeAccountDeletion(intent);
  assert.equal(await f.history.existingAccount('owner'), null);
  assert.deepEqual(reloaded.requests.filter(row => row.method === 'DELETE').map(row => JSON.parse(row.body)), [intent]);
});

test('null inspection retains unknown A while available B works, and missing target cannot admit over A', async t => {
  const f = await mounted(t), b = await f.history.ensureAccount('owner');
  const intent = { deletionId: crypto.randomUUID(), targetAccountId: 'acct_unresolved_A' };
  const key = `fivefold-arc:account-deletion:v1:owner:${intent.deletionId}`;
  f.storage.setItem(key, JSON.stringify(intent));
  const lease = await f.context.personalAccountLease(); assert.equal(lease.targetAccountId, b);
  assert.equal(f.storage.getItem(key), JSON.stringify(intent));
  await f.history.detachDeletionTarget('owner', b);
  await f.context.discoverPersonalAccount({ fresh: true });
  await assert.rejects(f.context.personalAccountLease({ explicitSetup: true }), { code: 'ACCOUNT_RECOVERY_BLOCKED' });
  assert.equal(await f.history.existingAccount('owner'), null);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
});

for (const outcome of ['success', 'network failure']) test(`late A ${outcome} and registered outer catch preserve B status/draft/intent`, async t => {
  const f = await mounted(t, { confirm: true }); await f.history.ensureAccount('owner');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.method !== 'DELETE') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => outcome === 'success' ? end(...args) : req.socket.destroy()); return res; };
  });
  // Execute the registered handler's real outer catch as well as the actual function.
  runInContext(appSource.match(/^deleteAccountButton\.addEventListener.*$/m)[0], f.context);
  f.context.deleteAccountButton.click(); await entered.promise;
  const pending = runInContext('accountDeleteTask', f.context); assert.ok(pending);
  const b = await f.history.ensureAccount('owner'); await f.context.discoverPersonalAccount({ fresh: true });
  const intent = { deletionId: crypto.randomUUID(), targetAccountId: b }, key = `fivefold-arc:account-deletion:v1:owner:${intent.deletionId}`;
  f.storage.setItem(key, JSON.stringify(intent));
  f.context.myGamesStatus.textContent = 'B status'; f.context.myGamesContent.innerHTML = 'B profile'; f.context.draft = 'B draft';
  const clears = f.context.clears; release.resolve(); await pending; await turn();
  assert.equal(f.context.myGamesStatus.textContent, 'B status'); assert.equal(f.context.myGamesContent.innerHTML, 'B profile');
  assert.equal(f.context.draft, 'B draft'); assert.equal(f.context.clears, clears); assert.equal(f.storage.getItem(key), JSON.stringify(intent));
});

test('actual registration callbacks admit a blank-name account and Continue never repeats provider creation', async t => {
  const f = await mounted(t), fields = new Map(); let registrations = 0, admissions = 0;
  const root = { querySelector(selector) { if (!fields.has(selector)) fields.set(selector, element()); return fields.get(selector); } };
  root.querySelector('#registerEmail').value = 'synthetic@example.invalid'; root.querySelector('#registerPassword').value = 'synthetic password';
  root.querySelector('#registerDisplayName').value = ''; root.querySelector('#registerAgreement').checked = true;
  const originalFetch = f.context.fetch;
  f.context.fetch = async (url, init) => { if (url === '/api/account/preferences' && ++admissions === 1) return Response.json({}, { status: 503 }); return originalFetch(url, init); };
  Object.assign(f.context, { createAccountScreen, saveRegistrationPreferredName, registrationView: root,
    emailAccountSession: async () => { registrations++; return f.reader.currentSession(); }, validateAccountPassword: async () => ({}),
    myGamesSignInButton: element(), emailSignInButton: element(), createAccountButton: element() });
  runInContext(appStatement('const registration = createAccountScreen({'), f.context);
  await root.querySelector('#registerForm').dispatch('submit');
  assert.equal(registrations, 1); assert.equal(await f.history.existingAccount('owner'), null);
  assert.equal(root.querySelector('#registerSubmit').textContent, 'Continue');
  await root.querySelector('#registerForm').dispatch('submit');
  assert.equal(registrations, 1); assert.ok(await f.history.existingAccount('owner'));
  assert.equal(f.requests.some(row => row.method === 'PUT'), false);
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
});

test('actual registration keeps Continue when account opening becomes blocked after admission', async t => {
  const f = await mounted(t), fields = new Map(); let registrations = 0, blockOpening = true;
  const root = { querySelector(selector) { if (!fields.has(selector)) fields.set(selector, element()); return fields.get(selector); } };
  root.querySelector('#registerEmail').value = 'synthetic@example.invalid'; root.querySelector('#registerPassword').value = 'synthetic password';
  root.querySelector('#registerDisplayName').value = '';
  Object.assign(f.context, { saveRegistrationPreferredName, registrationView: root,
    createAccountScreen(options) { return createAccountScreen({ ...options, complete: async (...args) => {
      if (blockOpening) { blockOpening = false; runInContext('accountRecovery.retire()', f.context); }
      return options.complete(...args);
    } }); },
    emailAccountSession: async () => { registrations++; return f.reader.currentSession(); }, validateAccountPassword: async () => ({}),
    myGamesSignInButton: element(), emailSignInButton: element(), createAccountButton: element(),
  });
  runInContext(appStatement('const registration = createAccountScreen({'), f.context);
  await root.querySelector('#registerForm').dispatch('submit');
  assert.equal(root.querySelector('#registerSubmit').textContent, 'Continue');
  await root.querySelector('#registerForm').dispatch('submit'); assert.equal(registrations, 1);
});

test('same-UID target replacement retires a background registration name-save error before it can touch B', async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner'), fields = new Map();
  const root = { hidden: false, querySelector(selector) { if (!fields.has(selector)) fields.set(selector, element()); return fields.get(selector); } };
  root.querySelector('#registerEmail').value = 'synthetic@example.invalid'; root.querySelector('#registerPassword').value = 'synthetic password'; root.querySelector('#registerDisplayName').value = 'Private A';
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => { if (req.url !== '/api/account/preferences' || req.method !== 'GET') return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  Object.assign(f.context, { createAccountScreen, saveRegistrationPreferredName, registrationView: root,
    emailAccountSession: () => f.reader.currentSession(), validateAccountPassword: async () => ({}),
    myGamesSignInButton: element(), emailSignInButton: element(), createAccountButton: element(),
  });
  runInContext(appStatement('const registration = createAccountScreen({'), f.context);
  const pending = root.querySelector('#registerForm').dispatch('submit'); await entered.promise; root.hidden = true;
  await f.history.detachDeletionTarget('owner', a); await f.history.ensureAccount('owner'); await f.context.discoverPersonalAccount({ fresh: true });
  f.context.myGamesStatus.textContent = 'B profile status'; f.context.homeAccountMessage.textContent = 'B home status';
  release.resolve(); await pending;
  assert.equal(f.context.myGamesStatus.textContent, 'B profile status'); assert.equal(f.context.homeAccountMessage.textContent, 'B home status');
  assert.equal(f.requests.some(row => row.method === 'PUT'), false);
});

for (const change of ['unchanged', 'group', 'target', 'authority']) test(`late created room preserves its ${change} pending binding`, async t => {
  const f = await mounted(t), a = await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  const snapshot = { code: 'TABLE1', hostSeatId: 0, turn: { gameStarted: false }, lifecycle: { status: 'lobby' }, seats: [{ seatId: 0, claimed: true }] };
  const transport = { roomCode: null, seatId: 0, sessionEpoch: 1, connectionId: 'synthetic-connection', snapshot: null,
    async createRoom() { entered.resolve(); await release.promise; this.roomCode = snapshot.code; this.snapshot = snapshot; return { snapshot }; } };
  const hub = actualHub(f, transport); await hub.init(); assert.equal(typeof hub.__setPendingForTest, 'function');
  hub.__setPendingForTest({ kind: 'pod', id: 'pod_A', name: 'Group A', forRoomCode: null });
  Object.assign(f.context, { transport, competitionHub: hub, state: null, pendingTableCreation: null, createStep: 4,
    unlockedSkinChoices: () => [{ id: 'earned-skin' }], validateCreateStartingLife: () => 20,
    FormData: class { get(key) { return ({ gameFormat: 'casual', playerCount: '2', name: 'Host', tableSkinId: 'earned-skin' })[key] || ''; } },
    savedRooms: [], saveTable() { f.context.savedRooms.push(f.context.state.podCode); }, stateFromSnapshot: value => ({ ...value, podCode: value.code }),
    clearActiveTable() {}, renderSavedTables() {}, render() {}, showError() {}, showSharedGame() {},
  });
  f.context.dom.localSimulation = { checked: false };
  runInContext(appFunction('accountTokenForSkin') + '\n' + appStatement("$('#createForm').addEventListener('submit'"), f.context);
  const pending = f.context.$('#createForm').dispatch('submit'); await entered.promise;
  f.context.pendingTableCreation.foreground = false;
  if (change === 'target') { await f.history.detachDeletionTarget('owner', a); await f.history.ensureAccount('owner'); await f.context.discoverPersonalAccount({ fresh: true }); }
  if (change === 'authority') f.context.retireAccountView();
  const b = ['authority', 'unchanged'].includes(change) ? hub.__pendingForTest() : { kind: 'pod', id: 'pod_B', name: 'Group B', forRoomCode: null };
  if (['group', 'target'].includes(change)) hub.__setPendingForTest(b);
  release.resolve(); await pending;
  assert.deepEqual(f.context.savedRooms, ['TABLE1']);
  if (change === 'unchanged') {
    assert.equal(hub.__pendingForTest().id, 'pod_A'); assert.equal(hub.__pendingForTest().forRoomCode, 'TABLE1');
    assert.equal(f.requests.filter(row => row.url.endsWith('/tables/bind')).length, 1); return;
  }
  assert.equal(hub.__pendingForTest(), b);
  assert.equal(f.requests.some(row => row.url.endsWith('/tables/bind')), false);
  if (change === 'authority') assert.match(f.context.$('#competitionSetupStatus').textContent, /recovery|Account changed/);
});

for (const retirement of ['current', 'view', 'provider']) test(`actual earned-skin change validates its original ${retirement} lease at transport dispatch`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  Object.assign(f.context, { state: { podCode: 'TABLE1', hostSeatId: 0, localSimulation: false },
    transport: { roomCode: 'TABLE1', seatId: 0, sessionEpoch: 1, async setTableSkin(id, token) { f.context.skinWrites.push({ id, token }); } },
    unlockedSkinChoices: () => [{ id: 'earned-skin' }], skinWrites: [], errors: [], render() {}, applySelectedAppearance() {},
    showError(error) { f.context.errors.push(error); },
  });
  f.context.dom.tableSkinMenu = element(); f.context.dom.tableSkinMenu.value = 'earned-skin';
  runInContext(appFunction('accountTokenForSkin') + '\n' + appStatement("dom.tableSkinMenu.addEventListener('change'"), f.context);
  const actual = f.context.accountTokenForSkin;
  f.context.accountTokenForSkin = async (...args) => { const result = await actual(...args);
    if (retirement === 'view') f.context.retireAccountView(); if (retirement === 'provider') f.switchUser(null); return result;
  };
  await f.context.dom.tableSkinMenu.dispatch('change');
  assert.equal(f.context.skinWrites.length, retirement === 'current' ? 1 : 0);
  if (retirement === 'current') assert.equal(f.context.skinWrites[0].token, 'owner-token');
  else assert.equal(f.context.errors.length, 0);
});

test('a late earned-skin transport error cannot report into the replacement account view', async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  Object.assign(f.context, { state: { podCode: 'TABLE1', hostSeatId: 0, localSimulation: false },
    transport: { roomCode: 'TABLE1', seatId: 0, async setTableSkin() { entered.resolve(); await release.promise; throw new Error('old skin failure'); } },
    unlockedSkinChoices: () => [{ id: 'earned-skin' }], errors: [], render() {}, applySelectedAppearance() {}, showError(error) { f.context.errors.push(error); },
  });
  f.context.dom.tableSkinMenu = element(); f.context.dom.tableSkinMenu.value = 'earned-skin';
  runInContext(appFunction('accountTokenForSkin') + '\n' + appStatement("dom.tableSkinMenu.addEventListener('change'"), f.context);
  const pending = f.context.dom.tableSkinMenu.dispatch('change'); await entered.promise; f.switchUser(null);
  f.context.errors.push('B current'); release.resolve(); await pending;
  assert.deepEqual(f.context.errors, ['B current']);
});

function localTransport(t, f, intercept) {
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, EventSource: globalThis.EventSource };
  globalThis.fetch = intercept || f.context.fetch; globalThis.localStorage = f.storage; globalThis.EventSource = LoopbackEventSource;
  const transport = new RealtimeAdapter({ apiBase: f.origin });
  f.context.transport = transport;
  t.after(() => { transport.disconnect(); Object.assign(globalThis, previous); });
  return transport;
}

for (const outcome of ['retired before POST', 'current', 'lost after retirement', 'lost then replacement target', 'current lost response', 'accepted after retirement'])
test(`earned room at real HTTP dispatch: ${outcome}`, async t => {
  const f = await mounted(t), id = await f.history.ensureAccount('owner');
  await f.store.write(`account-history/verified-progress/${id}.json`, { awards: { 'appearance-field-notes': { historical: true } } });
  await f.context.personalAccountLease();
  const requests = [], gate = Promise.withResolvers(), entered = Promise.withResolvers(); t.after(() => gate.resolve());
  const transport = localTransport(t, f, async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/rooms') requests.push({ token: init.headers.Authorization, ...JSON.parse(init.body) });
    const response = await f.context.fetch(url, init);
    if (path === '/api/connections' && outcome === 'retired before POST') {
      entered.resolve(); await gate.promise;
    } else if (path === '/api/rooms' && requests.length === 1 && /lost|accepted after/.test(outcome)) {
      assert.equal(response.status, 201);
      entered.resolve(); await gate.promise;
      if (outcome.includes('lost')) throw new Error('Synthetic lost create response after server acceptance.');
    }
    return response;
  });
  const hub = actualHub(f, transport); await hub.init();
  Object.assign(f.context, { competitionHub: hub, pendingTableCreation: null, createStep: 4, state: null,
    unlockedSkinChoices: () => [{ id: 'field-notes' }], validateCreateStartingLife: () => 20,
    FormData: class { get(key) { return ({ gameFormat: 'casual', tableSkinId: 'field-notes', name: 'Host' })[key] || ''; } },
    errors: [], saved: [], shown: [], showError(error) { f.context.errors.push(error); },
    showSharedGame(snapshot) { f.context.shown.push(snapshot.code); },
    stateFromSnapshot: value => ({ ...value, podCode: value.code }), saveTable() { f.context.saved.push(f.context.state.podCode); },
    clearActiveTable() {}, renderSavedTables() {}, render() {},
  });
  f.context.dom.localSimulation = { checked: false };
  runInContext(appFunction('accountTokenForSkin') + '\n' + appStatement("$('#createForm').addEventListener('submit'"), f.context);
  const submission = f.context.$('#createForm').dispatch('submit');
  if (outcome !== 'current') {
    await entered.promise;
    if (outcome !== 'current lost response') f.context.retireAccountView();
    gate.resolve();
  }
  await submission;
  const expected = outcome === 'retired before POST' ? 0 : outcome === 'current lost response' ? 2 : 1;
  assert.equal(requests.length, expected, 'Each real POST requires the original authority, including the automatic replay.');
  assert.equal(f.backend.service.rooms.size, expected ? 1 : 0);
  assert.ok(requests.every(request => request.token === 'Bearer owner-token'));
  assert.equal(f.context.errors.length, 0);
  if (outcome === 'lost after retirement' || outcome === 'lost then replacement target') {
    assert.equal(transport.creationAttempt.body.operationId, requests[0].operationId);
    assert.equal(transport.roomCode, null);
    const originalConnection = transport.connectionId;
    if (outcome === 'lost then replacement target') {
      await f.history.detachDeletionTarget('owner', id); const replacement = await f.history.ensureAccount('owner');
      assert.notEqual(replacement, id);
      await f.store.write(`account-history/verified-progress/${replacement}.json`, { awards: { 'appearance-field-notes': { historical: true } } });
      await f.context.discoverPersonalAccount({ fresh: true });
    }
    await f.context.$('#createForm').dispatch('submit');
    assert.equal(transport.connectionId, originalConnection);
    if (outcome === 'lost then replacement target') {
      assert.equal(requests.length, 1); assert.equal(transport.creationAttempt.body.operationId, requests[0].operationId);
      assert.equal(f.context.errors.length, 1, 'B must learn that the original creation is unresolved.');
    } else {
      assert.equal(requests.length, 2); assert.equal(requests[0].operationId, requests[1].operationId);
      assert.equal(f.context.shown.length, 1); assert.equal(f.backend.service.rooms.size, 1);
    }
  } else if (outcome === 'accepted after retirement') {
    assert.deepEqual(f.context.saved, [transport.roomCode]); assert.equal(f.context.shown.length, 0);
  } else if (expected) {
    assert.equal(f.context.shown.length, 1); assert.equal(transport.snapshot.config.earnedTableSkinName, 'Field Notes');
    if (requests.length === 2) assert.equal(requests[0].operationId, requests[1].operationId);
  }
});

async function mountedJoin(t, f, intercept, { entrant = false } = {}) {
  const host = f.backend.service.createConnection();
  const { snapshot } = f.backend.service.createRoom(host.connectionId, { playerCount: 3, startingLife: 20 });
  if (entrant) {
    f.storage.setItem('fivefold-arc:event-access', JSON.stringify({ event_fixture: { id: 'event_fixture', guestToken: 'synthetic-entrant-access' } }));
    f.context.sessionStorage.setItem('fivefold-arc:competition-tables', JSON.stringify({ [snapshot.code]: 'event_fixture' }));
  }
  const transport = localTransport(t, f, intercept);
  const notifyContext = runInContext('(' + appCallback('onCompetitionContext: ') + ')', f.context);
  const hub = actualHub(f, transport, notifyContext); await hub.init();
  Object.assign(f.context, { competitionHub: hub, joinSetupRevision: 0, joinSubmitAttempt: null, joinSeatRecovery: null,
    uncertainJoinTables: new Map(), joinGameFormat: 'casual', state: null,
    FormData: class { get(key) { return key === 'name' ? 'Joining player' : ''; } },
    errors: [], shown: [], showError(error) { f.context.errors.push(error); }, showSharedGame(value) { f.context.shown.push(value); },
  });
  f.context.dom.joinSeatView.hidden = false; f.context.dom.joinSeat = { value: 'P2' }; f.context.$('#podCode').value = snapshot.code;
  runInContext(['submitJoinForm', 'currentJoinAttempt', 'showUnconfirmedJoin', 'renderJoinSeatClaim'].map(appFunction).join('\n') + '\n'
    + appStatement("$('#joinForm').addEventListener('submit'") + '\n' + appStatement("$('#retryAccountAssociationButton').addEventListener('click'"), f.context);
  return { transport, hub, hostConnection: host.connectionId, code: snapshot.code, submit: () => f.context.$('#joinForm').dispatch('submit') };
}

for (const outcome of ['current', 'retired', 'guest replaced', 'explicit group retired', 'group token failure', 'remembered entrant', 'strict reclaim', 'token refresh held', 'connection failure'])
test(`optional seat at real HTTP dispatch: ${outcome}`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const entered = Promise.withResolvers(), gate = Promise.withResolvers(), tokens = []; t.after(() => gate.resolve());
  const { transport, hub, code, submit } = await mountedJoin(t, f, async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/connections') {
      if (outcome === 'connection failure') throw new Error('Connection failed before any seat claim.');
      if (outcome.includes('retired') || outcome === 'guest replaced') { entered.resolve(); await gate.promise; }
    }
    if (path.endsWith('/claim') || path.endsWith('/reclaim')) tokens.push(init.headers.Authorization || null);
    return f.context.fetch(url, init);
  }, { entrant: outcome === 'remembered entrant' });
  if (['explicit group retired', 'group token failure', 'strict reclaim'].includes(outcome))
    hub.__setPendingForTest({ kind: 'pod', id: 'pod_A', name: 'Original group', forRoomCode: code });
  if (outcome === 'strict reclaim') {
    await transport.claimRoom({ code, seatId: 1 }); tokens.length = 0; f.context.retirePersonalAccount();
    f.auth.currentUser.getIdToken = () => assert.fail('Saved seat recovery uses only its own credential.');
  }
  if (outcome === 'group token failure') f.auth.currentUser.getIdToken = async () => { throw new Error('Synthetic provider rejected the current group token.'); };
  if (outcome === 'token refresh held') f.auth.currentUser.getIdToken = () => gate.promise;
  if (outcome === 'guest replaced') { f.switchUser(null); assert.equal(await f.context.personalAccountLease(), null); }
  const joining = submit();
  if (outcome.includes('retired')) { await entered.promise; f.context.retireAccountView(); gate.resolve(); }
  if (outcome === 'guest replaced') {
    await entered.promise;
    f.switchUser({ uid: 'owner', getIdToken: async () => 'owner-token' }); await f.context.personalAccountLease();
    gate.resolve();
  }
  if (outcome === 'token refresh held') {
    try { await eventually(() => tokens.length > 0); }
    finally { gate.resolve('owner-token'); }
  }
  await joining;
  if (outcome === 'explicit group retired' || outcome === 'connection failure' || outcome === 'group token failure') {
    assert.deepEqual(tokens, []); assert.equal(f.context.uncertainJoinTables.size, 0);
    assert.equal(f.context.shown.length, 0); assert.equal(f.context.errors.length, 1);
    if (outcome !== 'connection failure') assert.equal(hub.__pendingForTest().id, 'pod_A');
    return;
  }
  assert.equal(transport.seatId, 1); assert.equal(f.context.shown.length, 1); assert.equal(f.context.errors.length, 0);
  assert.deepEqual(tokens, [['retired', 'guest replaced', 'remembered entrant', 'strict reclaim'].includes(outcome) ? null : 'Bearer owner-token']);
  if (outcome === 'strict reclaim') assert.ok(f.requests.some(row => row.url.endsWith('/reclaim')));
  assert.equal(f.context.uncertainJoinTables.size, 0);
  const pending = runInContext('pendingSeatAssociation', f.context);
  if (outcome === 'retired' || outcome === 'guest replaced') {
    assert.ok(pending, 'replacing the initiating account must leave an explicit seat association');
    assert.equal(pending.code, code); assert.equal(pending.seatId, transport.seatId); assert.equal(pending.sessionEpoch, transport.sessionEpoch);
    assert.match(f.context.$('#competitionSetupStatus').textContent, /linking needs recovery/i);
  } else assert.equal(pending, null);
});

for (const change of ['seat', 'session']) test(`old optional association cannot paint, retry or acknowledge a replacement ${change} on the same room`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const { transport, code, hub } = await mountedJoin(t, f);
  await transport.claimRoom({ code, seatId: 1 });
  runInContext('pendingSeatAssociation = { code: transport.roomCode, seatId: transport.seatId, sessionEpoch: transport.sessionEpoch }; renderSeatAccountAssociation();', f.context);
  const previous = { code, seatId: transport.seatId, connectionId: transport.connectionId, sessionEpoch: transport.sessionEpoch };
  if (change === 'seat') transport.seatId = 2; else transport.sessionEpoch++;
  f.context.$('#competitionSetupStatus').textContent = 'Replacement seat';
  let retries = 0;
  f.context.competitionHub = { authChanged() { retries++; }, retrySeatAssociation() { retries++; } };
  f.context.renderSeatAccountAssociation(); f.context.$('#retryAccountAssociationButton').click(); await turn();
  assert.equal(f.context.$('#competitionSetupStatus').textContent, 'Replacement seat');
  assert.equal(retries, 0); assert.equal(runInContext('pendingSeatAssociation', f.context), null);
  const callback = runInContext('(' + appCallback('onCompetitionContext: ') + ')', f.context);
  runInContext('pendingSeatAssociation = { code: transport.roomCode, seatId: transport.seatId, sessionEpoch: transport.sessionEpoch };', f.context);
  f.context.tournamentTableContext = null; callback({ seatLinked: true }, previous);
  assert.ok(runInContext('pendingSeatAssociation', f.context), 'old acknowledgment must preserve the replacement operation');
  callback({ seatLinked: true }, { code, seatId: transport.seatId, connectionId: transport.connectionId, sessionEpoch: transport.sessionEpoch });
  assert.ok(runInContext('pendingSeatAssociation', f.context), 'a passive context has no explicit retry acknowledgment');
  f.context.competitionHub = hub;
  await f.context.$('#retryAccountAssociationButton').click();
  assert.equal(runInContext('pendingSeatAssociation', f.context), null);
});

for (const result of ['current', 'retired lease', 'replaced intent']) test(`unbound Table clears its optional association only for a current explicit retry: ${result}`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner');
  const { transport, hub, submit } = await mountedJoin(t, f); await submit();
  const association = f.context.currentSeatAssociation(); assert.ok(association);
  await f.context.personalAccountLease();
  hub.observeTable(transport.snapshot);
  await eventually(() => f.context.tournamentTableContext?.linked === false);
  assert.equal(f.context.currentSeatAssociation(), association);
  assert.ok(f.requests.some(row => row.url.includes('/tables/context?') && !row.headers.authorization));
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (!req.url.includes('/tables/context?') || !req.headers.authorization) return;
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const retry = f.context.$('#retryAccountAssociationButton').click(); await entered.promise;
  if (result === 'retired lease') f.context.retireAccountView();
  if (result === 'replaced intent') runInContext('pendingSeatAssociation = { ...pendingSeatAssociation }', f.context);
  release.resolve(); await retry;
  assert.equal(Boolean(f.context.currentSeatAssociation()), result !== 'current');
  assert.equal(f.context.$('#retryAccountAssociationButton').hidden, result === 'current');
  if (result === 'current') assert.doesNotMatch(f.context.$('#competitionSetupStatus').textContent, /linking needs recovery/i);
});

for (const bound of [false, true]) test(`a confirmed seat with an actual group warning remains retryable through claim failure: bound=${bound}`, async t => {
  const f = await mounted(t), member = await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const { transport, hub, hostConnection, code, submit } = await mountedJoin(t, f);
  const tables = f.backend.competitionTables, domain = f.backend.competitions;
  if (bound) {
    const host = await f.history.ensureAccount('synthetic-host'), pod = await domain.createPod(host, { name: 'Retry Pod', displayName: 'Host' });
    const invite = await domain.invite(host, 'pod', pod.id);
    await domain.joinPod(member, invite.token, { displayName: 'Member' });
    await tables.bind({ accountId: host }, { kind: 'pod', id: pod.id, code, connectionId: hostConnection });
  }
  const claim = tables.claim.bind(tables); let attempts = 0;
  tables.claim = (...args) => { if (++attempts <= 2) throw Object.assign(new Error('Synthetic claim unavailable'), { status: 503 }); return claim(...args); };
  await submit();
  assert.equal(transport.seatId, 1); assert.match(f.context.errors[0]?.message, /group linking needs a retry/i);
  const association = f.context.currentSeatAssociation(); assert.ok(association);
  assert.equal(tables.unresolvedClaims.size, 1);
  hub.observeTable(transport.snapshot); await eventually(() => Boolean(f.context.tournamentTableContext));
  assert.equal(f.context.currentSeatAssociation(), association); assert.equal(attempts, 1);
  await f.context.$('#retryAccountAssociationButton').click();
  assert.equal(attempts, 2); assert.equal(f.context.currentSeatAssociation(), association); assert.equal(tables.unresolvedClaims.size, 1);
  await f.context.$('#retryAccountAssociationButton').click();
  assert.equal(attempts, 3); assert.equal(f.context.currentSeatAssociation(), null); assert.equal(tables.unresolvedClaims.size, 0);
  assert.equal(f.context.$('#retryAccountAssociationButton').hidden, true);
  if (bound) assert.equal(f.context.tournamentTableContext.seatLinked, true);
  assert.doesNotMatch(f.context.$('#competitionSetupStatus').textContent, /linking needs recovery/i);
});

for (const recovery of ['held', 'failed']) test(`actual app create/Start, real hub, strict reclaim, SSE/life/reconnect finish with ${recovery} personal discovery`, async t => {
  const f = await mounted(t); await f.history.ensureAccount('owner');
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  f.backend.server.prependListener('request', (req, res) => {
    if (req.url !== '/api/account/deletion-context') return;
    if (recovery === 'failed') {
      const head = res.writeHead.bind(res); res.writeHead = (status, ...args) => head(503, ...args);
      return;
    }
    const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const discovery = f.context.personalAccountLease().catch(() => null);
  if (recovery === 'held') await entered.promise; else await discovery;
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, EventSource: globalThis.EventSource };
  globalThis.fetch = f.context.fetch; globalThis.localStorage = f.storage; globalThis.EventSource = LoopbackEventSource;
  const host = new RealtimeAdapter({ apiBase: f.origin }), guest = new RealtimeAdapter({ apiBase: f.origin }), rejoin = new RealtimeAdapter({ apiBase: f.origin });
  t.after(() => { for (const adapter of [host, guest, rejoin]) adapter.disconnect(); Object.assign(globalThis, previous); });
  f.context.dom.game = element(); f.context.dom.lobby = element(); f.context.dom.intermission = element();
  Object.assign(f.context, { tournamentTableContext: null, showTableView() {}, render() {}, renderTurnFlow() {} });
  const onContext = runInContext('('+appCallback('onCompetitionContext: ')+')', f.context);
  const hub = actualHub(f, host, onContext); await hub.init();
  Object.assign(f.context, { transport: host, competitionHub: hub, state: null, pendingTableCreation: null, createStep: 4,
    unlockedSkinChoices: () => [], validateCreateStartingLife: () => 20,
    FormData: class { get(key) { return ({ gameFormat: 'casual', playerCount: '2', name: 'Host', startingLife: '20' })[key] || ''; } },
    showSharedGame(snapshot) { f.context.state = { ...snapshot, podCode: snapshot.code }; },
    errors: [], showError(error) { f.context.errors.push(error); },
  });
  f.context.dom.localSimulation = { checked: false }; f.context.dom.createCommanderNames = element();
  runInContext(appFunction('accountTokenForSkin') + '\n' + appStatement("$('#createForm').addEventListener('submit'"), f.context);
  let creationTimeout;
  try { await Promise.race([f.context.$('#createForm').dispatch('submit'), new Promise((_, reject) => { creationTimeout = setTimeout(() => reject(new Error('ordinary create waited on personal recovery')), 3000); })]); }
  finally { clearTimeout(creationTimeout); }
  assert.ok(host.roomCode); assert.equal(f.context.errors.length, 0);
  await guest.claimRoom({ code: host.roomCode, seatId: 1, name: 'Guest', commanderCount: 1 });
  await eventually(() => host.snapshot.seats[1].claimed);
  runInContext('pendingSeatAssociation = { code: transport.roomCode, seatId: transport.seatId, sessionEpoch: transport.sessionEpoch }; renderSeatAccountAssociation();', f.context);
  hub.observeTable(host.snapshot);
  await eventually(() => f.context.tournamentTableContext !== null);
  assert.equal(f.context.$('#competitionSetupStatus').hidden, false);
  assert.match(f.context.$('#competitionSetupStatus').textContent, /Account linking needs recovery/);
  Object.assign(f.context, { transport: host, competitionHub: hub, state: { ...host.snapshot, podCode: host.roomCode, localSimulation: false },
    gameStartRequest: null, renderTurnFlow() {}, errors: [], showError(error) { f.context.errors.push(error); }, showTableRequestError(error) { f.context.errors.push(error); }, showTableActionError(error) { f.context.errors.push(error); } });
  runInContext(appFunction('startGame'), f.context);
  let timeout;
  try { await Promise.race([f.context.startGame(), new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('ordinary Start waited on personal recovery')), 3000); })]); }
  finally { clearTimeout(timeout); }
  assert.equal(host.snapshot.turn.gameStarted, true); assert.equal(f.context.errors.length, 0);
  await eventually(() => guest.snapshot.turn.gameStarted);
  await guest.adjust({ counter: 'life', delta: -3 });
  await eventually(() => host.snapshot.seats[1].counters.life === 17);
  const oldStream = host.events; oldStream.dispatchEvent(new Event('error'));
  await eventually(() => host.events && host.events !== oldStream && host.status === 'connected');
  const reclaimed = await rejoin.claimRoom({ code: host.roomCode, seatId: 1, reclaimOnly: true });
  assert.equal(reclaimed.snapshot.seats[1].counters.life, 17);
  assert.equal(f.requests.filter(row => row.url === '/api/account/deletion-context').length, 1);
  assert.equal(f.requests.some(row => row.url === '/api/account/preferences'), false);
  assert.equal(f.requests.some(row => row.method === 'DELETE'), false);
  release.resolve(); await discovery;
});

async function mountedGroupTable(t, location) {
  const f = await mounted(t);
  await f.history.ensureAccount('owner'); await f.context.personalAccountLease();
  const previous = { fetch: globalThis.fetch, localStorage: globalThis.localStorage, EventSource: globalThis.EventSource };
  globalThis.fetch = f.context.fetch; globalThis.localStorage = f.storage; globalThis.EventSource = LoopbackEventSource;
  const host = new RealtimeAdapter({ apiBase: f.origin }), otherSeat = new RealtimeAdapter({ apiBase: f.origin });
  t.after(() => { host.disconnect(); otherSeat.disconnect(); Object.assign(globalThis, previous); });
  const hub = actualHub(f, host, undefined, location); await hub.init();
  Object.assign(f.context.dom, { lobby: element(), game: element(), intermission: element(), localSimulation: { checked: false } });
  f.context.dom.views = [f.context.dom.lobby, f.context.dom.landing];
  Object.assign(f.context, {
    transport: host, competitionHub: hub, pendingTableCreation: null, createStep: 4, gameStartRequest: null,
    backgroundTableEpoch: null, joinSetupRevision: 0, joinSubmitAttempt: null, activeTableRecoveryEpoch: null,
    unlockedSkinChoices: () => [], validateCreateStartingLife: () => 20, state: null, savedRooms: [], errors: [],
    FormData: class { get(key) { return ({ gameFormat: 'casual', playerCount: '2', name: 'Host' })[key] || ''; } },
    clearDeepJoinCode() {}, stateFromSnapshot: snapshot => ({ ...snapshot, podCode: snapshot.code }),
    saveTable() { f.context.savedRooms.push(f.context.state.podCode); }, tableViewForState: () => f.context.dom.lobby,
    dialLayout: { update() {} }, syncGameWakeLock() {}, renderSavedTables() {}, applySelectedAppearance() {},
    render() {}, renderTurnFlow() {}, showError(error) { f.context.errors.push(error); },
  });
  f.context.window.scrollTo = () => {};
  runInContext(['showView', 'showTableView', 'showSharedGame', 'accountTokenForSkin', 'startGame'].map(appFunction).join('\n')
    + '\n' + appStatement("$('#createForm').addEventListener('submit'"), f.context);
  async function group(name) {
    const response = await f.context.fetch('/api/competitions/pods', { method: 'POST',
      headers: { authorization: 'Bearer owner-token', 'content-type': 'application/json' }, body: JSON.stringify({ name, displayName: 'Host' }) });
    const value = await response.json(); assert.ok(response.ok, JSON.stringify(value));
    return { id: value.id, name, kind: 'pod', forRoomCode: host.roomCode };
  }
  async function ready() {
    await f.context.$('#createForm').dispatch('submit');
    assert.ok(host.roomCode); assert.deepEqual(f.context.errors, []);
    await otherSeat.claimRoom({ code: host.roomCode, seatId: 1, name: 'Guest' });
    await eventually(() => host.snapshot.seats[1].claimed);
  }
  function holdResponse(path) {
    const entered = Promise.withResolvers(), release = Promise.withResolvers(); t.after(() => release.resolve());
    f.backend.server.prependListener('request', (req, res) => {
      if (req.url !== path) return;
      const end = res.end.bind(res); res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
    });
    return { entered: entered.promise, release: release.resolve };
  }
  return { ...f, host, otherSeat, hub, group, ready, holdResponse, starts: () => f.requests.filter(row => row.url.endsWith('/start-game')) };
}

test('mounted Start keeps the exact conflicting group across a second Start', async t => {
  const f = await mountedGroupTable(t); await f.ready();
  const first = await f.group('Already linked'), requested = await f.group('Deliberate replacement');
  f.hub.__setPendingForTest(first); await f.hub.beforeStart();
  f.hub.__setPendingForTest(requested);
  await f.context.startGame(); await f.context.startGame();
  assert.deepEqual(f.context.errors.map(error => error.code), ['TABLE_ALREADY_LINKED', 'TABLE_ALREADY_LINKED']);
  assert.equal(f.hub.__pendingForTest(), requested); assert.equal(f.starts().length, 0);
  assert.equal(f.requests.filter(row => row.url.endsWith('/tables/bind') && JSON.parse(row.body).id === requested.id).length, 2);
  assert.match(f.context.$('#competitionSetupStatus').textContent, /already belongs/i);
});

for (const replacement of [false, true]) test(`mounted Start after a held real group bind with replacement=${replacement}`, async t => {
  const f = await mountedGroupTable(t); await f.ready();
  const first = await f.group('First group'), second = await f.group('Second group'), held = f.holdResponse('/api/competitions/tables/bind');
  f.hub.__setPendingForTest(first);
  const starting = f.context.startGame(); await held.entered;
  if (replacement) f.hub.__setPendingForTest(second);
  held.release(); await starting;
  assert.equal(f.starts().length, replacement ? 0 : 1);
  assert.equal(f.hub.__pendingForTest(), replacement ? second : null);
  if (replacement) assert.match(f.context.errors[0]?.message, /group.*changed|group.*retry/i);
  else assert.deepEqual(f.context.errors, []);
});

for (const change of ['current', 'navigation', 'group', 'account']) test(`mounted create reports a held group bind failure only to its ${change} owner`, async t => {
  const f = await mountedGroupTable(t), held = f.holdResponse('/api/competitions/tables/bind');
  const group = { kind: 'pod', id: 'pod_missing', name: 'Original group', forRoomCode: null };
  f.hub.__setPendingForTest(group);
  const creating = f.context.$('#createForm').dispatch('submit'); await held.entered;
  assert.deepEqual(f.context.savedRooms, [f.host.roomCode]);
  if (change === 'navigation') f.context.showView(f.context.dom.landing);
  if (change === 'group') f.hub.__setPendingForTest({ ...group, id: 'pod_other', forRoomCode: f.host.roomCode });
  if (change === 'account') f.context.retireAccountView();
  held.release(); await creating;
  assert.equal(f.context.errors.length, change === 'current' ? 1 : 0);
  assert.equal(f.context.savedRooms.length, 1);
  if (change === 'navigation') assert.equal(f.context.dom.landing.hidden, false);
  if (change === 'group') assert.equal(f.hub.__pendingForTest().id, 'pod_other');
});

for (const replacement of [false, true]) test(`created Table binds with original private authority only, blocked replacement=${replacement}`, async t => {
  const f = await mountedGroupTable(t), held = f.holdResponse('/api/rooms');
  const group = await f.group('Original group'), a = await f.history.existingAccount('owner');
  f.hub.__setPendingForTest(group);
  if (replacement) {
    runInContext('accountRecovery.retire()', f.context);
    assert.equal(f.context.currentPersonalAccess().status, 'blocked');
  }
  const creating = f.context.$('#createForm').dispatch('submit'); await held.entered;
  if (replacement) {
    await f.history.detachDeletionTarget('owner', a); await f.history.ensureAccount('owner');
    await f.context.discoverPersonalAccount({ fresh: true }); assert.equal(f.context.currentPersonalAccess().status, 'authorized');
  }
  held.release(); await creating;
  assert.equal(f.requests.filter(row => row.url.endsWith('/tables/bind')).length, replacement ? 0 : 1);
  assert.deepEqual(f.context.savedRooms, [f.host.roomCode]);
  assert.equal(f.hub.__pendingForTest(), replacement ? group : null);
  if (replacement) assert.match(f.context.$('#competitionSetupStatus').textContent, /recovery|group.*changed/i);
});

for (const change of ['same entrant', 'replacement entrant', 'replacement before Start dispatch', 'personal sign-out', 'personal becomes entrant',
  'marker write rejected', 'marker write ignored', 'marker read unavailable', 'no stored pending'])
test('assigned guest host keeps exact entrant authority through mounted Start: ' + change, async t => {
  const location = new URL('http://fixture.local/');
  const f = await mountedGroupTable(t, location); await f.ready();
  t.after(() => f.context.$('#competitionDialog').dispatch('cancel'));
  async function post(path, body, headers = { authorization: 'Bearer owner-token' }) {
    const response = await f.context.fetch('/api/competitions/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    assert.equal(response.ok, true, 'Fixture POST ' + path + ' returned ' + response.status);
    return response.json();
  }
  const event = await post('tournaments', { name: 'Guest-hosted Table', displayName: 'Organizer', rounds: 1, preferredSize: 2 });
  const route = 'tournament/' + event.id;
  const invite = await post(route + '/invites', {});
  const entrants = [];
  for (const name of ['First entrant', 'Second entrant']) {
    const accountEntry = change === 'personal becomes entrant' && !entrants.length;
    entrants.push(await post('join', { token: invite.token, displayName: name, requestId: crypto.randomUUID() }, accountEntry ? undefined : {}));
  }
  const personal = change === 'personal becomes entrant';
  assert.equal(entrants.filter(row => row.guestToken).length, personal ? 1 : 2);
  assert.equal(new Set(entrants.map(row => row.me)).size, 2);
  assert.equal(new Set(entrants.map(row => row.guestToken)).size, 2);
  const draft = await post(route + '/rounds/prepare', {});
  const seated = await post(route + '/rounds/seating', { roundId: draft.rounds[0].id, baseVersion: draft.version,
    tables: [entrants.map(row => row.me)] });
  const playing = await post(route + '/rounds/start', { roundId: seated.rounds[0].id, baseVersion: seated.version });
  const assignment = playing.rounds[0].assignments[0], [first, second] = entrants;
  assert.equal(assignment.hostId, first.me);
  async function openEntrant(entrant, blocked = false) {
    const priorReads = f.requests.length;
    location.hash = new URLSearchParams({ event: event.id, guest: entrant.guestToken }).toString();
    await f.hub.init();
    const reads = f.requests.slice(priorReads).filter(row => row.url.endsWith('/' + route));
    assert.equal(reads.length, blocked ? 1 : 2, 'Only a remembered entry can open the event screen.');
    assert.equal(reads.every(row => row.headers['x-event-token'] === entrant.guestToken && !row.headers.authorization), true);
    assert.equal(JSON.parse(f.storage.getItem('fivefold-arc:event-access'))[event.id].guestToken === (blocked ? first : entrant).guestToken, true);
    assert.equal(f.context.$('#competitionTitle').textContent, blocked ? 'Invite unavailable' : event.name);
  }
  if (!personal) await openEntrant(first);
  const pending = { kind: 'tournament', id: event.id, name: event.name, assignmentId: assignment.id, forRoomCode: f.host.roomCode };
  f.hub.__setPendingForTest(pending);
  const held = f.holdResponse('/api/competitions/tables/bind');
  const checked = Promise.withResolvers(), dispatch = Promise.withResolvers();
  if (change === 'replacement before Start dispatch') {
    const beforeStart = f.hub.beforeStart;
    f.hub.beforeStart = async () => { const guard = await beforeStart(); checked.resolve(); await dispatch.promise; return guard; };
    t.after(() => dispatch.resolve());
  }
  const starting = f.context.startGame();
  await held.entered;
  // The original bind has committed. Link the other assigned seat before the acknowledgement reaches the app.
  await post('tables/claim', { code: f.host.roomCode }, { 'x-event-token': second.guestToken, 'x-connection-id': f.otherSeat.connectionId });
  f.hub.observeTable(f.host.snapshot);
  if (change === 'replacement before Start dispatch') { held.release(); await checked.promise; }
  const markerBlocked = change.startsWith('marker');
  const pendingKey = 'fivefold-arc:pending-competition', storage = f.context.sessionStorage;
  if (markerBlocked || change === 'no stored pending') {
    if (change === 'no stored pending') storage.removeItem(pendingKey);
    const getItem = storage.getItem.bind(storage), setItem = storage.setItem.bind(storage);
    storage.getItem = key => {
      if (key === pendingKey && change === 'marker read unavailable') throw new Error('Synthetic session storage denial.');
      return getItem(key);
    };
    storage.setItem = (key, value) => {
      if (key !== pendingKey) return setItem(key, value);
      if (change === 'marker write ignored') return;
      throw new Error('Synthetic pending write denial.');
    };
    t.after(() => { storage.getItem = getItem; storage.setItem = setItem; });
  }
  if (change === 'personal sign-out') f.switchUser(null);
  else {
    await openEntrant(change === 'same entrant' ? first : second, markerBlocked);
    if (markerBlocked) await openEntrant(second, true);
  }
  held.release(); dispatch.resolve(); await starting;
  const replaced = personal || markerBlocked || change === 'no stored pending' || change.startsWith('replacement');
  assert.equal(f.starts().length, replaced ? 0 : 1, 'Only the initiating entrant can release the actual Start POST.');
  const binds = f.requests.filter(row => row.url.endsWith('/tables/bind'));
  assert.equal(binds.length, 1, 'Observing a replacement entrant cannot rebind the pending group automatically.');
  assert.equal(binds.every(row => personal ? Boolean(row.headers.authorization) && !row.headers['x-event-token']
    : row.headers['x-event-token'] === first.guestToken && !row.headers.authorization), true);
  if (personal || change === 'replacement entrant') {
    assert.equal(f.hub.__pendingForTest(), pending);
    f.context.$('#competitionDialog').dispatch('cancel');
    const reloaded = actualHub(f, f.host); await reloaded.init();
    reloaded.observeTable(f.host.snapshot);
    await assert.rejects(reloaded.beforeStart(), { code: 'TABLE_SETUP_CHANGED' });
    assert.equal(f.requests.filter(row => row.url.endsWith('/tables/bind')).length, 1);
    assert.equal(reloaded.__pendingForTest().id, pending.id);
    const stored = f.context.sessionStorage.getItem('fivefold-arc:pending-competition');
    for (const entrant of entrants.filter(row => row.guestToken)) assert.equal(stored.includes(entrant.guestToken), false);
  }
  if (replaced) assert.equal(f.context.errors[0]?.code, 'TABLE_SETUP_CHANGED');
  else { assert.equal(f.hub.__pendingForTest(), null); assert.deepEqual(f.context.errors, []); assert.equal(f.host.snapshot.turn.gameStarted, true); }
});
