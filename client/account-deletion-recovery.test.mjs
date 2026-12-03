import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createAccountDeletionRecovery } from './account-deletion-recovery.js';
import { AccountHistory, MemoryAccountHistoryStore } from '../server/src/account-history.js';
import { Competitions } from '../server/src/competitions.js';
import { createRealtimeServer } from '../server/src/app.js';

const A = 'acct_original', B = 'acct_replacement';
const pair = targetAccountId => ({ deletionId: randomUUID(), targetAccountId });
const key = (uid, intent) => `fivefold-arc:account-deletion:v1:${encodeURIComponent(uid)}:${intent.deletionId}`;
const receipt = (intent, step = 5) => ({ ...intent, step, status: step === 5 ? 'complete' : 'pending' });
const context = (targetAccountId = A, pendingDeletions = []) => ({ targetAccountId, available: targetAccountId !== null, pendingDeletions });
const deferred = () => Promise.withResolvers();
class Storage {
  values = new Map(); hook = () => {}; failure = null;
  call(type, value) { if (this.failure === type) throw new Error('PRIVATE_STORAGE'); this.hook(type); return value; }
  get length() { return this.call('length', this.values.size); }
  key(index) { return this.call('key', [...this.values.keys()][index] ?? null); }
  getItem(name) { return this.call('get', this.values.get(name) ?? null); }
  setItem(name, value) { if (this.failure === 'set') throw new Error('PRIVATE_STORAGE'); this.values.set(name, value); this.hook('set'); }
  removeItem(name) { if (this.failure === 'remove') throw new Error('PRIVATE_STORAGE'); this.values.delete(name); this.hook('remove'); }
}
function fixture(options = {}) {
  const storage = options.storage ?? new Storage(), requests = [], events = [], receipts = new Map();
  let current = { uid: 'owner', token: 'PRIVATE_TOKEN', sessionKey: {} }, remote = context();
  const f = { storage, requests, events, receipts, restoredReads: 0, get current() { return current; },
    set current(value) { current = value; }, get remote() { return remote; }, set remote(value) { remote = value; },
    onSession: () => {}, onEvent: () => {}, onGuard: () => {}, onFetch: null };
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), ...init });
    if (f.onFetch) return f.onFetch(url, init);
    if (init.method === 'DELETE') {
      const intent = JSON.parse(init.body); receipts.set(intent.deletionId, receipt(intent));
      if (remote.targetAccountId === intent.targetAccountId) remote = context(null);
      return new Response(null, { status: 204 });
    }
    const parsed = new URL(url, 'http://fixture');
    return Response.json(parsed.search ? { deletion: receipts.get(parsed.searchParams.get('deletionId')) ?? null } : { context: remote });
  };
  f.open = () => createAccountDeletionRecovery({ storage, fetchImpl,
    getSession: async () => { const value = current; f.onSession(); return value; },
    getRestoredSession: async () => { f.restoredReads++; return current; },
    isSessionCurrent: value => { const valid = current?.uid === value.uid && current.sessionKey === value.sessionKey; f.onGuard(); return valid; },
    createId: options.createId ?? randomUUID,
    onState: event => { events.push(event); f.onEvent(event); },
  });
  f.controller = f.open(); return f;
}
const intentRows = f => [...f.storage.values.values()].map(JSON.parse);
const deletes = f => f.requests.filter(row => row.method === 'DELETE');

test('startup discovery uses GET only and currentAccess settles as blocked until discovery', async () => {
  const f = fixture(); assert.equal(f.controller.currentAccess().status, 'blocked');
  await f.controller.reconcile(); assert.equal(f.controller.currentAccess().status, 'authorized');
  assert.equal(deletes(f).length, 0); assert.equal(f.storage.values.size, 0);
  assert.equal(f.controller.currentAccess().targetAccountId, A);
});

test('restoration uses the ungated paired restoration helper and performs GET only', async () => {
  const f = fixture(); await f.controller.reconcile({ restore: true });
  assert.equal(f.restoredReads, 1); assert.equal(deletes(f).length, 0);
  assert.equal(f.controller.currentAccess().status, 'authorized');
});

test('confirmation persists and reads back exact minimal pair before dispatch, duplicate clicks coalesce', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion(), entered = deferred(), release = deferred();
  f.onFetch = async (url, init) => {
    if (init.method === 'DELETE') {
      assert.deepEqual(intentRows(f), [JSON.parse(init.body)]);
      assert.equal(JSON.stringify([...f.storage.values]).includes('PRIVATE_TOKEN'), false);
      entered.resolve(); await release.promise;
      const intent = JSON.parse(init.body); f.receipts.set(intent.deletionId, receipt(intent));
      return new Response(null, { status: 204 });
    }
    const id = new URL(url, 'http://fixture').searchParams.get('deletionId');
    return Response.json({ deletion: f.receipts.get(id) });
  };
  const first = f.controller.confirmDeletion(handle), duplicate = f.controller.confirmDeletion(handle);
  assert.equal(first, duplicate); await entered.promise; release.resolve();
  assert.equal((await first).status, 'complete'); assert.equal(deletes(f).length, 1);
  assert.equal(f.storage.values.size, 0); assert.equal(f.controller.currentAccess().status, 'blocked');
});

for (const failure of ['length', 'key', 'get', 'set', 'remove']) test(`storage ${failure} failure never implies clean completion`, async () => {
  const f = fixture(), intent = pair(A);
  if (['key', 'get'].includes(failure)) f.storage.values.set(key('owner', intent), JSON.stringify(intent));
  if (['length', 'key', 'get'].includes(failure)) {
    f.storage.failure = failure; await f.controller.reconcile();
    assert.equal(f.controller.currentAccess().status, 'blocked'); assert.equal(deletes(f).length, 0);
  } else {
    const handle = await f.controller.prepareDeletion(); f.storage.failure = failure;
    const result = await f.controller.confirmDeletion(handle);
    assert.notEqual(result.status, 'complete'); assert.equal(f.controller.currentAccess().status, 'blocked');
    if (failure === 'set') assert.equal(deletes(f).length, 0);
  }
});

test('write readback mismatch blocks DELETE and retains unknown durable evidence', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion();
  f.storage.hook = type => { if (type === 'set') for (const name of f.storage.values.keys()) f.storage.values.set(name, '{}'); };
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'unknown');
  assert.equal(deletes(f).length, 0); assert.equal(f.controller.currentAccess().status, 'blocked');
});

for (const raw of ['{bad', '{}', 'null', '[]', JSON.stringify({ ...pair(A), token: 'PRIVATE_TOKEN' })]) test(`corrupt stored record ${raw} blocks personal access without deletion`, async () => {
  const f = fixture(), intent = pair(A); f.storage.values.set(key('owner', intent), raw);
  await f.controller.reconcile(); assert.equal(f.controller.currentAccess().status, 'blocked');
  assert.equal(deletes(f).length, 0); assert.equal(f.storage.values.get(key('owner', intent)), raw);
});

test('null exact inspect remains unknown, independently verified B stays authorized with A retained', async () => {
  const f = fixture(), intent = pair(A); f.storage.values.set(key('owner', intent), JSON.stringify(intent));
  f.remote = context(B); await f.controller.reconcile();
  assert.equal(f.controller.state().operations[0].status, 'unknown');
  assert.equal(f.controller.currentAccess().targetAccountId, B);
  assert.equal(f.storage.values.size, 1); assert.equal(deletes(f).length, 0);
});

test('server pending without local record requires explicit resume and persists exact pair first', async () => {
  const f = fixture(), intent = pair(A); f.remote = context(B, [receipt(intent, 2)]);
  f.receipts.set(intent.deletionId, receipt(intent, 2)); await f.controller.reconcile();
  assert.equal(f.storage.values.size, 0); assert.equal(deletes(f).length, 0);
  assert.equal(f.controller.currentAccess().targetAccountId, B);
  const result = await f.controller.resumeDeletion(intent);
  assert.equal(result.status, 'complete'); assert.deepEqual(JSON.parse(deletes(f)[0].body), intent);
  assert.equal(f.controller.currentAccess().targetAccountId, B);
});

test('duplicate explicit resumes coalesce before asynchronous session acquisition', async () => {
  const f = fixture(), a = pair(A), entered = deferred(), release = deferred();
  f.remote = context(B, [receipt(a, 2)]); await f.controller.reconcile();
  f.onFetch = async (url, init) => {
    if (init.method === 'DELETE') { entered.resolve(); await release.promise; return new Response(null, { status: 204 }); }
    return Response.json({ deletion: receipt(a) });
  };
  const first = f.controller.resumeDeletion(a), second = f.controller.resumeDeletion(a);
  assert.equal(first, second); await entered.promise; release.resolve();
  assert.equal((await first).status, 'complete'); assert.equal(deletes(f).length, 1);
});

test('unknown response and reload reuse original A, new B intent does not overwrite A', async () => {
  const f = fixture(), handleA = await f.controller.prepareDeletion();
  f.onFetch = async () => { throw new Error('connection lost'); };
  assert.equal((await f.controller.confirmDeletion(handleA)).status, 'unknown');
  const a = intentRows(f)[0]; f.controller.retire(); f.onFetch = null; f.remote = context(B);
  f.controller = f.open(); await f.controller.reconcile();
  const handleB = await f.controller.prepareDeletion(); f.onFetch = async () => { throw new Error('connection lost'); };
  assert.equal((await f.controller.confirmDeletion(handleB)).status, 'unknown');
  const rows = intentRows(f); assert.equal(rows.length, 2);
  const b = rows.find(row => row.targetAccountId === B); assert.notEqual(a.deletionId, b.deletionId);
  f.onFetch = null; assert.equal((await f.controller.resumeDeletion(a)).status, 'complete');
  assert.deepEqual(intentRows(f), [b]);
});

for (const mode of ['extra context', 'wrong receipt', 'pending shape', 'wrong key']) test(`strict ${mode} cannot establish completion or target authorization`, async () => {
  const f = fixture(), intent = pair(A);
  if (mode === 'extra context') f.remote = { ...context(), secret: 'PRIVATE_TEXT' };
  else {
    f.storage.values.set(key('owner', intent), JSON.stringify(mode === 'wrong key' ? { ...intent, deletionId: randomUUID() } : intent));
    f.receipts.set(intent.deletionId, mode === 'wrong receipt' ? receipt({ ...intent, targetAccountId: B }) : { ...receipt(intent), status: 'pending' });
  }
  await f.controller.reconcile(); assert.equal(f.controller.currentAccess().status, 'blocked');
  assert.equal(deletes(f).length, 0);
});

for (const hook of ['state', 'storage', 'session']) test(`reentrant ${hook} retirement prevents dispatch and private-state revival`, async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion();
  if (hook === 'state') f.onEvent = event => { if (event.type === 'intent') f.controller.retire(); };
  if (hook === 'storage') f.storage.hook = type => { if (type === 'set') f.controller.retire(); };
  if (hook === 'session') f.onSession = () => f.controller.retire();
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'stale');
  assert.equal(deletes(f).length, 0); assert.equal(f.controller.state().uid, null);
});

test('reentrant callback starts a newer operation without old completion clearing its key', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion(); let replacement;
  f.onEvent = event => {
    if (event.type !== 'intent' || replacement) return;
    replacement = true; f.controller.retireView();
    f.remote = context(B); replacement = f.controller.prepareDeletion();
  };
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'stale');
  const handleB = await replacement; f.onEvent = () => {};
  f.onFetch = async () => { throw new Error('unknown B'); };
  assert.equal((await f.controller.confirmDeletion(handleB)).status, 'unknown');
  assert.deepEqual(new Set(intentRows(f).map(row => row.targetAccountId)), new Set([A, B]));
  assert.equal(deletes(f).length, 1);
});

for (const outcome of ['success', 'error']) test(`late A ${outcome} after same UID B discovery changes neither B state nor intent`, async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion(), entered = deferred(), release = deferred();
  f.onFetch = async (url, init) => {
    if (init.method === 'DELETE') { entered.resolve(); await release.promise; if (outcome === 'error') throw new Error('old A'); return new Response(null, { status: 204 }); }
    const parsed = new URL(url, 'http://fixture');
    return Response.json(parsed.search ? { deletion: null } : { context: f.remote });
  };
  const pending = f.controller.confirmDeletion(handle); await entered.promise;
  f.remote = context(B); await f.controller.reconcile();
  const before = f.controller.state(), eventsBefore = f.events.length;
  release.resolve(); const result = await pending;
  assert.equal(result.status, 'stale'); assert.equal(result.appliesToView, false);
  assert.deepEqual(f.controller.state(), before); assert.equal(f.events.length, eventsBefore);
  assert.equal(f.controller.currentAccess().targetAccountId, B);
});

test('ordinary token refresh keeps the exact operation and a different UID never sends it', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion(), sessionKey = f.current.sessionKey;
  f.current = { uid: 'owner', token: 'REFRESHED_TOKEN', sessionKey };
  f.onFetch = async () => { throw new Error('unknown'); };
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'unknown');
  assert.equal(deletes(f)[0].headers.authorization, 'Bearer REFRESHED_TOKEN');
  const intent = intentRows(f)[0]; f.current = { uid: 'different', token: 'OTHER_TOKEN', sessionKey: {} };
  f.controller.retire(); f.onFetch = null; await f.controller.reconcile();
  await assert.rejects(f.controller.resumeDeletion(intent)); assert.equal(deletes(f).length, 1);
});

for (const outcome of ['success', 'error']) test(`stale discovery ${outcome} cannot return replacement UID state to an old caller`, async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  f.onFetch = () => { entered.resolve(); return release.promise; };
  const pending = f.controller.reconcile(); await entered.promise;
  f.current = { uid: 'replacement-owner', token: 'B_TOKEN', sessionKey: {} }; f.remote = context(B); f.onFetch = null;
  await f.controller.reconcile();
  if (outcome === 'success') release.resolve(Response.json({ context: context(A) })); else release.reject(new Error('old discovery'));
  const result = await pending; assert.equal(result.uid, null); assert.equal(result.phase, 'stale');
  assert.equal(f.controller.currentAccess().uid, 'replacement-owner');
});

test('a delayed preparation cannot silently confirm the newer UID or target', async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  f.onFetch = () => { entered.resolve(); return release.promise; };
  const preparing = f.controller.prepareDeletion(); await entered.promise;
  f.current = { uid: 'replacement-owner', token: 'B_TOKEN', sessionKey: {} }; f.remote = context(B); f.onFetch = null;
  await f.controller.reconcile(); release.resolve(Response.json({ context: context(A) }));
  await assert.rejects(preparing); assert.equal(deletes(f).length, 0);
});

for (const outcome of ['success', 'failure']) test(`retired pending preparation cannot mint a confirmation after GET ${outcome}`, async () => {
  const f = fixture(), entered = deferred(), release = deferred();
  f.onFetch = () => { entered.resolve(); return release.promise; };
  const preparing = f.controller.prepareDeletion(); await entered.promise;
  f.controller.retireView(); f.onFetch = null;
  if (outcome === 'success') release.resolve(Response.json({ context: context(A) })); else release.reject(new Error('old GET failure'));
  const settled = await preparing.then(value => ({ value }), error => ({ error }));
  if (settled.value) await f.controller.confirmDeletion(settled.value);
  assert.equal(Boolean(settled.error), true); assert.equal(deletes(f).length, 0); assert.equal(f.storage.values.size, 0);
});

test('synchronous ready callback view retirement invalidates preparation before its final capture', async () => {
  const f = fixture();
  f.onEvent = event => { if (event.type === 'discovery' && event.state.phase === 'ready') f.controller.retireView(); };
  const settled = await f.controller.prepareDeletion().then(value => ({ value }), error => ({ error }));
  if (settled.value) await f.controller.confirmDeletion(settled.value);
  assert.equal(Boolean(settled.error), true); assert.equal(deletes(f).length, 0);
});

test('synchronous guard view retirement cannot be replaced by a new captured view', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion(); let once = true;
  f.onGuard = () => { if (once) { once = false; f.controller.retireView(); } };
  assert.throws(() => f.controller.captureView());
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'stale'); assert.equal(deletes(f).length, 0);
});

for (const change of ['corrupt record', 'current B intent', 'unrelated A intent', 'callback throws', 'account retired']) test(`final discovery callback keeps authorization withheld: ${change}`, async () => {
  const f = fixture(), a = pair(A), b = pair(B); f.remote = context(B); let during;
  f.onEvent = event => {
    if (event.type !== 'discovery' || event.state.phase !== 'ready') return;
    during = f.controller.currentAccess();
    if (change === 'corrupt record') f.storage.values.set(key('owner', a), '{}');
    if (change === 'current B intent') f.storage.values.set(key('owner', b), JSON.stringify(b));
    if (change === 'unrelated A intent') f.storage.values.set(key('owner', a), JSON.stringify(a));
    if (change === 'account retired') f.controller.retire();
    if (change === 'callback throws') throw new Error('PRIVATE_CALLBACK');
  };
  await f.controller.reconcile(); assert.equal(during.status, 'blocked');
  assert.equal(f.controller.currentAccess().status, change === 'unrelated A intent' ? 'authorized' : 'blocked');
  if (change === 'unrelated A intent') assert.equal(f.controller.currentAccess().targetAccountId, B);
  assert.equal(deletes(f).length, 0);
});

test('terminal confirmation cannot recreate its retired key or dispatch a second DELETE', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion();
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'complete');
  const after = [...f.storage.values];
  await f.controller.confirmDeletion(handle).catch(() => {});
  assert.equal(deletes(f).length, 1); assert.deepEqual([...f.storage.values], after);
});

test('confirmation reentry during completion coalesces with the already running operation', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion(); let nested;
  f.onEvent = event => { if (event.type === 'complete') nested = f.controller.confirmDeletion(handle); };
  const first = f.controller.confirmDeletion(handle);
  assert.equal((await first).status, 'complete'); assert.equal(nested, first);
  await nested; assert.equal(deletes(f).length, 1);
});

for (const unknown of ['network', '503', 'null inspect']) test(`nonterminal ${unknown} outcome permits explicit same-handle same-pair retry`, async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion();
  f.onFetch = async (url, init) => {
    if (unknown === 'network') throw new Error('lost response');
    if (unknown === '503') return new Response(null, { status: 503 });
    return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ deletion: null });
  };
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'unknown');
  const first = JSON.parse(deletes(f)[0].body); f.onFetch = null;
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'complete');
  assert.deepEqual(deletes(f).map(row => JSON.parse(row.body)), [first, first]);
});

for (const corrupt of ['', '{}']) test(`storage mutation during GET cannot hide corruption ${JSON.stringify(corrupt)}`, async () => {
  const f = fixture(), intent = pair(A); f.storage.values.set(key('owner', intent), JSON.stringify(intent));
  f.onFetch = url => {
    f.storage.values.set(key('owner', intent), corrupt);
    return Promise.resolve(Response.json(new URL(url, 'http://fixture').search ? { deletion: null } : { context: context(B) }));
  };
  await f.controller.reconcile(); assert.equal(f.controller.currentAccess().status, 'blocked');
  assert.equal(deletes(f).length, 0);
});

test('explicit A recovery preserves current B view relevance and emits no A completion into B', async () => {
  const f = fixture(), a = pair(A); f.remote = context(B, [receipt(a, 2)]); f.receipts.set(a.deletionId, receipt(a, 2));
  await f.controller.reconcile(); const before = f.events.length;
  const result = await f.controller.resumeDeletion(a);
  assert.equal(result.status, 'complete'); assert.equal(result.appliesToView, false);
  assert.equal(f.events.length, before); assert.equal(f.controller.currentAccess().targetAccountId, B);
});

for (const currentTarget of [A, B]) test(`complete inspect A cannot authorize a stale matching context: ${currentTarget}`, async () => {
  const f = fixture(), a = pair(A); f.storage.values.set(key('owner', a), JSON.stringify(a));
  f.remote = context(currentTarget); f.receipts.set(a.deletionId, receipt(a));
  await f.controller.reconcile(); assert.equal(f.storage.values.size, 0);
  assert.equal(f.controller.currentAccess().status, currentTarget === A ? 'blocked' : 'authorized');
  assert.equal(f.controller.state().targetAccountId, currentTarget === A ? null : B);
});

test('204 without exact completed inspection remains unknown and keeps the original pair', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion();
  f.onFetch = async (url, init) => init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ deletion: null });
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'unknown');
  assert.equal(f.storage.values.size, 1); assert.equal(f.controller.currentAccess().status, 'blocked');
});

test('completion callback retirement cannot repopulate private state', async () => {
  const f = fixture(), handle = await f.controller.prepareDeletion();
  f.onEvent = event => { if (event.type === 'complete') f.controller.retire(); };
  assert.equal((await f.controller.confirmDeletion(handle)).status, 'stale');
  assert.equal(f.controller.state().uid, null); assert.equal(f.storage.values.size, 0);
});

for (const change of ['corrupt A', 'add B']) test(`inspection callback storage change is revalidated: ${change}`, async () => {
  const f = fixture(), a = pair(A), b = pair(B); f.storage.values.set(key('owner', a), JSON.stringify(a));
  f.onFetch = async url => {
    if (!new URL(url, 'http://fixture').search) return Response.json({ context: context(B) });
    f.storage.values.set(key('owner', change === 'corrupt A' ? a : b), change === 'corrupt A' ? '{}' : JSON.stringify(b));
    return Response.json({ deletion: null });
  };
  await f.controller.reconcile(); assert.equal(f.controller.currentAccess().status, 'blocked');
  if (change === 'add B') assert.ok(f.controller.state().operations.some(row => row.intent.deletionId === b.deletionId));
  assert.equal(deletes(f).length, 0);
});

async function actual(t) {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store }), competitionStore = new MemoryAccountHistoryStore();
  const storage = new Storage(), requests = []; let session = { uid: 'real-owner', token: 'real-token', sessionKey: {} };
  const servers = []; t.after(async () => { for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } });
  async function open({ onState } = {}) {
    const app = createRealtimeServer({ appEnv: 'test', accountHistory: new AccountHistory({ store }),
      competitionEraser: new Competitions({ store: competitionStore }),
      accountVerifier: { verify: async token => { assert.equal(token, 'real-token'); return { providerSubject: 'real-owner' }; } },
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); servers.push(app.server);
    const controller = createAccountDeletionRecovery({ storage, getSession: async () => session, onState,
      isSessionCurrent: value => value?.sessionKey === session?.sessionKey,
      fetchImpl: (url, init) => { requests.push({ url: String(url), ...init }); return fetch(new URL(url, `http://127.0.0.1:${app.server.address().port}`), init); },
    });
    return { ...app, controller };
  }
  return { store, history, storage, requests, open };
}

test('actual HTTP dispatch never occurs when durable intent readback is corrupt', async t => {
  const f = await actual(t), a = await f.history.ensureAccount('real-owner'), app = await f.open();
  const handle = await app.controller.prepareDeletion();
  f.storage.hook = type => { if (type === 'set') for (const name of f.storage.values.keys()) f.storage.values.set(name, '{}'); };
  assert.equal((await app.controller.confirmDeletion(handle)).status, 'unknown');
  assert.equal(f.requests.filter(row => row.method === 'DELETE').length, 0);
  assert.equal(await f.history.existingAccount('real-owner'), a);
});

test('actual HTTP retired preparation cannot delete its original account mapping', async t => {
  const f = await actual(t), a = await f.history.ensureAccount('real-owner'), app = await f.open();
  const entered = deferred(), release = deferred(); t.after(() => release.resolve()); let held = false;
  app.server.prependListener('request', (req, res) => {
    if (held || req.method !== 'GET' || req.url !== '/api/account/deletion-context') return;
    held = true; const end = res.end.bind(res);
    res.end = (...args) => { entered.resolve(); void release.promise.then(() => end(...args)); return res; };
  });
  const pending = app.controller.prepareDeletion(); await entered.promise;
  app.controller.retireView(); release.resolve();
  const settled = await pending.then(value => ({ value }), error => ({ error }));
  if (settled.value) await app.controller.confirmDeletion(settled.value);
  assert.equal(Boolean(settled.error), true);
  assert.equal(f.requests.filter(row => row.method === 'DELETE').length, 0);
  assert.equal(await f.history.existingAccount('real-owner'), a);
});

test('actual HTTP callback cannot invalidate the durable pair before dispatch', async t => {
  const f = await actual(t), a = await f.history.ensureAccount('real-owner');
  const app = await f.open({ onState: event => {
    if (event.type === 'intent') for (const name of f.storage.values.keys()) f.storage.values.set(name, '{}');
  } });
  const handle = await app.controller.prepareDeletion();
  assert.equal((await app.controller.confirmDeletion(handle)).status, 'unknown');
  assert.equal(f.requests.filter(row => row.method === 'DELETE').length, 0);
  assert.equal(await f.history.existingAccount('real-owner'), a);
});

test('actual HTTP lost completion response reload inspects complete A while preserving recreated B', async t => {
  const f = await actual(t), a = await f.history.ensureAccount('real-owner'), first = await f.open();
  const handle = await first.controller.prepareDeletion();
  first.server.on('request', (req, res) => { if (req.method === 'DELETE') res.end = () => { req.socket.destroy(); return res; }; });
  assert.equal((await first.controller.confirmDeletion(handle)).status, 'unknown');
  const stored = [...f.storage.values.values()].map(JSON.parse)[0]; assert.equal(stored.targetAccountId, a);
  const b = await f.history.ensureAccount('real-owner'); assert.notEqual(b, a);
  await f.history.savePreferences(b, { preferredName: 'Private B' }); const before = await f.history.preferences(b);
  first.controller.retire(); const fresh = await f.open(); await fresh.controller.reconcile();
  assert.equal(f.storage.values.size, 0); assert.equal(fresh.controller.currentAccess().targetAccountId, b);
  assert.deepEqual(await f.history.preferences(b), before);
  assert.equal(f.requests.filter(row => row.method === 'DELETE').length, 1);
});

for (const replacement of [false, true]) test(`actual HTTP pending A resumes after ${replacement ? 'B recreation' : 'mapping loss'}`, async t => {
  const f = await actual(t), a = await f.history.ensureAccount('real-owner'), first = await f.open();
  await f.history.createDeck(a, { commanderName: 'A' });
  const decksPath = `account-history/decks/${a}.json`;
  const update = f.store.update.bind(f.store);
  let failed = false;
  f.store.update = (path, change) => path === decksPath ? update(path, current => {
    const next = change(current);
    if (!failed && next === null) { failed = true; throw new Error('failed purge'); }
    return next;
  }) : update(path, change);
  const handle = await first.controller.prepareDeletion(); assert.equal((await first.controller.confirmDeletion(handle)).status, 'unknown');
  assert.equal(failed, true, 'The first account deletion must reach the pre-commit deck purge failure.');
  const intent = JSON.parse([...f.storage.values.values()][0]); await f.history.detachDeletionTarget('real-owner', a);
  const b = replacement ? await f.history.ensureAccount('real-owner') : null;
  if (b) { assert.notEqual(b, a); await f.history.savePreferences(b, { preferredName: 'B retained' }); }
  first.controller.retire(); f.storage.values.clear(); const fresh = await f.open(); await fresh.controller.reconcile();
  assert.equal(fresh.controller.state().operations[0].status, 'pending'); assert.equal(f.storage.values.size, 0);
  assert.equal((await fresh.controller.resumeDeletion(intent)).status, 'complete');
  assert.equal(await f.store.read(decksPath), null);
  assert.equal(await f.history.existingAccount('real-owner'), b);
  if (b) assert.equal((await f.history.preferences(b)).preferredName, 'B retained');
  assert.deepEqual(f.requests.filter(row => row.method === 'DELETE').map(row => JSON.parse(row.body)), [intent, intent]);
});
