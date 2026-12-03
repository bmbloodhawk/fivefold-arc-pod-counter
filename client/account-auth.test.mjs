import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import * as accountAuth from './account-auth.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function user(uid = 'owner', token = 'token') {
  return { uid, getIdToken: async () => token };
}

function fixture(t, initialUser = user(), { initialNotification = false, registration } = {}) {
  const auth = { currentUser: initialUser }, subscribed = deferred();
  let next, error, loads = 0, subscriptions = 0, unsubscriptions = 0;
  const subscribe = (onNext, onError) => {
    subscriptions++; next = onNext; error = onError;
    if (initialNotification) next(auth.currentUser);
    registration?.({ auth, next, error });
    subscribed.resolve();
    return () => { unsubscriptions++; };
  };
  const reader = accountAuth.createAccountSessionReader({ load: async () => { loads++; return { auth, subscribe }; } });
  t.after(() => reader.dispose());
  return {
    auth, reader, subscribed: subscribed.promise,
    emit(account, updateCurrent = true) { if (updateCurrent) auth.currentUser = account; next(account); },
    fail(reason) { error(reason); },
    counts: () => ({ loads, subscriptions, unsubscriptions }),
  };
}

const changed = { code: 'ACCOUNT_SESSION_CHANGED' };
const disposed = { code: 'ACCOUNT_SESSION_DISPOSED' };

test('paired reader API is importable without loading the remote SDK', () => {
  for (const name of ['createAccountSessionReader', 'currentAccountSession', 'restoredAccountSession', 'isAccountSessionCurrent']) {
    assert.equal(typeof accountAuth[name], 'function', name);
  }
});

test('current guest is null while restored guest waits for the first auth notification', async t => {
  const f = fixture(t, null);
  assert.equal(await f.reader.currentSession(), null);
  let settled = false;
  const restoring = f.reader.restoredSession().then(value => { settled = true; return value; });
  await Promise.resolve();
  assert.equal(settled, false);
  f.emit(null);
  assert.equal(await restoring, null);
});

test('paired credentials use one captured user and keep a stable key through ordinary refresh', async t => {
  const account = user('owner', 'old-token'), f = fixture(t, account);
  const first = await f.reader.currentSession();
  assert.deepEqual(Object.keys(first).sort(), ['sessionKey', 'token', 'uid']);
  assert.equal(first.uid, 'owner'); assert.equal(first.token, 'old-token');
  assert.equal(Object.isFrozen(first), true);
  assert.equal(f.reader.isCurrent(first), true);
  account.getIdToken = async () => 'fresh-token'; f.emit(account);
  const refreshed = await f.reader.currentSession();
  assert.equal(refreshed.token, 'fresh-token');
  assert.equal(refreshed.sessionKey, first.sessionKey);
  assert.equal(f.reader.isCurrent(first), true);
  assert.equal(f.reader.isCurrent({ ...first }), false);
  assert.equal(f.reader.isCurrent(null), false);
});

for (const [label, replacement] of [['different UID', () => user('other')], ['same UID new user object', () => user('owner')]]) {
  test(`a ${label} during token acquisition rejects the original pair`, async t => {
    const token = deferred(), started = deferred(), account = user();
    account.getIdToken = () => { started.resolve(); return token.promise; };
    const f = fixture(t, account), reading = f.reader.currentSession();
    await started.promise;
    f.emit(replacement()); token.resolve('original-token');
    await assert.rejects(reading, changed);
    const current = await f.reader.currentSession();
    assert.equal(f.reader.isCurrent(current), true);
  });
}

test('observed sign-out and relogin to the same object invalidate an in-flight pair and old key', async t => {
  const account = user(), f = fixture(t, account), previous = await f.reader.currentSession();
  const token = deferred(), started = deferred();
  account.getIdToken = () => { started.resolve(); return token.promise; };
  const reading = f.reader.currentSession(); await started.promise;
  f.emit(null); f.emit(account); token.resolve('token');
  await assert.rejects(reading, changed);
  const current = await f.reader.currentSession();
  assert.notEqual(current.sessionKey, previous.sessionKey);
  assert.equal(f.reader.isCurrent(previous), false);
});

test('UID mutation on the same object invalidates the captured pair', async t => {
  const token = deferred(), started = deferred(), account = user();
  account.getIdToken = () => { started.resolve(); return token.promise; };
  const f = fixture(t, account), reading = f.reader.currentSession();
  await started.promise; account.uid = 'replacement'; f.emit(account); token.resolve('token');
  await assert.rejects(reading, changed);
});

test('the synchronous guard checks live object identity and does not revive an observed old session', async t => {
  const account = user(), f = fixture(t, account), session = await f.reader.currentSession();
  f.auth.currentUser = user('owner');
  assert.equal(f.reader.isCurrent(session), false);
  f.auth.currentUser = account;
  assert.equal(f.reader.isCurrent(session), false);
  assert.notEqual((await f.reader.currentSession()).sessionKey, session.sessionKey);
});

test('restoration pairs its delivered user and rejects a stale initial callback', async t => {
  let tokenCalls = 0;
  const stale = user('stale'); stale.getIdToken = () => { tokenCalls++; return 'stale-token'; };
  const f = fixture(t, user('current')), restoring = f.reader.restoredSession();
  await f.subscribed; f.emit(stale, false);
  await assert.rejects(restoring, changed);
  assert.equal(tokenCalls, 0);
  assert.equal((await f.reader.currentSession()).uid, 'current');
});

test('a delivered restored user cannot change before its token resolves', async t => {
  const token = deferred(), started = deferred(), account = user();
  account.getIdToken = () => { started.resolve(); return token.promise; };
  const f = fixture(t, null), restoring = f.reader.restoredSession();
  await f.subscribed; f.emit(account); await started.promise;
  f.emit(user('owner')); token.resolve('old-token');
  await assert.rejects(restoring, changed);
});

test('synchronous initial notifications work and disposal unsubscribes exactly once', async t => {
  const f = fixture(t, user(), { initialNotification: true });
  const session = await f.reader.restoredSession();
  assert.equal(session.uid, 'owner');
  f.reader.dispose(); f.reader.dispose();
  assert.deepEqual(f.counts(), { loads: 1, subscriptions: 1, unsubscriptions: 1 });
  assert.equal(f.reader.isCurrent(session), false);
  await assert.rejects(f.reader.currentSession(), disposed);
});

test('registration throwing after a synchronous notification fails closed', async t => {
  const registrationError = new Error('registration failed');
  const f = fixture(t, user(), { initialNotification: true, registration() { throw registrationError; } });
  await assert.rejects(f.reader.restoredSession(), error => error === registrationError);
  await assert.rejects(f.reader.currentSession(), error => error === registrationError);
  assert.equal(f.reader.isCurrent({}), false);
});

test('a synchronous subscription error cannot be undone by a later notification', async t => {
  const subscriptionError = new Error('subscription failed');
  const f = fixture(t, user(), { registration({ auth, next, error }) { error(subscriptionError); next(auth.currentUser); } });
  await assert.rejects(f.reader.currentSession(), error => error === subscriptionError);
  f.emit(user());
  await assert.rejects(f.reader.restoredSession(), error => error === subscriptionError);
  assert.equal(f.counts().unsubscriptions, 1);
});

test('concurrent current and restored reads share one pending initialization and listener', async t => {
  const loading = deferred(), subscribed = deferred(), auth = { currentUser: user() };
  let loads = 0, subscriptions = 0;
  const reader = accountAuth.createAccountSessionReader({ load: () => { loads++; return loading.promise; } });
  t.after(() => reader.dispose());
  const current = reader.currentSession(), restoring = reader.restoredSession();
  loading.resolve({ auth, subscribe(next) { subscriptions++; next(auth.currentUser); subscribed.resolve(); return () => {}; } });
  await subscribed.promise;
  const [one, two] = await Promise.all([current, restoring]);
  assert.equal(one.sessionKey, two.sessionKey);
  assert.equal(loads, 1); assert.equal(subscriptions, 1);
});

test('a reentrant loader shares initialization and retains exactly one listener cleanup', async t => {
  const auth = { currentUser: user() };
  let reader, nested, loads = 0, subscriptions = 0, unsubscriptions = 0;
  reader = accountAuth.createAccountSessionReader({ load() {
    loads++;
    if (loads === 1) nested = reader.currentSession();
    return Promise.resolve({ auth, subscribe(next) {
      subscriptions++; next(auth.currentUser);
      return () => { unsubscriptions++; };
    } });
  } });
  t.after(() => reader.dispose());
  const outer = await reader.currentSession(), inner = await nested;
  assert.equal(outer.sessionKey, inner.sessionKey);
  reader.dispose();
  assert.deepEqual({ loads, subscriptions, unsubscriptions }, { loads: 1, subscriptions: 1, unsubscriptions: 1 });
});

for (const invalidation of ['disposal', 'sign-out and relogin']) {
  test(`the final current-user getter cannot hide ${invalidation} from the synchronous guard`, async t => {
    const account = user(), f = fixture(t, account), session = await f.reader.currentSession();
    let reads = 0, live = account;
    Object.defineProperty(f.auth, 'currentUser', {
      configurable: true,
      get() {
        if (++reads === 2) {
          if (invalidation === 'disposal') f.reader.dispose();
          else { f.emit(null); f.emit(account); }
        }
        return live;
      },
      set(value) { live = value; },
    });
    assert.equal(f.reader.isCurrent(session), false);
    assert.equal(f.reader.isCurrent(session), false);
  });
}

test('a replacement seen only by the final current-user getter permanently invalidates the old session', async t => {
  const account = user(), replacement = user('owner'), f = fixture(t, account);
  const session = await f.reader.currentSession();
  let reads = 0;
  Object.defineProperty(f.auth, 'currentUser', {
    configurable: true, get() { return ++reads === 2 ? replacement : account; },
  });
  assert.equal(f.reader.isCurrent(session), false);
  assert.equal(f.reader.isCurrent(session), false);
});

test('the final UID observation permanently invalidates an old session after a one-read replacement', async t => {
  const account = user(), f = fixture(t, account), session = await f.reader.currentSession();
  let reads = 0;
  Object.defineProperty(account, 'uid', {
    configurable: true, get() { return ++reads === 3 ? 'replacement' : 'owner'; },
  });
  assert.equal(f.reader.isCurrent(session), false);
  assert.equal(f.reader.isCurrent(session), false, 'An observed UID replacement must never revive the old session.');
  assert.notEqual((await f.reader.currentSession()).sessionKey, session.sessionKey);
});

for (const invalidation of ['disposal', 'sign-out and relogin', 'subscription error']) {
  test(`the final UID getter cannot hide ${invalidation} from the synchronous guard`, async t => {
    const account = user(), f = fixture(t, account), session = await f.reader.currentSession();
    let reads = 0;
    Object.defineProperty(account, 'uid', {
      configurable: true,
      get() {
        if (++reads === 3) {
          if (invalidation === 'disposal') f.reader.dispose();
          else if (invalidation === 'subscription error') f.fail(new Error('observer failed'));
          else { f.emit(null); f.emit(account); }
        }
        return 'owner';
      },
    });
    assert.equal(f.reader.isCurrent(session), false);
    assert.equal(f.reader.isCurrent(session), false);
  });
}

test('disposal during loading cannot install a listener or revive a pending read', async () => {
  const loading = deferred(); let subscriptions = 0;
  const reader = accountAuth.createAccountSessionReader({ load: () => loading.promise });
  const reading = reader.currentSession(); reader.dispose();
  loading.resolve({ auth: { currentUser: user() }, subscribe() { subscriptions++; return () => {}; } });
  await assert.rejects(reading, disposed);
  assert.equal(subscriptions, 0);
  await assert.rejects(reader.restoredSession(), disposed);
});

test('disposal during registration cleans up the eventual unsubscribe and rejects the read', async () => {
  let reader, unsubscriptions = 0;
  reader = accountAuth.createAccountSessionReader({ load: async () => ({
    auth: { currentUser: user() },
    subscribe() { reader.dispose(); return () => { unsubscriptions++; }; },
  }) });
  await assert.rejects(reader.currentSession(), disposed);
  assert.equal(unsubscriptions, 1);
});

test('disposal during token acquisition rejects its result and ignores late notifications', async t => {
  const token = deferred(), started = deferred(), account = user();
  account.getIdToken = () => { started.resolve(); return token.promise; };
  const f = fixture(t, account), reading = f.reader.currentSession();
  await started.promise; f.reader.dispose(); f.emit(account); token.resolve('token');
  await assert.rejects(reading, disposed);
  assert.equal(f.counts().unsubscriptions, 1);
});

test('subscription failure rejects pending restoration and invalidates existing sessions', async t => {
  const f = fixture(t), session = await f.reader.currentSession();
  const restoring = f.reader.restoredSession(), failure = new Error('observer unavailable');
  f.fail(failure);
  await assert.rejects(restoring, error => error === failure);
  assert.equal(f.reader.isCurrent(session), false);
  f.emit(user());
  await assert.rejects(f.reader.currentSession(), error => error === failure);
});

for (const action of ['subscription error', 'disposal']) {
  test(`${action} between initialization and restoration waiting cannot leave the read pending`, async t => {
    const f = fixture(t), failure = new Error('observer failed');
    await f.reader.currentSession();
    let outcome;
    const restoring = f.reader.restoredSession().then(
      value => { outcome = { value }; }, error => { outcome = { error }; },
    );
    queueMicrotask(() => action === 'disposal' ? f.reader.dispose() : f.fail(failure));
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(outcome, 'The interrupted restoration must settle.');
    if (action === 'disposal') assert.equal(outcome.error?.code, disposed.code);
    else assert.equal(outcome.error, failure);
    await restoring;
  });
}

test('subscription failure during token acquisition cannot return a valid session', async t => {
  const token = deferred(), started = deferred(), account = user();
  account.getIdToken = () => { started.resolve(); return token.promise; };
  const f = fixture(t, account), reading = f.reader.currentSession(), failure = new Error('observer failed');
  await started.promise; f.fail(failure); token.resolve('token');
  await assert.rejects(reading, error => error === failure);
});

test('a token rejection for the unchanged user remains an error rather than guest status', async t => {
  const failure = new Error('token unavailable'), account = user();
  account.getIdToken = async () => { throw failure; };
  const f = fixture(t, account);
  await assert.rejects(f.reader.currentSession(), error => error === failure);
});

test('a synchronous getIdToken hook cannot swap users and return a paired result', async t => {
  const account = user(), f = fixture(t, account);
  account.getIdToken = () => { f.auth.currentUser = user('owner'); return 'old-token'; };
  await assert.rejects(f.reader.currentSession(), changed);
});

test('invalid UID and empty token fail closed without manufacturing a guest session', async t => {
  const invalid = fixture(t, user('', 'token'));
  await assert.rejects(invalid.reader.currentSession(), { code: 'ACCOUNT_SESSION_UNAVAILABLE' });
  const empty = fixture(t, user('owner', ''));
  await assert.rejects(empty.reader.currentSession(), { code: 'ACCOUNT_SESSION_UNAVAILABLE' });
});

test('legacy token exports and their source behavior remain compatible', async () => {
  for (const name of ['currentAccountToken', 'restoredAccountToken', 'googleAccountToken', 'emailAccountToken', 'signOutAccount', 'sendAccountPasswordReset', 'validateAccountPassword']) {
    assert.equal(typeof accountAuth[name], 'function', name);
  }
  const source = await readFile(new URL('./account-auth.js', import.meta.url), 'utf8');
  assert.match(source, /export async function currentAccountToken\(\) \{\s*const user = \(await firebaseAuth\(\)\)\.currentUser;\s*return user \? user\.getIdToken\(\) : null;\s*\}/);
  assert.match(source, /export async function restoredAccountToken\(\)[\s\S]*onAuthStateChanged/);
});

test('invalidation subscription is lazy, ignores first observation and retains refresh incarnation', async t => {
  const account = user(), f = fixture(t, account, { initialNotification: true });
  const events = [];
  f.reader.subscribeInvalidation?.((...args) => events.push(args));
  assert.deepEqual(f.counts(), { loads: 0, subscriptions: 0, unsubscriptions: 0 });
  const session = await f.reader.currentSession();
  f.emit(account); account.getIdToken = async () => 'refreshed';
  assert.equal((await f.reader.currentSession()).sessionKey, session.sessionKey);
  assert.deepEqual(events, []);
  f.emit(user('replacement'));
  assert.deepEqual(events, [[]], 'Only an actual incarnation change retires the host, without credentials.');
});

test('the first restored user after initial null does not retire pending initial discovery', async t => {
  const f = fixture(t, null); let events = 0;
  f.reader.subscribeInvalidation?.(() => { events++; });
  const restoring = f.reader.restoredSession(); await f.subscribed;
  f.emit(user('restored'));
  assert.equal((await restoring).uid, 'restored');
  assert.equal(events, 0, 'Initial restoration has published no prior session to retire.');
  f.emit(user('later'));
  assert.equal(events, 1);
});

test('invalidation is synchronous after old credentials retire and guard reads do not recurse', async t => {
  const f = fixture(t), previous = await f.reader.currentSession();
  let calls = 0, wasCurrent;
  f.reader.subscribeInvalidation?.(() => { calls++; wasCurrent = f.reader.isCurrent(previous); });
  f.emit(user('replacement'));
  assert.equal(calls, 1); assert.equal(wasCurrent, false);
  assert.equal((await f.reader.currentSession()).uid, 'replacement');
});

test('an observed incarnation change from a guard read also notifies the host once', async t => {
  const f = fixture(t), previous = await f.reader.currentSession();
  let calls = 0;
  f.reader.subscribeInvalidation?.(() => { calls++; assert.equal(f.reader.isCurrent(previous), false); });
  f.auth.currentUser = user('replacement');
  assert.equal(f.reader.isCurrent(previous), false);
  assert.equal(calls, 1);
});

for (const action of ['failure', 'dispose']) test(`reader ${action} retires the observed host once without restoring credentials`, async t => {
  const f = fixture(t), session = await f.reader.currentSession();
  let calls = 0, current;
  f.reader.subscribeInvalidation?.(() => { calls++; current = f.reader.isCurrent(session); });
  if (action === 'failure') { f.fail(new Error('unavailable')); f.fail(new Error('again')); }
  else { f.reader.dispose(); f.reader.dispose(); }
  assert.equal(calls, 1); assert.equal(current, false);
});

test('invalidation listener errors are isolated and unsubscribed listeners stay retired', async t => {
  const f = fixture(t); await f.reader.currentSession();
  let kept = 0, retired = 0;
  f.reader.subscribeInvalidation?.(() => { throw new Error('host callback failed'); });
  f.reader.subscribeInvalidation?.(() => { kept++; });
  const stop = f.reader.subscribeInvalidation?.(() => { retired++; });
  stop?.(); stop?.();
  f.emit(user('replacement'));
  assert.equal(kept, 1); assert.equal(retired, 0);
  assert.equal((await f.reader.currentSession()).uid, 'replacement');
});

test('an expected credential User cannot adopt another object with the same UID and token', async t => {
  let tokenCalls = 0;
  const credentialUser = user('same-owner', 'same-token'), replacement = user('same-owner', 'same-token');
  replacement.getIdToken = async () => { tokenCalls++; return 'same-token'; };
  const f = fixture(t, replacement);
  await assert.rejects(f.reader.currentSession(credentialUser), changed);
  assert.equal(tokenCalls, 0, 'Credential identity is checked before requesting a token.');
});

for (const expected of [undefined, null, 'owner', {}]) test(`an explicitly invalid expected User never falls back to current credentials: ${String(expected)}`, async t => {
  const f = fixture(t);
  await assert.rejects(f.reader.currentSession(expected), changed);
});

test('the matching expected User retains its reader incarnation across token refresh', async t => {
  const expected = user('owner', 'before'), f = fixture(t, expected), first = await f.reader.currentSession(expected);
  expected.getIdToken = async () => 'after'; f.emit(expected);
  const second = await f.reader.currentSession(expected);
  assert.equal(second.sessionKey, first.sessionKey); assert.equal(second.token, 'after');
  assert.equal(f.reader.isCurrent(second), true);
});

test('an expected User cannot survive observed sign-out and relogin during its token request', async t => {
  const expected = user(), f = fixture(t, expected), original = await f.reader.currentSession(expected);
  const token = deferred(), entered = deferred();
  expected.getIdToken = () => { entered.resolve(); return token.promise; };
  const reading = f.reader.currentSession(expected); await entered.promise;
  f.emit(null); f.emit(expected); token.resolve('token');
  await assert.rejects(reading, changed);
  expected.getIdToken = async () => 'new';
  assert.notEqual((await f.reader.currentSession(expected)).sessionKey, original.sessionKey);
});

for (const provider of ['google', 'email', 'registration']) for (const sameUser of [true, false]) {
  test(`${provider} paired helper forwards the exact provider User to the existing reader (${sameUser ? 'current' : 'replacement'})`, async t => {
    const expected = user('same-owner', 'same-token'), current = sameUser ? expected : user('same-owner', 'same-token');
    const f = fixture(t, current), calls = [];
    const source = await readFile(new URL('./account-auth.js', import.meta.url), 'utf8');
    const name = provider === 'google' ? 'googleAccountSession' : 'emailAccountSession';
    const declaration = new RegExp(`export async function ${name}\\([^\\n]*\\) \\{[\\s\\S]*?^\\}`, 'm').exec(source)?.[0];
    assert.ok(declaration, `Additive paired helper ${name} exists.`);
    const credential = { user: expected }, sdk = {
      GoogleAuthProvider: class {},
      async signInWithPopup(auth) { assert.equal(auth, f.auth); calls.push('google'); return credential; },
      async signInWithEmailAndPassword(auth, email, password) { assert.equal(auth, f.auth); assert.equal(email, 'fixture@invalid'); assert.equal(password, 'synthetic'); calls.push('email'); return credential; },
      async createUserWithEmailAndPassword(auth, email, password) { assert.equal(auth, f.auth); assert.equal(email, 'fixture@invalid'); assert.equal(password, 'synthetic'); calls.push('registration'); return credential; },
    };
    const pairedUsers = [];
    const helper = runInNewContext(declaration.replace(/^export /, '').replace(/import\("https:\/\/www\.gstatic\.com\/firebasejs\/12\.19\.0\/firebase-auth\.js"\)/g, 'loadAuthModule()') + `\n${name}`, {
      loadAuthModule: async () => sdk, firebaseAuth: async () => f.auth,
      accountSessionReader: { currentSession(...users) { pairedUsers.push(...users); return f.reader.currentSession(...users); } },
    });
    const result = provider === 'google' ? helper() : helper('fixture@invalid', 'synthetic', provider === 'registration');
    if (sameUser) { const session = await result; assert.equal(session.uid, 'same-owner'); assert.equal(session.token, 'same-token'); assert.equal(f.reader.isCurrent(session), true); }
    else await assert.rejects(result, changed);
    assert.deepEqual(calls, [provider]); assert.deepEqual(pairedUsers, [expected]);
    assert.equal(f.counts().subscriptions, 1);
  });
}
