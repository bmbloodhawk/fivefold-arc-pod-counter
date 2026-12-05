import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { once } from 'node:events';
import { createRealtimeServer } from '../src/app.js';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { Competitions, competitionStoreForEnvironment } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { createPodGroupRequest } from '../../client/pod-group-request.mjs';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const config = '/api/competitions/config';
const conversation = (id, action) => `/api/competitions/pods/${id}/conversation/${action}`;
const message = (targetAccountId, text) => ({ targetAccountId, kind: 'message', createRequestId: randomUUID(), content: { text } });

async function fixture(t) {
  const database = await startCompetitionRestFixture();
  t.after(() => database.close());
  const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  ledger.accessToken = async () => 'local-fixture-only';
  const accountStore = accountHistoryStoreForEnvironment(ledger, 'staging');
  const competitionStore = competitionStoreForEnvironment(ledger, 'staging');
  const accountHistory = new AccountHistory({ store: accountStore });
  const registry = new PodGroupRegistry({ store: competitionStore });
  const setups = new TrackerSetupStore({ store: accountStore, authorize: () => false });
  const privacy = { registry, setups };
  const competitionEraser = new Competitions({ store: competitionStore, podOwnershipEnabled: true, podContentEraser: registry });
  const alice = await accountHistory.ensureAccount('alice');
  const bob = await accountHistory.ensureAccount('bob');
  const pod = await competitionEraser.createPod(alice, { name: 'Friday Pod', displayName: 'Alice' });
  const invite = await competitionEraser.invite(alice, 'pod', pod.id);
  await competitionEraser.joinPod(bob, invite.token, { displayName: 'Bob' });

  async function open(options = {}) {
    const { server } = createRealtimeServer({
      appEnv: 'staging', autoRecoverRooms: false, accountHistory,
      accountVerifier: { verify: async token => {
        if (!['alice', 'bob', 'carol', 'outsider'].includes(token)) throw Object.assign(new Error('Unauthorized'), { status: 401 });
        return { providerSubject: token };
      } },
      competitionStore, competitionEraser, podContentPrivacy: privacy, podConversationEnabled: true, ...options,
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, { method = 'GET', token = 'alice', input, headers } = {}) => {
      const response = await fetch(origin + path, { method, headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
      }, body: input === undefined ? undefined : JSON.stringify(input) });
      const body = await response.text();
      return { status: response.status, cache: response.headers.get('cache-control'), data: body ? JSON.parse(body) : null };
    };
    return Object.assign(request, { origin });
  }
  return { open, ledger, accountHistory, competitionStore, registry, alice, bob, pod: pod.id, databaseCalls: database.calls,
    joinMember: (account, displayName) => competitionEraser.joinPod(account, invite.token, { displayName }) };
}

test('App mounts the actual conversation only with working privacy and checks the current member', async t => {
  const f = await fixture(t);
  const request = await f.open();
  assert.equal((await request(config, { token: null })).data.podConversationEnabled, true);
  const path = conversation(f.pod, 'open');
  assert.equal((await request(path, { method: 'POST', input: {}, token: null })).status, 401);
  assert.equal((await request(path, { method: 'POST', input: {}, headers: { 'x-event-viewer-token': 'spectator' } })).status, 403);
  assert.notEqual((await request(path, { method: 'POST', input: {}, token: 'outsider' })).status, 200);
  assert.equal(await f.accountHistory.existingAccount('outsider'), null);
  const opened = await request(path, { method: 'POST', input: {} });
  assert.equal(opened.status, 200);
  assert.equal(opened.cache, 'no-store');
  assert.equal(opened.data.targetAccountId, f.alice);
  const created = await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'See you Friday') });
  assert.equal(created.status, 201);
  const history = await request(conversation(f.pod, 'history'), { method: 'POST', token: 'bob', input: { targetAccountId: f.bob } });
  assert.equal(history.status, 200);
  assert.deepEqual(history.data.data.entries.map(row => row.content.text), ['See you Friday']);
  assert.equal((await request(conversation(f.pod, 'history'), { method: 'POST', token: 'bob', input: { targetAccountId: f.alice } })).status, 409);
});

test('actual app mutations publish freshly authorized Discussions edits and anonymous removed roots', { timeout: 20000 }, async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const created = await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'PRIVATE_ROOT_BEFORE_EDIT') });
  const root = created.data.data.entry, parentPath = `/api/competitions/pods/${f.pod}/feed/posts/${root.id}/comments`;
  assert.equal((await request(parentPath, { method: 'POST', token: 'bob', input: { targetAccountId: f.bob, createRequestId: randomUUID(), content: { text: 'Independent reply' } } })).status, 201);
  const controller = new AbortController(); t.after(() => controller.abort());
  const stream = await fetch(request.origin + `/api/competitions/pods/${f.pod}/discussions/events`, { method: 'POST', signal: controller.signal,
    headers: { authorization: 'Bearer bob', 'content-type': 'application/json' }, body: JSON.stringify({ targetAccountId: f.bob, parentId: root.id }) });
  assert.equal(stream.status, 200); const reader = stream.body.getReader(), decoder = new TextDecoder(); let buffer = '';
  async function nextEntry() {
    const timeout = setTimeout(() => controller.abort(), 3000);
    try { for (;;) {
      let cut; while ((cut = buffer.indexOf('\n\n')) !== -1) { const frame = JSON.parse(buffer.slice(0, cut).replace(/^data: /, '')); buffer = buffer.slice(cut + 2); if (frame.type === 'entry') return frame.entry; }
      const value = await reader.read(); if (value.done) throw new Error('Live stream ended before mutation delivery'); buffer += decoder.decode(value.value, { stream: true });
    } } finally { clearTimeout(timeout); }
  }
  const editedFrame = nextEntry();
  const edited = await request(conversation(f.pod, 'entries/' + root.id), { method: 'PATCH', input: { targetAccountId: f.alice, requestId: randomUUID(), expectedRevision: 1, content: { text: 'Edited root' } } });
  assert.equal(edited.status, 200); assert.equal((await editedFrame).content.text, 'Edited root');
  const removedFrame = nextEntry();
  assert.equal((await request(conversation(f.pod, 'entries/' + root.id), { method: 'DELETE', input: { targetAccountId: f.alice } })).status, 200);
  assert.deepEqual(await removedFrame, { id: root.id, kind: 'message', removed: true });
  controller.abort(); await reader.cancel().catch(() => {}); reader.releaseLock();
});

test('An incompatible injected Pod domain cannot advertise or expose Conversation', async t => {
  const f = await fixture(t);
  const request = await f.open({ competitions: new Competitions({ store: f.competitionStore }) });
  assert.equal((await request(config, { token: null })).data.podConversationEnabled, false);
  assert.equal((await request(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
  assert.equal((await request('/health', { token: null })).status, 200);
});

test('Disabling Conversation leaves canonical account and Pod cleanup active', async t => {
  const f = await fixture(t);
  const enabled = await f.open();
  for (const [token, target] of [['alice', f.alice], ['bob', f.bob]]) {
    assert.equal((await enabled(conversation(f.pod, 'entries'), {
      method: 'POST', token, input: message(target, `${token}'s message`),
    })).status, 201);
  }
  const disabled = await f.open({ podConversationEnabled: false });
  assert.equal((await disabled(config, { token: null })).data.podConversationEnabled, false);
  assert.equal((await disabled(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
  const wholeExport = await disabled('/api/account/export', { headers: { 'x-account-target': f.bob }, token: 'bob' });
  assert.equal(wholeExport.status, 200);
  assert.deepEqual(wholeExport.data.sections, { podContent: true });
  assert.equal((await disabled('/api/account/export', { token: 'bob', headers: { 'x-account-target': f.alice } })).status, 409);
  const sectionPath = '/api/account/export/pod-content';
  const ownedPage = await disabled(sectionPath, { method: 'POST', token: 'bob', input: { targetAccountId: f.bob } });
  assert.equal(ownedPage.status, 200);
  assert.equal(ownedPage.cache, 'no-store');
  assert.deepEqual(ownedPage.data.data.entries.map(row => row.content.text), ["bob's message"]);
  assert.equal((await disabled('/api/account', { method: 'DELETE', token: 'bob', input: {
    deletionId: randomUUID(), targetAccountId: f.bob,
  } })).status, 204);
  const remaining = await enabled(conversation(f.pod, 'history'), { method: 'POST', input: { targetAccountId: f.alice } });
  assert.deepEqual(remaining.data.data.entries.map(row => row.content.text), ["alice's message"]);
  let deleted;
  for (let attempt = 0; attempt < 4; attempt++) {
    deleted = await disabled(`/api/competitions/pod/${f.pod}`, { method: 'DELETE', input: { confirmationName: 'Friday Pod' } });
    if (deleted.status !== 409) break;
    assert.equal(deleted.data.error.code, 'POD_DELETION_PENDING');
  }
  assert.equal(deleted.status, 200);
  assert.equal((await enabled(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
});

test('Conversation limits private writes by verified account and resets the window', async t => {
  const f = await fixture(t);
  let now = 1_900_000_000_000;
  const request = await f.open({ now: () => now });
  const entries = conversation(f.pod, 'entries');
  for (let attempt = 0; attempt < 20; attempt++) {
    assert.equal((await request(entries, { method: 'POST', input: {} })).status, 400);
  }
  const limited = await request(entries, { method: 'POST', input: message(f.alice, 'over limit') });
  assert.equal(limited.status, 429);
  assert.equal(limited.cache, 'no-store');
  assert.equal((await request(entries, { method: 'POST', token: 'bob', input: {} })).status, 400);
  const read = await request(conversation(f.pod, 'open'), { method: 'POST', input: {} });
  assert.equal(read.status, 200);
  assert.deepEqual(read.data.data.entries, []);
  now += 60_000;
  assert.equal((await request(entries, { method: 'POST', input: message(f.alice, 'ready again') })).status, 201);
});

test('Two actual Conversation clients post and read a meetup through the mounted app', async t => {
  const f = await fixture(t);
  const { origin } = await f.open();
  const client = (uid, targetAccountId) => {
    const lease = { status: 'authorized', uid, targetAccountId, sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
    return createPodGroupRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease,
      getAccountToken: async () => uid, fetchImpl: (path, init) => fetch(origin + path, init) });
  };
  const author = client('alice', f.alice).open(f.pod);
  assert.equal((await author.opened).targetAccountId, f.alice);
  const entry = await author.create({ kind: 'meetup', createRequestId: randomUUID(), content: {
    title: 'Saturday Commander', startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles',
    place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled',
  } });
  const viewer = client('bob', f.bob).open(f.pod);
  const history = await viewer.opened;
  assert.equal(history.data.entries[0].id, entry.data.entry.id);
  assert.equal(history.data.entries[0].content.title, 'Saturday Commander');
  assert.equal(history.data.entries[0].actions.edit, false);
  await author.cancel(entry.data.entry.id, { requestId: randomUUID(), expectedRevision: 1 });
  assert.equal((await viewer.history()).data.entries[0].content.status, 'cancelled');
  author.close(); viewer.close();
});

test('Mounted Feed persists posts and independent replies across server instances and denies nonmembers', async t => {
  const f = await fixture(t);
  const disabled = await f.open();
  const base = `/api/competitions/pods/${f.pod}/feed`;
  const call = (request, token, path, input, method = 'POST') => request(base + path, { method, token, input });
  assert.equal((await disabled(config)).data.podFeedEnabled, false);
  assert.equal((await call(disabled, 'alice', '/open', {})).status, 404);
  const first = await f.open({ podFeedEnabled: true });
  assert.equal((await first(config)).data.podFeedEnabled, true);
  const outsider = await f.accountHistory.ensureAccount('outsider');
  const other = { targetAccountId: outsider };
  assert.equal((await call(first, 'outsider', '/open', {})).status, 403);
  const alice = { targetAccountId: f.alice }, bob = { targetAccountId: f.bob };
  const post = { ...alice, createRequestId: randomUUID(), content: { text: 'Bring your new deck?' } };
  const sent = await call(first, 'alice', '/posts', post);
  assert.equal(sent.status, 201); assert.equal(sent.cache, 'no-store');
  const parent = sent.data.data.entry.id, path = '/posts/' + parent, thread = path + '/comments';
  assert.match(parent, /^post_[a-f0-9]{64}$/);
  assert.equal((await call(first, 'alice', '/posts', post)).data.data.entry.id, parent);
  const reply = { ...bob, createRequestId: randomUUID(), content: { text: 'I can bring two.' } };
  const saved = await call(first, 'bob', thread, reply);
  assert.equal(saved.status, 201); assert.equal(saved.data.data.parentId, parent);
  const id = saved.data.data.entry.id; assert.match(id, /^comment_[a-f0-9]{64}$/);
  const second = await f.open({ podFeedEnabled: true });
  const read = await call(second, 'bob', '/open', {}); assert.equal(read.data.targetAccountId, f.bob);
  assert.deepEqual(read.data.data.entries.map(row => [row.id, row.content.text]), [[parent, post.content.text]]);
  const replies = await call(second, 'alice', thread + '/history', alice);
  assert.deepEqual(replies.data.data.entries.map(row => [row.id, row.parentId, row.content.text]), [[id, parent, reply.content.text]]);
  assert.equal(replies.data.data.parentRemoved, false);
  assert.equal((await call(second, 'outsider', thread + '/history', other)).status, 403);
  assert.equal((await call(second, 'outsider', thread, { ...reply, ...other })).status, 403);
  assert.equal((await call(second, 'bob', path, bob, 'DELETE')).status, 403);
  const badThread = '/posts/post_' + '0'.repeat(64) + '/comments';
  assert.notEqual((await call(second, 'bob', badThread + '/' + id, bob, 'DELETE')).status, 200);
  const changed = await call(second, 'bob', thread + '/' + id, { ...bob, requestId: randomUUID(), expectedRevision: 1, content: { text: 'Three decks.' } }, 'PATCH');
  assert.equal(changed.status, 200); assert.equal(changed.data.data.entry.revision, 2);
  assert.equal((await call(second, 'alice', path, alice, 'DELETE')).status, 200);
  const remaining = await call(first, 'bob', thread + '/history', bob);
  assert.equal(remaining.data.data.parentRemoved, true); assert.equal(remaining.data.data.entries[0].content.text, 'Three decks.');
  assert.deepEqual((await call(first, 'bob', '/history', bob)).data.data.entries, [{ id: parent, kind: 'post', removed: true }]);
  assert.notEqual((await call(first, 'bob', thread, { ...reply, createRequestId: randomUUID() })).status, 201);
  const owned = await disabled('/api/account/export/pod-content', { method: 'POST', token: 'bob', input: bob });
  assert.equal(owned.status, 200);
  assert.deepEqual(owned.data.data.entries.map(row => [row.kind, row.parentId, row.id, row.content.text]), [['comment', parent, id, 'Three decks.']]);
  assert.deepEqual((await first(conversation(f.pod, 'history'), { method: 'POST', input: alice })).data.data.entries, []);
  assert.equal((await call(first, 'alice', thread + '/' + id, alice, 'DELETE')).status, 200);
  assert.deepEqual((await call(second, 'bob', thread + '/history', bob)).data.data.entries, []);
});

test('Privacy-only mode erases a closed account’s post and keeps a different member’s owned reply until Pod deletion', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true, podConversationEnabled: false });
  const path = `/api/competitions/pods/${f.pod}/feed`;
  const create = (url, token, targetAccountId, text) => request(url, { method: 'POST', token,
    input: { targetAccountId, createRequestId: randomUUID(), content: { text } } });
  const saved = await create(path + '/posts', 'bob', f.bob, 'A departing member’s post');
  assert.equal(saved.status, 201);
  const parent = saved.data.data.entry.id, thread = path + '/posts/' + parent + '/comments';
  assert.equal((await create(thread, 'alice', f.alice, 'My independent reply')).status, 201);
  const privacy = await f.open({ podFeedEnabled: false, podConversationEnabled: false });
  assert.equal((await privacy('/api/account', { method: 'DELETE', token: 'bob',
    input: { deletionId: randomUUID(), targetAccountId: f.bob } })).status, 204);
  const feed = await request(path + '/open', { method: 'POST', input: {} });
  assert.deepEqual(feed.data.data.entries, [{ id: parent, kind: 'post', removed: true }]);
  const read = await request(thread + '/history', { method: 'POST', input: { targetAccountId: f.alice } });
  assert.equal(read.data.data.parentRemoved, true); assert.equal(read.data.data.entries[0].content.text, 'My independent reply');
  assert.notEqual((await create(thread, 'alice', f.alice, 'New reply after parent closure')).status, 201);
  const exportOwned = () => privacy('/api/account/export/pod-content', { method: 'POST', input: { targetAccountId: f.alice } });
  const before = await exportOwned();
  assert.equal(before.data.data.entries[0].parentId, parent);
  let deleted;
  for (let i = 0; i < 4; i++) {
    deleted = await privacy(`/api/competitions/pod/${f.pod}`, { method: 'DELETE', input: { confirmationName: 'Friday Pod' } });
    if (deleted.status !== 409) break;
    assert.equal(deleted.data.error.code, 'POD_DELETION_PENDING');
  }
  assert.equal(deleted.status, 200);
  assert.equal((await request(path + '/open', { method: 'POST', input: {} })).status, 404);
  assert.deepEqual((await exportOwned()).data.data.entries, []);
});

test('Warm Feed and Comments acknowledgements and subsequent history reads are measured separately on loopback', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const feed = `/api/competitions/pods/${f.pod}/feed`;
  const samples = {};
  async function timed(name, path, token, body, expected, sample) {
    const start = performance.now(), calls = f.databaseCalls.length;
    const response = await request(path, { method: 'POST', token, input: body });
    const ms = Math.round((performance.now() - start) * 10) / 10;
    assert.equal(response.status, expected);
    if (sample) (samples[name] ??= []).push({ ms, databaseRequests: f.databaseCalls.length - calls });
    return response.data.data;
  }
  for (let i = 0; i < 4; i++) {
    const sample = i > 0;
    const post = await timed('postAck', feed + '/posts', 'alice', { targetAccountId: f.alice,
      createRequestId: randomUUID(), content: { text: 'Warm feed ' + i } }, 201, sample);
    const thread = feed + '/posts/' + post.entry.id + '/comments';
    const reply = await timed('commentAck', thread, 'bob', { targetAccountId: f.bob,
      createRequestId: randomUUID(), content: { text: 'Warm reply ' + i } }, 201, sample);
    const page = await timed('feedHistory', feed + '/history', 'bob', { targetAccountId: f.bob, limit: 1 }, 200, sample);
    const comments = await timed('commentHistory', thread + '/history', 'alice', { targetAccountId: f.alice, limit: 1 }, 200, sample);
    assert.equal(page.entries[0].id, post.entry.id);
    assert.equal(comments.entries[0].id, reply.entry.id);
  }
  t.diagnostic('Local mounted HTTP and REST fixture, one warm-up then three samples, history limit 1. ' + JSON.stringify(samples));
});

test('mounted foreground delivery projects a new row for each viewer and closes a watcher who has left', { timeout: 45000 }, async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: false });
  const path = conversation(f.pod, 'events'), input = { targetAccountId: f.bob };
  const denied = await request(path, { method: 'POST', token: 'outsider', input });
  assert.notEqual(denied.status, 200);
  assert.equal(await f.accountHistory.existingAccount('outsider'), null);
  assert.equal((await request(path, { method: 'POST', token: null, input })).status, 401);
  assert.equal((await request(path.replace('/conversation/', '/feed/'), { method: 'POST', input })).status, 404);
  const abort = new AbortController();
  try {
    const response = await fetch(request.origin + path, { method: 'POST', headers: {
      authorization: 'Bearer bob', 'content-type': 'application/json' }, body: JSON.stringify(input),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(35000)]) });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = '';
    async function frame() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read(); assert.equal(done, false);
        buffer += decoder.decode(value, { stream: true });
      }
      const stop = buffer.indexOf('\n\n'), line = buffer.slice(0, stop); buffer = buffer.slice(stop + 2);
      assert.match(line, /^data:/); return JSON.parse(line.slice(5));
    }
    assert.deepEqual(await frame(), { type: 'ready' });
    const publish = text => request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, text) });
    const posted = await publish('One Pod message'); assert.equal(posted.status, 201);
    const owner = posted.data.data.entry;
    assert.deepEqual(await frame(), { type: 'entry', entry: { ...owner, isMine: false,
      actions: { edit: false, cancel: false, remove: false } } });
    await new Competitions({ store: f.competitionStore }).podMemberAction(f.bob, f.pod, { action: 'leave' });
    assert.equal((await publish('After Bob left')).status, 201);
    assert.deepEqual(await frame(), { type: 'closed' });
    assert.equal((await reader.read()).done, true);
  } finally { abort.abort(); }
});

test('Mounted private invitations stay on one meetup and recipient erasure leaves the organizer plan', async t => {
  const f = await fixture(t);
  const request = await f.open({ podChallengesEnabled: true });
  assert.equal((await request(config)).data.podChallengesEnabled, true);
  const carol = await f.accountHistory.ensureAccount('carol');
  await f.joinMember(carol, 'Carol');
  const outsider = await f.accountHistory.ensureAccount('outsider');
  const client = (uid, targetAccountId) => {
    const lease = { status: 'authorized', uid, targetAccountId, sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
    return createPodGroupRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: current => current === lease,
      getAccountToken: async () => uid, fetchImpl: (path, init) => fetch(request.origin + path, init) }).open(f.pod);
  };
  const organizer = client('alice', f.alice), recipient = client('bob', f.bob);
  await Promise.all([organizer.opened, recipient.opened]);
  const { data: { entry } } = await organizer.create({ kind: 'meetup', createRequestId: randomUUID(), content: {
    title: 'Friday Commander', startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles',
    place: { kind: 'public-venue', label: 'Shop' }, status: 'scheduled' } });
  const path = conversation(f.pod, 'plans/' + entry.id + '/challenge/');
  const post = (adapter, route, token, input) => adapter(path + route, { method: 'POST', token, input });
  const rev = { planRevision: entry.revision };
  const off = await f.open();
  assert.equal((await post(off, 'state', 'bob', { ...rev, targetAccountId: f.bob })).status, 404);
  const initial = (await recipient.challengeState(entry.id, rev)).data;
  assert.equal(initial.state, 'none');
  const target = { ...rev, memberId: initial.memberId };
  const change = (handle, scope, operation, expectedVersion) => handle.changeChallenge(entry.id,
    { ...scope, operation, expectedVersion, requestId: randomUUID() });
  await change(recipient, rev, 'allow', 0);
  assert.equal((await organizer.challengeState(entry.id, target)).data.state, 'available');
  await change(organizer, target, 'invite', 1);
  const interest = { ...rev, operation: 'interested', expectedVersion: 2, requestId: randomUUID() };
  const received = await recipient.changeChallenge(entry.id, interest);
  assert.deepEqual((await recipient.changeChallenge(entry.id, interest)).data, received.data);
  assert.equal((await organizer.challengeState(entry.id, target)).data.state, 'interested');
  assert.equal((await post(request, 'state', 'outsider', { ...rev, targetAccountId: outsider })).status, 403);
  assert.equal((await post(request, 'state', 'carol', { ...target, targetAccountId: carol })).status, 403);
  assert.equal((await post(request, 'change', 'carol', { ...interest, memberId: initial.memberId, targetAccountId: carol })).status, 403);
  const publicPage = await request(conversation(f.pod, 'history'), { method: 'POST', token: 'carol', input: { targetAccountId: carol } });
  assert.equal(publicPage.data.data.entries[0].id, entry.id);
  assert.doesNotMatch(JSON.stringify(publicPage.data), /interested|plan-participation|memberId|invited|actorKey/);
  assert.equal((await change(recipient, rev, 'withdraw', 3)).data.state, 'withdrawn');
  // Roll back exposure on the compatible reader/eraser with consent and replies already stored.
  const exported = await off('/api/account/export/pod-content', { method: 'POST', token: 'bob', input: { targetAccountId: f.bob } });
  assert.equal(exported.status, 200);
  assert.match(JSON.stringify(exported.data.data.entries), /withdrawn/);
  assert.equal((await off('/api/account', { method: 'DELETE', token: 'bob',
    input: { deletionId: randomUUID(), targetAccountId: f.bob } })).status, 204);
  const survivor = (await organizer.history()).data.entries[0];
  assert.deepEqual(survivor, entry);
  recipient.close(); organizer.close();
});
