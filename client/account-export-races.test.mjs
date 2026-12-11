import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { createHash } from 'node:crypto';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_POD_REPLIES_HEADER, COMMUNITY_UPDATES_REPRESENTATION, captureAccountExportManifest, validateCommunityInboxExportPage, validateCommunityInboxStatePage } from './account-export-contract.mjs';
import { capturePodStoryExportEntries } from './pod-game-story.mjs';

const app = (await readFile(new URL('./app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

// Use the mounted dispatch/response guards; credential discovery is controlled by
// this fixture's existing delayed token and profile retirement boundaries.
const personalGuardSource = app.slice(app.indexOf('function accountRecoveryError('), app.indexOf('function retireAccountView('))
  + app.slice(app.indexOf('async function personalAccountToken('), app.indexOf('function isAccountDeleteViewCurrent('));
function installPersonalGate(context) {
  let access = 'authorized';
  const owner = context.accountIdentity();
  Object.assign(context, { accountHostEpoch: 0, accountViewGeneration: 0, accountDeleteView: null,
    privateChallengeProbeEpoch: 0, privateChallengeHomeProbe: null, privateChallengeRequests: { close() {} }, privateChallengeOptions: {},
    nearbyProbeEpoch: 0, nearbyHomeProbe: null, nearbyRequests: { close() {} }, refreshNearbyEntry() {},
    introductionProbeEpoch: 0, introductionHomeProbe: null, introductionRequests: { close() {} }, comePlayRequests: { close() {} }, refreshIntroductionEntry() {},
    introductionReportRequests: { close() {} }, nearbyPlayerReportRequests: { close() {} }, nearbyPodReportRequests: { close() {} },
    externalAttendanceRequests: { close() {} },
    comePlayBrowseHomeProbe: null, comePlayBrowseRequests: { close() {} }, refreshComePlayBrowseEntry() {},
    playingNowProbeEpoch: 0, playingNowHomeProbe: null, playingNowRequests: { close() {} }, refreshPlayingNowEntry() {},
    createPlayingNowRequest: () => ({ open: () => ({ opened: Promise.resolve(null), isCurrent: () => true, close() {} }) }),
    createPrivateChallengeRequest: () => ({ open: () => ({ opened: Promise.resolve(null), isCurrent: () => true, close() {} }) }),
    accountDeleteTask: null, accountDiscovery: null, accountAdmission: null, discoveredTarget: owner?.targetAccountId,
    personalSession: owner,
    isAccountSessionCurrent: session => Boolean(session && session.sessionKey === context.accountIdentity()?.sessionKey),
    accountRecovery: { currentAccess: () => ({ status: access, uid: context.accountIdentity()?.uid, targetAccountId: context.accountIdentity()?.targetAccountId }),
      retire() { access = 'blocked'; }, retireView() {} },
    async personalAccountLease() {
      const profileEpoch = context.awardProfileEpoch, hostEpoch = context.accountHostEpoch, viewGeneration = context.accountViewGeneration;
      const session = context.accountIdentity();
      context.leaseCalls.push(session?.targetAccountId || null);
      const token = await context.currentAccountToken();
      if (!token) return null;
      if (profileEpoch === context.awardProfileEpoch && hostEpoch === context.accountHostEpoch) { context.personalSession = session; access = 'authorized'; }
      return { status: 'authorized', uid: session.uid, targetAccountId: session.targetAccountId, sessionKey: session.sessionKey, session, profileEpoch, hostEpoch, viewGeneration };
    },
    useIdentity() { const session = context.accountIdentity(); context.personalSession = session; context.discoveredTarget = session?.targetAccountId; access = session ? 'authorized' : 'guest'; },
    renderAccountRecovery() {}, ownsProfileSignInUI: () => false,
  });
  context.$ ||= selector => context[selector.slice(1)] ||= { hidden: false, value: '', checked: false };
  context.registration ||= {};
  context.registration.hasCapturedSession ||= () => false;
  context.myGamesContent ||= { hidden: false };
  context.exportAccountButton ||= { hidden: false }; context.deleteAccountButton ||= { hidden: false };
  runInContext(personalGuardSource + app.slice(app.indexOf('function retireAccountView('), app.indexOf('subscribeAccountSessionInvalidation(')), context);
}
function extract(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Load actual implementation: ${from}`);
  return app.slice(start, end);
}
const source = extract('async function exportDeckSummary(', 'async function deleteAccountData(')
  + '\n' + extract('function retireAccountExport(', 'function prepareProfileLoading(')
  + '\n' + extract('async function signOut() {', 'function renderHomeAccount(');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const EXPORTED_AT = Date.UTC(2026, 10, 23, 12);
const deck = {
  deckId: 'deck-A', name: 'Fixture A deck', commanderName: 'Krenko, Mob Boss', commanderNames: ['Krenko, Mob Boss'],
  colors: ['R'], notes: 'SYNTHETIC_PRIVATE_ACCOUNT_A_NOTE',
};
const games = [
  { gameId: 'win-A', deckId: 'deck-A', won: true, tied: true, place: 1 },
  { gameId: 'loss-A', deckId: 'deck-A', won: false, place: null },
  { gameId: 'other-deck', deckId: 'other', won: true, place: 2 },
];
const accountExport = { schemaVersion: 1, exportedAt: EXPORTED_AT, history: { games }, decks: [deck], preferences: {} };
const target = 'acct_A';
const hash = value => createHash('sha256').update(value).digest('hex');
const inboxRow = n => {
  const identity = { recipientKey: hash(target), kind: 'pod-reply', podId: 'pod_synthetic',
    postId: 'post_' + 'a'.repeat(64), replyId: 'comment_' + n.toString(16).padStart(64, '0') };
  const { recipientKey, ...metadata } = identity;
  return { id: 'notice_' + hash(JSON.stringify(identity)), ...metadata, createdAt: 1000, attention: 'quiet', read: false };
};
const inboxRows = n => Array.from({ length: n }, (_, index) => inboxRow(index + 1)).sort((a, b) => a.id < b.id ? 1 : -1);
const inboxCursor = row => 'ci1.' + Buffer.from(JSON.stringify({ recipientKey: hash(target), direction: 'desc',
  after: `i_${String(row.createdAt).padStart(16, '0')}_${row.id}` })).toString('base64url');
const inboxReceipt = (items = [], nextCursor = null) => ({ targetAccountId: target, data: { items, nextCursor } });
const stateReceipt = (items = []) => ({ targetAccountId: target, data: { preferences: { mode: 'quiet', ownPostReplies: true, globalEpoch: 0, replyEpoch: 0, pods: {} },
  deliveryOperations: items.slice(0, 20).map(({ read, ...row }) => ({ ...row, state: 'visible', preferenceEpochs: { global: 0, ownPostReplies: 0, pod: 0 } })).sort((a, b) => a.id.localeCompare(b.id)), nextCursor: null } });
const kinds = [
  { name: 'deck', stages: ['token', 'fetch', 'deck-json', 'history-json'], status: 'myDecksStatus' },
  { name: 'account', stages: ['token', 'fetch', 'account-json'], status: 'myGamesStatus' },
];

function fixture({ stage, noToken = false, httpFailure = false, podPages = [{ targetAccountId: target, data: { entries: [], nextCursor: null } }],
  inboxPages = [inboxReceipt()], inboxStatePages = [stateReceipt(inboxPages[0]?.data?.items)], accountEnvelope, downloadFailure = false, missingControl, contentType = ACCOUNT_EXPORT_ACCEPT } = {}) {
  const gate = deferred(), entered = deferred();
  const requests = [], jsonCalls = [], blobs = [], downloads = [], revoked = [], blobCreations = [], digestCalls = [], leaseCalls = [];
  let context, account = noToken ? null : 'A', retired = false;
  const identities = Object.fromEntries(['A', 'B', 'recreated'].map(name => [name, Object.freeze({
    uid: name === 'recreated' ? 'provider-A' : 'provider-' + name,
    targetAccountId: name === 'A' ? target : 'acct_B', token: 'synthetic-token-' + name,
    sessionKey: Object.freeze({ incarnation: name }),
  })]));
  let held = false;
  const pause = async name => { if (stage === name && !held) { held = true; entered.resolve(); await gate.promise; } };
  const element = () => ({ hidden: false, disabled: false, textContent: '', open: false, listeners: {},
    addEventListener(name, callback) { this.listeners[name] = callback; }, close() { this.open = false; } });
  const meetupBlocks = { ...element(), remove() { delete context.accountMeetupInvitationBlocks; } };
  context = createContext({
    awardProfileEpoch: 0, profileLoadAttempt: 0, signOutInFlight: false, homeAccountSignedIn: !noToken, accountExportSession: null,
    signOutButton: element(), homeSignOutButton: element(), homeAccountMessage: element(),
    myGamesStatus: element(), myDecksStatus: element(), myGamesDialog: element(), myDecksDialog: element(),
    async currentAccountToken() { const owner = account; await pause('token'); return owner ? 'synthetic-token-' + owner : null; },
    accountIdentity: () => identities[account] || null, leaseCalls,
    async currentAccountSession() { const owner = identities[account] || null; if (owner) await pause('section-token'); return owner; },
    resetAwardProfile() { context.awardProfileEpoch++; context.retireAccountExport(); },
    async signOutAccount() { account = null; }, clearPrivateDeckState() {}, clearAccountAppearance() {},
    renderHomeAccount(signedIn) { context.homeAccountSignedIn = signedIn; }, competitionHub: { authChanged() {} },
    async fetch(path, options) {
      if (path === '/api/account/export/pod-content' || path === '/api/account/export/community-inbox') {
        const inbox = path.endsWith('community-inbox'), saved = (inbox ? JSON.parse(options.body).section === 'state' ? inboxStatePages : inboxPages : podPages).shift();
        requests.push({ path, authorization: options.headers.authorization, headers: options.headers, body: JSON.parse(options.body), afterRetirement: retired });
        await pause(inbox ? 'inbox-fetch' : 'pod-content-fetch');
        return { ok: saved?.failure !== true, async json() { jsonCalls.push({ path, afterRetirement: retired }); await pause(inbox ? 'inbox-json' : 'pod-content-json'); return structuredClone(saved); } };
      }
      const stageByPath = { '/api/account/decks?archived=all': 'deck-json', '/api/account/history': 'history-json', '/api/account/export': 'account-json' };
      assert.ok(Object.hasOwn(stageByPath, path), 'Network access stays in the synthetic fixture.');
      requests.push({ path, authorization: options.headers.authorization, headers: options.headers, afterRetirement: retired });
      await pause('fetch');
      return { ok: !httpFailure, headers: new Headers({ 'content-type': contentType }), async json() {
        jsonCalls.push({ path, afterRetirement: retired });
        await pause(stageByPath[path]);
        return structuredClone(path === '/api/account/export' ? accountEnvelope ?? { exportVersion: 2, targetAccountId: target, export: accountExport, sections: { podContent: true, communityInbox: true, communityInboxState: true } }
          : path === '/api/account/history' ? { history: { games } } : { decks: [deck] });
      } };
    },
    Blob: class extends Blob { constructor(...args) { super(...args); blobCreations.push({ afterRetirement: retired }); } }, Date: { now: () => EXPORTED_AT }, AbortController,
    ACCOUNT_EXPORT_ACCEPT, COMMUNITY_POD_REPLIES_HEADER, COMMUNITY_UPDATES_REPRESENTATION,
    captureAccountExportManifest,
    capturePodStoryExportEntries: value => capturePodStoryExportEntries(structuredClone(value)),
    // VM literals live in a different realm; bridge DTOs as real response JSON,
    // then execute the actual accepted module with its real callback and crypto.
    validateCommunityInboxExportPage(value, page, options) {
      return validateCommunityInboxExportPage(structuredClone(value), structuredClone(page), { assertCurrent: options.assertCurrent,
        async digestHex(value) {
          digestCalls.push({ afterRetirement: retired });
          await pause(value === target ? 'target-digest' : 'row-digest');
          return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(byte => byte.toString(16).padStart(2, '0')).join('');
        } });
    },
    validateCommunityInboxStatePage(value, page, options) {
      return validateCommunityInboxStatePage(structuredClone(value), structuredClone(page), { ...options,
        async digestHex(value) { digestCalls.push({ afterRetirement: retired }); await pause(value === target ? 'target-digest' : 'row-digest'); return hash(value); } });
    },
    URL: {
      createObjectURL(blob) { const url = 'blob:fixture-' + (blobs.length + 1); blobs.push({ url, blob }); return url; },
      revokeObjectURL(url) { revoked.push(url); },
    },
    document: { createElement(tag) {
      assert.equal(tag, 'a');
      return { href: '', download: '', click() { if (downloadFailure && this.download.includes('inbox-part')) { downloadFailure = false; throw new Error('Synthetic download refusal'); } downloads.push({ href: this.href, filename: this.download }); } };
    } },
  });
  const requiredControls = ['accountExportSections', 'exportPodContentButton', 'exportPodContentStatus', 'exportCommunityInboxButton', 'exportCommunityInboxStatus'];
  for (const id of requiredControls) if (id !== missingControl) context[id] = element();
  context.$ = selector => {
    const id = selector.slice(1);
    return requiredControls.includes(id) || id === 'accountMeetupInvitationBlocks' ? context[id] || null : context[id] ||= element();
  };
  context.myGamesDialog.open = true;
  installPersonalGate(context);
  runInContext(source, context);
  runInContext(app.slice(app.indexOf("myGamesDialog.addEventListener('close'"), app.indexOf('async function showMyGames()')), context);
  const tabs = Object.fromEntries(['0', '1', 'settings'].map(name => [name, {
    ...element(), dataset: { profileTab: name }, attributes: new Map(name === 'settings' ? [['aria-current', 'page']] : []),
    setAttribute(key, value) { this.attributes.set(key, value); }, removeAttribute(key) { this.attributes.delete(key); },
  }]));
  Object.assign(context, { profileSections: [element(), element()], overviewProfileFields: [],
    profileSettings: [context.exportAccountButton], accountSkinRewards: element(), accountSkinChoices: [], meetupBlocks,
    accountMeetupInvitationBlocks: meetupBlocks });
  context.myGamesContent.querySelectorAll = selector => {
    assert.equal(selector, '[data-profile-tab]'); return Object.values(tabs);
  };
  context.myGamesContent.querySelector = selector => {
    assert.equal(selector, '[data-profile-tab][aria-current="page"]');
    return Object.values(tabs).find(tab => tab.attributes.get('aria-current') === 'page') || null;
  };
  const tabListener = extract("myGamesContent.querySelectorAll('[data-profile-tab]').forEach(button",
    "myGamesContent.querySelectorAll('[data-achievement-rarity-tab]').forEach(button");
  runInContext(tabListener, context);
  const selectProfileTab = name => tabs[name].listeners.click();
  const start = kind => kind === 'deck' ? context.exportDeckSummary('deck-A') : context.exportAccountData();
  const retire = async action => {
    await context.signOut(); // The real app sign-out function retires pending account work.
    assert.equal(context.homeAccountSignedIn, false);
    assert.equal(account, null);
    retired = true;
    if (action === 'switch' || action === 'recreated') {
      context.resetAwardProfile(); account = action === 'switch' ? 'B' : 'recreated'; context.useIdentity(); context.renderHomeAccount(true);
    }
    context.myGamesStatus.textContent = 'Current account status';
    context.myDecksStatus.textContent = 'Current account status';
  };
  const retireView = action => {
    retired = true;
    if (action === 'close-before-event') context.myGamesDialog.close();
    if (action === 'close' || action === 'cancel') { if (action === 'close') context.myGamesDialog.close(); context.myGamesDialog.listeners[action](); }
    if (action === 'reload') { context.profileLoadAttempt++; context.retireAccountExport?.(); }
    if (action === 'identity' || action === 'recreated-identity') { account = action === 'identity' ? 'B' : 'recreated'; context.useIdentity(); }
    for (const id of ['myGamesStatus', 'exportPodContentStatus', 'exportCommunityInboxStatus']) context.$('#' + id).textContent = 'Current account status';
  };
  return { context, gate, entered, requests, jsonCalls, blobs, downloads, revoked, blobCreations, digestCalls, leaseCalls, start, retire, retireView, selectProfileTab, tabs };
}

test('Account export offers bounded Pod content downloads for the exact same target', async () => {
  const f = fixture({ podPages: [
    { targetAccountId: 'acct_A', data: { entries: [{ id: 'first' }], nextCursor: 'page-two' } },
    { targetAccountId: 'acct_A', data: { entries: [{ id: 'second' }], nextCursor: null } },
  ] });
  await f.start('account');
  const button = f.context.$('#exportPodContentButton');
  assert.equal(button.hidden, false);
  await button.onclick();
  assert.equal(button.textContent, 'Export next Pod content page');
  await button.onclick();
  assert.equal(button.disabled, true);
  assert.deepEqual(f.requests.slice(1).map(request => request.body), [
    { targetAccountId: 'acct_A', cursor: null }, { targetAccountId: 'acct_A', cursor: 'page-two' },
  ]);
  assert.deepEqual(f.downloads.map(download => download.filename), [
    'fivefold-arc-my-data.json', 'fivefold-arc-pod-content-1.json', 'fivefold-arc-pod-content-2.json',
  ]);
  assert.deepEqual(JSON.parse(await f.blobs[2].blob.text()), { schemaVersion: 2, entries: [{ id: 'second' }], hasMore: false });
});

test('A held Pod export page cannot download or write status after the profile changes', async () => {
  const f = fixture({ stage: 'pod-content-json', podPages: [
    { targetAccountId: 'acct_A', data: { entries: [{ id: 'private' }], nextCursor: null } },
  ] });
  await f.start('account');
  const pending = f.context.$('#exportPodContentButton').onclick();
  await f.entered.promise;
  f.context.profileLoadAttempt++;
  f.context.myGamesStatus.textContent = 'Next profile';
  f.gate.resolve();
  await pending;
  assert.equal(f.downloads.length, 1);
  assert.equal(f.context.myGamesStatus.textContent, 'Next profile');
});

test('Closing Profile before its close event prevents a held account download', async () => {
  const f = fixture({ stage: 'account-json' });
  const pending = f.start('account');
  await f.entered.promise;
  f.context.myGamesDialog.open = false;
  // The native close event runs later. The account and view counters have not changed yet.
  f.gate.resolve();
  await pending;
  assert.deepEqual(f.downloads, []);
});

for (const kind of kinds) {
  test(`current ${kind.name} export downloads the correct JSON and filename and revokes its object URL`, async () => {
    const f = fixture();
    await f.start(kind.name);
    assert.equal(f.blobs.length, 1); assert.equal(f.downloads.length, 1);
    assert.equal(f.blobs[0].blob.type, 'application/json');
    const expected = kind.name === 'account' ? accountExport : {
      exportedAt: EXPORTED_AT,
      deck: { commanderNames: deck.commanderNames, name: deck.name, colors: deck.colors, notes: deck.notes },
      results: { gamesPlayed: 2, wins: 1, ties: 1, winRate: 0.5, placements: [1] },
    };
    assert.deepEqual(JSON.parse(await f.blobs[0].blob.text()), expected);
    assert.deepEqual(f.downloads, [{ href: f.blobs[0].url,
      filename: kind.name === 'account' ? 'fivefold-arc-my-data.json' : 'Fixture-A-deck-summary.json' }]);
    assert.deepEqual(f.revoked, [f.blobs[0].url]);
    assert.deepEqual(f.requests.map(request => request.path), kind.name === 'account'
      ? ['/api/account/export'] : ['/api/account/decks?archived=all', '/api/account/history']);
    assert.ok(f.requests.every(request => request.authorization === 'Bearer synthetic-token-A'));
  });

  test(`a ${kind.name} export without an account token makes no request or download`, async () => {
    const f = fixture({ noToken: true });
    await f.start(kind.name);
    assert.deepEqual(f.requests, []); assert.deepEqual(f.blobs, []); assert.deepEqual(f.downloads, []);
  });

  for (const stage of kind.stages) {
    test(`a current ${kind.name} ${stage} failure still rejects without a download`, async () => {
      const f = fixture({ stage }), failure = new Error('Synthetic current-account failure');
      const exporting = f.start(kind.name);
      await f.entered.promise;
      f.gate.reject(failure);
      await assert.rejects(exporting, error => error === failure);
      assert.deepEqual(f.blobs, []); assert.deepEqual(f.downloads, []);
    });
  }

  test(`a current ${kind.name} HTTP failure retains its useful error`, async () => {
    const f = fixture({ httpFailure: true });
    await assert.rejects(f.start(kind.name), kind.name === 'account' ? /Your data export is not available yet/ : /That deck summary is not available yet/);
    assert.deepEqual(f.jsonCalls, []); assert.deepEqual(f.blobs, []); assert.deepEqual(f.downloads, []);
  });

  for (const action of ['sign-out', 'switch']) for (const stage of kind.stages) {
    test(`${action} retires a ${kind.name} export pending at ${stage}`, async () => {
      const f = fixture({ stage }), exporting = f.start(kind.name);
      await f.entered.promise;
      await f.retire(action);
      f.gate.resolve();
      await assert.doesNotReject(exporting);
      assert.equal(f.requests.filter(request => request.afterRetirement).length, 0, 'A retired token cannot start a request.');
      assert.equal(f.jsonCalls.filter(call => call.afterRetirement).length, 0, 'A retired response cannot start another private read.');
      assert.deepEqual(f.blobs, []); assert.deepEqual(f.downloads, []); assert.deepEqual(f.revoked, []);
      assert.equal(f.context[kind.status].textContent, 'Current account status');
    });
  }

  for (const action of ['sign-out', 'switch']) for (const stage of [...kind.stages, 'http']) {
    test(`a stale ${kind.name} ${stage} failure after ${action} cannot escape into the new account UI`, async () => {
      const f = fixture({ stage: stage === 'http' ? 'fetch' : stage, httpFailure: stage === 'http' });
      // Mirror the existing UI caller: an export rejection would replace the
      // current account's status with the retired request's error.
      const exporting = f.start(kind.name).catch(error => {
        f.context[kind.status].textContent = error.message;
        throw error;
      });
      await f.entered.promise;
      await f.retire(action);
      if (stage === 'http') f.gate.resolve(); else f.gate.reject(new Error('Retired account error'));
      await assert.doesNotReject(exporting);
      assert.equal(f.context[kind.status].textContent, 'Current account status');
      assert.deepEqual(f.blobs, []); assert.deepEqual(f.downloads, []);
    });
  }
}

test('bounded Pod export preserves post and staged comment kinds and parent binding',async()=>{
  const parentId='post_'+'a'.repeat(64),entries=[{id:parentId,podId:'pod_owned',kind:'post',content:{text:'Owned post'}},{id:'comment_'+'b'.repeat(64),podId:'pod_owned',parentId,kind:'comment',state:'staged',content:{text:'Owned staged comment'}}];
  const f=fixture({podPages:[{targetAccountId:'acct_A',data:{entries,nextCursor:null}}]});await f.start('account');await f.context.$('#exportPodContentButton').onclick();
  assert.deepEqual(JSON.parse(await f.blobs.at(-1).blob.text()),{schemaVersion:2,entries,hasMore:false});
});

test('owned Pod download validates and retains selected Game story facts without source references', async () => {
  const story = { kind: 'game-story', attachment: { kind: 'saved-game', schemaVersion: 1, facts: { result: 'tied', durationMs: 0 } } };
  const entry = { id: 'post_' + 'a'.repeat(64), kind: 'post', podId: 'pod_owned', content: { text: 'Own commentary' }, story };
  const f = fixture({ podPages: [{ targetAccountId: target, data: { entries: [entry], nextCursor: null } }] }); await f.start('account'); await f.context.$('#exportPodContentButton').onclick();
  const file = JSON.parse(await f.blobs.at(-1).blob.text()); assert.equal(file.schemaVersion, 2); assert.deepEqual(file.entries[0].story, story); assert.doesNotMatch(JSON.stringify(file), /selection|game_owned/);
  entry.story = { ...story, selection: { gameId: 'game_owned' } };
  const bad = fixture({ podPages: [{ targetAccountId: target, data: { entries: [entry], nextCursor: null } }] }); await bad.start('account'); await bad.context.$('#exportPodContentButton').onclick(); assert.equal(bad.downloads.length, 1);
});

test('owned My moment download accepts the complete typed or legacy-projected safe card', async () => {
  const story = { kind: 'personal-moment', attachment: { schemaVersion: 1, id: 'arc-complete', category: 'Arc Complete', title: 'Arc Complete', variant: 0,
    line: 'You finished this game at the table.', fact: 'Game finished', art: 'arc-complete' } };
  for (const key of ['story', 'personalMomentStory']) {
    const entry = { id: 'post_' + 'b'.repeat(64), kind: 'post', podId: 'pod_owned', content: { text: 'My caption' }, [key]: story };
    const f = fixture({ podPages: [{ targetAccountId: target, data: { entries: [entry], nextCursor: null } }] }); await f.start('account'); await f.context.$('#exportPodContentButton').onclick();
    const file = JSON.parse(await f.blobs.at(-1).blob.text()); assert.deepEqual(file.entries[0][key], story); assert.doesNotMatch(JSON.stringify(file), /selection|sourceGameId/);
  }
});

test('whole export negotiates v2 and offers both required sections independently of delivery flags', async () => {
  const f = fixture(); await f.start('account');
  assert.equal(f.requests[0].headers.accept, ACCOUNT_EXPORT_ACCEPT);
  assert.equal(f.requests[0].headers['x-account-target'], target);
  assert.equal(f.requests[0].headers['x-community-updates-representation'], COMMUNITY_UPDATES_REPRESENTATION);
  for (const id of ['exportPodContentButton', 'exportCommunityInboxButton']) assert.equal(typeof f.context.$('#' + id).onclick, 'function');
  assert.equal(f.context.$('#accountExportSections').hidden, false);
  assert.equal(f.downloads.length, 1); assert.equal(f.requests.length, 1);
  assert.match(f.context.myGamesStatus.textContent, /download requested/i);
});

test('a missing required Updates control refuses v2 before any private request or Blob', async () => {
  const f = fixture({ missingControl: 'exportCommunityInboxButton' });
  await assert.rejects(f.start('account'), /Refresh.*export/i);
  assert.deepEqual(f.requests, []); assert.deepEqual(f.blobCreations, []);
  assert.equal(f.context.$('#exportCommunityInboxButton'), null);
});

test('a required section control disappearing during the manifest request prevents the first Blob', async () => {
  const f = fixture({ stage: 'account-json' }), pending = f.start('account'); await f.entered.promise;
  delete f.context.exportCommunityInboxButton; f.gate.resolve();
  await assert.rejects(pending, /Refresh.*export/i);
  assert.deepEqual(f.blobCreations, []); assert.deepEqual(f.downloads, []);
});

test('a delayed Settings export stays hidden on Overview and retains its session and page progress on return', async () => {
  const items = inboxRows(21), next = inboxCursor(items[19]);
  const state = stateReceipt(items);
  state.data.preferences.pods.pod_synthetic = { muted: false, epoch: 0, ownPostReplies: false };
  const f = fixture({ stage: 'account-json', inboxPages: [inboxReceipt(items.slice(0, 20), next)], inboxStatePages: [state] });
  f.selectProfileTab('settings');
  const pending = f.start('account'); await f.entered.promise;
  const session = f.context.accountExportSession;
  f.selectProfileTab('0');
  assert.equal(f.context.$('#accountExportSections').hidden, true);
  assert.equal(f.tabs['0'].attributes.get('aria-current'), 'page');
  f.gate.resolve(); await pending;
  assert.equal(f.downloads.length, 1, 'The intended personal download still happens.');
  assert.equal(f.context.exportAccountButton.hidden, true);
  assert.equal(f.context.$('#accountExportSections').hidden, true, 'Late success cannot expose Settings actions on Overview.');
  assert.equal(f.context.accountExportSession, session);
  assert.equal(session.controller.signal.aborted, false);
  f.selectProfileTab('settings');
  assert.equal(f.context.$('#accountExportSections').hidden, false);
  await f.context.$('#exportCommunityInboxButton').onclick();
  assert.equal(session.sections.communityInbox.stage, 'items');
  await f.context.$('#exportCommunityInboxButton').onclick();
  const section = session.sections.communityInbox;
  assert.equal(section.cursor, next); assert.equal(section.part, 2);
  f.selectProfileTab('0'); f.selectProfileTab('settings');
  assert.equal(f.context.accountExportSession, session);
  assert.equal(section.cursor, next); assert.equal(section.part, 2);
  assert.match(f.context.$('#exportCommunityInboxButton').textContent, /next Updates page/);
  assert.equal(f.context.$('#accountExportSections').hidden, false);
  assert.deepEqual(f.requests.map(call => call.path), ['/api/account/export', '/api/account/export/community-inbox', '/api/account/export/community-inbox']);
  assert.ok(f.requests.every(call => call.headers['x-community-updates-representation'] === COMMUNITY_UPDATES_REPRESENTATION));
  assert.deepEqual(f.requests.map(call => call.headers[COMMUNITY_POD_REPLIES_HEADER]), [undefined, '1', undefined]);
  assert.deepEqual(JSON.parse(await f.blobs[1].blob.text()).preferences.pods, state.data.preferences.pods);
});

test('an unversioned response media type is rejected without reading personal JSON', async () => {
  const f = fixture({ contentType: 'application/json' });
  await assert.rejects(f.start('account'), /export is not available/i);
  assert.deepEqual(f.jsonCalls, []); assert.deepEqual(f.blobCreations, []);
});

for (const kind of ['legacy', 'missing', 'unknown', 'wrong-target', 'schema']) test(`invalid ${kind} manifest creates no first Blob or section callback`, async () => {
  const envelope = { exportVersion: 2, targetAccountId: target, export: accountExport, sections: { podContent: true, communityInbox: true, communityInboxState: true } };
  if (kind === 'legacy') { delete envelope.exportVersion; delete envelope.targetAccountId; }
  if (kind === 'missing') delete envelope.sections.communityInbox;
  if (kind === 'unknown') envelope.sections.future = true;
  if (kind === 'wrong-target') envelope.targetAccountId = 'acct_B';
  if (kind === 'schema') envelope.export = { decks: [], games: [] };
  const f = fixture({ accountEnvelope: envelope });
  await assert.rejects(f.start('account'));
  assert.deepEqual(f.blobCreations, []); assert.deepEqual(f.downloads, []);
  for (const id of ['exportPodContentButton', 'exportCommunityInboxButton']) assert.equal(f.context.$('#' + id).onclick, null);
});

test('Updates pages are explicit bounded metadata files with independent final section status', async () => {
  const items = inboxRows(21), next = inboxCursor(items[19]);
  const f = fixture({ inboxPages: [inboxReceipt(items.slice(0, 20), next), inboxReceipt(items.slice(20))] });
  await f.start('account'); const button = f.context.$('#exportCommunityInboxButton');
  assert.equal(typeof button.onclick, 'function');
  await button.onclick();
  assert.equal(f.context.accountExportSession.sections.communityInbox.stage, 'items');
  assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/);
  assert.match(f.context.$('#exportCommunityInboxStatus').textContent, /Updates pages are still required/);
  await button.onclick();
  assert.equal(f.requests.length, 3); assert.equal(f.downloads.length, 3);
  assert.match(button.textContent, /next Updates page/);
  assert.deepEqual(JSON.parse(await f.blobs[2].blob.text()), { schemaVersion: 1, exportedAt: EXPORTED_AT, part: 1, items: items.slice(0, 20), hasMore: true });
  await button.onclick();
  assert.deepEqual(f.requests.slice(2).map(call => call.body), [{ targetAccountId: target, limit: 20, cursor: null }, { targetAccountId: target, limit: 20, cursor: next }]);
  assert.deepEqual(f.downloads.slice(1).map(call => call.filename), ['fivefold-arc-inbox-settings-activity-part-1.json', 'fivefold-arc-inbox-part-1.json', 'fivefold-arc-inbox-part-2.json']);
  assert.equal(button.disabled, true); assert.match(f.context.$('#exportCommunityInboxStatus').textContent, /Final Updates section download requested/);
  assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/);
  await f.context.$('#exportPodContentButton').onclick();
  assert.match(f.context.myGamesStatus.textContent, /All required section downloads requested/);
  assert.equal(f.revoked.length, f.blobs.length);
  assert.deepEqual(f.leaseCalls, [target], 'Section token refreshes must honor the original lease instead of discovering an account again.');
});

test('empty Updates and Pod sections finish independently and do not imply browser save completion', async () => {
  const f = fixture(); await f.start('account');
  const inbox = f.context.$('#exportCommunityInboxButton'); assert.equal(typeof inbox.onclick, 'function');
  await f.context.$('#exportPodContentButton').onclick();
  assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/);
  await inbox.onclick();
  assert.equal(JSON.parse(await f.blobs[2].blob.text()).preferences.mode, 'quiet');
  assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/);
  await inbox.onclick();
  assert.deepEqual(JSON.parse(await f.blobs[3].blob.text()), { schemaVersion: 1, exportedAt: EXPORTED_AT, part: 1, items: [], hasMore: false });
  assert.match(f.context.myGamesStatus.textContent, /All required section downloads requested/);
  assert.doesNotMatch(f.context.myGamesStatus.textContent, /saved|complete|snapshot/i);
});

test('Updates settings/activity uses one bounded file per click before independent notice pages', async () => {
  const items = inboxRows(21).sort((a, b) => a.id.localeCompare(b.id)), first = stateReceipt(items.slice(0, 20));
  first.data.nextCursor = 'cio1.' + Buffer.from(JSON.stringify({ recipientKey: hash(target), after: items[19].id })).toString('base64url');
  const f = fixture({ inboxStatePages: [first, stateReceipt(items.slice(20))] }); await f.start('account');
  const button = f.context.$('#exportCommunityInboxButton'), section = f.context.accountExportSession.sections.communityInbox;
  await button.onclick(); assert.equal(f.downloads.length, 2); assert.equal(section.stage, 'state'); assert.equal(section.part, 2);
  assert.match(button.textContent, /next Updates settings\/activity page/); assert.equal(section.finalRequested, false);
  const file = JSON.parse(await f.blobs[1].blob.text()); assert.equal(file.deliveryOperations.length, 20); assert.equal(file.hasMore, true);
  assert.doesNotMatch(JSON.stringify(file), /recipientKey|workId|identity_|member_|replyKey|parentKey/);
  await button.onclick(); assert.equal(f.downloads.length, 3); assert.equal(section.stage, 'items'); assert.equal(section.part, 1); assert.equal(section.finalRequested, false);
  assert.deepEqual(f.requests.slice(1).map(call => call.body), [{ targetAccountId: target, limit: 20, section: 'state', cursor: null },
    { targetAccountId: target, limit: 20, section: 'state', cursor: first.data.nextCursor }]);
  await button.onclick(); assert.equal(section.finalRequested, true); assert.equal(f.downloads.length, 4);
  assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/); await f.context.$('#exportPodContentButton').onclick();
  assert.match(f.context.myGamesStatus.textContent, /All required section downloads requested/);
});

for (const failure of ['http', 'download', 'malformed']) test(`Updates ${failure} retry retains the unconsumed cursor and part, with bounded URL cleanup`, async () => {
  const valid = inboxReceipt(inboxRows(1));
  const bad = failure === 'http' ? { failure: true } : failure === 'malformed' ? { ...valid, unexpected: true } : valid;
  const f = fixture({ inboxPages: [bad, valid], downloadFailure: failure === 'download' });
  await f.start('account'); const button = f.context.$('#exportCommunityInboxButton'); assert.equal(typeof button.onclick, 'function');
  await button.onclick(); assert.equal(f.downloads.length, 2); assert.equal(button.disabled, false);
  await button.onclick(); assert.equal(f.downloads.length, 2); assert.equal(button.disabled, false);
  assert.match(f.context.$('#exportCommunityInboxStatus').textContent, /Try again/);
  assert.match(f.context.myGamesStatus.textContent, /Could not export this Updates page\. Try again\./);
  await button.onclick();
  assert.deepEqual(f.requests.slice(2).map(call => call.body.cursor), [null, null]);
  assert.equal(f.downloads[2].filename, 'fivefold-arc-inbox-part-1.json');
  assert.equal(f.revoked.length, f.blobs.length);
});

for (const action of ['close-before-event', 'close', 'cancel', 'reload', 'identity', 'recreated-identity']) {
  for (const stage of ['section-token', 'inbox-fetch', 'inbox-json', 'target-digest', 'row-digest']) {
    test(`${action} retires Updates pending at ${stage} without late side effects`, async () => {
      const f = fixture({ stage, inboxPages: [inboxReceipt(inboxRows(1))] }); await f.start('account');
      const button = f.context.$('#exportCommunityInboxButton'); assert.equal(typeof button.onclick, 'function');
      const session = f.context.accountExportSession, section = session.sections.communityInbox;
      const before = { cursor: section.cursor, part: section.part, finalRequested: section.finalRequested };
      const pending = button.onclick(); await f.entered.promise; f.retireView(action); f.gate.resolve(); await pending;
      assert.deepEqual({ cursor: section.cursor, part: section.part, finalRequested: section.finalRequested }, before);
      assert.equal(f.blobCreations.filter(call => call.afterRetirement).length, 0);
      assert.equal(f.requests.filter(call => call.afterRetirement).length, 0);
      assert.equal(f.jsonCalls.filter(call => call.afterRetirement).length, 0);
      assert.equal(f.digestCalls.filter(call => call.afterRetirement).length, 0);
      assert.equal(f.downloads.length, 1);
      for (const id of ['myGamesStatus', 'exportPodContentStatus', 'exportCommunityInboxStatus']) assert.equal(f.context.$('#' + id).textContent, 'Current account status');
    });
  }
}

for (const action of ['identity', 'recreated-identity', 'close-before-event', 'cancel', 'reload']) for (const stage of ['token', 'fetch', 'account-json']) {
  test(`${action} retires whole export at ${stage} using distinct account/session authority`, async () => {
    const f = fixture({ stage }), pending = f.start('account'); await f.entered.promise;
    f.retireView(action); f.gate.resolve(); await assert.doesNotReject(pending);
    assert.deepEqual(f.blobCreations, []); assert.deepEqual(f.downloads, []);
    assert.equal(f.requests.filter(call => call.afterRetirement).length, 0);
    assert.equal(f.context.myGamesStatus.textContent, 'Current account status');
  });
}

for (const oldFailure of [false, true]) test(`same-opening export restart owns all late success/failure callbacks: failed=${oldFailure}`, async () => {
  const f = fixture({ stage: 'fetch' }), old = f.start('account'); await f.entered.promise;
  await f.start('account'); const current = f.context.accountExportSession;
  f.context.myGamesStatus.textContent = 'Replacement export status';
  if (oldFailure) f.gate.reject(new Error('OLD_PRIVATE_FAILURE')); else f.gate.resolve();
  await assert.doesNotReject(old);
  assert.equal(f.context.accountExportSession, current); assert.equal(f.downloads.length, 1);
  assert.equal(f.context.myGamesStatus.textContent, 'Replacement export status');
});

test('an in-flight Updates page blocks repeat activation while Pod export remains independent', async () => {
  const f = fixture({ stage: 'inbox-json', inboxPages: [inboxReceipt()] }); await f.start('account');
  const button = f.context.$('#exportCommunityInboxButton'), pending = button.onclick(); await f.entered.promise;
  assert.equal(button.disabled, true); await button.onclick();
  assert.equal(f.requests.filter(call => call.path.endsWith('community-inbox')).length, 1);
  await f.context.$('#exportPodContentButton').onclick();
  assert.equal(f.downloads.length, 2); assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/);
  f.gate.resolve(); await pending;
  assert.equal(f.downloads.length, 3); assert.doesNotMatch(f.context.myGamesStatus.textContent, /All required/);
  await button.onclick(); assert.equal(f.downloads.length, 4); assert.match(f.context.myGamesStatus.textContent, /All required section downloads requested/);
});

for (const stage of ['section-token', 'inbox-fetch', 'inbox-json', 'target-digest', 'row-digest']) test(`a retired Updates ${stage} failure cannot reach replacement account status`, async () => {
  const f = fixture({ stage, inboxPages: [inboxReceipt(inboxRows(1))] }); await f.start('account');
  const pending = f.context.$('#exportCommunityInboxButton').onclick(); await f.entered.promise;
  f.retireView('recreated-identity'); f.gate.reject(new Error('PRIVATE_RETIRED_FAILURE')); await assert.doesNotReject(pending);
  assert.equal(f.downloads.length, 1); assert.equal(f.blobCreations.filter(call => call.afterRetirement).length, 0);
  assert.equal(f.context.$('#exportCommunityInboxStatus').textContent, 'Current account status');
});
