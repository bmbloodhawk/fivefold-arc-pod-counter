import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer, request as httpRequest } from 'node:http';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { podGroupRoute, wantsPodSnapshot } from '../src/pod-group-http.js';

const prefix = podId => `/api/competitions/pods/${podId}/conversation`;
const noCall = () => assert.fail('An early HTTP denial reached a dependency.');
const safeError = result => {
  assert.deepEqual(Object.keys(result.data), ['error']);
  assert.deepEqual(Object.keys(result.data.error).sort(), ['code', 'message']);
  assert.equal(typeof result.data.error.code, 'string'); assert.equal(typeof result.data.error.message, 'string');
  assert.ok(!JSON.stringify(result.data).includes('PRIVATE'));
};

test('conversation HTTP leaves unrelated paths unclaimed without dependency work', async () => {
  assert.equal(await podGroupRoute({ req: { method: 'POST' }, url: new URL('http://fixture/api/account/history'),
    enabled: false, verifySubject: noCall, readBody: noCall, admit: noCall, service: null }), null);
});

test('Discussions only includes a valid following page on a negotiated one-slot opening', async () => {
  const podId = 'pod_test';
  const marker = letter => ({ id: 'message_' + letter.repeat(64), kind: 'message', removed: true });
  const at = letter => 'pd1.' + Buffer.from(JSON.stringify({ podId, direction: 'desc',
    key: 'i_0000000000001000_' + marker(letter).id })).toString('base64url');
  const run = (following, limit = 1, hint = '1') => {
    const req = { method: 'POST', url: '/api/competitions/pods/pod_test/discussions/open',
      headers: { 'content-type': 'application/json', 'x-pod-first-readable': hint } };
    return podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true,
      verifySubject: async () => 'alice', readBody: async () => ({ limit }), admit: async () => true,
      service: { openDiscussions: async () => ({ targetAccountId: 'acct_alice',
        data: { podId, entries: [marker('d')], nextCursor: at('d'), following } }) } });
  };
  const valid = { entries: [marker('c')], nextCursor: at('c') };
  assert.equal((await run(valid)).status, 200);
  assert.equal((await run(valid, 1, '0')).status, 503);
  assert.equal((await run(valid, 2)).status, 503);
  for (const invalid of [
    { entries: [marker('d')], nextCursor: null }, { entries: [], nextCursor: at('d') },
    { entries: [], nextCursor: at('e') }, { entries: [], nextCursor: undefined },
    { entries: [marker('c')], nextCursor: null, internal: true },
    { entries: ['a', 'b', 'c', 'f'].map(marker), nextCursor: null },
  ]) assert.equal((await run(invalid)).status, 503);
});

test('Discussions route requires both capabilities and alone accepts mixed root pages', async () => {
  const podId = 'pod_test', id = 'message_' + 'a'.repeat(64);
  const entry = { id, kind: 'message', isMine: false, createdAt: 1000, updatedAt: 1000, revision: 1,
    content: { text: 'Historical message' }, author: { label: 'Alice' }, actions: { edit: false, cancel: false, remove: false } };
  const req = { method: 'POST', url: '/api/competitions/pods/pod_test/discussions/open', headers: { 'content-type': 'application/json' } };
  const options = { req, url: new URL('http://fixture' + req.url), enabled: true, feedEnabled: true,
    verifySubject: async () => 'alice', readBody: async () => ({ limit: 1 }), admit: async () => true,
    service: { openDiscussions: async () => ({ targetAccountId: 'acct_alice', data: { podId, entries: [entry], nextCursor: null } }) } };
  const opened = await podGroupRoute(options); assert.equal(opened.status, 200); assert.deepEqual(opened.data.data.entries, [entry]);
  assert.equal((await podGroupRoute({ ...options, enabled: false })).status, 404);
  assert.equal((await podGroupRoute({ ...options, feedEnabled: false })).status, 404);
});

test('Feed legacy parent reply routes also require the Conversation capability before service work', async () => {
  for (const prefix of ['message', 'plan']) {
    const path = '/api/competitions/pods/pod_test/feed/posts/' + prefix + '_' + 'a'.repeat(64) + '/comments/history';
    const result = await podGroupRoute({ req: { method: 'POST', url: path, headers: { 'content-type': 'application/json' } }, url: new URL('http://fixture' + path),
      enabled: false, feedEnabled: true, verifySubject: noCall, readBody: noCall, admit: noCall, service: { comments: noCall } });
    assert.equal(result.status, 404);
  }
});

test('conversation HTTP disabled requests return no-store unavailable before auth body rate or service work', async () => {
  for (const enabled of [false, undefined, null, 'true', 1]) {
    const result = await podGroupRoute({ req: { method: 'POST', headers: { 'content-type': 'application/json' } },
      url: new URL('http://fixture' + prefix('pod_test') + '/open'), enabled,
      verifySubject: noCall, readBody: noCall, admit: noCall, service: null });
    assert.equal(result.status, 404); assert.deepEqual(result.headers, { 'cache-control': 'no-store' }); safeError(result);
  }
});

test('normal Pod handoff and synthetic raw contact creation have separate early denial gates', async () => {
  const handoff = ['request', 'review-request', 'approve-request', 'revoke-request', 'review-approval', 'send-approved'];
  const service = new Proxy({}, { get: noCall });
  for (const [actions, flags] of [[handoff, { playerToPodFactoryEnabled: true }], [['contact', 'create'], { playerToPodHandoffEnabled: true }]]) {
    for (const action of actions) {
      const url = prefix('pod_test') + '/player-to-pod-challenges/' + action;
      const result = await podGroupRoute({ req: { method: 'POST', url, headers: { 'content-type': 'application/json' } },
        url: new URL('http://fixture' + url), enabled: true, feedEnabled: true, friendlyChallenges: service, playerToPodChallenges: service,
        ...flags, verifySubject: noCall, readBody: noCall, admit: noCall, service });
      assert.equal(result.status, 404); safeError(result);
    }
  }
});

test('represented preflight denies before dependencies without its normal capability', async () => {
  for (const [direction, enabled] of [['pod-to-pod', false], ['pod-to-pod', undefined], ['player-to-pod', true]]) {
    const url = prefix('pod_test') + '/' + direction + '-challenges/preflight';
    const result = await podGroupRoute({ req: { method: 'POST', url, headers: { 'content-type': 'application/json' } },
      url: new URL('http://fixture' + url), enabled: true, feedEnabled: true, podToPodHandoffEnabled: enabled,
      podToPodChallenges: new Proxy({}, { get: noCall }), playerToPodChallenges: new Proxy({}, { get: noCall }),
      playerToPodHandoffEnabled: true, verifySubject: noCall, readBody: noCall, admit: noCall });
    assert.equal(result.status, 404); safeError(result);
  }
});
// The disposable adapter retains the real domain/account implementations and
// models the existing bounded page/conditional-callback contract only.
class HttpMemoryStore extends MemoryAccountHistoryStore {
  async read(path) { return structuredClone(await super.read(path)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null); change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    let rows;
    if (path.endsWith('/refs.json')) rows = Object.entries(this.values.get(path.slice(0, -10) + '.json')?.refs || {});
    else { const start = path.slice(0, -5) + '/'; rows = [...this.values].filter(([key, value]) => key.startsWith(start) && value !== null).map(([key, value]) => [key.slice(start.length, -5), value]); }
    const sign = direction === 'asc' ? 1 : -1;
    rows = rows.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0)).filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const meeting = (title = 'Friday Commander') => ({ title, startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled' });
const messageBody = (targetAccountId, createRequestId = 'http_message_01', text = 'Hello Pod') => ({ targetAccountId, kind: 'message', createRequestId, content: { text } });
const httpSnapshot = f => structuredClone([...f.store.values]);
const deferredHttp = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function noStore(result) { assert.equal(result.response.headers.get('cache-control'), 'no-store'); }
async function readHttpJson(req, limit = 32 * 1024) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length;
    if (size > limit) throw Object.assign(new Error('PRIVATE_TOO_LARGE'), { status: 413, code: 'BODY_TOO_LARGE' }); chunks.push(chunk); }
  if (size === 0) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('PRIVATE_INVALID_JSON'), { status: 400, code: 'INVALID_JSON' }); }
}
async function httpFixture(t) {
  const store = new HttpMemoryStore(); let accountSequence = 0, podSequence = 0;
  const accountHistory = new AccountHistory({ store, createId: () => `http_account${++accountSequence}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'stranger']) accounts[subject] = await accountHistory.ensureAccount(subject);
  const competitions = new Competitions({ store, createId: () => `http_pod${++podSequence}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'HTTP Friday Pod', displayName: 'Alice' }), invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject === 'bob' ? 'Bob' : 'Carol' });
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), service = new PodGroupService({ accountHistory, competitions, registry });
  const events = { verify: [], body: [], admit: [], service: [], escaped: [] };
  for (const name of ['open', 'history', 'create', 'reviseOwnById', 'cancelOwnById', 'remove']) {
    const original = service[name].bind(service); service[name] = async (...args) => { events.service.push({ name, args: structuredClone(args) }); return original(...args); };
  }
  const config = { enabled: true, service,
    verifySubject: async req => { events.verify.push(req); const subject = /^Bearer ([a-z]+)$/.exec(req.headers.authorization || '')?.[1]; return Object.hasOwn(accounts, subject) ? subject : undefined; },
    admit: async context => { events.admit.push(context); return true; } };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      const readBody = Object.hasOwn(config, 'readBody') ? config.readBody : async limit => { events.body.push(limit); return readHttpJson(req, limit); };
      const result = await podGroupRoute({ req, url, ...config, readBody });
      if (result === null) { res.writeHead(418, { 'content-type': 'application/json' }); res.end('{"unrelated":true}'); return; }
      res.writeHead(result.status, { 'content-type': 'application/json', ...result.headers }); res.end(JSON.stringify(result.data));
    } catch (error) { events.escaped.push(error); res.writeHead(599, { 'content-type': 'application/json' }); res.end('{"escaped":true}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const request = async (path, { method = 'POST', token = 'alice', body, rawBody, headers = {} } = {}) => {
    const payload = rawBody === undefined ? body === undefined ? undefined : JSON.stringify(body) : rawBody;
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, { method,
      headers: { ...(token === null ? {} : { authorization: 'Bearer ' + token }), ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(payload === undefined ? {} : { body: payload }) });
    const text = await response.text(); return { response, status: response.status, text, data: text ? JSON.parse(text) : null };
  };
  const base = prefix(pod.id);
  return { origin: 'http://127.0.0.1:' + server.address().port, store, accountHistory, accounts, competitions, pod, invite, registry, service, config, events, request, base,
    open: (subject = 'alice', body = {}) => request(base + '/open', { token: subject, body }),
    history: (subject = 'alice', extra = {}) => request(base + '/history', { token: subject, body: { targetAccountId: accounts[subject], ...extra } }),
    create: (subject = 'bob', requestId = 'http_message_01', text = 'Hello Pod') => request(base + '/entries', { token: subject, body: messageBody(accounts[subject], requestId, text) }) };
}

test('conversation HTTP real loopback flow opens creates reads edits cancels and removes canonical contributions', async t => {
  const f = await httpFixture(t), opened = await f.open('bob'); assert.equal(opened.status, 200); noStore(opened);
  assert.deepEqual(opened.data, { targetAccountId: f.accounts.bob, data: { podId: f.pod.id, entries: [], nextCursor: null } });
  const message = await f.create('bob'), plan = await f.request(f.base + '/entries', { token: 'bob', body: { targetAccountId: f.accounts.bob, kind: 'meetup', createRequestId: 'http_meetup_01', content: meeting() } });
  assert.equal(message.status, 201); assert.equal(plan.status, 201); noStore(message); noStore(plan);
  const id = plan.data.data.entry.id; assert.match(id, /^plan_[a-f0-9]{64}$/);
  const page = await f.history('alice'); assert.equal(page.status, 200); noStore(page); assert.equal(page.data.targetAccountId, f.accounts.alice);
  assert.equal(page.data.data.entries.length, 2); assert.deepEqual(page.data.data.entries.find(row => row.id === id).author, { label: 'Bob' });
  assert.deepEqual(page.data.data.entries.find(row => row.id === id).actions, { edit: false, cancel: false, remove: true });
  const edited = await f.request(f.base + '/entries/' + id, { method: 'PATCH', token: 'bob', body: { targetAccountId: f.accounts.bob, requestId: 'http_plan_edit', expectedRevision: 1, content: meeting('Saturday Commander') } });
  assert.equal(edited.status, 200); assert.equal(edited.data.data.entry.id, id); assert.equal(edited.data.data.entry.revision, 2);
  const cancelled = await f.request(f.base + '/entries/' + id + '/cancel', { token: 'bob', body: { targetAccountId: f.accounts.bob, requestId: 'http_plan_cancel', expectedRevision: 2 } });
  assert.equal(cancelled.status, 200); assert.equal(cancelled.data.data.entry.id, id); assert.equal(cancelled.data.data.entry.revision, 3);
  assert.deepEqual(cancelled.data.data.entry.content, { ...meeting('Saturday Commander'), status: 'cancelled' });
  const removed = await f.request(f.base + '/entries/' + id, { method: 'DELETE', body: { targetAccountId: f.accounts.alice } });
  assert.equal(removed.status, 200); noStore(removed); assert.deepEqual(removed.data, { targetAccountId: f.accounts.alice, data: { podId: f.pod.id, id, removed: true } });
  const ownRemoved = await f.request(f.base + '/entries/' + message.data.data.entry.id, { method: 'DELETE', token: 'bob', body: { targetAccountId: f.accounts.bob } });
  assert.equal(ownRemoved.status, 200); assert.deepEqual((await f.history('bob')).data.data.entries, []);
  assert.ok(f.events.body.length > 0 && f.events.body.every(limit => limit === 32768));
  assert.deepEqual(f.events.admit.map(context => context.operation), ['open', 'create', 'create', 'history', 'edit', 'cancel', 'remove', 'remove', 'history']);
  for (const context of f.events.admit) { assert.deepEqual(Object.keys(context).sort(), ['operation', 'podId', 'req', 'subject']); assert.equal(context.podId, f.pod.id); assert.ok(f.events.verify.includes(context.req)); }
  assert.equal(new Set(f.events.verify).size, f.events.verify.length); assert.deepEqual(f.events.escaped, []);
});
for (const decision of [false, null, undefined, '']) {
  test(`conversation HTTP rejects ${String(decision)} verifier results without body rate or service access`, async t => {
    const f = await httpFixture(t); f.config.verifySubject = async () => decision;
    const before = httpSnapshot(f), result = await f.open(); assert.equal(result.status, 401); noStore(result); safeError(result);
    assert.deepEqual(f.events.body, []); assert.deepEqual(f.events.admit, []); assert.deepEqual(f.events.service, []); assert.deepEqual(httpSnapshot(f), before);
  });
}

test('conversation HTTP verifier failures and missing required dependencies rebuild safe unavailable errors', async t => {
  const f = await httpFixture(t), defaults = { ...f.config };
  for (const failure of [new Error('PRIVATE_VERIFIER'), false, undefined]) {
    f.config.verifySubject = async () => { throw failure; }; const result = await f.open(); assert.equal(result.status, 503); noStore(result); safeError(result);
  }
  for (const field of ['verifySubject', 'admit', 'service', 'readBody']) {
    Object.assign(f.config, defaults); delete f.config.readBody; f.config[field] = undefined;
    const result = await f.open(); assert.equal(result.status, 503, `${field} dependency absence was accepted.`); noStore(result); safeError(result);
  }
  Object.assign(f.config, defaults); delete f.config.readBody;
  f.config.verifySubject = async () => { throw Object.assign(new Error('PRIVATE_SIGN_IN'), { status: 401, code: 'SIGN_IN_REQUIRED' }); };
  const unauthenticated = await f.open(); assert.equal(unauthenticated.status, 401); safeError(unauthenticated);
  assert.deepEqual(f.events.service, []);
});

for (const decision of [false, undefined, null, 0, 'true', { pending: true }]) {
  test(`conversation HTTP admission ${JSON.stringify(decision)} never dispatches the source`, async t => {
    const f = await httpFixture(t); f.config.admit = async () => decision;
    const before = httpSnapshot(f), result = await f.create(); assert.equal(result.status, decision === false ? 429 : 503); noStore(result); safeError(result);
    assert.deepEqual(f.events.body, []); assert.deepEqual(f.events.service, []); assert.deepEqual(httpSnapshot(f), before);
  });
}

test('conversation HTTP admission failures retain no-store safe errors before body or source work', async t => {
  const f = await httpFixture(t); for (const failure of [new Error('PRIVATE_RATE'), false, undefined]) {
    f.config.admit = async () => { throw failure; }; const result = await f.create(); assert.equal(result.status, 503); noStore(result); safeError(result);
  }
  assert.deepEqual(f.events.body, []); assert.deepEqual(f.events.service, []);
});

test('conversation HTTP strict routes reject query encoded target unknown endpoint and unsupported methods', async t => {
  const f = await httpFixture(t), cases = [
    [f.base + '/open?capture=true', 'POST', 400], [f.base + '/history?cursor=PRIVATE', 'POST', 400],
    [f.base.replace(f.pod.id, '%70' + f.pod.id.slice(1)) + '/open', 'POST', 400],
    [f.base + '/%6fpen', 'POST', 400], [f.base + '/missing', 'POST', 404],
    [f.base + '/open', 'GET', 405], [f.base + '/entries', 'GET', 405],
    [f.base + '/entries/message_bad', 'DELETE', 400],
  ];
  for (const [path, method, status] of cases) {
    const result = await f.request(path, { method, ...(method === 'GET' ? {} : { body: {} }) }); assert.equal(result.status, status, path); noStore(result); safeError(result);
  }
  assert.deepEqual(f.events.service, []);
});

test('conversation HTTP accepts JSON UTF-8 and rejects unsupported media malformed JSON arrays and empty framing', async t => {
  const f = await httpFixture(t);
  const valid = await f.request(f.base + '/open', { body: {}, headers: { 'content-type': 'application/json; charset=utf-8' } }); assert.equal(valid.status, 200);
  const calls = f.events.service.length;
  for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'application/json; charset=iso-8859-1']) {
    const result = await f.request(f.base + '/open', { rawBody: '{}', headers: { 'content-type': contentType } }); assert.equal(result.status, 415); noStore(result); safeError(result);
  }
  for (const rawBody of ['{invalid', 'null', '[]', 'false', '"PRIVATE"', '']) {
    const result = await f.request(f.base + '/open', { rawBody }); assert.equal(result.status, 400, JSON.stringify(rawBody)); noStore(result); safeError(result);
  }
  assert.equal(f.events.service.length, calls);
});

test('conversation HTTP enforces the declared 32KiB UTF-8 byte limit before the reader', async t => {
  const f = await httpFixture(t), rawBody = JSON.stringify({ text: 'é'.repeat(17000) });
  assert.ok(rawBody.length < 32768 && Buffer.byteLength(rawBody, 'utf8') > 32768);
  const result = await f.request(f.base + '/open', { rawBody }); assert.equal(result.status, 413); noStore(result); safeError(result);
  assert.deepEqual(f.events.body, []); assert.deepEqual(f.events.service, []);
});

test('conversation HTTP reader errors preserve known parse or size status and mask private or falsy dependency errors', async t => {
  const f = await httpFixture(t);
  for (const [failure, status] of [[Object.assign(new Error('PRIVATE_JSON'), { status: 400, code: 'INVALID_JSON' }), 400],
    [Object.assign(new Error('PRIVATE_SIZE'), { status: 413, code: 'BODY_TOO_LARGE' }), 413], [new Error('PRIVATE_READER'), 503], [false, 503], [undefined, 503]]) {
    f.config.readBody = async limit => { assert.equal(limit, 32768); throw failure; };
    const result = await f.open(); assert.equal(result.status, status); noStore(result); safeError(result);
  }
  assert.deepEqual(f.events.service, []);
});
test('conversation HTTP exact operation DTOs reject owner Pod subject role retries and revision extras before source dispatch', async t => {
  const f = await httpFixture(t), id = 'plan_' + '1'.repeat(64), target = f.accounts.bob;
  const operations = [
    { path: '/open', method: 'POST', body: {}, extras: [{ targetAccountId: target }, { cursor: null }, { direction: 'asc' }] },
    { path: '/history', method: 'POST', body: { targetAccountId: target }, extras: [{ kind: 'message' }, { createRequestId: 'PRIVATE_CREATE' }] },
    { path: '/entries', method: 'POST', body: messageBody(target), extras: [{ id }, { requestId: 'PRIVATE_RETRY' }, { expectedRevision: 1 }] },
    { path: '/entries/' + id, method: 'PATCH', body: { targetAccountId: target, requestId: 'http_edit_input', expectedRevision: 1, content: meeting() }, extras: [{ kind: 'meetup' }, { createRequestId: 'PRIVATE_CREATE' }] },
    { path: '/entries/' + id + '/cancel', method: 'POST', body: { targetAccountId: target, requestId: 'http_cancel_input', expectedRevision: 1 }, extras: [{ content: meeting() }, { kind: 'meetup' }] },
    { path: '/entries/' + id, method: 'DELETE', body: { targetAccountId: target }, extras: [{ expectedRevision: 1 }, { requestId: 'PRIVATE_RETRY' }, { content: { text: 'PRIVATE_BODY' } }] },
  ];
  const before = httpSnapshot(f);
  for (const operation of operations) for (const extra of [...operation.extras, { podId: f.pod.id }, { ownerId: target }, { providerSubject: 'alice' }, { role: 'admin' }, { capture: true }]) {
    const result = await f.request(f.base + operation.path, { method: operation.method, token: 'bob', body: { ...operation.body, ...extra } });
    assert.equal(result.status, 400, operation.path + ' ' + Object.keys(extra)); noStore(result); safeError(result);
  }
  assert.deepEqual(f.events.service, []); assert.deepEqual(httpSnapshot(f), before);
});

test('conversation HTTP validates mandatory target page bounds cursor binding and content without mutation', async t => {
  const f = await httpFixture(t), targetAccountId = f.accounts.bob, before = httpSnapshot(f), badHistory = [
    {}, { targetAccountId: null }, { targetAccountId: 'PRIVATE' }, { targetAccountId, limit: 0 }, { targetAccountId, limit: 21 },
    { targetAccountId, direction: 'sideways' }, { targetAccountId, cursor: 'PRIVATE_CURSOR' }, { targetAccountId, cursor: '' },
  ];
  for (const body of badHistory) { const result = await f.request(f.base + '/history', { token: 'bob', body }); assert.equal(result.status, 400); noStore(result); safeError(result); }
  for (const body of [messageBody(targetAccountId, 'short'), { ...messageBody(targetAccountId), content: { text: 'x'.repeat(8193) } },
    { ...messageBody(targetAccountId), content: { text: '' } }, { ...messageBody(targetAccountId), kind: 'post' }]) {
    const result = await f.request(f.base + '/entries', { token: 'bob', body }); assert.equal(result.status, 400); safeError(result);
  }
  assert.deepEqual(httpSnapshot(f), before);
  await f.create('bob', 'http_cursor_01'); await f.create('bob', 'http_cursor_02');
  const first = await f.history('bob', { limit: 1, direction: 'asc' }); assert.equal(first.status, 200); assert.ok(first.data.data.nextCursor);
  const otherPod = await f.competitions.createPod(f.accounts.bob, { name: 'Cursor other Pod', displayName: 'Bob' });
  const wrong = await f.request(prefix(otherPod.id) + '/history', { token: 'bob', body: { targetAccountId, limit: 1, cursor: first.data.data.nextCursor } });
  assert.equal(wrong.status, 400); safeError(wrong);
  const next = await f.history('bob', { limit: 1, direction: 'asc', cursor: first.data.data.nextCursor }); assert.equal(next.status, 200);
  assert.notEqual(next.data.data.entries[0].id, first.data.data.entries[0].id);
});

test('conversation HTTP uses verified subject and frozen account without creating or retargeting a profile', async t => {
  const f = await httpFixture(t), oldTarget = f.accounts.bob, created = await f.create('bob', 'http_target_owned'); assert.equal(created.status, 201);
  const spoofed = await f.request(f.base + '/history', { token: 'bob', body: { targetAccountId: f.accounts.alice } });
  assert.equal(spoofed.status, 409); assert.equal(spoofed.data.error.code, 'ACCOUNT_TARGET_CHANGED'); safeError(spoofed);
  await f.accountHistory.deleteAccount('bob'); const replacement = await f.accountHistory.ensureAccount('bob'); assert.notEqual(replacement, oldTarget);
  f.accountHistory.ensureAccount = noCall; const before = httpSnapshot(f);
  for (const [path, method, body] of [[f.base + '/history', 'POST', { targetAccountId: oldTarget }], [f.base + '/entries', 'POST', messageBody(oldTarget, 'http_stale_write')],
    [f.base + '/entries/' + created.data.data.entry.id, 'DELETE', { targetAccountId: oldTarget }]]) {
    const result = await f.request(path, { method, token: 'bob', body }); assert.equal(result.status, 409); assert.equal(result.data.error.code, 'ACCOUNT_TARGET_CHANGED'); noStore(result); safeError(result);
  }
  const freshOpen = await f.open('bob'); assert.equal(freshOpen.status, 403); safeError(freshOpen); assert.deepEqual(httpSnapshot(f), before);
});

test('conversation HTTP current roles deny guest former ordinary and foreign-Pod access without changing contributions', async t => {
  const f = await httpFixture(t), message = await f.create('bob', 'http_role_message'), plan = await f.request(f.base + '/entries', { token: 'bob', body: { targetAccountId: f.accounts.bob, kind: 'meetup', createRequestId: 'http_role_plan', content: meeting() } });
  const id = plan.data.data.entry.id, before = httpSnapshot(f);
  for (const token of [null, 'invalid']) { const result = await f.request(f.base + '/open', { token, body: {}, headers: { 'x-event-token': 'PRIVATE_GUEST', 'x-event-viewer-token': 'PRIVATE_VIEWER' } }); assert.equal(result.status, 401); safeError(result); }
  const stranger = await f.history('stranger'); assert.equal(stranger.status, 403); safeError(stranger);
  const ordinary = await f.request(f.base + '/entries/' + message.data.data.entry.id, { method: 'DELETE', token: 'carol', body: { targetAccountId: f.accounts.carol } }); assert.equal(ordinary.status, 403); safeError(ordinary);
  for (const [suffix, method, body] of [['', 'PATCH', { targetAccountId: f.accounts.alice, requestId: 'http_admin_edit', expectedRevision: 1, content: meeting('PRIVATE_ADMIN_EDIT') }],
    ['/cancel', 'POST', { targetAccountId: f.accounts.alice, requestId: 'http_admin_cancel', expectedRevision: 1 }]]) {
    const result = await f.request(f.base + '/entries/' + id + suffix, { method, body }); assert.equal(result.status, 404); safeError(result);
  }
  assert.deepEqual(httpSnapshot(f), before);
  const otherPod = await f.competitions.createPod(f.accounts.alice, { name: 'Independent Pod', displayName: 'Alice' });
  const wrong = await f.request(prefix(otherPod.id) + '/entries/' + id, { method: 'DELETE', body: { targetAccountId: f.accounts.alice } }); assert.equal(wrong.status, 404); safeError(wrong);
  await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' });
  const former = await f.history('bob'); assert.equal(former.status, 403); safeError(former);
  const retained = await f.history('alice'); assert.equal(retained.data.data.entries.length, 2);
});

test('conversation HTTP exact create and edit retries retain caller IDs and revisions after unknown committed outcomes', async t => {
  const f = await httpFixture(t), create = f.service.create.bind(f.service); let loseCreate = true;
  f.service.create = async (...args) => { const result = await create(...args); if (loseCreate) { loseCreate = false; throw new Error('PRIVATE_LOST_CREATE'); } return result; };
  const first = await f.create('bob', 'http_exact_create', 'Original uncertain message'); assert.equal(first.status, 503); safeError(first);
  const recovered = await f.create('bob', 'http_exact_create', 'Original uncertain message'); assert.equal(recovered.status, 201); assert.equal(recovered.data.data.entry.revision, 1);
  const id = recovered.data.data.entry.id, revise = f.service.reviseOwnById.bind(f.service); let loseEdit = true;
  f.service.reviseOwnById = async (...args) => { const result = await revise(...args); if (loseEdit) { loseEdit = false; throw undefined; } return result; };
  const edit = { targetAccountId: f.accounts.bob, requestId: 'http_exact_edit', expectedRevision: 1, content: { text: 'Exact uncertain correction' } };
  const uncertain = await f.request(f.base + '/entries/' + id, { method: 'PATCH', token: 'bob', body: edit }); assert.equal(uncertain.status, 503); safeError(uncertain);
  const retry = await f.request(f.base + '/entries/' + id, { method: 'PATCH', token: 'bob', body: edit }); assert.equal(retry.status, 200); assert.equal(retry.data.data.entry.id, id); assert.equal(retry.data.data.entry.revision, 2);
  const before = httpSnapshot(f), conflict = await f.request(f.base + '/entries/' + id, { method: 'PATCH', token: 'bob', body: { ...edit, content: { text: 'Different retry' } } });
  assert.equal(conflict.status, 409); safeError(conflict); assert.deepEqual(httpSnapshot(f), before);
  assert.deepEqual(f.events.service.filter(call => call.name === 'create').map(call => call.args[2].createRequestId), ['http_exact_create', 'http_exact_create']);
  for (const call of f.events.service.filter(call => call.name === 'reviseOwnById')) { assert.equal(call.args[2].id, id); assert.equal(call.args[2].requestId, edit.requestId); assert.equal(call.args[2].expectedRevision, 1); }
  assert.equal((await f.history('bob')).data.data.entries.length, 1);
});
test('conversation HTTP response context stays pinned when the source mutates its dispatched Pod or ID', async t => {
  for (const field of ['podId', 'id']) {
    const f = await httpFixture(t), created = await f.create('bob', 'http_mutable_context'), id = created.data.data.entry.id, remove = f.service.remove.bind(f.service);
    f.service.remove = async (subject, target, input) => {
      await remove(subject, target, input);
      input[field] = field === 'podId' ? 'pod_substituted' : 'message_' + '0'.repeat(64);
      return { targetAccountId: target, data: { podId: input.podId, id: input.id, removed: true } };
    };
    const result = await f.request(f.base + '/entries/' + id, { method: 'DELETE', token: 'bob', body: { targetAccountId: f.accounts.bob } });
    assert.equal(result.status, 503, field + ' response followed a mutated source input.'); noStore(result); safeError(result);
  }
});
function chunkedHttp(f, path, chunks) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(f.origin + path, { method: 'POST', headers: { authorization: 'Bearer alice', 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }, response => {
      const received = []; response.on('data', chunk => received.push(chunk)); response.on('error', reject);
      response.on('end', () => { const text = Buffer.concat(received).toString('utf8'); resolve({ status: response.statusCode, data: JSON.parse(text), headers: response.headers }); });
    }); request.on('error', reject); for (const chunk of chunks) request.write(chunk); request.end();
  });
}

test('conversation HTTP awaits held admission and dispatches nothing when it later denies', { timeout: 5000 }, async t => {
  const f = await httpFixture(t), entered = deferredHttp(), gate = deferredHttp(); t.after(() => gate.resolve());
  f.config.admit = async () => { entered.resolve(); await gate.promise; return false; };
  const before = httpSnapshot(f), running = f.create(); await entered.promise;
  assert.deepEqual(f.events.body, []); assert.deepEqual(f.events.service, []); assert.deepEqual(httpSnapshot(f), before);
  gate.resolve(); const result = await running; assert.equal(result.status, 429); noStore(result); safeError(result);
  assert.deepEqual(f.events.body, []); assert.deepEqual(f.events.service, []); assert.deepEqual(httpSnapshot(f), before);
});

test('conversation HTTP real chunked JSON rejects empty framing and permits exactly 32KiB but rejects one more byte', async t => {
  const f = await httpFixture(t), empty = await chunkedHttp(f, f.base + '/open', []);
  assert.equal(empty.status, 400); assert.equal(empty.headers['cache-control'], 'no-store'); safeError(empty); assert.deepEqual(f.events.service, []);
  const exact = '{}' + ' '.repeat(32766); assert.equal(Buffer.byteLength(exact), 32768);
  const accepted = await chunkedHttp(f, f.base + '/open', [exact]); assert.equal(accepted.status, 200); assert.equal(accepted.headers['cache-control'], 'no-store');
  const calls = f.events.service.length, rejected = await chunkedHttp(f, f.base + '/open', [exact + ' ']);
  assert.equal(rejected.status, 413); assert.equal(rejected.headers['cache-control'], 'no-store'); safeError(rejected); assert.equal(f.events.service.length, calls);
  assert.ok(f.events.body.every(limit => limit === 32768));
});

for (const damage of ['target', 'Pod', 'entry-id', 'cursor', 'root-private', 'entry-private', 'author-private', 'action-private', 'content-private']) {
  test(`conversation HTTP rejects malformed ${damage} source history output without leaking private fields`, async t => {
    const f = await httpFixture(t); await f.create(); const history = f.service.history.bind(f.service);
    f.service.history = async (...args) => { const result = await history(...args), row = result.data.entries[0];
      if (damage === 'target') result.targetAccountId = f.accounts.bob;
      if (damage === 'Pod') result.data.podId = 'pod_other';
      if (damage === 'entry-id') row.id = 'PRIVATE_BAD_ID';
      if (damage === 'cursor') result.data.nextCursor = 'PRIVATE_BAD_CURSOR';
      if (damage === 'root-private') result.snapshot = { text: 'PRIVATE_ROOT' };
      if (damage === 'entry-private') row.ownerId = 'acct_PRIVATE';
      if (damage === 'author-private') row.author.identityId = 'identity_PRIVATE';
      if (damage === 'action-private') row.actions.host = true;
      if (damage === 'content-private') row.content.ownerId = 'acct_PRIVATE';
      return result;
    };
    const response = await f.history('alice'); assert.equal(response.status, 503); noStore(response); safeError(response);
  });
}

test('conversation HTTP rejects a changed known-ID edit receipt and content-bearing removal receipt', async t => {
  const f = await httpFixture(t), created = await f.create(), id = created.data.data.entry.id, revise = f.service.reviseOwnById.bind(f.service);
  f.service.reviseOwnById = async (...args) => { const result = await revise(...args); result.data.entry.id = 'message_' + '0'.repeat(64); return result; };
  const edited = await f.request(f.base + '/entries/' + id, { method: 'PATCH', token: 'bob', body: { targetAccountId: f.accounts.bob, requestId: 'http_bad_edit_ack', expectedRevision: 1, content: { text: 'Committed correction' } } });
  assert.equal(edited.status, 503); noStore(edited); safeError(edited);
  const remove = f.service.remove.bind(f.service);
  f.service.remove = async (...args) => { const result = await remove(...args); result.data.content = { text: 'PRIVATE_REMOVED_BODY' }; return result; };
  const removed = await f.request(f.base + '/entries/' + id, { method: 'DELETE', token: 'bob', body: { targetAccountId: f.accounts.bob } });
  assert.equal(removed.status, 503); noStore(removed); safeError(removed);
});

test('conversation HTTP rebuilt source errors mask private messages snapshots falsy failures and untrusted status or codes', async t => {
  const f = await httpFixture(t); await f.create();
  for (const failure of [new Error('PRIVATE_SOURCE'), false, undefined, Object.assign(new Error('PRIVATE_SNAPSHOT'), { status: 403, code: 'PRIVATE_CODE', snapshot: { text: 'PRIVATE_BODY' } })]) {
    f.service.history = async () => { throw failure; }; const result = await f.history(); assert.equal(result.status, 503); noStore(result); safeError(result);
  }
  f.service.history = async () => { throw Object.assign(new Error('PRIVATE_ACCESS'), { status: 500, code: 'COMPETITION_ACCESS', snapshot: { text: 'PRIVATE_BODY' } }); };
  const denied = await f.history(); assert.equal(denied.status, 403); safeError(denied);
});

test('conversation HTTP retains actual unavailable committed-response code without echoing erased content', async t => {
  const f = await httpFixture(t), { PodGroupStore } = await import('../src/pod-group-store.js'), point = new PodGroupStore({ store: f.store });
  const prepare = f.registry.prepareMemberMutation.bind(f.registry);
  f.registry.prepareMemberMutation = async (...args) => { const handle = prepare(...args); await point.erase(args[2]); return handle; };
  const result = await f.create('bob', 'http_erased_response', 'PRIVATE_ERASED_RESPONSE');
  assert.equal(result.status, 409); assert.equal(result.data.error.code, 'GROUP_RESPONSE_UNAVAILABLE'); noStore(result); safeError(result);
  assert.match(result.data.error.message, /may|status|check/i);
});
test('conversation HTTP rejects a mutation receipt for another frozen account after the actual source commits', async t => {
  const f = await httpFixture(t), create = f.service.create.bind(f.service);
  f.service.create = async (...args) => { const result = await create(...args); result.targetAccountId = f.accounts.alice; return result; };
  const response = await f.create('bob', 'http_wrong_target_receipt', 'PRIVATE_COMMITTED_WRONG_TARGET');
  assert.equal(response.status, 503); noStore(response); safeError(response);
  const retained = await f.history('bob'); assert.equal(retained.status, 200); assert.equal(retained.data.data.entries.length, 1);
  assert.equal(retained.data.targetAccountId, f.accounts.bob);
});

function unknownReceipt(result) {
  assert.equal(result.status, 503);
  noStore(result);
  safeError(result);
  assert.equal(result.data.error.code, 'GROUP_SERVICE_UNAVAILABLE');
  assert.match(result.data.error.message, /may have applied/i);
}

test('Feed rejects a reply creation receipt rebound to a different thread or modified text', async t => {
  const f = await httpFixture(t); f.config.feedEnabled = true;
  const posts = f.base.replace(/\/conversation$/, '/feed/posts'), targetAccountId = f.accounts.bob;
  const body = (id, text) => ({ targetAccountId, createRequestId: id, content: { text } });
  const create = input => f.request(posts, { token: 'bob', body: input });
  const first = await create(body('first_feed_post', 'First'));
  const second = await create(body('second_feed_post', 'Second'));
  assert.equal(first.status, 201); assert.equal(second.status, 201);
  const parentId = first.data.data.entry.id, other = second.data.data.entry.id;
  const path = posts + '/' + parentId + '/comments';
  const createFeed = f.service.createFeed.bind(f.service);
  for (const wrong of ['parentId', 'content', 'id']) {
    f.service.createFeed = async (...args) => {
      const result = await createFeed(...args);
      if (wrong === 'parentId') { result.data.parentId = other; result.data.entry.parentId = other; }
      if (wrong === 'content') { args[2].content.text = 'Changed by source'; result.data.entry.content = args[2].content; }
      if (wrong === 'id') result.data.entry.id = 'comment_' + '1'.repeat(64);
      return result;
    };
    unknownReceipt(await f.request(path, { token: 'bob', body: body('reply_request_' + wrong, 'Reply') }));
  }
  assert.equal((await f.request(f.base + '/entries', { token: 'bob', body: { ...body('isolated_feed_input', 'Wrong surface'), kind: 'post' } })).status, 400);
  assert.equal((await f.request(f.base + '/entries/' + parentId, { method: 'DELETE', token: 'bob', body: { targetAccountId } })).status, 400);
});

for (const difference of ['entry ID', 'revision', 'message text']) {
  test(`mutation receipt rejects a created row with the wrong ${difference}`, async t => {
    const f = await httpFixture(t);
    const previous = await f.create('bob', 'other_creation', 'Same text');
    assert.equal(previous.status, 201);
    const create = f.service.create.bind(f.service);
    f.service.create = async (subject, target, input) => {
      const result = await create(subject, target, input);
      const entry = result.data.entry;
      if (difference === 'entry ID') {
        input.createRequestId = 'other_creation';
        entry.id = previous.data.data.entry.id;
      } else if (difference === 'revision') {
        entry.revision = 2;
      } else {
        input.content.text = 'PRIVATE_WRONG_TEXT';
        entry.content = input.content;
      }
      return result;
    };
    unknownReceipt(await f.create('bob', 'expected_creation', 'Same text'));
    assert.equal(f.events.service.filter(call => call.name === 'create').length, 2);
    const page = await f.history('bob');
    assert.deepEqual(page.data.data.entries.map(entry => entry.content.text), ['Same text', 'Same text']);
  });
}

for (const [operation, difference] of [
  ['edit', 'revision'], ['edit', 'nested place'], ['cancel', 'revision'], ['cancel', 'scheduled status'],
]) {
  test(`mutation receipt rejects ${operation} with the wrong ${difference}`, async t => {
    const f = await httpFixture(t);
    const targetAccountId = f.accounts.bob;
    const plan = await f.request(f.base + '/entries', { token: 'bob', body: {
      targetAccountId, createRequestId: 'meetup_for_receipt', kind: 'meetup', content: meeting(),
    } });
    assert.equal(plan.status, 201);
    const id = plan.data.data.entry.id;
    const cancel = operation === 'cancel';
    const method = cancel ? 'cancelOwnById' : 'reviseOwnById';
    const original = f.service[method].bind(f.service);
    f.service[method] = async (subject, target, input) => {
      const result = await original(subject, target, input);
      const entry = result.data.entry;
      if (difference === 'revision') {
        entry.revision = input.expectedRevision;
      } else if (cancel) {
        entry.content.status = 'scheduled';
      } else {
        input.content.place.label = 'PRIVATE_DIFFERENT_PLACE';
        entry.content = input.content;
      }
      return result;
    };
    const change = { targetAccountId, requestId: 'plan_receipt_change', expectedRevision: 1 };
    if (!cancel) change.content = meeting('Later meetup');
    const path = f.base + '/entries/' + id + (cancel ? '/cancel' : '');
    unknownReceipt(await f.request(path, { method: cancel ? 'POST' : 'PATCH', token: 'bob', body: change }));
    assert.equal(f.events.service.filter(call => call.name === method).length, 1);
    const saved = (await f.history('bob')).data.data.entries[0];
    assert.equal(saved.revision, 2);
    assert.deepEqual(saved.content, cancel ? { ...meeting(), status: 'cancelled' } : change.content);
  });
}

test('mutation receipt accepts equal meetup fields in a different order and an exact cancel retry', async t => {
  const f = await httpFixture(t);
  for (const method of ['create', 'reviseOwnById']) {
    const original = f.service[method].bind(f.service);
    f.service[method] = async (...args) => {
      const result = await original(...args);
      const entry = result.data.entry;
      const { title, startsAt, timeZone, place, status } = entry.content;
      entry.content = { status, place: { label: place.label, kind: place.kind }, timeZone, startsAt: Math.abs(startsAt), title };
      return result;
    };
  }
  const targetAccountId = f.accounts.bob;
  // A JSON store serializes the accepted numeric timestamp -0 as 0.
  const rawBody = JSON.stringify({ targetAccountId, createRequestId: 'ordered_creation', kind: 'meetup',
    content: { ...meeting(), startsAt: 0 } }).replace('"startsAt":0', '"startsAt":-0');
  const created = await f.request(f.base + '/entries', { token: 'bob', rawBody });
  assert.equal(created.status, 201);
  const path = f.base + '/entries/' + created.data.data.entry.id;
  const edited = await f.request(path, { method: 'PATCH', token: 'bob', body: {
    targetAccountId, requestId: 'ordered_edit', expectedRevision: 1, content: meeting('Updated title'),
  } });
  assert.equal(edited.status, 200);
  const cancel = { token: 'bob', body: { targetAccountId, requestId: 'ordered_cancel', expectedRevision: 2 } };
  const first = await f.request(path + '/cancel', cancel);
  const repeat = await f.request(path + '/cancel', cancel);
  assert.equal(first.status, 200);
  assert.equal(repeat.status, 200);
  assert.deepEqual(repeat.data, first.data);
  assert.equal(repeat.data.data.entry.revision, 3);
  assert.deepEqual(repeat.data.data.entry.content, { ...meeting('Updated title'), status: 'cancelled' });
});

test('Conversation open can capture the newest physical page directly and keeps older clients ascending', async t => {
  const f = await httpFixture(t);
  for (const word of ['one', 'two', 'three']) await f.create('bob', 'descending_open_' + word, word);
  const recent = await f.open('alice', { latest: true, limit: 1 });
  assert.equal(recent.status, 200); noStore(recent);
  const latestHistory = await f.history('alice', { direction: 'desc', limit: 1 });
  assert.deepEqual(recent.data, latestHistory.data);
  const cursor = recent.data.data.nextCursor; assert.ok(cursor);
  const next = await f.history('alice', { direction: 'desc', limit: 1, cursor });
  assert.equal(next.status, 200); assert.notEqual(next.data.data.entries[0].id, recent.data.data.entries[0].id);
  assert.deepEqual((await f.open('alice', { limit: 1 })).data, (await f.history('alice', { limit: 1, direction: 'asc' })).data);
  for (const input of [{ latest: false }, { latest: 'true' }, { latest: true, cursor }, { latest: true, targetAccountId: f.accounts.alice }]) {
    assert.equal((await f.open('alice', input)).status, 400);
  }
});

test('only read-only Pod report queue and detail negotiate snapshot retirement', async () => {
  const id = 'report_' + 'a'.repeat(64), base = '/api/competitions/pods/pod_test/discussions/reports';
  const wants = (suffix, method = 'POST', accept = 'text/event-stream') => {
    const url = base + suffix;
    return wantsPodSnapshot({ url, method, headers: { accept } }, new URL(url, 'http://fixture'));
  };
  assert.equal(wants('/review'), true);
  assert.equal(wants('/' + id + '/open'), true);
  for (const suffix of ['', '/', '/' + id + '/decision', '/review?query', '/review/', '/invalid/open']) assert.equal(wants(suffix), false);
  assert.equal(wants('/review', 'GET'), false);
  assert.equal(wants('/review', 'POST', 'application/json'), false);
  const summary = { id, kind: 'message', reason: 'privacy', state: 'open', createdAt: 123, observedRevision: 1 };
  for (const [suffix, method, data] of [
    ['/review', 'reviewReports', { reports: [summary], nextCursor: null }],
    ['/' + id + '/open', 'openReport', { report: { ...summary, source: { state: 'current', revision: 1, text: 'Post' } } }],
  ]) {
    const req = { method: 'POST', url: base + suffix, headers: { 'content-type': 'application/json', accept: 'text/event-stream' } };
    const watchAccess = () => {}, targetAccountId = 'acct_alice';
    const result = await podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true, watchAccess,
      verifySubject: async () => 'alice', admit: async () => true, readBody: async () => ({ targetAccountId }),
      service: { [method]: async (subject, target, input, options) => {
        assert.equal(options.watchAccess, watchAccess);
        return { targetAccountId: target, data: { podId: input.podId, ...data } };
      } } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.data.data, { podId: 'pod_test', ...data });
  }
});

test('Pod report monitors pin the original target, cursor, identity and seat without replaying a request', async () => {
  const podId = 'pod_test', targetAccountId = 'acct_alice', cursor = 'report_' + '1'.repeat(64);
  const req = { method: 'POST', url: '/api/competitions/pods/pod_test/discussions/reports/review',
    headers: { authorization: 'Bearer fixture', 'content-type': 'application/json', accept: 'text/event-stream' } };
  const body = { targetAccountId, cursor };
  let check, calls = 0, reads = 0, subject = 'alice', seat = 'a'.repeat(64), reports = [];
  const options = { req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true,
    verifySubject: async request => {
      assert.equal(request.headers.authorization, 'Bearer fixture');
      return subject;
    },
    readBody: async () => { reads++; return body; }, admit: async () => true,
    watchAccess() {}, onReportCheck(fn) { check = fn; },
    service: { async reviewReports(identity, target, input, hooks) {
      assert.equal(identity, 'alice');
      assert.equal(target, targetAccountId);
      assert.deepEqual(input, { podId, cursor });
      calls++;
      if (reads === 1 && calls > 1) assert.equal(hooks.watchAccess, undefined);
      input.cursor = null;
      if (seat) hooks.captureSeat(seat);
      return { targetAccountId, data: { podId, reports, nextCursor: null } };
    } } };
  const result = await podGroupRoute(options);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { targetAccountId, data: { podId, reports: [], nextCursor: null } });
  req.headers.authorization = 'Bearer changed';
  body.targetAccountId = 'acct_other';
  body.cursor = null;
  assert.equal(await check(), true);
  subject = 'other';
  assert.equal(await check(), false);
  assert.equal(calls, 2);
  subject = 'alice';
  seat = 'b'.repeat(64);
  assert.equal(await check(), false);
  seat = 'a'.repeat(64);
  reports = [{ id: 'report_' + '2'.repeat(64), kind: 'message', reason: 'privacy',
    state: 'open', createdAt: 123, observedRevision: 1 }];
  assert.equal(await check(), false);
  assert.equal(reads, 1);
  req.headers.authorization = 'Bearer fixture';
  body.targetAccountId = targetAccountId;
  body.cursor = cursor;
  seat = check = undefined;
  assert.equal((await podGroupRoute(options)).status, 503);
  assert.equal(check, undefined);
});

test('Community feed rechecks compare only delivered Pod entries and pin the resolved account and sources', async () => {
  const podId = 'pod_test', targetAccountId = 'acct_alice';
  const item = letter => ({ podId, podName: 'First Pod', entry: { id: 'message_' + letter.repeat(64),
    kind: 'message', isMine: false, createdAt: 1000, updatedAt: 1000, revision: 1,
    content: { text: 'Original' }, author: { label: 'Alice' }, actions: { edit: false, cancel: false, remove: false } } });
  const req = { method: 'POST', url: '/api/community/feed',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: 'Bearer fixture' } };
  const body = { podId }, refs = [{ id: podId, seat: 'a'.repeat(64) }];
  let calls = 0, check, subject = 'alice', entries = [item('a')];
  const options = { req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true,
    verifySubject: async ({ headers }) => { assert.equal(headers.authorization, 'Bearer fixture'); return subject; },
    admit: async () => true, readBody: async () => body, watchAccess() {}, onFeedCheck(fn) { check = fn; },
    service: { async communityFeed(actor, target, input, hooks) {
      assert.equal(actor, 'alice');
      assert.deepEqual(input, { podId });
      if (calls++ === 0) {
        assert.equal(target, undefined);
        hooks.captureSources(refs);
      } else {
        assert.equal(target, targetAccountId);
        assert.deepEqual(hooks.sources, [{ id: podId, seat: 'a'.repeat(64) }]);
        hooks.sources.length = 0;
        assert.equal(hooks.watchAccess, undefined);
      }
      return { targetAccountId, data: { entries, hasMore: calls === 1 } };
    } } };
  const result = await podGroupRoute(options);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { targetAccountId, data: { entries, hasMore: true } });
  refs.length = 0;
  req.headers.authorization = 'Bearer changed';
  body.podId = 'pod_other';
  entries.unshift(item('b'));
  assert.equal(await check(), true);
  entries[1].entry.content.text = 'Changed';
  assert.equal(await check(), false);
  entries.pop();
  assert.equal(await check(), false);
  subject = 'other';
  assert.equal(await check(), false);
  assert.equal(calls, 4);
});
