import { clearDeckGameNotes } from './deck-game-notes.mjs';
import assert from 'node:assert/strict';
import { retireBrowserSubscription } from './game-alert-pause.mjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Script, createContext, runInContext } from 'node:vm';
import { createAccountSessionReader } from './account-auth.js';
import { createAccountDeletionRecovery } from './account-deletion-recovery.js';

const app = await readFile(new URL('./app.js', import.meta.url), 'utf8');
const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('async function signOut()'), app.indexOf('function openSignIn('));
function sourceFunction(name) {
  const match = new RegExp(`(?:async )?function ${name}\\(`).exec(app);
  assert.ok(match, `actual function ${name}`);
  for (let end = app.indexOf('}', match.index); end >= 0; end = app.indexOf('}', end + 1)) {
    const value = app.slice(match.index, end + 1);
    try { new Script(`(${value})`); return value; } catch { /* Complete function. */ }
  }
  assert.fail(`complete function ${name}`);
}
const element = () => ({ hidden: false, disabled: false, textContent: '', value: '', checked: false,
  replaceChildren() {}, append() {}, remove() {}, addEventListener() {}, classList: { replace() {} } });

function accountFixture(t, providerSignOut = async () => {}) {
  const auth = { currentUser: { uid: 'home-owner', getIdToken: async () => 'home-token' } };
  let emit;
  const reader = createAccountSessionReader({ load: async () => ({ auth,
    subscribe(next) { emit = next; next(auth.currentUser); return () => {}; } }) });
  const nodes = new Map(), records = new Map();
  const storage = { get length() { return records.size; }, key: index => [...records.keys()][index] ?? null,
    getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value), removeItem: key => records.delete(key) };
  const context = createContext({
    gameAlerts: { reconnect() {} }, retireBrowserSubscription,
    accountSignedInStatus: element(), homeSignOutButton: element(), homeAccountMessage: element(),
    signInButton: element(), myGamesButton: element(), myDecksButton: element(), signOutButton: element(),
    myGamesStatus: element(), myGamesContent: element(), exportAccountButton: element(), deleteAccountButton: element(),
    myGamesDialog: { open: false }, myDecksDialog: { open: false },
    homeAccountSignedIn: false, signOutInFlight: false, signOutAttempt: null, awardProfileEpoch: 0,
    profileLoadAttempt: 0,
    accountHostEpoch: 0, accountViewGeneration: 0, accountDeleteView: null, accountDeleteTask: null,
    homeEntryProbe: null, personalAccountToken: async () => null, AbortController, privateChallengeRequests: { close() {} }, privateChallengeOptions: {},
    nearbyRequests: { close() {} },
    pendingIntroductionLink: null, introductionRequests: { close() {} }, comePlayRequests: { close() {} },
    introductionReportRequests: { close() {} }, nearbyPlayerReportRequests: { close() {} }, nearbyPodReportRequests: { close() {} },
    externalAttendanceRequests: { close() {} },
    comePlayBrowseHomeProbe: null, comePlayBrowseRequests: { close() {} }, refreshComePlayBrowseEntry() {},
    playingNowRequests: { close() {} },
    accountDiscovery: null, accountAdmission: null, personalSession: null, profileSignInUI: null, discoveredTarget: 'acct_home_owner',
    pendingSeatAssociation: null, registration: { hasCapturedSession: () => false, retire() {} }, discoveryReads: 0,
    currentAccountSession: () => reader.currentSession(), restoredAccountSession: () => reader.restoredSession(),
    isAccountSessionCurrent: value => reader.isCurrent(value),
    $: selector => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); },
    selectedDeckId: 'saved-deck', setupDecks: ['saved-deck'], savedDecks: ['saved-deck'],
    resetAwardProfile() { context.awardProfileEpoch++; }, clearAccountAppearance() {}, retireAccountExport() {},
    removedKeys: [],
    clearDeckGameNotes: accountId => clearDeckGameNotes(accountId, {
      sessionStorage: { removeItem: key => context.removedKeys.push(key) },
    }),
    clearPrivateDeckState() { context.selectedDeckId = ''; context.setupDecks = []; context.savedDecks = []; }, competitionHub: { authChanged() {} },
    async signOutAccount() { await providerSignOut(); auth.currentUser = null; emit(null); },
  });
  const recovery = createAccountDeletionRecovery({ storage, getSession: context.currentAccountSession,
    getRestoredSession: context.restoredAccountSession, isSessionCurrent: context.isAccountSessionCurrent,
    fetchImpl: async url => {
      assert.equal(url, '/api/account/deletion-context', 'Home reacquires authority through strict read-only discovery.');
      context.discoveryReads++;
      return Response.json({ context: { targetAccountId: 'acct_home_owner', available: true, pendingDeletions: [] } });
    } });
  context.accountRecovery = recovery;
  runInContext(['accountRecoveryError', 'currentPersonalAccess', 'isPersonalLeaseCurrent', 'retireAccountView',
    'retirePrivateSettings', 'retirePersonalAccount', 'applyAccountObservation', 'discoverPersonalAccount',
    'currentSeatAssociation', 'ownsProfileSignInUI', 'renderAccountRecovery'].map(sourceFunction).join('\n') + '\n' + source, context);
  reader.subscribeInvalidation(context.retirePersonalAccount);
  t.after(() => { recovery.dispose(); reader.dispose(); });
  return {
    context,
    ready: () => context.discoverPersonalAccount({ restore: true }),
    render: signedIn => context.renderHomeAccount(signedIn),
    signOut: () => context.signOut(),
  };
}

test('Home initially shows signed-out status and a visible disabled sign-out button', () => {
  const status = html.match(/<p\b[^>]*id="accountSignedInStatus"[^>]*>[^<]*<\/p>/)?.[0];
  const button = html.match(/<button\b[^>]*id="homeSignOutButton"[^>]*>[^<]*<\/button>/)?.[0];
  assert.ok(status && button, 'Home needs both account status and sign out');
  assert.doesNotMatch(status, /\bhidden\b/);
  assert.match(status, />Signed out<\/p>/);
  assert.doesNotMatch(button, /\bhidden\b/);
  assert.match(button, /\bdisabled\b/);
});
test('Home uses two requests after Profile closes and binds the results to the new account view', async t => {
  const f = accountFixture(t); await f.ready(); const context = f.context, generations = [], listeners = {};
  const opened = [];
  context.introductionRestoreReady = false; context.startupIntroductionPending = false;
  context.personalAccountToken = async () => 'fixture';
  context.personalFetch = async (lease, path, init) => {
    opened.push(path); generations.push(lease.viewGeneration);
    assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit');
    return { status: 200, json: async () => ({ challenges: true, nearby: false, introductions: true, playingNow: false }) };
  };
  context.createComePlayBrowseRequest = () => ({ open() {
    opened.push('browse');
    return { opened: Promise.resolve(null), isCurrent: () => true, close() {} };
  } });
  context.myGamesDialog.addEventListener = (type, callback) => { listeners[type] = callback; };
  runInContext(app.slice(app.indexOf("myGamesDialog.addEventListener('close'"), app.indexOf('async function showMyGames()')), context);
  const requests = ['browse', '/api/community/home/capabilities'];
  f.render(true); await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.$('#privateChallengesButton').hidden, false);
  assert.equal(context.$('#nearbyButton').hidden, true);
  assert.equal(context.$('#publicIntroductionButton').hidden, false);
  assert.equal(context.$('#playingNowButton').hidden, true);
  assert.deepEqual(opened, requests);
  context.myGamesDialog.open = true; f.render(true); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, requests);
  assert.equal(context.$('#privateChallengesButton').hidden, true);
  context.myGamesDialog.open = false; listeners.close(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.$('#privateChallengesButton').hidden, false);
  assert.deepEqual(opened, [...requests, ...requests]);
  assert.ok(generations[1] > generations[0]);
  context.myGamesDialog.open = true; f.render(false);
  context.myGamesDialog.open = false; listeners.close(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, [...requests, ...requests]);
});
test('a retired Home response cannot show controls or open links after sign-out', async t => {
  const f = accountFixture(t); await f.ready(); const context = f.context; let finish, signal;
  const opened = [];
  context.document = { activeElement: null };
  context.introductionRestoreReady = true; context.startupIntroductionPending = false;
  context.pendingIntroductionLink = 'intro_fixture';
  context.competitionHub.openPublicIntroduction = id => opened.push(id);
  context.personalAccountToken = async () => 'fixture';
  context.personalFetch = async (lease, path, init) => {
    signal = init.signal;
    return { status: 200, json: () => new Promise(resolve => { finish = resolve; }) };
  };
  f.render(true); await new Promise(resolve => setImmediate(resolve));
  f.render(false);
  assert.equal(signal.aborted, true);
  finish({ challenges: true, nearby: true, introductions: true, playingNow: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, []);
  for (const button of ['privateChallenges', 'nearby', 'publicIntroduction', 'playingNow']) {
    assert.equal(context.$('#' + button + 'Button').hidden, true);
  }
});
test('Home does not show controls on an incomplete or mistyped visibility response', async t => {
  const f = accountFixture(t); await f.ready(); const context = f.context;
  context.personalAccountToken = async () => 'fixture';
  for (const flags of [{ nearby: true }, { challenges: true, nearby: true, introductions: true, playingNow: 'false' }]) {
    context.personalFetch = async () => ({ status: 200, json: async () => flags });
    f.render(true); await new Promise(resolve => setImmediate(resolve));
    for (const button of ['privateChallenges', 'nearby', 'publicIntroduction', 'playingNow']) {
      assert.equal(context.$('#' + button + 'Button').hidden, true);
    }
  }
});
for (const early of [true, false]) test('Home opens an introduction once when visibility arrives ' + (early ? 'first' : 'last'), async t => {
  const f = accountFixture(t); await f.ready(); const context = f.context, opened = [];
  context.document = { activeElement: null };
  context.introductionRestoreReady = false; context.startupIntroductionPending = true;
  context.pendingIntroductionLink = 'intro_fixture';
  context.competitionHub.isOpen = () => false;
  context.competitionHub.openPublicIntroduction = id => opened.push(id);
  let count = 0, finish;
  context.personalAccountToken = async () => 'fixture';
  context.personalFetch = async () => {
    count++;
    return { status: 200, json: () => new Promise(resolve => { finish = resolve; }) };
  };
  f.render(true); await new Promise(resolve => setImmediate(resolve));
  const result = { challenges: false, nearby: true, introductions: true, playingNow: false };
  if (early) { finish(result); await new Promise(resolve => setImmediate(resolve)); }
  context.introductionRestoreReady = true;
  context.openPendingIntroduction();
  if (!early) finish(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 1);
  assert.equal(context.$('#nearbyButton').hidden, false);
  assert.deepEqual(opened, ['intro_fixture']);
  assert.equal(context.pendingIntroductionLink, null);
});

test('guest and signed-in Home keep account status and sign out visible', t => {
  const account = accountFixture(t);
  for (const signedIn of [false, true, false]) {
    account.render(signedIn);
    const view = account.context;
    assert.equal(view.accountSignedInStatus.hidden, false);
    assert.equal(view.accountSignedInStatus.textContent, signedIn ? 'Signed in' : 'Signed out');
    assert.equal(view.homeSignOutButton.hidden, false);
    assert.equal(view.homeSignOutButton.disabled, !signedIn);
    assert.equal(view.signInButton.hidden, signedIn);
    assert.equal(view.$('#joinSignInDeckButton').hidden, signedIn);
    assert.equal(view.myGamesButton.disabled, !signedIn);
    assert.equal(view.myDecksButton.disabled, false);
    assert.equal(view.myDecksButton.textContent, signedIn ? 'My decks' : 'Commander gallery');
  }
});

test('signing out waits for completion, blocks repeats, then restores guest Home', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  let calls = 0;
  const account = accountFixture(t, () => { calls++; return pending; });
  await account.ready();
  account.render(true);
  const attempt = account.signOut();
  assert.equal(account.context.accountSignedInStatus.textContent, 'Signed in');
  assert.equal(account.context.homeSignOutButton.textContent, 'Signing out…');
  assert.equal(account.context.homeSignOutButton.disabled, true);
  assert.equal(account.context.signOutButton.disabled, true);
  account.render(true);
  assert.equal(account.context.homeSignOutButton.disabled, true, 'account refresh cannot unlock a pending sign-out');
  await account.signOut();
  assert.equal(calls, 1);
  account.context.removedKeys.length = 0;
  finish();
  await attempt;
  assert.ok(account.context.removedKeys.includes('fivefold-arc:deck-game-notes:v1:acct_home_owner'));
  assert.equal(account.context.accountSignedInStatus.textContent, 'Signed out');
  assert.equal(account.context.homeSignOutButton.textContent, 'Sign out');
  assert.equal(account.context.homeSignOutButton.disabled, true);
  assert.equal(account.context.signOutButton.disabled, false);
  assert.equal(account.context.signInButton.hidden, false);
  assert.equal(account.context.homeAccountMessage.hidden, true);
});

test('failed sign-out stays signed in, shows a Home error, and allows retry', async t => {
  let calls = 0;
  const account = accountFixture(t, async () => {
    if (++calls === 1) throw new Error('Connection unavailable. Try again.');
  });
  await account.ready();
  const oldLease = account.context.currentPersonalAccess(), priorDiscovery = account.context.discoveryReads;
  account.render(true);
  await account.signOut();
  assert.equal(account.context.accountSignedInStatus.textContent, 'Signed in');
  assert.equal(account.context.homeSignOutButton.disabled, false);
  assert.equal(account.context.homeSignOutButton.textContent, 'Sign out');
  assert.equal(account.context.homeAccountMessage.hidden, false);
  assert.equal(account.context.homeAccountMessage.textContent, 'Connection unavailable. Try again.');
  assert.equal(account.context.myGamesStatus.textContent, account.context.homeAccountMessage.textContent);
  assert.equal(account.context.selectedDeckId, 'saved-deck');
  assert.equal(account.context.isPersonalLeaseCurrent(oldLease), false);
  assert.ok(account.context.discoveryReads > priorDiscovery, 'The same-owner failure reacquires fresh strict authority.');
  assert.equal(account.context.currentPersonalAccess().status, 'authorized');
  assert.notEqual(account.context.currentPersonalAccess().hostEpoch, oldLease.hostEpoch);
  await account.signOut();
  assert.equal(calls, 2);
  assert.equal(account.context.accountSignedInStatus.textContent, 'Signed out');
  assert.equal(account.context.homeAccountMessage.hidden, true);
});

test('reopening Sign in hides profile settings while preserving either saved interface choice', () => {
  const openSignInSource = app.slice(app.indexOf('function openSignIn('), app.indexOf('async function signInWithEmailPassword('));
  const profileFields = ['accountPreferredNameField', 'accountDefaultPlayerCountField', 'accountDefaultRoundLimitField',
    'accountInterfaceStyleField', 'accountPersonalSkinField', 'accountUsePersonalSkinField'];
  for (const style of ['dial', 'button']) for (const pending of [false, true]) {
    const elements = Object.fromEntries([...profileFields, 'myGamesStatus', 'myGamesContent', 'accountSkinRewards',
      'emailSignInFields', 'accountPassword', 'myGamesSignInButton', 'emailSignInButton', 'forgotPasswordButton',
      'createAccountButton', 'saveAccountPreferencesButton', 'exportAccountButton', 'deleteAccountButton', 'signOutButton']
      .map(name => [name, { hidden: false, value: '', classList: { replace() {} } }]));
    const context = createContext({
      ...elements, pendingSignInReturn: null, profileLoadAttempt: 0, registration: { pending },
      accountInterfaceStyle: { value: style }, interfaceStyle: style,
      accountPreferences: { interfaceStyle: style },
      localStorage: { setItem() { throw new Error('Opening Sign in must not write preferences'); } },
      myGamesDialog: { open: false, querySelector() { return {}; }, showModal() { this.open = true; } },
      pendingSeatAssociation: null, profileSignInUI: null, accountRecovery: { state: () => ({ phase: 'guest', operations: [], targetAccountId: null, available: false }) },
      $: selector => elements[selector.slice(1)] ||= element(),
    });
    runInContext(['currentSeatAssociation', 'ownsProfileSignInUI', 'renderAccountRecovery'].map(sourceFunction).join('\n') + '\n' + openSignInSource, context);
    context.openSignIn();
    for (const name of profileFields) assert.equal(context[name].hidden, true, `${name} must stay out of Sign in`);
    assert.equal(context.myGamesDialog.open, true);
    assert.equal(context.createAccountButton.hidden, false, 'Create account must be available in the initial chooser');
    if (pending) assert.equal(context.myGamesStatus.textContent, 'Creating your account…');
    assert.equal(context.accountInterfaceStyle.value, style);
    assert.equal(context.interfaceStyle, style);
    assert.equal(context.accountPreferences.interfaceStyle, style);
  }
});
