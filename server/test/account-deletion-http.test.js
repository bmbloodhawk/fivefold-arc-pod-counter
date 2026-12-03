import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { createRealtimeServer } from '../src/app.js';
import { AccountDeletion } from '../src/account-deletion.js';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const SUBJECT = 'verified-subject';
const OTHER = 'other-verified-subject';
const PRIVATE = 'private-provider-storage-detail';
const CONTEXT = '/api/account/deletion-context';
const hash = value => createHash('sha256').update(value).digest('hex');
const journal = subject => `account-history/deletions/${hash(subject)}.json`;
const rowPath = (kind, id) => `account-history/${kind}/${id}.json`;
const intentFor = targetAccountId => ({ deletionId: randomUUID(), targetAccountId });
const statusPath = intent => `${CONTEXT}?${new URLSearchParams(intent)}`;
const privateError = (status = 503) => Object.assign(new Error(PRIVATE), { status, code: PRIVATE, snapshot: { secret: PRIVATE } });

async function fixture(t, { native = false, databaseOptions } = {}) {
  const database = native ? await startCompetitionRestFixture(databaseOptions) : null;
  if (database) t.after(() => database.close());
  const memory = native ? null : new MemoryAccountHistoryStore();
  const newStore = () => {
    if (memory) return memory;
    const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only';
    return store;
  };
  const store = newStore(), history = new AccountHistory({ store });
  const competitionStore = new MemoryAccountHistoryStore();
  const domain = new Competitions({ store: competitionStore });
  const calls = { verified: [], erased: [], ensure: 0, legacy: 0 };
  async function open(options = {}) {
    const appHistory = options.history ?? new AccountHistory({ store: newStore() });
    appHistory.ensureAccount = async () => { calls.ensure++; throw privateError(); };
    appHistory.deleteAccount = async () => { calls.legacy++; throw privateError(); };
    const eraser = Object.hasOwn(options, 'eraser') ? options.eraser : new Competitions({ store: competitionStore });
    const instance = createRealtimeServer({ appEnv: 'test', accountHistory: appHistory,
      competitionEraser: eraser && { async eraseAccount(id) { calls.erased.push(id); return eraser.eraseAccount(id); } },
      accountVerifier: { async verify(token) {
        calls.verified.push(token);
        if (options.verify) return options.verify(token);
        if (!['owner-token', 'other-token'].includes(token)) throw privateError(401);
        return { providerSubject: token === 'owner-token' ? SUBJECT : OTHER };
      } },
    });
    await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { instance.server.closeAllConnections(); await new Promise(resolve => instance.server.close(resolve)); });
    const origin = `http://127.0.0.1:${instance.server.address().port}`;
    const request = async (path, { method = 'GET', token = 'owner-token', body, rawBody, contentType, headers = {} } = {}) => {
      const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
      const response = await fetch(origin + path, { method, headers: {
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
        ...(payload === undefined || contentType === null ? {} : { 'content-type': contentType ?? 'application/json' }), ...headers,
      }, ...(payload === undefined ? {} : { body: payload }), signal: AbortSignal.timeout(10_000) });
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) : null, text, headers: response.headers };
    };
    return { ...instance, history: appHistory, origin, request };
  }
  const app = await open();
  const snapshot = () => native ? database.read('.json') : structuredClone([...store.values]);
  return { ...app, store, history, competitionStore, domain, calls, open, snapshot, database };
}

function safeError(response, status, code) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.data.error.code, code);
  assert.deepEqual(Object.keys(response.data), ['error']);
  assert.deepEqual(Object.keys(response.data.error).sort(), ['code', 'message']);
  assert.equal(response.text.includes(PRIVATE), false);
  assert.equal(response.headers.get('cache-control'), 'no-store');
}
async function seed(f, subject = SUBJECT, name = 'Original A') {
  const id = await f.history.ensureAccount(subject);
  await f.history.savePreferences(id, { preferredName: name });
  const deck = await f.history.createDeck(id, { commanderName: name });
  await f.history.saveGame(id, { tableSize: 4, won: true, deckId: deck.deckId });
  return id;
}
async function privateRows(f, id) {
  return Promise.all(['accounts', 'decks', 'games', 'verified-progress', 'exploration-enrollments'].map(kind => f.store.read(rowPath(kind, id))));
}
async function assertB(f, id, before) {
  assert.equal(await f.history.existingAccount(SUBJECT), id);
  assert.deepEqual(await privateRows(f, id), before);
}

for (const [method, path] of [['GET', CONTEXT], ['GET', statusPath(intentFor('acct_unknown'))], ['DELETE', '/api/account']]) {
  for (const token of [null, 'invalid-token']) test(`${method} ${path.includes('?') ? 'exact deletion status' : path} rejects ${token ?? 'missing'} authentication without effects`, async t => {
    const f = await fixture(t), before = f.snapshot();
    const response = await f.request(path, { method, token, ...(method === 'DELETE' ? { rawBody: '{invalid' } : {}) });
    safeError(response, 401, 'ACCOUNT_AUTH_REQUIRED');
    assert.equal(f.calls.verified.length, 1);
    assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
    assert.equal(f.calls.ensure + f.calls.legacy, 0);
  });
}

test('HTTP discovery and unknown status are read-only for a subject with no account', async t => {
  const f = await fixture(t), before = f.snapshot(), intent = intentFor('acct_unknown');
  const context = await f.request(CONTEXT), status = await f.request(statusPath(intent));
  assert.equal(context.status, 200); assert.deepEqual(context.data, { context: { targetAccountId: null, available: false, pendingDeletions: [] } });
  assert.equal(status.status, 200); assert.deepEqual(status.data, { deletion: null });
  assert.equal(context.headers.get('cache-control'), 'no-store');
  assert.equal(status.headers.get('cache-control'), 'no-store');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
  assert.equal(f.calls.ensure + f.calls.legacy, 0); assert.equal(f.calls.verified.length, 2);
});

test('HTTP context reports existing and closed targets without writing or leaking profile data', async t => {
  const f = await fixture(t), a = await seed(f), before = f.snapshot();
  const context = await f.request(CONTEXT);
  assert.equal(context.status, 200); assert.deepEqual(context.data, { context: { targetAccountId: a, available: true, pendingDeletions: [] } });
  assert.deepEqual(f.snapshot(), before); assert.equal(/Original A|owner-token|verified-subject/.test(context.text), false);
  await f.history.closeDeletionTarget(a); const closed = f.snapshot();
  assert.deepEqual((await f.request(CONTEXT)).data.context, { targetAccountId: a, available: false, pendingDeletions: [] });
  assert.deepEqual(f.snapshot(), closed); assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

const queryIntent = intentFor('acct_unknown');
for (const query of [
  `deletionId=${queryIntent.deletionId}`, 'targetAccountId=acct_unknown', 'extra=value',
  `${new URLSearchParams(queryIntent)}&extra=value`,
  `${new URLSearchParams(queryIntent)}&deletionId=${queryIntent.deletionId}`,
  `${new URLSearchParams(queryIntent)}&targetAccountId=acct_unknown`,
  `deletionId=${queryIntent.deletionId}&deletionId=${queryIntent.deletionId}`,
  'deletionId=invalid&targetAccountId=acct_unknown', `deletionId=${queryIntent.deletionId}&targetAccountId=`,
]) test(`HTTP status rejects nonexact query ${query}`, async t => {
  const f = await fixture(t), a = await seed(f), before = f.snapshot();
  safeError(await f.request(`${CONTEXT}?${query}`), 400, 'ACCOUNT_DELETION_INPUT');
  assert.deepEqual(f.snapshot(), before); assert.equal(await f.history.existingAccount(SUBJECT), a);
  assert.deepEqual(f.calls.erased, []); assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

const malformedBodies = [null, [], true, 'text', {}, { deletionId: randomUUID() }, { targetAccountId: 'acct_unknown' },
  { deletionId: 'invalid', targetAccountId: 'acct_unknown' }, { deletionId: randomUUID(), targetAccountId: 'not-an-account' },
  { ...intentFor('acct_unknown'), providerSubject: OTHER }, { ...intentFor('acct_unknown'), extra: true }];
for (const body of malformedBodies) test(`HTTP DELETE rejects malformed DTO ${JSON.stringify(body)}`, async t => {
  const f = await fixture(t); await seed(f); const before = f.snapshot();
  safeError(await f.request('/api/account', { method: 'DELETE', body }), 400, 'ACCOUNT_DELETION_INPUT');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
  assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

test('raw bodyless DELETE fails closed before account creation, journaling or erasure', async t => {
  const f = await fixture(t); await seed(f); const before = f.snapshot();
  const response = await fetch(f.origin + '/api/account', { method: 'DELETE', headers: { authorization: 'Bearer owner-token' } });
  assert.equal(response.status, 400); assert.equal((await response.json()).error.code, 'ACCOUNT_DELETION_INPUT');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
  assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

for (const rawBody of ['{invalid', ' '.repeat(33 * 1024)]) test(`HTTP DELETE rejects ${rawBody[0] === '{' ? 'invalid JSON' : 'oversized JSON'} safely`, async t => {
  const f = await fixture(t); await seed(f); const before = f.snapshot();
  safeError(await f.request('/api/account', { method: 'DELETE', rawBody }), 400, 'ACCOUNT_DELETION_INPUT');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
});

for (const contentType of [null, 'text/plain']) test(`HTTP DELETE requires JSON content type: ${contentType}`, async t => {
  const f = await fixture(t), a = await seed(f), before = f.snapshot();
  safeError(await f.request('/api/account', { method: 'DELETE', body: intentFor(a), contentType }), 400, 'ACCOUNT_DELETION_INPUT');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
});

for (const field of ['deletionId', 'targetAccountId']) {
  const encodedName = field === 'deletionId' ? '"\\u0064eletionId"' : '"target\\u0041ccountId"';
  const duplicateCases = [
    ['literal first', intent => `${JSON.stringify(field)}:"different"`, false, false],
    ['escaped first, reversed order', () => `${encodedName}:"different"`, true, false],
    ['escaped last', intent => `${JSON.stringify(field)}:"different"`, true, true],
    ['same value', intent => `${JSON.stringify(field)}:${JSON.stringify(intent[field])}`, false, false],
    ...[null, 0, true, [], {}, { nested: 'hidden value' }].map(value => [
      `overwritten ${JSON.stringify(value)}`, () => `${encodedName}:${JSON.stringify(value)}`, false, false,
    ]),
  ];
  for (const [label, firstPair, reverse, escapeLast] of duplicateCases) test(`raw DELETE duplicate ${field}: ${label}`, async t => {
    const f = await fixture(t), a = await seed(f), intent = intentFor(a), before = f.snapshot();
    const entries = Object.entries(intent); if (reverse) entries.reverse();
    const pairs = entries.map(([key, value]) => `${escapeLast && key === field ? encodedName : JSON.stringify(key)}:${JSON.stringify(value)}`);
    const rawBody = `{${firstPair(intent)},${pairs.join(',')}}`;
    safeError(await f.request('/api/account', { method: 'DELETE', rawBody }), 400, 'ACCOUNT_DELETION_INPUT');
    assert.deepEqual(f.snapshot(), before); assert.equal(await f.history.existingAccount(SUBJECT), a);
    assert.equal(await f.store.read(journal(SUBJECT)), null); assert.deepEqual(f.calls.erased, []);
    assert.equal(f.calls.ensure + f.calls.legacy, 0);
  });
}

const unicodeString = value => '"' + [...value].map(char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '"';
for (const form of ['escaped names and values', 'reversed order and whitespace', '32 KiB boundary']) test(`raw DELETE accepts unique ${form}`, async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a);
  let rawBody = form === 'escaped names and values'
    ? `{${unicodeString('deletionId')}:${unicodeString(intent.deletionId)},${unicodeString('targetAccountId')}:${unicodeString(a)}}`
    : ` \r\n{\t"targetAccountId" : ${JSON.stringify(a)} , "deletionId" : ${JSON.stringify(intent.deletionId)} }\n`;
  if (form === '32 KiB boundary') rawBody += ' '.repeat(32 * 1024 - Buffer.byteLength(rawBody));
  assert.equal((await f.request('/api/account', { method: 'DELETE', rawBody })).status, 204);
  assert.deepEqual((await f.request(statusPath(intent))).data, { deletion: { ...intent, step: 5, status: 'complete' } });
  assert.deepEqual(f.calls.erased, [a]);
});

for (const form of ['nested value', 'string punctuation', 'non-JSON whitespace', 'non-JSON trailing line separator', 'non-JSON trailing paragraph separator', 'invalid escape', 'unterminated escaped quotes', '32 KiB plus one byte']) test(`raw DELETE rejects ${form} before journal or effects`, async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a), before = f.snapshot();
  const valid = JSON.stringify(intent);
  const rawBody = form === 'nested value' ? JSON.stringify({ ...intent, deletionId: { nested: intent.deletionId } })
    : form === 'string punctuation' ? JSON.stringify({ ...intent, deletionId: '\",\"targetAccountId\":\"acct_hidden' })
    : form === 'non-JSON whitespace' ? '\u00a0' + valid
    : form === 'non-JSON trailing line separator' ? valid + '\u2028'
    : form === 'non-JSON trailing paragraph separator' ? valid + '\u2029'
    : form === 'invalid escape' ? valid.replace('deletionId', 'deletion\\x49d')
    : form === 'unterminated escaped quotes' ? '"' + '\\"'.repeat(8_000)
    : valid + ' '.repeat(32 * 1024 + 1 - Buffer.byteLength(valid));
  safeError(await f.request('/api/account', { method: 'DELETE', rawBody }), 400, 'ACCOUNT_DELETION_INPUT');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
  assert.equal(await f.store.read(journal(SUBJECT)), null);
});

test('HTTP DELETE uses only the verified subject and rejects foreign or nonexistent targets', async t => {
  const f = await fixture(t), a = await seed(f), b = await seed(f, OTHER, 'Other B'), before = f.snapshot();
  for (const [token, targetAccountId] of [['other-token', a], ['owner-token', b], ['owner-token', 'acct_missing']]) {
    safeError(await f.request('/api/account', { method: 'DELETE', token, body: intentFor(targetAccountId) }), 409, 'ACCOUNT_DELETION_TARGET_CHANGED');
  }
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []); assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

test('HTTP complete receipts and subject-owned exact status preserve replacement B and replay without effects', async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a);
  const response = await f.request('/api/account', { method: 'DELETE', body: intent, contentType: 'application/json; charset=utf-8' });
  assert.equal(response.status, 204); assert.equal(response.text, ''); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(f.calls.verified.length, 1); assert.deepEqual(f.calls.erased, [a]);
  assert.deepEqual((await privateRows(f, a)).slice(0, 3), [null, null, null]);
  const b = await seed(f, SUBJECT, 'Replacement B'), rows = await privateRows(f, b);
  assert.notEqual(b, a);
  const fresh = await f.open({ eraser: null }), before = f.snapshot();
  assert.deepEqual((await fresh.request(statusPath(intent))).data, { deletion: { ...intent, step: 5, status: 'complete' } });
  assert.deepEqual((await fresh.request(statusPath(intent), { token: 'other-token' })).data, { deletion: null });
  assert.deepEqual((await fresh.request(CONTEXT)).data.context, { targetAccountId: b, available: true, pendingDeletions: [] });
  assert.deepEqual(f.snapshot(), before);
  assert.equal((await fresh.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
  safeError(await fresh.request('/api/account', { method: 'DELETE', body: { ...intent, targetAccountId: b } }), 409, 'ACCOUNT_DELETION_CONFLICT');
  safeError(await fresh.request(statusPath({ ...intent, targetAccountId: b })), 409, 'ACCOUNT_DELETION_CONFLICT');
  await assertB(f, b, rows); assert.deepEqual(f.calls.erased, [a]); assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

for (const replacement of [false, true]) test(`HTTP partial purge resumes A across ${replacement ? 'replacement B' : 'missing mapping'} in a fresh app`, async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a), update = f.store.update.bind(f.store); let failed = false;
  f.store.update = async (key, change) => update(key, current => {
    const next = change(current);
    if (!failed && key === rowPath('decks', a) && next === null) { failed = true; throw privateError(); }
    return next;
  });
  safeError(await f.request('/api/account', { method: 'DELETE', body: intent }), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  assert.equal(failed, true);
  assert.equal((await f.request(statusPath(intent))).data.deletion.step, 2);
  await f.history.detachDeletionTarget(SUBJECT, a);
  const b = replacement ? await seed(f, SUBJECT, 'Replacement B') : null, rows = b && await privateRows(f, b);
  if (b) assert.notEqual(b, a);
  const fresh = await f.open(), before = f.snapshot();
  const context = await fresh.request(CONTEXT);
  assert.deepEqual(context.data.context, { targetAccountId: b, available: b !== null, pendingDeletions: [{ ...intent, step: 2, status: 'pending' }] });
  assert.deepEqual(f.snapshot(), before);
  assert.equal((await fresh.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
  assert.deepEqual((await privateRows(f, a)).slice(0, 3), [null, null, null]);
  if (b) await assertB(f, b, rows); else assert.equal(await f.history.existingAccount(SUBJECT), null);
  assert.deepEqual(f.calls.erased, [a]); assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

test('HTTP retry resolves a committed unlink with lost journal acknowledgement without retargeting B', async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a), update = f.store.update.bind(f.store); let failed = false;
  f.store.update = async (key, change) => {
    const value = await update(key, change);
    if (!failed && key === journal(SUBJECT) && value.operations[intent.deletionId].step === 4) { failed = true; throw privateError(); }
    return value;
  };
  safeError(await f.request('/api/account', { method: 'DELETE', body: intent }), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  assert.equal(await f.history.existingAccount(SUBJECT), null);
  const b = await seed(f, SUBJECT, 'Replacement B'), rows = await privateRows(f, b), fresh = await f.open();
  assert.notEqual(b, a);
  assert.equal((await fresh.request(statusPath(intent))).data.deletion.step, 4);
  assert.equal((await fresh.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
  await assertB(f, b, rows); assert.deepEqual(f.calls.erased, [a]);
});

test('lost HTTP completion response reconciles in a fresh app and exact replay does not erase B', async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a), dropped = Promise.withResolvers();
  f.server.on('request', (req, res) => {
    if (req.method === 'DELETE' && req.url === '/api/account') res.end = () => { req.socket.destroy(); dropped.resolve(); return res; };
  });
  await assert.rejects(f.request('/api/account', { method: 'DELETE', body: intent })); await dropped.promise;
  const b = await seed(f, SUBJECT, 'Replacement B'), rows = await privateRows(f, b), fresh = await f.open();
  assert.notEqual(b, a);
  assert.deepEqual((await fresh.request(statusPath(intent))).data, { deletion: { ...intent, step: 5, status: 'complete' } });
  const before = f.snapshot();
  assert.equal((await fresh.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
  assert.deepEqual(f.snapshot(), before); await assertB(f, b, rows); assert.deepEqual(f.calls.erased, [a]);
});

test('same-intent HTTP admission racing completion rereads its bound A after B replaces the mapping', async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a), entered = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  const history = new AccountHistory({ store: f.store }), lookup = history.existingAccount.bind(history); let held = false;
  history.existingAccount = async (...args) => { if (!held) { held = true; entered.resolve(); await release.promise; } return lookup(...args); };
  const slow = await f.open({ history }), pending = slow.request('/api/account', { method: 'DELETE', body: intent });
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error('HTTP request ended before the admission observation'); })]);
    assert.equal((await f.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
    const b = await seed(f, SUBJECT, 'Replacement B'), rows = await privateRows(f, b);
    assert.notEqual(b, a);
    release.resolve(); assert.equal((await pending).status, 204); await assertB(f, b, rows);
    assert.deepEqual(f.calls.erased, [a]);
  } finally { release.resolve(); await pending; }
});

test('native HTTP unlink conflict and concurrent completed retry preserve B and monotonic journal state', { timeout: 20_000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers(); let armed = false, held = false;
  t.after(() => release.resolve());
  const f = await fixture(t, { native: true, databaseOptions: { beforeConditionalPut: async ({ path }) => {
    if (armed && !held && path.includes('/account-history/subjects/')) { held = true; entered.resolve(); await release.promise; }
  } } });
  const a = await seed(f), intent = intentFor(a); armed = true;
  const pending = f.request('/api/account', { method: 'DELETE', body: intent });
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error('HTTP request ended before the native unlink'); })]);
    const fresh = await f.open();
    assert.equal((await fresh.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
    const b = await seed(f, SUBJECT, 'Replacement B'), rows = await privateRows(f, b);
    assert.notEqual(b, a);
    release.resolve(); assert.equal((await pending).status, 204);
    await assertB(f, b, rows); assert.ok(f.database.conflicts > 0);
    assert.deepEqual((await fresh.request(statusPath(intent))).data, { deletion: { ...intent, step: 5, status: 'complete' } });
    assert.deepEqual(f.calls.erased, [a]);
  } finally { release.resolve(); await pending; }
});

for (const mode of ['missing', 'unknown', 'pending']) test(`HTTP ${mode} required eraser never acknowledges completion`, async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a);
  const app = await f.open({ eraser: mode === 'missing' ? null : { async eraseAccount(id) {
    await f.domain.eraseAccount(id);
    if (mode === 'pending') throw privateError();
    return { erased: true, pending: true };
  } } });
  safeError(await app.request('/api/account', { method: 'DELETE', body: intent }), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  assert.equal(await f.history.existingAccount(SUBJECT), a); assert.ok(await f.store.read(rowPath('accounts', a)));
  assert.equal((await app.request(statusPath(intent))).data.deletion.step, mode === 'missing' ? 0 : 1);
});

test('feature-disabled HTTP deletion still uses the actual configured competition privacy eraser', async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a);
  const b = await seed(f, OTHER, 'Other B'), pod = await f.domain.createPod(a, { name: 'Retained group', displayName: 'Private A' });
  const invite = await f.domain.invite(a, 'pod', pod.id);
  await f.domain.joinPod(b, invite.token, { displayName: 'Other B' });
  assert.equal((await f.request('/api/competitions/config', { token: null })).data.enabled, false);
  assert.equal((await f.request('/api/account', { method: 'DELETE', body: intent })).status, 204);
  const current = await f.domain.getPod(b, pod.id);
  assert.ok(current.members.some(row => row.name === 'Deleted member'));
  assert.equal(JSON.stringify(current).includes('Private A'), false); assert.deepEqual(f.calls.erased, [a]);
});

test('missing mapping without a journal never claims historical cleanup or creates another target', async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a);
  await f.history.detachDeletionTarget(SUBJECT, a); const before = f.snapshot();
  safeError(await f.request('/api/account', { method: 'DELETE', body: intent }), 409, 'ACCOUNT_DELETION_TARGET_CHANGED');
  assert.deepEqual((await f.request(statusPath(intent))).data, { deletion: null });
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []); assert.equal(f.calls.ensure + f.calls.legacy, 0);
});

for (const verified of [null, {}, { providerSubject: '' }, { providerSubject: 7 }]) test(`HTTP rejects malformed verified identity ${JSON.stringify(verified)} before storage`, async t => {
  const f = await fixture(t), app = await f.open({ verify: async () => verified }), before = f.snapshot();
  safeError(await app.request(CONTEXT), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  assert.deepEqual(f.snapshot(), before); assert.deepEqual(f.calls.erased, []);
});

test('HTTP auth, storage and lazy construction failures never expose dependency details', async t => {
  const f = await fixture(t), auth = await f.open({ verify: async () => { throw privateError(); } });
  safeError(await auth.request(CONTEXT), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  const stub = await f.open({ history: {} });
  assert.equal((await stub.request('/health', { token: null })).status, 200);
  assert.equal((await stub.request('/api/connections', { method: 'POST', token: null, body: {} })).status, 201);
  safeError(await stub.request(CONTEXT), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  const read = f.store.read.bind(f.store);
  f.store.read = async () => { throw privateError(); };
  safeError(await f.request(CONTEXT), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  safeError(await f.request(statusPath(intentFor('acct_unknown'))), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  f.store.read = read;
});

for (const [label, alter] of [
  ['a valid-shaped wrong-target', receipt => ({ ...receipt, targetAccountId: 'acct_wrong' })],
  ['a valid-shaped wrong-ID', receipt => ({ ...receipt, deletionId: randomUUID() })],
  ['an incomplete-step', receipt => ({ ...receipt, step: 4 })],
  ['a pending-status', receipt => ({ ...receipt, status: 'pending' })],
  ['a null', () => null], ['a missing', () => undefined],
]) test(`HTTP refuses ${label} completion receipt`, async t => {
  const f = await fixture(t), a = await seed(f), intent = intentFor(a), original = AccountDeletion.prototype.delete;
  t.after(() => { AccountDeletion.prototype.delete = original; });
  AccountDeletion.prototype.delete = async function (...args) {
    const receipt = await original.apply(this, args);
    return alter(receipt);
  };
  safeError(await f.request('/api/account', { method: 'DELETE', body: intent }), 503, 'ACCOUNT_DELETION_UNAVAILABLE');
  assert.deepEqual((await f.request(statusPath(intent))).data, { deletion: { ...intent, step: 5, status: 'complete' } });
  assert.deepEqual(f.calls.erased, [a]);
});
