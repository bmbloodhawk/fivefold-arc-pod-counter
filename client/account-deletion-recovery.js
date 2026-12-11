import { currentAccountSession, restoredAccountSession, isAccountSessionCurrent } from './account-auth.js?v=8';

const ROOT = '/api/account/deletion-context';
const PREFIX = 'fivefold-arc:account-deletion:v1:';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const target = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const error = code => Object.assign(new Error('Account recovery could not be confirmed. Reopen account recovery.'), { code });
const input = () => error('ACCOUNT_RECOVERY_INPUT');
const protocol = () => error('ACCOUNT_RECOVERY_PROTOCOL');
const stale = () => error('ACCOUNT_RECOVERY_STALE');
function intent(value) {
  if (!exact(value, ['deletionId', 'targetAccountId']) || !uuid(value.deletionId) || !target(value.targetAccountId)) throw input();
  return { deletionId: value.deletionId, targetAccountId: value.targetAccountId };
}
const same = (a, b) => a.deletionId === b.deletionId && a.targetAccountId === b.targetAccountId;
function checkedReceipt(value, expected, pendingOnly = false) {
  if (!exact(value, ['deletionId', 'targetAccountId', 'step', 'status']) || !uuid(value.deletionId) || !target(value.targetAccountId)
    || !Number.isInteger(value.step) || value.step < 0 || value.step > (pendingOnly ? 4 : 5)
    || value.status !== (value.step === 5 ? 'complete' : 'pending') || (expected && !same(value, expected))) throw protocol();
  return { ...copyIntent(value), step: value.step, status: value.status };
}
function checkedContext(value) {
  if (!exact(value, ['targetAccountId', 'available', 'pendingDeletions']) || (value.targetAccountId !== null && !target(value.targetAccountId))
    || typeof value.available !== 'boolean' || (value.available && value.targetAccountId === null) || !Array.isArray(value.pendingDeletions)) throw protocol();
  const ids = new Set();
  for (const row of value.pendingDeletions) {
    checkedReceipt(row, null, true);
    if (ids.has(row.deletionId)) throw protocol(); ids.add(row.deletionId);
  }
  return { targetAccountId: value.targetAccountId, available: value.available,
    pendingDeletions: value.pendingDeletions.map(row => checkedReceipt(row, null, true)) };
}
const copyIntent = value => ({ deletionId: value.deletionId, targetAccountId: value.targetAccountId });

// Unused until the host wires personal reads and explicit confirmation. This
// module owns no Table, seat, realtime, DOM, timer or provider lifecycle.
export function createAccountDeletionRecovery({ getSession = currentAccountSession, getRestoredSession = restoredAccountSession,
  isSessionCurrent = isAccountSessionCurrent, storage, fetchImpl = globalThis.fetch,
  createId = () => globalThis.crypto.randomUUID(), onState = () => {} } = {}) {
  let epoch = 0, active = null, view = null, viewIntent = null, viewNumber = 0, disposed = false;
  const confirmations = new WeakMap(), inflight = new Map();
  const prefix = uid => PREFIX + encodeURIComponent(uid) + ':';
  const storageKey = (uid, value) => prefix(uid) + value.deletionId;
  const operationKey = (uid, value) => JSON.stringify([uid, value.deletionId]);
  function live(lease, requiredView) {
    if (disposed || epoch !== lease.epoch || active?.session?.uid !== lease.session.uid
      || active.session.sessionKey !== lease.session.sessionKey || (requiredView && view !== requiredView)
      || (lease.intentId && viewIntent !== lease.intentId)) return false;
    let valid = false;
    try { valid = isSessionCurrent(lease.session); } catch { /* An unavailable guard never authorizes work. */ }
    return valid && !disposed && epoch === lease.epoch && active?.session?.uid === lease.session.uid
      && active.session.sessionKey === lease.session.sessionKey && (!requiredView || view === requiredView)
      && (!lease.intentId || viewIntent === lease.intentId);
  }
  const requireLive = (lease, requiredView) => { if (!live(lease, requiredView)) throw stale(); };
  function empty(phase = 'discovery-required') { return { phase, uid: null, targetAccountId: null, available: false, operations: [] }; }
  function state() {
    const current = active;
    if (!current) return empty();
    if (current.phase === 'guest') return empty('guest');
    if (!live(current.lease) || active !== current) return empty();
    return { phase: current.phase, uid: current.session.uid, targetAccountId: current.context?.targetAccountId ?? null,
      available: current.context?.available ?? false,
      operations: [...current.operations.values()].map(row => ({ intent: copyIntent(row.intent), status: row.status, step: row.step ?? null })) };
  }
  function notify(type, lease, value, requiredView) {
    requireLive(lease, requiredView);
    if (value && requiredView?.targetAccountId !== value.targetAccountId) return;
    const snapshot = state(); requireLive(lease, requiredView);
    onState({ type, state: snapshot, ...(value ? { intent: copyIntent(value) } : {}) });
    requireLive(lease, requiredView);
  }
  function storageCall(lease, requiredView, operation) {
    requireLive(lease, requiredView);
    let value;
    try { value = operation(); } catch { throw error('ACCOUNT_RECOVERY_STORAGE'); }
    requireLive(lease, requiredView); return value;
  }
  function decodeRecord(raw, id) {
    try {
      const value = intent(JSON.parse(raw));
      if (value.deletionId !== id || JSON.stringify(value) !== raw) throw input();
      return value;
    } catch { throw error('ACCOUNT_RECOVERY_STORAGE'); }
  }
  function localRecords(lease) {
    const result = new Map(), scope = prefix(lease.session.uid);
    const count = storageCall(lease, null, () => storage.length);
    if (!Number.isSafeInteger(count) || count < 0) throw error('ACCOUNT_RECOVERY_STORAGE');
    for (let index = 0; index < count; index++) {
      const name = storageCall(lease, null, () => storage.key(index));
      if (typeof name !== 'string') throw error('ACCOUNT_RECOVERY_STORAGE');
      if (!name.startsWith(scope)) continue;
      const id = name.slice(scope.length);
      if (!uuid(id) || result.has(id)) throw error('ACCOUNT_RECOVERY_STORAGE');
      const raw = storageCall(lease, null, () => storage.getItem(name));
      if (typeof raw !== 'string') throw error('ACCOUNT_RECOVERY_STORAGE');
      const value = decodeRecord(raw, id); result.set(id, { intent: value, status: 'unknown' });
    }
    return result;
  }
  function mergeLocalRecords(lease, operations) {
    for (const [id, row] of localRecords(lease)) {
      const known = operations.get(id);
      if (known && !same(known.intent, row.intent)) throw error('ACCOUNT_RECOVERY_STORAGE');
      if (!known) operations.set(id, row);
    }
  }
  function persist(lease, value, requiredView) {
    const name = storageKey(lease.session.uid, value), raw = JSON.stringify(value);
    const old = storageCall(lease, requiredView, () => storage.getItem(name));
    if (old !== null && !same(decodeRecord(old, value.deletionId), value)) throw error('ACCOUNT_RECOVERY_STORAGE');
    if (old === null) storageCall(lease, requiredView, () => storage.setItem(name, raw));
    if (storageCall(lease, requiredView, () => storage.getItem(name)) !== raw) throw error('ACCOUNT_RECOVERY_STORAGE');
  }
  function retireRecord(lease, value, requiredView) {
    const name = storageKey(lease.session.uid, value);
    const raw = storageCall(lease, requiredView, () => storage.getItem(name));
    if (raw !== null) {
      if (!same(decodeRecord(raw, value.deletionId), value)) throw error('ACCOUNT_RECOVERY_STORAGE');
      storageCall(lease, requiredView, () => storage.removeItem(name));
      if (storageCall(lease, requiredView, () => storage.getItem(name)) !== null) throw error('ACCOUNT_RECOVERY_STORAGE');
    }
  }
  async function read(lease, value, requiredView) {
    requireLive(lease, requiredView);
    const path = value ? ROOT + '?' + new URLSearchParams(value) : ROOT;
    const response = await fetchImpl(path, { cache: 'no-store', headers: { authorization: 'Bearer ' + lease.session.token } });
    requireLive(lease, requiredView);
    if (response.status !== 200) throw protocol();
    const body = await response.json(); requireLive(lease, requiredView);
    if (value) {
      if (!exact(body, ['deletion'])) throw protocol();
      const result = body.deletion === null ? null : checkedReceipt(body.deletion, value);
      requireLive(lease, requiredView); return result;
    }
    if (!exact(body, ['context'])) throw protocol();
    const result = checkedContext(body.context); requireLive(lease, requiredView); return result;
  }
  async function reconcile({ restore = false } = {}) {
    const attempt = ++epoch; view = null; viewIntent = null; active = null;
    try {
      if (disposed) throw stale();
      const session = await (restore ? getRestoredSession() : getSession());
      if (disposed || epoch !== attempt) throw stale();
      if (session === null) { active = { phase: 'guest' }; return state(); }
      if (typeof session?.uid !== 'string' || !session.uid || typeof session.token !== 'string' || !session.token || !session.sessionKey) throw protocol();
      const lease = { epoch: attempt, session };
      active = { session, lease, phase: 'discovering', context: null, operations: new Map() };
      notify('discovery', lease);
      const operations = localRecords(lease); let context = await read(lease);
      for (const row of context.pendingDeletions) {
        const old = operations.get(row.deletionId);
        if (old && !same(old.intent, row)) throw protocol();
        operations.set(row.deletionId, { intent: copyIntent(row), status: 'pending', step: row.step });
      }
      for (const row of [...operations.values()]) {
        const raw = storageCall(lease, null, () => storage.getItem(storageKey(session.uid, row.intent)));
        if (raw === null) continue;
        if (!same(decodeRecord(raw, row.intent.deletionId), row.intent)) throw error('ACCOUNT_RECOVERY_STORAGE');
        const result = await read(lease, row.intent);
        if (result?.status === 'complete') {
          retireRecord(lease, row.intent); operations.delete(row.intent.deletionId);
          if (context?.targetAccountId === row.intent.targetAccountId) context = null;
        }
        else if (result) operations.set(row.intent.deletionId, { intent: row.intent, status: 'pending', step: result.step });
      }
      mergeLocalRecords(lease, operations);
      requireLive(lease); active.context = context; active.operations = operations; active.phase = context ? 'ready' : 'discovery-required';
      // The ready notification is advisory until its synchronous callback and
      // the resulting durable records have both been checked.
      active.accessPending = true;
      notify('discovery', lease);
      mergeLocalRecords(lease, operations); requireLive(lease);
      active.accessPending = false; return state();
    } catch {
      if (disposed || epoch !== attempt || (active?.lease && !live(active.lease))) return empty('stale');
      if (!disposed && epoch === attempt && active?.lease && live(active.lease)) active.phase = 'blocked';
      return state();
    }
  }
  function currentAccess() {
    const current = active;
    if (current?.phase === 'guest') return { status: 'guest' };
    if (!current?.lease || current.accessPending || !live(current.lease) || current !== active || current.phase !== 'ready' || !current.context?.available)
      return { status: 'blocked' };
    const id = current.context.targetAccountId;
    if ([...current.operations.values()].some(row => row.intent.targetAccountId === id)) return { status: 'blocked' };
    return { status: 'authorized', uid: current.session.uid, targetAccountId: id };
  }
  function captureView(value, generation = viewNumber) {
    if (!active?.lease || viewNumber !== generation) throw stale();
    const lease = active.lease; requireLive(lease);
    if (value && !same(active.operations.get(value.deletionId)?.intent ?? {}, value)) throw input();
    requireLive(lease);
    if (viewNumber !== generation) throw stale();
    view = Object.freeze({ number: ++viewNumber, uid: active.session.uid,
      targetAccountId: value?.targetAccountId ?? active.context?.targetAccountId, deletionId: value?.deletionId ?? null });
    viewIntent = value?.deletionId ?? null;
    return view;
  }
  async function prepareDeletion() {
    const generation = viewNumber;
    const attempt = epoch + 1, discovery = await reconcile();
    if (epoch !== attempt || viewNumber !== generation || discovery.phase !== 'ready') throw stale();
    const access = currentAccess(); if (access.status !== 'authorized') throw error('ACCOUNT_RECOVERY_BLOCKED');
    if (epoch !== attempt || viewNumber !== generation) throw stale();
    const lease = active.lease, requiredView = captureView(undefined, generation); requireLive(lease, requiredView);
    const handle = Object.freeze({ uid: access.uid, targetAccountId: access.targetAccountId });
    confirmations.set(handle, { lease, view: requiredView, intent: null, promise: null }); return handle;
  }
  function result(status, value, appliesToView = false) { return { status, appliesToView, ...(value ? { intent: copyIntent(value) } : {}) }; }
  const relevant = (lease, requiredView, value) => live(lease, requiredView) && requiredView?.targetAccountId === value?.targetAccountId;
  function start(meta) {
    if (meta.promise) return meta.promise;
    if (meta.terminal) return Promise.resolve(result('complete', meta.intent));
    if (meta.intent) {
      const other = inflight.get(operationKey(meta.lease.session.uid, meta.intent));
      if (other) return same(other.intent, meta.intent) ? other.promise : Promise.reject(input());
    }
    const task = Promise.resolve().then(async () => {
      let lease = meta.lease;
      try {
        requireLive(lease, meta.view);
        const session = await getSession(); requireLive(lease, meta.view);
        if (session?.uid !== lease.session.uid || session.sessionKey !== lease.session.sessionKey) throw stale();
        lease = { epoch: lease.epoch, session }; requireLive(lease, meta.view);
        if (!meta.intent) {
          const id = createId(); requireLive(lease, meta.view);
          meta.intent = intent({ deletionId: id, targetAccountId: meta.view.targetAccountId });
        }
        const key = operationKey(session.uid, meta.intent), other = inflight.get(key);
        if (other && other.promise !== task) return same(other.intent, meta.intent) ? other.promise : result('unknown', meta.intent);
        inflight.set(key, { intent: meta.intent, promise: task });
        viewIntent = meta.intent.deletionId; lease = { ...lease, intentId: meta.intent.deletionId };
        persist(lease, meta.intent, meta.view);
        active.operations.set(meta.intent.deletionId, { intent: meta.intent, status: 'unknown' });
        notify('intent', lease, meta.intent, meta.view);
        requireLive(lease, meta.view);
        if (storageCall(lease, meta.view, () => storage.getItem(storageKey(session.uid, meta.intent))) !== JSON.stringify(meta.intent)) throw error('ACCOUNT_RECOVERY_STORAGE');
        const response = await fetchImpl('/api/account', { method: 'DELETE', cache: 'no-store',
          headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' }, body: JSON.stringify(meta.intent) });
        requireLive(lease, meta.view);
        if (response.status !== 204) return result('unknown', meta.intent, relevant(lease, meta.view, meta.intent));
        const completed = await read(lease, meta.intent, meta.view);
        if (completed?.status !== 'complete') return result('unknown', meta.intent, relevant(lease, meta.view, meta.intent));
        retireRecord(lease, meta.intent, meta.view);
        meta.terminal = true;
        active.operations.delete(meta.intent.deletionId);
        if (active.context?.targetAccountId === meta.intent.targetAccountId) { active.context = null; active.phase = 'discovery-required'; }
        notify('complete', lease, meta.intent, meta.view);
        return result('complete', meta.intent, relevant(lease, meta.view, meta.intent));
      } catch (caught) {
        if (!live(lease, meta.view)) return result('stale', meta.intent);
        if (caught?.code === 'ACCOUNT_RECOVERY_STORAGE' || caught?.code === 'ACCOUNT_RECOVERY_PROTOCOL') active.phase = 'blocked';
        return result('unknown', meta.intent, relevant(lease, meta.view, meta.intent));
      }
    });
    meta.promise = task;
    if (meta.intent) inflight.set(operationKey(meta.lease.session.uid, meta.intent), { intent: meta.intent, promise: task });
    task.finally(() => {
      meta.promise = null;
      if (meta.intent) {
        const key = operationKey(meta.lease.session.uid, meta.intent);
        if (inflight.get(key)?.promise === task) inflight.delete(key);
      }
    });
    return task;
  }
  return {
    reconcile, state, currentAccess, prepareDeletion, captureView,
    confirmDeletion(handle) { const meta = confirmations.get(handle); return meta ? start(meta) : Promise.reject(input()); },
    resumeDeletion(value) {
      try {
        value = intent(value);
        if (!active?.lease || !same(active.operations.get(value.deletionId)?.intent ?? {}, value)) throw input();
        const other = inflight.get(operationKey(active.session.uid, value));
        if (other) return same(other.intent, value) ? other.promise : Promise.reject(input());
        return start({ lease: active.lease, view: captureView(), intent: value, promise: null });
      } catch (caught) { return Promise.reject(caught); }
    },
    retireView() { viewNumber++; view = null; viewIntent = null; },
    retire({ confirmedGuest = false } = {}) {
      epoch++; viewNumber++;
      active = confirmedGuest ? { phase: 'guest' } : null;
      view = null; viewIntent = null;
    },
    dispose() { disposed = true; epoch++; viewNumber++; active = null; view = null; viewIntent = null; },
  };
}
