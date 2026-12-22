import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { AccountHistory, MemoryAccountHistoryStore } from '../server/src/account-history.js';
import { Competitions } from '../server/src/competitions.js';
import { PodGroupRegistry } from '../server/src/pod-group-registry.js';
import { PodGroupService } from '../server/src/pod-group-service.js';
import { podGroupRoute } from '../server/src/pod-group-http.js';
import { createPodDiscussionsRequest, createPodFeedRequest, createPodGroupRequest, validateCommunityPodPage } from './pod-group-request.mjs';

test('conditional opener accepts an older response and validates a separate, bounded following page', async () => {
  const lease = { status: 'authorized', uid: 'alice', targetAccountId: 'acct_alice', sessionKey: {},
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const podId = 'pod_fixture', calls = [];
  const marker = letter => ({ id: 'message_' + letter.repeat(64), kind: 'message', removed: true });
  const at = letter => 'pd1.' + Buffer.from(JSON.stringify({ podId, direction: 'desc',
    key: 'i_0000000000001000_' + marker(letter).id })).toString('base64url');
  let data = { podId, entries: [marker('d')], nextCursor: at('d') };
  const group = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
    getAccountToken: async () => 'fixture', fetchImpl: async (url, options) => {
      calls.push(options); return Response.json({ targetAccountId: lease.targetAccountId, data });
    } });
  const open = (options = { limit: 1, firstReadable: true }) => group.open(podId, options).opened;
  assert.deepEqual((await open()).data, data);
  assert.equal(calls[0].headers['x-pod-first-readable'], '1');
  assert.deepEqual(JSON.parse(calls[0].body), { limit: 1 });
  data.following = { entries: [marker('c')], nextCursor: at('c') };
  assert.deepEqual((await open()).data, data);
  await assert.rejects(open({ limit: 1 }));
  await assert.rejects(open({ limit: 3, firstReadable: true }));
  assert.equal(calls.length, 3);
  for (const following of [
    { entries: [marker('d')], nextCursor: null }, { entries: [], nextCursor: at('d') },
    { entries: [], nextCursor: at('e') }, { entries: [], nextCursor: null, private: 'hidden' },
    { entries: ['a', 'b', 'c', 'f'].map(marker), nextCursor: null },
  ]) {
    data.following = following;
    await assert.rejects(open());
  }
});

test('Discussions can request the first readable row without changing the history body for older servers', async () => {
  const lease = Object.freeze({ status: 'authorized', uid: 'alice', targetAccountId: 'acct_alice', sessionKey: Object.freeze({}),
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
  const podId = 'pod_fixture', calls = [];
  const cursor = 'pd1.' + Buffer.from(JSON.stringify({ podId, direction: 'desc', key: 'i_0000000000001000_message_' + 'a'.repeat(64) })).toString('base64url');
  const group = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
    getAccountToken: async () => 'fixture', fetchImpl: async (url, options) => {
      calls.push(options);
      const entries = url.endsWith('/open') ? [] : ['b', 'c', 'd'].map(letter => ({ id: 'message_' + letter.repeat(64), kind: 'message', removed: true }));
      return Response.json({ targetAccountId: lease.targetAccountId, data: { podId, entries, nextCursor: entries.length ? null : cursor } });
    } });
  const view = group.open(podId, { limit: 1 });
  await view.opened;
  const page = { limit: 3, direction: 'desc', cursor };
  const result = await view.history({ ...page, firstReadable: true });
  assert.equal(result.data.entries.length, 3);
  await view.history(page);
  assert.deepEqual(calls.map(call => call.headers['x-pod-first-readable']), [undefined, '1', undefined]);
  assert.equal(calls[1].body, calls[2].body);
  assert.deepEqual(JSON.parse(calls[1].body), { targetAccountId: lease.targetAccountId, cursor, limit: 3 });
  view.close();
});

test('private challenge reply keeps its exact uncertain attempt across a rate-denied retry', async () => {
  const lease = Object.freeze({ status: 'authorized', uid: 'alice', targetAccountId: 'acct_alice', sessionKey: Object.freeze({}),
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
  const podId = 'pod_fixture', id = 'challenge_' + 'a'.repeat(64), calls = [];
  const response = (status, data) => new Response(JSON.stringify(data), { status });
  const open = { targetAccountId: lease.targetAccountId, data: { podId, entries: [], nextCursor: null } };
  const group = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
    getAccountToken: async () => 'local-fixture-token', fetchImpl: async (url, options) => {
      if (url.endsWith('/discussions/open') || url.endsWith('/discussions/history')) return response(200, open);
      calls.push(options.body);
      if (calls.length === 1) throw new Error('Lost response.');
      if (calls.length === 2) return response(429, { error: { code: 'GROUP_HTTP_RATE_LIMIT', message: 'Try later.' } });
      return response(201, { targetAccountId: lease.targetAccountId, data: { podId, id,
        reply: { id: 'challenge_reply_' + 'b'.repeat(64), text: 'The original text', createdAt: 3, isMine: true } } });
    } });
  const view = group.open(podId);
  await view.opened;
  await assert.rejects(view.friendly.reply(id, { requestId: 'friendly_retry_one', text: 'The original text' }), { code: 'POD_GROUP_UNKNOWN' });
  await assert.rejects(view.friendly.retry(), { code: 'GROUP_HTTP_RATE_LIMIT' });
  assert.equal(view.friendly.hasUncertain(), true);
  await view.history();
  assert.equal((await view.friendly.retry()).data.reply.text, 'The original text');
  assert.equal(new Set(calls).size, 1);
  assert.equal(view.friendly.hasUncertain(), false);
});

const noTransportCall = () => assert.fail('Retired or guest work reached a dependency.');

test('Pod restrictions bind the member, revision and exact retry independently of contact permission', async () => {
  const lease = { status: 'authorized', uid: 'alice', targetAccountId: 'acct_alice', sessionKey: {},
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const podId = 'pod_fixture', memberId = 'member_bob', revision = 'a'.repeat(64), calls = [];
  const reply = data => new Response(JSON.stringify({ targetAccountId: lease.targetAccountId, data }));
  const view = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
    getAccountToken: async () => 'local-fixture-token', fetchImpl: async (url, options) => {
      if (url.endsWith('/discussions/open')) return reply({ podId, entries: [], nextCursor: null });
      assert.equal(url, '/api/competitions/pods/pod_fixture/conversation/challenge-access/member_bob/restriction');
      assert.equal(options.method, 'POST');
      calls.push(options.body);
      const data = { podId, memberId, revision, enabled: false };
      if (calls.length === 1) return reply({ ...data, memberId: 'member_other' });
      if (calls.length === 2) return reply({ ...data, enabled: true, needsConfirmation: true });
      if (calls.length === 3) return reply(data);
      if (calls.length === 4) throw new Error('Lost reply');
      return reply({ ...data, enabled: true, revision: 'b'.repeat(64) });
    } }).open(podId);
  await view.opened;
  const api = view.friendly;
  await assert.rejects(api.restriction('../bob'), { code: 'POD_GROUP_INPUT' });
  await assert.rejects(api.setRestriction(memberId, { enabled: true }), { code: 'POD_GROUP_INPUT' });
  await assert.rejects(api.restriction(memberId), { code: 'POD_GROUP_UNAVAILABLE' });
  await assert.rejects(api.restriction(memberId), { code: 'POD_GROUP_UNAVAILABLE' });
  const prior = await api.restriction(memberId);
  assert.deepEqual(JSON.parse(calls[2]), { targetAccountId: lease.targetAccountId });
  const change = { enabled: true, expectedRevision: prior.data.revision };
  await assert.rejects(api.setRestriction(memberId, change), { code: 'POD_GROUP_UNKNOWN' });
  assert.deepEqual(JSON.parse(calls[3]), { targetAccountId: lease.targetAccountId, ...change });
  change.enabled = false;
  await assert.rejects(api.setRestriction(memberId, change), { code: 'POD_GROUP_BUSY' });
  assert.equal((await api.retry()).data.enabled, true);
  assert.equal(calls[3], calls[4]);
  assert.equal(api.hasUncertain(), false);
  view.close();
});
const codeIs = code => error => error?.code === code && !String(error.message).includes('PRIVATE') && !JSON.stringify(error).includes('PRIVATE');
const pending = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };

test('conversation request guests cannot acquire tokens or dispatch an explicit open', async () => {
  const controller = createPodGroupRequest({ getAccountAccess: () => ({ status: 'guest' }), isAccountAccessCurrent: noTransportCall, getAccountToken: noTransportCall, fetchImpl: noTransportCall });
  const view = controller.open('pod_test'); assert.equal(typeof view, 'object'); await assert.rejects(view.opened, codeIs('POD_GROUP_AUTH'));
});
class RequestMemoryStore extends MemoryAccountHistoryStore {
  async read(path) { return structuredClone(await super.read(path)); }
  async update(path, change) { const current = structuredClone(this.values.get(path) ?? null); change(structuredClone(current)); const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next); }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    let rows;
    if (path.endsWith('/refs.json')) rows = Object.entries(this.values.get(path.slice(0, -10) + '.json')?.refs || {});
    else { const prefix = path.slice(0, -5) + '/'; rows = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null).map(([key, value]) => [key.slice(prefix.length, -5), value]); }
    const sign = direction === 'asc' ? 1 : -1;
    rows = rows.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0)).filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })), nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const requestMeeting = (title = 'Friday Commander') => ({ title, startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled' });
const requestMessage = (createRequestId = 'client_message_01', text = 'Hello Pod') => ({ kind: 'message', createRequestId, content: { text } });
const callRejected = (action, predicate) => assert.rejects(Promise.resolve().then(action), predicate);
async function requestJson(req, limit = 32768) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > limit) throw Object.assign(new Error('PRIVATE_SIZE'), { status: 413, code: 'BODY_TOO_LARGE' }); chunks.push(chunk); }
  if (!bytes) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('PRIVATE_JSON'), { status: 400, code: 'INVALID_JSON' }); }
}
async function requestFixture(t) {
  const store = new RequestMemoryStore(); let accountSequence = 0, podSequence = 0;
  const accountHistory = new AccountHistory({ store, createId: () => `client_account${++accountSequence}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'stranger']) accounts[subject] = await accountHistory.ensureAccount(subject);
  const competitions = new Competitions({ store, createId: () => `client_pod${++podSequence}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'Client transport Pod', displayName: 'Alice' }), invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject === 'bob' ? 'Bob' : 'Carol' });
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), service = new PodGroupService({ accountHistory, competitions, registry }), requests = [], escaped = [], rate = { value: true };
  const server = createServer(async (req, res) => {
    try {
      const result = await podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, service,
        verifySubject: async incoming => /^(alice|bob|carol|stranger)(?:-refresh\d+)?$/.exec((incoming.headers.authorization || '').replace(/^Bearer /, ''))?.[1],
        admit: async () => rate.value, readBody: async limit => { const body = await requestJson(req, limit); requests.push({ method: req.method, path: req.url, body: structuredClone(body) }); return body; } });
      if (result === null) { res.writeHead(418); res.end('{}'); return; }
      res.writeHead(result.status, { 'content-type': 'application/json', ...result.headers }); res.end(JSON.stringify(result.data));
    } catch (error) { escaped.push(error); res.writeHead(599, { 'content-type': 'application/json' }); res.end('{"escaped":true}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const makeClient = (subject = 'alice') => {
    const initial = Object.freeze({ status: 'authorized', uid: subject, targetAccountId: accounts[subject], sessionKey: Object.freeze({}), hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
    const host = { current: initial, tokenLeases: [], currentLeases: [], tokenVersion: 0, currentOverride: undefined };
    host.rotate = (changes = {}) => { host.current = Object.freeze({ ...host.current, sessionKey: Object.freeze({}), hostEpoch: host.current.hostEpoch + 1, ...changes }); return host.current; };
    host.getToken = async lease => { host.tokenLeases.push(lease); return `${lease.uid}-refresh${++host.tokenVersion}`; };
    const network = []; let fetcher = (url, options) => fetch(new URL(url, origin), options);
    const realFetch = (url, options) => fetch(new URL(url, origin), options);
    const controller = createPodGroupRequest({ getAccountAccess: () => host.current,
      isAccountAccessCurrent: lease => { host.currentLeases.push(lease); return host.currentOverride === undefined ? lease === host.current : host.currentOverride; },
      getAccountToken: lease => host.getToken(lease), fetchImpl: (url, options) => {
        network.push({ url: String(url), method: options.method, body: options.body, headers: Object.fromEntries(new Headers(options.headers)), credentials: options.credentials, cache: options.cache, signal: options.signal });
        return fetcher(url, options);
      } });
    return { controller, host, network, realFetch, setFetch: replacement => { fetcher = replacement; } };
  };
  return { store, accounts, accountHistory, competitions, pod, invite, registry, service, requests, escaped, rate, makeClient };
}

test('a definitive unpublished reply abort settles the saved attempt without retiring its account lease', async t => {
  const f = await requestFixture(t), client = f.makeClient(), handle = client.controller.open(f.pod.id); await handle.opened;
  client.setFetch(async () => new Response(JSON.stringify({ error: { code: 'GROUP_CONTENT_ABORTED', message: 'Not published.' } }), { status: 409 }));
  await assert.rejects(handle.create(requestMessage('expired_create_01', 'Kept draft')), codeIs('GROUP_CONTENT_ABORTED'));
  await assert.rejects(handle.retry(), codeIs('POD_GROUP_BUSY'));
  assert.equal(handle.isCurrent(), true); client.setFetch(client.realFetch);
  assert.equal((await handle.create(requestMessage('new_create_after_abort', 'Kept draft'))).data.entry.content.text, 'Kept draft');
});

test('conversation request actual loopback two-subject flow preserves canonical messages plans roles and content-free removal', async t => {
  const f = await requestFixture(t), alice = f.makeClient('alice'), bob = f.makeClient('bob');
  const author = bob.controller.open(f.pod.id), admin = alice.controller.open(f.pod.id);
  assert.ok(author.opened instanceof Promise); assert.equal((await author.opened).targetAccountId, f.accounts.bob); await admin.opened;
  const message = await author.create(requestMessage()), plan = await author.create({ kind: 'meetup', createRequestId: 'client_meetup_01', content: requestMeeting() });
  assert.equal(message.data.entry.author.label, 'Bob'); assert.deepEqual(message.data.entry.actions, { edit: true, cancel: false, remove: true });
  const id = plan.data.entry.id, history = await admin.history(); assert.equal(history.data.entries.length, 2);
  assert.deepEqual(history.data.entries.find(row => row.id === id).actions, { edit: false, cancel: false, remove: true });
  const edited = await author.edit(id, { requestId: 'client_plan_edit', expectedRevision: 1, content: requestMeeting('Saturday Commander') }); assert.equal(edited.data.entry.id, id); assert.equal(edited.data.entry.revision, 2);
  const cancelled = await author.cancel(id, { requestId: 'client_plan_cancel', expectedRevision: 2 }); assert.equal(cancelled.data.entry.id, id); assert.equal(cancelled.data.entry.revision, 3);
  assert.deepEqual(cancelled.data.entry.content, { ...requestMeeting('Saturday Commander'), status: 'cancelled' });
  const removed = await admin.remove(id); assert.deepEqual(removed, { targetAccountId: f.accounts.alice, data: { podId: f.pod.id, id, removed: true } });
  await author.remove(message.data.entry.id); assert.deepEqual((await author.history()).data.entries, []);
  for (const client of [alice, bob]) for (const request of client.network) {
    assert.equal(request.credentials, 'omit'); assert.equal(request.cache, 'no-store'); assert.match(request.headers.authorization, /^Bearer (?:alice|bob)-refresh\d+$/);
    assert.equal(request.headers['content-type'], 'application/json');
    for (const field of ['uid', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration', 'providerSubject']) assert.equal(Object.hasOwn(JSON.parse(request.body), field), false);
  }
  assert.deepEqual(f.escaped, []);
});

test('conversation request freezes input before a token wait and uses the exact captured lease', { timeout: 5000 }, async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  const entered = pending(), gate = pending(), lease = client.host.current; t.after(() => gate.resolve('bob-refresh99'));
  client.host.getToken = async captured => { assert.equal(captured, lease); entered.resolve(); return gate.promise; };
  const body = { kind: 'meetup', createRequestId: 'client_snapshot_01', content: requestMeeting('Captured title') }, running = view.create(body); await entered.promise;
  body.kind = 'message'; body.createRequestId = 'changed_request'; body.content.title = 'PRIVATE_CHANGED'; body.content.place.label = 'PRIVATE_CHANGED';
  gate.resolve('bob-refresh99'); const result = await running; assert.equal(result.data.entry.content.title, 'Captured title');
  assert.equal(result.data.entry.content.place.label, 'Local game shop'); assert.equal(f.requests.at(-1).body.createRequestId, 'client_snapshot_01');
});
function textResponse(response, text) {
  return { ok: response.ok, status: response.status, headers: response.headers, text, json: noTransportCall };
}
for (const phase of ['token', 'fetch', 'text']) for (const outcome of ['success', 'failure']) for (const retirement of ['close', 'lease', 'new-view']) {
  test(`conversation request ${phase} ${outcome} after ${retirement} cannot return old data or revive a retired view`, { timeout: 5000 }, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
    await view.create(requestMessage('client_held_private', 'PRIVATE_RETIRED_HISTORY'));
    const entered = pending(), gate = pending(); t.after(() => gate.resolve()); let held = false;
    const wait = async value => { entered.resolve(); await gate.promise; if (outcome === 'failure') throw new Error('PRIVATE_HELD_FAILURE'); return value; };
    if (phase === 'token') {
      const token = client.host.getToken; client.host.getToken = async lease => { const value = await token(lease); if (held) return value; held = true; return wait(value); };
    } else client.setFetch(async (url, options) => {
      const response = await client.realFetch(url, options);
      if (held) return response; held = true;
      return phase === 'fetch' ? wait(response) : textResponse(response, async () => wait(await response.text()));
    });
    const before = client.network.length, running = view.history(), rejected = assert.rejects(running, codeIs('POD_GROUP_STALE')); await entered.promise;
    let replacement;
    if (retirement === 'close') view.close();
    if (retirement === 'lease') client.host.rotate({ profileEpoch: 2 });
    if (retirement === 'new-view') { replacement = client.controller.open(f.pod.id); view.close(); }
    if (phase === 'token' && retirement !== 'new-view') assert.equal(client.network.length, before);
    gate.resolve(); await rejected;
    await callRejected(() => view.history(), codeIs('POD_GROUP_STALE')); await callRejected(() => view.retry(), codeIs('POD_GROUP_STALE'));
    if (replacement) { await replacement.opened; assert.equal((await replacement.history()).data.entries.length, 1); }
  });
}

for (const outcome of ['success', 'failure']) for (const retirement of ['close', 'lease', 'new-view']) {
  test(`conversation request JSON parse ${outcome} reentry during ${retirement} suppresses the old result`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
    const parse = JSON.parse; let marker, replacement, changed = false;
    t.after(() => { JSON.parse = parse; });
    client.setFetch(async (url, options) => { const response = await client.realFetch(url, options);
      return textResponse(response, async () => { marker = await response.text(); return marker; }); });
    JSON.parse = function(value, ...args) {
      if (!changed && marker !== undefined && value === marker) {
        changed = true; const result = parse.call(this, value, ...args);
        if (retirement === 'close') view.close();
        if (retirement === 'lease') client.host.rotate({ viewGeneration: 2 });
        if (retirement === 'new-view') { replacement = client.controller.open(f.pod.id); view.close(); }
        if (outcome === 'failure') throw new Error('PRIVATE_PARSE_REENTRY'); return result;
      }
      return parse.call(this, value, ...args);
    };
    await assert.rejects(view.history(), codeIs('POD_GROUP_STALE')); assert.equal(changed, true); JSON.parse = parse;
    if (replacement) { await replacement.opened; assert.equal((await replacement.history()).targetAccountId, f.accounts.bob); }
  });
}

test('conversation request a newer view retires a held old open immediately and old close cannot retire the newer view', { timeout: 5000 }, async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), token = client.host.getToken, entered = pending(), gate = pending(); t.after(() => gate.resolve('bob-refresh99')); let held = false;
  client.host.getToken = async lease => { if (held) return token(lease); held = true; entered.resolve(); return gate.promise; };
  const first = client.controller.open(f.pod.id), rejected = assert.rejects(first.opened, codeIs('POD_GROUP_STALE')); await entered.promise;
  const second = client.controller.open(f.pod.id); first.close(); await second.opened; gate.resolve('bob-refresh99'); await rejected;
  assert.equal(client.network.length, 1); assert.equal((await second.history()).targetAccountId, f.accounts.bob);
});
test('conversation request preserves earlier committed ambiguity across a rate-denied explicit retry', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened; let lost = false;
  client.setFetch(async (url, options) => { const response = await client.realFetch(url, options);
    if (!lost) { lost = true; throw new Error('PRIVATE_LOST_COMMIT'); } return response;
  });
  const attempt = requestMessage('client_rate_retry_01', 'One canonical message'), before = client.network.length;
  await assert.rejects(view.create(attempt), codeIs('POD_GROUP_UNKNOWN')); assert.equal(client.network.length, before + 1);
  f.rate.value = false; await assert.rejects(view.retry(), codeIs('GROUP_HTTP_RATE_LIMIT')); assert.equal(client.network.length, before + 2);
  f.rate.value = true; const recovered = await view.retry(); assert.equal(recovered.data.entry.revision, 1);
  const sent = client.network.slice(before); assert.equal(sent.length, 3); assert.ok(sent.every(request => request.body === sent[0].body));
  assert.equal(JSON.parse(sent[0].body).createRequestId, attempt.createRequestId); assert.equal((await view.history()).data.entries.length, 1);
});
test('conversation request holds one mutation through in-flight and unknown states until an exact explicit retry', { timeout: 5000 }, async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  const entered = pending(), gate = pending(); t.after(() => gate.resolve()); let lost = false;
  client.setFetch(async (url, options) => { const response = await client.realFetch(url, options); if (!lost) { lost = true; entered.resolve(); await gate.promise; throw new Error('PRIVATE_LOST_ACK'); } return response; });
  const input = requestMessage('client_uncertain_01', 'Captured original text'), before = client.network.length, running = view.create(input), rejected = assert.rejects(running, codeIs('POD_GROUP_UNKNOWN')); await entered.promise;
  await callRejected(() => view.create(requestMessage('client_duplicate_01')), codeIs('POD_GROUP_BUSY')); await callRejected(() => view.retry(), codeIs('POD_GROUP_BUSY'));
  assert.equal(client.network.length, before + 1); input.createRequestId = 'PRIVATE_CHANGED_ID'; input.content.text = 'PRIVATE_CHANGED_TEXT';
  gate.resolve(); await rejected; assert.equal(client.network.length, before + 1, 'An ambiguous mutation retried automatically.');
  await callRejected(() => view.create(requestMessage('client_duplicate_02')), codeIs('POD_GROUP_BUSY'));
  const recovered = await view.retry(); assert.equal(recovered.data.entry.revision, 1); assert.equal(recovered.data.entry.content.text, 'Captured original text');
  const sent = client.network.slice(before); assert.equal(sent.length, 2); assert.equal(sent[1].body, sent[0].body); assert.notEqual(sent[1].headers.authorization, sent[0].headers.authorization);
  await view.create(requestMessage('client_after_confirm')); assert.equal((await view.history()).data.entries.length, 2);
});

for (const operation of ['edit', 'cancel', 'remove']) {
  test(`conversation request ambiguous ${operation} retries the same known ID revision and exact body`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
    const created = await view.create({ kind: 'meetup', createRequestId: 'client_retry_plan', content: requestMeeting() }), id = created.data.entry.id;
    let lost = false; client.setFetch(async (url, options) => { const response = await client.realFetch(url, options); if (!lost) { lost = true; throw false; } return response; });
    const args = { requestId: 'client_retry_known', expectedRevision: 1, ...(operation === 'edit' ? { content: requestMeeting('Retry correction') } : {}) }, before = client.network.length;
    await assert.rejects(operation === 'remove' ? view.remove(id) : view[operation](id, args), codeIs('POD_GROUP_UNKNOWN'));
    assert.equal(client.network.length, before + 1); const result = await view.retry();
    assert.equal(client.network.length, before + 2); assert.equal(client.network[before + 1].body, client.network[before].body); assert.equal(client.network[before + 1].url, client.network[before].url);
    if (operation === 'remove') assert.deepEqual(result, { targetAccountId: f.accounts.bob, data: { podId: f.pod.id, id, removed: true } });
    else { assert.equal(result.data.entry.id, id); assert.equal(result.data.entry.revision, 2); }
  });
}

for (const failure of [Object.assign(new Error('PRIVATE_SIGN_IN'), { code: 'SIGN_IN_REQUIRED', status: 401 }), Object.assign(new Error('PRIVATE_HOST_STALE'), { code: 'ACCOUNT_RECOVERY_STALE' })]) {
  test(`conversation request token ${failure.code} retires with distinct safe ownership semantics`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
    const before = client.network.length; client.host.getToken = async () => { throw failure; };
    await assert.rejects(view.history(), codeIs(failure.code === 'SIGN_IN_REQUIRED' ? 'POD_GROUP_AUTH' : 'POD_GROUP_STALE'));
    await callRejected(() => view.create(requestMessage()), codeIs('POD_GROUP_STALE')); assert.equal(client.network.length, before);
  });
}

for (const token of [undefined, null, '', false, { token: 'PRIVATE' }]) {
  test(`conversation request invalid token ${typeof token} is auth denial before dispatch`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'); client.host.getToken = async () => token;
    const view = client.controller.open(f.pod.id); await assert.rejects(view.opened, codeIs('POD_GROUP_AUTH')); assert.deepEqual(client.network, []);
  });
}

test('conversation request current-access confirmation requires literal true and never falls back to another lease', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'); client.host.currentOverride = 1;
  const view = client.controller.open(f.pod.id); await assert.rejects(view.opened, codeIs('POD_GROUP_STALE')); assert.deepEqual(client.network, []);
});

for (const loss of ['account', 'membership', 'source']) {
  test(`conversation request terminal ${loss} error is tagged and retires the captured view and attempt`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
    const entry = await view.create(requestMessage('client_terminal_01'));
    if (loss === 'account') { await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); }
    if (loss === 'membership') await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' });
    if (loss === 'source') await f.registry.closePod(f.pod.id);
    const expected = loss === 'account' ? 'ACCOUNT_TARGET_CHANGED' : loss === 'membership' ? 'COMPETITION_ACCESS' : 'GROUP_REGISTRY_CLOSED';
    await assert.rejects(view.remove(entry.data.entry.id), codeIs(expected)); const before = client.network.length;
    await callRejected(() => view.retry(), codeIs('POD_GROUP_STALE')); await callRejected(() => view.history(), codeIs('POD_GROUP_STALE'));
    assert.equal(client.network.length, before);
  });
}

test('conversation request strict local DTO bounds reject private identities roles cursors and malformed operations before token work', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  const before = client.network.length, tokens = client.host.tokenLeases.length, id = 'plan_' + '1'.repeat(64);
  for (const extra of [{ targetAccountId: f.accounts.alice }, { podId: 'pod_other' }, { ownerId: f.accounts.alice }, { providerSubject: 'alice' }, { role: 'admin' }]) {
    await callRejected(() => view.create({ ...requestMessage(), ...extra }), codeIs('POD_GROUP_INPUT'));
    await callRejected(() => view.history(extra), codeIs('POD_GROUP_INPUT'));
  }
  for (const options of [{ limit: 0 }, { limit: 21 }, { cursor: 'PRIVATE_CURSOR' }, { cursor: 'pg1.' + 'a'.repeat(600) }, { direction: 'sideways' }]) await callRejected(() => view.history(options), codeIs('POD_GROUP_INPUT'));
  for (const value of [requestMessage('short'), requestMessage('client_too_long', 'x'.repeat(8193)), { ...requestMessage(), content: { text: '' } }]) await callRejected(() => view.create(value), codeIs('POD_GROUP_INPUT'));
  await callRejected(() => view.edit(id, { requestId: 'client_bad_revision', expectedRevision: 0, content: requestMeeting() }), codeIs('POD_GROUP_INPUT'));
  await callRejected(() => view.cancel('message_' + '1'.repeat(64), { requestId: 'client_bad_cancel', expectedRevision: 1 }), codeIs('POD_GROUP_INPUT'));
  await callRejected(() => view.remove('../PRIVATE'), codeIs('POD_GROUP_INPUT'));
  assert.equal(client.network.length, before); assert.equal(client.host.tokenLeases.length, tokens);
});
test('conversation request failed immediate currentness retires a view permanently even if a later guard returns true', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  assert.equal(view.isCurrent(), true); client.host.currentOverride = false; assert.equal(view.isCurrent(), false);
  client.host.currentOverride = true; assert.equal(view.isCurrent(), false, 'A failed currentness observation revived an old handle.');
  const before = client.network.length; await callRejected(() => view.history(), codeIs('POD_GROUP_STALE')); assert.equal(client.network.length, before);
  const fresh = client.controller.open(f.pod.id); await fresh.opened; assert.equal(fresh.isCurrent(), true);
});
for (const damage of ['target', 'Pod', 'cursor', 'rows', 'owner', 'author-private', 'action-private', 'content-private']) {
  test(`conversation request rejects malformed ${damage} history receipts without exposing response data`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened; await view.create(requestMessage());
    client.setFetch(async (url, options) => { const response = await client.realFetch(url, options), value = JSON.parse(await response.text()), entry = value.data.entries[0];
      if (damage === 'target') value.targetAccountId = f.accounts.alice;
      if (damage === 'Pod') value.data.podId = 'pod_other';
      if (damage === 'cursor') value.data.nextCursor = 'PRIVATE_BAD_CURSOR';
      if (damage === 'rows') value.data.entries = Array.from({ length: 21 }, () => structuredClone(entry));
      if (damage === 'owner') entry.ownerId = 'acct_PRIVATE';
      if (damage === 'author-private') entry.author.identityId = 'identity_PRIVATE';
      if (damage === 'action-private') entry.actions.host = true;
      if (damage === 'content-private') entry.content.ownerId = 'acct_PRIVATE';
      return textResponse(response, async () => JSON.stringify(value));
    });
    await assert.rejects(view.history(), error => /^POD_GROUP_(?:STALE|UNKNOWN|UNAVAILABLE)$/.test(error?.code) && codeIs(error.code)(error));
  });
}

for (const [operation, damage] of [['create', 'target'], ['create', 'Pod'], ['create', 'revision'], ['create', 'content'], ['create', 'private'],
  ['edit', 'id'], ['edit', 'revision'], ['edit', 'content'], ['cancel', 'id'], ['cancel', 'revision'], ['cancel', 'status'], ['remove', 'id'], ['remove', 'content']]) {
  test(`conversation request malformed ${operation} ${damage} receipt keeps the original exact uncertain attempt`, async t => {
    const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
    const prior = operation === 'create' ? null : await view.create({ kind: 'meetup', createRequestId: 'client_bad_receipt_plan', content: requestMeeting() }), id = prior?.data.entry.id;
    client.setFetch(async (url, options) => { const response = await client.realFetch(url, options), value = JSON.parse(await response.text());
      if (damage === 'target') value.targetAccountId = f.accounts.alice;
      if (damage === 'Pod') value.data.podId = 'pod_other';
      if (damage === 'id') { if (operation === 'remove') value.data.id = 'plan_' + '0'.repeat(64); else value.data.entry.id = 'plan_' + '0'.repeat(64); }
      if (damage === 'revision') value.data.entry.revision = 9;
      if (damage === 'content') { if (operation === 'remove') value.data.content = { text: 'PRIVATE_REMOVE' };
        else if (operation === 'create') value.data.entry.content.text = 'PRIVATE_DIFFERENT_CONTENT'; else value.data.entry.content.title = 'PRIVATE_DIFFERENT_CONTENT'; }
      if (damage === 'private') value.data.entry.ownerId = 'acct_PRIVATE';
      if (damage === 'status') value.data.entry.content.status = 'scheduled';
      return textResponse(response, async () => JSON.stringify(value));
    });
    const before = client.network.length, args = { requestId: 'client_bad_receipt_attempt', expectedRevision: 1, ...(operation === 'edit' ? { content: requestMeeting('Captured correction') } : {}) };
    const running = operation === 'create' ? view.create(requestMessage('client_bad_receipt_create')) : operation === 'remove' ? view.remove(id) : view[operation](id, args);
    await assert.rejects(running, codeIs('POD_GROUP_UNKNOWN')); assert.equal(client.network.length, before + 1);
    client.setFetch(client.realFetch); const recovered = await view.retry(); assert.equal(client.network[before + 1].body, client.network[before].body);
    if (operation === 'remove') assert.equal(recovered.data.removed, true); else assert.equal(recovered.data.entry.revision, operation === 'create' ? 1 : 2);
  });
}

test('conversation request expired HTTP token is auth denial and cannot be retried as an ambiguous mutation', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  client.host.getToken = async () => 'expired-token'; await assert.rejects(view.create(requestMessage('client_expired_auth')), codeIs('POD_GROUP_AUTH'));
  const before = client.network.length; await callRejected(() => view.retry(), codeIs('POD_GROUP_STALE')); assert.equal(client.network.length, before);
});

test('conversation request bounds real physical cursors and rejects cross-Pod cursor reuse locally', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id, { limit: 1 }); await view.opened;
  for (let index = 0; index < 3; index++) await view.create(requestMessage(`client_cursor_${index}`));
  const first = await view.history({ limit: 1 }), second = await view.history({ limit: 1, cursor: first.data.nextCursor });
  assert.ok(first.data.nextCursor); assert.equal(first.data.entries.length, 1); assert.equal(second.data.entries.length, 1); assert.notEqual(first.data.entries[0].id, second.data.entries[0].id);
  const other = await f.competitions.createPod(f.accounts.bob, { name: 'Other cursor Pod', displayName: 'Bob' }), changed = client.controller.open(other.id); await changed.opened;
  const before = client.network.length; await callRejected(() => changed.history({ limit: 1, cursor: first.data.nextCursor }), codeIs('POD_GROUP_INPUT')); assert.equal(client.network.length, before);
});

test('conversation request invalid explicit open retires the prior view without token or network work', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  const before = client.network.length, tokens = client.host.tokenLeases.length, invalid = client.controller.open(f.pod.id, { targetAccountId: f.accounts.alice });
  await assert.rejects(invalid.opened, codeIs('POD_GROUP_INPUT')); await callRejected(() => view.history(), codeIs('POD_GROUP_STALE'));
  assert.equal(client.network.length, before); assert.equal(client.host.tokenLeases.length, tokens);
});

test('conversation request parses text only and masks malformed or private server errors', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  for (const [status, body] of [[200, '{invalid'], [200, 'x'.repeat(512 * 1024 + 1)], [403, JSON.stringify({ error: { code: 'PRIVATE_CODE', message: 'PRIVATE_DETAIL' }, snapshot: { content: 'PRIVATE_BODY' } })]]) {
    client.setFetch(async (url, options) => { const response = await client.realFetch(url, options); return { ...textResponse(response, async () => body), status, ok: status === 200 }; });
    await assert.rejects(view.history(), codeIs('POD_GROUP_UNAVAILABLE'));
  }
});

test('conversation request uses only local pure value contracts and writes no browser storage', async t => {
  const { readFile } = await import('node:fs/promises'), source = await readFile(new URL('./pod-group-request.mjs', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s+.+?from\s+'([^']+)';/gm)].map(match => match[1]);
  assert.deepEqual(imports.map(path => path.replace(/\?v=\d+$/, '')),
    ['./pod-game-story.mjs', './deck-field-note-values.mjs', './pod-attendance-values.mjs', './pod-report-values.mjs']);
  assert.ok(imports.every(path => /\?v=\d+$/.test(path))); assert.equal(/\bimport\s*\(/.test(source), false);
  const previous = new Map();
  for (const name of ['localStorage', 'sessionStorage', 'indexedDB']) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, get: () => assert.fail('Conversation transport accessed browser storage.') });
  }
  t.after(() => { for (const [name, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } });
  const f = await requestFixture(t), client = f.makeClient('bob'), view = client.controller.open(f.pod.id); await view.opened;
  const created = await view.create(requestMessage('client_no_storage')); await view.history(); await view.remove(created.data.entry.id); view.close();
});

for (const phase of ['token', 'body']) {
  test(`conversation request switching accounts and Pods during a held ${phase} keeps the new view private`, { timeout: 5000 }, async t => {
    const f = await requestFixture(t);
    const firstPod = await f.competitions.createPod(f.accounts.alice, { name: 'First private Pod', displayName: 'Alice' });
    const nextPod = await f.competitions.createPod(f.accounts.bob, { name: 'Second private Pod', displayName: 'Bob' });
    const client = f.makeClient('alice');
    const first = client.controller.open(firstPod.id);
    await first.opened;
    await first.create(requestMessage('first_private_row', 'PRIVATE_FIRST_POD'));
    const entered = pending(), release = pending();
    t.after(() => release.resolve());
    if (phase === 'token') {
      const getToken = client.host.getToken;
      client.host.getToken = async lease => {
        if (lease.uid === 'alice') { entered.resolve(); await release.promise; }
        return getToken(lease);
      };
    } else {
      client.setFetch(async (path, options) => {
        const response = await client.realFetch(path, options);
        if (!path.includes(firstPod.id)) return response;
        return textResponse(response, async () => {
          const body = await response.text();
          entered.resolve(); await release.promise;
          return body;
        });
      });
    }
    const oldCalls = () => client.network.filter(call => call.url.includes(firstPod.id)).length;
    const before = oldCalls();
    const rejected = assert.rejects(phase === 'token'
      ? first.create(requestMessage('old_write_pending', 'PRIVATE_PENDING_TEXT')) : first.history(), codeIs('POD_GROUP_STALE'));
    await entered.promise;
    client.host.rotate({ uid: 'bob', targetAccountId: f.accounts.bob, profileEpoch: 2 });
    const next = client.controller.open(nextPod.id);
    const opened = await next.opened;
    assert.equal(opened.targetAccountId, f.accounts.bob);
    assert.deepEqual(opened.data.entries, []);
    release.resolve();
    await rejected;
    assert.equal(oldCalls(), before + (phase === 'body' ? 1 : 0));
    assert.equal(first.isCurrent(), false);
    assert.equal(next.isCurrent(), true);
    const own = await next.create(requestMessage('next_account_row', 'Only Bob'));
    assert.equal(own.data.podId, nextPod.id);
    assert.deepEqual((await next.history()).data.entries.map(row => row.content.text), ['Only Bob']);
  });
}

function liveFixture({ unavailable = false } = {}) {
  let lease = Object.freeze({ status: 'authorized', uid: 'viewer', targetAccountId: 'acct_viewer', sessionKey: {},
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 });
  const requests = [], connected = Promise.withResolvers(), received = [], missed = [], denied = [];
  const wire = new TextEncoder();
  let stream;
  const request = createPodGroupRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: candidate => candidate === lease,
    getAccountToken: async () => 'fixture-bearer', fetchImpl: async (path, options) => {
      requests.push({ path, options });
      if (path.endsWith('/open')) return Response.json({ targetAccountId: lease.targetAccountId, data: { podId: 'pod_live', entries: [], nextCursor: null } });
      assert.ok(path.endsWith('/conversation/events'));
      if (unavailable) return Response.json({ error: { code: 'GROUP_CONTENT_UNAVAILABLE', message: 'Unavailable.' } }, { status: 404 });
      const body = new ReadableStream({ start(controller) { stream = controller; connected.resolve(); } });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    } });
  return { opened: request.open('pod_live'), requests, received, missed, denied, connected: connected.promise,
    hooks: { onEntry: row => received.push(row), onMissed: () => missed.push(true), onClosed: () => denied.push(true) },
    write(frame, split = false) {
      const bytes = wire.encode('data: ' + JSON.stringify(frame) + '\n\n');
      const at = split ? bytes.indexOf(0xf0) + 1 : 0;
      if (at) stream.enqueue(bytes.slice(0, at));
      stream.enqueue(bytes.slice(at));
    },
    replace() { lease = { ...lease, sessionKey: {}, uid: 'other', targetAccountId: 'acct_other' }; },
  };
}
const liveMessage = { id: 'message_' + 'a'.repeat(64), kind: 'message', isMine: false, revision: 1,
  createdAt: 1, updatedAt: 1, content: { text: 'Hello 🌎' }, author: { label: 'Bob' }, actions: { edit: false, cancel: false, remove: false } };
const settleStream = () => new Promise(resolve => setImmediate(resolve));

function communityPodPage() {
  const scope = { targetAccountId: 'acct_reader', podId: 'pod_current' };
  const row = (letter, createdAt = 10, kind = 'message') => ({
    podId: scope.podId, podName: 'Friday games',
    entry: { ...liveMessage, kind, createdAt, updatedAt: createdAt, id: kind + '_' + letter.repeat(64) },
  });
  const key = ({ entry }) => 'i_' + String(entry.createdAt).padStart(16, '0') + '_' + entry.id;
  const token = letter => 'cp1.' + letter.repeat(729) + '-_';
  const page = (entries, nextCursor = null) => ({ targetAccountId: scope.targetAccountId,
    data: { entries, hasMore: Boolean(nextCursor), nextCursor } });
  return { scope, row, key, token, page };
}

test('single-Pod feed validates six discussion roots and allows filtered physical boundaries', () => {
  const { scope, row, key, token, page } = communityPodPage();
  const meetup = row('e', 10, 'plan');
  meetup.entry.kind = 'meetup';
  meetup.entry.content = { title: 'Friday game', startsAt: 1000, timeZone: 'UTC', status: 'scheduled',
    place: { kind: 'remote', label: 'Online' } };
  const rows = [row('a', 11), row('b', 10, 'post'), meetup, row('f'), row('c'), row('b')];
  const receipt = page(rows, token('a'));
  const result = validateCommunityPodPage(receipt, scope);
  assert.deepEqual(result, receipt);
  assert.notEqual(result.data.entries[0].entry, rows[0].entry);
  const next = { ...scope, cursor: receipt.data.nextCursor, previousKey: key(rows.at(-1)) };
  for (const value of [page([row('a')], token('b')), page([], token('b')), page([]), page([row('a')])]) {
    assert.deepEqual(validateCommunityPodPage(value, next), value);
  }
});

test('single-Pod feed rejects mixed scope, untrusted names, extra fields, tombstones and invalid root DTOs', () => {
  const { scope, row, page } = communityPodPage();
  const item = row('a'), entry = item.entry;
  for (const patch of [{ targetAccountId: 'acct_other' }, { podId: 'pod_other' }]) {
    assert.throws(() => validateCommunityPodPage(page([item]), { ...scope, ...patch }));
  }
  for (const patch of [{ podName: '' }, { podName: 'Archived ' }, { podName: '<b>' }, { podName: 'x'.repeat(81) },
    { owner: 'acct_private' }, { podId: 'pod_other' }, { entry: { ...entry, private: true } },
    { entry: { ...entry, author: { ...entry.author, accountId: 'acct_private' } } },
    { entry: { id: entry.id, kind: entry.kind, removed: true } }, { entry: row('a', 10, 'comment').entry }]) {
    assert.throws(() => validateCommunityPodPage(page([{ ...item, ...patch }]), scope));
  }
  const valid = page([item]);
  for (const value of [{ ...valid, extra: true }, { ...valid, data: { ...valid.data, private: true } },
    page([row('b'), { ...item, podName: 'Changed name' }]), page([...('fedcba0')].map(digit => row(digit)))]) {
    assert.throws(() => validateCommunityPodPage(value, scope));
  }
});

test('single-Pod feed checks visible order across pages independently of opaque continuation tokens', () => {
  const { scope, row, key, token, page } = communityPodPage();
  const cursor = token('d'), next = { ...scope, cursor, previousKey: key(row('d')) };
  for (const value of [page([row('d')]), page([row('e')]), page([row('a', 11)]), page([row('c'), row('c', 9)]),
    page([row('a'), row('b')]), page([row('c', 9), row('a')]), page([row('d', 8)]),
    page([], cursor), page([row('a')], cursor),
    ...[null, true, 0].map(hasMore => ({ ...page([]), data: { ...page([]).data, hasMore } })),
    { ...page([]), data: { entries: [], hasMore: false, nextCursor: token('a') } }]) {
    assert.throws(() => validateCommunityPodPage(value, next));
  }
  for (const previousKey of ['', true, key(row('a', 10, 'comment')), key(row('d', 8_640_000_000_000_001)), 'i_1_' + row('a').entry.id]) {
    assert.throws(() => validateCommunityPodPage(page([]), { ...next, previousKey }));
  }
});

test('single-Pod feed accepts only exact opaque cp1 cursors on requests and receipts', () => {
  const { scope, row, key, token, page } = communityPodPage();
  const raw = 'pd1.' + Buffer.from(JSON.stringify({ podId: scope.podId, direction: 'desc', key: key(row('a')) })).toString('base64url');
  for (const cursor of [raw, '', false, token('A').slice(0, -1), token('A') + 'a', token('A').replace('-', '+')]) {
    assert.throws(() => validateCommunityPodPage(page([]), { ...scope, cursor }));
    assert.throws(() => validateCommunityPodPage(page([], cursor), scope));
  }
  const receipt = page([row('a')], token('A'));
  assert.deepEqual(validateCommunityPodPage(receipt, { ...scope, cursor: token('B'), previousKey: null }), receipt);
});

function audienceFixture(t, create = createPodDiscussionsRequest) {
  const lease = { status: 'authorized', uid: 'viewer', targetAccountId: 'acct_viewer', sessionKey: {},
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const streams = [], pages = [], entries = [], missed = [], closed = [];
  const hooks = { onEntry: row => entries.push(row), onMissed: () => missed.push(true), onClosed: () => closed.push(true) };
  const f = { streams, pages, entries, missed, closed, hooks, token: 'first_a-b' };
  const request = create({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
    getAccountToken: async () => 'fixture', fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      if (url.endsWith('/events')) {
        const stream = { body, init };
        streams.push(stream);
        if (f.reject) return new Response('Denied', { status: 409 });
        return new Response(new ReadableStream({ start(controller) {
          stream.emit = event => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
          stream.end = () => controller.close();
        } }), { headers: { 'content-type': 'text/event-stream' } });
      }
      pages.push(init);
      if (f.meetup) {
        f.readPath = url;
        return Response.json({ targetAccountId: lease.targetAccountId, data: f.meetup },
          { headers: { 'x-pod-audience': f.token } });
      }
      const parentId = /\/posts\/([^/]+)\/comments/.exec(url)?.[1];
      const data = { podId: 'pod_live', entries: [], nextCursor: null, ...(parentId ? { parentId, parentRemoved: false } : {}) };
      return Response.json({ targetAccountId: lease.targetAccountId, data },
        { headers: f.token === null ? {} : { 'x-pod-audience': f.token } });
    } });
  f.open = options => {
    const handle = request.open('pod_live', options);
    t.after(() => handle.close());
    return handle;
  };
  return f;
}

test('Community meetup opens exactly one current scheduled plan with scoped live authorization', async t => {
  const f = audienceFixture(t), podId = 'pod_live', planId = 'plan_' + 'e'.repeat(64);
  const entry = { ...liveMessage, id: planId, kind: 'meetup', content: requestMeeting() };
  const options = { planId, revision: 1 };
  f.meetup = { podId, entry };
  const handle = f.open(options);
  assert.deepEqual((await handle.opened).data, { podId, entries: [entry], nextCursor: null });
  assert.equal(f.readPath, '/api/competitions/pods/pod_live/discussions/meetup');
  assert.deepEqual(JSON.parse(f.pages[0].body), { targetAccountId: 'acct_viewer', ...options });
  assert.equal(f.pages[0].headers['x-pod-audience'], '1');
  const subscription = handle.subscribe({}, f.hooks);
  await settleStream();
  assert.deepEqual(f.streams[0].body, { targetAccountId: 'acct_viewer', audience: [f.token] });
  subscription.close();
  for (const bad of [{ planId }, { ...options, revision: 0 }, { ...options, limit: 1 }, { ...options, planId: liveMessage.id }])
    await assert.rejects(f.open(bad).opened);
  assert.equal(f.pages.length, 1);
  for (const data of [{ podId, entry, extra: true }, { podId: 'pod_other', entry }, { podId, entry: liveMessage },
    { podId, entry: { ...entry, id: 'plan_' + 'a'.repeat(64) } }, { podId, entry: { ...entry, revision: 2 } },
    { podId, entry: { ...entry, content: { ...entry.content, status: 'cancelled' } } }]) {
    f.meetup = data;
    await assert.rejects(f.open(options).opened);
  }
});

test('Pod audience receipts follow pages, comments and live rows without stale hooks or subscription loops', async t => {
  const parentId = 'post_' + 'b'.repeat(64);
  for (const create of [createPodDiscussionsRequest, createPodFeedRequest]) {
    const f = audienceFixture(t, create), handle = f.open();
    assert.deepEqual((await handle.opened).data, { podId: 'pod_live', entries: [], nextCursor: null });
    const subscription = handle.subscribe({ parentId }, f.hooks);
    await settleStream();
    const original = f.streams[0];
    assert.deepEqual(original.body, { targetAccountId: 'acct_viewer', parentId, audience: ['first_a-b'] });
    original.emit({ type: 'ready' });
    const post = { ...liveMessage, id: parentId, kind: 'post' };
    original.emit({ type: 'entry', entry: post, audience: 'second' });
    await settleStream();
    assert.deepEqual(f.entries, [post]);
    assert.equal(f.streams.length, 1);
    f.token = 'third';
    await handle.comments(parentId);
    await settleStream();
    assert.equal(original.init.signal.aborted, true);
    const replacement = f.streams[1];
    assert.deepEqual(replacement.body, { ...original.body, audience: ['first_a-b', 'second', 'third'] });
    original.emit({ type: 'closed' });
    replacement.emit({ type: 'ready' });
    await handle.history();
    await settleStream();
    assert.deepEqual(f.closed, []);
    assert.deepEqual(f.missed, [true]);
    assert.equal(f.streams.length, 2);
    assert.ok(!replacement.init.signal.aborted);
    assert.ok(f.pages.every(page => !Object.hasOwn(JSON.parse(page.body), 'audience')));
    assert.ok([...f.pages, ...f.streams.map(s => s.init)].every(init => init.headers['x-pod-audience'] === '1'));
    subscription.close();
    assert.ok(replacement.init.signal.aborted);
    handle.subscribe({}, f.hooks);
    await settleStream();
    assert.deepEqual(f.streams[2].body, { targetAccountId: 'acct_viewer', audience: ['first_a-b', 'second', 'third'] });
    f.token = null;
    const fresh = f.open();
    await fresh.opened;
    fresh.subscribe({}, f.hooks);
    await settleStream();
    assert.deepEqual(f.streams[3].body, { targetAccountId: 'acct_viewer' });
  }
});

test('Pod audience reconnect snapshots live entries and pages received during backoff once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = audienceFixture(t, createPodGroupRequest), handle = f.open();
  await handle.opened;
  handle.subscribe({}, f.hooks);
  await settleStream();
  const original = f.streams[0];
  original.emit({ type: 'ready' });
  original.emit({ type: 'entry', entry: liveMessage, audience: 'live' });
  original.end();
  await settleStream();
  f.token = 'page';
  await handle.history();
  assert.equal(f.streams.length, 1);
  t.mock.timers.tick(1000); await settleStream();
  assert.deepEqual(f.entries, [liveMessage]);
  assert.deepEqual(f.missed, [true]);
  assert.equal(f.streams.length, 2);
  assert.deepEqual(f.streams[1].body.audience, ['first_a-b', 'live', 'page']);
});

test('Pod audience invalid pages, invalid live receipts and rejected streams retire the visit', async t => {
  for (const token of ['', 'bad.token', 'A'.repeat(6145)]) {
    const f = audienceFixture(t);
    f.token = token;
    const handle = f.open();
    await assert.rejects(handle.opened);
    assert.equal(handle.isCurrent(), false);
  }
  for (const source of ['event', 'page', 'rejection']) {
    const f = audienceFixture(t), handle = f.open();
    await handle.opened;
    f.reject = source === 'rejection';
    handle.subscribe({}, f.hooks); await settleStream();
    if (source === 'event') {
      f.streams[0].emit({ type: 'ready' });
      f.streams[0].emit({ type: 'entry', entry: liveMessage, audience: null });
    } else if (source === 'page') {
      f.token = 'a,b';
      await assert.rejects(handle.history());
    }
    await settleStream();
    assert.equal(handle.isCurrent(), false);
    assert.deepEqual(f.entries, []);
    assert.deepEqual(f.missed, []);
    assert.deepEqual(f.closed, [true]);
    assert.ok(f.streams[0].init.signal.aborted);
  }
});

test('Pod audience caps count unique tokens and the entire serialized array before exposing a live entry', async t => {
  for (const tokens of [Array.from({ length: 256 }, (_, i) => 't' + i),
    ['a', 'b', 'c', 'd', 'e'].map((letter, i) => letter.repeat(6144 - (i === 4 ? 16 : 0)))]) {
    const f = audienceFixture(t), handle = f.open();
    f.token = null;
    await handle.opened;
    f.token = tokens[0]; await handle.history();
    handle.subscribe({}, f.hooks); await settleStream();
    const stream = f.streams[0];
    stream.emit({ type: 'ready' });
    for (const audience of tokens) stream.emit({ type: 'entry', entry: liveMessage, audience });
    await settleStream();
    assert.equal(f.entries.length, tokens.length);
    assert.equal(handle.isCurrent(), true);
    stream.emit({ type: 'entry', entry: liveMessage, audience: 'overflow' });
    await settleStream();
    assert.equal(f.entries.length, tokens.length);
    assert.deepEqual(f.closed, [true]);
    assert.equal(handle.isCurrent(), false);
  }
});

test('foreground request consumes split UTF-8 frames from a credential-free URL and performs zero history reads', async () => {
  const f = liveFixture(); await f.opened.opened;
  try {
    f.opened.subscribe({}, f.hooks); await f.connected;
    f.write({ type: 'ready' }); f.write({ type: 'entry', entry: liveMessage }, true); await settleStream();
    assert.deepEqual(f.received, [liveMessage]);
    assert.equal(f.requests.length, 2);
    const { path, options } = f.requests[1];
    assert.equal(path, '/api/competitions/pods/pod_live/conversation/events');
    assert.equal(options.method, 'POST'); assert.equal(options.headers.authorization, 'Bearer fixture-bearer');
    assert.equal(options.body, '{"targetAccountId":"acct_viewer"}'); assert.equal(options.cache, 'no-store');
    f.write({ type: 'entry', entry: { ...liveMessage, ownerId: 'acct_private' } }); await settleStream();
    assert.equal(f.received.length, 1); assert.equal(f.missed.length, 1);
    f.opened.close(); assert.equal(options.signal.aborted, true);
  } finally { f.opened.close(); }
});

test('foreground request account replacement during a held read releases no previous-view row', async () => {
  const f = liveFixture(); await f.opened.opened;
  try {
    f.opened.subscribe({}, f.hooks); await f.connected;
    f.write({ type: 'ready' }); await settleStream();
    f.replace(); f.write({ type: 'entry', entry: liveMessage }); await settleStream();
    assert.deepEqual(f.received, []); assert.equal(f.opened.isCurrent(), false);
    assert.equal(f.requests[1].options.signal.aborted, true); assert.deepEqual(f.denied, [true]); assert.deepEqual(f.missed, []);
  } finally { f.opened.close(); }
});


test('foreground reconnect opens only the event stream and leaves manual history to the viewer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = liveFixture(); await f.opened.opened;
  try {
    f.opened.subscribe({}, f.hooks); await f.connected;
    f.write({ type: 'ready' }); f.write({ type: 'unknown' }); await settleStream();
    assert.equal(f.missed.length, 1); assert.equal(f.requests.length, 2);
    t.mock.timers.tick(1000); await settleStream();
    assert.deepEqual(f.requests.map(r => r.path.split('/').at(-1)), ['open', 'events', 'events']);
    f.write({ type: 'ready' }); f.write({ type: 'entry', entry: liveMessage }); await settleStream();
    assert.deepEqual(f.received, [liveMessage]);
    f.write({ type: 'closed' }); await settleStream(); t.mock.timers.tick(60000);
    assert.equal(f.opened.isCurrent(), false); assert.equal(f.denied.length, 1); assert.equal(f.requests.length, 3);
  } finally { f.opened.close(); }
});

test('Private invitation ambiguity retries the frozen plan, player and version; account switch discards a held response', async t => {
  const f = await requestFixture(t), client = f.makeClient('alice');
  const handle = client.controller.open(f.pod.id); await handle.opened;
  const planId = 'plan_' + 'd'.repeat(64), input = { memberId: 'member_bob', operation: 'invite',
    planRevision: 3, expectedVersion: 11, requestId: 'private_invite_11' };
  const reply = { targetAccountId: f.accounts.alice, data: { podId: f.pod.id, planId, planRevision: 3, memberId: 'member_bob', state: 'invited', version: 12 } };
  const gate = pending(), reached = pending(); const before = client.network.length;
  client.setFetch(async () => { reached.resolve(); await gate.promise; return Response.json({ ...reply, data: { ...reply.data, memberId: 'member_other' } }); });
  const saving = handle.changeChallenge(planId, input); await reached.promise;
  input.memberId = 'member_other'; input.planRevision = 4; input.requestId = 'replacement_attempt';
  await assert.rejects(handle.retry(), codeIs('POD_GROUP_BUSY'));
  gate.resolve(); await assert.rejects(saving, codeIs('POD_GROUP_UNKNOWN'));
  assert.equal(client.network.length, before + 1);
  client.setFetch(async () => Response.json(reply));
  assert.deepEqual(await handle.retry(), reply);
  assert.equal(client.network.at(-1).body, client.network.at(-2).body);
  const wait = pending(), started = pending();
  client.setFetch(async () => { started.resolve(); await wait.promise; return Response.json(reply); });
  const reading = handle.challengeState(planId, { planRevision: 3, memberId: 'member_bob' }); await started.promise;
  client.host.rotate({ uid: 'bob', targetAccountId: f.accounts.bob });
  wait.resolve(); await assert.rejects(reading, codeIs('POD_GROUP_STALE')); assert.equal(handle.isCurrent(), false);
});

test('Conversation client opens directly on a bounded recent page and continues with its frozen target', async t => {
  const f = await requestFixture(t), sender = f.makeClient('alice').controller.open(f.pod.id);
  await sender.opened;
  for (const id of ['first', 'second']) await sender.create({ ...requestMessage(), createRequestId: 'history_open_' + id });
  const client = f.makeClient('bob'), receiver = client.controller.open(f.pod.id, { limit: 1, latest: true });
  const first = await receiver.opened;
  assert.equal(client.network.length, 1);
  assert.deepEqual(JSON.parse(client.network[0].body), { limit: 1, latest: true });
  const next = await receiver.history({ direction: 'desc', limit: 1, cursor: first.data.nextCursor });
  assert.equal(next.targetAccountId, f.accounts.bob);
  assert.notEqual(first.data.entries[0].id, next.data.entries[0].id);
  receiver.close(); sender.close();
});

test('Messages refuses a repeated physical continuation and permits retry from the same boundary', async t => {
  const f = await requestFixture(t), client = f.makeClient('bob'), h = client.controller.open(f.pod.id); await h.opened;
  const cursor = 'pg1.' + Buffer.from(JSON.stringify({ podId: f.pod.id, direction: 'desc',
    key: 'i_0000000000000500_message_' + 'd'.repeat(64) })).toString('base64url');
  client.setFetch(async () => Response.json({ targetAccountId: f.accounts.bob, data: { podId: f.pod.id, entries: [], nextCursor: cursor } }));
  await assert.rejects(h.history({ direction: 'desc', cursor }), codeIs('POD_GROUP_UNAVAILABLE'));
  client.setFetch(async () => Response.json({ targetAccountId: f.accounts.bob, data: { podId: f.pod.id, entries: [], nextCursor: null } }));
  assert.equal((await h.history({ direction: 'desc', cursor })).data.nextCursor, null); h.close();
});

test('private challenge stream forwards only exact hint frames and keeps the Pod lease after closure', async () => {
  const lease = { status: 'authorized', uid: 'one', sessionKey: {}, hostEpoch: 1, profileEpoch: 1,
    targetAccountId: 'acct_one', viewGeneration: 1 };
  const podId = 'pod_fixture', id = 'challenge_' + 'a'.repeat(64), delivered = [], completed = pending();
  let malformed = false;
  const requests = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: access => access === lease,
    getAccountToken: async () => 'fixture-token', fetchImpl: async (url, options) => {
      if (!url.endsWith('/events')) return new Response(JSON.stringify({ targetAccountId: 'acct_one', data: { podId, entries: [], nextCursor: null } }));
      assert.equal(url, '/api/competitions/pods/' + podId + '/conversation/friendly-challenges/' + id + '/events');
      assert.equal(options.body, JSON.stringify({ targetAccountId: 'acct_one' }));
      assert.equal(options.credentials, 'omit');
      const frames = malformed ? 'data: {"type":"ready"}\n\ndata: {"type":"refresh","body":"PRIVATE"}\n\n'
        : 'data: {"type":"ready"}\n\n: keepalive\n\ndata: {"type":"refresh"}\n\ndata: {"type":"closed"}\n\ndata: {"type":"refresh"}\n\n';
      return new Response(frames, { headers: { 'content-type': 'text/event-stream' } });
    } });
  const handle = requests.open(podId); await handle.opened;
  handle.friendly.subscribe(id, {
    onReady: () => delivered.push('ready'), onRefresh: () => delivered.push('refresh'),
    onClosed: () => { delivered.push('closed'); completed.resolve(); }, onUnavailable: noTransportCall,
  });
  await completed.promise;
  assert.deepEqual(delivered, ['ready', 'refresh', 'closed']);
  assert.equal(handle.isCurrent(), true);

  malformed = true;
  const fallback = pending();
  handle.friendly.subscribe(id, {
    onReady: () => delivered.push('ready-again'), onRefresh: noTransportCall, onClosed: noTransportCall,
    onUnavailable: fallback.resolve,
  });
  await fallback.promise;
  assert.deepEqual(delivered, ['ready', 'refresh', 'closed', 'ready-again']);
  assert.equal(handle.isCurrent(), true);
  handle.close();
});


test('a Pod post report sends only the scoped reason and revision', async () => {
  const lease = { status: 'authorized', uid: 'alice', targetAccountId: 'acct_alice', sessionKey: {},
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const podId = 'pod_fixture', id = 'post_' + 'c'.repeat(64), reportId = 'report_' + 'b'.repeat(64), calls = [];
  const handle = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
    getAccountToken: async () => 'fixture', fetchImpl: async (url, options) => {
      const opening = url.endsWith('/open');
      if (!opening) calls.push({ url, body: JSON.parse(options.body) });
      return Response.json({ targetAccountId: lease.targetAccountId, data: opening ? { podId, entries: [], nextCursor: null }
        : { podId, report: { id: reportId, state: 'open' } } });
    } }).open(podId);
  await handle.opened;
  const input = { reason: 'spam', requestId: 'post_report_001', observedRevision: 2 };
  await assert.rejects(handle.report(id, { ...input, parentId: id }));
  assert.equal((await handle.report(id, input)).data.report.id, reportId);
  assert.deepEqual(calls, [{ url: '/api/competitions/pods/' + podId + '/discussions/reports', body: { targetAccountId: lease.targetAccountId, id, ...input } }]);
  handle.close();
});


test('an unavailable conversation stream retires the view without scheduling a reconnect', async () => {
  const f = liveFixture({ unavailable: true });
  await f.opened.opened;
  f.opened.subscribe({}, f.hooks);
  await settleStream();
  assert.deepEqual(f.denied, [true]);
  assert.equal(f.opened.isCurrent(), false);
  assert.deepEqual(f.missed, []);
});

test('Pod audience protection cannot silently disappear partway through a visit', async t => {
  for (const source of ['entry', 'history']) {
    const f = audienceFixture(t), handle = f.open();
    await handle.opened;
    handle.subscribe({}, f.hooks); await settleStream();
    if (source === 'entry') {
      f.streams[0].emit({ type: 'ready' });
      f.streams[0].emit({ type: 'entry', entry: liveMessage });
    } else {
      f.token = null;
      await assert.rejects(handle.history());
    }
    await settleStream();
    assert.equal(handle.isCurrent(), false);
    assert.deepEqual(f.entries, []);
    assert.deepEqual(f.closed, [true]);
  }
});
