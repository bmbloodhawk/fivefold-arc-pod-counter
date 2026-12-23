import assert from 'node:assert/strict';
import { retireBrowserSubscription } from './game-alert-pause.mjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { renderDeckLibrary as renderSavedDeckLibrary } from './deck-library-view.js';
import { clearDeckGameNotes } from './deck-game-notes.mjs';
import { clearDeckSelection } from './deck-selection.mjs';
import { clearDeckReviewReceipts } from './deck-review-receipts.mjs';
import { clearCommunityAvailability } from './community-availability.mjs';
import { forgetRequestActivity } from './community-request-activity.mjs';
import { forgetVenueFavorites } from './come-play-venue-favorites.mjs';
import { createAccountDeletionRecovery } from './account-deletion-recovery.js';

const app = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

// Use the mounted dispatch/response guards; credential discovery is controlled by
// this fixture's existing delayed token and profile retirement boundaries.
const personalGuardSource = app.slice(app.indexOf('function accountRecoveryError('), app.indexOf('function retireAccountView('))
  + app.slice(app.indexOf('async function personalFetch('), app.indexOf('function isAccountDeleteViewCurrent('));
function installPersonalGate(context) {
  const sessionKey = Object.freeze({}); let access = 'authorized';
  Object.assign(context, { accountHostEpoch: 0, accountViewGeneration: 0, accountDeleteView: null,
    homeEntryProbe: null, AbortController, privateChallengeRequests: { close() {} },
    nearbyRequests: { close() {} },
    pendingIntroductionLink: null, introductionRequests: { close() {} }, comePlayRequests: { close() {} },
    introductionReportRequests: { close() {} }, nearbyPlayerReportRequests: { close() {} }, nearbyPodReportRequests: { close() {} },
    externalAttendanceRequests: { close() {} },
    comePlayBrowseHomeProbe: null, comePlayBrowseRequests: { close() {} }, refreshComePlayBrowseEntry() {},
    playingNowRequests: { close() {} },
    privateChallengeOptions: {}, createPrivateChallengeRequest: () => ({ open: () => ({ opened: Promise.resolve(null), isCurrent: () => true, close() {} }) }),
    accountDeleteTask: null, accountDiscovery: null, accountAdmission: null, accountSignInIntent: null, profileSignInUI: null, discoveredTarget: 'acct_fixture',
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
    renderAccountRecovery() {}, ownsProfileSignInUI: () => false,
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
const extract = (from, to) => app.slice(app.indexOf(from), app.indexOf(to, app.indexOf(from)));
const navigationStart = app.indexOf('let deckEditorOpen');
const navigationSource = navigationStart < 0 ? '' : app.slice(navigationStart, app.indexOf('async function showMyDecks(', navigationStart));
const source = navigationSource + extract('async function showMyDecks(', 'async function saveAccountPreferences(')
  + extract('async function finishAccountSignIn(', 'async function restoreSavedAccountSession(')
  + extract('async function signOut()', 'function openSignIn(')
  + extract('async function deleteAccountData()', 'function clearAccountAppearance(')
  + extract('function resetAwardProfile()', 'async function saveGameToHistory(');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const copy = value => JSON.parse(JSON.stringify(value));
const privateDeck = { deckId: 'deck_A', commanderName: 'Private Commander A',
  commanderNames: ['Private Commander A', 'Private Partner A'], commanderColors: [['R'], ['G']],
  name: 'Private A deck', notes: 'PRIVATE_A_NOTES', colors: ['R', 'G'], favorite: true };

function fixture({ failSignOut = false, pendingLookup = false, pendingWrite = false, pendingPreferences = false,
  confirmDelete = true, failDelete = false, failPopup = false, pendingSignOut = false, pendingDelete = false,
  pendingToken = false } = {}) {
  const lookup = deferred(), write = deferred(), preferences = deferred();
  const lookupEntered = deferred(), writeEntered = deferred(), preferencesEntered = deferred();
  const signOutResponse = deferred(), deleteResponse = deferred(), deleteEntered = deferred(), tokenResponse = deferred();
  const element = value => ({ value: value ?? '', checked: false, disabled: false, hidden: false,
    textContent: '', innerHTML: '', setAttribute() {}, removeAttribute() {}, remove() {}, focus() {}, reset() {} });
  const radio = ['1', '2'].map(element), colors = ['W', 'U', 'B', 'R', 'G'].map(element);
  radio[1].checked = true;
  colors.forEach(input => { input.checked = ['R', 'G'].includes(input.value); });
  const dialog = () => ({ open: false, close() { this.open = false; }, showModal() { this.open = true; } });
  let token = 'token_A';
  const sessionKeys = new Map(), sessions = new Map(), serverOperations = new Map();
  const accountTargets = new Map([['token_A', 'acct_token_A'], ['token_B', 'acct_token_B']]);
  const recoveryStorage = new Map();
  const storage = { get length() { return recoveryStorage.size; }, key(index) { return [...recoveryStorage.keys()][index] ?? null; },
    getItem: key => recoveryStorage.get(key) ?? null, setItem: (key, value) => recoveryStorage.set(key, value), removeItem: key => recoveryStorage.delete(key) };
  const sessionFor = value => {
    if (!value) return null;
    if (!sessionKeys.has(value)) sessionKeys.set(value, Object.freeze({}));
    if (!sessions.has(value)) sessions.set(value, Object.freeze({ uid: 'fixture-' + value, token: value, sessionKey: sessionKeys.get(value) }));
    return sessions.get(value);
  };
  const removedStorage = [], sessionValues = new Map();
  const sessionStorage = {
    getItem: key => sessionValues.get(key) ?? null,
    setItem: (key, value) => sessionValues.set(key, value),
    removeItem(key) { removedStorage.push(key); sessionValues.delete(key); },
  };
  const window = { confirm: () => confirmDelete, sessionStorage, localStorage: storage };
  const context = createContext({
    gameAlerts: { reconnect() {} }, retireBrowserSubscription,
    awardProfileEpoch: 0, editingDeckId: 'deck_A', deckCommanderColors: [['R'], ['G']],
    deckCommanderName: element('Private Commander A'), deckCommanderNameTwo: element('Private Partner A'),
    deckCommanderNameTwoField: element(), deckName: element('Private A deck'), deckNotes: element('PRIVATE_A_NOTES'),
    deckFavorite: { ...element(), checked: true },
    deckCommanderStatus: { ...element(), textContent: 'Editing private A colors' },
    createDeckButton: { ...element(), textContent: 'Update deck' }, findDeckColorsButton: element(),
    myDecksStatus: { ...element(), textContent: 'Editing Private Commander A' },
    myDecksContent: { ...element(), innerHTML: '<ul><li>PRIVATE_A_NOTES</li></ul>' }, myDecksSignInButton: element(),
    deckLibraryView: element(), deckEditor: element(), deckSearch: element(), addDeckButton: element(),
    cancelDeckEditorButton: element(), myDecksTitle: element(), closeMyDecksButton: element(),
    deckCommanderMatches: [0, 1].map(() => ({ hidden: true, replaceChildren() {} })),
    myGamesStatus: element(), myGamesDialog: dialog(), myDecksDialog: dialog(),
    myGamesContent: element(), exportAccountButton: element(), deleteAccountButton: element(),
    signOutButton: element(), homeSignOutButton: element(), homeAccountMessage: element(),
    accountSignedInStatus: element(), signInButton: element(), myGamesButton: element(), myDecksButton: element(),
    savedDecks: [copy(privateDeck)], setupDecks: [copy(privateDeck)], commanderDecks: [copy(privateDeck)], selectedDeckId: 'deck_A',
    signOutInFlight: false, signOutAttempt: null, homeAccountSignedIn: true, pendingSignInReturn: null,
    state: { podCode: 'TABLE1', ownerPlayerId: 'P2', players: [{ id: 'P2', life: 37 }] },
    transport: { status: 'connected', roomCode: 'TABLE1', seatId: 1,
      clearSession() { assert.fail('Account privacy cleanup must not leave the shared Table.'); } },
    dom: { createName: element(), joinName: element(), roundLimitMinutes: element(), landing: element(), joinSeatView: element(),
      createDeck: { ...element(), innerHTML: '<option>Private A deck</option>' },
      joinDeck: { ...element(), innerHTML: '<option>Private A deck</option>' },
      saveGameDeck: { ...element(), innerHTML: '<option>Private A deck</option>' },
      commanderDeck: { ...element(), innerHTML: '<option>Private A deck</option>' },
      createDeckField: element(), joinDeckField: element(), commanderDeckField: element() },
    currentAccountToken: async () => pendingToken && token === 'token_A' ? tokenResponse.promise : token,
    async googleAccountSession() { if (failPopup) throw new Error('Popup cancelled'); return sessionFor(token); },
    async signOutAccount() {
      const retiringToken = token;
      if (pendingSignOut) await signOutResponse.promise;
      if (failSignOut) throw new Error('Provider sign-out unavailable');
      if (token === retiringToken) token = null;
    },
    normaliseIdentity: values => [...new Set(values)], escapeHtml: value => String(value), renderSavedDeckLibrary,
    $(selector) {
      if (selector.includes('input[name="deckCommanderCount"]')) {
        const value = /\[value=["']?([12])/.exec(selector)?.[1];
        return value ? radio.find(input => input.value === value) : radio.find(input => input.checked);
      }
      return element();
    },
    $$(selector) {
      if (selector === 'input[name="deckColors"]:checked') return colors.filter(input => input.checked);
      if (selector === 'input[name="deckColors"]') return colors;
      if (selector === 'input[name="deckCommanderCount"]') return radio;
      return [];
    },
    lookupCommanderIdentity(name) { lookupEntered.resolve(); return pendingLookup ? lookup.promise : Promise.resolve({ name, colors: ['G'] }); },
    requests: [], deletions: [], contextReads: 0,
    async fetch(url, options = {}) {
      if (String(url).startsWith('/api/account/deletion-context')) {
        const query = new URL(String(url), 'http://fixture.local').searchParams;
        if (!query.size) context.contextReads++;
        const owner = String(options.headers.authorization).slice(7);
        const value = query.get('deletionId');
        return { status: 200, ok: true, json: async () => value ? { deletion: serverOperations.get(value) || null }
          : { context: { targetAccountId: accountTargets.get(owner) ?? null, available: Boolean(accountTargets.get(owner)),
            pendingDeletions: [...serverOperations.values()].filter(row => row.status === 'pending' && row.targetAccountId === accountTargets.get(owner)) } } };
      }
      if (options.method === 'DELETE') {
        const intent = JSON.parse(options.body);
        assert.deepEqual(Object.keys(intent).sort(), ['deletionId', 'targetAccountId']);
        context.deletions.push({ url, options });
        serverOperations.set(intent.deletionId, { ...intent, step: 0, status: 'pending' }); deleteEntered.resolve();
        const response = pendingDelete ? await deleteResponse.promise : { ok: !failDelete };
        if (response.ok) {
          serverOperations.set(intent.deletionId, { ...intent, step: 5, status: 'complete' });
          const owner = String(options.headers.authorization).slice(7);
          if (accountTargets.get(owner) === intent.targetAccountId) accountTargets.set(owner, null);
        }
        return { ...response, status: response.ok ? 204 : 503 };
      }
      if (url === '/api/account/preferences') {
        preferencesEntered.resolve();
        return pendingPreferences ? preferences.promise : { ok: true, json: async () => ({ preferences: { defaultPlayerCount: 4 } }) };
      }
      if (['POST', 'PATCH'].includes(options.method)) {
        context.requests.push({ url, method: options.method, headers: { ...options.headers }, body: JSON.parse(options.body) });
        writeEntered.resolve(); return pendingWrite ? write.promise : { ok: true };
      }
      return { ok: true, json: async () => ({ decks: token === 'token_A' ? [copy(privateDeck)] : [] }) };
    },
    appearanceCatchUp: { reset() {} }, unlockedAchievementsByGame: new Map(),
    savedGameKey: null, savingGameKey: null, savedGameMoment: null,
    clearAccountAppearance() {}, retireAccountExport() {}, applyAccountPreferences() {}, competitionHub: { authChanged() {} },
    removedStorage, sessionStorage, window,
    clearDeckGameNotes: id => clearDeckGameNotes(id, window),
    clearDeckSelection: id => clearDeckSelection(id, window),
    clearDeckReviewReceipts: id => clearDeckReviewReceipts(id, window),
    clearCommunityAvailability: id => clearCommunityAvailability(id, window),
    forgetRequestActivity, forgetVenueFavorites,
    async loadSetupDecks() { context.setupDecks = token === 'token_A' ? [copy(privateDeck)] : []; },
    showView() {}, showJoinStep() {},
  });
  installPersonalGate(context);
  context.currentAccountSession = async () => sessionFor(await context.currentAccountToken());
  context.isAccountSessionCurrent = session => Boolean(session && session === sessionFor(token));
  context.personalSession = sessionFor(token); context.discoveredTarget = accountTargets.get(token);
  context.accountRecovery = createAccountDeletionRecovery({ storage, fetchImpl: context.fetch,
    getSession: context.currentAccountSession, getRestoredSession: context.currentAccountSession,
    isSessionCurrent: context.isAccountSessionCurrent, createId: () => '11111111-1111-4111-8111-111111111111',
    onState(event) { const view = context.accountDeleteView; if (event.type === 'intent' && view && event.state.uid === view.uid && event.intent.targetAccountId === view.targetAccountId) view.deletionId = event.intent.deletionId; },
  });
  context.restoredAccountSession = context.currentAccountSession;
  runInContext(app.slice(app.indexOf('async function captureRegistrationSession('), app.indexOf('async function personalAccountToken('))
    + app.slice(app.indexOf('function retireAccountView('), app.indexOf('function retirePrivateSettings('))
    + app.slice(app.indexOf('function isAccountDeleteViewCurrent('), app.indexOf('function renderAccountRecovery(')) + source, context);
  const activateEditor = () => { if (navigationSource) runInContext('deckEditorOpen = true; deckEditor.hidden = false; deckLibraryView.hidden = true;', context); };
  activateEditor();
  context.deckEditor.reset = () => {
    context.deckCommanderName.value = ''; context.deckCommanderNameTwo.value = ''; context.deckName.value = ''; context.deckNotes.value = '';
    context.deckFavorite.checked = false; radio.forEach(input => { input.checked = input.value === '1'; });
    colors.forEach(input => { input.checked = false; });
  };
  const draft = () => ({ commanderNames: [context.deckCommanderName.value, context.deckCommanderNameTwo.value],
    count: radio.find(input => input.checked)?.value, name: context.deckName.value, notes: context.deckNotes.value,
    favorite: context.deckFavorite.checked, colors: colors.filter(input => input.checked).map(input => input.value),
    commanderColors: copy(context.deckCommanderColors), editingDeckId: context.editingDeckId });
  const assertCleared = () => {
    assert.deepEqual(draft(), { commanderNames: ['', ''], count: '1', name: '', notes: '', favorite: false,
      colors: [], commanderColors: [], editingDeckId: null });
    assert.equal(context.deckCommanderNameTwoField.hidden, true);
    assert.equal(context.createDeckButton.textContent, 'Save deck');
    assert.doesNotMatch(context.deckCommanderStatus.textContent + context.myDecksStatus.textContent, /Private|PRIVATE_A|private A/);
    assert.doesNotMatch(context.myDecksContent.innerHTML, /PRIVATE_A_NOTES/);
    assert.equal(context.savedDecks.some(deck => deck.deckId === 'deck_A'), false);
    assert.equal(context.commanderDecks.some(deck => deck.deckId === 'deck_A'), false);
    assert.equal(context.selectedDeckId, '');
    for (const name of ['createDeck', 'joinDeck', 'saveGameDeck', 'commanderDeck']) {
      assert.doesNotMatch(context.dom[name].innerHTML, /Private|PRIVATE_A/);
    }
    for (const name of ['createDeckField', 'joinDeckField', 'commanderDeckField']) assert.equal(context.dom[name].hidden, true);
    assert.ok(context.removedStorage.includes('fivefold-arc:confirmed-commander-deck'));
  };
  const fillB = () => {
    activateEditor();
    context.editingDeckId = null;
    radio[0].checked = true; radio[1].checked = false;
    context.deckCommanderName.value = 'Commander B'; context.deckCommanderNameTwo.value = '';
    context.deckName.value = 'Fresh B deck'; context.deckNotes.value = 'Private B notes'; context.deckFavorite.checked = false;
    context.deckCommanderColors = []; colors.forEach(input => { input.checked = input.value === 'G'; });
  };
  function switchProvider(value) {
    if (token === value) return;
    token = value;
    context.retirePersonalAccount();
  }
  return { context, radio, colors, draft, assertCleared, fillB, lookup, write, preferences,
    lookupEntered, writeEntered, preferencesEntered, signOutResponse, deleteResponse, deleteEntered, tokenResponse,
    recoveryStorage, serverOperations,
    setToken: switchProvider,
    signInB() { switchProvider('token_B'); return context.finishAccountSignIn(token); } };
}

test('successful sign-out removes the previous private deck editor and cached library', async () => {
  const f = fixture();
  const key = 'fivefold-arc:deck-game-notes:v1:acct_token_';
  f.context.sessionStorage.setItem(key + 'A', '{}');
  f.context.sessionStorage.setItem(key + 'B', '{}');
  await f.context.signOut();
  f.assertCleared();
  assert.equal(f.context.sessionStorage.getItem(key + 'A'), null);
  assert.equal(f.context.sessionStorage.getItem(key + 'B'), '{}');
  assert.equal(f.context.homeAccountSignedIn, false);
});

test('a new signed-in profile clears the old editor before preferences finish loading', async () => {
  const f = fixture({ pendingPreferences: true });
  const signingIn = f.signInB();
  await f.preferencesEntered.promise;
  const checkpoint = f.draft();
  f.preferences.resolve({ ok: true, json: async () => ({ preferences: { defaultPlayerCount: 4 } }) });
  await signingIn;
  assert.equal(checkpoint.notes, '', 'The old private notes must leave the DOM before network reads finish.');
  f.assertCleared();
});

test('successful sign-out keeps the shared Table seat and gameplay state intact', async () => {
  const f = fixture();
  const state = copy(f.context.state);
  await f.context.signOut();
  assert.deepEqual(copy(f.context.state), state);
  assert.equal(f.context.transport.status, 'connected');
  assert.equal(f.context.transport.roomCode, 'TABLE1');
  assert.equal(f.context.transport.seatId, 1);
});

test('a fresh deck after account switching uses POST and the new account rather than the old edit target', async () => {
  const f = fixture();
  await f.context.signOut();
  await f.signInB();
  assert.equal(f.context.editingDeckId, null, 'The old account edit target must be retired.');
  f.fillB();
  await f.context.createDeck();
  assert.equal(f.context.requests.length, 1);
  assert.equal(f.context.requests[0].method, 'POST');
  assert.equal(f.context.requests[0].url, '/api/account/decks');
  assert.equal(f.context.requests[0].headers.authorization, 'Bearer token_B');
  assert.equal(f.context.requests[0].body.notes, 'Private B notes');
});

test('successful Google sign-in from My Decks clears the previous private editor and advances its profile generation', async () => {
  const f = fixture();
  f.setToken('token_B');
  const beforeEpoch = f.context.awardProfileEpoch;
  await f.context.showMyDecks(true);
  f.assertCleared();
  assert.ok(f.context.awardProfileEpoch > beforeEpoch);
  assert.equal(f.context.homeAccountSignedIn, true);
});

test('a cancelled Google sign-in from My Decks preserves the current authenticated draft', async () => {
  const f = fixture({ failPopup: true });
  const before = f.draft(), beforeEpoch = f.context.awardProfileEpoch;
  await f.context.showMyDecks(true);
  assert.deepEqual(f.draft(), before);
  assert.equal(f.context.awardProfileEpoch, beforeEpoch);
  assert.equal(f.context.homeAccountSignedIn, true);
  assert.match(f.context.myDecksStatus.textContent, /Popup cancelled/);
});

test('reopening My decks in the same profile starts at its library and cancels the dismissed editor draft', async () => {
  const f = fixture();
  f.context.myDecksDialog.close(); f.context.openMyDecks();
  await f.context.showMyDecks();
  assert.equal(f.context.deckEditor.hidden, true); assert.equal(f.context.deckLibraryView.hidden, false);
  assert.deepEqual(f.draft(), { commanderNames: ['', ''], count: '1', name: '', notes: '', favorite: false,
    colors: [], commanderColors: [], editingDeckId: null });
  assert.equal(f.context.savedDecks[0].notes, privateDeck.notes); assert.equal(f.context.requests.length, 0);
});

test('failed sign-out preserves the authenticated account draft and enables retry with fresh authority', async () => {
  const f = fixture({ failSignOut: true });
  const before = f.draft(), oldLease = await f.context.personalAccountLease(), priorDiscovery = f.context.contextReads;
  await f.context.signOut();
  assert.deepEqual(f.draft(), before);
  assert.equal(f.context.homeAccountSignedIn, true);
  assert.equal(f.context.homeSignOutButton.disabled, false);
  assert.match(f.context.homeAccountMessage.textContent, /Provider sign-out unavailable/);
  assert.ok(f.context.contextReads > priorDiscovery, 'Same-owner retry feedback follows fresh strict discovery.');
  assert.equal(f.context.isPersonalLeaseCurrent(oldLease), false, 'Failed sign-out cannot revive the retired lease.');
  const freshLease = await f.context.personalAccountLease();
  assert.equal(f.context.isPersonalLeaseCurrent(freshLease), true);
  assert.equal(freshLease.targetAccountId, oldLease.targetAccountId);
  assert.notEqual(freshLease.hostEpoch, oldLease.hostEpoch);
});

test('a sign-in without a returned account session does not erase the current draft', async () => {
  const f = fixture();
  const before = f.draft();
  await assert.rejects(f.context.finishAccountSignIn(null), /did not return an account session/);
  assert.deepEqual(f.draft(), before);
});

test('an old commander lookup cannot restore private fields after successful sign-out', async () => {
  const f = fixture({ pendingLookup: true });
  const lookingUp = f.context.confirmDeckCommanderColors();
  await f.lookupEntered.promise;
  await f.context.signOut();
  f.lookup.resolve({ name: 'Private Commander A canonical', colors: ['R'] });
  await lookingUp;
  f.assertCleared();
});

test('an old accepted save cannot restore the cleared editor or erase the next account draft', async () => {
  const f = fixture({ pendingWrite: true });
  const saving = f.context.createDeck();
  await f.writeEntered.promise;
  await f.context.signOut();
  await f.signInB();
  f.assertCleared();
  f.fillB(); const before = f.draft();
  f.write.resolve({ ok: true });
  await saving;
  assert.deepEqual(f.draft(), before);
  assert.equal(f.context.requests.length, 1);
  assert.equal(f.context.requests[0].headers.authorization, 'Bearer token_A');
  assert.equal(f.context.requests[0].body.notes, 'PRIVATE_A_NOTES');
});

test('discovering an expired account session clears the private editor and cached selectors', async () => {
  const f = fixture();
  f.setToken(null);
  await f.context.showMyDecks();
  f.assertCleared();
  assert.equal(f.context.createDeckButton.disabled, true);
  assert.equal(f.context.requests.length, 0);
});

test('successful account-data deletion clears the private editor without requiring another login', async () => {
  const f = fixture();
  await f.context.deleteAccountData();
  f.assertCleared();
  assert.equal(f.context.deletions.length, 1);
  assert.equal(f.context.deletions[0].url, '/api/account');
});

test('cancelling account-data deletion preserves the current private draft and sends no deletion', async () => {
  const f = fixture({ confirmDelete: false });
  const before = f.draft();
  await f.context.deleteAccountData();
  assert.deepEqual(f.draft(), before);
  assert.equal(f.context.deletions.length, 0);
});

test('unconfirmed account-data deletion preserves the draft and exact recovery reference', async () => {
  const f = fixture({ failDelete: true });
  const before = f.draft();
  await f.context.deleteAccountData();
  assert.deepEqual(f.draft(), before);
  assert.equal(f.context.deletions.length, 1);
  const intent = JSON.parse(f.context.deletions[0].options.body);
  assert.equal(f.recoveryStorage.size, 1);
  assert.deepEqual(JSON.parse([...f.recoveryStorage.values()][0]), intent);
  assert.match(f.context.myGamesStatus.textContent, /not been confirmed/);
});

test('a lookup begun while sign-out is pending cannot repopulate the editor after successful sign-out', async () => {
  const f = fixture({ pendingSignOut: true, pendingLookup: true });
  const before = f.draft();
  const signingOut = f.context.signOut();
  assert.deepEqual(f.draft(), before, 'Sign-out intent retires work without discarding the still-owned draft.');
  const lookingUp = f.context.confirmDeckCommanderColors();
  await f.lookupEntered.promise;
  f.signOutResponse.resolve();
  await signingOut;
  f.assertCleared();
  f.lookup.resolve({ name: 'PRIVATE_A_LATE_LOOKUP', colors: ['R'] });
  await lookingUp;
  f.assertCleared();
});

test('a lookup begun while account deletion is pending cannot repopulate the editor after deletion', async () => {
  const f = fixture({ pendingDelete: true, pendingLookup: true });
  const deleting = f.context.deleteAccountData();
  await f.deleteEntered.promise;
  const lookingUp = f.context.confirmDeckCommanderColors();
  await f.lookupEntered.promise;
  f.deleteResponse.resolve({ ok: true });
  await deleting;
  f.assertCleared();
  f.lookup.resolve({ name: 'PRIVATE_A_LATE_LOOKUP', colors: ['R'] });
  await lookingUp;
  f.assertCleared();
});

for (const outcome of ['success', 'failure']) {
  test(`an old provider sign-out ${outcome} cannot clear or replace a newly signed-in account editor`, async () => {
    const f = fixture({ pendingSignOut: true });
    const signingOut = f.context.signOut();
    await f.signInB();
    f.fillB();
    f.context.myDecksStatus.textContent = 'B current deck status';
    f.context.myGamesStatus.textContent = 'B current profile status';
    const before = f.draft();
    if (outcome === 'success') f.signOutResponse.resolve();
    else f.signOutResponse.reject(new Error('Old provider request failed'));
    await assert.doesNotReject(signingOut);
    assert.deepEqual(f.draft(), before);
    assert.equal(f.context.myDecksStatus.textContent, 'B current deck status');
    assert.equal(f.context.myGamesStatus.textContent, 'B current profile status');
    assert.equal(f.context.homeAccountSignedIn, true);
  });

  test(`an old account deletion ${outcome} cannot clear or replace a newly signed-in account editor`, async () => {
    const f = fixture({ pendingDelete: true });
    const deleting = f.context.deleteAccountData();
    await f.deleteEntered.promise;
    await f.signInB();
    f.fillB();
    f.context.myDecksStatus.textContent = 'B current deck status';
    f.context.myGamesStatus.textContent = 'B current profile status';
    const before = f.draft();
    if (outcome === 'success') f.deleteResponse.resolve({ ok: true });
    else f.deleteResponse.reject(new Error('Old deletion request failed'));
    await assert.doesNotReject(deleting);
    assert.deepEqual(f.draft(), before);
    assert.equal(f.context.myDecksStatus.textContent, 'B current deck status');
    assert.equal(f.context.myGamesStatus.textContent, 'B current profile status');
    assert.equal(f.context.homeAccountSignedIn, true);
  });
}

test('an old account deletion cannot start after its token arrives in a newly signed-in profile', async () => {
  const f = fixture({ pendingToken: true });
  const deleting = f.context.deleteAccountData();
  await f.signInB();
  f.fillB(); const before = f.draft();
  f.tokenResponse.resolve('token_A');
  await deleting;
  assert.equal(f.context.deletions.length, 0);
  assert.deepEqual(f.draft(), before);
});
