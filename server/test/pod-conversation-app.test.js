import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { once } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';
import { request as httpRequest } from 'node:http';
import { createRealtimeServer, podFriendlyChallengesFromEnvironment, podPlayerToPodHandoffFromEnvironment, podToPodHandoffFromEnvironment } from '../src/app.js';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { Competitions, competitionStoreForEnvironment } from '../src/competitions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { groupIdForScope } from '../src/pod-group-store.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { replyWorkId, replyWorkPath } from '../src/community-reply-state.js';
import { AccountDeletion } from '../src/account-deletion.js';
import { createPodGroupRequest } from '../../client/pod-group-request.mjs';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const config = '/api/competitions/config';
const WHOLE_EXPORT_V2 = 'application/vnd.fivefoldarc.account-export-v2+json';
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
    const { server, communityPushFixture } = createRealtimeServer({
      appEnv: 'staging', autoRecoverRooms: false, accountHistory,
      accountVerifier: { verify: async token => {
        if (!['alice', 'bob', 'carol', 'outsider'].includes(token)) throw Object.assign(new Error('Unauthorized'), { status: 401 });
        return { providerSubject: token };
      } },
      competitionStore, competitionEraser, podContentPrivacy: privacy, podConversationEnabled: true, ...options,
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const close = () => new Promise(resolve => server.close(resolve));
    t.after(close);
    const origin = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, { method = 'GET', token = 'alice', input, headers } = {}) => {
      const response = await fetch(origin + path, { method, headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(input === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
      }, body: input === undefined ? undefined : JSON.stringify(input) });
      const body = await response.text();
      return { status: response.status, cache: response.headers.get('cache-control'), data: body ? JSON.parse(body) : null };
    };
    return Object.assign(request, { origin, close, server, communityPushFixture });
  }
  return { open, ledger, accountHistory, competitionStore, registry, setups, competitionEraser, alice, bob, pod: pod.id, databaseCalls: database.calls,
    joinMember: (account, displayName) => competitionEraser.joinPod(account, invite.token, { displayName }) };
}

test('Discussions reads only the needed directory ranges and still checks closure at delivery', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const path = '/api/competitions/pods/' + f.pod + '/discussions/open';
  const open = () => request(path, { method: 'POST', token: 'bob', input: { limit: 1 } });
  const created = await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'Only for members') });
  assert.equal(created.status, 201);
  const directory = 'competitions/directory.json', scoped = '/staging/' + directory;
  const whole = await f.competitionStore.read(directory);
  const start = f.databaseCalls.length;
  const opened = await open();
  assert.equal(opened.status, 200);
  assert.equal(opened.data.data.entries[0].author.label, 'Alice');
  const calls = f.databaseCalls.slice(start);
  const reads = calls.filter(call => call.path === scoped);
  const viewer = accountDigest(f.bob);
  const leaves = calls.filter(call => call.path.startsWith('/staging/competitions/directory/'));
  assert.deepEqual(leaves.map(call => {
    assert.equal(call.method, 'GET');
    return call.path;
  }).sort(), ['accounts', 'closed'].flatMap(field => [viewer, viewer, viewer, accountDigest(f.alice)]
    .map(key => '/staging/competitions/directory/' + field + '/' + key + '.json')).sort());
  const blocks = calls.filter(call => call.path.startsWith('/staging/account-history/meetup-invitation-blocks/'));
  assert.deepEqual(blocks.map(call => {
    assert.equal(call.method, 'GET');
    return call.path;
  }).sort(), [f.alice, f.bob].map(id => '/staging/account-history/meetup-invitation-blocks/' + id + '.json').sort());
  assert.ok(calls.length - blocks.length <= 50, 'preserve the opening budget outside the two required block reads');
  assert.deepEqual(reads.map(call => {
    assert.equal(call.method, 'GET');
    assert.ok(call.responseBytes < Buffer.byteLength(JSON.stringify(whole)));
    const query = new URLSearchParams(call.query);
    assert.equal(query.size, 3);
    assert.equal(query.get('orderBy'), '"$key"');
    assert.equal(query.get('startAt'), '"accounts"');
    return JSON.parse(query.get('endAt'));
  }), ['identities', 'identities']);
  assert.deepEqual(await f.competitionStore.read(directory), whole);

  // Even when a binding and its alias still exist, a closure wins.
  const fetch = f.ledger.fetch;
  let observation = 0, retire;
  f.ledger.fetch = async (url, options) => {
    const target = new URL(url);
    if (target.pathname === scoped && target.search && ++observation === 2) {
      if (retire === 'unavailable') return new Response('{}', { status: 503 });
      await f.competitionStore.update(directory, current => ({ ...current, closed: { [accountDigest(retire)]: true } }));
    }
    return fetch(url, options);
  };
  retire = 'unavailable';
  const failed = await open();
  assert.equal(failed.status, 503);
  assert.ok(!JSON.stringify(failed.data).includes('Only for members'));
  observation = 0; retire = f.alice;
  const hidden = await open();
  assert.equal(hidden.status, 200);
  assert.equal(hidden.data.data.entries[0].author.label, 'Pod member unavailable');
  await f.competitionStore.update(directory, () => whole);
  observation = 0; retire = f.bob;
  const denied = await open();
  assert.equal(denied.status, 403);
  assert.ok(!JSON.stringify(denied.data).includes('Only for members'));
});

test('only successful staging Discussion opens report numeric server and storage time', async t => {
  const f = await fixture(t);
  const path = '/api/competitions/pods/' + f.pod + '/discussions/open';
  const timing = async (request, target, actor = 'bob') => {
    const response = await fetch(request.origin + target, { method: 'POST', headers: {
      authorization: 'Bearer ' + actor, 'content-type': 'application/json',
    }, body: '{"limit":1}' });
    await response.arrayBuffer();
    return { status: response.status, header: response.headers.get('server-timing') };
  };
  const staging = await f.open({ podFeedEnabled: true });
  const open = await timing(staging, path);
  assert.equal(open.status, 200);
  const metrics = /^discussions;dur=(\d+), storage;dur=(\d+)$/.exec(open.header);
  assert.ok(metrics && Number(metrics[1]) >= Number(metrics[2]) && Number(metrics[2]) > 0);
  assert.equal((await timing(staging, path, 'outsider')).header, null);
  assert.equal((await timing(staging, conversation(f.pod, 'open'))).header, null);
  const alternate = await f.open({ appEnv: 'test', podFeedEnabled: true });
  assert.deepEqual(await timing(alternate, path), { status: 200, header: null });
});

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

const inboxReply = n => ({ kind: 'pod-reply', podId: 'pod_fixture', postId: 'post_' + 'a'.repeat(64),
  replyId: 'comment_' + n.toString(16).padStart(64, '0'), attention: 'quiet' });
const accountDigest = value => createHash('sha256').update(value).digest('hex');
const inboxRoot = account => 'community-inbox-v1/recipient_' + accountDigest(account);
const deletionJournal = subject => 'account-history/deletions/' + accountDigest(subject) + '.json';

async function until(observe) {
  const deadline = Date.now() + 14000;
  let result;
  do {
    result = await observe();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 125));
  } while (Date.now() < deadline);
  assert.fail('The synthetic delivery did not finish in the fixture window');
}

function waitForReplyDelivery(f, response, podId = f.pod) {
  const path = replyWorkPath(replyWorkId({ podId, replyId: response.data.data.entry.id }));
  return until(async () => (await f.competitionStore.read(path))?.state === 'closed');
}

test('quiet meetup announcement survives a lost inbox write acknowledgement and preserves old Updates clients', { timeout: 45000 }, async t => {
  const f = await fixture(t);
  f.carol = await f.accountHistory.ensureAccount('carol');
  await f.joinMember(f.carol, 'Carol');
  f.outsider = await f.accountHistory.ensureAccount('outsider');
  await f.joinMember(f.outsider, 'Fourth player');
  const options = { communityUpdatesEnabled: true, podFeedEnabled: true };
  const writer = await f.open(options);
  const update = (request, action, token, body = {}, era = '3') => request('/api/community/updates/' + action, {
    method: 'POST', token, input: { targetAccountId: f[token], ...body },
    ...(era ? { headers: { 'x-community-updates-representation': era } } : {}),
  });
  const opt = (request, token) => update(request, 'preferences/set', token, { change: { podId: f.pod, meetupAnnouncements: true } });
  assert.equal((await opt(writer, 'alice')).status, 204);
  assert.equal((await opt(writer, 'bob')).status, 204);
  assert.equal((await update(writer, 'preferences/set', 'carol', { change: { podId: f.pod, meetupAnnouncements: true } }, '2')).status, 400);
  const retiredAnnouncementPods = Object.fromEntries(Array.from({ length: 256 }, (_, index) => [accountDigest('old-pod-' + index), true]));
  await f.competitionStore.update(inboxRoot(f.outsider) + '/head.json', () => ({
    schemaVersion: 2, state: 'active', preferences: { mode: 'quiet', globalEpoch: 0, ownPostReplies: true, replyEpoch: 0, pods: {} },
    retiredAnnouncementPods,
  }));
  const limit = await opt(writer, 'outsider');
  assert.equal(limit.status, 409);
  assert.deepEqual(limit.data.error, { code: 'INBOX_LIMIT', message: 'You have reached the limit for this Update setting.' });
  const fetchBefore = f.ledger.fetch;
  let lostAcknowledgement = false;
  f.ledger.fetch = async (url, input) => {
    const response = await fetchBefore(url, input);
    if (!lostAcknowledgement && input?.method === 'PUT' && response.ok && new URL(url).pathname.includes('/community-inbox-v1/recipient_' + accountDigest(f.bob) + '/rows/')) {
      lostAcknowledgement = true;
      throw new Error('Fixture lost an acknowledged inbox row write');
    }
    return response;
  };
  t.after(() => { f.ledger.fetch = fetchBefore; });
  const createInput = { targetAccountId: f.alice, kind: 'meetup', createRequestId: randomUUID(),
    content: { title: 'Synthetic exact source', startsAt: 1_900_000_000_000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Local area' }, status: 'scheduled' } };
  const create = (request, input = createInput) => request(conversation(f.pod, 'entries'), { method: 'POST', input });
  const posted = await create(writer);
  assert.equal(posted.status, 201);
  await until(() => lostAcknowledgement);
  await writer.close();
  f.ledger.fetch = fetchBefore;
  const replay = await f.open({ ...options, communityUpdatesDeliveryEnabled: false });
  assert.equal((await opt(replay, 'carol')).status, 204);
  const items = async (request, token, era) => {
    const response = await update(request, 'list', token, {}, era);
    assert.equal(response.status, 200);
    return response.data.data.items;
  };
  const notices = await until(async () => {
    const found = await items(replay, 'bob');
    return found.length && found;
  });
  assert.equal((await create(replay)).status, 201);
  const planId = posted.data.data.entry.id;
  assert.deepEqual(notices, [{ kind: 'pod-meetup-announcement', id: notices[0]?.id, podId: f.pod, planId,
    createdAt: notices[0]?.createdAt, attention: 'quiet', read: false }]);
  assert.deepEqual(await items(replay, 'alice'), []);
  assert.deepEqual(await items(replay, 'carol'), []);
  assert.deepEqual(await items(replay, 'bob', '2'), []);
  assert.deepEqual(await items(replay, 'bob', null), []);
  assert.equal((await update(replay, 'read-all', 'bob', {}, '2')).status, 204);
  assert.equal((await update(replay, 'read', 'bob', { noticeId: notices[0].id }, '2')).status, 204);
  assert.equal((await items(replay, 'bob'))[0].read, false);
  assert.equal((await update(replay, 'open', 'bob', { noticeId: notices[0].id }, '2')).status, 404);
  const opened = await update(replay, 'open', 'bob', { noticeId: notices[0].id });
  assert.equal(opened.status, 200);
  assert.deepEqual(Object.keys(opened.data.data).sort(), ['entry', 'kind', 'planId', 'podId']);
  assert.equal(opened.data.data.entry.id, planId);
  assert.equal(opened.data.data.entry.content.title, 'Synthetic exact source');
  const ownExport = await replay('/api/account/export/community-inbox', { method: 'POST', token: 'bob',
    headers: { 'x-community-updates-representation': '3' }, input: { targetAccountId: f.bob } });
  assert.deepEqual(ownExport.data.data.items, [{ ...notices[0], read: true }]);
  const ownState = await replay('/api/account/export/community-inbox', { method: 'POST', token: 'bob',
    headers: { 'x-community-updates-representation': '3' }, input: { targetAccountId: f.bob, section: 'state' } });
  assert.deepEqual(ownState.data.data.preferences.pods[f.pod], { muted: false, epoch: 0, meetupAnnouncements: true });

  const paused = { ...createInput, createRequestId: randomUUID() };
  assert.equal((await create(replay, paused)).status, 201);
  await replay.close();
  const resumed = await f.open(options);
  assert.equal((await create(resumed, paused)).status, 201);
  assert.deepEqual(await items(resumed, 'carol'), []);
  const later = await create(resumed, { ...createInput, createRequestId: randomUUID() });
  assert.equal(later.status, 201);
  await until(async () => (await items(resumed, 'carol')).find(item => item.planId === later.data.data.entry.id));

  const heldInput = { ...createInput, createRequestId: randomUUID() };
  const heldPlan = groupIdForScope({ kind: 'meetup', podId: f.pod, ownerId: f.alice, createRequestId: heldInput.createRequestId });
  const heldNotice = 'notice_' + accountDigest(JSON.stringify({ recipientKey: accountDigest(f.bob), kind: 'pod-meetup-announcement', podId: f.pod, planId: heldPlan }));
  const source = f.registry.readMeetupAnnouncement.bind(f.registry), releaseSource = Promise.withResolvers();
  let rowMaterialized = false, sourceHeld = false;
  f.ledger.fetch = async (url, input) => {
    const result = await fetchBefore(url, input);
    if (input?.method === 'PUT' && result.ok && new URL(url).pathname.endsWith('_' + heldNotice + '.json')) rowMaterialized = true;
    return result;
  };
  f.registry.readMeetupAnnouncement = async (podId, planId) => {
    const saved = await source(podId, planId);
    if (planId === heldPlan && rowMaterialized && !sourceHeld) {
      sourceHeld = true;
      await releaseSource.promise;
    }
    return saved;
  };
  try {
    assert.equal((await create(resumed, heldInput)).status, 201);
    await until(() => sourceHeld);
    await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' });
  } finally { releaseSource.resolve(); }
  await until(async () => (await source(f.pod, heldPlan))?.work.complete);
  assert.equal((await items(resumed, 'bob')).some(item => item.id === heldNotice), false);
  assert.equal((await items(resumed, 'carol')).some(item => item.planId === heldPlan), true);
  f.ledger.fetch = fetchBefore;
  f.registry.readMeetupAnnouncement = source;

  const privacy = await f.open({ podConversationEnabled: false });
  const deletion = { method: 'DELETE', token: 'carol', input: { targetAccountId: f.carol, deletionId: randomUUID() } };
  assert.equal((await privacy('/api/account', deletion)).status, 204);
  assert.deepEqual(await f.competitionStore.read(inboxRoot(f.carol) + '/head.json'), { schemaVersion: 1, state: 'closed' });
  const index = 'community-meetup-announcement-v1/recipients/' + f.pod + '/';
  assert.deepEqual(await f.competitionStore.read(index + accountDigest(f.carol) + '.json'), { state: 'closed' });

  const inbox = new CommunityInboxStore({ store: f.competitionStore });
  const heldExport = await inbox.prepareExportState(f.bob);
  assert.equal((await inbox.preferences(f.bob)).pods[f.pod].announcements.enabled, true);
  let erasedPod;
  for (let retry = 0; retry < 12; retry++) {
    erasedPod = await privacy('/api/competitions/pod/' + f.pod,
      { method: 'DELETE', input: { confirmationName: 'Friday Pod' } });
    if (erasedPod.status !== 409) break;
    assert.equal(erasedPod.data.error.code, 'POD_DELETION_PENDING');
  }
  assert.equal(erasedPod.status, 200);
  assert.equal((await inbox.finalizeExportState(f.bob, heldExport)).preferences.pods[f.pod], undefined);
  assert.deepEqual(await items(resumed, 'bob'), []);
  assert.deepEqual(await f.competitionStore.read(index + accountDigest(f.bob) + '.json'), { state: 'closed' });
  assert.equal((await update(resumed, 'open', 'bob', { noticeId: notices[0].id })).status, 404);
});

test('mounted private report routes gate access, minimize receipts, and review the canonical source', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const base = `/api/competitions/pods/${f.pod}/discussions/reports`;
  const post = (path, token, input) => request(path, { method: 'POST', token, input });
  assert.equal((await request(config)).data.podReportsEnabled, true);
  const source = (await post(conversation(f.pod, 'entries'), 'bob', message(f.bob, 'Synthetic private source'))).data.data.entry;
  const submit = { targetAccountId: f.bob, id: source.id, observedRevision: 1, requestId: randomUUID(), reason: 'privacy' };
  const disabled = await f.open({ podFeedEnabled: false });
  assert.equal((await disabled(config)).data.podReportsEnabled, false);
  assert.equal((await disabled(base, { method: 'POST', token: null, input: submit })).status, 404);
  assert.equal((await post(base, 'bob', { ...submit, content: 'Must never copy' })).status, 400);
  const accepted = await post(base, 'bob', submit);
  assert.equal(accepted.status, 200); assert.equal(accepted.cache, 'no-store');
  const { id } = accepted.data.data.report;
  assert.deepEqual(accepted.data.data.report, { id, state: 'open' });
  assert.deepEqual((await post(base, 'bob', submit)).data, accepted.data);
  assert.equal((await post(base + '/review', 'bob', { targetAccountId: f.bob })).status, 403);
  assert.equal((await post(base + '/' + id + '/open', 'bob', { targetAccountId: f.bob })).status, 403);
  const queue = await post(base + '/review', 'alice', { targetAccountId: f.alice });
  assert.equal(queue.cache, 'no-store');
  assert.equal(queue.data.data.reports[0].id, id);
  assert.equal(JSON.stringify(queue.data).includes(f.bob), false);
  assert.equal(JSON.stringify(queue.data).includes('Synthetic private source'), false);
  const detail = await post(base + '/' + id + '/open', 'alice', { targetAccountId: f.alice });
  assert.deepEqual(detail.data.data.report.source, { state: 'current', text: 'Synthetic private source', revision: 1 });
  const done = await post(base + '/' + id + '/decision', 'alice', { targetAccountId: f.alice, decision: 'remove', expectedRevision: 1 });
  assert.equal(done.data.data.report.state, 'removed');
  assert.deepEqual(done.data.data.report.source, { state: 'removed' });
  const history = await post(conversation(f.pod, 'history'), 'bob', { targetAccountId: f.bob });
  assert.deepEqual(history.data.data.entries, []);
});

test('negotiated owned Pod export pages include only the frozen account’s own safe report rows', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const base = `/api/competitions/pods/${f.pod}/discussions/reports`;

  const created = await request(conversation(f.pod, 'entries'), { method: 'POST', token: 'alice', input: message(f.alice, 'Original private source') });
  const sourceId = created.data.data.entry.id;
  const reportBy = async (token, targetAccountId, reason) => {
    const result = await request(base, { method: 'POST', token, input: { targetAccountId, id: sourceId,
      observedRevision: 1, requestId: randomUUID(), reason } });
    assert.equal(result.status, 200);
    return result.data.data.report.id;
  };
  const own = await reportBy('bob', f.bob, 'privacy'), other = await reportBy('alice', f.alice, 'spam');
  const reviewed = await request(base + '/' + own + '/decision', { method: 'POST', input: { targetAccountId: f.alice, decision: 'dismiss' } });
  assert.equal(reviewed.status, 200);

  const exportAll = async includeReports => {
    const entries = [];
    let cursor = null;
    do {
      const page = await request('/api/account/export/pod-content', { method: 'POST', token: 'bob',
        input: { targetAccountId: f.bob, limit: 1, cursor }, headers: includeReports ? { 'x-pod-report-representation': '1' } : {} });
      assert.equal(page.status, 200);
      entries.push(...page.data.data.entries);
      cursor = page.data.data.nextCursor;
    } while (cursor);
    return entries;
  };
  assert.deepEqual(await exportAll(false), []);
  const rows = await exportAll(true);
  assert.equal(rows.length, 1);
  const { createdAt, updatedAt } = rows[0];
  assert.ok(Number.isSafeInteger(createdAt) && updatedAt >= createdAt);
  assert.deepEqual(rows[0], { kind: 'pod-report', id: own, podId: f.pod, sourceId, observedRevision: 1,
    reason: 'privacy', state: 'dismissed', createdAt, updatedAt });
  assert.equal(JSON.stringify(rows).includes(other), false);
});

test('Natural quiet Updates: reply returns while the one owned exact-target item is pending', { timeout: 45000 }, async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true, communityUpdatesEnabled: true });
  const base = `/api/competitions/pods/${f.pod}/feed`, updates = '/api/community/updates';
  const list = account => request(updates + '/list', { method: 'POST', token: account === f.alice ? 'alice' : 'bob', input: { targetAccountId: account } });
  assert.deepEqual((await list(f.alice)).data.data.items, []);
  const posted = await request(base + '/posts', { method: 'POST', input: { targetAccountId: f.alice, createRequestId: 'natural_post_0001', content: { text: 'A real parent' } } });
  assert.equal(posted.status, 201); const parentId = posted.data.data.entry.id;
  const input = { targetAccountId: f.bob, createRequestId: 'natural_reply_001', content: { text: 'A real reply' } };
  const release = Promise.withResolvers(), original = f.ledger.fetch;
  let waiting = false, replied;
  f.ledger.fetch = async (url, body) => {
    if (body?.method === 'PUT' && new URL(url).pathname.includes(inboxRoot(f.alice) + '/rows/')) {
      waiting = true;
      await release.promise;
    }
    return original(url, body);
  };
  try {
    const pending = request(base + '/posts/' + parentId + '/comments', { method: 'POST', token: 'bob', input });
    await until(() => waiting);
    replied = await pending;
    assert.equal(replied.status, 201);
    assert.deepEqual((await list(f.alice)).data.data.items, []);
  } finally { release.resolve(); f.ledger.fetch = original; }
  await waitForReplyDelivery(f, replied);
  const replyId = replied.data.data.entry.id;
  const page = await list(f.alice); assert.equal(page.status, 200); assert.equal(page.data.data.items.length, 1);
  assert.deepEqual(page.data.data.items.map(item => [item.podId, item.postId, item.replyId, item.attention, item.read]), [[f.pod, parentId, replyId, 'quiet', false]]);
  const id = page.data.data.items[0].id;
  const opened = await request(updates + '/open', { method: 'POST', input: { targetAccountId: f.alice, noticeId: id } });
  assert.equal(opened.status, 200); assert.equal(opened.data.data.selectedReplyId, replyId);
  assert.equal((await request(base + '/posts/' + parentId + '/comments', { method: 'POST', token: 'bob', input })).status, 201);
  const replayed = (await list(f.alice)).data.data.items; assert.equal(replayed.length, 1); assert.equal(replayed[0].id, id); assert.equal(replayed[0].read, true);
  assert.deepEqual((await list(f.bob)).data.data.items, []);
  const set = change => request(updates + '/preferences/set', { method: 'POST', input: { targetAccountId: f.alice, change } });
  assert.equal((await set({ mode: 'off' })).status, 204);
  assert.equal((await request(updates + '/preferences', { method: 'POST', input: { targetAccountId: f.alice } })).data.data.preferences.mode, 'off');
  const suppressed = { ...input, createRequestId: 'natural_off_reply' };
  assert.equal((await request(base + '/posts/' + parentId + '/comments', { method: 'POST', token: 'bob', input: suppressed })).status, 201);
  assert.equal((await set({ mode: 'quiet' })).status, 204);
  assert.equal((await request(base + '/posts/' + parentId + '/comments', { method: 'POST', token: 'bob', input: suppressed })).status, 201);
  assert.deepEqual((await list(f.alice)).data.data.items.map(item => [item.id, item.read]), [[id, true]]);
});

test('Pod reply preferences keep existing history and publish a reply whose older delivery stopped before reservation', { timeout: 45000 }, async t => {
  const f = await fixture(t), options = { podFeedEnabled: true, communityUpdatesEnabled: true }, request = await f.open(options);
  const other = await f.competitionEraser.createPod(f.alice, { name: 'Sunday Pod', displayName: 'Alice' });
  const invite = await f.competitionEraser.invite(f.alice, 'pod', other.id);
  await f.competitionEraser.joinPod(f.bob, invite.token, { displayName: 'Bob' });
  f.carol = await f.accountHistory.ensureAccount('carol');
  const posts = podId => '/api/competitions/pods/' + podId + '/feed/posts';
  const currentHeaders = { 'x-community-updates-representation': '5', 'x-community-updates-pod-replies': '1' };
  const legacyHeaders = { 'x-community-updates-representation': '5' };
  const update = (action, input = {}, headers = currentHeaders, token = 'alice') => request('/api/community/updates/' + action,
    { method: 'POST', token, headers, input: { targetAccountId: f[token], ...input } });
  const set = (ownPostReplies, headers, token) => update('preferences/set', { change: { podId: f.pod, ownPostReplies } }, headers, token);
  const parent = async podId => {
    const saved = await request(posts(podId), { method: 'POST', input: { targetAccountId: f.alice,
      createRequestId: randomUUID(), content: { text: 'Fixture parent' } } });
    assert.equal(saved.status, 201);
    return saved.data.data.entry.id;
  };
  const first = await parent(f.pod), second = await parent(other.id);
  const reply = (podId, parentId, createRequestId = randomUUID()) => request(posts(podId) + '/' + parentId + '/comments', {
    method: 'POST', token: 'bob', input: { targetAccountId: f.bob, createRequestId, content: { text: 'Fixture reply' } },
  });
  const delivered = await reply(f.pod, first);
  assert.equal(delivered.status, 201);
  await waitForReplyDelivery(f, delivered);
  const original = (await update('list')).data.data.items[0];
  assert.equal(original.replyId, delivered.data.data.entry.id);
  assert.equal((await update('read', { noticeId: original.id })).status, 204);
  assert.equal((await set(false, legacyHeaders)).status, 400);
  assert.equal((await set(false, currentHeaders, 'carol')).status, 403);

  const fetchBefore = f.ledger.fetch, recipientHead = '/' + inboxRoot(f.alice) + '/head.json';
  let interrupted;
  f.ledger.fetch = async (url, body) => {
    if (body?.method === 'PUT' && new URL(url).pathname.endsWith(recipientHead)) {
      interrupted = Object.values(JSON.parse(body.body).notices ?? {}).find(slot => slot.phase === 'pending');
      if (interrupted) throw new Error('Stopped before writing the reserved reply slot.');
    }
    return fetchBefore(url, body);
  };
  const replay = randomUUID();
  try { assert.equal((await reply(f.pod, first, replay)).status, 503); }
  finally { f.ledger.fetch = fetchBefore; }
  assert.ok(interrupted);
  const workPath = 'community-reply-work-v1/jobs/' + interrupted.workId + '.json';
  assert.equal((await f.competitionStore.read(workPath)).reservationDigest, interrupted.reservationDigest);
  const head = await f.competitionStore.read(recipientHead.slice(1));
  assert.equal(Object.values(head.notices).some(slot => slot.workId === interrupted.workId), false);

  assert.equal((await set(false)).status, 204);
  const current = (await update('preferences')).data.data;
  assert.equal(current.podRepliesAvailable, true);
  assert.deepEqual(current.preferences.pods[f.pod], { muted: false, epoch: 0, ownPostReplies: false });
  assert.equal(current.preferences.ownPostReplies, true);
  const legacy = (await update('preferences', {}, legacyHeaders)).data.data;
  assert.deepEqual(legacy, { preferences: { mode: 'quiet', ownPostReplies: true, globalEpoch: 0, replyEpoch: 0, pods: {} },
    meetupAnnouncementsAvailable: true });
  assert.equal((await reply(f.pod, first)).status, 201);
  const deliveredOther = await reply(other.id, second);
  assert.equal(deliveredOther.status, 201);
  await waitForReplyDelivery(f, deliveredOther, other.id);
  assert.equal((await set(true)).status, 204);

  const resumed = await reply(f.pod, first, replay);
  assert.equal(resumed.status, 201);
  assert.equal(resumed.data.data.entry.id, interrupted.replyId);
  assert.deepEqual(await f.competitionStore.read(workPath), { schemaVersion: 1, state: 'closed' });
  const fresh = await reply(f.pod, first);
  assert.equal(fresh.status, 201);
  await waitForReplyDelivery(f, fresh);
  const rows = (await update('list')).data.data.items;
  assert.deepEqual(rows.map(row => [row.replyId, row.read]).sort(), [[original.replyId, true],
    [deliveredOther.data.data.entry.id, false], [fresh.data.data.entry.id, false]].sort());

  const start = f.databaseCalls.length;
  assert.equal((await request('/api/account/export', { headers: { ...legacyHeaders, accept: WHOLE_EXPORT_V2, 'x-account-target': f.alice } })).status, 200);
  assert.equal(f.databaseCalls.slice(start).some(call => call.path.includes('community-inbox-v1')), false);
  const paused = await f.open({ ...options, communityUpdatesEnabled: false });
  const state = headers => paused('/api/account/export/community-inbox', { method: 'POST', headers,
    input: { targetAccountId: f.alice, section: 'state' } });
  const oldExport = await state(legacyHeaders);
  assert.equal(oldExport.status, 406);
  assert.equal(oldExport.data.error.code, 'ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED');
  const ownExport = await state(currentHeaders);
  assert.equal(ownExport.status, 200);
  assert.equal(ownExport.data.data.preferences.pods[f.pod].ownPostReplies, true);
});

test('a reply preference change does not erase a concurrently published and visible Update', { timeout: 45000 }, async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true, communityUpdatesEnabled: true });
  const posts = '/api/competitions/pods/' + f.pod + '/feed/posts';
  const parent = await request(posts, { method: 'POST', input: { targetAccountId: f.alice,
    createRequestId: randomUUID(), content: { text: 'Fixture parent' } } });
  assert.equal(parent.status, 201);
  const path = posts + '/' + parent.data.data.entry.id + '/comments';
  const input = { targetAccountId: f.bob, createRequestId: randomUUID(), content: { text: 'Fixture reply' } };

  const context = new AsyncLocalStorage(), emit = request.server.emit;
  request.server.emit = function (event, ...args) {
    if (event !== 'request') return emit.call(this, event, ...args);
    return context.run(args[0].headers['x-fixture-replay'], () => emit.call(this, event, ...args));
  };
  const reply = phase => request(path, { method: 'POST', token: 'bob', input, headers: { 'x-fixture-replay': phase } });
  const fetchBefore = f.ledger.fetch, recipientHead = '/' + inboxRoot(f.alice) + '/head.json';
  const reading = Promise.withResolvers(), close = Promise.withResolvers();
  const resumeRead = Promise.withResolvers(), resumeClose = Promise.withResolvers();
  t.after(() => {
    resumeRead.resolve(); resumeClose.resolve();
    f.ledger.fetch = fetchBefore;
    request.server.emit = emit;
    context.disable();
  });
  const wait = (gate, description) => {
    const timer = AbortSignal.timeout(10000);
    return Promise.race([gate.promise, new Promise((_, reject) => timer.addEventListener('abort', () => reject(new Error(description)), { once: true }))]);
  };
  let workId, heldRead = false, heldClose = false;
  f.ledger.fetch = async (url, body) => {
    const phase = context.getStore(), path = new URL(url).pathname;
    if (phase === 'original' && body?.method === 'PUT' && path.endsWith(recipientHead)) {
      workId = Object.values(JSON.parse(body.body).notices ?? {}).find(slot => slot.phase === 'pending')?.workId;
      if (workId) throw new Error('Stopped before reserving the Update.');
    }
    if (phase === 'earlier' && body?.method !== 'PUT' && !heldRead && path.endsWith(recipientHead)) {
      heldRead = true; reading.resolve(); await resumeRead.promise;
    }
    if (phase === 'winner' && body?.method === 'PUT' && !heldClose
      && path.endsWith('/community-reply-work-v1/jobs/' + workId + '.json') && JSON.parse(body.body).state === 'closed') {
      heldClose = true; close.resolve(); await resumeClose.promise;
    }
    return fetchBefore(url, body);
  };
  assert.equal((await reply('original')).status, 503);
  assert.ok(workId);
  const earlier = reply('earlier');
  let winner;
  try {
    await wait(reading, 'Earlier replay did not reach its preference read.');
    winner = reply('winner');
    await wait(close, 'Winning replay did not make the Update visible before closing work.');
    const list = () => request('/api/community/updates/list', { method: 'POST', input: { targetAccountId: f.alice } });
    const visible = (await list()).data.data.items;
    assert.equal(visible.length, 1);
    const turnedOff = await request('/api/community/updates/preferences/set', { method: 'POST',
      headers: { 'x-community-updates-pod-replies': '1' }, input: { targetAccountId: f.alice, change: { podId: f.pod, ownPostReplies: false } } });
    assert.equal(turnedOff.status, 204);
    resumeRead.resolve();
    assert.equal((await wait({ promise: earlier }, 'Earlier replay did not finish.')).status, 201);
    assert.deepEqual((await list()).data.data.items, visible);
  } finally { resumeRead.resolve(); resumeClose.resolve(); await Promise.allSettled([earlier, winner]); }
  assert.equal((await winner).status, 201);
});

async function whileBlocked(f, owner, other, check) {
  const blocks = new MeetupInvitationBlocks(f.accountHistory.store);
  await blocks.block(owner, other, 'Player');
  try { await check(); }
  finally {
    const [block] = await blocks.list(owner);
    await blocks.unblock(owner, block.id);
  }
}

test('Quiet Pod mentions freeze the opt-in and reopen the exact private post after a lost delivery acknowledgement', { timeout: 45000 }, async t => {
  const f = await fixture(t);
  const options = { appEnv: 'test', competitions: f.competitionEraser, podFeedEnabled: true, communityUpdatesEnabled: true };
  const off = await f.open(options), active = await f.open({ ...options, communityMentionsTestEnabled: true });
  const pod = await f.competitionEraser.readScope('pod', f.pod), bobMember = f.competitionEraser.member(pod, await f.competitionEraser.identity(f.bob)).id;
  const posts = `/api/competitions/pods/${f.pod}/feed/posts`;
  const build = requestId => ({ targetAccountId: f.alice, createRequestId: requestId, content: { text: 'Friday plan' }, mentionMemberId: bobMember });
  const send = (http, input) => http(posts, { method: 'POST', input });
  const updates = (http, action, token = 'bob', input = {}, era = '5') => http('/api/community/updates/' + action, {
    method: 'POST', token, input: { targetAccountId: f[token], ...input }, headers: { 'x-community-updates-representation': era },
  });
  const items = async (...args) => {
    const response = await updates(...args); assert.equal(response.status, 200); return response.data.data.items;
  };
  assert.equal((await off(config)).data.podMentionsEnabled, undefined);
  assert.equal((await send(off, build('mention_disabled'))).status, 400);
  assert.equal((await active(config)).data.podMentionsEnabled, true);
  const before = build('mention_before_opt_in');
  const withoutOptIn = await send(active, before);
  assert.equal(withoutOptIn.status, 201);
  assert.equal(await f.competitionStore.read(`community-mention-work-v1/jobs/${withoutOptIn.data.data.entry.id}.json`), null);
  const change = { podId: f.pod, mentions: true };
  assert.equal((await updates(active, 'preferences/set', 'bob', { change }, '4')).status, 400);
  assert.equal((await updates(active, 'preferences/set', 'bob', { change })).status, 204);
  assert.equal((await updates(active, 'preferences')).data.data.preferences.pods[f.pod].mentions, true);
  assert.equal((await send(active, before)).status, 201);
  assert.deepEqual(await items(active, 'list'), []);

  for (const [owner, other] of [[f.alice, f.bob], [f.bob, f.alice]]) {
    const message = build(randomUUID());
    await whileBlocked(f, owner, other, async () => {
      const post = await send(active, message);
      assert.equal(post.status, 201);
      assert.equal((await f.registry.resolvePublished(f.pod, post.data.data.entry.id)).entry.content.text, message.content.text);
      assert.equal(await f.competitionStore.read(`community-mention-work-v1/jobs/${post.data.data.entry.id}.json`), null);
    });
    assert.equal((await send(active, message)).status, 201);
    assert.deepEqual(await items(active, 'list'), []);
  }

  const fetchBefore = f.ledger.fetch;
  let lost = false;
  f.ledger.fetch = async (url, request) => {
    const response = await fetchBefore(url, request);
    if (!lost && response.ok && request?.method === 'PUT' && new URL(url).pathname.endsWith('/' + inboxRoot(f.bob) + '/head.json')
      && Object.values(JSON.parse(request.body).notices ?? {}).some(slot => slot.mentionPhase === 'visible')) {
      lost = true;
      throw new Error('Lost mention delivery acknowledgement.');
    }
    return response;
  };
  const message = build('mention_after_opt_in');
  assert.equal((await send(active, message)).status, 503);
  assert.equal(lost, true);
  f.ledger.fetch = fetchBefore;
  await active.close();
  const restarted = await f.open({ ...options, communityMentionsTestEnabled: true });
  const sent = await send(restarted, message);
  assert.equal(sent.status, 201);
  assert.equal(Object.hasOwn(sent.data.data.entry, 'mention'), false);
  assert.equal(JSON.stringify(sent.data).includes(bobMember), false);
  assert.equal((await send(restarted, { ...message, mentionMemberId: undefined })).status, 409);
  assert.deepEqual(await items(restarted, 'list', 'alice'), []);
  assert.deepEqual(await items(restarted, 'list', 'bob', {}, '4'), []);
  const [notice, extra] = await items(restarted, 'list');
  assert.equal(extra, undefined);
  assert.deepEqual([notice.kind, notice.postId, notice.attention, notice.read], ['pod-mention', sent.data.data.entry.id, 'quiet', false]);
  const opened = await updates(off, 'open', 'bob', { noticeId: notice.id });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.data.entry.content.text, message.content.text);
  assert.equal((await items(restarted, 'list'))[0].read, true);
  const exportInbox = (era, section) => off('/api/account/export/community-inbox', { method: 'POST', token: 'bob',
    headers: { 'x-community-updates-representation': era }, input: { targetAccountId: f.bob, ...(section ? { section } : {}) } });
  const oldManifest = await off('/api/account/export', { token: 'bob', headers: {
    accept: WHOLE_EXPORT_V2, 'x-account-target': f.bob, 'x-community-updates-representation': '4',
  } });
  assert.equal(oldManifest.status, 200);
  assert.equal(oldManifest.data.exportVersion, 2);
  assert.deepEqual(oldManifest.data.sections, { podContent: true, communityInbox: true, communityInboxState: true });
  assert.equal((await exportInbox('4')).status, 406);
  assert.equal((await exportInbox('4', 'state')).status, 406);
  assert.deepEqual((await exportInbox('5')).data.data.items, [{ ...notice, read: true }]);
  assert.equal((await exportInbox('5', 'state')).data.data.preferences.pods[f.pod].mentions, true);

  const another = await send(restarted, build('mention_remove_source'));
  assert.equal(another.status, 201);
  const removedId = another.data.data.entry.id;
  const remove = () => restarted(posts + '/' + removedId, { method: 'DELETE', input: { targetAccountId: f.alice } });
  let lostRemoval = false;
  f.ledger.fetch = async (url, request) => {
    const response = await fetchBefore(url, request);
    if (!lostRemoval && response.ok && request?.method === 'PUT' && new URL(url).pathname.endsWith('/' + inboxRoot(f.bob) + '/head.json')
      && Object.values(JSON.parse(request.body).notices ?? {}).some(slot => slot.mentionPhase === 'cancelled')) {
      lostRemoval = true;
      throw new Error('Lost mention removal acknowledgement.');
    }
    return response;
  };
  assert.equal((await remove()).status, 503);
  assert.equal(lostRemoval, true);
  f.ledger.fetch = fetchBefore;
  assert.equal((await remove()).status, 200);
  assert.deepEqual((await exportInbox('5')).data.data.items.map(item => item.postId), [notice.postId]);

  await f.registry.closeAuthor(f.alice);
  let erased = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    erased = (await f.registry.eraseAuthor(f.alice, { limit: 20 })).erased;
    if (erased) break;
  }
  assert.equal(erased, true);
  assert.deepEqual(await items(off, 'list'), []);
});

test('Read-mode startup recovers only the retained quiet mention after the sender stops before inbox reservation', { timeout: 45000 }, async t => {
  const f = await fixture(t), sink = [];
  const options = { appEnv: 'test', competitions: f.competitionEraser, podFeedEnabled: true, communityUpdatesEnabled: true,
    communityMentionsTestEnabled: true,
    communityPushTestManifest: { accounts: [{ providerSubject: 'bob', accountId: f.bob, deviceId: 'push_device_' + 'b'.repeat(64) }] },
    communityPushTestFixture: { attention: () => ({ quiet: false, playing: false }), sink: (...input) => sink.push(input) } };
  const writer = await f.open(options), posts = `/api/competitions/pods/${f.pod}/feed/posts`;
  const pod = await f.competitionEraser.readScope('pod', f.pod);
  const bobMember = f.competitionEraser.member(pod, await f.competitionEraser.identity(f.bob)).id;
  const updates = (http, action, input = {}) => http('/api/community/updates/' + action, { method: 'POST', token: 'bob',
    input: { targetAccountId: f.bob, ...input }, headers: { 'x-community-updates-representation': '5' } });
  const list = async http => {
    const result = await updates(http, 'list'); assert.equal(result.status, 200);
    return result.data.data.items;
  };
  assert.equal((await updates(writer, 'preferences/set', { change: { podId: f.pod, mentions: true } })).status, 204);
  assert.equal((await updates(writer, 'push/enable', { expectedGeneration: 0 })).status, 200);
  const fetchBefore = f.ledger.fetch, recipientHead = '/' + inboxRoot(f.bob) + '/head.json';
  let failedReservations = 0;
  f.ledger.fetch = async (url, request) => {
    if (request?.method === 'PUT' && new URL(url).pathname.endsWith(recipientHead)
      && Object.values(JSON.parse(request.body).notices ?? {}).some(slot => slot.mentionPhase === 'pending')) {
      failedReservations++;
      throw new Error('Stopped before the recipient reservation.');
    }
    return fetchBefore(url, request);
  };
  const ids = [];
  for (const createRequestId of ['mention_restart_kept', 'mention_restart_removed']) {
    const scope = { podId: f.pod, ownerId: f.alice, kind: 'post', createRequestId };
    const postId = groupIdForScope(scope);
    const attempted = await writer(posts, { method: 'POST', input: {
      targetAccountId: f.alice, createRequestId, content: { text: 'A real committed post' }, mentionMemberId: bobMember,
    } });
    assert.equal(attempted.status, 503);
    assert.equal((await f.registry.resolvePublished(f.pod, postId))?.entry.id, postId);
    assert.deepEqual(await f.competitionStore.read(`community-mention-work-v1/jobs/${postId}.json`), { podId: f.pod });
    ids.push(postId);
  }
  assert.ok(failedReservations >= 2);
  assert.deepEqual(await list(writer), []);
  await writer.close();
  const inactive = await f.open({ ...options, communityMentionsTestEnabled: false });
  assert.equal((await inactive(posts + '/' + ids[1], { method: 'DELETE', input: { targetAccountId: f.alice } })).status, 200);
  await inactive.close();
  assert.deepEqual(await f.competitionStore.read(`community-mention-work-v1/jobs/${ids[1]}.json`), { state: 'closed' });
  f.ledger.fetch = fetchBefore;
  const unreadable = 'post_' + '0'.repeat(64);
  await f.competitionStore.update(`community-mention-work-v1/jobs/${unreadable}.json`, () => ({ malformed: true }));

  const recoveryStart = f.databaseCalls.length;
  const recovered = await f.open({ ...options, communityUpdatesDeliveryEnabled: false,
    podConversationEnabled: false, podFeedEnabled: false });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if ((await f.competitionStore.read(`community-mention-work-v1/jobs/${ids[0]}.json`))?.state === 'closed') break;
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  assert.deepEqual(await f.competitionStore.read(`community-mention-work-v1/jobs/${ids[0]}.json`), { state: 'closed' },
    'the read-mode worker settles the committed post without a sender retry');
  const calls = f.databaseCalls.slice(recoveryStart);
  const pages = calls.filter(call => call.path.endsWith('/community-mention-work-v1/jobs.json'));
  assert.ok(pages.length > 0);
  assert.ok(pages.every(call => {
    const limit = Number(new URLSearchParams(call.query).get('limitToFirst'));
    return Number.isInteger(limit) && limit > 0 && limit <= 17;
  }));
  assert.ok(!calls.some(call => /\/(posts|entries)\.json$/.test(call.path)));
  const flags = (await recovered(config)).data;
  assert.equal(flags.communityUpdatesEnabled, true);
  assert.equal(flags.podMentionsEnabled, undefined);
  assert.equal(flags.podConversationEnabled, false);
  assert.equal(flags.podFeedEnabled, false);
  assert.equal((await updates(recovered, 'preferences')).data.data.mentionsAvailable, undefined);
  assert.equal((await updates(recovered, 'preferences/set', { change: { podId: f.pod, mentions: true } })).status, 400);
  assert.equal((await recovered(posts, { method: 'POST', input: {
    targetAccountId: f.alice, createRequestId: 'mention_restart_not_admitted', content: { text: 'No new post' }, mentionMemberId: bobMember,
  } })).status, 404);
  const notices = await list(recovered);
  assert.deepEqual(notices.map(item => [item.kind, item.postId, item.attention, item.read]), [['pod-mention', ids[0], 'quiet', false]]);
  assert.equal(recovered.communityPushFixture, undefined);
  const opened = await updates(recovered, 'open', { noticeId: notices[0].id });
  assert.equal(opened.status, 200);
  assert.equal(opened.data.data.entry.id, ids[0]);
  const exported = await recovered('/api/account/export/community-inbox', { method: 'POST', token: 'bob',
    input: { targetAccountId: f.bob }, headers: { 'x-community-updates-representation': '5' } });
  assert.equal(exported.status, 200);
  assert.deepEqual(exported.data.data.items, [{ ...notices[0], read: true }]);
  assert.deepEqual(sink, []);
  await recovered.close();

  const again = await f.open(options);
  assert.deepEqual(await list(again), exported.data.data.items);
  assert.equal(await again.communityPushFixture.deliver({ accountId: f.bob, noticeId: notices[0].id }), false);
  assert.deepEqual(sink, []);
});

test('Community Updates member HTTP: off-first gate and enabled canonical list/read share privacy storage', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore, now: () => 1000 });
  const saved = await inbox.append(f.alice, inboxReply(1)), path = '/api/community/updates';
  let auth = 0;
  const disabled = await f.open({ accountVerifier: { verify: async () => { auth++; throw new Error('Unexpected auth'); } } });
  assert.equal((await disabled(config, { token: null })).data.communityUpdatesEnabled, false);
  const start = f.databaseCalls.length;
  for (const action of ['list', 'read']) assert.equal((await disabled(path + '/' + action, { method: 'POST', input: {} })).status, 404);
  assert.equal(auth, 0); assert.equal(f.databaseCalls.length, start);
  const request = await f.open({ communityUpdatesEnabled: true });
  assert.equal((await request(config, { token: null })).data.communityUpdatesEnabled, true);
  assert.equal((await request(path + '/list', { method: 'POST', input: { targetAccountId: f.alice }, token: null })).status, 401);
  assert.equal((await request(path + '/list', { method: 'POST', input: { targetAccountId: f.bob } })).status, 409);
  const listed = await request(path + '/list', { method: 'POST', input: { targetAccountId: f.alice } });
  assert.equal(listed.status, 200); assert.equal(listed.data.data.items[0].id, saved.id);
  const marked = await request(path + '/read', { method: 'POST', input: { targetAccountId: f.alice, noticeId: saved.id } });
  assert.equal(marked.status, 204); assert.equal(marked.data, null); assert.equal(marked.cache, 'no-store');
  assert.equal((await inbox.get(f.alice, saved.id)).read, true);
  const exported = await request('/api/account/export/community-inbox', { method: 'POST', input: { targetAccountId: f.alice } });
  assert.equal(exported.data.data.items[0].read, true);
});

test('Community Updates activation HTTP: only owned notice derives exact canonical reply and read state', async t => {
  const f = await fixture(t), request = await f.open({ communityUpdatesEnabled: true, podFeedEnabled: true });
  const feed = `/api/competitions/pods/${f.pod}/feed`;
  const post = await request(feed + '/posts', { method: 'POST', input: { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text: 'Real canonical parent' } } });
  assert.equal(post.status, 201);
  const parentId = post.data.data.entry.id;
  const reply = await request(feed + '/posts/' + parentId + '/comments', { method: 'POST', token: 'bob', input: { targetAccountId: f.bob, createRequestId: randomUUID(), content: { text: 'Real canonical reply' } } });
  assert.equal(reply.status, 201);
  const inbox = new CommunityInboxStore({ store: f.competitionStore });
  await waitForReplyDelivery(f, reply);
  const [notice] = (await inbox.list(f.alice)).items;
  assert.equal(notice.replyId, reply.data.data.entry.id);
  const path = '/api/community/updates/open';
  assert.equal((await request(path, { method: 'POST', input: { targetAccountId: f.bob, noticeId: notice.id } })).status, 409);
  assert.equal((await request(path, { method: 'POST', input: { targetAccountId: f.alice, noticeId: notice.id, podId: f.pod } })).status, 400);
  const opened = await request(path, { method: 'POST', input: { targetAccountId: f.alice, noticeId: notice.id } });
  assert.equal(opened.status, 200); assert.equal(opened.data.data.root.id, parentId);
  assert.equal(opened.data.data.entries[0].id, reply.data.data.entry.id); assert.equal(opened.data.data.entries[0].content.text, 'Real canonical reply');
  assert.equal((await inbox.get(f.alice, notice.id)).read, true);
});

test('Community Updates settings privacy: feature-off export and erasure include a preferences-only recipient', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore }); await inbox.setPreferences(f.alice, { mode: 'off' });
  const request = await f.open({ communityUpdatesEnabled: false, podFeedEnabled: false, podConversationEnabled: false }), start = f.databaseCalls.length;
  const exported = await request('/api/account/export/community-inbox', { method: 'POST', input: { targetAccountId: f.alice, section: 'state' } });
  assert.equal(exported.status, 200); assert.equal(exported.data.data.preferences.mode, 'off'); assert.deepEqual(exported.data.data.deliveryOperations, []);
  assert.ok(f.databaseCalls.slice(start).every(call => call.method === 'GET'));
  const erased = await request('/api/account', { method: 'DELETE', input: { targetAccountId: f.alice, deletionId: randomUUID() } });
  assert.equal(erased.status, 204); await assert.rejects(inbox.preferences(f.alice), { code: 'INBOX_CLOSED' });
});

test('Updates Pod settings require current canonical membership without revealing a missing Pod', async t => {
  const f = await fixture(t), request = await f.open({ communityUpdatesEnabled: true }), inbox = new CommunityInboxStore({ store: f.competitionStore });
  const set = change => request('/api/community/updates/preferences/set', { method: 'POST', token: 'bob', input: { targetAccountId: f.bob, change } });
  assert.equal((await set({ podId: f.pod, muted: true })).status, 204);
  await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' }); const before = await inbox.preferences(f.bob);
  const left = await set({ podId: f.pod, muted: false }), missing = await set({ podId: 'pod_nonexistent', muted: true });
  assert.equal(left.status, 403); assert.equal(missing.status, 403); assert.deepEqual(left.data, missing.data);
  assert.deepEqual(await inbox.preferences(f.bob), before); assert.equal((await set({ mode: 'off' })).status, 204);
});

test('Owned Game story HTTP uses canonical post copies and gated entry preserves reader/export/removal recovery', async t => {
  const f = await fixture(t), game = { gameId: 'game_storyown', completionVerified: true, completedAt: 1000, commanderName: 'Own Commander', tableSize: 4, won: false, tied: true, place: 1,
    achievementFacts: { durationMs: 0, PRIVATE_OPPONENT: 'PRIVATE' }, sourceGameId: 'PRIVATE_ROOM' };
  await f.accountHistory.store.update(`account-history/verified-progress/${f.alice}.json`, () => ({ games: { owned: game } }));
  await f.accountHistory.store.update(`account-history/verified-progress/${f.bob}.json`, () => ({ games: { foreign: { ...game, gameId: 'game_foreign' } } }));
  const raw = await f.open({ podFeedEnabled: true, podGameStoriesEnabled: true, communityUpdatesEnabled: true }), feed = `/api/competitions/pods/${f.pod}/feed`;
  const request = (path, options = {}) => raw(path, { ...options, headers: { 'x-pod-story-representation': '1', ...options.headers } });
  const sources = await request(feed + '/game-story-sources', { method: 'POST', input: { targetAccountId: f.alice } });
  assert.equal(sources.status, 200); assert.deepEqual(sources.data.data.items.map(row => row.gameId), [game.gameId]); assert.doesNotMatch(JSON.stringify(sources.data), /PRIVATE/);
  const input = { targetAccountId: f.alice, createRequestId: 'http_story_create', content: { text: 'My account of this game' }, story: { gameId: game.gameId, fields: ['durationMs', 'result'] } };
  const posted = await request(feed + '/posts', { method: 'POST', input }); assert.equal(posted.status, 201);
  assert.deepEqual(posted.data.data.entry.story, { kind: 'game-story', attachment: { kind: 'saved-game', schemaVersion: 1, facts: { result: 'tied', durationMs: 0 } } });
  assert.doesNotMatch(JSON.stringify(posted.data), /game_storyown|selection|PRIVATE/);
  await f.accountHistory.removeGame(f.alice, game.gameId);
  assert.equal((await request(feed + '/posts', { method: 'POST', input })).status, 201);
  const foreign = await request(feed + '/posts', { method: 'POST', input: { ...input, createRequestId: 'foreign_story_create', story: { gameId: 'game_foreign', fields: [] } } }); assert.equal(foreign.status, 404);
  const old = await f.open({ podFeedEnabled: true, podGameStoriesEnabled: false }), gated = (path, options = {}) => old(path, { ...options, headers: { 'x-pod-story-representation': '1', ...options.headers } }), start = f.databaseCalls.length;
  assert.equal((await gated(feed + '/game-story-sources', { method: 'POST', input: { targetAccountId: f.alice } })).status, 404); assert.equal(f.databaseCalls.length, start);
  const read = await gated(feed + '/open', { method: 'POST', token: 'bob', input: {} }); assert.equal(read.status, 200); assert.deepEqual(read.data.data.entries[0].story, posted.data.data.entry.story);
  const legacy = await old(feed + '/open', { method: 'POST', token: 'bob', input: {} }); assert.equal(legacy.status, 200); assert.equal(legacy.data.data.entries[0].story, undefined); assert.equal(legacy.data.data.entries[0].content.text, input.content.text);
  const exported = []; let cursor = null;
  do { const page = await gated('/api/account/export/pod-content', { method: 'POST', input: { targetAccountId: f.alice, cursor } }); assert.equal(page.status, 200);
    exported.push(...page.data.data.entries); cursor = page.data.data.nextCursor; } while (cursor);
  assert.deepEqual(exported.find(entry => entry.id === posted.data.data.entry.id).story, posted.data.data.entry.story); assert.doesNotMatch(JSON.stringify(exported), /game_storyown|selection|PRIVATE/);
  const reply = await request(feed + '/posts/' + posted.data.data.entry.id + '/comments', { method: 'POST', token: 'bob', input: { targetAccountId: f.bob, createRequestId: 'story_plain_reply', content: { text: 'Independent reply' } } }); assert.equal(reply.status, 201);
  await waitForReplyDelivery(f, reply);
  const notices = await request('/api/community/updates/list', { method: 'POST', input: { targetAccountId: f.alice } });
  assert.deepEqual(notices.data.data.items.map(item => item.replyId), [reply.data.data.entry.id]);
  const noticeId = notices.data.data.items[0].id;
  const legacyOpen = await raw('/api/community/updates/open', { method: 'POST', input: { targetAccountId: f.alice, noticeId } }); assert.equal(legacyOpen.status, 200); assert.equal(legacyOpen.data.data.root.story, undefined);
  const currentOpen = await request('/api/community/updates/open', { method: 'POST', input: { targetAccountId: f.alice, noticeId } }); assert.deepEqual(currentOpen.data.data.root.story, posted.data.data.entry.story);
  assert.equal((await gated(feed + '/posts/' + posted.data.data.entry.id, { method: 'DELETE', input: { targetAccountId: f.alice } })).status, 200);
  const replies = await gated(feed + '/posts/' + posted.data.data.entry.id + '/comments/history', { method: 'POST', token: 'bob', input: { targetAccountId: f.bob } });
  assert.equal(replies.data.data.parentRemoved, true); assert.equal(replies.data.data.entries[0].content.text, 'Independent reply'); assert.equal(replies.data.data.entries[0].story, undefined);
});

test('My moment HTTP negotiates typed cards, preserves legacy complete export and retains disabled copy recovery', async t => {
  const f = await fixture(t), card = { schemaVersion: 1, id: 'commander-magnet', category: 'Commander Magnet', title: 'Marked by Legends', variant: 1,
    line: 'One commander kept finding you.', fact: '12 commander damage from one commander', art: 'commander-magnet' };
  await f.accountHistory.store.write(`account-history/verified-progress/${f.alice}.json`, { games: {
    source: { gameId: 'game_moment', completionVerified: true, completedAt: 1000, tableSize: 4, accoladeId: card.id, personalMoment: card },
    old: { gameId: 'game_old', completionVerified: true, completedAt: 999, tableSize: 4, accoladeId: card.id },
  } });
  const raw = await f.open({ podFeedEnabled: true, podGameStoriesEnabled: true }), base = `/api/competitions/pods/${f.pod}/feed`;
  const request = (path, input, version = '2') => raw(path, { method: 'POST', input, headers: version ? { 'x-pod-story-representation': version } : {} });
  const page = await request(base + '/personal-moment-sources', { targetAccountId: f.alice }); assert.equal(page.status, 200); assert.deepEqual(page.data.data.items.map(row => row.gameId), ['game_moment']);
  const intent = { targetAccountId: f.alice, createRequestId: 'moment_typed_post', content: { text: 'My own caption' }, story: { kind: 'personal-moment', selection: { gameId: 'game_moment' } } };
  const first = await request(base + '/posts', intent); assert.equal(first.status, 201); assert.deepEqual(first.data.data.entry.story, { kind: 'personal-moment', attachment: card });
  assert.doesNotMatch(JSON.stringify(first.data), /game_moment|selection/);
  await f.accountHistory.removeGame(f.alice, 'game_moment'); assert.deepEqual((await request(base + '/posts', intent)).data, first.data);
  const narrative = await request(base + '/posts', { ...intent, createRequestId: 'moment_narrative', story: { kind: 'personal-moment' } }); assert.equal(narrative.status, 201); assert.deepEqual(narrative.data.data.entry.story, { kind: 'personal-moment' });
  for (const version of [null, '1']) { const legacy = await request(base + '/open', {}, version); assert.equal(legacy.status, 200); assert.ok(legacy.data.data.entries.every(entry => entry.story === undefined)); }
  async function exportedRows(version) { const entries = []; let cursor = null;
    do { const page = await request('/api/account/export/pod-content', { targetAccountId: f.alice, cursor }, version); assert.equal(page.status, 200);
      entries.push(...page.data.data.entries); cursor = page.data.data.nextCursor; } while (cursor); return entries;
  }
  const exported = await exportedRows('1'), row = exported.find(entry => entry.id === first.data.data.entry.id); assert.equal(row.story, undefined); assert.deepEqual(row.personalMomentStory, first.data.data.entry.story);
  const typed = await exportedRows('2'); assert.deepEqual(typed.find(entry => entry.id === row.id).story, first.data.data.entry.story);
  assert.doesNotMatch(JSON.stringify([exported, typed]), /game_moment|selection/);
  const off = await f.open({ podFeedEnabled: true, podGameStoriesEnabled: false });
  assert.equal((await off(base + '/personal-moment-sources', { method: 'POST', input: { targetAccountId: f.alice } })).status, 404);
  const retained = await off(base + '/open', { method: 'POST', input: {}, headers: { 'x-pod-story-representation': '2' } }); assert.equal(retained.status, 200); assert.deepEqual(retained.data.data.entries.find(entry => entry.id === row.id).story, first.data.data.entry.story);
  assert.equal((await off(base + '/posts/' + row.id, { method: 'DELETE', input: { targetAccountId: f.alice } })).status, 200);
});

test('Community inbox cleanup HTTP: feature-off DELETE closes the real recipient and preserves another account', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore, now: () => 1000 });
  const own = await inbox.append(f.alice, inboxReply(1)), other = await inbox.append(f.bob, inboxReply(1));
  const request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  assert.equal((await request(config, { token: null })).data.podConversationEnabled, false);
  assert.equal((await request(conversation(f.pod, 'open'), { method: 'POST', input: {} })).status, 404);
  assert.equal((await request(`/api/competitions/pods/${f.pod}/feed/open`, { method: 'POST', input: {} })).status, 404);
  // There is no member inbox route or invented inbox option in this checkpoint.
  assert.equal((await request('/api/competitions/inbox/open', { method: 'POST', input: {} })).status, 404);
  const intent = { deletionId: randomUUID(), targetAccountId: f.alice };
  const response = await request('/api/account', { method: 'DELETE', input: intent });
  assert.equal(response.status, 204); assert.equal(response.cache, 'no-store');
  const journal = await f.accountHistory.store.read(deletionJournal('alice'));
  assert.equal(journal.schemaVersion, 3);
  assert.deepEqual(journal.operations[intent.deletionId].participants.communityInbox, { participant: 'communityInbox', ...intent, erased: true });
  assert.deepEqual(await f.competitionStore.read(inboxRoot(f.alice) + '/head.json'), { schemaVersion: 1, state: 'closed' });
  await assert.rejects(inbox.get(f.alice, own.id), { code: 'INBOX_CLOSED' });
  await assert.rejects(inbox.append(f.alice, inboxReply(2)), { code: 'INBOX_CLOSED' });
  assert.deepEqual(await inbox.get(f.bob, other.id), other);
  assert.equal(await f.accountHistory.existingAccount('bob'), f.bob);
});

test('Community inbox cleanup HTTP: unknown new erase ACK retains step1 and A mapping until same-A resume', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore });
  const own = await inbox.append(f.alice, inboxReply(1)), other = await inbox.append(f.bob, inboxReply(1));
  const request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  const intent = { deletionId: randomUUID(), targetAccountId: f.alice }, send = f.ledger.fetch.bind(f.ledger); let lost = false;
  f.ledger.fetch = async (url, options) => {
    const response = await send(url, options);
    if (!lost && options?.method === 'PUT' && response.ok
      && new URL(url).pathname.startsWith('/staging/' + inboxRoot(f.alice) + '/rows/') && JSON.parse(options.body).state === 'closed') {
      lost = true; await response.arrayBuffer(); throw new Error('Private fixture inbox erase ACK lost');
    }
    return response;
  };
  try {
    const response = await request('/api/account', { method: 'DELETE', input: intent });
    assert.equal(response.status, 503); assert.equal(response.data.error.code, 'ACCOUNT_DELETION_UNAVAILABLE');
    assert.doesNotMatch(JSON.stringify(response.data), /Private fixture|recipient_|rows\//);
    assert.equal(lost, true);
    const row = (await f.accountHistory.store.read(deletionJournal('alice'))).operations[intent.deletionId];
    assert.equal(row.step, 1); assert.equal(row.participants.trackerAccount.erased, true);
    assert.equal(Object.hasOwn(row.participants, 'communityInbox'), false);
    assert.equal(await f.accountHistory.existingAccount('alice'), f.alice);
    assert.equal((await f.accountHistory.store.read(`account-history/accounts/${f.alice}.json`)).accountId, f.alice);
    await assert.rejects(inbox.get(f.alice, own.id), { code: 'INBOX_CLOSED' });
    const context = (await request('/api/account/deletion-context')).data.context;
    assert.equal(context.targetAccountId, f.alice); assert.equal(context.available, false);
    assert.deepEqual(context.pendingDeletions, [{ ...intent, step: 1, status: 'pending' }]);
  } finally { f.ledger.fetch = send; }
  const fresh = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  assert.equal((await fresh('/api/account', { method: 'DELETE', input: intent })).status, 204);
  assert.equal(await f.accountHistory.existingAccount('alice'), null);
  assert.deepEqual(await f.competitionStore.read(inboxRoot(f.alice) + '/head.json'), { schemaVersion: 1, state: 'closed' });
  assert.deepEqual(await inbox.get(f.bob, other.id), other);
});

test('Community inbox cleanup HTTP: completed legacy v2 resumes fixed A beside same-provider replacement B', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore });
  const own = await inbox.append(f.alice, inboxReply(1)), intent = { deletionId: randomUUID(), targetAccountId: f.alice };
  const legacy = new AccountDeletion({ accountHistory: f.accountHistory, competitionEraser: f.competitionEraser, now: () => 900 });
  await legacy.delete('alice', intent);
  assert.deepEqual(await f.registry.eraseAuthor(f.alice), { erased: true });
  assert.equal((await f.setups.eraseAccount(f.alice)).erased, true);
  const original = (await f.accountHistory.store.read(deletionJournal('alice'))).operations[intent.deletionId];
  const prior = Object.fromEntries(['authorContent', 'trackerAccount'].map(participant => [participant, { participant, ...intent, erased: true }]));
  // Represent the old v2 checkpoint only after its two real owners completed.
  await f.accountHistory.store.update(deletionJournal('alice'), current => ({ ...current, schemaVersion: 2, operations: {
    ...current.operations, [intent.deletionId]: { ...original, participants: prior },
  } }));
  const replacement = await f.accountHistory.ensureAccount('alice'); assert.notEqual(replacement, f.alice);
  await f.accountHistory.createDeck(replacement, { commanderName: 'Replacement B', colors: ['G'] });
  const kept = await inbox.append(replacement, inboxReply(2));
  const paths = ['accounts', 'decks', 'games'].map(kind => `account-history/${kind}/${replacement}.json`);
  const before = await Promise.all(paths.map(path => f.accountHistory.store.read(path)));
  f.registry.eraseAuthor = f.setups.eraseAccount = () => assert.fail('Acknowledged legacy cleanup repeated');
  const request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  const context = (await request('/api/account/deletion-context')).data.context;
  assert.equal(context.targetAccountId, replacement); assert.equal(context.available, true);
  assert.deepEqual(context.pendingDeletions, [{ ...intent, step: 4, status: 'pending' }]);
  assert.equal((await request('/api/account', { method: 'DELETE', input: intent })).status, 204);
  const saved = await f.accountHistory.store.read(deletionJournal('alice')); assert.equal(saved.schemaVersion, 3);
  assert.deepEqual(saved.operations[intent.deletionId], { ...original, participants: {
    ...prior, communityInbox: { participant: 'communityInbox', ...intent, erased: true },
  } });
  assert.equal(await f.accountHistory.existingAccount('alice'), replacement);
  assert.deepEqual(await Promise.all(paths.map(path => f.accountHistory.store.read(path))), before);
  assert.deepEqual(await inbox.get(replacement, kept.id), kept);
  await assert.rejects(inbox.get(f.alice, own.id), { code: 'INBOX_CLOSED' });
});

test('Community inbox export HTTP: feature-off bounded owned pages are read-only and share the cleanup fence', { timeout: 15000 }, async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore, now: () => 1000 }), ids = [];
  for (let n = 1; n <= 23; n++) ids.push((await inbox.append(f.alice, inboxReply(n))).id);
  const readId = ids[0]; await inbox.markRead(f.alice, readId); const kept = await inbox.append(f.bob, inboxReply(1));
  let allocations = 0; f.accountHistory.ensureAccount = () => { allocations++; assert.fail('Privacy export allocated a profile'); };
  const request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  assert.equal((await request(config, { token: null })).data.podConversationEnabled, false);
  const path = '/api/account/export/community-inbox', start = f.databaseCalls.length;
  const first = await request(path, { method: 'POST', input: { targetAccountId: f.alice } });
  const second = await request(path, { method: 'POST', input: { targetAccountId: f.alice, cursor: first.data.data.nextCursor } });
  const trace = f.databaseCalls.slice(start);
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  assert.equal(first.cache, 'no-store'); assert.equal(second.cache, 'no-store');
  assert.equal(first.data.targetAccountId, f.alice); assert.equal(second.data.targetAccountId, f.alice);
  assert.equal(first.data.data.items.length, 20); assert.equal(second.data.data.items.length, 3); assert.equal(second.data.data.nextCursor, null);
  const items = [...first.data.data.items, ...second.data.data.items];
  assert.deepEqual(items.map(row => row.id), ids.sort().reverse()); assert.equal(items.filter(row => row.read).length, 1);
  assert.equal(items.find(row => row.id === readId).read, true);
  for (const row of items) assert.deepEqual(Object.keys(row).sort(), ['attention', 'createdAt', 'id', 'kind', 'podId', 'postId', 'read', 'replyId']);
  assert.doesNotMatch(JSON.stringify(first.data.data), /schemaVersion|state|recipient_|proof|head|acct_/);
  assert.ok(trace.every(call => call.method === 'GET'));
  const queries = trace.filter(call => call.path === '/staging/' + inboxRoot(f.alice) + '/rows.json' && call.query);
  assert.equal(queries.length, 2); assert.ok(queries[0].returnedEntries <= 21); assert.ok(queries[1].returnedEntries <= 22);
  assert.ok(trace.every(call => call.path !== '/staging/' + inboxRoot(f.alice) + '.json'));
  for (const [token, input, status] of [[null, { targetAccountId: f.alice }, 401], ['alice', {}, 400],
    ['alice', { targetAccountId: f.bob }, 409], ['outsider', { targetAccountId: f.alice }, 409],
    ['bob', { targetAccountId: f.bob, cursor: first.data.data.nextCursor }, 400]]) {
    const denied = await request(path, { method: 'POST', token, input });
    assert.equal(denied.status, status); assert.equal(denied.cache, 'no-store');
    assert.equal(Object.hasOwn(denied.data, 'data'), false); assert.doesNotMatch(JSON.stringify(denied.data), new RegExp(kept.id));
  }
  assert.equal(await f.accountHistory.existingAccount('outsider'), null);
  const incomplete = await f.open({ podConversationEnabled: false, podFeedEnabled: false, podContentPrivacy: { registry: f.registry } });
  assert.equal((await incomplete(path, { method: 'POST', input: { targetAccountId: f.alice } })).status, 503);
  assert.equal(allocations, 0);
  const deletion = { deletionId: randomUUID(), targetAccountId: f.alice };
  const pendingCleanup = await request('/api/account', { method: 'DELETE', input: deletion });
  assert.equal(pendingCleanup.status, 503); assert.equal(pendingCleanup.data.error.code, 'ACCOUNT_DELETION_UNAVAILABLE');
  const pendingRow = (await f.accountHistory.store.read(deletionJournal('alice'))).operations[deletion.deletionId];
  assert.equal(pendingRow.step, 1); assert.equal(Object.hasOwn(pendingRow.participants, 'communityInbox'), false);
  assert.equal(await f.accountHistory.existingAccount('alice'), f.alice);
  assert.equal((await request('/api/account', { method: 'DELETE', input: deletion })).status, 204);
  assert.deepEqual(await f.competitionStore.read(inboxRoot(f.alice) + '/head.json'), { schemaVersion: 1, state: 'closed' });
  assert.equal((await request(path, { method: 'POST', input: { targetAccountId: f.alice } })).status, 409);
  assert.equal(await f.accountHistory.existingAccount('alice'), null); assert.equal(allocations, 0);
  assert.deepEqual(await inbox.get(f.bob, kept.id), kept);
  t.diagnostic(JSON.stringify({ exportGets: trace.length, physicalQueryRows: queries.map(call => call.returnedEntries),
    responseBytes: trace.reduce((sum, call) => sum + (call.responseBytes ?? 0), 0), exportWrites: 0, allocations }));
});

test('Community inbox export HTTP: final account wait rechecks real recipient closure before returning metadata', { timeout: 10000 }, async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.competitionStore });
  await inbox.append(f.alice, inboxReply(1));
  const request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), available = f.accountHistory.isAccountAvailable.bind(f.accountHistory);
  let count = 0, held = false;
  t.after(() => { release.resolve(); f.accountHistory.isAccountAvailable = available; });
  f.accountHistory.isAccountAvailable = async account => {
    const snapshot = await available(account);
    if (account === f.alice && ++count === 2 && !held) { held = true; entered.resolve(); await release.promise; }
    return snapshot;
  };
  const start = f.databaseCalls.length;
  const pending = request('/api/account/export/community-inbox', { method: 'POST', input: { targetAccountId: f.alice } })
    .then(value => ({ value }), error => ({ error }));
  try {
    assert.equal(await Promise.race([entered.promise.then(() => true), pending.then(() => false)]), true);
    await f.accountHistory.closeDeletionTarget(f.alice); assert.deepEqual(await inbox.eraseAccount(f.alice), { erased: true });
    assert.equal(await f.accountHistory.existingAccount('alice'), f.alice); assert.equal(await available(f.alice), false);
  } finally { release.resolve(); }
  const result = await pending; assert.ifError(result.error);
  assert.equal(result.value.status, 409); assert.equal(result.value.cache, 'no-store'); assert.equal(result.value.data.error.code, 'INBOX_CLOSED');
  assert.equal(Object.hasOwn(result.value.data, 'data'), false);
  const queries = f.databaseCalls.slice(start).filter(call => call.query && call.path.endsWith('/rows.json'));
  assert.equal(queries.length, 1, 'Finalization must not query the payload again after account checks');
});

function rawWhole(request, headers, path = '/api/account/export') {
  return new Promise((resolve, reject) => {
    const pending = httpRequest(request.origin, { method: 'GET', path, headers }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); resolve({ status: response.statusCode, headers: response.headers, data: text ? JSON.parse(text) : null }); });
    });
    pending.on('error', reject); pending.setTimeout(5000, () => pending.destroy(new Error('Local whole export timed out'))); pending.end();
  });
}
const wholeHeaders = (target, accept = WHOLE_EXPORT_V2, token = 'alice') => ({
  ...(token === null ? {} : { authorization: 'Bearer ' + token }), ...(target === undefined ? {} : { 'x-account-target': target }),
  ...(accept === null ? {} : { accept }), 'x-community-updates-representation': '4',
});
function wholeDenied(value, status, code) {
  assert.equal(value.status, status); assert.equal(value.headers['cache-control'], 'no-store');
  assert.ok(value.headers.vary?.toLowerCase().split(/\s*,\s*/).includes('accept'));
  assert.match(value.headers['content-type'], /^application\/json/);
  if (code) assert.equal(value.data.error.code, code);
  assert.equal(Object.hasOwn(value.data, 'export'), false); assert.equal(Object.hasOwn(value.data, 'sections'), false);
  assert.doesNotMatch(JSON.stringify(value.data), /PRIVATE|snapshot/);
}

test('Whole export v2: negotiation rejects legacy and ambiguous headers before any private operation', { timeout: 10000 }, async t => {
  const f = await fixture(t); let verified = 0;
  const request = await f.open({ podConversationEnabled: false, podFeedEnabled: false,
    accountVerifier: { verify: async () => { verified++; return { providerSubject: 'alice' }; } } });
  const names = ['ensureAccount', 'existingAccount', 'isAccountAvailable', 'export'], saved = Object.fromEntries(names.map(name => [name, f.accountHistory[name].bind(f.accountHistory)]));
  let privateCalls = 0;
  for (const name of names) f.accountHistory[name] = () => { privateCalls++; throw new Error('PRIVATE_SHOULD_NOT_RUN'); };
  const start = f.databaseCalls.length;
  for (const accept of [null, '', '*/*', 'application/json', 'application/vnd.fivefoldarc.account-export-v1+json',
    WHOLE_EXPORT_V2 + ';q=0', WHOLE_EXPORT_V2 + ', application/json']) {
    wholeDenied(await rawWhole(request, wholeHeaders(f.alice, accept)), 406, 'ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED');
  }
  wholeDenied(await rawWhole(request, ['Host', new URL(request.origin).host, 'Authorization', 'Bearer alice', 'X-Account-Target', f.alice,
    'Accept', WHOLE_EXPORT_V2, 'accept', WHOLE_EXPORT_V2]), 406);
  wholeDenied(await rawWhole(request, wholeHeaders(f.alice), '/api/account/export?ignored=1'), 400, 'ACCOUNT_EXPORT_INPUT');
  wholeDenied(await rawWhole(request, wholeHeaders(f.alice), '/api/account/../account/export'), 400);
  assert.equal(verified, 0); assert.equal(privateCalls, 0); assert.equal(f.databaseCalls.length, start);
  for (const name of names) f.accountHistory[name] = saved[name];
  f.accountHistory.ensureAccount = () => assert.fail('V2 initialized an account');
  const personal = await f.accountHistory.export(f.alice); f.accountHistory.export = async account => { assert.equal(account, f.alice); return personal; };
  const before = f.databaseCalls.length;
  const accepted = await rawWhole(request, wholeHeaders(f.alice, ' \t' + WHOLE_EXPORT_V2.toUpperCase() + ' \t'));
  assert.equal(accepted.status, 200); assert.equal(accepted.headers['content-type'], WHOLE_EXPORT_V2);
  assert.equal(accepted.headers['cache-control'], 'no-store'); assert.match(accepted.headers.vary, /Accept/i);
  assert.deepEqual(accepted.data, { exportVersion: 2, targetAccountId: f.alice, export: personal, sections: { podContent: true, communityInbox: true, communityInboxState: true } });
  assert.ok(f.databaseCalls.slice(before).every(call => !/community-inbox|pod-group/.test(call.path)));
  await new CommunityInboxStore({ store: f.competitionStore }).append(f.alice, inboxReply(1));
  const seededStart = f.databaseCalls.length, seeded = await rawWhole(request, wholeHeaders(f.alice));
  assert.deepEqual(seeded.data, accepted.data);
  assert.ok(f.databaseCalls.slice(seededStart).every(call => call.method === 'GET' && !/community-inbox|pod-group/.test(call.path)));
});

test('Whole export v2: intended but incomplete privacy never falls back to account initialization', async t => {
  const f = await fixture(t); let calls = 0;
  for (const name of ['ensureAccount', 'existingAccount', 'isAccountAvailable', 'export']) f.accountHistory[name] = () => { calls++; throw new Error('PRIVATE_UNREADY'); };
  for (const options of [{ podContentPrivacy: null }, { podContentPrivacy: {} }, { podContentPrivacy: { registry: f.registry } },
    { podContentPrivacy: { registry: null, setups: f.setups } }, { competitionEraser: {} }, { accountVerifier: null },
    { podContentPrivacy: undefined, podConversationEnabled: true }, { podContentPrivacy: undefined, podConversationEnabled: false, podFeedEnabled: false }]) {
    const request = await f.open(options), start = f.databaseCalls.length;
    wholeDenied(await rawWhole(request, wholeHeaders(f.alice)), 503, 'ACCOUNT_EXPORT_UNAVAILABLE');
    wholeDenied(await rawWhole(request, wholeHeaders(f.alice, null)), 503, 'ACCOUNT_EXPORT_UNAVAILABLE');
    assert.equal(f.databaseCalls.length, start);
  }
  const { server } = createRealtimeServer({ appEnv: 'local', autoRecoverRooms: false, accountHistory: f.accountHistory,
    accountVerifier: { verify: async () => { calls++; return { providerSubject: 'alice' }; } } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const accountOnly = { origin: `http://127.0.0.1:${server.address().port}` };
  wholeDenied(await rawWhole(accountOnly, wholeHeaders(f.alice)), 503, 'ACCOUNT_EXPORT_UNAVAILABLE');
  wholeDenied(await rawWhole(accountOnly, wholeHeaders(f.alice, 'application/vnd.fivefoldarc.account-export-v1+json')), 406);
  assert.equal(calls, 0);
});

test('Whole export v2: auth target and source failures never expose private status or payload', async t => {
  const f = await fixture(t), request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  f.accountHistory.ensureAccount = () => assert.fail('V2 initialized an account');
  wholeDenied(await rawWhole(request, wholeHeaders(f.alice, WHOLE_EXPORT_V2, null)), 401, 'ACCOUNT_EXPORT_AUTH_REQUIRED');
  wholeDenied(await rawWhole(request, wholeHeaders(undefined)), 409, 'ACCOUNT_TARGET_REQUIRED');
  wholeDenied(await rawWhole(request, wholeHeaders('bad-target')), 400, 'ACCOUNT_INPUT');
  wholeDenied(await rawWhole(request, wholeHeaders(f.bob)), 409, 'ACCOUNT_TARGET_CHANGED');
  wholeDenied(await rawWhole(request, wholeHeaders(f.alice, WHOLE_EXPORT_V2, 'outsider')), 409, 'ACCOUNT_TARGET_CHANGED');
  for (const failure of [false, undefined, Object.assign(new Error('PRIVATE_SOURCE'), { status: 418, snapshot: 'PRIVATE' })]) {
    f.accountHistory.export = async () => { throw failure; };
    wholeDenied(await rawWhole(request, wholeHeaders(f.alice)), 503, 'ACCOUNT_EXPORT_UNAVAILABLE');
  }
  f.accountHistory.export = async () => false;
  wholeDenied(await rawWhole(request, wholeHeaders(f.alice)), 503, 'ACCOUNT_EXPORT_UNAVAILABLE');
  for (const [verify, status] of [[async () => { throw false; }, 503], [async () => { throw new Error('PRIVATE_VERIFY'); }, 503], [async () => undefined, 401]]) {
    const other = await f.open({ podConversationEnabled: false, podFeedEnabled: false, accountVerifier: { verify } });
    wholeDenied(await rawWhole(other, wholeHeaders(f.alice)), status);
  }
});

for (const sourceFailed of [false, true]) test(`Whole export v2: current account replacement overrides source failed=${sourceFailed}`, { timeout: 10000 }, async t => {
  const f = await fixture(t), request = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  if (sourceFailed) f.accountHistory.export = async () => { throw false; };
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), available = f.accountHistory.isAccountAvailable.bind(f.accountHistory); let calls = 0;
  t.after(() => { release.resolve(); f.accountHistory.isAccountAvailable = available; });
  f.accountHistory.isAccountAvailable = async id => { const snapshot = await available(id); if (id === f.alice && ++calls === 2) { entered.resolve(); await release.promise; } return snapshot; };
  const pending = rawWhole(request, wholeHeaders(f.alice));
  try {
    await entered.promise; await f.accountHistory.detachDeletionTarget('alice', f.alice);
    const replacement = await f.accountHistory.ensureAccount('alice'); assert.notEqual(replacement, f.alice);
  } finally { release.resolve(); }
  wholeDenied(await pending, 409, 'ACCOUNT_TARGET_CHANGED');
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
  const wholeExport = await disabled('/api/account/export', { headers: { accept: WHOLE_EXPORT_V2, 'x-account-target': f.bob }, token: 'bob' });
  assert.equal(wholeExport.status, 200);
  assert.deepEqual(Object.keys(wholeExport.data).sort(), ['export', 'exportVersion', 'sections', 'targetAccountId']);
  assert.equal(wholeExport.data.exportVersion, 2); assert.equal(wholeExport.data.targetAccountId, f.bob); assert.equal(wholeExport.data.export.schemaVersion, 1);
  assert.deepEqual(wholeExport.data.sections, { podContent: true, communityInbox: true, communityInboxState: true });
  assert.equal((await disabled('/api/account/export', { token: 'bob', headers: { accept: WHOLE_EXPORT_V2, 'x-account-target': f.alice } })).status, 409);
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

test('Mounted meetup invitation blocks are private, stop new sends and Updates, and survive removal of their meetup', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const request = await f.open({ podChallengesEnabled: true, communityUpdatesEnabled: true });
  const requestContext = new AsyncLocalStorage(), requestCalls = [], emit = request.server.emit;
  request.server.emit = function (event, ...args) {
    if (event !== 'request') return emit.call(this, event, ...args);
    return requestContext.run(args[0].headers['x-test-invitation-observation'] ?? null, () => emit.call(this, event, ...args));
  };
  t.after(() => { request.server.emit = emit; requestContext.disable(); });
  const create = async title => {
    const saved = await request(conversation(f.pod, 'entries'), { method: 'POST', input: {
      targetAccountId: f.alice, kind: 'meetup', createRequestId: randomUUID(),
      content: { title, startsAt: 1_900_000_000_000, timeZone: 'UTC', place: { kind: 'remote', label: 'Remote meetup' }, status: 'scheduled' },
    } });
    assert.equal(saved.status, 201);
    return saved.data.data.entry.id;
  };
  const challenge = (plan, action, token, change, headers) => request(conversation(f.pod, 'plans/' + plan + '/challenge/' + action),
    { method: 'POST', token, headers, input: { targetAccountId: f[token], planRevision: 1, ...change } });
  const change = (plan, token, operation, expectedVersion, memberId, requestId = randomUUID(), headers) => challenge(plan, 'change', token,
    { operation, expectedVersion, requestId, ...(memberId ? { memberId } : {}) }, headers);
  const updates = (operation, input = {}) => request('/api/community/updates/' + operation,
    { method: 'POST', token: 'bob', headers: { 'x-community-updates-representation': '2' }, input: { targetAccountId: f.bob, ...input } });
  const settings = '/api/account/meetup-invitation-blocks';
  const owner = { token: 'bob', headers: { 'x-account-target': f.bob } };
  const original = await create('Original meetup'), later = await create('Later meetup');
  assert.equal((await updates('preferences/set', { change: { podId: f.pod, privateInvitations: true } })).status, 204);
  const allowed = await change(original, 'bob', 'allow', 0), member = allowed.data.data.memberId;
  assert.equal((await change(original, 'alice', 'invite', 1, member)).status, 200);
  const oldNotice = (await updates('list')).data.data.items[0];
  assert.equal(oldNotice.planId, original);
  assert.equal((await change(later, 'bob', 'allow', 0)).status, 200);
  const ordinary = await change(later, 'alice', 'invite', 0, member);
  assert.equal(ordinary.data.error.code, 'GROUP_CONTENT_CONFLICT');
  assert.equal((await challenge(original, 'block', 'alice')).status, 403, 'organizer cannot block themselves');
  assert.equal((await challenge(original, 'block', 'bob', { memberId: member })).status, 400, 'client cannot choose a block target');

  const fetchBefore = f.ledger.fetch;
  const prepared = Promise.withResolvers(), releaseSend = Promise.withResolvers();
  t.after(() => { f.ledger.fetch = fetchBefore; releaseSend.resolve(); });
  let preparedPath;
  f.ledger.fetch = async (url, options) => {
    const observation = requestContext.getStore();
    if (observation) requestCalls.push({ observation, method: options?.method ?? 'GET', path: new URL(url).pathname });
    const result = await fetchBefore(url, options);
    if (!preparedPath && result.ok && options?.method === 'PUT' && url.includes('/community-invitation-work-v1/jobs/')) {
      preparedPath = new URL(url).pathname;
      prepared.resolve();
      await releaseSend.promise;
    }
    return result;
  };
  const droppedAttempt = randomUUID();
  const pending = change(later, 'alice', 'invite', 1, member, droppedAttempt);
  await Promise.race([prepared.promise, pending.then(() => assert.fail('send finished before the prepared work gate'))]);
  try { assert.equal((await challenge(original, 'block', 'bob')).status, 200); }
  finally { releaseSend.resolve(); }
  const denied = await pending;
  assert.equal(denied.status, ordinary.status);
  assert.deepEqual(denied.data, ordinary.data);
  assert.deepEqual(await f.ledger.read(preparedPath.slice(1)), { state: 'closed' });
  const snapshot = () => Promise.all([f.ledger.read('staging/' + inboxRoot(f.bob) + '/head.json'),
    f.ledger.read('staging/community-invitation-work-v1/jobs.json')]);
  const before = await snapshot(), observation = randomUUID();
  assert.deepEqual((await change(later, 'alice', 'invite', 1, member, randomUUID(), { 'x-test-invitation-observation': observation })).data, ordinary.data);
  const observed = requestCalls.filter(call => call.observation === observation);
  assert.ok(observed.some(call => call.method === 'GET' && call.path.includes('/account-history/meetup-invitation-blocks/')),
    'the blocked HTTP request storage observation must capture its actual retained-block read');
  // An older sweep can replay same-byte cleanup concurrently. Attribute writes
  // to this actual request, and independently retain the full durable-state check.
  const writes = observed.filter(call => call.method !== 'GET');
  assert.deepEqual(writes, [], 'a blocked send writes neither an invitation nor an Update');
  assert.deepEqual(await snapshot(), before, 'a blocked send and concurrent cleanup change neither inbox head nor invitation work');
  assert.equal((await challenge(later, 'state', 'bob')).data.data.state, 'available');
  assert.deepEqual((await updates('list')).data.data.items, [oldNotice]);
  assert.equal((await updates('open', { noticeId: oldNotice.id })).status, 404, 'an older invitation cannot reveal a blocked organizer or meetup');

  const listed = await request(settings, owner), [block] = listed.data.data.blocks;
  assert.equal(listed.cache, 'no-store');
  assert.deepEqual(Object.keys(block).sort(), ['id', 'label']);
  assert.equal(block.label, 'Alice');
  assert.equal((await request(settings, { token: 'alice', headers: owner.headers })).status, 409);
  assert.deepEqual((await request(settings, { token: 'alice', headers: { 'x-account-target': f.alice } })).data.data.blocks, []);
  const recovery = await f.open({ podConversationEnabled: false, podFeedEnabled: false });
  const exported = await recovery('/api/account/export', { ...owner, headers: { ...owner.headers, accept: WHOLE_EXPORT_V2 } });
  assert.deepEqual(exported.data.export.preferences.blockedMeetupInvitations, [block]);
  assert.equal((await request(conversation(f.pod, 'entries/' + original), { method: 'DELETE', input: { targetAccountId: f.alice } })).status, 200);
  const removed = await recovery(settings + '/' + block.id, { ...owner, method: 'DELETE' });
  assert.deepEqual(removed.data.data.blocks, []);
  assert.equal((await updates('open', { noticeId: oldNotice.id })).status, 404, 'unblocking cannot restore a deleted meetup');
  assert.deepEqual((await change(later, 'alice', 'invite', 1, member, droppedAttempt)).data, ordinary.data,
    'a retired preparation cannot send without its Update after unblock');
  assert.equal((await challenge(later, 'state', 'bob')).data.data.state, 'available');
  const freshAttempt = randomUUID();
  const sent = await change(later, 'alice', 'invite', 1, member, freshAttempt);
  assert.equal(sent.status, 200, 'existing consent admits future sends after unblock');
  assert.deepEqual((await change(later, 'alice', 'invite', 1, member, freshAttempt)).data, sent.data,
    'an exact replay still receives the committed invitation');
  assert.ok((await updates('list')).data.data.items.some(item => item.planId === later));
  assert.equal((await challenge(later, 'block', 'bob')).status, 200);
  const deletion = { token: 'bob', method: 'DELETE', input: { targetAccountId: f.bob, deletionId: randomUUID() } };
  const erased = await recovery('/api/account', deletion);
  assert.deepEqual(await f.accountHistory.store.read('account-history/meetup-invitation-blocks/' + f.bob + '.json'), { state: 'closed' });
  if (erased.status !== 204) {
    assert.equal(erased.data.error.code, 'ACCOUNT_DELETION_UNAVAILABLE');
    // The existing coordinator processes one author bucket per request.
    const context = await recovery('/api/account/deletion-context', owner);
    assert.deepEqual(context.data.context.pendingDeletions, [{ ...deletion.input, status: 'pending', step: 1 }]);
    assert.equal((await recovery('/api/account', deletion)).status, 204);
  }
  assert.equal((await recovery(settings, owner)).status, 409);
});

test('Community Updates pause preserves both exact openers and suppresses new work through replay', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  const options = { podFeedEnabled: true, podChallengesEnabled: true, communityUpdatesEnabled: true };
  const fetchBefore = f.ledger.fetch;
  let blockRows = false, interruptedWrites = 0;
  f.ledger.fetch = async (url, input) => {
    const path = new URL(url).pathname;
    // The original writer can make inline progress, but cannot replay its
    // queue in the background before the paused instance starts.
    if (/community-(reply|invitation)-work-v1\/scan\.json$/.test(path)) throw new Error('Fixture scan unavailable');
    if (blockRows && input?.method === 'PUT' && /community-inbox-v1\/.*\/rows\//.test(path)) {
      interruptedWrites++;
      throw new Error('Fixture inbox row unavailable');
    }
    return fetchBefore(url, input);
  };
  t.after(() => { f.ledger.fetch = fetchBefore; });
  const on = await f.open(options);
  const post = (request, path, token, input, headers) => request(path, { method: 'POST', token, input, headers });
  const update = (request, action, token, input = {}) => post(request, '/api/community/updates/' + action, token,
    { targetAccountId: f[token], ...input }, { 'x-community-updates-representation': '2' });
  const feed = `/api/competitions/pods/${f.pod}/feed`;
  const root = await post(on, feed + '/posts', 'alice',
    { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text: 'Reply target' } });
  assert.equal(root.status, 201);
  const thread = feed + '/posts/' + root.data.data.entry.id + '/comments';
  const reply = (request, id) => post(request, thread, 'bob',
    { targetAccountId: f.bob, createRequestId: id, content: { text: 'A quiet reply' } });
  const oldReply = await reply(on, randomUUID());
  assert.equal(oldReply.status, 201);
  await waitForReplyDelivery(f, oldReply);
  const createPlan = async title => {
    const saved = await post(on, conversation(f.pod, 'entries'), 'alice', {
      targetAccountId: f.alice, createRequestId: randomUUID(), kind: 'meetup',
      content: { title, startsAt: 1_900_000_000_000, timeZone: 'UTC', place: { kind: 'remote', label: 'Remote meetup' }, status: 'scheduled' },
    });
    assert.equal(saved.status, 201);
    return saved.data.data.entry.id;
  };
  const change = (request, planId, token, operation, expectedVersion, requestId, memberId) =>
    post(request, conversation(f.pod, 'plans/' + planId + '/challenge/change'), token, {
      targetAccountId: f[token], planRevision: 1, operation, expectedVersion, requestId, ...(memberId ? { memberId } : {}),
    });
  assert.equal((await update(on, 'preferences/set', 'bob', { change: { podId: f.pod, privateInvitations: true } })).status, 204);
  const oldPlan = await createPlan('First meetup'), pausePlan = await createPlan('Meetup while paused');
  const allowed = await change(on, oldPlan, 'bob', 'allow', 0, randomUUID());
  assert.equal(allowed.status, 200);
  const { memberId } = allowed.data.data;
  assert.equal((await change(on, oldPlan, 'alice', 'invite', 1, randomUUID(), memberId)).status, 200);
  assert.equal((await change(on, pausePlan, 'bob', 'allow', 0, randomUUID())).status, 200);
  const [replyNotice] = (await update(on, 'list', 'alice')).data.data.items;
  const [inviteNotice] = (await update(on, 'list', 'bob')).data.data.items;
  assert.equal(replyNotice.replyId, oldReply.data.data.entry.id);
  assert.equal(inviteNotice.planId, oldPlan);

  const pendingPlan = await createPlan('Pending meetup');
  assert.equal((await change(on, pendingPlan, 'bob', 'allow', 0, randomUUID())).status, 200);
  blockRows = true;
  const earned = await reply(on, randomUUID());
  assert.equal(earned.status, 201);
  assert.equal((await change(on, pendingPlan, 'alice', 'invite', 1, randomUUID(), memberId)).status, 200);
  await until(() => interruptedWrites >= 2);
  assert.deepEqual((await update(on, 'list', 'alice')).data.data.items, [replyNotice]);
  assert.deepEqual((await update(on, 'list', 'bob')).data.data.items, [inviteNotice]);
  await on.close();
  f.ledger.fetch = fetchBefore;

  const read = await f.open({ ...options, communityUpdatesDeliveryEnabled: false });
  let recoveredReply, recoveredInvite, settled = false;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && !settled) {
    const [{ data: alice }, { data: bob }] = await Promise.all([update(read, 'list', 'alice'), update(read, 'list', 'bob')]);
    recoveredReply = alice.data.items.find(item => item.replyId === earned.data.data.entry.id);
    recoveredInvite = bob.data.items.find(item => item.planId === pendingPlan);
    if (recoveredReply && recoveredInvite) {
      const queues = await Promise.all(['reply', 'invitation'].map(kind =>
        f.competitionStore.page('community-' + kind + '-work-v1/jobs.json', { limit: 20, direction: 'asc' })));
      settled = queues.every(page => page.items.length === 2 && page.items.every(item => item.value.state === 'closed'));
    }
    if (!settled) await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(recoveredReply, 'the paused worker completed the earned reply');
  assert.ok(recoveredInvite, 'the paused worker completed the earned invitation');
  assert.ok(settled, 'the paused worker closed both outstanding jobs');
  const onlyInbox = await f.open({ communityUpdatesEnabled: true, communityUpdatesDeliveryEnabled: false, podConversationEnabled: false });
  const flags = (await onlyInbox(config)).data;
  assert.equal(flags.communityUpdatesEnabled, true);
  for (const flag of ['podConversationEnabled', 'podFeedEnabled', 'podChallengesEnabled']) assert.equal(flags[flag], false);
  const openedReply = await update(onlyInbox, 'open', 'alice', { noticeId: replyNotice.id });
  const openedInvite = await update(onlyInbox, 'open', 'bob', { noticeId: inviteNotice.id });
  assert.equal(openedReply.status, 200);
  assert.equal(openedReply.data.data.selectedReplyId, replyNotice.replyId);
  assert.equal(openedInvite.status, 200);
  assert.equal(openedInvite.data.data.invitationId, inviteNotice.invitationId);

  const start = f.databaseCalls.length;
  const replyId = randomUUID(), inviteId = randomUUID();
  assert.equal((await reply(read, replyId)).status, 201);
  const ordinary = await change(read, pausePlan, 'alice', 'invite', 1, inviteId, memberId);
  assert.equal(ordinary.status, 200);
  assert.equal(ordinary.data.data.state, 'invited');
  const resumed = await f.open(options);
  assert.equal((await reply(resumed, replyId)).status, 201);
  assert.deepEqual((await change(resumed, pausePlan, 'alice', 'invite', 1, inviteId, memberId)).data, ordinary.data);
  assert.deepEqual((await update(read, 'list', 'alice')).data.data.items, [recoveredReply, { ...replyNotice, read: true }]);
  assert.deepEqual((await update(read, 'list', 'bob')).data.data.items, [recoveredInvite, { ...inviteNotice, read: true }]);
  assert.deepEqual(f.databaseCalls.slice(start).filter(call => call.method !== 'GET' && /community-(reply|invitation)-work-v1\/jobs\//.test(call.path)), []);
});

test('scoped challenge management and an exact local opener retire old consent while preserving invitations', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const opts = { podChallengesEnabled: true, podScopedChallengeAccessEnabled: true };
  const http = await f.open(opts);
  const toMember = async account => f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod),
    await f.competitionEraser.identity(account)).id;
  f.carol = await f.accountHistory.ensureAccount('carol');
  f.outsider = await f.accountHistory.ensureAccount('outsider');
  await f.joinMember(f.carol, 'Carol');
  await f.joinMember(f.outsider, 'Other player');
  const alice = await toMember(f.alice), bob = await toMember(f.bob);
  const carol = await toMember(f.carol), other = await toMember(f.outsider);
  const role = (targetId, enabled) => f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'admin', targetId, enabled });
  const post = (action, token, input, request = http) => request(conversation(f.pod, action), {
    method: 'POST', token, input: { targetAccountId: f[token], ...input },
  });
  const policy = (type, token, member, input = {}, request) => post('challenge-access/' + member + '/' + type, token, input, request);
  const change = async (type, token, member, enabled) => {
    const before = await policy(type, token, member);
    assert.equal(before.status, 200);
    const updated = await policy(type, token, member, { enabled, expectedRevision: before.data.data.revision });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.data.enabled, enabled);
    return before.data.data.revision;
  };
  assert.equal((await policy('contact', 'bob', alice, {}, await f.open({ podChallengesEnabled: true }))).status, 404);
  assert.equal((await policy('restriction', 'bob', alice)).status, 404);
  await role(carol, true);
  await role(other, true);
  for (const target of [alice, carol, other]) assert.equal((await policy('restriction', 'carol', target)).status, 404);
  await change('restriction', 'carol', bob, true);
  await change('restriction', 'alice', bob, false);
  await change('restriction', 'alice', other, true);
  await change('restriction', 'alice', other, false);
  await role(carol, false);
  assert.equal((await policy('restriction', 'carol', bob)).status, 404);
  const meetup = await post('entries', 'alice', { kind: 'meetup', createRequestId: 'scoped_challenge_plan', content: {
    title: 'Private challenge fixture', startsAt: 1900000000000, timeZone: 'America/Los_Angeles',
    place: { kind: 'public-venue', label: 'Local fixture' }, status: 'scheduled',
  } });
  assert.equal(meetup.status, 201);
  const { id: planId } = meetup.data.data.entry;
  const { PodScopedChallengeAccess } = await import('../src/pod-scoped-challenge-access.js');
  const access = new PodScopedChallengeAccess({ accountHistory: f.accountHistory, competitions: f.competitionEraser, registry: f.registry });
  const exact = { podId: f.pod, planId, planRevision: 1, senderMemberId: alice, recipientMemberId: bob };
  const open = (token, witness) => access.authorize(token, f[token], { ...exact, ...(witness ? { witness } : {}) });
  const unavailable = { status: 404 };
  await assert.rejects(open('alice'), unavailable);
  const stale = await change('contact', 'bob', alice, true);
  const witness = await open('alice');
  assert.equal(await open('bob', witness), witness);
  await change('restriction', 'alice', bob, true);
  await assert.rejects(open('bob', witness), unavailable);
  await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' });
  await f.joinMember(f.bob, 'Bob returns');
  assert.equal(await toMember(f.bob), bob);
  assert.equal((await policy('restriction', 'alice', bob)).data.data.enabled, true);
  const restrictedContact = await policy('contact', 'bob', alice);
  assert.equal(restrictedContact.status, 200);
  assert.equal(restrictedContact.data.data.enabled, false);
  const repeatedContact = await policy('contact', 'bob', alice);
  assert.equal(repeatedContact.data.data.enabled, false);
  assert.notEqual(repeatedContact.data.data.revision, restrictedContact.data.data.revision);
  assert.equal((await policy('contact', 'bob', alice, { enabled: true, expectedRevision: stale })).status, 404);
  const invitation = await post('plans/' + planId + '/challenge/change', 'bob',
    { planRevision: 1, operation: 'allow', expectedVersion: 0, requestId: 'scoped_ordinary_invitation' });
  assert.equal(invitation.status, 200);
  assert.equal(invitation.data.data.state, 'available');
  await change('restriction', 'alice', bob, false);
  assert.equal((await policy('contact', 'bob', alice, { enabled: true, expectedRevision: stale })).status, 409);
  await assert.rejects(open('alice'), unavailable);
  const again = await change('contact', 'bob', alice, true);
  const newWitness = await open('alice');
  assert.notEqual(newWitness, witness);
  await assert.rejects(open('bob', witness), unavailable);
  await change('contact', 'bob', alice, false);
  await assert.rejects(open('bob', newWitness), unavailable);
  assert.equal((await policy('contact', 'bob', alice, { enabled: true, expectedRevision: again })).status, 409);
  await change('contact', 'bob', alice, true);
  await change('contact', 'alice', bob, true);
  await change('contact', 'alice', carol, true);
  const rosterBefore = await f.competitionEraser.getPod(f.alice, f.pod);
  await change('restriction', 'alice', bob, true);
  assert.deepEqual(await f.competitionEraser.getPod(f.alice, f.pod), rosterBefore);
  assert.equal((await post('entries', 'bob', { kind: 'message', createRequestId: 'scoped_challenge_bob_public',
    content: { text: 'Ordinary local Discussion' } })).status, 201);

  const pages = async token => {
    let cursor = null, entries = [];
    for (let step = 0; step < 20; step++) {
      const response = await http('/api/account/export/pod-content', {
        method: 'POST', token, input: { targetAccountId: f[token], limit: 1, cursor },
      });
      assert.equal(response.status, 200);
      entries.push(...response.data.data.entries); cursor = response.data.data.nextCursor;
      if (!cursor) return entries.filter(entry => entry.kind === 'pod-challenge-policy');
    }
    assert.fail('Owned policy export did not finish within its fixture bound.');
  };
  assert.equal((await pages('bob'))[0].restricted, true);
  const grants = async () => (await pages('alice')).flatMap(entry => entry.grants);
  assert.deepEqual((await grants()).find(grant => grant.memberId === bob), { memberId: bob, enabled: false });
  let { erased } = await f.registry.eraseAuthor(f.bob, { limit: 1 });
  assert.equal(erased, false);
  assert.deepEqual(await grants(), [{ memberId: carol, enabled: true }]);
  for (let step = 0; step < 20 && !erased; step++) ({ erased } = await f.registry.eraseAuthor(f.bob, { limit: 1 }));
  assert.equal(erased, true);
  await assert.rejects(open('alice'), unavailable);
  assert.equal((await policy('restriction', 'alice', bob)).status, 404);
  assert.deepEqual(await grants(), [{ memberId: carol, enabled: true }]);
  let podErased = false;
  for (let step = 0; step < 20 && !podErased; step++) ({ erased: podErased } = await f.registry.erasePod(f.pod, { limit: 1 }));
  assert.equal(podErased, true);
  assert.deepEqual(await pages('alice'), []);
});

test('same-Pod friendly challenge confines replies, decline and export to the two players', { timeout: 120000 }, async t => {
  const f = await fixture(t);
  f.carol = await f.accountHistory.ensureAccount('carol');
  await f.joinMember(f.carol, 'Carol');
  const options = { podChallengesEnabled: true, podScopedChallengeAccessEnabled: true, podFeedEnabled: true };
  const staging = { APP_ENV: 'staging', POD_CONVERSATION_MODE: 'on', POD_FEED_MODE: 'on', POD_FRIENDLY_CHALLENGE_MODE: 'on' };
  assert.equal(podFriendlyChallengesFromEnvironment({ ...staging, APP_ENV: 'production' }), false);
  assert.equal(podFriendlyChallengesFromEnvironment({ ...staging, POD_FEED_MODE: 'privacy' }), false);
  assert.equal(podFriendlyChallengesFromEnvironment({ ...staging, POD_FRIENDLY_CHALLENGE_MODE: undefined }), false);
  const http = await f.open({ ...options, podFriendlyChallengesEnabled: podFriendlyChallengesFromEnvironment(staging) });
  const post = (action, token, input = {}, request = http) => request(conversation(f.pod, action), {
    method: 'POST', token, input: { targetAccountId: f[token], ...input },
  });
  const challenge = (action, token, input, request) => post('friendly-challenges/' + action, token, input, request);
  const toMember = async account => f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod),
    await f.competitionEraser.identity(account)).id;
  const alice = await toMember(f.alice), bob = await toMember(f.bob);
  const meeting = { title: 'A casual game', startsAt: 1900000000000, timeZone: 'America/Los_Angeles',
    place: { kind: 'public-venue', label: 'Fixture shop' }, status: 'scheduled' };
  const created = await post('entries', 'alice', { kind: 'meetup', createRequestId: 'friendly_test_meetup', content: meeting });
  assert.equal(created.status, 201);
  const planId = created.data.data.entry.id;
  const source = { planId, planRevision: 1, memberId: bob, requestId: 'friendly_test_challenge' };
  const off = await f.open(options);
  assert.equal((await off(config)).data.podFriendlyChallengesEnabled, false);
  assert.equal((await http(config)).data.podFriendlyChallengesEnabled, true);
  assert.equal((await challenge('pending', 'bob', {}, off)).status, 404);
  assert.equal((await challenge('create', 'alice', source, off)).status, 404);
  const denied = await challenge('create', 'alice', source);
  assert.equal(denied.status, 404);

  const contact = action => post('challenge-access/' + alice + '/contact', 'bob', action);
  const consent = await contact({});
  assert.equal((await contact({ enabled: true, expectedRevision: consent.data.data.revision })).status, 200);
  // The prior fixture schema recorded consent without this exact account binding.
  const contactPath = 'pod-challenge-contact-accounts-v1/' + f.pod + '/' + accountDigest(f.bob) + '.json';
  await f.competitionStore.update(contactPath, () => null);
  const oldConsent = await contact({});
  assert.equal(oldConsent.data.data.enabled, true);
  assert.equal(oldConsent.data.data.needsConfirmation, true);
  assert.equal((await challenge('create', 'alice', source)).status, 404);
  assert.equal(await f.competitionStore.read(contactPath), null);
  assert.equal((await contact({ enabled: true, expectedRevision: oldConsent.data.data.revision })).status, 200);
  const first = await challenge('create', 'alice', source);
  assert.equal(first.status, 201);
  const id = first.data.data.id;
  assert.match(id, /^challenge_[a-f0-9]{64}$/);
  assert.deepEqual((await challenge('create', 'alice', source)).data, first.data);
  const list = async token => (await challenge('pending', token)).data.data.items;
  assert.deepEqual(await list('bob'), [{ id, role: 'recipient', memberId: alice, title: meeting.title, startsAt: meeting.startsAt }]);
  assert.deepEqual(await list('alice'), [{ id, role: 'sender', memberId: bob, title: meeting.title, startsAt: meeting.startsAt }]);
  assert.deepEqual(await list('carol'), []);
  const ordinary = await http('/api/competitions/pods/' + f.pod + '/discussions/open', { method: 'POST', token: 'carol', input: {} });
  assert.equal(ordinary.status, 200);
  assert.ok(ordinary.data.data.entries.some(entry => entry.id === planId));
  const other = await challenge(id + '/open', 'carol');
  assert.equal(other.status, 404);
  const before = await challenge(id + '/open', 'bob');
  assert.equal(before.status, 200);
  assert.deepEqual(before.data.data.plan, { id: planId, revision: 1, content: meeting });
  const privateText = 'Private exact challenge reply';
  const reply = { requestId: 'friendly_bob_reply', text: privateText };
  const saved = await challenge(id + '/replies', 'bob', reply);
  assert.equal(saved.status, 201);
  assert.deepEqual((await challenge(id + '/replies', 'bob', reply)).data, saved.data);
  assert.equal((await challenge(id + '/replies', 'bob', { ...reply, text: 'Different retry payload' })).status, 409);
  assert.equal((await challenge(id + '/replies', 'carol', reply)).status, 404);
  assert.deepEqual((await challenge(id + '/open', 'alice')).data.data.replies.map(row => row.text), [privateText]);
  const ordinaryReplies = await http('/api/competitions/pods/' + f.pod + '/feed/posts/' + planId + '/comments/history', {
    method: 'POST', token: 'carol', input: { targetAccountId: f.carol },
  });
  assert.equal(ordinaryReplies.status, 200);
  assert.ok(!JSON.stringify(ordinaryReplies.data).includes(privateText));
  const ordinaryChallengeParent = await http('/api/competitions/pods/' + f.pod + '/feed/posts/' + id + '/comments/history', {
    method: 'POST', token: 'carol', input: { targetAccountId: f.carol },
  });
  assert.equal(ordinaryChallengeParent.status, 404);

  const ownText = 'A separate reply from the organizer';
  assert.equal((await challenge(id + '/replies', 'alice', { requestId: 'friendly_alice_reply', text: ownText })).status, 201);
  const declined = await challenge(id + '/decline', 'bob', { requestId: 'friendly_bob_declines' });
  assert.equal(declined.status, 200);
  assert.deepEqual(await list('bob'), []);
  assert.deepEqual(await list('alice'), []);
  assert.deepEqual((await challenge(id + '/decline', 'bob', { requestId: 'friendly_bob_declines' })).data, declined.data);
  assert.deepEqual((await challenge(id + '/open', 'alice')).data, other.data);
  assert.equal((await challenge(id + '/replies', 'alice', { requestId: 'friendly_closed_reply', text: 'Closed reply' })).status, 404);
  const attendance = await post('plans/' + planId + '/attendance/state', 'alice');
  assert.equal(attendance.data.data.status, 'unconfigured');

  const exportThreads = async token => {
    let cursor = null, entries = [];
    for (let step = 0; step < 24; step++) {
      const result = await http('/api/account/export/pod-content', { method: 'POST', token,
        input: { targetAccountId: f[token], limit: 5, cursor } });
      assert.equal(result.status, 200);
      entries.push(...result.data.data.entries);
      cursor = result.data.data.nextCursor;
      if (!cursor) return entries.filter(entry => entry.kind === 'pod-friendly-challenge');
    }
    assert.fail('Private challenge export did not reach the end of its fixture bound.');
  };
  assert.equal((await exportThreads('bob'))[0].replies[0].text, privateText);
  assert.deepEqual((await exportThreads('alice'))[0].replies.map(row => row.text), [ownText]);
  assert.deepEqual(await exportThreads('carol'), []);
  const second = await challenge('create', 'alice', { ...source, requestId: 'friendly_second_challenge' });
  assert.equal(second.status, 201);
  const heldId = second.data.data.id, inspect = f.registry.inspectFriendlyChallenge.bind(f.registry);
  let release, arrive;
  const held = new Promise(resolve => { release = resolve; });
  const entered = new Promise(resolve => { arrive = resolve; });
  t.after(release);
  f.registry.inspectFriendlyChallenge = async (pod, id) => {
    const point = await inspect(pod, id);
    if (id === heldId) { arrive(); await held; }
    return point;
  };
  const pendingRead = challenge('pending', 'bob');
  try {
    await entered;
    await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' });
    await f.joinMember(f.bob, 'Bob returns');
  } finally {
    release();
    f.registry.inspectFriendlyChallenge = inspect;
  }
  assert.equal((await pendingRead).status, 404);
  const afterRejoin = await contact({});
  assert.equal((await contact({ enabled: true, expectedRevision: afterRejoin.data.data.revision })).status, 200);
  await whileBlocked(f, f.alice, f.bob, async () => {
    assert.equal((await challenge('create', 'alice', { ...source, requestId: 'friendly_host_block' })).status, 404);
  });
  const third = await challenge('create', 'alice', { ...source, requestId: 'friendly_third_challenge' });
  assert.equal(third.status, 201);
  const revised = await http(conversation(f.pod, 'entries/' + planId), { method: 'PATCH', input: {
    targetAccountId: f.alice, requestId: 'friendly_revise_meetup', expectedRevision: 1, content: { ...meeting, title: 'Updated game' },
  } });
  assert.equal(revised.status, 200);
  assert.equal((await challenge(third.data.data.id + '/open', 'bob')).status, 404);
  const blocked = await post('plans/' + planId + '/challenge/block', 'bob', { planRevision: 2 });
  assert.equal(blocked.status, 200);
  assert.equal((await challenge('create', 'alice', { ...source, planRevision: 2, requestId: 'friendly_after_block' })).status, 404);
  let { erased } = await f.registry.eraseAuthor(f.bob, { limit: 1 });
  assert.equal(erased, false);
  const [pending] = await exportThreads('alice');
  assert.deepEqual(pending.replies.map(row => row.text), [ownText]);
  assert.equal(pending.state, 'participant-erased');
  for (let step = 0; step < 24 && !erased; step++) ({ erased } = await f.registry.eraseAuthor(f.bob, { limit: 2 }));
  assert.equal(erased, true);
  const [retained] = await exportThreads('alice');
  assert.equal(retained.state, 'participant-erased');
  assert.equal(Object.hasOwn(retained, 'planId'), false);
  assert.deepEqual(retained.replies.map(row => row.text), [ownText]);
  assert.equal((await challenge(id + '/open', 'alice')).status, 404);
  let podErased = false;
  for (let step = 0; step < 24 && !podErased; step++) ({ erased: podErased } = await f.registry.erasePod(f.pod, { limit: 2 }));
  assert.equal(podErased, true);
  assert.deepEqual(await exportThreads('alice'), []);
});

test('private challenge stream sends exact authorized hints and closes on consent revocation', { timeout: 90000 }, async t => {
  const f = await fixture(t);
  f.carol = await f.accountHistory.ensureAccount('carol');
  await f.joinMember(f.carol, 'Carol');
  const options = { podChallengesEnabled: true, podScopedChallengeAccessEnabled: true, podFeedEnabled: true };
  const http = await f.open({ ...options, podFriendlyChallengesEnabled: true });
  const post = (action, token, input = {}) => http(conversation(f.pod, action), {
    method: 'POST', token, input: { targetAccountId: f[token], ...input },
  });
  const toMember = async account => f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod),
    await f.competitionEraser.identity(account)).id;
  const alice = await toMember(f.alice), bob = await toMember(f.bob);
  const contact = 'challenge-access/' + alice + '/contact';
  const consent = await post(contact, 'bob');
  assert.equal((await post(contact, 'bob', { expectedRevision: consent.data.data.revision, enabled: true })).status, 200);
  const meetup = await post('entries', 'alice', { kind: 'meetup', createRequestId: 'private_live_meetup_01',
    content: { title: 'Private live test plan', startsAt: 1900000000000, timeZone: 'America/Los_Angeles',
      place: { kind: 'public-venue', label: 'Fixture' }, status: 'scheduled' },
  });
  const created = await post('friendly-challenges/create', 'alice', { planId: meetup.data.data.entry.id, planRevision: 1,
    memberId: bob, requestId: 'private_live_challenge_01' });
  assert.equal(created.status, 201);
  const path = 'friendly-challenges/' + created.data.data.id;
  assert.equal((await post(path + '/events', 'carol')).status, 404);
  const closedGate = await f.open(options);
  assert.equal((await closedGate(conversation(f.pod, path + '/events'), { method: 'POST', input: { targetAccountId: f.alice } })).status, 404);

  const active = [];
  async function events(token, url) {
    const controller = new AbortController();
    active.push(controller);
    const res = await fetch(http.origin + url, { method: 'POST', signal: controller.signal,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ targetAccountId: f[token] }) });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let waiting = '';
    return async function next() {
      while (true) {
        const end = waiting.indexOf('\n\n');
        if (end >= 0) {
          const row = waiting.slice(0, end);
          waiting = waiting.slice(end + 2);
          if (row.startsWith(':')) continue;
          assert.match(row, /^data: /);
          return JSON.parse(row.slice(5));
        }
        const { value, done } = await reader.read();
        assert.equal(done, false);
        waiting += decoder.decode(value, { stream: true });
      }
    };
  }
  try {
    const [sender, recipient, bystander] = await Promise.all([
      events('alice', conversation(f.pod, path + '/events')),
      events('bob', conversation(f.pod, path + '/events')),
      events('carol', '/api/competitions/pods/' + f.pod + '/discussions/events'),
    ]);
    assert.deepEqual(await Promise.all([sender(), recipient(), bystander()]), [{ type: 'ready' }, { type: 'ready' }, { type: 'ready' }]);
    const pendingBystander = bystander().catch(error => ({ error }));
    const text = 'REPLY_ONLY_IN_EXACT_THREAD';
    assert.equal((await post(path + '/replies', 'bob', { requestId: 'private_live_fresh_reply', text })).status, 201);
    assert.deepEqual(await Promise.all([sender(), recipient()]), [{ type: 'refresh' }, { type: 'refresh' }]);
    const quiet = Symbol('no ordinary frame');
    assert.equal(await Promise.race([pendingBystander, new Promise(resolve => setTimeout(() => resolve(quiet), 180))]), quiet);
    assert.equal((await post(path + '/open', 'alice')).data.data.replies[0].text, text);
    const allowed = await post(contact, 'bob');
    assert.equal((await post(contact, 'bob', { enabled: false, expectedRevision: allowed.data.data.revision })).status, 200);
    assert.deepEqual(await Promise.all([sender(), recipient()]), [{ type: 'closed' }, { type: 'closed' }]);
    assert.equal((await post(path + '/open', 'alice')).status, 404);
    const off = await post(contact, 'bob');
    assert.equal((await post(contact, 'bob', { enabled: true, expectedRevision: off.data.data.revision })).status, 200);
    const second = await post('friendly-challenges/create', 'alice', { planId: meetup.data.data.entry.id, planRevision: 1,
      memberId: bob, requestId: 'private_live_challenge_02' });
    assert.equal(second.status, 201);
    const currentPath = 'friendly-challenges/' + second.data.data.id;
    const declineWatcher = await events('alice', conversation(f.pod, currentPath + '/events'));
    assert.deepEqual(await declineWatcher(), { type: 'ready' });
    assert.equal((await post(currentPath + '/decline', 'bob', { requestId: 'private_live_decline_reply' })).status, 200);
    assert.deepEqual(await declineWatcher(), { type: 'closed' });
  } finally {
    for (const controller of active) controller.abort();
  }
});

test('opted friendly challenge Update recovers one committed notice across a read-mode restart', { timeout: 115000 }, async t => {
  const f = await fixture(t);
  f.carol = await f.accountHistory.ensureAccount('carol');
  await f.joinMember(f.carol, 'Carol');
  const options = { communityUpdatesEnabled: true, podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true };
  const writer = await f.open(options);
  const update = (http, action, token, payload = {}, era = '4') => http('/api/community/updates/' + action, {
    token, method: 'POST', input: { targetAccountId: f[token], ...payload }, headers: { 'x-community-updates-representation': era },
  });
  const post = (http, action, token, input = {}) => http(conversation(f.pod, action), {
    method: 'POST', token, input: { targetAccountId: f[token], ...input },
  });
  const member = async account => f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod),
    await f.competitionEraser.identity(account)).id;
  const alice = await member(f.alice), bob = await member(f.bob);
  const contact = 'challenge-access/' + alice + '/contact';
  const permission = await post(writer, contact, 'bob');
  assert.equal((await post(writer, contact, 'bob', { expectedRevision: permission.data.data.revision, enabled: true })).status, 200);
  const plan = await post(writer, 'entries', 'alice', { kind: 'meetup', createRequestId: 'challenge_update_exact_plan',
    content: { title: 'Private Update fixture', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'public-venue', label: 'Fixture' }, status: 'scheduled' },
  });
  const source = { planId: plan.data.data.entry.id, planRevision: 1, memberId: bob };
  const publish = (http, requestId) => post(http, 'friendly-challenges/create', 'alice', { ...source, requestId });
  const notices = async (http, token, era) => {
    const result = await update(http, 'list', token, {}, era);
    assert.equal(result.status, 200);
    return result.data.data.items.filter(row => row.kind === 'pod-friendly-challenge');
  };
  assert.equal((await publish(writer, 'challenge_update_without_optin')).status, 201);
  assert.deepEqual(await notices(writer, 'bob'), []);
  const legacyManifest = await writer('/api/account/export', { token: 'bob', headers: {
    accept: WHOLE_EXPORT_V2, 'x-account-target': f.bob, 'x-community-updates-representation': '3',
  } });
  assert.equal(legacyManifest.status, 200);
  const change = { podId: f.pod, friendlyChallenges: true };
  assert.equal((await update(writer, 'preferences/set', 'bob', { change }, '3')).status, 400);
  assert.equal((await update(writer, 'preferences/set', 'bob', { change })).status, 204);

  const fetchBefore = f.ledger.fetch;
  let lost = false;
  f.ledger.fetch = async (url, input) => {
    const response = await fetchBefore(url, input);
    if (!lost && input?.method === 'PUT' && response.ok
      && new URL(url).pathname.includes('/community-inbox-v1/recipient_' + accountDigest(f.bob) + '/rows/')) {
      lost = true;
      await response.arrayBuffer();
      throw new Error('Fixture lost acknowledgment of the committed private challenge notice.');
    }
    return response;
  };
  t.after(() => { f.ledger.fetch = fetchBefore; });
  const posted = await publish(writer, 'challenge_update_first_publication');
  assert.equal(posted.status, 201);
  const challengeId = posted.data.data.id;
  const sourcePath = 'pod-friendly-challenges-v1/' + f.pod + '/' + challengeId + '.json';
  assert.ok((await f.competitionStore.read(sourcePath)).friendlyUpdate);
  const until = async fn => {
    const deadline = Date.now() + 15000;
    do {
      const result = await fn();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    assert.fail('Friendly challenge notice did not finish within fixture window.');
  };
  await until(() => lost);
  await writer.close();
  f.ledger.fetch = fetchBefore;
  const reader = await f.open({ ...options, communityUpdatesDeliveryEnabled: false });
  const [notice] = await until(async () => { const items = await notices(reader, 'bob'); return items.length && items; });
  assert.equal(notice.challengeId, challengeId);
  assert.equal(notice.attention, 'quiet');
  assert.deepEqual(await notices(reader, 'alice'), []);
  assert.deepEqual(await notices(reader, 'carol'), []);
  assert.deepEqual(await notices(reader, 'bob', '3'), []);
  assert.equal((await update(reader, 'open', 'bob', { noticeId: notice.id }, '3')).status, 404);
  assert.equal((await update(reader, 'open', 'carol', { noticeId: notice.id })).status, 404);
  assert.deepEqual((await update(reader, 'open', 'bob', { noticeId: notice.id })).data.data,
    { kind: 'pod-friendly-challenge', podId: f.pod, challengeId });
  assert.equal((await publish(reader, 'challenge_update_first_publication')).data.data.id, challengeId);
  assert.equal((await publish(reader, 'challenge_update_paused_new')).status, 201);
  assert.equal((await post(reader, 'friendly-challenges/' + challengeId + '/replies', 'bob',
    { requestId: 'challenge_update_no_reply_notice', text: 'No extra notice' })).status, 201);
  assert.deepEqual((await notices(reader, 'bob')).map(row => row.id), [notice.id]);
  const owned = await reader('/api/account/export/community-inbox', { method: 'POST', token: 'bob',
    input: { targetAccountId: f.bob }, headers: { 'x-community-updates-representation': '4' } });
  assert.equal(owned.status, 200);
  assert.equal(owned.data.data.items.find(row => row.kind === 'pod-friendly-challenge').id, notice.id);
  const manifest = era => reader('/api/account/export', { token: 'bob', headers: {
    accept: WHOLE_EXPORT_V2, 'x-account-target': f.bob, 'x-community-updates-representation': era,
  } });
  const older = await manifest('3');
  assert.equal(older.status, 406);
  assert.equal(older.data.error.code, 'ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED');
  assert.equal((await manifest('4')).data.exportVersion, 2);
  const exportInbox = (era, state = false) => reader('/api/account/export/community-inbox', { method: 'POST', token: 'bob',
    input: { targetAccountId: f.bob, ...(state ? { section: 'state' } : {}) }, headers: { 'x-community-updates-representation': era } });
  assert.equal((await exportInbox('3')).status, 406);
  assert.equal((await exportInbox('3', true)).status, 406);
  assert.equal((await exportInbox('4', true)).data.data.preferences.pods[f.pod].friendlyChallenges, true);
  const allowed = await post(reader, contact, 'bob');
  assert.equal((await post(reader, contact, 'bob', { expectedRevision: allowed.data.data.revision, enabled: false })).status, 200);
  assert.equal((await update(reader, 'open', 'bob', { noticeId: notice.id })).status, 404);
  let erased = false;
  for (let step = 0; step < 24 && !erased; step++) ({ erased } = await f.registry.eraseAuthor(f.alice, { limit: 2 }));
  assert.equal(erased, true);
  assert.deepEqual(await notices(reader, 'bob'), []);
  assert.ok((await exportInbox('4')).data.data.items.every(row => row.kind !== 'pod-friendly-challenge'));
  let cursor = null, ownReplies = [];
  for (let step = 0; step < 24; step++) {
    const page = await reader('/api/account/export/pod-content', { method: 'POST', token: 'bob', input: { targetAccountId: f.bob, cursor } });
    assert.equal(page.status, 200);
    ownReplies.push(...page.data.data.entries.filter(row => row.challengeId === challengeId).flatMap(row => row.replies));
    cursor = page.data.data.nextCursor;
    if (!cursor) break;
  }
  assert.equal(cursor, null);
  assert.deepEqual(ownReplies.map(reply => reply.text), ['No extra notice']);
});

test('sender erasure fences a friendly challenge Update held before its inbox reservation', { timeout: 40000 }, async t => {
  const f = await fixture(t), request = await f.open({ communityUpdatesEnabled: true, podFeedEnabled: true,
    podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true });
  const post = (action, token, input = {}) => request(conversation(f.pod, action), {
    method: 'POST', token, input: { targetAccountId: f[token], ...input },
  });
  const member = async account => f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod),
    await f.competitionEraser.identity(account)).id;
  const contact = 'challenge-access/' + await member(f.bob) + '/contact';
  const permission = await post(contact, 'alice');
  assert.equal((await post(contact, 'alice', { expectedRevision: permission.data.data.revision, enabled: true })).status, 200);
  const updatesHeaders = { 'x-community-updates-representation': '4' };
  assert.equal((await request('/api/community/updates/preferences/set', { method: 'POST', headers: updatesHeaders,
    input: { targetAccountId: f.alice, change: { podId: f.pod, friendlyChallenges: true } } })).status, 204);
  const plan = await post('entries', 'bob', { kind: 'meetup', createRequestId: 'challenge_update_erase_race_plan',
    content: { title: 'Held challenge Update', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'public-venue', label: 'Fixture' }, status: 'scheduled' } });
  const headPath = inboxRoot(f.alice) + '/head.json', fetchBefore = f.ledger.fetch;
  const captured = Promise.withResolvers(), release = Promise.withResolvers(), attempted = Promise.withResolvers();
  let rowWrites = 0;
  f.ledger.fetch = async (url, input) => {
    const path = new URL(url).pathname;
    if (input?.method === 'PUT' && path.includes('/' + inboxRoot(f.alice) + '/rows/')) rowWrites++;
    if (input?.method === 'PUT' && path.endsWith('/' + headPath)
      && Object.values(JSON.parse(input.body).notices ?? {}).some(slot => slot.challengePhase === 'pending')) {
      captured.resolve();
      await release.promise;
      const response = await fetchBefore(url, input);
      attempted.resolve(response.status);
      return response;
    }
    return fetchBefore(url, input);
  };
  try {
    const published = await post('friendly-challenges/create', 'bob', { planId: plan.data.data.entry.id, planRevision: 1,
      memberId: await member(f.alice), requestId: 'challenge_update_erase_race_publish' });
    assert.equal(published.status, 201);
    const held = await Promise.race([captured.promise.then(() => true), new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 10000); timer.unref();
    })]);
    assert.equal(held, true, 'Delivery reached the conditional write for an unregistered notice.');
    const before = await f.competitionStore.read(headPath);
    assert.deepEqual(before.notices ?? {}, {});
    const intent = { targetAccountId: f.bob, deletionId: randomUUID() };
    let deletion;
    for (let step = 0; step < 16; step++) {
      deletion = await request('/api/account', { method: 'DELETE', token: 'bob', input: intent });
      if (deletion.status === 204) break;
      assert.equal(deletion.data.error.code, 'ACCOUNT_DELETION_UNAVAILABLE');
    }
    assert.equal(deletion.status, 204);
    assert.deepEqual(await f.competitionStore.read('community-friendly-challenge-work-v1/jobs/' + published.data.data.id + '.json'), { state: 'closed' });
    const after = await f.competitionStore.read(headPath);
    assert.ok(after.challengeReservationGeneration > (before.challengeReservationGeneration ?? 0));
    assert.equal(after.reservationGeneration, before.reservationGeneration);
    release.resolve();
    assert.equal(await attempted.promise, 412);
    assert.equal(rowWrites, 0);
    assert.deepEqual((await f.competitionStore.read(headPath)).notices ?? {}, {});
    const inbox = await request('/api/community/updates/list', { method: 'POST', headers: updatesHeaders, input: { targetAccountId: f.alice } });
    assert.equal(inbox.status, 200);
    assert.deepEqual(inbox.data.data.items, []);
  } finally {
    release.resolve();
    f.ledger.fetch = fetchBefore;
  }
});

test('mounted player-to-Pod challenge keeps the survivor export until either Pod erases the exact point', { timeout: 115000 }, async t => {
  const f = await fixture(t), carol = await f.accountHistory.ensureAccount('carol');
  const receiving = (await f.competitionEraser.createPod(carol, { name: 'Receiving Pod', displayName: 'Carol' })).id;
  const options = { podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true };
  const inactive = await f.open(options), request = await f.open({ ...options, podPlayerToPodChallengesEnabled: true });
  const accounts = { alice: f.alice, bob: f.bob, carol };
  const post = (http, podId, action, token, input = {}) => http(conversation(podId, action), {
    method: 'POST', token, input: { targetAccountId: accounts[token], ...input },
  });
  const cross = (podId, action, token, input, http = request) => post(http, podId, 'player-to-pod-challenges/' + action, token, input);
  const plan = await post(request, f.pod, 'entries', 'alice', { kind: 'meetup', createRequestId: 'cross_challenge_plan_fixture',
    content: { title: 'Shared date', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Private source location' }, status: 'scheduled' } });
  assert.equal(plan.status, 201);
  const planFields = { planId: plan.data.data.entry.id, planRevision: 1 };
  const member = f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod), await f.competitionEraser.identity(f.alice));
  const consent = { ...planFields, sourcePodId: f.pod, sourceMemberId: member.id };
  const create = { ...planFields, receivingPodId: receiving, requestId: 'cross_challenge_publish_fixture' };
  assert.equal((await cross(f.pod, 'create', 'alice', create, inactive)).status, 404);
  assert.equal((await cross(f.pod, 'create', 'alice', create)).status, 404);
  assert.equal((await cross(receiving, 'contact', 'bob', consent)).status, 404);
  const first = await cross(receiving, 'contact', 'carol', consent);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.data.enabled, false);
  await whileBlocked(f, f.alice, carol, async () => {
    assert.equal((await cross(receiving, 'contact', 'carol', { ...consent, enabled: true, expectedRevision: first.data.data.revision })).status, 404);
  });
  const granted = await cross(receiving, 'contact', 'carol', { ...consent, enabled: true, expectedRevision: first.data.data.revision });
  assert.equal(granted.status, 200, JSON.stringify(granted.data));
  assert.equal(granted.data.data.enabled, true);
  const created = await cross(f.pod, 'create', 'alice', create);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.data.id, sourcePointer = { sourcePodId: f.pod };
  assert.equal((await cross(f.pod, 'create', 'alice', create)).data.data.id, id);
  assert.deepEqual((await cross(receiving, 'pending', 'carol')).data.data.items.map(item => item.id), [id]);
  await whileBlocked(f, f.alice, carol, async () => {
    assert.equal((await cross(receiving, id + '/open', 'carol', sourcePointer)).status, 404);
  });
  const opened = await cross(receiving, id + '/open', 'carol', sourcePointer);
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.deepEqual(opened.data.data.plan.content, { title: 'Shared date', startsAt: 1900000000000, timeZone: 'UTC', status: 'scheduled' });
  assert.equal((await post(request, f.pod, 'history', 'carol')).status, 403);
  assert.equal((await cross(receiving, id + '/open', 'bob', sourcePointer)).status, 404);
  assert.equal((await post(request, f.pod, 'friendly-challenges/' + id + '/open', 'alice')).status, 404);
  assert.equal((await cross(f.pod, id + '/replies', 'alice', { requestId: 'cross_source_reply_fixture', text: 'Source owns this reply' })).status, 201);
  assert.equal((await cross(receiving, id + '/replies', 'carol', { ...sourcePointer, requestId: 'cross_target_reply_fixture', text: 'Receiver owns this reply' })).status, 201);

  const invite = await f.competitionEraser.invite(carol, 'pod', receiving);
  await f.competitionEraser.joinPod(f.bob, invite.token, { displayName: 'Bob' });
  const successor = f.competitionEraser.member(await f.competitionEraser.readScope('pod', receiving), await f.competitionEraser.identity(f.bob));
  await f.competitionEraser.podMemberAction(carol, receiving, { action: 'admin', targetId: successor.id, enabled: true });
  const denyHeldOpen = async (challengeId, actor, change) => {
    const readGrant = f.registry.readPlayerToPodContact.bind(f.registry), held = Promise.withResolvers(), release = Promise.withResolvers();
    let reads = 0;
    f.registry.readPlayerToPodContact = async value => {
      const snapshot = await readGrant(value);
      if (++reads === 4) { held.resolve(); await release.promise; }
      return snapshot;
    };
    const interrupted = cross(receiving, challengeId + '/open', actor, sourcePointer);
    try {
      assert.equal(await Promise.race([held.promise.then(() => true), interrupted.then(() => false)]), true);
      await change();
    } finally { release.resolve(); f.registry.readPlayerToPodContact = readGrant; }
    assert.equal((await interrupted).status, 404);
  };
  await denyHeldOpen(id, 'carol', () => f.competitionEraser.podMemberAction(carol, receiving, { action: 'leave' }));
  assert.equal((await cross(receiving, id + '/open', 'bob', sourcePointer)).status, 404);
  const successorConsent = await cross(receiving, 'contact', 'bob', consent);
  assert.equal(successorConsent.data.data.enabled, false);
  const newGrant = await cross(receiving, 'contact', 'bob', { ...consent, enabled: true, expectedRevision: successorConsent.data.data.revision });
  assert.equal(newGrant.status, 200);
  const fresh = await cross(f.pod, 'create', 'alice', { ...create, requestId: 'fresh_cross_challenge_publish' });
  assert.equal(fresh.status, 201);
  await denyHeldOpen(fresh.data.data.id, 'bob', async () => {
    const revoked = await cross(receiving, 'contact', 'bob', { ...consent, enabled: false, expectedRevision: newGrant.data.data.revision });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.data.enabled, false);
  });

  let erased = false;
  for (let step = 0; step < 30 && !erased; step++) ({ erased } = await f.registry.eraseAuthor(carol, { limit: 2 }));
  assert.equal(erased, true);
  assert.equal((await cross(f.pod, id + '/open', 'alice')).status, 404);
  const ownReplies = async () => {
    let cursor = null, rows = [];
    for (let step = 0; step < 30; step++) {
      const exported = await request('/api/account/export/pod-content', { method: 'POST', input: { targetAccountId: f.alice, cursor } });
      assert.equal(exported.status, 200, JSON.stringify(exported.data));
      rows.push(...exported.data.data.entries.filter(row => row.challengeId === id));
      cursor = exported.data.data.nextCursor;
      if (!cursor) break;
    }
    assert.equal(cursor, null);
    return rows;
  };
  const [survivor] = await ownReplies();
  assert.equal(survivor.state, 'participant-erased');
  assert.deepEqual(survivor.replies.map(row => row.text), ['Source owns this reply']);

  const exactPoint = `pod-friendly-challenges-v1/${f.pod}/${id}.json`, beforeFetch = f.ledger.fetch;
  let lost = false;
  f.ledger.fetch = async (url, input) => {
    const response = await beforeFetch(url, input);
    if (!lost && input?.method === 'PUT' && response.ok && new URL(url).pathname.endsWith('/' + exactPoint)
      && JSON.parse(input.body).state === 'erased') {
      lost = true;
      await response.arrayBuffer();
      throw new Error('Fixture lost the exact shared point cleanup acknowledgement.');
    }
    return response;
  };
  try {
    erased = false;
    let resumed = false;
    for (let step = 0; step < 30 && !erased; step++) {
      try { ({ erased } = await f.registry.erasePod(receiving, { limit: 2 })); }
      catch (error) { assert.equal(error.code, 'GROUP_REGISTRY_STORAGE'); resumed = true; }
    }
    assert.equal(lost && resumed && erased, true);
  } finally { f.ledger.fetch = beforeFetch; }
  assert.deepEqual(await f.competitionStore.read(exactPoint), { schemaVersion: 1, state: 'erased' });
  assert.deepEqual(await ownReplies(), []);
});

test('private Pod handoff requires an explicit approval and retires copied requests across a host restriction lift', { timeout: 95000 }, async t => {
  const env = { APP_ENV: 'staging', POD_CONVERSATION_MODE: 'on', POD_FEED_MODE: 'on', POD_FRIENDLY_CHALLENGE_MODE: 'on' };
  assert.equal(podPlayerToPodHandoffFromEnvironment(env), false);
  assert.equal(podPlayerToPodHandoffFromEnvironment({ ...env, POD_PLAYER_TO_POD_HANDOFF_MODE: 'on' }), true);
  assert.equal(podPlayerToPodHandoffFromEnvironment({ ...env, APP_ENV: 'production', POD_PLAYER_TO_POD_HANDOFF_MODE: 'on' }), false);
  const f = await fixture(t), carol = await f.accountHistory.ensureAccount('carol');
  const receiver = (await f.competitionEraser.createPod(carol, { name: 'Handoff Pod', displayName: 'Carol' })).id;
  const http = await f.open({ podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true, podPlayerToPodHandoffEnabled: true });
  const accounts = { alice: f.alice, bob: f.bob, carol };
  const post = (podId, action, token, input = {}) => http(conversation(podId, action), { method: 'POST', token,
    input: { targetAccountId: accounts[token], ...input } });
  const cross = (podId, action, token, input) => post(podId, 'player-to-pod-challenges/' + action, token, input);
  const plan = await post(f.pod, 'entries', 'bob', { kind: 'meetup', createRequestId: 'private_handoff_stale_meetup',
    content: { title: 'Handoff date', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Hidden address' }, status: 'scheduled' } });
  assert.equal(plan.status, 201);
  const source = { planId: plan.data.data.entry.id, planRevision: 1 };
  assert.equal((await cross(f.pod, 'request', 'alice', source)).status, 404);
  assert.equal((await cross(f.pod, 'create', 'bob', { ...source, receivingPodId: receiver, requestId: 'factory_must_stay_closed' })).status, 404);
  const issued = await cross(f.pod, 'request', 'bob', source);
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  const { requestCode } = issued.data.data;
  assert.equal((await cross(f.pod, 'request', 'bob', source)).data.data.requestCode, requestCode);
  const review = code => cross(receiver, 'review-request', 'carol', { requestCode: code });
  const initial = await review(requestCode);
  assert.equal(initial.status, 200, JSON.stringify(initial.data));
  assert.deepEqual(initial.data.data.plan.content, { title: 'Handoff date', startsAt: 1900000000000, timeZone: 'UTC', status: 'scheduled' });
  const member = f.competitionEraser.member(await f.competitionEraser.readScope('pod', f.pod), await f.competitionEraser.identity(f.bob));
  const path = 'challenge-access/' + member.id + '/restriction';
  for (const enabled of [true, false]) {
    const permission = await post(f.pod, path, 'alice');
    assert.equal((await post(f.pod, path, 'alice', { expectedRevision: permission.data.data.revision, enabled })).status, 200);
    assert.equal((await review(requestCode)).status, 404);
  }
  const fresh = (await cross(f.pod, 'request', 'bob', source)).data.data.requestCode;
  assert.notEqual(fresh, requestCode);
  assert.equal((await review(requestCode)).status, 404);
  const reviewed = await review(fresh);
  assert.equal(reviewed.status, 200);
  const approved = await cross(receiver, 'approve-request', 'carol', { requestCode: fresh, expectedRevision: reviewed.data.data.revision });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const { approvalCode } = approved.data.data;
  assert.deepEqual((await cross(receiver, 'pending', 'carol')).data.data.items, []);
  assert.equal((await cross(f.pod, 'review-approval', 'alice', { ...source, approvalCode })).status, 404);
  assert.deepEqual((await cross(f.pod, 'review-approval', 'bob', { ...source, approvalCode })).data.data.destination,
    { id: receiver, name: 'Handoff Pod' });
  const sent = await cross(f.pod, 'send-approved', 'bob', { ...source, approvalCode, requestId: 'handoff_explicit_send' });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  assert.deepEqual((await cross(receiver, 'pending', 'carol')).data.data.items.map(item => item.id), [sent.data.data.id]);
});

test('synthetic Pod-to-Pod handoff keeps representation distinct from personal consent and defaults off', { timeout: 95000 }, async t => {
  const f = await fixture(t), carol = await f.accountHistory.ensureAccount('carol');
  const receiver = (await f.competitionEraser.createPod(carol, { name: 'Represented Pod', displayName: 'Carol' })).id;
  const options = { podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true, podPlayerToPodHandoffEnabled: true };
  const off = await f.open(options), http = await f.open({ ...options, podToPodChallengesEnabled: true });
  const accounts = { alice: f.alice, bob: f.bob, carol };
  const post = (podId, action, token, input = {}, server = http) => server(conversation(podId, action), { method: 'POST', token,
    input: { targetAccountId: accounts[token], ...input } });
  const cross = (podId, action, token, input, server = http) => post(podId, 'pod-to-pod-challenges/' + action, token, input, server);
  const personal = (podId, action, token, input) => post(podId, 'player-to-pod-challenges/' + action, token, input);
  const plan = async (token, requestId) => {
    const value = await post(f.pod, 'entries', token, { kind: 'meetup', createRequestId: requestId,
      content: { title: 'Pod match', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Hidden address' }, status: 'scheduled' } });
    assert.equal(value.status, 201);
    return { planId: value.data.data.entry.id, planRevision: 1 };
  };
  const source = await plan('alice', 'represented_owner_plan');
  const beforeOff = f.databaseCalls.length;
  assert.equal((await cross(f.pod, 'request', 'alice', source, off)).status, 404);
  assert.equal(f.databaseCalls.length, beforeOff, 'disabled routes deny before storage or notification work');
  assert.equal((await http(config)).data.podToPodChallengesEnabled, undefined, 'fixture gate has no UI capability');
  const memberPlan = await plan('bob', 'represented_member_plan');
  assert.equal((await cross(f.pod, 'request', 'bob', memberPlan)).status, 404, 'a meetup host cannot represent their Pod as an ordinary member');
  assert.equal((await cross(f.pod, 'request', 'alice', memberPlan)).status, 404, 'Pod ownership does not replace original meetup hosting');
  const old = await personal(f.pod, 'request', 'alice', source);
  assert.equal(old.status, 200);
  const issued = await cross(f.pod, 'request', 'alice', source);
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  const { requestCode } = issued.data.data;
  assert.match(requestCode, /^gc1\./);
  assert.notEqual(requestCode, old.data.data.requestCode);
  assert.equal((await cross(receiver, 'review-request', 'carol', { requestCode: old.data.data.requestCode })).status, 400);
  assert.equal((await personal(receiver, 'review-request', 'carol', { requestCode })).status, 400);
  await whileBlocked(f, f.alice, carol, async () => {
    assert.equal((await cross(receiver, 'review-request', 'carol', { requestCode })).status, 404);
  });
  const reviewed = await cross(receiver, 'review-request', 'carol', { requestCode });
  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));
  assert.deepEqual(reviewed.data.data.plan.content, { title: 'Pod match', startsAt: 1900000000000, timeZone: 'UTC', status: 'scheduled' });
  const approved = await cross(receiver, 'approve-request', 'carol', { requestCode, expectedRevision: reviewed.data.data.revision });
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  const { approvalCode } = approved.data.data;
  assert.match(approvalCode, /^ga1\./);
  assert.equal((await personal(f.pod, 'send-approved', 'alice', { ...source, approvalCode, requestId: 'represented_send' })).status, 400);
  const sent = await cross(f.pod, 'send-approved', 'alice', { ...source, approvalCode, requestId: 'represented_send' });
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  const id = sent.data.data.id;
  assert.equal((await cross(f.pod, 'send-approved', 'alice', { ...source, approvalCode, requestId: 'represented_send' })).data.data.id, id);
  const point = await f.competitionStore.read(`pod-friendly-challenges-v1/${f.pod}/${id}.json`);
  assert.equal(point.admission.direction, 'pod-to-pod');
  assert.equal(point.admission.actingSourcePodId, f.pod);
  assert.equal((await personal(f.pod, id + '/open', 'alice')).status, 404);
  assert.equal((await cross(receiver, id + '/open', 'carol', { sourcePodId: f.pod })).status, 200);
  assert.equal((await post(f.pod, 'history', 'carol')).status, 403);
  assert.deepEqual((await cross(receiver, 'pending', 'carol')).data.data.items.map(row => row.id), [id]);
  assert.deepEqual((await personal(receiver, 'pending', 'carol')).data.data.items, []);

  assert.deepEqual(issued.data.data.representation, { direction: 'pod-to-pod', actingSourcePodId: f.pod, source: { id: f.pod, name: 'Friday Pod' } });
  assert.deepEqual(approved.data.data.representation, { ...issued.data.data.representation, destination: { id: receiver, name: 'Represented Pod' } });
  assert.equal((await cross(f.pod, id + '/replies', 'alice', { requestId: 'represented_source_reply', text: 'Our source reply' })).status, 201);
  assert.equal((await cross(receiver, id + '/replies', 'carol', { sourcePodId: f.pod, requestId: 'represented_receiver_reply', text: 'Our receiving reply' })).status, 201);
  assert.equal((await cross(f.pod, id + '/replies', 'alice', { requestId: 'represented_source_reply', text: 'Conflicting retry' })).status, 409);

  const savedFetch = f.ledger.fetch;
  let lostReservation = false;
  f.ledger.fetch = async (url, input) => {
    const response = await savedFetch(url, input);
    if (!lostReservation && input?.method === 'PUT' && response.ok && new URL(url).pathname.includes('/pod-friendly-challenges-v1/')
      && JSON.parse(input.body).state === 'reserved') {
      lostReservation = true;
      assert.deepEqual(Object.keys(JSON.parse(input.body)).sort(), ['intent', 'schemaVersion', 'state']);
      await response.arrayBuffer();
      throw new Error('Fixture lost a digest-only reservation acknowledgement.');
    }
    return response;
  };
  const replayInput = { ...source, approvalCode, requestId: 'represented_reserved_retry' };
  try { assert.equal((await cross(f.pod, 'send-approved', 'alice', replayInput)).status, 503); }
  finally { f.ledger.fetch = savedFetch; }
  assert.equal(lostReservation, true);
  assert.equal((await cross(f.pod, 'send-approved', 'alice', replayInput)).status, 201);

  let representedCursor = null, representedIds = [], firstCursor;
  for (let step = 0; step < 20; step++) {
    const page = await cross(receiver, 'pending', 'carol', { cursor: representedCursor, limit: 1 });
    assert.equal(page.status, 200, JSON.stringify(page.data));
    representedIds.push(...page.data.data.items.map(row => row.id)); representedCursor = page.data.data.nextCursor;
    if (representedCursor && !firstCursor) firstCursor = representedCursor;
    if (!representedCursor) break;
  }
  assert.equal(representedCursor, null); assert.equal(new Set(representedIds).size, 2); assert.ok(representedIds.includes(id));
  assert.match(firstCursor, /^fc2\./);
  const personalCursor = JSON.parse(Buffer.from(firstCursor.slice(4), 'base64url').toString('utf8')).cursor;
  assert.equal((await cross(receiver, 'pending', 'carol', { cursor: personalCursor, limit: 1 })).status, 400);
  assert.equal((await personal(receiver, 'pending', 'carol', { cursor: firstCursor, limit: 1 })).status, 400);
  const retainedPage = await personal(receiver, 'pending', 'carol', { limit: 1 });
  assert.equal(retainedPage.status, 200); assert.deepEqual(retainedPage.data.data.items, []);
  if (retainedPage.data.data.nextCursor) {
    assert.match(retainedPage.data.data.nextCursor, /^fc1\./);
    assert.equal((await personal(receiver, 'pending', 'carol', { cursor: retainedPage.data.data.nextCursor, limit: 1 })).status, 200);
  }

  const exported = async token => {
    let cursor = null, rows = [];
    for (let step = 0; step < 40; step++) {
      const page = await http('/api/account/export/pod-content', { method: 'POST', token, input: { targetAccountId: accounts[token], cursor, limit: 2 } });
      assert.equal(page.status, 200, JSON.stringify(page.data));
      rows.push(...page.data.data.entries); cursor = page.data.data.nextCursor;
      if (!cursor) break;
    }
    assert.equal(cursor, null);
    return rows;
  };
  const sourceRows = await exported('alice'), receivingRows = await exported('carol');
  assert.deepEqual(sourceRows.find(row => row.challengeId === id).replies.map(row => row.text), ['Our source reply']);
  assert.deepEqual(receivingRows.find(row => row.challengeId === id).replies.map(row => row.text), ['Our receiving reply']);
  assert.equal(sourceRows.find(row => row.kind === 'pod-to-pod-handoff').actingSourcePodId, f.pod);
  assert.equal(receivingRows.find(row => row.kind === 'pod-to-pod-contact').direction, 'pod-to-pod');
  assert.equal(Object.hasOwn(sourceRows.find(row => row.kind === 'pod-player-to-pod-handoff'), 'direction'), false);
  let erased = false;
  for (let step = 0; step < 40 && !erased; step++) ({ erased } = await f.registry.eraseAuthor(carol, { limit: 2 }));
  assert.equal(erased, true);
  assert.equal((await cross(f.pod, id + '/open', 'alice')).status, 404);
  const survivor = (await exported('alice')).find(row => row.challengeId === id);
  assert.equal(survivor.state, 'participant-erased');
  assert.equal(survivor.direction, 'pod-to-pod');
  assert.equal(survivor.actingSourcePodId, f.pod);
  assert.deepEqual(survivor.replies.map(row => row.text), ['Our source reply']);
  let lostCleanup = false;
  const exactPoint = `pod-friendly-challenges-v1/${f.pod}/${id}.json`;
  f.ledger.fetch = async (url, input) => {
    const response = await savedFetch(url, input);
    if (!lostCleanup && input?.method === 'PUT' && response.ok && new URL(url).pathname.endsWith('/' + exactPoint)
      && JSON.parse(input.body).state === 'erased') {
      lostCleanup = true; await response.arrayBuffer(); throw new Error('Fixture lost Pod cleanup acknowledgement.');
    }
    return response;
  };
  try {
    erased = false;
    for (let step = 0; step < 40 && !erased; step++) {
      try { ({ erased } = await f.registry.erasePod(receiver, { limit: 2 })); }
      catch (error) { assert.equal(error.code, 'GROUP_REGISTRY_STORAGE'); }
    }
    assert.equal(lostCleanup && erased, true);
  } finally { f.ledger.fetch = savedFetch; }
  assert.deepEqual(await f.competitionStore.read(exactPoint), { schemaVersion: 1, state: 'erased' });
  assert.equal((await exported('alice')).some(row => row.challengeId === id), false);
});

test('represented Pod requests fail closed when a retained meetup has no original host epoch', async t => {
  const f = await fixture(t);
  const http = await f.open({ podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true,
    podPlayerToPodHandoffEnabled: true, podToPodChallengesEnabled: true });
  const post = (action, input) => http(conversation(f.pod, action), { method: 'POST', input: { targetAccountId: f.alice, ...input } });
  const literal = { podId: f.pod, ownerId: f.alice, kind: 'meetup', createRequestId: 'represented_legacy_host_epoch' };
  const staged = await f.registry.stage(literal,
    { title: 'Legacy plan', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'remote', label: 'Private link' }, status: 'scheduled' });
  const plan = await f.registry.publish(literal, staged.revision);
  const source = { planId: plan.id, planRevision: plan.revision };
  const canonical = await f.registry.resolvePublished(f.pod, plan.id, undefined, true);
  assert.equal(Object.hasOwn(canonical, 'attendanceHost'), false);
  assert.equal((await post('pod-to-pod-challenges/request', source)).status, 404);
  assert.equal((await post('player-to-pod-challenges/request', source)).status, 200, 'personal retained-record behavior is unchanged');
});

test('normal represented handoff has a separate default-off capability and exact read-only source preflight', { timeout: 95000 }, async t => {
  const env = { APP_ENV: 'staging', POD_CONVERSATION_MODE: 'on', POD_FEED_MODE: 'on', POD_FRIENDLY_CHALLENGE_MODE: 'on' };
  assert.equal(podToPodHandoffFromEnvironment(env), false);
  assert.equal(podToPodHandoffFromEnvironment({ ...env, POD_POD_TO_POD_HANDOFF_MODE: 'on' }), true);
  assert.equal(podToPodHandoffFromEnvironment({ ...env, APP_ENV: 'production', POD_POD_TO_POD_HANDOFF_MODE: 'on' }), false);
  const f = await fixture(t), options = { podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true };
  const off = await f.open(options), raw = await f.open({ ...options, podToPodChallengesEnabled: true });
  const http = await f.open({ ...options, podToPodHandoffEnabled: true });
  assert.equal((await off(config)).data.podToPodHandoffEnabled, undefined);
  assert.equal((await raw(config)).data.podToPodHandoffEnabled, undefined);
  assert.equal((await http(config)).data.podToPodHandoffEnabled, true);
  assert.equal((await http(config)).data.podPlayerToPodHandoffEnabled, undefined);
  const post = (action, token, input = {}, server = http) => server(conversation(f.pod, action), { method: 'POST', token,
    input: { targetAccountId: token === 'bob' ? f.bob : f.alice, ...input } });
  const created = await post('entries', 'alice', { kind: 'meetup', createRequestId: 'represented_browser_preflight',
    content: { title: 'Pod match', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Hidden address' }, status: 'scheduled' } });
  assert.equal(created.status, 201);
  const source = { planId: created.data.data.entry.id, planRevision: 1 };
  const beforeOff = f.databaseCalls.length;
  assert.equal((await post('pod-to-pod-challenges/preflight', 'alice', source, off)).status, 404);
  assert.equal(f.databaseCalls.length, beforeOff);
  assert.equal((await post('pod-to-pod-challenges/preflight', 'alice', source, raw)).status, 404);
  const beforeRead = f.databaseCalls.length;
  const checked = await post('pod-to-pod-challenges/preflight', 'alice', source);
  assert.equal(checked.status, 200, JSON.stringify(checked.data));
  assert.deepEqual(checked.data.data, { podId: f.pod, ...source, eligible: true });
  assert.ok(f.databaseCalls.slice(beforeRead).every(call => call.method === 'GET'), 'preflight never mints or writes references');
  assert.equal((await post('pod-to-pod-challenges/preflight', 'bob', source)).status, 404);
  assert.equal((await post('pod-to-pod-challenges/preflight', 'alice', { ...source, planRevision: 2 })).status, 404);
  assert.equal((await post('pod-to-pod-challenges/create', 'alice', { ...source, receivingPodId: 'pod_other', requestId: 'closed_factory' })).status, 404);
  assert.equal((await post('pod-to-pod-challenges/request', 'alice', source)).status, 200);
});
test('review held last preflight source loses original owner while resolve waits', { timeout: 95000 }, async t => {
  const f = await fixture(t);
  const http = await f.open({ podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true, podToPodHandoffEnabled: true });
  const post = (action, input) => http(conversation(f.pod, action), { method: 'POST', token: 'alice', input: { targetAccountId: f.alice, ...input } });
  const created = await post('entries', { kind: 'meetup', createRequestId: 'review_preflight_hold', content: { title: 'Review race', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'private-area', label: 'Hidden' }, status: 'scheduled' } });
  assert.equal(created.status, 201);
  const source = { planId: created.data.data.entry.id, planRevision: 1 };
  const pod = await f.competitionEraser.getPod(f.bob, f.pod);
  await f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'admin', targetId: pod.me, enabled: true });
  const resolve = f.registry.resolvePublished.bind(f.registry);
  let count = 0, reached, release;
  const held = new Promise(done => { reached = done; });
  const released = new Promise(done => { release = done; });
  f.registry.resolvePublished = async (...args) => {
    const value = await resolve(...args);
    if (args[1] === source.planId && ++count === 2) { reached(); await released; }
    return value;
  };
  const pending = post('pod-to-pod-challenges/preflight', source);
  await held;
  await f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'leave' });
  assert.equal((await f.competitionEraser.getPod(f.bob, f.pod)).ownerId, pod.me);
  release();
  const result = await pending;

  assert.equal(result.status, 404, 'eligibility must not survive losing source owner/original-host membership while final resolve waits');
});


test('represented preflight rechecks original owner after its final account observation', { timeout: 95000 }, async t => {
  const f = await fixture(t), http = await f.open({ podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true, podToPodHandoffEnabled: true });
  const post = (action, input) => http(conversation(f.pod, action), { method: 'POST', input: { targetAccountId: f.alice, ...input } });
  const created = await post('entries', { kind: 'meetup', createRequestId: 'represented_account_wait', content: { title: 'Account wait', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'remote', label: 'Hidden' }, status: 'scheduled' } });
  assert.equal(created.status, 201);
  const source = { planId: created.data.data.entry.id, planRevision: 1 }, pod = await f.competitionEraser.getPod(f.bob, f.pod);
  await f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'admin', targetId: pod.me, enabled: true });
  const read = f.accountHistory.existingAccount.bind(f.accountHistory), held = Promise.withResolvers(), released = Promise.withResolvers();
  let reads = 0;
  f.accountHistory.existingAccount = async (...args) => {
    const value = await read(...args);
    if (args[0] === 'alice' && ++reads === 4) { held.resolve(); await released.promise; }
    return value;
  };
  const pending = post('pod-to-pod-challenges/preflight', source);
  try {
    assert.equal(await Promise.race([held.promise.then(() => true), pending.then(() => false)]), true);
    await f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'leave' });
    assert.equal((await f.competitionEraser.getPod(f.bob, f.pod)).ownerId, pod.me);
  } finally { released.resolve(); f.accountHistory.existingAccount = read; }
  assert.equal((await pending).status, 404);
});
test('review source-last preflight rejects owner succession during final directory read', { timeout: 95000 }, async t => {
  const f = await fixture(t);
  const http = await f.open({ competitions: f.competitionEraser, podFeedEnabled: true, podScopedChallengeAccessEnabled: true, podFriendlyChallengesEnabled: true, podToPodHandoffEnabled: true });
  const post = (action, input) => http(conversation(f.pod, action), { method: 'POST', token: 'alice', input: { targetAccountId: f.alice, ...input } });
  const created = await post('entries', { kind: 'meetup', createRequestId: 'review_directory_hold', content: { title: 'Directory race', startsAt: 1900000000000, timeZone: 'UTC', place: { kind: 'remote', label: 'Hidden' }, status: 'scheduled' } });
  assert.equal(created.status, 201);
  const source = { planId: created.data.data.entry.id, planRevision: 1 };
  const pod = await f.competitionEraser.getPod(f.bob, f.pod);
  await f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'admin', targetId: pod.me, enabled: true });
  const resolve = f.registry.resolvePublished.bind(f.registry), directory = f.competitionEraser.directory.bind(f.competitionEraser);
  let plans = 0, finalizing = false;
  const held = Promise.withResolvers(), released = Promise.withResolvers();
  f.registry.resolvePublished = async (...args) => {
    const value = await resolve(...args);
    if (args[1] === source.planId && ++plans === 3) finalizing = true;
    return value;
  };
  f.competitionEraser.directory = async (...args) => {
    const value = await directory(...args);
    // The account lookup now reads two leaves. Hold the remaining full
    // directory snapshot immediately before the final source Pod read.
    if (finalizing) { finalizing = false; held.resolve(); await released.promise; }
    return value;
  };
  const pending = post('pod-to-pod-challenges/preflight', source);
  try {
    assert.equal(await Promise.race([held.promise.then(() => true), pending.then(() => false)]), true);
    await f.competitionEraser.podMemberAction(f.alice, f.pod, { action: 'leave' });
    assert.equal((await f.competitionEraser.getPod(f.bob, f.pod)).ownerId, pod.me);
  } finally { released.resolve(); }
  const result = await pending;

  assert.equal(result.status, 404, 'final directory wait must not hide newer source membership or owner tenure');
});

test('personal Community feed reuses private Discussions and excludes other Pods and deleted bodies', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const path = '/api/community/feed';
  const feed = (token = 'alice', input = {}) => request(path, { method: 'POST', token, input });
  const second = await f.competitionEraser.createPod(f.alice, { name: 'Second Pod', displayName: 'Alice' });
  const posts = '/api/competitions/pods/' + second.id + '/feed/posts';
  const first = await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'First message') });
  const post = await request(posts, { method: 'POST', input: { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text: 'Second post' } } });
  assert.equal(first.status, 201);
  assert.equal(post.status, 201);
  const start = f.databaseCalls.length, now = performance.now();
  const result = await feed();
  const reads = f.databaseCalls.slice(start);
  t.diagnostic('Two Pods, one root each, local fixture: ' + reads.length + ' calls in ' + Math.round(performance.now() - now) + ' ms');
  assert.ok(reads.every(call => call.method === 'GET'));
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.cache, 'no-store');
  assert.deepEqual(result.data, { targetAccountId: f.alice, data: { hasMore: false, entries: [
    { podId: second.id, podName: 'Second Pod', entry: post.data.data.entry },
    { podId: f.pod, podName: 'Friday Pod', entry: first.data.data.entry },
  ] } });
  assert.deepEqual((await feed('bob')).data.data.entries.map(item => item.podId), [f.pod]);
  assert.equal((await feed('bob', { podId: second.id })).status, 403);
  assert.equal((await feed('bob', { targetAccountId: f.alice })).status, 409);
  assert.equal((await feed('bob', { podIds: [second.id] })).status, 400);
  assert.equal((await feed(null)).status, 401);
  assert.equal((await feed('alice', { podId: second.id })).data.data.entries.length, 1);
  const endpoint = posts + '/' + post.data.data.entry.id;
  assert.equal((await request(endpoint, { method: 'PATCH', input: { targetAccountId: f.alice, requestId: randomUUID(), expectedRevision: 1, content: { text: 'Revised' } } })).status, 200);
  assert.equal((await feed()).data.data.entries[0].entry.content.text, 'Revised');
  assert.equal((await request(endpoint, { method: 'DELETE', input: { targetAccountId: f.alice } })).status, 200);
  assert.deepEqual((await feed()).data.data.entries.map(item => item.podId), [f.pod]);
  await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' });
  assert.deepEqual((await feed('bob')).data.data.entries, []);
  await f.accountHistory.ensureAccount('carol');
  assert.deepEqual((await feed('carol')).data.data, { entries: [], hasMore: false });
  const disabled = await f.open();
  assert.equal((await disabled(path, { method: 'POST', input: {} })).status, 404);
});

test('personal Community feed rejects a completed private page when membership changes while a sibling is pending', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  await f.competitionEraser.createPod(f.bob, { name: 'Other Pod', displayName: 'Bob' });
  assert.equal((await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'Private discussion') })).status, 201);
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  let ready = 0;
  f.registry.finalizeMemberResponse = async (...args) => {
    const result = await finalize(...args);
    if (++ready === 2) await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' });
    return result;
  };
  const response = await request('/api/community/feed', { method: 'POST', input: {}, token: 'bob' });
  assert.equal(ready, 2);
  assert.equal(response.status, 403);
  assert.doesNotMatch(JSON.stringify(response.data), /Private discussion|Friday Pod|Other Pod/);
});

test('personal Community feed bounds reads and still accepts a filter beyond the preview', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const ids = [f.pod];
  for (let i = 1; i < 5; i++) ids.push((await f.competitionEraser.createPod(f.alice, { name: 'Pod ' + i, displayName: 'Alice' })).id);
  const prepare = f.registry.prepareMemberDiscussions.bind(f.registry), seen = new Set();
  f.registry.prepareMemberDiscussions = async (account, podId, page, ...rest) => {
    assert.equal(page.limit, 3);
    seen.add(podId);
    return prepare(account, podId, page, ...rest);
  };
  const read = input => request('/api/community/feed', { method: 'POST', input });
  assert.deepEqual((await read({})).data.data, { entries: [], hasMore: true });
  assert.equal(seen.size, 4);
  const excluded = ids.find(id => !seen.has(id));
  assert.deepEqual((await read({ podId: excluded })).data.data, { entries: [], hasMore: false });
  assert.equal(seen.size, 5);
});

test('personal feed hides blocked authors both ways and retains the same Pod and own posts', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  const feed = token => request('/api/community/feed', { method: 'POST', input: {}, token });
  for (const [token, account] of [['alice', f.alice], ['bob', f.bob]]) {
    const result = await request(conversation(f.pod, 'entries'), { method: 'POST', token, input: message(account, token + ' private') });
    assert.equal(result.status, 201);
  }
  assert.equal((await feed('bob')).data.data.entries.length, 2);
  const blocks = new MeetupInvitationBlocks(f.accountHistory.store);
  await blocks.block(f.bob, f.alice, 'Player');
  for (const token of ['alice', 'bob']) {
    const page = await feed(token);
    assert.equal(page.status, 200);
    assert.deepEqual(page.data.data.entries.map(item => item.entry.content.text), [token + ' private']);
  }
  await blocks.unblock(f.bob, (await blocks.list(f.bob))[0].id);
  assert.equal((await feed('alice')).data.data.entries.length, 2);
});

test('personal feed fails closed if a block lands after source projection', async t => {
  const f = await fixture(t), request = await f.open({ podFeedEnabled: true });
  await request(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, 'Private body') });
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  f.registry.finalizeMemberResponse = async (...args) => {
    const page = await finalize(...args);
    await new MeetupInvitationBlocks(f.accountHistory.store).block(f.alice, f.bob, 'Player');
    return page;
  };
  const result = await request('/api/community/feed', { method: 'POST', input: {}, token: 'bob' });
  assert.equal(result.status, 409);
  assert.doesNotMatch(JSON.stringify(result.data), /Private body/);
});

test('shared Pod block retires both open streams, hides posts and replies on every read and preserves membership', { timeout: 90000 }, async t => {
  const f = await fixture(t), app = await f.open({ podFeedEnabled: true });
  const base = '/api/competitions/pods/' + f.pod + '/';
  const post = (token, path, input = {}) => app(base + path, { method: 'POST', token, input });
  const create = async (token, path, text) => {
    const response = await post(token, path, { targetAccountId: f[token], createRequestId: randomUUID(), content: { text } });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data.data.entry.id;
  };
  const alicePost = await create('alice', 'feed/posts', 'ALICE_ROOT');
  const bobPost = await create('bob', 'feed/posts', 'BOB_ROOT');
  const thread = id => 'feed/posts/' + id + '/comments';
  await create('bob', thread(alicePost), 'BOB_REPLY');
  await create('alice', thread(bobPost), 'ALICE_REPLY');
  for (const token of ['alice', 'bob']) {
    assert.equal((await post(token, 'conversation/entries', message(f[token], token.toUpperCase() + '_MESSAGE'))).status, 201);
  }
  const streams = new AbortController();
  try {
    const readers = await Promise.all(['alice', 'bob'].map(async token => {
      const response = await fetch(app.origin + base + 'discussions/events', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ targetAccountId: f[token] }), signal: AbortSignal.any([streams.signal, AbortSignal.timeout(20000)])
      });
      assert.equal(response.status, 200);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const ready = await reader.read();
      assert.match(ready.value, /"ready"/);
      return reader;
    }));
    await new MeetupInvitationBlocks(f.accountHistory.store).block(f.bob, f.alice, 'Player');
    for (const reader of readers) {
      let content = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        content += value;
      }
      assert.deepEqual(JSON.parse(content.trim().replace(/^data: */, '')), { type: 'closed' });
    }
  } finally { streams.abort(); }
  for (const [token, other, ownRoot, hiddenRoot] of [['bob', 'alice', bobPost, alicePost], ['alice', 'bob', alicePost, bobPost]]) {
    for (const surface of ['discussions', 'conversation', 'feed']) {
      const response = await post(token, surface + '/open', { limit: 10 });
      assert.equal(response.status, 200, JSON.stringify(response.data));
      const body = JSON.stringify(response.data);
      assert.ok(body.includes(token.toUpperCase() + '_'));
      assert.ok(!body.includes(other.toUpperCase() + '_'));
    }
    const input = { targetAccountId: f[token] };
    const replies = await post(token, thread(ownRoot) + '/history', input);
    assert.equal(replies.status, 200);
    assert.deepEqual(replies.data.data.entries, []);
    const hidden = await post(token, thread(hiddenRoot) + '/history', input);
    assert.ok([403, 404, 409].includes(hidden.status) || hidden.status === 200 && !hidden.data.data.entries.length);
    assert.doesNotMatch(JSON.stringify(hidden.data), /BOB_REPLY|ALICE_REPLY/);
  }
  const blocks = new MeetupInvitationBlocks(f.accountHistory.store);
  await blocks.unblock(f.bob, (await blocks.list(f.bob))[0].id);
  assert.match(JSON.stringify((await post('bob', 'discussions/open', { limit: 10 })).data), /ALICE_ROOT/);
  assert.match(JSON.stringify((await post('alice', thread(alicePost) + '/history', { targetAccountId: f.alice })).data), /BOB_REPLY/);
});

test('personal feed stream carries only its authorized snapshot and retires on a new block', async t => {
  const f = await fixture(t), app = await f.open({ podFeedEnabled: true });
  const path = '/api/community/feed', stream = (token, targetAccountId, signal) => fetch(app.origin + path, {
    method: 'POST', headers: { authorization: 'Bearer ' + token, accept: 'text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({ targetAccountId }), signal
  });
  const denied = await stream('alice', f.bob);
  assert.equal(denied.status, 409);
  assert.doesNotMatch(denied.headers.get('content-type'), /event-stream/);
  const publish = text => app(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, text) });
  assert.equal((await publish('Original message')).status, 201);
  const controller = new AbortController();
  try {
    const response = await stream('bob', f.bob, AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    while (!buffer.includes('\n\n')) buffer += (await reader.read()).value;
    const receipt = JSON.parse(buffer.trim().slice(6));
    assert.equal(receipt.targetAccountId, f.bob);
    assert.equal(receipt.data.entries[0].entry.content.text, 'Original message');
    assert.equal((await publish('Later message')).status, 201);
    await new MeetupInvitationBlocks(f.accountHistory.store).block(f.alice, f.bob, 'Player');
    buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
    }
    assert.deepEqual(JSON.parse(buffer.trim().slice(6)), { type: 'closed' });
  } finally { controller.abort(); }
});

test('Pod moderator can handle post reports but cannot change membership or retain review after demotion', async t => {
  const f = await fixture(t), app = await f.open({ podFeedEnabled: true });
  const path = '/api/competitions/pod/' + f.pod;
  const reports = '/api/competitions/pods/' + f.pod + '/discussions/reports';
  const post = (url, token, input) => app(url, { token, input, method: 'POST' });
  const bob = (await app(path, { token: 'bob' })).data;
  const change = (enabled, token = 'alice') => post(path + '/members', token, { action: 'moderator', enabled, targetId: bob.me });
  const review = { targetAccountId: f.bob };
  assert.equal((await change(true, 'bob')).status, 403);
  const published = await post('/api/competitions/pods/' + f.pod + '/feed/posts', 'alice',
    { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text: 'Synthetic post for review' } });
  assert.equal(published.status, 201);
  const submitted = await post(reports, 'alice', { targetAccountId: f.alice, id: published.data.data.entry.id,
    observedRevision: 1, requestId: randomUUID(), reason: 'privacy' });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  const detail = reports + '/' + submitted.data.data.report.id;
  assert.equal((await post(reports + '/review', 'bob', review)).status, 403);
  assert.equal((await change(true)).status, 200);
  const moderator = (await app(path, { token: 'bob' })).data;
  assert.equal(moderator.role, 'member');
  assert.equal(moderator.moderator, true);
  assert.equal(moderator.canManageAdmins, false);
  for (const action of [{ action: 'rename', name: 'Forbidden' }, { action: 'admin', targetId: bob.me, enabled: true },
    { action: 'remove', targetId: moderator.ownerId }]) {
    assert.equal((await post(path + '/members', 'bob', action)).status, 403);
  }
  const queue = await post(reports + '/review', 'bob', review);
  assert.equal(queue.status, 200);
  assert.doesNotMatch(JSON.stringify(queue.data), /Synthetic post/);
  const open = () => post(detail + '/open', 'bob', review);
  const decision = () => post(detail + '/decision', 'bob', { ...review, decision: 'remove', expectedRevision: 1 });
  assert.equal((await open()).data.data.report.source.text, 'Synthetic post for review');
  const controller = new AbortController();
  try {
    const streams = await Promise.all(['/review', '/' + submitted.data.data.report.id + '/open'].map(async suffix => {
      const response = await fetch(app.origin + reports + suffix, {
        method: 'POST', headers: { authorization: 'Bearer bob', accept: 'text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify(review), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/event-stream');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const initial = JSON.parse((await reader.read()).value.trim().slice(6));
      if (suffix === '/review') assert.deepEqual(initial, queue.data);
      else assert.equal(initial.data.report.source.text, 'Synthetic post for review');
      return reader;
    }));
    assert.equal((await change(false)).status, 200);
    for (const stream of streams) {
      assert.deepEqual(JSON.parse((await stream.read()).value.trim().slice(6)), { type: 'closed' });
      assert.equal((await stream.read()).done, true);
    }
  } finally { controller.abort(); }
  assert.equal((await open()).status, 403);
  assert.equal((await decision()).status, 403);
  assert.equal((await change(true)).status, 200);
  assert.equal((await decision()).data.data.report.state, 'removed');
});

for (const [surface, action] of [['queue', 'demotion'], ['detail', 'removal']]) {
  test('cross-instance Pod report ' + surface + ' closes on remote moderator ' + action, { timeout: 30000 }, async t => {
    const f = await fixture(t), writer = await f.open({ podFeedEnabled: true });
    const pod = '/api/competitions/pod/' + f.pod, group = '/api/competitions/pods/' + f.pod;
    const reports = group + '/discussions/reports';
    const post = (path, input) => writer(path, { method: 'POST', input });
    const targetId = (await writer(pod, { token: 'bob' })).data.me;
    const moderator = { action: 'moderator', targetId, enabled: true };
    assert.equal((await post(pod + '/members', moderator)).status, 200);
    const text = 'Synthetic private report evidence';
    const created = await post(group + '/feed/posts', { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text } });
    assert.equal(created.status, 201);
    const submitted = await post(reports, { targetAccountId: f.alice, id: created.data.data.entry.id,
      observedRevision: 1, requestId: randomUUID(), reason: 'privacy' });
    assert.equal(submitted.status, 200);
    const id = submitted.data.data.report.id;
    const path = reports + (surface === 'queue' ? '/review' : '/' + id + '/open');
    const input = { targetAccountId: f.bob };
    const expected = await writer(path, { method: 'POST', token: 'bob', input });
    assert.equal(expected.status, 200);
    if (surface === 'queue') assert.ok(JSON.stringify(expected.data).includes(id));
    else assert.equal(expected.data.data.report.source.text, text);

    const revoke = action === 'demotion' ? { ...moderator, enabled: false } : { action: 'remove', targetId };
    await checkRemotePodSnapshot(f, path, input, expected.data, () => post(pod + '/members', revoke));
  });
}

test('cross-instance Pod aggregate feed retires on remote membership removal', { timeout: 30000 }, async t => {
  const f = await fixture(t), writer = await f.open({ podFeedEnabled: true });
  const pod = '/api/competitions/pod/' + f.pod;
  const targetId = (await writer(pod, { token: 'bob' })).data.me;
  const path = '/api/community/feed', input = { targetAccountId: f.bob };
  const text = 'Private aggregate entry';
  const created = await writer(conversation(f.pod, 'entries'), { method: 'POST', input: message(f.alice, text) });
  assert.equal(created.status, 201);
  const expected = await writer(path, { method: 'POST', token: 'bob', input });
  assert.equal(expected.status, 200);
  assert.equal(expected.data.data.entries[0].entry.content.text, text);
  await checkRemotePodSnapshot(f, path, input, expected.data, () =>
    writer(pod + '/members', { method: 'POST', input: { action: 'remove', targetId } }));
  const after = await writer(path, { method: 'POST', token: 'bob', input });
  assert.equal(after.status, 200);
  assert.deepEqual(after.data.data.entries, []);
});

test('cross-instance Pod aggregate feed skips repeated reads for an empty snapshot', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  await checkRemotePodSnapshot(f, '/api/community/feed', {}, {
    targetAccountId: f.bob, data: { entries: [], hasMore: false },
  });
});

for (const action of ['demotion', 'removal']) {
  test('cross-instance idle Pod discussions close on remote ' + action, { timeout: 30000 }, async t => {
    const f = await fixture(t), writer = await f.open({ podFeedEnabled: true });
    const pod = '/api/competitions/pod/' + f.pod;
    const targetId = (await writer(pod, { token: 'bob' })).data.me;
    const change = input => writer(pod + '/members', { method: 'POST', input: { ...input, targetId } });
    if (action === 'demotion') assert.equal((await change({ action: 'moderator', enabled: true })).status, 200);
    // No messages or other events wake the observing server. Demotion alone
    // changes the viewer's privileges while retaining ordinary membership.
    const path = '/api/competitions/pods/' + f.pod + '/discussions/events';
    await checkRemotePodSnapshot(f, path, { targetAccountId: f.bob }, { type: 'ready' }, () =>
      change(action === 'demotion' ? { action: 'moderator', enabled: false } : { action: 'remove' }));
  });
}

for (const [blocker, later] of [['alice', false], ['bob', false], ['alice', true]]) {
  test('cross-instance idle Pod history retires after ' + blocker + ' blocks ' + (later ? 'after pagination' : 'after opening'),
    { timeout: 30000 }, async t => {
      const f = await fixture(t), writer = await f.open({ podFeedEnabled: true });
      const base = '/api/competitions/pods/' + f.pod + '/discussions/';
      const create = (token, text) => writer(conversation(f.pod, 'entries'), {
        token, method: 'POST', input: message(f[token], text),
      });
      const text = 'Already delivered private message';
      assert.equal((await create('alice', text)).status, 201);
      if (later) assert.equal((await create('bob', 'Own recent message')).status, 201);
      const open = observer => observer(base + 'open', { token: 'bob', method: 'POST', input: { limit: 1 } });
      let cursor;
      const beforeOpen = async observer => {
        const result = await open(observer);
        assert.equal(result.status, 200);
        assert.deepEqual(result.data.data.entries.map(row => row.content.text), [later ? 'Own recent message' : text]);
        cursor = result.data.data.nextCursor;
        if (later) assert.ok(cursor);
      };
      const afterReady = async observer => {
        if (!later) return;
        const page = await observer(base + 'history', { token: 'bob', method: 'POST',
          input: { targetAccountId: f.bob, cursor, limit: 1 } });
        assert.equal(page.status, 200);
        assert.deepEqual(page.data.data.entries.map(row => row.content.text), [text]);
      };
      await checkRemotePodSnapshot(f, base + 'events', { targetAccountId: f.bob }, { type: 'ready' }, async () => {
        // Block on the writer's account wrapper only. No message or membership
        // event is published to the observer after the history is rendered.
        const blocks = new MeetupInvitationBlocks(f.accountHistory.store);
        await blocks.block(f[blocker], blocker === 'alice' ? f.bob : f.alice, 'Player');
        const fresh = await writer(base + 'open', { token: 'bob', method: 'POST', input: { limit: 10 } });
        assert.ok(!JSON.stringify(fresh.data).includes(text));
        return fresh;
      }, { beforeOpen, afterReady });
    });
}

async function podReceiptWorker(f, podAudienceReceiptKey, communityPodCursorKey) {
  const store = competitionStoreForEnvironment(f.ledger, 'staging');
  const accounts = accountHistoryStoreForEnvironment(f.ledger, 'staging');
  const registry = new PodGroupRegistry({ store });
  const competitions = new Competitions({ store, podOwnershipEnabled: true, podContentEraser: registry });
  const setups = new TrackerSetupStore({ store: accounts, authorize: () => false });
  return f.open({ appEnv: 'test', podFeedEnabled: true, podAudienceReceiptKey, communityPodCursorKey,
    accountHistory: new AccountHistory({ store: accounts }), competitionStore: store, competitions,
    competitionEraser: competitions, podContentPrivacy: { registry, setups } });
}

test('paged Community Pod feed crosses workers and checks current blocks and membership on page two', { timeout: 120000 }, async t => {
  const f = await fixture(t), communityPodCursorKey = randomBytes(32), podAudienceReceiptKey = randomBytes(32);
  const first = await f.open({ appEnv: 'test', podFeedEnabled: true, communityPodCursorKey, podAudienceReceiptKey });
  const second = await podReceiptWorker(f, podAudienceReceiptKey, communityPodCursorKey);
  const page = (worker, cursor) => worker('/api/community/feed', { method: 'POST', token: 'bob',
    input: { targetAccountId: f.bob, podId: f.pod, limit: 6, cursor } });
  const send = async (token, text) => {
    const result = await first(conversation(f.pod, 'entries'), { method: 'POST', token, input: message(f[token], text) });
    assert.equal(result.status, 201);
    return result.data.data.entry.id;
  };
  const kept = await send('bob', 'My earlier message');
  await send('alice', 'Hidden after page one');
  const recent = [];
  for (let i = 0; i < 6; i++) recent.unshift(await send('alice', 'Recent message ' + i));
  const start = await page(first, null);
  assert.equal(start.status, 200);
  assert.deepEqual(start.data.data.entries.map(row => row.entry.id), recent);
  const cursor = start.data.data.nextCursor;
  assert.ok(cursor);
  await new MeetupInvitationBlocks(f.accountHistory.store).block(f.bob, f.alice, 'Alice');
  const next = await page(second, cursor);
  assert.equal(next.status, 200);
  assert.deepEqual(next.data.data.entries.map(row => row.entry.id), [kept]);
  assert.equal(next.data.data.nextCursor, null);
  assert.equal(next.data.data.hasMore, false);
  await f.competitionEraser.podMemberAction(f.bob, f.pod, { action: 'leave' });
  const denied = await page(second, cursor);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(JSON.stringify(denied.data), /earlier message|Hidden after page one/);
});

const audienceHeaders = { authorization: 'Bearer bob', 'content-type': 'application/json', 'x-pod-audience': '1' };

async function readPodReceipt(worker, path, input, text) {
  const response = await fetch(worker.origin + path, {
    method: 'POST', headers: audienceHeaders, body: JSON.stringify(input),
  });
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(data.entries.map(row => row.content.text), [text]);
  const receipt = response.headers.get('x-pod-audience');
  assert.ok(receipt && !receipt.includes(text) && !receipt.includes('acct_'));
  return { receipt, cursor: data.nextCursor };
}

async function deniedPodReceipt(worker, path, targetAccountId, audience, token = 'bob') {
  const response = await fetch(worker.origin + path, {
    method: 'POST', headers: { ...audienceHeaders, authorization: 'Bearer ' + token, accept: 'text/event-stream' },
    body: JSON.stringify({ targetAccountId, audience }), signal: AbortSignal.timeout(5000),
  });
  try { assert.equal(response.status, 403); }
  finally { await response.body?.cancel(); }
}

for (const later of [false, true]) {
  test('multi-worker Pod audience retires idle history from a different worker on ' + (later ? 'pagination' : 'opening'),
    { timeout: 30000 }, async t => {
      const f = await fixture(t), podAudienceReceiptKey = randomBytes(32);
      // Three distinct account and competition wrappers share only the REST
      // fixture and the key. No local history or block hooks reach the stream.
      const writer = await f.open({ podFeedEnabled: true, podAudienceReceiptKey });
      const reader = await podReceiptWorker(f, podAudienceReceiptKey);
      const base = '/api/competitions/pods/' + f.pod + '/discussions/';
      const post = async (token, id, text) => assert.equal((await writer(conversation(f.pod, 'entries'),
        { method: 'POST', token, input: message(id, text) })).status, 201);
      await post('alice', f.alice, 'Earlier message');
      if (later) {
        const carol = await f.accountHistory.ensureAccount('carol');
        await f.joinMember(carol, 'Carol');
        await post('carol', carol, 'Recent message');
      }
      const first = await readPodReceipt(reader, base + 'open', { limit: 1 }, later ? 'Recent message' : 'Earlier message');
      const audience = [first.receipt];
      if (later) {
        assert.ok(first.cursor);
        const page = await readPodReceipt(reader, base + 'history',
          { targetAccountId: f.bob, cursor: first.cursor, limit: 1 }, 'Earlier message');
        audience.push(page.receipt);
      }
      const events = base + 'events';
      if (!later) {
        await deniedPodReceipt(writer, events, f.alice, audience, 'alice');
        await deniedPodReceipt(writer, events, f.bob, [(first.receipt[0] === 'a' ? 'b' : 'a') + first.receipt.slice(1)]);
        await deniedPodReceipt(await podReceiptWorker(f, randomBytes(32)), events, f.bob, audience);
      }
      await checkRemotePodSnapshot(f, events, { targetAccountId: f.bob, audience }, { type: 'ready' }, async () => {
        const blocks = new MeetupInvitationBlocks(f.accountHistory.store);
        const [from, to] = later ? [f.bob, f.alice] : [f.alice, f.bob];
        await blocks.block(from, to, 'Player');
        return writer(base + 'open', { token: 'bob', method: 'POST', input: { limit: 10 } });
      }, { podAudienceReceiptKey });
      await deniedPodReceipt(await podReceiptWorker(f, podAudienceReceiptKey), events, f.bob, audience);
    });
}

test('multi-worker Pod audience rejects receipts issued before a seat privilege change', { timeout: 30000 }, async t => {
  const f = await fixture(t), key = randomBytes(32);
  const writer = await f.open({ podFeedEnabled: true, podAudienceReceiptKey: key });
  const reader = await podReceiptWorker(f, key);
  const base = '/api/competitions/pods/' + f.pod + '/discussions/';
  const pod = '/api/competitions/pod/' + f.pod;
  const targetId = (await writer(pod, { token: 'bob' })).data.me;
  assert.equal((await writer(conversation(f.pod, 'entries'), {
    method: 'POST', input: message(f.alice, 'Before promotion'),
  })).status, 201);
  const { receipt } = await readPodReceipt(reader, base + 'open', { limit: 1 }, 'Before promotion');
  assert.equal((await writer(pod + '/members', { method: 'POST',
    input: { action: 'moderator', enabled: true, targetId } })).status, 200);
  await deniedPodReceipt(await podReceiptWorker(f, key), base + 'events', f.bob, [receipt]);
});

test('multi-worker Updates audience carries a selected reply into an idle Pod subscription', { timeout: 30000 }, async t => {
  const f = await fixture(t), podAudienceReceiptKey = randomBytes(32);
  const request = await f.open({ communityUpdatesEnabled: true, podFeedEnabled: true, podAudienceReceiptKey });
  const base = '/api/competitions/pods/' + f.pod;
  const root = await request(base + '/feed/posts', { method: 'POST', token: 'bob',
    input: { targetAccountId: f.bob, createRequestId: randomUUID(), content: { text: 'My post' } } });
  assert.equal(root.status, 201);
  const parentId = root.data.data.entry.id;
  const reply = await request(base + '/feed/posts/' + parentId + '/comments', { method: 'POST',
    input: { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text: 'Selected reply' } } });
  assert.equal(reply.status, 201);
  await waitForReplyDelivery(f, reply);
  const [notice] = (await new CommunityInboxStore({ store: f.competitionStore }).list(f.bob)).items;
  assert.equal(notice.replyId, reply.data.data.entry.id);
  const { receipt } = await readPodReceipt(request, '/api/community/updates/open',
    { targetAccountId: f.bob, noticeId: notice.id }, 'Selected reply');
  await checkRemotePodSnapshot(f, base + '/discussions/events',
    { targetAccountId: f.bob, parentId, audience: [receipt] }, { type: 'ready' }, async () => {
      await new MeetupInvitationBlocks(f.accountHistory.store).block(f.alice, f.bob, 'Player');
      return request(base + '/discussions/open', { token: 'bob', method: 'POST', input: { limit: 1 } });
    }, { podAudienceReceiptKey });
});

test('multi-worker Updates audience closes an idle invitation after a remote organizer block', { timeout: 60000 }, async t => {
  const f = await fixture(t), podAudienceReceiptKey = randomBytes(32);
  const request = await f.open({ podChallengesEnabled: true, communityUpdatesEnabled: true, podFeedEnabled: true, podAudienceReceiptKey });
  const plan = await request(conversation(f.pod, 'entries'), { method: 'POST', input: {
    targetAccountId: f.alice, kind: 'meetup', createRequestId: randomUUID(),
    content: { title: 'Private invitation', startsAt: 1_900_000_000_000, timeZone: 'UTC',
      place: { kind: 'remote', label: 'Remote meetup' }, status: 'scheduled' },
  } });
  assert.equal(plan.status, 201);
  const planId = plan.data.data.entry.id;
  const headers = { 'x-community-updates-representation': '2' };
  const update = (action, input = {}) => request('/api/community/updates/' + action,
    { token: 'bob', method: 'POST', headers, input: { targetAccountId: f.bob, ...input } });
  const change = (token, operation, expectedVersion, memberId) => request(conversation(f.pod, 'plans/' + planId + '/challenge/change'),
    { token, method: 'POST', input: { targetAccountId: f[token], planRevision: 1, operation,
      requestId: randomUUID(), expectedVersion, ...(memberId ? { memberId } : {}) } });
  assert.equal((await update('preferences/set', { change: { podId: f.pod, privateInvitations: true } })).status, 204);
  const allowed = await change('bob', 'allow', 0);
  assert.equal(allowed.status, 200);
  assert.equal((await change('alice', 'invite', 1, allowed.data.data.memberId)).status, 200);
  const [notice] = (await update('list')).data.data.items;
  assert.equal(notice.planId, planId);
  const open = async optedIn => fetch(request.origin + '/api/community/updates/open', {
    method: 'POST', headers: { ...headers, authorization: 'Bearer bob', 'content-type': 'application/json',
      ...(optedIn ? { 'x-pod-audience': '1' } : {}) },
    body: JSON.stringify({ targetAccountId: f.bob, noticeId: notice.id }),
  });
  const legacy = await open(false);
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('x-pod-audience'), null);
  const current = await open(true), receipt = current.headers.get('x-pod-audience');
  assert.equal(current.status, 200);
  assert.ok(receipt);
  const result = await current.json();
  assert.deepEqual(result, await legacy.json());
  assert.equal(result.data.entry.id, planId);
  assert.ok(!JSON.stringify(result).includes(f.alice));
  assert.doesNotMatch(JSON.stringify(result), /identityId|membershipRevision|ownerId|audience/);
  const events = '/api/competitions/pods/' + f.pod + '/conversation/events';
  await checkRemotePodSnapshot(f, events, { targetAccountId: f.bob, audience: [receipt],
    watchPlan: { id: planId, revision: result.data.planRevision } }, { type: 'ready' }, async () => {
    await new MeetupInvitationBlocks(f.accountHistory.store).block(f.alice, f.bob, 'Player');
    return update('list');
  }, { podAudienceReceiptKey });
  await deniedPodReceipt(await podReceiptWorker(f, podAudienceReceiptKey), events, f.bob, [receipt]);
  assert.equal((await update('open', { noticeId: notice.id })).status, 404);
});

async function checkRemotePodSnapshot(f, path, input, expected, revoke, { beforeOpen, afterReady, podAudienceReceiptKey } = {}) {
  // The local REST fixture is shared, but neither store identity nor the
  // process-local membership watchers are shared between the servers.
  const store = competitionStoreForEnvironment(f.ledger, 'staging');
  const accounts = accountHistoryStoreForEnvironment(f.ledger, 'staging');
  const registry = new PodGroupRegistry({ store });
  const competitions = new Competitions({ store, podOwnershipEnabled: true, podContentEraser: registry });
  const setups = new TrackerSetupStore({ store: accounts, authorize: () => false });
  const interval = 75, read = store.read;
  let checks = 0, scopeReads = 0;
  store.read = key => {
    if (key === 'competitions/pods/' + f.pod + '.json') scopeReads++;
    return read(key);
  };
  const observer = await f.open({
    ...(podAudienceReceiptKey ? { podAudienceReceiptKey } : {}),
    appEnv: 'test', podFeedEnabled: true, podReportRecheckMs: interval, podFeedRecheckMs: interval, podLiveRecheckMs: interval,
    accountHistory: new AccountHistory({ store: accounts }), competitionStore: store, competitions, competitionEraser: competitions,
    podContentPrivacy: { registry, setups },
    accountVerifier: { async verify(token) { assert.equal(token, 'bob'); checks++; return { providerSubject: token }; } },
  });
  const controller = new AbortController();
  try {
    await beforeOpen?.(observer);
    const response = await fetch(observer.origin + path, {
      method: 'POST', headers: { authorization: 'Bearer bob', accept: 'text/event-stream', 'content-type': 'application/json',
        ...(podAudienceReceiptKey ? { 'x-pod-audience': '1' } : {}) },
      body: JSON.stringify(input), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'text/event-stream');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function frame() {
      while (!buffer.includes('\n\n')) {
        const { done, value } = await reader.read();
        assert.equal(done, false, 'stream ended before the expected frame');
        buffer += value;
      }
      const end = buffer.indexOf('\n\n'), data = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      assert.ok(data.startsWith('data: '));
      return JSON.parse(data.slice(6));
    }
    assert.deepEqual(await frame(), expected);
    await afterReady?.(observer);
    if (!revoke) {
      const initial = [checks, scopeReads];
      await new Promise(resolve => setTimeout(resolve, interval * 4));
      assert.deepEqual([checks, scopeReads], initial, 'empty feed should not poll');
      return;
    }
    // Starting a second tick requires the first unchanged read to succeed.
    const initialReads = scopeReads, targetChecks = checks + 2, deadline = Date.now() + 5000;
    while (checks < targetChecks && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(checks >= targetChecks && scopeReads > initialReads, 'unchanged snapshot must survive an authenticated recheck');
    assert.equal((await revoke()).status, 200);
    assert.deepEqual(await frame(), { type: 'closed' });
    assert.equal(buffer, '');
    assert.equal((await reader.read()).done, true);
    const final = [checks, scopeReads];
    await new Promise(resolve => setTimeout(resolve, interval * 3));
    assert.deepEqual([checks, scopeReads], final);
  } finally { controller.abort(); }
}

test('banning a Pod member retires their feed and Discussions and a lift needs a fresh invitation', { timeout: 60000 }, async t => {
  const f = await fixture(t), app = await f.open({ podFeedEnabled: true });
  const path = '/api/competitions/pod/' + f.pod, personal = '/api/community/feed';
  const discussion = '/api/competitions/pods/' + f.pod + '/discussions';
  const post = (url, token, input) => app(url, { method: 'POST', token, input });
  const bob = (await app(path, { token: 'bob' })).data;
  const access = action => post(path + '/members', 'alice', { action, targetId: bob.me, enabled: true });
  const invite = async () => (await post(path + '/invites', 'alice', {})).data.token;
  const join = token => post('/api/competitions/join', 'bob', { token, displayName: 'Bob' });
  assert.equal((await access('moderator')).status, 200);
  const original = await post(conversation(f.pod, 'entries'), 'bob', message(f.bob, 'Kept contribution'));
  assert.equal(original.status, 201);
  const controller = new AbortController();
  try {
    const readers = await Promise.all([personal, discussion + '/events'].map(async url => {
      const response = await fetch(app.origin + url, {
        method: 'POST', headers: { authorization: 'Bearer bob', accept: 'text/event-stream', 'content-type': 'application/json' },
        body: JSON.stringify({ targetAccountId: f.bob }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
      });
      assert.equal(response.status, 200);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      const first = await reader.read();
      assert.match(first.value, url === personal ? /Kept contribution/ : /"ready"/);
      return reader;
    }));
    assert.equal((await access('ban')).status, 200);
    for (const reader of readers) {
      const closed = await reader.read();
      assert.deepEqual(JSON.parse(closed.value.trim().slice(6)), { type: 'closed' });
    }
  } finally { controller.abort(); }
  assert.equal((await post(discussion + '/open', 'bob', {})).status, 403);
  assert.deepEqual((await post(personal, 'bob', {})).data.data.entries, []);
  assert.match(JSON.stringify((await post(personal, 'alice', {})).data), /Kept contribution/);
  const during = await invite();
  assert.equal((await join(during)).status, 403);
  assert.equal((await access('unban')).status, 200);
  assert.equal((await join(during)).status, 403);
  const restored = await join(await invite());
  assert.equal(restored.status, 200);
  assert.equal(restored.data.me, bob.me);
  assert.equal(restored.data.moderator, undefined);
});

test('new Pod members see only roots since admission across saved links, replies, feeds and rejoin', { timeout: 90000 }, async t => {
  const f = await fixture(t), app = await f.open({ podFeedEnabled: true });
  const pod = '/api/competitions/pod/' + f.pod, base = '/api/competitions/pods/' + f.pod + '/';
  const post = (token, url, input = {}) => app(url, { token, method: 'POST', input });
  const setting = (policy, token = 'alice') => post(token, pod + '/members', { action: 'history', historyPolicy: policy });
  const join = async () => {
    const invite = await post('alice', pod + '/invites');
    const response = await post('carol', '/api/competitions/join', { token: invite.data.token, displayName: 'Carol' });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    return response.data;
  };
  const carol = await f.accountHistory.ensureAccount('carol');
  const create = async (text, path = 'feed/posts') => {
    const response = await post('alice', base + path, { targetAccountId: f.alice, createRequestId: randomUUID(), content: { text } });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data.data.entry.id;
  };
  const thread = id => 'feed/posts/' + id + '/comments';
  const old = await create('BEFORE_ADMISSION');
  assert.equal((await setting('since-joining', 'bob')).status, 403);
  assert.equal((await setting('since-joining')).data.historyPolicy, 'since-joining');
  assert.equal((await join()).historyRestricted, true);
  const fresh = await create('CURRENT_DISCUSSION');
  await create('OLD_THREAD_REPLY', thread(old));
  await create('CURRENT_REPLY', thread(fresh));
  assert.equal((await setting('full')).data.historyPolicy, 'full');
  const restarted = await f.open({ podFeedEnabled: true });
  for (const url of [base + 'discussions/open', base + 'feed/open', '/api/community/feed']) {
    const response = await restarted(url, { token: 'carol', method: 'POST', input: {} });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.match(JSON.stringify(response.data), /CURRENT_DISCUSSION/);
    assert.doesNotMatch(JSON.stringify(response.data), /BEFORE_ADMISSION|OLD_THREAD_REPLY/);
  }
  const replies = id => post('carol', base + thread(id) + '/history', { targetAccountId: carol });
  assert.equal((await replies(old)).status, 404);
  assert.match(JSON.stringify((await replies(fresh)).data), /CURRENT_REPLY/);
  assert.match(JSON.stringify((await post('bob', base + 'discussions/open')).data), /BEFORE_ADMISSION/);
  assert.equal((await post('carol', pod + '/members', { action: 'leave' })).status, 200);
  assert.equal((await join()).historyRestricted, false);
  assert.match(JSON.stringify((await replies(old)).data), /OLD_THREAD_REPLY/);
});

test('local Community pause and resume retains restricted history, block records and membership', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const pod = '/api/competitions/pod/' + f.pod, base = '/api/competitions/pods/' + f.pod + '/';
  const post = (server, path, input = {}, token = 'alice') => server(path, { token, method: 'POST', input });
  const on = await f.open({ podFeedEnabled: true });
  const publish = text => post(on, base + 'conversation/entries', message(f.alice, text));
  assert.equal((await publish('BEFORE_PAUSE_OLD')).status, 201);
  assert.equal((await post(on, pod + '/members', { action: 'history', historyPolicy: 'since-joining' })).status, 200);
  const carol = await f.accountHistory.ensureAccount('carol');
  await f.joinMember(carol, 'Carol');
  assert.equal((await publish('BEFORE_PAUSE_VISIBLE')).status, 201);
  const blocks = new MeetupInvitationBlocks(f.accountHistory.store);
  await blocks.block(f.bob, f.alice, 'Alice');
  await blocks.unblock(f.bob, (await blocks.list(f.bob))[0].id);
  await blocks.block(f.alice, f.bob, 'Bob');
  const paused = await f.open({ podConversationEnabled: false, podFeedEnabled: false, communityUpdatesEnabled: false });
  for (const path of ['discussions/open', 'feed/open', 'conversation/open', '/api/community/feed']) {
    const denied = await post(paused, path.startsWith('/') ? path : base + path, {}, 'carol');
    assert.ok([403, 404].includes(denied.status), JSON.stringify(denied));
    assert.doesNotMatch(JSON.stringify(denied), /BEFORE_PAUSE/);
  }
  const membership = await paused(pod, { token: 'carol' });
  assert.equal(membership.status, 200);
  assert.equal(membership.data.historyRestricted, true);
  const resumed = await f.open({ podFeedEnabled: true });
  const read = token => post(resumed, base + 'discussions/open', {}, token);
  const result = await read('carol');
  assert.equal(result.status, 200);
  assert.match(JSON.stringify(result.data), /BEFORE_PAUSE_VISIBLE/);
  assert.doesNotMatch(JSON.stringify(result.data), /BEFORE_PAUSE_OLD/);
  assert.deepEqual((await read('bob')).data.data.entries, []);
  assert.match(JSON.stringify((await read('alice')).data), /BEFORE_PAUSE_OLD/);
});

test('mounted Pod visibility notices belong to the affected member and stale acknowledgements cannot clear newer changes', async t => {
  const f = await fixture(t), app = await f.open();
  await f.joinMember(await f.accountHistory.ensureAccount('carol'), 'Carol');
  const path = '/api/competitions/pod/' + f.pod;
  const change = (token, input) => app(path + '/members', { token, method: 'POST', input });
  const acknowledge = (version, token = 'bob') => change(token, { action: 'ackVisibility', version });
  const detail = async token => {
    const result = await app(path, { token });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.ok(!JSON.stringify(result.data.members).includes('visibilityNotice'));
    return result.data;
  };
  const mine = async token => {
    const result = await app('/api/competitions/mine', { token });
    assert.equal(result.status, 200);
    return result.data.pods.find(row => row.id === f.pod);
  };
  const set = async visibility => {
    const result = await change('alice', { action: 'visibility', visibility });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.visibilityNotice, undefined);
    return { visibility, version: result.data.version };
  };
  assert.equal((await detail('bob')).visibilityNotice, undefined);
  const first = await set('public');
  assert.equal((await mine('alice')).visibilityNotice, undefined);
  assert.deepEqual((await mine('bob')).visibilityNotice, first);
  assert.deepEqual((await detail('bob')).visibilityNotice, first);
  assert.equal(await mine('outsider'), undefined);
  for (const denied of [await app(path, { token: 'outsider' }), await acknowledge(first.version, 'outsider')]) {
    assert.equal(denied.status, 403);
    assert.ok(!JSON.stringify(denied.data).includes('visibilityNotice'));
  }

  const latest = await set('hidden');
  assert.equal((await acknowledge(first.version)).status, 409);
  assert.deepEqual((await detail('bob')).visibilityNotice, latest);
  assert.deepEqual((await mine('bob')).visibilityNotice, latest);
  const saved = await acknowledge(latest.version);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.visibilityNotice, undefined);
  assert.equal((await acknowledge(latest.version)).status, 200);
  assert.equal((await detail('bob')).visibilityNotice, undefined);
  assert.equal((await mine('bob')).visibilityNotice, undefined);
  assert.deepEqual((await detail('carol')).visibilityNotice, latest);
  assert.deepEqual((await mine('carol')).visibilityNotice, latest);
  assert.equal((await change('carol', { action: 'leave' })).status, 200);
  assert.equal((await acknowledge(latest.version, 'carol')).status, 403);
  assert.equal(await mine('carol'), undefined);
});

test('live author receipts follow streamed messages through a worker change', { timeout: 30000 }, async t => {
  const f = await fixture(t), podAudienceReceiptKey = randomBytes(32);
  const publisher = await f.open({ podFeedEnabled: true, podAudienceReceiptKey });
  const path = conversation(f.pod, 'events');
  const response = await fetch(publisher.origin + path, {
    method: 'POST', headers: { ...audienceHeaders, accept: 'text/event-stream' },
    body: JSON.stringify({ targetAccountId: f.bob }), signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  async function frame() {
    while (!buffer.includes('\n\n')) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      buffer += value;
    }
    const stop = buffer.indexOf('\n\n'), next = JSON.parse(buffer.slice(5, stop));
    buffer = buffer.slice(stop + 2);
    return next;
  }
  let token;
  try {
    assert.deepEqual(await frame(), { type: 'ready' });
    const sent = await publisher(conversation(f.pod, 'entries'), {
      method: 'POST', input: message(f.alice, 'Live before reconnect'),
    });
    assert.equal(sent.status, 201);
    const row = await frame();
    assert.equal(row.type, 'entry');
    assert.equal(row.entry.id, sent.data.data.entry.id);
    assert.match(row.audience, /^[A-Za-z0-9_-]+$/);
    token = row.audience;
  } finally { await reader.cancel(); }
  await new MeetupInvitationBlocks(f.accountHistory.store).block(f.alice, f.bob, 'Player');
  await deniedPodReceipt(await podReceiptWorker(f, podAudienceReceiptKey), path, f.bob, [token]);
});
