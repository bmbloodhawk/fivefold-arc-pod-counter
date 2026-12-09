import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { AccountHistory } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';
import { podGroupExportRoute } from '../src/pod-group-export-http.js';

const path = '/api/account/export/pod-content';
const target = 'acct_alice';
const other = 'acct_bob';
const bodyLimit = 32 * 1024;
const entry = { id: 'message_' + '1'.repeat(64), podId: 'pod_test', kind: 'message',
  createdAt: 0, updatedAt: 1, revision: 1, content: { text: 'Retained text' } };
const pageCursor = (change = {}) => 'oe1.' + Buffer.from(JSON.stringify({
  version: 1, targetAccountId: target, bucket: 'b_00', after: null, ...change,
})).toString('base64url');
const receipt = (entries = [entry], nextCursor = null) => ({ targetAccountId: target, data: { entries, nextCursor } });
const noCall = () => assert.fail('Unexpected downstream call');
const ownPrivateHandoff = { kind: 'pod-to-player-handoff', id: 'ref_' + '1'.repeat(64), podId: 'pod_test', planId: 'plan_' + '2'.repeat(64), planRevision: 1 };
const ownPrivateConsent = { kind: 'pod-to-player-contact', id: 'ref_' + '3'.repeat(64), sourcePodId: 'pod_test', planId: 'plan_' + '2'.repeat(64), planRevision: 1, enabled: true, privateLabel: 'A friend' };

function route({ rawUrl = path, method = 'POST', headers = { 'content-type': 'application/json' },
  verifySubject = async () => 'alice', readBody = async () => ({ targetAccountId: target }),
  service = { exportPage: async () => receipt() } } = {}) {
  return podGroupExportRoute({ req: { url: rawUrl, method, headers },
    url: new URL(rawUrl, 'http://localhost'), verifySubject, readBody, service });
}

function safeError(result, status, code) {
  assert.equal(result.status, status);
  assert.deepEqual(result.headers, { 'cache-control': 'no-store' });
  assert.deepEqual(Object.keys(result.data), ['error']);
  assert.deepEqual(Object.keys(result.data.error).sort(), ['code', 'message']);
  if (code) assert.equal(result.data.error.code, code);
  assert.doesNotMatch(JSON.stringify(result.data), /PRIVATE/);
}
test('owned HTTP exports exact private request and consent metadata without widening their schemas', async () => {
  for (const entry of [ownPrivateHandoff, ownPrivateConsent, { ...ownPrivateConsent, enabled: false }]) {
    const result = await route({ service: { exportPage: async () => receipt([entry]) } });
    assert.equal(result.status, 200); assert.deepEqual(result.data, receipt([entry]));
  }
  for (const entry of [{ ...ownPrivateHandoff, planRevision: 0 }, { ...ownPrivateHandoff, planRevision: 129 },
    { ...ownPrivateHandoff, secret: 'PRIVATE_NONCE' }, { ...ownPrivateHandoff, id: 'ref_bad' },
    { ...ownPrivateConsent, sourcePodId: 'invalid' }, { ...ownPrivateConsent, enabled: 'true' },
    { ...ownPrivateConsent, privateLabel: 'x'.repeat(25) }, { ...ownPrivateConsent, privateLabel: ' A friend ' },
    { ...ownPrivateConsent, recipientAccountId: 'PRIVATE_ACCOUNT' }, { ...ownPrivateConsent, authority: 'PRIVATE_AUTHORITY' }]) {
    safeError(await route({ service: { exportPage: async () => receipt([entry]) } }), 503, 'GROUP_EXPORT_UNAVAILABLE');
  }
});

test('owned HTTP is an exact POST path with authenticated JSON and a mandatory target', async () => {
  assert.equal(await route({ rawUrl: '/api/account/export', verifySubject: noCall }), null);
  safeError(await route({ rawUrl: path + '?targetAccountId=' + target, verifySubject: noCall }), 400);
  safeError(await route({ rawUrl: '/api/account/../account/export/pod-content', verifySubject: noCall }), 400);
  safeError(await route({ method: 'GET', verifySubject: noCall }), 405);
  safeError(await route({ headers: {}, verifySubject: noCall }), 415);
  safeError(await route({ verifySubject: async () => null, readBody: noCall }), 401);
  safeError(await route({ verifySubject: async () => { throw Object.assign(new Error('PRIVATE_AUTH'), { status: 401 }); }, readBody: noCall }), 401);
  safeError(await route({ verifySubject: async () => { throw new Error('PRIVATE_AUTH'); }, readBody: noCall }), 503);
  safeError(await route({ verifySubject: null, readBody: noCall }), 503);

  const invalidInputs = [null, [], {}, { targetAccountId: null }, { targetAccountId: 'alice' },
    { targetAccountId: target, ownerId: other }, { targetAccountId: target, limit: 0 },
    { targetAccountId: target, limit: 21 }, { targetAccountId: target, limit: 1.5 },
    { targetAccountId: target, limit: null }, { targetAccountId: target, cursor: 1 },
    { targetAccountId: target, cursor: 'gr1.PRIVATE' }, { targetAccountId: target, cursor: 'Q'.repeat(1025) },
    { targetAccountId: target, cursor: pageCursor({ targetAccountId: other }) }];
  for (const input of invalidInputs) {
    safeError(await route({ readBody: async () => input, service: { exportPage: noCall } }), 400);
  }
});

test('owned HTTP forwards one captured target and page and detaches a valid empty continuation', async () => {
  const body = { targetAccountId: target, limit: 3, cursor: pageCursor() };
  const next = pageCursor({ bucket: 'b_01' }), saved = receipt([], next);
  const calls = [];
  const result = await route({ readBody: async limit => { assert.equal(limit, bodyLimit); return body; },
    service: { async exportPage(subject, account, options) {
      calls.push([subject, account, { ...options }]);
      body.targetAccountId = other;
      options.limit = 20;
      return saved;
    } } });
  assert.deepEqual(calls, [['alice', target, { limit: 3, cursor: pageCursor() }]]);
  assert.deepEqual(result, { status: 200, data: receipt([], next), headers: { 'cache-control': 'no-store' } });
  saved.data.nextCursor = 'PRIVATE_CHANGED';
  assert.equal(result.data.data.nextCursor, next);
});

test('owned HTTP accepts only a forward physical continuation after the captured position', async () => {
  const after = 'ref_01' + 'a'.repeat(62);
  const current = pageCursor({ bucket: 'b_01', after });
  const check = nextCursor => route({ readBody: async () => ({ targetAccountId: target, cursor: current }),
    service: { async exportPage(_subject, _target, options) {
      options.cursor = null;
      return receipt([], nextCursor);
    } } });
  for (const cursor of [current, pageCursor(), pageCursor({ bucket: 'b_01' }),
    pageCursor({ bucket: 'b_01', after: 'ref_01' + '9'.repeat(62) })]) {
    safeError(await check(cursor), 503);
  }
  for (const cursor of [null, pageCursor({ bucket: 'b_02' }),
    pageCursor({ bucket: 'b_01', after: 'ref_01' + 'b'.repeat(62) })]) {
    const result = await check(cursor);
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, receipt([], cursor));
  }
});

test('owned HTTP refuses malformed receipts, private shapes and out-of-bounds pages', async () => {
  const malformed = [null, { ...receipt(), targetAccountId: other }, { ...receipt(), private: 'PRIVATE' },
    { targetAccountId: target, data: { entries: [], nextCursor: null, ownerId: other } },
    receipt([entry, entry]), receipt(Array(1)), receipt([{ ...entry, ownerId: 'PRIVATE_OTHER' }]),
    receipt([{ ...entry, content: { ...entry.content, ownerId: 'PRIVATE' } }]),
    receipt([{ ...entry, content: { text: 'X'.repeat(8193) } }]),
    receipt([{ ...entry, state: 'body-unobserved' }]), receipt([{ ...entry, state: 'private' }]),
    receipt([{ ...entry, revision: 129 }]), receipt([{ ...entry, updatedAt: 8_640_000_000_000_001 }]),
    receipt([{ ...entry, kind: 'meetup' }]), receipt([], 1), receipt([], 'gr1.PRIVATE'),
    receipt([], pageCursor({ targetAccountId: other })), receipt([], pageCursor({ extra: 'PRIVATE' })),
    receipt([], pageCursor({ bucket: 'b_01', after: 'ref_' + '0'.repeat(64) }))];
  for (const value of malformed) {
    safeError(await route({ readBody: async () => ({ targetAccountId: target, limit: 1 }),
      service: { exportPage: async () => value } }), 503);
  }
  safeError(await route({ readBody: async () => ({ targetAccountId: target, limit: 1 }),
    service: { exportPage: async (_subject, _target, options) => {
      options.limit = 20;
      return receipt([entry, { ...entry, id: 'message_' + '2'.repeat(64) }]);
    } } }), 503);
});

test('owned HTTP maps source errors without exposing messages, snapshots or bogus status', async () => {
  for (const [failure, status, code] of [
    [Object.assign(new Error('PRIVATE'), { code: 'ACCOUNT_TARGET_CHANGED', status: 200, snapshot: 'PRIVATE' }), 409, 'ACCOUNT_TARGET_CHANGED'],
    [Object.assign(new Error('PRIVATE'), { code: 'GROUP_REGISTRY_CLOSED' }), 409, 'GROUP_REGISTRY_CLOSED'],
    [Object.assign(new Error('PRIVATE'), { code: 'GROUP_CONTENT_UNAVAILABLE' }), 404, 'GROUP_CONTENT_UNAVAILABLE'],
    [{ get code() { throw new Error('PRIVATE'); } }, 503], [{ code: 'toString', status: 418 }, 503], [null, 503],
  ]) {
    safeError(await route({ service: { exportPage: async () => { throw failure; } } }), status, code);
  }
});

async function loopback(t, config) {
  const server = createServer(async (req, res) => {
    try {
      const result = await podGroupExportRoute({ req, url: new URL(req.url, 'http://127.0.0.1'), ...config,
        readBody: async limit => {
          const chunks = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > limit) throw Object.assign(new Error('PRIVATE_SIZE'), { code: 'BODY_TOO_LARGE', status: 413 });
            chunks.push(chunk);
          }
          if (!size) return {};
          try { return JSON.parse(Buffer.concat(chunks)); }
          catch { throw Object.assign(new Error('PRIVATE_JSON'), { code: 'INVALID_JSON', status: 400 }); }
        } });
      res.writeHead(result.status, { 'content-type': 'application/json', ...result.headers });
      res.end(JSON.stringify(result.data));
    } catch {
      res.writeHead(599);
      res.end('{}');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return (chunks, subject = 'alice', headers = {}) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: server.address().port, path, method: 'POST',
      headers: { authorization: 'Bearer ' + subject, 'content-type': 'application/json', ...headers } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => { try { resolve({ status: res.statusCode, headers: { 'cache-control': res.headers['cache-control'] }, data: JSON.parse(text) }); }
        catch (error) { reject(error); } });
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('owned HTTP applies the shared-reader byte contract to real chunked JSON', async t => {
  let calls = 0;
  const post = await loopback(t, { verifySubject: async () => 'alice', service: { exportPage: async () => { calls++; return receipt([]); } } });
  const value = JSON.stringify({ targetAccountId: target });
  const spaces = ' '.repeat(bodyLimit - Buffer.byteLength(value));
  assert.equal((await post([value, spaces])).status, 200);
  safeError(await post([value, spaces, ' ']), 413);
  safeError(await post([value, spaces, ' '], 'alice', { 'content-length': String(bodyLimit + 1) }), 413);
  safeError(await post(['{']), 400);
  safeError(await post([]), 400);
  assert.equal(calls, 1);
});

test('owned HTTP exports published, staged and body-unobserved own rows after leaving a Pod, with one physical continuation per request', async t => {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture' });
  store.accessToken = async () => 'local-fixture-only';
  let accountNumber = 0;
  const history = new AccountHistory({ store, createId: () => 'pod_export_' + ++accountNumber });
  const alice = await history.ensureAccount('alice'), bob = await history.ensureAccount('bob');
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  let competitionNumber = 0;
  const competitions = new Competitions({ store, createId: () => 'test_export_' + ++competitionNumber });
  const pod = await competitions.createPod(bob, { name: 'Export Pod', displayName: 'Bob' });
  const invite = await competitions.invite(bob, 'pod', pod.id);
  await competitions.joinPod(alice, invite.token, { displayName: 'Alice' });

  const scopes = [];
  for (let i = 0; scopes.length < 3; i++) {
    const scope = { podId: pod.id, ownerId: alice, createRequestId: 'export_request_' + i, kind: 'message' };
    const hash = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    if (hash.startsWith('00')) scopes.push({ scope, hash });
  }
  scopes.sort((a, b) => a.hash.localeCompare(b.hash));
  const [published, staged, registered] = scopes.map(({ scope }) => scope);
  const publishedRow = await registry.stage(published, { text: 'Published text' });
  await registry.publish(published, publishedRow.revision);
  const stagedRow = await registry.stage(staged, { text: 'Staged text' });
  await registry.register(registered);
  const foreignScope = { ...published, ownerId: bob };
  const foreign = await registry.stage(foreignScope, { text: 'PRIVATE_OTHER_AUTHOR' });
  await registry.publish(foreignScope, foreign.revision);
  await competitions.podMemberAction(alice, pod.id, { action: 'leave' });

  const service = new PodGroupOwnedExportService({ accountHistory: history, registry });
  const verifySubject = async req => /^Bearer (alice|bob|stranger)$/.exec(req.headers.authorization)?.[1];
  const post = await loopback(t, { service, verifySubject });
  const read = (subject, id, options) => post([JSON.stringify({ targetAccountId: id, ...options })], subject);
  const start = db.calls.length;
  const first = await read('alice', alice, { limit: 1 });
  assert.equal(first.status, 200); assert.equal(first.headers['cache-control'], 'no-store');
  assert.deepEqual(first.data, { targetAccountId: alice, data: { entries: [{
    id: publishedRow.id, podId: pod.id, kind: 'message', createdAt: 1000, updatedAt: 1000, revision: 1,
    content: { text: 'Published text' },
  }], nextCursor: first.data.data.nextCursor } });
  assert.match(first.data.data.nextCursor, /^oe1\./);
  assert.equal(db.calls.slice(start).filter(call => call.path.endsWith('/refs.json')).length, 1);
  const second = await read('alice', alice, { limit: 1, cursor: first.data.data.nextCursor });
  assert.equal(second.status, 200);
  assert.deepEqual(second.data.data.entries, [{ ...first.data.data.entries[0], id: stagedRow.id,
    state: 'staged', content: { text: 'Staged text' } }]);
  assert.match(second.data.data.nextCursor, /^oe1\./);
  const third = await read('alice', alice, { limit: 1, cursor: second.data.data.nextCursor });
  assert.equal(third.status, 200);
  assert.deepEqual(third.data.data, { entries: [{ id: 'message_' + scopes[2].hash, podId: pod.id,
    kind: 'message', state: 'body-unobserved' }], nextCursor: null });
  for (const result of [first, second, third]) assert.doesNotMatch(JSON.stringify(result.data), /PRIVATE_OTHER_AUTHOR/);
  safeError(await read('bob', alice, {}), 409, 'ACCOUNT_TARGET_CHANGED');
  safeError(await read('alice', bob, {}), 409, 'ACCOUNT_TARGET_CHANGED');
  safeError(await read('stranger', alice, {}), 409, 'ACCOUNT_TARGET_CHANGED');
  assert.equal(await history.existingAccount('stranger'), null);
  assert.ok(!db.calls.slice(start).some(call => call.method !== 'GET'), 'Export should only read storage');

  await history.deleteAccount('alice');
  const replacement = await history.ensureAccount('alice');
  assert.notEqual(alice, replacement);
  safeError(await read('alice', alice, { limit: 1, cursor: first.data.data.nextCursor }), 409, 'ACCOUNT_TARGET_CHANGED');
  const current = await read('alice', replacement, {});
  assert.equal(current.status, 200);
  assert.deepEqual(current.data, { targetAccountId: replacement, data: { entries: [], nextCursor: null } });
});
