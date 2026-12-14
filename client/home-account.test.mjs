import assert from 'node:assert/strict';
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
    gameAlerts: { reconnect() {} },
    accountSignedInStatus: element(), homeSignOutButton: element(), homeAccountMessage: element(),
    signInButton: element(), myGamesButton: element(), myDecksButton: element(), signOutButton: element(),
    myGamesStatus: element(), myGamesContent: element(), exportAccountButton: element(), deleteAccountButton: element(),
    myGamesDialog: { open: false }, myDecksDialog: { open: false },
    homeAccountSignedIn: false, signOutInFlight: false, signOutAttempt: null, awardProfileEpoch: 0,
    profileLoadAttempt: 0,
    accountHostEpoch: 0, accountViewGeneration: 0, accountDeleteView: null, accountDeleteTask: null,
    privateChallengeProbeEpoch: 0, privateChallengeHomeProbe: null, privateChallengeRequests: { close() {} }, privateChallengeOptions: {},
    nearbyProbeEpoch: 0, nearbyHomeProbe: null, nearbyRequests: { close() {} }, refreshNearbyEntry() {},
    introductionProbeEpoch: 0, introductionHomeProbe: null, pendingIntroductionLink: null, introductionRequests: { close() {} }, comePlayRequests: { close() {} }, refreshIntroductionEntry() {},
    introductionReportRequests: { close() {} }, nearbyPlayerReportRequests: { close() {} }, nearbyPodReportRequests: { close() {} },
    externalAttendanceRequests: { close() {} },
    comePlayBrowseHomeProbe: null, comePlayBrowseRequests: { close() {} }, refreshComePlayBrowseEntry() {},
    playingNowProbeEpoch: 0, playingNowHomeProbe: null, playingNowRequests: { close() {} }, refreshPlayingNowEntry() {},
    createPlayingNowRequest: () => ({ open: () => ({ opened: Promise.resolve(null), isCurrent: () => true, close() {} }) }),
    createPrivateChallengeRequest: () => ({ open: () => ({ opened: Promise.resolve(null), isCurrent: () => true, close() {} }) }),
    accountDiscovery: null, accountAdmission: null, personalSession: null, profileSignInUI: null, discoveredTarget: 'acct_home_owner',
    pendingSeatAssociation: null, registration: { hasCapturedSession: () => false, retire() {} }, discoveryReads: 0,
    currentAccountSession: () => reader.currentSession(), restoredAccountSession: () => reader.restoredSession(),
    isAccountSessionCurrent: value => reader.isCurrent(value),
    $: selector => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); },
    selectedDeckId: 'saved-deck', setupDecks: ['saved-deck'], savedDecks: ['saved-deck'],
    resetAwardProfile() { context.awardProfileEpoch++; }, clearAccountAppearance() {}, retireAccountExport() {},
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
test('Home capabilities wait for My profile to close and use the new current lease', async t => {
  const f = accountFixture(t); await f.ready(); const context = f.context, generations = [], listeners = {};
  const requests = ['PrivateChallenge', 'Nearby', 'PlayingNow', 'ComePlayBrowse', 'PublicIntroduction'], opened = [];
  context.introductionRestoreReady = false; context.startupIntroductionPending = false;
  for (const name of requests) context['create' + name + 'Request'] = () => ({ open() {
    opened.push(name);
    const lease = context.currentPersonalAccess(); generations.push(lease.viewGeneration); let active = true;
    return { opened: Promise.resolve({ enabled: true, newInvitesEnabled: true }), isCurrent: () => active && context.isPersonalLeaseCurrent(lease), close() { active = false; } };
  } });
  context.myGamesDialog.addEventListener = (type, callback) => { listeners[type] = callback; };
  runInContext(app.slice(app.indexOf("myGamesDialog.addEventListener('close'"), app.indexOf('async function showMyGames()')), context);
  f.render(true); await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.$('#privateChallengesButton').hidden, false);
  assert.deepEqual(opened, requests);
  context.myGamesDialog.open = true; f.render(true); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, requests);
  assert.equal(context.$('#privateChallengesButton').hidden, true);
  context.myGamesDialog.open = false; listeners.close(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.$('#privateChallengesButton').hidden, false);
  assert.deepEqual(opened, [...requests, ...requests]);
  assert.ok(generations[requests.length] > generations[0]);
  context.myGamesDialog.open = true; f.render(false);
  context.myGamesDialog.open = false; listeners.close(); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(opened, [...requests, ...requests]);
});
test('a retired Home capability response cannot reshow Private challenges after sign-out', async t => {
  const f = accountFixture(t); await f.ready(); const context = f.context; let finish, active = true;
  context.createPrivateChallengeRequest = () => ({ open: () => ({ opened: new Promise(resolve => { finish = resolve; }),
    isCurrent: () => active, close() { active = false; } }) });
  f.render(true); f.render(false); finish({ enabled: true, newInvitesEnabled: true }); await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.$('#privateChallengesButton').hidden, true); assert.equal(active, false);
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
    assert.equal(view.myDecksButton.disabled, !signedIn);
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
  finish();
  await attempt;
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
