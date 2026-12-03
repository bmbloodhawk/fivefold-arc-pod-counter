import assert from 'node:assert/strict';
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
    setAttribute() {}, removeAttribute() {}, focus() {}, prepend() {}, scrollIntoView() {}, reportValidity: () => true,
    classList: { replace() {} },
  };
}
async function mounted(t, { confirm = false, store = new MemoryAccountHistoryStore(), storage = new Storage() } = {}) {
  const history = new AccountHistory({ store });
  const requests = [], order = [], nodes = new Map();
  const auth = { currentUser: { uid: 'owner', getIdToken: async () => 'owner-token' } };
  let next;
  const reader = createAccountSessionReader({ load: async () => ({ auth, subscribe(callback) { next = callback; callback(auth.currentUser); return () => {}; } }) });
  const backend = createRealtimeServer({ appEnv: 'test', accountHistory: history,
    competitionStore: new MemoryAccountHistoryStore(),
    competitionEraser: new Competitions({ store: new MemoryAccountHistoryStore() }),
    accountVerifier: { verify: async token => { assert.equal(token, 'owner-token'); return { providerSubject: 'owner' }; } },
  });
  await new Promise(resolve => backend.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${backend.server.address().port}`;
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), ...init }); order.push(String(url));
    return nativeFetch(new URL(url, origin), init);
  };
  const controllerOptions = { storage, fetchImpl, getSession: () => reader.currentSession(),
    getRestoredSession: () => reader.restoredSession(), isSessionCurrent: session => reader.isCurrent(session) };
  const controller = createAccountDeletionRecovery(controllerOptions);
  const context = createContext({ console, URL, URLSearchParams, Promise, Object, Map, Set,
    accountRecovery: controller, createAccountDeletionRecovery: options => createAccountDeletionRecovery({ ...options, ...controllerOptions }),
    currentAccountSession: () => reader.currentSession(), restoredAccountSession: () => reader.restoredSession(),
    isAccountSessionCurrent: session => reader.isCurrent(session), subscribeAccountSessionInvalidation: listener => reader.subscribeInvalidation(listener),
    currentAccountToken: async () => auth.currentUser?.getIdToken(), restoredAccountToken: async () => auth.currentUser?.getIdToken(),
    localStorage: storage, sessionStorage: new Storage(), fetch: fetchImpl,
    $: selector => { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); }, $$: () => [],
    dom: { createName: element(), joinName: element(), roundLimitMinutes: element(), landing: element(), joinSeatView: element() },
    myGamesDialog: element(), myGamesContent: element(), myGamesStatus: element(), myDecksDialog: element(),
    exportAccountButton: element(), deleteAccountButton: element(), signOutButton: element(), homeSignOutButton: element(), homeAccountMessage: element(),
    awardProfileEpoch: 0, profileLoadAttempt: 0, pendingSignInReturn: null, signOutInFlight: false, signOutAttempt: null, homeAccountSignedIn: true,
    registration: { hasCapturedSession: () => false, retire() {} },
    document: { createElement: () => element() },
    clears: 0, resetAwardProfile() { context.awardProfileEpoch++; }, clearPrivateDeckState() { context.clears++; }, clearAccountAppearance() {},
    renderHomeAccount(value) { context.homeAccountSignedIn = value; }, applyAccountPreferences() {}, loadSetupDecks: async () => {},
    competitionHub: { authChanged() {} }, showView() {}, showJoinStep() {},
    window: { confirm() { order.push('confirm'); return confirm; } },
  });
  const start = appSource.indexOf('// Account recovery host.');
  if (start >= 0) runInContext(appSource.slice(start, appSource.indexOf('// End account recovery host.', start)), context);
  runInContext(['finishAccountSignIn', 'restoreSavedAccountSession', 'deleteAccountData', 'resumeAccountDeletion', 'applyAccountDeletionResult'].map(appFunction).join('\n'), context);
  runInContext(appStatement("myGamesDialog.addEventListener('close'") + '\n' + appStatement("myGamesDialog.addEventListener('cancel'"), context);
  t.after(async () => { controller.dispose(); reader.dispose(); backend.server.closeAllConnections(); await new Promise(resolve => backend.server.close(resolve)); });
  return { context, history, store, storage, requests, order, reader, auth, nodes, backend, origin,
    switchUser(user) { auth.currentUser = user; next(user); } };
}

function actualHub(f, transport, onCompetitionContext = () => {}) {
  const doc = { hidden: false, querySelector: selector => f.context.$(selector), addEventListener() {} };
  const context = createContext({ ...model, ...spectator, document: doc, window: { addEventListener() {} },
    localStorage: f.storage, sessionStorage: new Storage(), location: { hash: '', pathname: '/', search: '' }, history: { replaceState() {} },
    createTournamentRefresh, AbortController, URLSearchParams, crypto, TextEncoder,
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    fetch: f.context.fetch,
  });
  // Expose the actual pending setter only to drive deliberate group selection in this VM harness.
  const createHub = runInContext(hubSource.replace(/^import .*;\n/gm, '').replace('export function createCompetitionHub', 'function createCompetitionHub')
    .replace('    init, isOpen:', '    __setPendingForTest: setPending, __pendingForTest: () => pending, init, isOpen:') + '\ncreateCompetitionHub;', context);
  return createHub({ getSession: () => ({ code: transport.roomCode, seatId: transport.seatId, connectionId: transport.connectionId, snapshot: transport.snapshot }),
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
  const write = f.store.write.bind(f.store); let failed = false;
  f.store.write = async (path, value) => { if (!failed && path === `account-history/decks/${a}.json` && value === null) { failed = true; throw new Error('temporary purge failure'); } return write(path, value); };
  await f.context.deleteAccountData();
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
