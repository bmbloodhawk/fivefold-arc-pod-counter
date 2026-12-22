import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { CommunityReplyDelivery } from '../src/community-reply-delivery.js';
import { CommunityInvitationDelivery } from '../src/community-invitation-delivery.js';
import { CommunityMentionDelivery } from '../src/community-mention-delivery.js';
import { CommunityFriendlyChallengeDelivery } from '../src/community-friendly-challenge-delivery.js';
import { CommunityMeetupAnnouncementDelivery } from '../src/community-meetup-announcement-delivery.js';
import { PodGameStorySources } from '../src/pod-game-story.js';

// Test-only native-shape adapter: production MemoryAccountHistoryStore has no
// page method. Each page reads at most the requested physical rows, not a fill.
class MemoryStore extends MemoryAccountHistoryStore {
  pages = [];
  async read(path) { return structuredClone(await super.read(path)); }
  async write(path, value) { return super.write(path, structuredClone(value)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current)); // A conditional adapter can retry callbacks.
    const next = change(current);
    this.values.set(path, structuredClone(next));
    return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.pages.push({ path, limit, cursor, direction });
    let entries;
    if (path.endsWith('/refs.json')) {
      const bucket = this.values.get(path.slice(0, -10) + '.json');
      entries = Object.entries(bucket?.refs || {});
    } else {
      const prefix = path.slice(0, -5) + '/';
      entries = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null)
        .map(([key, value]) => [key.slice(prefix.length, -5), value]);
    }
    const sign = direction === 'asc' ? 1 : -1;
    const rows = entries.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })),
      nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const meetup = (title = 'Friday Commander') => ({ title, startsAt: 1_900_000_000_000,
  timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled' });
const input = (podId, request = 'create_0001', text = 'Hello Pod') => ({ podId, kind: 'message', createRequestId: request, content: { text } });
const keys = ['actions', 'author', 'content', 'createdAt', 'id', 'isMine', 'kind', 'revision', 'updatedAt'];
const unavailable = error => error?.status === 503 && error.code === 'GROUP_SERVICE_UNAVAILABLE'
  && !String(error.message).includes('PRIVATE');
const denied = error => error?.status === 403 && error.code === 'COMPETITION_ACCESS';
const changed = error => error?.status === 409 && error.code === 'ACCOUNT_TARGET_CHANGED';
const privateFree = value => assert.ok(!JSON.stringify(value).includes('PRIVATE'));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
test('private reports resolve current canonical sources and remain with the Pod after members leave', async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob', 'reported_message_1', 'PRIVATE original text')).data.entry;
  const input = { podId, id: message.id, observedRevision: 1, reason: 'harassment', requestId: 'report_message_1' };
  const report = (await f.service.submitReport('carol', f.accounts.carol, input)).data.report;
  assert.deepEqual(Object.keys(report).sort(), ['id', 'state']);
  assert.deepEqual((await f.service.submitReport('carol', f.accounts.carol, input)).data.report, report);
  await assert.rejects(f.service.submitReport('carol', f.accounts.carol, { ...input, reason: 'spam' }), { status: 409 });
  await assert.rejects(f.service.reviewReports('bob', f.accounts.bob, { podId }), denied);
  await assert.rejects(f.service.submitReport('stranger', f.accounts.stranger, input), denied);
  await f.service.reviseOwnById('bob', f.accounts.bob, { podId, id: message.id, requestId: 'revision_message_2',
    expectedRevision: 1, content: { text: 'Current canonical text' } });
  await f.leave('bob');
  await f.leave('carol');
  await assert.rejects(f.service.submitReport('carol', f.accounts.carol, input), denied);
  const listed = (await f.service.reviewReports('alice', f.accounts.alice, { podId })).data.reports;
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, report.id);
  assert.equal(JSON.stringify(listed).includes(f.accounts.carol), false);
  assert.equal(JSON.stringify(listed).includes('Current canonical text'), false);
  const opened = (await f.service.openReport('alice', f.accounts.alice, { podId, reportId: report.id })).data.report;
  assert.deepEqual(opened.source, { state: 'changed', revision: 2, text: 'Current canonical text' });
  await assert.rejects(f.service.decideReport('alice', f.accounts.alice, { podId, reportId: report.id, decision: 'remove', expectedRevision: 1 }),
    { code: 'GROUP_CONTENT_CONFLICT' });
  const removed = (await f.service.decideReport('alice', f.accounts.alice, { podId, reportId: report.id, decision: 'remove', expectedRevision: 2 })).data.report;
  assert.equal(removed.state, 'removed');
  assert.deepEqual(removed.source, { state: 'removed' });
  assert.equal(await f.registry.resolvePublished(podId, message.id), null);
  assert.deepEqual((await f.service.decideReport('alice', f.accounts.alice, { podId, reportId: report.id, decision: 'remove', expectedRevision: 2 })).data.report, removed);
  privateFree([...f.store.values].filter(([path]) => path.startsWith('pod-group-reports-v1/')));
});

test('private reports distinguish replies and meetups, hide logistics, and follow account and Pod erasure', async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  const reply = (await f.service.createFeed('bob', f.accounts.bob, { podId, parentId: message.id, kind: 'comment',
    createRequestId: 'reported_reply_1', content: { text: 'Canonical reply' } })).data.entry;
  const meetupEntry = (await f.service.create('bob', f.accounts.bob, { podId, kind: 'meetup', createRequestId: 'reported_meetup_1',
    content: { ...meetup(), place: { kind: 'private-area', label: 'PRIVATE meet location' } } })).data.entry;
  const submit = async (entry, parentId) => (await f.service.submitReport('carol', f.accounts.carol, { podId, id: entry.id,
    requestId: 'report_' + entry.kind, reason: 'other', observedRevision: 1, ...(parentId ? { parentId } : {}) })).data.report;
  await assert.rejects(submit(reply, meetupEntry.id), { status: 404 });
  const replyReport = await submit(reply, message.id), meetupReport = await submit(meetupEntry);
  const open = async report => (await f.service.openReport('alice', f.accounts.alice, { podId, reportId: report.id })).data.report;
  assert.deepEqual((await open(replyReport)).source, { state: 'current', revision: 1, text: 'Canonical reply' });
  assert.deepEqual((await open(meetupReport)).source, { state: 'current', revision: 1, text: meetupEntry.content.title });
  const dismissed = (await f.service.decideReport('alice', f.accounts.alice, { podId, reportId: replyReport.id, decision: 'dismiss' })).data.report;
  assert.equal(dismissed.state, 'dismissed');
  assert.ok(await f.registry.resolvePublished(podId, reply.id, message.id));
  await f.service.remove('bob', f.accounts.bob, { podId, id: meetupEntry.id });
  assert.deepEqual((await open(meetupReport)).source, { state: 'removed' });
  privateFree([...f.store.values].filter(([path]) => path.startsWith('pod-group-reports-v1/')));
  while (!(await f.registry.eraseAuthor(f.accounts.carol, { limit: 20 })).erased) { /* drain bounded work */ }
  await assert.rejects(open(replyReport), { status: 404 });
  assert.equal((await f.service.reviewReports('alice', f.accounts.alice, { podId })).data.reports.length, 0);
  const independentlyOwned = (await f.service.submitReport('bob', f.accounts.bob, { podId, id: message.id,
    requestId: 'pod_cleanup_report', reason: 'spam', observedRevision: 1 })).data.report;
  assert.equal((await open(independentlyOwned)).state, 'open');
  while (!(await f.registry.erasePod(podId, { limit: 20 })).erased) { /* drain bounded work */ }
  const physical = [...f.store.values].filter(([path]) => path.startsWith('pod-group-reports-v1/'));
  assert.equal(physical.length, 3);
  for (const [, row] of physical) assert.deepEqual(row, { state: 'erased' });
});

test('private report detail drops source bytes after late removal and checks the revision in the removal write', { timeout: 5000 }, async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  const reportId = (await f.service.submitReport('carol', f.accounts.carol, { podId, id: message.id,
    requestId: 'report_concurrent', observedRevision: 1, reason: 'spam' })).data.report.id;
  const heldWrite = holdOnce(f.registry, 'removePublished');
  const action = f.service.decideReport('alice', f.accounts.alice, { podId, reportId, decision: 'remove', expectedRevision: 1 });
  const rejected = assert.rejects(action, { code: 'GROUP_CONTENT_CONFLICT' });
  await heldWrite.entered;
  try {
    await f.service.reviseOwnById('bob', f.accounts.bob, { podId, id: message.id, requestId: 'after_review_edit',
      expectedRevision: 1, content: { text: 'Updated after the admin opened the report' } });
  } finally { heldWrite.release(); }
  await rejected;
  assert.equal((await f.registry.resolvePublished(podId, message.id)).entry.revision, 2);
  assert.equal((await f.service.openReport('alice', f.accounts.alice, { podId, reportId })).data.report.state, 'open');
  const heldRead = holdOnce(f.registry, 'reportSource', () => true, true);
  const detail = f.service.openReport('alice', f.accounts.alice, { podId, reportId });
  await heldRead.entered;
  try { await f.service.remove('bob', f.accounts.bob, { podId, id: message.id }); }
  finally { heldRead.release(); }
  assert.deepEqual((await detail).data.report.source, { state: 'removed' });
});

test('private report removal resumes with its reviewed revision after canonical deletion and a lost acknowledgement', async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  const reportId = (await f.service.submitReport('carol', f.accounts.carol, { podId, id: message.id,
    requestId: 'report_removal_recovery', observedRevision: 1, reason: 'spam' })).data.report.id;
  await f.service.reviseOwnById('bob', f.accounts.bob, { podId, id: message.id, requestId: 'edited_before_review',
    expectedRevision: 1, content: { text: 'Second revision' } });
  const original = f.registry.transitionReport.bind(f.registry);
  f.registry.transitionReport = async (...args) => {
    if (args[3] === 'removed') throw new Error('Lost removal decision ACK');
    return original(...args);
  };
  const request = { podId, reportId, decision: 'remove', expectedRevision: 2 };
  await assert.rejects(f.service.decideReport('alice', f.accounts.alice, request), { status: 503 });
  f.registry.transitionReport = original;
  const { report } = (await f.service.openReport('alice', f.accounts.alice, { podId, reportId })).data;
  assert.equal(report.pendingRevision, 2);
  assert.deepEqual(report.source, { state: 'removed' });
  assert.equal((await f.service.decideReport('alice', f.accounts.alice, request)).data.report.state, 'removed');
});

test('private report queue rechecks administrator access after the last report read', { timeout: 5000 }, async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  await f.service.submitReport('bob', f.accounts.bob, { podId, id: message.id,
    requestId: 'report_pending_queue', observedRevision: 1, reason: 'privacy' });
  await removalAdmin(f);
  const held = holdOnce(f.registry, 'finalizeReportPage', () => true, true);
  const checking = f.service.reviewReports('carol', f.accounts.carol, { podId });
  const rejected = assert.rejects(checking, denied);
  await held.entered;
  try { await removalAdmin(f, 'carol', false); } finally { held.release(); }
  await rejected;
});

test('private report detail checks its canonical revision after the late account observation', { timeout: 5000 }, async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  const { id: reportId } = (await f.service.submitReport('carol', f.accounts.carol, { podId, id: message.id,
    requestId: 'report_late_revision', observedRevision: 1, reason: 'spam' })).data.report;
  let reportReads = 0;
  const originalRead = f.registry.readReport.bind(f.registry);
  f.registry.readReport = (...args) => { reportReads++; return originalRead(...args); };
  const held = holdOnce(f.accountHistory, 'isAccountAvailable', id => id === f.accounts.alice && reportReads === 2, true);
  const checking = f.service.openReport('alice', f.accounts.alice, { podId, reportId });
  const rejected = assert.rejects(checking, { code: 'GROUP_CONTENT_CONFLICT' });
  await held.entered;
  try {
    await f.service.reviseOwnById('bob', f.accounts.bob, { podId, id: message.id,
      requestId: 'report_late_edit', expectedRevision: 1, content: { text: 'Current source after edit' } });
  } finally { held.release(); }
  await rejected;
  const refreshed = (await f.service.openReport('alice', f.accounts.alice, { podId, reportId })).data.report;
  assert.deepEqual(refreshed.source, { state: 'changed', revision: 2, text: 'Current source after edit' });
});
function holdOnce(object, method, matches = () => true, after = false) {
  const original = object[method].bind(object), entered = deferred(), released = deferred(); let held = false;
  object[method] = async (...args) => {
    if (held || !matches(...args)) return original(...args);
    held = true;
    const result = after ? await original(...args) : undefined;
    entered.resolve(); await released.promise;
    return after ? result : original(...args);
  };
  return { entered: entered.promise, release: () => released.resolve(), restore: () => { object[method] = original; } };
}
async function fixture({ podOwnershipEnabled = false } = {}) {
  const { PodGroupService } = await import('../src/pod-group-service.js');
  const store = new MemoryStore(); let accountSequence = 0, competitionSequence = 0, time = 1000;
  const accountHistory = new AccountHistory({ store, createId: () => `account${++accountSequence}` });
  const accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'stranger']) accounts[subject] = await accountHistory.ensureAccount(subject);
  const competitions = new Competitions({ store, podOwnershipEnabled, now: () => time, createId: () => `group${++competitionSequence}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'Friday Pod', displayName: 'Alice' });
  const invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  await competitions.joinPod(accounts.bob, invite.token, { displayName: 'Bob' });
  await competitions.joinPod(accounts.carol, invite.token, { displayName: 'Carol' });
  const registry = new PodGroupRegistry({ store, now: () => time });
  const point = new PodGroupStore({ store, now: () => time });
  const service = new PodGroupService({ accountHistory, competitions, registry });
  const scope = (subject, request = 'create_0001', kind = 'message', podId = pod.id) => ({ podId,
    ownerId: accounts[subject], createRequestId: request, kind });
  return { store, accountHistory, accounts, competitions, pod, invite, registry, point, service, scope,
    tick: () => ++time,
    create: (subject, request = 'create_0001', text = 'Hello Pod') => service.create(subject, accounts[subject], input(pod.id, request, text)),
    history: (subject = 'alice', options = {}) => service.history(subject, accounts[subject], { podId: pod.id, ...options }),
    leave: subject => competitions.podMemberAction(accounts[subject], pod.id, { action: 'leave' }) };
}

async function selectedReplyFixture(count = 25) {
  const f = await fixture();
  const post = (await f.service.createFeed('alice', f.accounts.alice, { podId: f.pod.id, kind: 'post', createRequestId: 'selected_root_post', content: { text: 'Canonical parent' } })).data.entry;
  const replies = [];
  for (let n = 0; n < count; n++) {
    f.tick(); replies.push((await f.service.createFeed('bob', f.accounts.bob, { podId: f.pod.id, parentId: post.id,
      kind: 'comment', createRequestId: 'selected_reply_' + n, content: { text: 'Canonical reply ' + n } })).data.entry);
  }
  return { ...f, post, replies, selected: index => ({ podId: f.pod.id, parentId: post.id, replyId: replies[index].id }) };
}

for (const loss of ['account', 'membership']) test(`Game story held source resolution cannot publish after ${loss} incarnation changes`, async () => {
  const f = await fixture(), { PodGroupService } = await import('../src/pod-group-service.js');
  await f.accountHistory.store.update(`account-history/verified-progress/${f.accounts.bob}.json`, () => ({ games: { owned: { gameId: 'game_owned', completionVerified: true, tableSize: 4, won: true, completedAt: 1000 } } }));
  const service = new PodGroupService({ accountHistory: f.accountHistory, competitions: f.competitions, registry: f.registry, gameStories: new PodGameStorySources({ accountHistory: f.accountHistory }) });
  const hold = holdOnce(f.accountHistory, 'ownedVerifiedGame'), input = { podId: f.pod.id, kind: 'post', createRequestId: 'held_story_source', content: { text: 'Owned commentary' }, story: { gameId: 'game_owned', fields: ['tableSize'] } };
  const pending = service.createFeed('bob', f.accounts.bob, input), denied = assert.rejects(pending, { code: loss === 'account' ? 'ACCOUNT_TARGET_CHANGED' : 'COMPETITION_ACCESS' }); await hold.entered;
  try { if (loss === 'account') { await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); }
    else { await f.competitions.podMemberAction(f.accounts.bob, f.pod.id, { action: 'leave' }); await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'Bob again' }); } }
  finally { hold.release(); }
  await denied; assert.deepEqual((await f.service.feed('alice', f.accounts.alice, { podId: f.pod.id })).data.entries, []);
});

async function deliveryFixture() {
  const f = await fixture(), { PodGroupService } = await import('../src/pod-group-service.js');
  const inbox = new CommunityInboxStore({ store: f.store, now: () => 1000 });
  const delivery = new CommunityReplyDelivery({ invitationBlocks: new MeetupInvitationBlocks(f.accountHistory.store), registry: f.registry, inbox, accountHistory: f.accountHistory, competitions: f.competitions, now: () => 1000 });
  const service = new PodGroupService({ accountHistory: f.accountHistory, competitions: f.competitions, registry: f.registry, replyDelivery: delivery });
  const parent = (await service.createFeed('alice', f.accounts.alice, { podId: f.pod.id, kind: 'post', createRequestId: 'delivery_parent_01', content: { text: 'Parent' } })).data.entry;
  const submit = (request = 'delivery_reply_01', who = 'bob') => service.createFeed(who, f.accounts[who], { podId: f.pod.id, kind: 'comment', parentId: parent.id, createRequestId: request, content: { text: 'Actual reply' } });
  // Tests inspecting delivery outcomes must wait for the actual attempt, even
  // when a deliberately failed attempt leaves the job for a later sweep.
  const attempts = [], resume = delivery.resume.bind(delivery);
  delivery.resume = id => { const pending = resume(id); attempts.push(pending); return pending; };
  const settle = () => Promise.allSettled(attempts);
  const reply = async (...args) => { const saved = await submit(...args); await settle(); return saved; };
  return { ...f, inbox, delivery, service, parent, reply, submit, settle, attempts };
}

for (const phase of ['prepareReplyDelivery', 'publish']) {
  test(`quiet delivery concurrent exact replay recovers a retired job at ${phase}`, async () => {
    const f = await deliveryFixture(), hold = holdOnce(f.registry, phase, value => value.kind === 'comment', phase === 'prepareReplyDelivery');
    const first = f.reply(); await hold.entered;
    let winner;
    try {
      winner = await f.reply(); const saved = (await f.inbox.list(f.accounts.alice)).items[0];
      assert.ok(saved); await f.inbox.markRead(f.accounts.alice, saved.id);
    } finally { hold.release(); }
    assert.deepEqual(await first, winner);
    const rows = (await f.inbox.list(f.accounts.alice)).items; assert.equal(rows.length, 1); assert.equal(rows[0].read, true);
    assert.ok([...f.store.values].filter(([path]) => path.includes('community-reply-work-v1/jobs/')).every(([, job]) => job.state === 'closed'));
  });
}

test('quiet delivery shares one stalled attempt across publishers and retries, then yields to recovery', { timeout: 5000 }, async () => {
  const f = await deliveryFixture(), publish = holdOnce(f.registry, 'publish', value => value.kind === 'comment');
  let alerts = 0;
  f.inbox.alertReply = () => { alerts++; };
  const first = f.submit();
  await publish.entered;
  const sending = holdOnce(f.inbox, 'materializeDelivery'), second = f.submit();
  await sending.entered;
  let results;
  try {
    assert.deepEqual(await f.delivery.sweep(), { visited: 1 });
    assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
    publish.release();
    results = await Promise.all([first, second]);
    assert.deepEqual(await f.submit(), results[0]);
    assert.equal(f.attempts.length, 1);
    assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
    assert.deepEqual(await f.delivery.sweep(), { visited: 1 });
    assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
  } finally {
    publish.release(); sending.release(); await f.settle();
  }
  assert.deepEqual(results[0], results[1]);
  assert.equal(alerts, 1);
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items.map(item => item.replyId), [results[0].data.entry.id]);
});

test('a late sender cannot revoke an Update already delivered and read before a block', { timeout: 5000 }, async () => {
  const f = await deliveryFixture(), held = holdOnce(f.inbox, 'materializeDelivery');
  const saved = await f.submit();
  await held.entered;
  let notice;
  try {
    await f.delivery.sweep();
    await f.delivery.sweep();
    [notice] = (await f.inbox.list(f.accounts.alice)).items;
    assert.equal(notice.replyId, saved.data.entry.id);
    await f.inbox.markRead(f.accounts.alice, notice.id);
    await f.delivery.blocks.block(f.accounts.alice, f.accounts.bob, 'Player');
  } finally { held.release(); await f.settle(); }
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, [{ ...notice, read: true }]);
  // Explicit source erasure must still be able to remove the completed notice.
  const source = await f.registry.inspectReplyDelivery(f.pod.id, saved.data.entry.id, f.parent.id);
  await f.point.erase(source.scope);
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
});

test('a delayed successful completion cannot overwrite interrupted cancellation or start an alert', { timeout: 5000 }, async () => {
  const f = await deliveryFixture(), update = f.store.update.bind(f.store);
  const closing = deferred(), release = deferred();
  let alerts = 0, jobPath;
  f.inbox.alertReply = () => { alerts++; };
  f.store.update = async (path, change) => {
    if (!jobPath && path.includes('community-reply-work-v1/jobs/') && change(structuredClone(f.store.values.get(path) ?? null)).state === 'closed') {
      jobPath = path; closing.resolve(); await release.promise;
    }
    return update(path, change);
  };
  await f.submit();
  await closing.promise;
  const cancel = f.inbox.cancelDeliveryByKey.bind(f.inbox);
  try {
    await f.delivery.blocks.block(f.accounts.alice, f.accounts.bob, 'Player');
    f.inbox.cancelDeliveryByKey = async () => { throw new Error('Interrupted cancellation'); };
    await f.delivery.sweep();
    await f.delivery.sweep();
    assert.equal(f.store.values.get(jobPath).state, 'closing');
  } finally { f.inbox.cancelDeliveryByKey = cancel; release.resolve(); await f.settle(); }
  assert.equal(f.store.values.get(jobPath).state, 'closing');
  assert.equal(alerts, 0);
  await f.delivery.sweep();
  assert.equal(f.store.values.get(jobPath).state, 'closed');
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
});

for (const change of ['remove', 'mute', 'depart', 'block']) {
  test(`reply stays saved while a later ${change} stops its pending Update`, { timeout: 5000 }, async () => {
    const f = await deliveryFixture(), held = holdOnce(f.inbox, 'materializeDelivery');
    const pending = f.submit();
    await held.entered;
    try {
      const { data: { entry } } = await pending;
      const current = await f.registry.inspectReplyDelivery(f.pod.id, entry.id, f.parent.id);
      assert.equal(current.state, 'published');
      assert.equal(current.decision.decision, 'owed');
      assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
      if (change === 'remove') await f.service.removeFeed('bob', f.accounts.bob, { podId: f.pod.id, parentId: f.parent.id, id: entry.id });
      if (change === 'mute') await f.inbox.setPreferences(f.accounts.alice, { podId: f.pod.id, muted: true });
      if (change === 'depart') await f.leave('alice');
      if (change === 'block') await f.delivery.blocks.block(f.accounts.alice, f.accounts.bob, 'Player');
    } finally { held.release(); await f.settle(); }
    await f.delivery.sweep();
    assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
    assert.ok([...f.store.values].filter(([path]) => path.includes('community-reply-work-v1/jobs/')).every(([, job]) => job.state === 'closed'));
  });
}

test('quiet delivery still checks the canonical job on a mismatched page while the original send is active', { timeout: 5000 }, async () => {
  const f = await deliveryFixture(), hold = holdOnce(f.inbox, 'materializeDelivery');
  const pending = f.submit();
  await hold.entered;
  const page = f.store.page.bind(f.store);
  f.store.page = async (path, options) => {
    const result = await page(path, options);
    if (path === 'community-reply-work-v1/jobs.json') {
      result.items[0].value = { ...result.items[0].value, reservationDigest: '0'.repeat(64) };
    }
    return result;
  };
  try {
    assert.deepEqual(await f.delivery.sweep(), { visited: 1 });
    assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
  } finally { hold.release(); await pending; await f.settle(); }
  assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
});

test('quiet delivery reads the parent once before preferences and again before visibility', async () => {
  const f = await deliveryFixture(), resolve = f.registry.resolvePublished.bind(f.registry);
  const preferences = f.inbox.preferences.bind(f.inbox), visible = f.inbox.makeDeliveryVisible.bind(f.inbox);
  const observed = [];
  f.registry.resolvePublished = async (...args) => {
    if (args[1] === f.parent.id) observed.push('parent');
    return resolve(...args);
  };
  f.inbox.preferences = async (...args) => { observed.push('preferences'); return preferences(...args); };
  f.inbox.makeDeliveryVisible = async (...args) => { observed.push('visible'); return visible(...args); };
  const saved = await f.reply();
  assert.deepEqual(observed.slice(0, 2), ['parent', 'preferences']);
  assert.ok(observed.slice(2, observed.indexOf('visible')).includes('parent'));
  assert.ok(observed.indexOf('visible') > 1 && observed.slice(observed.indexOf('visible') + 1).includes('parent'));
  assert.equal((await f.inbox.list(f.accounts.alice)).items[0].replyId, saved.data.entry.id);
});

test('quiet delivery suppression avoids the work namespace for self/off/mute/category-off and never catches up', async () => {
  const f = await deliveryFixture();
  await f.reply('delivery_self_01', 'alice');
  await f.inbox.setPreferences(f.accounts.alice, { mode: 'off' }); await f.reply('delivery_off_001');
  await f.inbox.setPreferences(f.accounts.alice, { mode: 'quiet' });
  await f.inbox.setPreferences(f.accounts.alice, { podId: f.pod.id, muted: true }); await f.reply('delivery_muted_01');
  await f.inbox.setPreferences(f.accounts.alice, { podId: f.pod.id, muted: false });
  await f.inbox.setPreferences(f.accounts.alice, { ownPostReplies: false }); await f.reply('delivery_category_01');
  await f.inbox.setPreferences(f.accounts.alice, { ownPostReplies: true });
  for (const id of ['delivery_self_01', 'delivery_off_001', 'delivery_muted_01', 'delivery_category_01']) await f.reply(id, id.includes('self') ? 'alice' : 'bob');
  assert.equal([...f.store.values.keys()].some(path => path.startsWith('community-reply-work-v1/')), false);
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  await f.reply('delivery_allowed_01'); assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
});

test('quiet delivery acknowledges a published reply with durable pending work and recovers independently of list', async () => {
  const f = await deliveryFixture(), original = f.inbox.materializeDelivery.bind(f.inbox); let failed = false;
  f.inbox.materializeDelivery = async (...args) => { if (!failed) { failed = true; throw null; } return original(...args); };
  const saved = await f.reply(); assert.equal(saved.data.entry.content.text, 'Actual reply'); assert.equal(failed, true);
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  const driver = new CommunityReplyDelivery({ invitationBlocks: new MeetupInvitationBlocks(f.accountHistory.store), registry: f.registry, inbox: new CommunityInboxStore({ store: f.store }), accountHistory: f.accountHistory, competitions: f.competitions });
  assert.deepEqual(await driver.sweep(), { visited: 1 });
  const rows = (await f.inbox.list(f.accounts.alice)).items; assert.equal(rows.length, 1); assert.equal(rows[0].replyId, saved.data.entry.id);
});

test('quiet delivery cancels pending work when parent closure is observed after retention failure', async t => {
  const f = await deliveryFixture(), materialize = f.inbox.materializeDelivery.bind(f.inbox);
  f.inbox.materializeDelivery = async () => { throw new Error('Hold pending work'); };
  const saved = await f.reply(), jobPath = [...f.store.values.keys()].find(path => path.includes('community-reply-work-v1/jobs/'));
  assert.ok(jobPath); assert.notEqual(f.store.values.get(jobPath).state, 'closed');
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  f.inbox.materializeDelivery = materialize;
  const authorBucket = [...f.store.values].find(([path, row]) => path.startsWith('pod-group-registry-v1/author_')
    && path.includes('/buckets/') && Object.values(row.refs ?? {}).some(value => value.kind === 'post' && value.ownerId === f.accounts.alice));
  assert.ok(authorBucket);
  const authorHead = authorBucket[0].slice(0, authorBucket[0].indexOf('/buckets/')) + '/head.json';
  assert.equal(f.store.values.get(authorHead).state, 'active');
  const retained = PodGroupStore.prototype.isRetained;
  let observed = false;
  t.after(() => { PodGroupStore.prototype.isRetained = retained; });
  PodGroupStore.prototype.isRetained = async function (value, original) {
    if (!observed && value.kind === 'post' && value.podId === f.pod.id && value.ownerId === f.accounts.alice) {
      observed = true;
      f.store.values.set(authorHead, { schemaVersion: 1, state: 'closed' });
      throw new Error('PRIVATE parent retention I/O failure');
    }
    return retained.call(this, value, original);
  };
  await f.delivery.sweep(); assert.equal(observed, true);
  assert.equal(f.store.values.get(jobPath).state, 'closed'); assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  assert.equal((await f.registry.inspectReplyDelivery(f.pod.id, saved.data.entry.id, f.parent.id)).state, 'published');
});
for (const [owner, other] of [['alice', 'bob'], ['bob', 'alice']]) {
  test('a block by ' + owner + ' stops a pending reply notice and future alerts without hiding the thread', async () => {
    const f = await deliveryFixture(), original = f.inbox.materializeDelivery.bind(f.inbox);
    f.inbox.materializeDelivery = async () => { throw new Error('Delivery interrupted'); };
    const saved = await f.reply();
    await new MeetupInvitationBlocks(f.accountHistory.store).block(f.accounts[owner], f.accounts[other], 'Player');
    f.inbox.materializeDelivery = original;
    await f.delivery.sweep();
    const later = await f.reply('delivery_reply_after_block');
    assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
    for (const result of [saved, later]) {
      assert.equal((await f.registry.resolvePublished(f.pod.id, result.data.entry.id, f.parent.id)).entry.content.text, 'Actual reply');
    }
  });
}

test('the device recheck drops a reply when the sender has since blocked the recipient', async () => {
  const f = await deliveryFixture();
  let recheck;
  f.inbox.notifyDevice = async (owner, id, eligible, observe) => { recheck = observe; };
  await f.reply();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(await recheck());
  await new MeetupInvitationBlocks(f.accountHistory.store).block(f.accounts.bob, f.accounts.alice, 'Alice');
  assert.equal(await recheck(), null);
  assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
});

test('quiet delivery pending work is suppressed by Off and re-enable while the canonical reply remains posted', async () => {
  const f = await deliveryFixture(), original = f.inbox.materializeDelivery.bind(f.inbox); let first = true;
  f.inbox.materializeDelivery = async (...args) => { if (first) { first = false; throw new Error('UNKNOWN'); } return original(...args); };
  const saved = await f.reply(); await f.inbox.setPreferences(f.accounts.alice, { mode: 'off' }); await f.inbox.setPreferences(f.accounts.alice, { mode: 'quiet' });
  await f.delivery.sweep(); assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  assert.equal((await f.registry.resolvePublished(f.pod.id, saved.data.entry.id, f.parent.id)).entry.content.text, 'Actual reply');
});

test('quiet delivery lost visibility ACK still confirms the original source before retirement', async () => {
  const f = await deliveryFixture(), visible = f.inbox.makeDeliveryVisible.bind(f.inbox); let lost = false;
  f.inbox.makeDeliveryVisible = async (...args) => { const value = await visible(...args); if (!lost) { lost = true; throw null; } return value; };
  const saved = await f.reply(); assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
  await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: f.parent.id });
  await f.delivery.sweep(); assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  assert.equal((await f.registry.resolvePublished(f.pod.id, saved.data.entry.id, f.parent.id)).entry.content.text, 'Actual reply');
});

test('quiet delivery lost reservation ACK and removed original parent aborts staged source before expiry', async () => {
  const f = await deliveryFixture(), reserve = f.inbox.reserveDelivery.bind(f.inbox);
  f.inbox.reserveDelivery = async (...args) => { await reserve(...args); throw null; };
  await assert.rejects(f.reply(), { status: 503 });
  await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: f.parent.id });
  await f.delivery.sweep(); const job = [...f.store.values].find(([path]) => path.includes('community-reply-work-v1/jobs/'))[1];
  assert.equal(job.state, 'closed');
  const child = [...f.store.values].find(([path, value]) => path.includes('/bodies/') && value.kind === 'comment')[1]; assert.equal(child.replyDelivery.decision, 'aborted');
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items, []);
  const state = await f.inbox.finalizeExportState(f.accounts.alice, await f.inbox.prepareExportState(f.accounts.alice)); assert.deepEqual(state.deliveryOperations, []);
});

test('idle Updates recovery keeps scanning every source without rewriting unchanged positions', async () => {
  const f = await deliveryFixture();
  const workers = [f.delivery, new CommunityInvitationDelivery(f), new CommunityMentionDelivery(f),
    new CommunityFriendlyChallengeDelivery(f), new CommunityMeetupAnnouncementDelivery(f)];
  const changes = [], update = f.store.update.bind(f.store);
  f.store.update = (path, change) => { changes.push(path); return update(path, change); };
  const pod = 'community-meetup-announcement-v1/pods/' + f.pod.id + '.json';
  f.store.values.set(pod, { state: 'active' });
  const plans = [];
  f.registry.pageMeetupAnnouncements = async (id, after) => {
    plans.push([id, after]); return { planIds: [], nextCursor: null };
  };
  f.store.pages = [];
  for (const worker of workers) { await worker.sweep(); await worker.sweep(); }
  assert.deepEqual(plans, [[f.pod.id, null], [f.pod.id, null]]);
  assert.equal(f.store.pages.length, 10);
  assert.equal(new Set(f.store.pages.map(page => page.path)).size, 5);
  assert.deepEqual(changes, []);
});

test('recovery counts closed replies without fetching their jobs again and still resumes unfinished work', async () => {
  const f = await deliveryFixture(), root = 'community-reply-work-v1/jobs/';
  for (let n = 1; n <= 19; n++) f.store.values.set(root + 'reply_' + n.toString(16).padStart(64, '0') + '.json',
    { schemaVersion: 1, state: 'closed' });
  const materialize = f.inbox.materializeDelivery.bind(f.inbox);
  f.inbox.materializeDelivery = async () => { throw new Error('Interrupted before delivery'); };
  const saved = await f.reply();
  f.inbox.materializeDelivery = materialize;
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = path => { if (path.startsWith(root)) reads.push(path); return read(path); };
  assert.deepEqual(await f.delivery.sweep(), { visited: 20 });
  assert.equal(new Set(reads).size, 1);
  assert.equal((await f.inbox.list(f.accounts.alice)).items[0].replyId, saved.data.entry.id);
  reads.length = 0;
  assert.deepEqual(await f.delivery.sweep(), { visited: 20 });
  assert.deepEqual(reads, []);
  assert.equal((await f.inbox.list(f.accounts.alice)).items.length, 1);
});

test('reply recovery rechecks missing and malformed page values and delivers the unfinished job once', async () => {
  const f = await deliveryFixture(), root = 'community-reply-work-v1/jobs/';
  const materialize = f.inbox.materializeDelivery.bind(f.inbox);
  f.inbox.materializeDelivery = async () => { throw new Error('Interrupted before delivery'); };
  const saved = await f.reply();
  f.inbox.materializeDelivery = materialize;
  const closed = root + 'reply_' + '0'.repeat(64) + '.json';
  f.store.values.set(closed, { schemaVersion: 1, state: 'closed' });
  const read = f.store.read.bind(f.store), reads = [];
  f.store.read = path => { if (path.startsWith(root)) reads.push(path); return read(path); };
  const page = f.store.page.bind(f.store);
  f.store.page = async (path, options) => {
    const result = await page(path, options);
    if (path === 'community-reply-work-v1/jobs.json') {
      delete result.items[0].value;
      result.items[1].value = { state: 'closed' };
    }
    return result;
  };
  assert.deepEqual(await f.delivery.sweep(), { visited: 2 });
  assert.ok(reads.includes(closed));
  assert.deepEqual(await f.delivery.sweep(), { visited: 2 });
  assert.deepEqual((await f.inbox.list(f.accounts.alice)).items.map(item => item.replyId), [saved.data.entry.id]);
});

test('quiet recovery scans remain bounded and a stale worker cannot move the shared checkpoint backwards', async () => {
  const f = await deliveryFixture(), scan = 'community-reply-work-v1/scan.json';
  for (let n = 1; n <= 45; n++) f.store.values.set('community-reply-work-v1/jobs/reply_' + n.toString(16).padStart(64, '0') + '.json', { schemaVersion: 1, state: 'closed' });
  const update = f.store.update.bind(f.store), entered = deferred(), gate = deferred(); let held = false;
  f.store.update = async (path, change) => { if (!held && path === scan) { held = true; entered.resolve(); await gate.promise; } return update(path, change); };
  const first = f.delivery.sweep(); await entered.promise;
  const other = new CommunityReplyDelivery({ invitationBlocks: new MeetupInvitationBlocks(f.accountHistory.store), registry: f.registry, inbox: f.inbox, accountHistory: f.accountHistory, competitions: f.competitions });
  try { await other.sweep(); await other.sweep(); } finally { gate.resolve(); }
  await first; assert.equal(f.store.values.get(scan).after, 'reply_' + (40).toString(16).padStart(64, '0'));
  assert.ok(f.store.pages.filter(page => page.path === 'community-reply-work-v1/jobs.json').every(page => page.limit === 20));
});

test('quiet recovery finds owed work beyond forty closed jobs through fresh bounded workers', async () => {
  const f = await deliveryFixture(), materialize = f.inbox.materializeDelivery.bind(f.inbox); let fail = true;
  f.inbox.materializeDelivery = async (...args) => { if (fail) { fail = false; throw null; } return materialize(...args); };
  const saved = await f.reply();
  for (let n = 1; n <= 41; n++) f.store.values.set('community-reply-work-v1/jobs/reply_' + n.toString(16).padStart(64, '0') + '.json', { schemaVersion: 1, state: 'closed' });
  f.store.pages = [];
  for (let pass = 0; pass < 3; pass++) {
    const driver = new CommunityReplyDelivery({ invitationBlocks: new MeetupInvitationBlocks(f.accountHistory.store), registry: f.registry, inbox: f.inbox, accountHistory: f.accountHistory, competitions: f.competitions }); await driver.sweep();
  }
  assert.equal((await f.inbox.list(f.accounts.alice)).items[0].replyId, saved.data.entry.id);
  const pages = f.store.pages.filter(page => page.path === 'community-reply-work-v1/jobs.json'); assert.equal(pages.length, 3); assert.ok(pages.every(page => page.limit === 20));
  assert.equal(f.store.values.get('community-reply-work-v1/scan.json').after, null);
});

test('selected reply window uses exact off-page canonical placement and one bounded following page', async () => {
  const f = await selectedReplyFixture(30); f.store.pages = [];
  const value = await f.service.selectedReply('alice', f.accounts.alice, f.selected(21));
  assert.equal(value.targetAccountId, f.accounts.alice); assert.equal(value.data.root.id, f.post.id);
  assert.equal(value.data.selectedReplyId, f.replies[21].id);
  assert.deepEqual(value.data.entries.map(row => row.id), f.replies.slice(21, 26).map(row => row.id));
  assert.equal(value.data.entries.filter(row => row.id === f.replies[21].id).length, 1);
  assert.equal(f.store.pages.length, 1); assert.equal(f.store.pages[0].limit, 4); assert.ok(f.store.pages[0].cursor);
  assert.match(value.data.nextCursor, /^pc1\./); assert.equal(value.data.parentRemoved, false); assert.doesNotMatch(JSON.stringify(value), /ownerId|createRequestId/);
});

test('selected reply window preserves surviving reply beneath a canonical removed parent', async () => {
  const f = await selectedReplyFixture(1);
  await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: f.post.id });
  const value = await f.service.selectedReply('carol', f.accounts.carol, f.selected(0));
  assert.deepEqual(value.data.root, { id: f.post.id, kind: 'post', removed: true });
  assert.equal(value.data.parentRemoved, true); assert.equal(value.data.entries[0].id, f.replies[0].id);
});

test('selected reply window never substitutes a sibling for a removed exact reply', async () => {
  const f = await selectedReplyFixture(2);
  await f.service.removeFeed('bob', f.accounts.bob, { podId: f.pod.id, parentId: f.post.id, id: f.replies[0].id });
  await assert.rejects(f.service.selectedReply('alice', f.accounts.alice, f.selected(0)), error => error.code === 'GROUP_CONTENT_UNAVAILABLE');
});

test('selected reply window activation retains physical cursor progress across removed following rows', async () => {
  const f = await selectedReplyFixture(8);
  await f.service.removeFeed('bob', f.accounts.bob, { podId: f.pod.id, parentId: f.post.id, id: f.replies[4].id });
  const { CommunityInboxStore } = await import('../src/community-inbox-store.js');
  const { CommunityInboxService } = await import('../src/community-inbox-service.js');
  const { communityInboxRoute } = await import('../src/community-inbox-http.js');
  const inbox = new CommunityInboxStore({ store: f.store }), notice = await inbox.append(f.accounts.alice,
    { kind: 'pod-reply', podId: f.pod.id, postId: f.post.id, replyId: f.replies[0].id, attention: 'quiet' });
  const path = '/api/community/updates/open';
  const result = await communityInboxRoute({ req: { url: path, method: 'POST', headers: { 'content-type': 'application/json' } },
    url: new URL(path, 'http://fixture'), enabled: true, verifySubject: async () => 'alice', admit: async () => true,
    readBody: async () => ({ targetAccountId: f.accounts.alice, noticeId: notice.id }),
    service: new CommunityInboxService({ accountHistory: f.accountHistory, inbox, groups: f.service }) });
  assert.equal(result.status, 200); assert.equal(result.data.data.entries.length, 4);
  assert.equal(result.data.data.entries[0].id, f.replies[0].id); assert.match(result.data.data.nextCursor, /^pc1\./);
});

for (const loss of ['member', 'reply']) test('selected reply window finalizes after held account authority: ' + loss, { timeout: 5000 }, async t => {
  const f = await selectedReplyFixture(2); let observations = 0;
  const held = holdOnce(f.accountHistory, 'isAccountAvailable', id => id === f.accounts.carol && ++observations === 2, true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.selectedReply('carol', f.accounts.carol, f.selected(0));
  const rejected = assert.rejects(pending, error => error.code === (loss === 'member' ? 'COMPETITION_ACCESS' : 'GROUP_CONTENT_UNAVAILABLE'));
  await held.entered;
  try { if (loss === 'member') await f.leave('carol');
    else await f.service.removeFeed('bob', f.accounts.bob, { podId: f.pod.id, parentId: f.post.id, id: f.replies[0].id }); }
  finally { held.release(); }
  await rejected;
});

test('two current members share canonical messages and meetups through a minimal private DTO', async () => {
  const f = await fixture();
  const opened = await f.service.open('alice', { podId: f.pod.id });
  assert.deepEqual(opened, { targetAccountId: f.accounts.alice, data: { podId: f.pod.id, entries: [], nextCursor: null } });
  const message = await f.create('alice');
  const plan = await f.service.create('bob', f.accounts.bob, { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', content: meetup() });
  assert.match(message.data.entry.id, /^message_[a-f0-9]{64}$/);
  assert.match(plan.data.entry.id, /^plan_[a-f0-9]{64}$/);
  assert.equal(message.targetAccountId, f.accounts.alice);
  assert.deepEqual(Object.keys(message.data.entry).sort(), keys);
  const page = await f.history('bob');
  assert.equal(page.data.entries.length, 2);
  assert.deepEqual(page.data.entries.map(row => row.id).sort(), [message.data.entry.id, plan.data.entry.id].sort());
  assert.equal(page.data.entries.find(row => row.kind === 'message').isMine, false);
  assert.equal(page.data.entries.find(row => row.kind === 'meetup').isMine, true);
  for (const row of page.data.entries) assert.deepEqual(Object.keys(row).sort(), keys);
  const encoded = JSON.stringify(page.data);
  for (const secret of [f.accounts.alice, f.accounts.bob, 'createRequestId', 'ownerId', 'identityId', 'bodyDigest', 'lastRequestId', 'requests']) assert.ok(!encoded.includes(secret));
  page.data.entries[0].content.text = 'local mutation';
  assert.ok(!(await f.history()).data.entries.some(row => row.content.text === 'local mutation'));
});

test('strangers, guests and former members cannot read or send; denial creates no profile or identity', async () => {
  const f = await fixture(); await f.create('alice');
  const before = structuredClone([...f.store.values]);
  await assert.rejects(f.service.open('stranger', { podId: f.pod.id }), denied);
  await assert.rejects(f.service.open('unknown-subject', { podId: f.pod.id }), changed);
  await assert.rejects(f.service.open('', { podId: f.pod.id }), error => error.status === 400);
  assert.deepEqual([...f.store.values], before);
  await f.leave('bob');
  for (const action of [() => f.history('bob'), () => f.create('bob')]) await assert.rejects(action(), denied);
  const carol = (await f.competitions.getPod(f.accounts.alice, f.pod.id)).members.find(row => row.name === 'Carol');
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'remove', targetId: carol.id });
  for (const action of [() => f.history('carol'), () => f.create('carol')]) await assert.rejects(action(), denied);
});

test('continuations require the captured target and a recreated profile never inherits an old draft', async () => {
  const f = await fixture();
  await assert.rejects(f.service.create('alice', undefined, input(f.pod.id)), { code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(f.service.history('alice', undefined, { podId: f.pod.id }), { code: 'ACCOUNT_TARGET_REQUIRED' });
  const old = f.accounts.alice;
  await f.accountHistory.deleteAccount('alice'); const replacement = await f.accountHistory.ensureAccount('alice');
  assert.notEqual(replacement, old);
  const before = structuredClone([...f.store.values]);
  await assert.rejects(f.service.create('alice', old, input(f.pod.id)), changed);
  await assert.rejects(f.service.history('alice', old, { podId: f.pod.id }), changed);
  assert.deepEqual([...f.store.values], before);
  await assert.rejects(f.service.open('alice', { podId: f.pod.id }), denied);
});

test('create and own revision detach the full input before the first account await', { timeout: 5000 }, async () => {
  const f = await fixture(), body = { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', content: meetup() };
  const first = holdOnce(f.accountHistory, 'existingAccount');
  const creating = f.service.create('alice', f.accounts.alice, body);
  await first.entered;
  body.podId = 'pod_changed'; body.createRequestId = 'changed_0001'; body.content.title = 'changed'; body.content.place.label = 'changed';
  first.release(); const created = await creating; first.restore();
  assert.equal(created.data.entry.content.title, 'Friday Commander');
  assert.equal(created.data.entry.content.place.label, 'Local game shop');
  const edit = { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', requestId: 'revise_0001', expectedRevision: 1, content: meetup('Saturday') };
  const second = holdOnce(f.accountHistory, 'existingAccount');
  const revising = f.service.reviseOwn('alice', f.accounts.alice, edit);
  await second.entered; edit.requestId = 'changed_0002'; edit.expectedRevision = 3; edit.content.title = 'changed';
  second.release(); const revised = await revising; second.restore();
  assert.equal(revised.data.entry.content.title, 'Saturday'); assert.equal(revised.data.entry.revision, 2);
});

test('a leave observed while stage is held prevents publication without erasing earlier authored content', { timeout: 5000 }, async () => {
  const f = await fixture(); await f.create('bob', 'prior_0001', 'Retained earlier post');
  const held = holdOnce(f.registry, 'stage', scope => scope.createRequestId === 'held_0001', true);
  const running = f.create('bob', 'held_0001', 'Not admitted to publication');
  const rejected = assert.rejects(running, denied);
  await held.entered;
  try { await f.leave('bob'); } finally { held.release(); }
  await rejected; held.restore();
  assert.equal(await f.point.readPublished(f.scope('bob', 'held_0001')), null);
  assert.equal((await f.history()).data.entries[0].content.text, 'Retained earlier post');
});

test('final membership loss suppresses held source success, private failure and falsy failure', { timeout: 10000 }, async () => {
  for (const outcome of ['success', new Error('PRIVATE_SOURCE'), undefined, null, false, 0, '']) {
    const f = await fixture(); await f.create('alice');
    const original = f.registry.prepareMemberHistory.bind(f.registry), entered = deferred(), release = deferred();
    f.registry.prepareMemberHistory = async (...args) => {
      const value = await original(...args); entered.resolve(); await release.promise;
      if (outcome !== 'success') throw outcome;
      return value;
    };
    const running = f.history('bob'); const rejected = assert.rejects(running, denied);
    await entered.promise;
    try { await f.leave('bob'); } finally { release.resolve(); }
    await rejected;
  }
});

test('a leave during final account observation is caught by the trailing membership check', { timeout: 5000 }, async () => {
  const f = await fixture(); await f.create('alice'); let reads = 0;
  const original = f.accountHistory.existingAccount.bind(f.accountHistory), entered = deferred(), release = deferred();
  f.accountHistory.existingAccount = async (...args) => {
    const result = await original(...args);
    if (++reads === 3) { entered.resolve(); await release.promise; }
    return result;
  };
  const running = f.history('bob'); const rejected = assert.rejects(running, denied);
  await entered.promise;
  try { await f.leave('bob'); } finally { release.resolve(); }
  await rejected;
});

test('final account loss takes precedence over source results and a later member denial', { timeout: 10000 }, async () => {
  for (const sourceFails of [false, true]) {
    const f = await fixture(); await f.create('alice');
    const original = f.registry.prepareMemberHistory.bind(f.registry), entered = deferred(), release = deferred();
    f.registry.prepareMemberHistory = async (...args) => {
      const result = await original(...args); entered.resolve(); await release.promise;
      if (sourceFails) throw new Error('PRIVATE_SOURCE');
      return result;
    };
    const running = f.history('bob'); const rejected = assert.rejects(running, changed);
    await entered.promise;
    try { await f.leave('bob'); await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); }
    finally { release.resolve(); }
    await rejected;
  }
});

test('a closed or changed competition identity during the final scope wait suppresses every source outcome', { timeout: 10000 }, async () => {
  for (const variant of [
    { outcome: 'success', erase: true },
    { outcome: new Error('PRIVATE_SOURCE_FAILURE'), erase: true },
    { outcome: false, erase: true },
    { outcome: 'success', erase: false },
  ]) {
    const f = await fixture(); await f.create('alice', 'identity_0001', 'Retained member content');
    const source = f.registry.prepareMemberHistory.bind(f.registry);
    f.registry.prepareMemberHistory = async (...args) => {
      const result = await source(...args);
      if (variant.outcome !== 'success') throw variant.outcome;
      return result;
    };
    const canonicalIdentity = f.competitions.identity.bind(f.competitions);
    const replacement = await canonicalIdentity(f.accounts.alice); let changedIdentity = false;
    f.competitions.identity = async accountId => {
      const current = await canonicalIdentity(accountId);
      return changedIdentity && accountId === f.accounts.bob ? replacement : current;
    };
    let scopes = 0;
    const held = holdOnce(f.competitions, 'readScope', () => ++scopes === 3, true);
    const running = f.history('bob');
    const rejected = assert.rejects(running, error => { privateFree({ message: error?.message }); return denied(error); });
    await held.entered;
    try {
      if (variant.erase) {
        await f.competitions.eraseAccount(f.accounts.bob);
        await assert.rejects(canonicalIdentity(f.accounts.bob), denied);
      } else changedIdentity = true;
      assert.equal(await f.accountHistory.isAccountAvailable(f.accounts.bob), true);
    } finally { held.release(); }
    await rejected;
  }
});

test('competition identity closure between stage and publication prevents publish dispatch', { timeout: 5000 }, async () => {
  const f = await fixture(); let scopes = 0, published = 0;
  const held = holdOnce(f.competitions, 'readScope', () => ++scopes === 2, true);
  const originalPublish = f.registry.publish.bind(f.registry);
  f.registry.publish = async (...args) => { published++; return originalPublish(...args); };
  const running = f.create('bob', 'identity_0001', 'Staged content stays recoverable');
  const rejected = assert.rejects(running, denied);
  await held.entered;
  const bodyPath = [...f.store.values.keys()].find(path => path.includes('/entries/'));
  const staged = structuredClone(f.store.values.get(bodyPath));
  try {
    assert.equal(staged.state, 'staged'); assert.equal(staged.revision, 1);
    await f.competitions.eraseAccount(f.accounts.bob);
    await assert.rejects(f.competitions.identity(f.accounts.bob), denied);
    assert.equal(await f.accountHistory.isAccountAvailable(f.accounts.bob), true);
  } finally { held.release(); }
  await rejected;
  assert.equal(published, 0, 'A post-scope identity check must deny before dispatching publication.');
  assert.deepEqual(f.store.values.get(bodyPath), staged, 'Competition identity loss must not publish or erase the staged record.');
  assert.equal(await f.point.readPublished(f.scope('bob', 'identity_0001')), null);
});

test('lost publication ACK and exact retries recover one plan; edits and cancellation keep its identity', async () => {
  const f = await fixture(), create = { podId: f.pod.id, kind: 'meetup', createRequestId: 'meetup_0001', content: meetup() };
  const original = f.registry.publish.bind(f.registry); let lost = false;
  f.registry.publish = async (...args) => { const row = await original(...args); if (!lost) { lost = true; throw new Error('PRIVATE_LOST_ACK'); } return row; };
  await assert.rejects(f.service.create('alice', f.accounts.alice, create), unavailable);
  const first = await f.service.create('alice', f.accounts.alice, create);
  assert.deepEqual(await f.service.create('alice', f.accounts.alice, create), first);
  await assert.rejects(f.service.create('alice', f.accounts.alice, { ...create, content: meetup('Conflicting retry') }), { code: 'GROUP_CONTENT_CONFLICT' });
  const edit = { podId: f.pod.id, kind: 'meetup', createRequestId: create.createRequestId,
    requestId: 'revise_0001', expectedRevision: 1, content: meetup('Saturday') };
  const second = await f.service.reviseOwn('alice', f.accounts.alice, edit);
  assert.deepEqual(await f.service.reviseOwn('alice', f.accounts.alice, edit), second);
  const third = await f.service.reviseOwn('alice', f.accounts.alice, { ...edit, requestId: 'cancel_0001', expectedRevision: 2, content: { ...meetup('Saturday'), status: 'cancelled' } });
  assert.equal(third.data.entry.id, first.data.entry.id); assert.equal(third.data.entry.createdAt, first.data.entry.createdAt);
  assert.equal(third.data.entry.revision, 3); assert.equal(third.data.entry.content.status, 'cancelled');
  await assert.rejects(f.service.reviseOwn('alice', f.accounts.alice, edit), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal((await f.history('bob')).data.entries.length, 1);
});

test('an unpublished record cannot be revised after a lost stage ACK and exact create retry recovers it', async () => {
  const f = await fixture(), create = { podId: f.pod.id, kind: 'meetup', createRequestId: 'staged_0001', content: meetup() };
  const original = f.registry.stage.bind(f.registry); let lost = false, stagedId;
  f.registry.stage = async (...args) => {
    const staged = await original(...args); stagedId = staged.id;
    if (!lost) { lost = true; throw new Error('PRIVATE_LOST_STAGE_ACK'); }
    return staged;
  };
  await assert.rejects(f.service.create('alice', f.accounts.alice, create), unavailable);
  const bodyPath = [...f.store.values.keys()].find(path => path.includes('/entries/') && path.includes(stagedId));
  const staged = structuredClone(f.store.values.get(bodyPath));
  assert.equal(staged.state, 'staged'); assert.equal(staged.revision, 1);
  const edit = { podId: f.pod.id, kind: 'meetup', createRequestId: create.createRequestId,
    requestId: 'staged_edit_0001', expectedRevision: 1, content: meetup('Saturday') };
  await assert.rejects(f.service.reviseOwn('alice', f.accounts.alice, edit), { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.deepEqual(f.store.values.get(bodyPath), staged, 'Rejected unpublished revision must not change the staged record.');
  const published = await f.service.create('alice', f.accounts.alice, create);
  assert.equal(published.data.entry.id, stagedId); assert.equal(published.data.entry.revision, 1);
  assert.equal((await f.history('bob')).data.entries[0].id, stagedId);
  const revised = await f.service.reviseOwn('alice', f.accounts.alice, edit);
  assert.equal(revised.data.entry.id, stagedId); assert.equal(revised.data.entry.revision, 2);
  assert.equal(revised.data.entry.content.title, 'Saturday');
});

test('own revision denies access changes during the published guard on success and failure paths', { timeout: 10000 }, async () => {
  for (const change of ['leave', 'leave-private-failure', 'leave-falsy-failure', 'author-close', 'pod-close']) {
    const f = await fixture(); const created = await f.create('bob');
    const bodyPath = [...f.store.values.keys()].find(path => path.includes('/entries/') && path.includes(created.data.entry.id));
    const before = structuredClone(f.store.values.get(bodyPath));
    assert.equal(before.state, 'published'); assert.equal(before.revision, 1);
    const original = f.registry.readPublished.bind(f.registry), entered = deferred(), release = deferred(); let held = false;
    f.registry.readPublished = async (...args) => {
      const result = await original(...args);
      if (!held) {
        held = true; entered.resolve(); await release.promise;
        if (change === 'leave-private-failure') throw new Error('PRIVATE_PUBLISHED_GUARD');
        if (change === 'leave-falsy-failure') throw false;
      }
      return result;
    };
    const running = f.service.reviseOwn('bob', f.accounts.bob, { ...input(f.pod.id),
      requestId: 'guard_edit_0001', expectedRevision: 1, content: { text: 'Denied correction' } });
    const rejected = assert.rejects(running, change.startsWith('leave') ? denied
      : error => error.status === 409 && error.code === 'GROUP_REGISTRY_CLOSED');
    await entered.promise;
    try {
      if (change.startsWith('leave')) await f.leave('bob');
      else if (change === 'author-close') await f.registry.closeAuthor(f.accounts.bob);
      else await f.registry.closePod(f.pod.id);
    } finally { release.resolve(); }
    await rejected;
    assert.deepEqual(f.store.values.get(bodyPath), before, `${change} must preserve the published revision and retry evidence.`);
  }
});

test('own scope always derives author from captured account and rejects caller owner or permission fields', async () => {
  const f = await fixture(); const alice = await f.create('alice');
  await assert.rejects(f.service.reviseOwn('bob', f.accounts.bob, { ...input(f.pod.id), requestId: 'revise_0001', expectedRevision: 1, content: { text: 'Stolen edit' } }), error => [404, 409].includes(error.status));
  assert.equal((await f.history()).data.entries[0].id, alice.data.entry.id);
  assert.equal((await f.history()).data.entries[0].content.text, 'Hello Pod');
  const before = structuredClone([...f.store.values]);
  for (const extra of [{ ownerId: f.accounts.alice }, { memberId: f.pod.me }, { role: 'admin' }, { capture: true }]) {
    await assert.rejects(f.service.create('bob', f.accounts.bob, { ...input(f.pod.id, 'extra_0001'), ...extra }), error => error.status === 400);
  }
  assert.deepEqual([...f.store.values], before);
  const bob = await f.create('bob'); assert.notEqual(bob.data.entry.id, alice.data.entry.id);
});

test('bounded equal-time history traverses staged, erased and closed-author rows in both directions', async () => {
  const f = await fixture(), expected = [];
  for (let i = 0; i < 47; i++) {
    const subject = i % 11 === 0 ? 'bob' : 'alice', request = `history_${String(i).padStart(4, '0')}`, scope = f.scope(subject, request);
    const row = await f.registry.stage(scope, { text: `Row ${i}` });
    if (i % 7 !== 0) { await f.registry.publish(scope, 1); if (subject !== 'bob' && i !== 4) expected.push(row.id); }
    if (i === 4) await f.point.erase(scope);
  }
  await f.registry.closeAuthor(f.accounts.bob);
  for (const direction of ['asc', 'desc']) {
    const seen = []; let cursor = null, calls = 0;
    do {
      const before = f.store.pages.length;
      const result = await f.history('carol', { limit: 6, direction, cursor }); calls++;
      assert.equal(f.store.pages.length - before, 1, 'A member page must not refill after filtering.');
      assert.ok(result.data.entries.length <= 6); seen.push(...result.data.entries.map(row => row.id)); cursor = result.data.nextCursor;
      if (cursor) assert.match(cursor, /^pg1\./);
    } while (cursor);
    assert.equal(calls, 8); assert.deepEqual(seen, expected.sort().slice().sort((a, b) => direction === 'asc' ? a.localeCompare(b) : b.localeCompare(a)));
    assert.equal(new Set(seen).size, seen.length);
  }
  assert.ok(f.store.pages.every(page => page.limit <= 20));
});

test('an empty filtered page retains the physical cursor and rejects wrong Pod or direction reuse', async () => {
  const f = await fixture();
  for (let i = 0; i < 4; i++) {
    f.tick(); const scope = f.scope(i < 2 ? 'bob' : 'alice', `cursor_${String(i).padStart(4, '0')}`);
    await f.registry.stage(scope, { text: `Row ${i}` }); await f.registry.publish(scope, 1);
  }
  await f.registry.closeAuthor(f.accounts.bob);
  const first = await f.history('carol', { limit: 2 });
  assert.deepEqual(first.data.entries, []); assert.match(first.data.nextCursor, /^pg1\./);
  const second = await f.history('carol', { limit: 2, cursor: first.data.nextCursor });
  assert.deepEqual(second.data.entries.map(row => row.content.text), ['Row 2', 'Row 3']);
  assert.equal(second.data.nextCursor, null);
  await assert.rejects(f.history('carol', { cursor: first.data.nextCursor, direction: 'desc' }), { code: 'GROUP_CONTENT_INPUT' });
  const other = await f.competitions.createPod(f.accounts.carol, { name: 'Other Pod', displayName: 'Carol' });
  await assert.rejects(f.service.history('carol', f.accounts.carol, { podId: other.id, cursor: first.data.nextCursor }), { code: 'GROUP_CONTENT_INPUT' });
});

test('final candidate revalidation drops A when B placement waits across A closure and preserves C', { timeout: 5000 }, async () => {
  const f = await fixture();
  let bobId;
  for (const [subject, text] of [['alice', 'A'], ['bob', 'B'], ['carol', 'C']]) {
    f.tick(); const saved = await f.create(subject, `race_${subject}_0001`, text);
    if (subject === 'bob') bobId = saved.data.entry.id;
  }
  let observations = 0;
  const held = holdOnce(f.store, 'read', path => path.endsWith('/locators/' + bobId + '.json') && ++observations === 2, true);
  const running = f.history('carol'); await held.entered;
  try { await f.registry.closeAuthor(f.accounts.alice); } finally { held.release(); }
  const page = await running; held.restore();
  assert.deepEqual(page.data.entries.map(row => row.content.text), ['B', 'C']);
});

test('Pod closure rejects the entire composed page on held success and failure paths', { timeout: 10000 }, async () => {
  for (const fail of [false, true]) {
    const f = await fixture(); await f.create('alice');
    // Keep the actual registry/point page intact; hold physical page delivery.
    const page = f.store.page.bind(f.store), entered = deferred(), release = deferred(); let held = false;
    f.store.page = async (...args) => {
      const result = await page(...args);
      if (!held && args[0].endsWith('/entries.json')) { held = true; entered.resolve(); await release.promise; if (fail) throw new Error('PRIVATE_PAGE'); }
      return result;
    };
    const running = f.history('bob'); const rejected = assert.rejects(running, error => error.code === 'GROUP_REGISTRY_CLOSED');
    await entered.promise;
    try { await f.registry.closePod(f.pod.id); } finally { release.resolve(); }
    await rejected;
  }
});

test('malformed content or enrollment and dependency outages fail safely instead of returning empty history', async () => {
  for (const damage of ['body', 'registry', 'outage', 'falsy']) {
    const f = await fixture(); await f.create('alice');
    if (damage === 'body') {
      const path = [...f.store.values.keys()].find(path => path.includes('/entries/'));
      f.store.values.get(path).content.text = 'PRIVATE_TAMPER';
    } else if (damage === 'registry') {
      const path = [...f.store.values.keys()].find(path => path.includes('/author_') && path.endsWith('/head.json'));
      f.store.values.set(path, { corrupt: 'PRIVATE_REGISTRY' });
    } else f.registry.prepareMemberHistory = async () => { throw damage === 'outage' ? new Error('PRIVATE_OUTAGE') : false; };
    await assert.rejects(f.history('bob'), error => { assert.equal(error.status, 503); privateFree({ message: error.message }); return true; });
  }
});

test('new current members read retained contributions after their author leaves, while deleted Pods deny access', async () => {
  const f = await fixture(); await f.create('bob', 'retained_0001', 'Retained history'); await f.leave('bob');
  await f.competitions.joinPod(f.accounts.stranger, f.invite.token, { displayName: 'New member' });
  assert.equal((await f.history('stranger')).data.entries[0].content.text, 'Retained history');
  await f.competitions.deletePod(f.accounts.alice, f.pod.id, { confirmationName: f.pod.name });
  await assert.rejects(f.history('stranger'), { code: 'POD_DELETED' });
  await assert.rejects(f.create('alice', 'deleted_0001'), { code: 'POD_DELETED' });
});

test('independent localhost REST adapters share a canonical plan and observe source membership revocation', { timeout: 15000 }, async t => {
  const { PodGroupService } = await import('../src/pod-group-service.js');
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const writer = () => {
    const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only'; return store;
  };
  const leftStore = writer(), rightStore = writer(); let sequence = 0;
  const leftHistory = new AccountHistory({ store: leftStore, createId: () => `native${++sequence}` });
  const rightHistory = new AccountHistory({ store: rightStore });
  const alice = await leftHistory.ensureAccount('alice'), bob = await rightHistory.ensureAccount('bob');
  const leftDomain = new Competitions({ store: leftStore, createId: () => `native${++sequence}` });
  const rightDomain = new Competitions({ store: rightStore, createId: () => `native${++sequence}` });
  const pod = await leftDomain.createPod(alice, { name: 'Native Pod', displayName: 'Alice' });
  const invite = await leftDomain.invite(alice, 'pod', pod.id);
  await rightDomain.joinPod(bob, invite.token, { displayName: 'Bob' });
  const left = new PodGroupService({ accountHistory: leftHistory, competitions: leftDomain, registry: new PodGroupRegistry({ store: leftStore, now: () => 1000 }) });
  const right = new PodGroupService({ accountHistory: rightHistory, competitions: rightDomain, registry: new PodGroupRegistry({ store: rightStore, now: () => 2000 }) });
  const create = { podId: pod.id, kind: 'meetup', createRequestId: 'native_0001', content: meetup() };
  const saved = await left.create('alice', alice, create);
  assert.deepEqual(await right.create('alice', alice, create), saved);
  const result = await right.history('bob', bob, { podId: pod.id, limit: 1 });
  assert.equal(result.data.entries.length, 1); assert.equal(result.data.entries[0].id, saved.data.entry.id);
  assert.equal(result.data.entries[0].isMine, false);
  assert.deepEqual(Object.keys(result.data.entries[0]).sort(), keys);
  const pages = database.calls.filter(call => call.path.endsWith('/entries.json'));
  assert.ok(pages.length > 0 && pages.every(call => call.query && call.returnedEntries <= 2));
  await rightDomain.podMemberAction(bob, pod.id, { action: 'leave' });
  await assert.rejects(left.history('bob', bob, { podId: pod.id }), denied);
  assert.equal((await left.history('alice', alice, { podId: pod.id })).data.entries.length, 1);
});

const lateResponseUnavailable = error => error?.status === 409 && error.code === 'GROUP_RESPONSE_UNAVAILABLE'
  && !String(error.message).includes('PRIVATE') && !JSON.stringify(error).includes('PRIVATE');
function lateResponseGate(t, f, phase, scopeRead = 3) {
  let reads = 0;
  const held = phase === 'account'
    ? holdOnce(f.accountHistory, 'isAccountAvailable', () => ++reads === 2, true)
    : holdOnce(f.competitions, 'readScope', () => ++reads === scopeRead, true);
  t.after(() => { held.release(); held.restore(); });
  return held;
}
function persistedResponseRecord(f, id) {
  return [...f.store.values].find(([path, value]) => path.includes('/entries/') && value?.id === id)?.[1];
}

for (const phase of ['account', 'member']) {
  test(`late response history filters erased author data during final ${phase} wait and preserves survivors and cursor`, { timeout: 5000 }, async t => {
    const f = await fixture();
    const first = await f.create('alice', 'late_history_a', 'PRIVATE_REMOVED_HISTORY'); f.tick();
    const survivor = await f.create('bob', 'late_history_b', 'Independent survivor'); f.tick();
    await f.create('carol', 'late_history_c', 'Physical next page'); f.store.pages = [];
    const held = lateResponseGate(t, f, phase);
    const running = f.history('bob', { limit: 2, direction: 'asc' }); await held.entered;
    try {
      if (phase === 'account') await f.point.erase(f.scope('alice', 'late_history_a'));
      else await f.registry.closeAuthor(f.accounts.alice);
    } finally { held.release(); }
    const result = await running;
    assert.deepEqual(result.data.entries.map(entry => entry.id), [survivor.data.entry.id]);
    assert.ok(!result.data.entries.some(entry => entry.id === first.data.entry.id));
    privateFree(result); assert.ok(result.data.nextCursor);
    assert.equal(f.store.pages.length, 1); assert.equal(f.store.pages[0].limit, 2);
    assert.equal((await f.history('bob', { limit: 2, direction: 'asc', cursor: result.data.nextCursor })).data.entries[0].content.text, 'Physical next page');
  });
}

for (const phase of ['account', 'member']) {
  test(`late response create with an already published write rejects erased cached text after final ${phase} wait`, { timeout: 5000 }, async t => {
    const f = await fixture(), request = 'late_create_0001', held = lateResponseGate(t, f, phase, 4);
    const running = f.create('bob', request, 'PRIVATE_PUBLISHED_CREATE');
    const rejected = assert.rejects(running, lateResponseUnavailable); await held.entered;
    try {
      const published = await f.point.readPublished(f.scope('bob', request));
      assert.equal(published.revision, 1); assert.equal(published.content.text, 'PRIVATE_PUBLISHED_CREATE');
      const persisted = persistedResponseRecord(f, published.id);
      assert.equal(persisted.state, 'published'); assert.equal(persisted.requests[`r_${request}`], true);
      await f.point.erase(f.scope('bob', request));
    } finally { held.release(); }
    await rejected; assert.equal(await f.point.readPublished(f.scope('bob', request)), null);
  });
}

for (const phase of ['account', 'member']) {
  test(`late response revision with a committed retry record rejects erased cached text after final ${phase} wait`, { timeout: 5000 }, async t => {
    const f = await fixture(), createRequestId = 'late_revise_create', requestId = 'late_revise_0001';
    const original = await f.create('bob', createRequestId, 'Original retained text'); f.tick();
    const held = lateResponseGate(t, f, phase, 4);
    const running = f.service.reviseOwn('bob', f.accounts.bob, { podId: f.pod.id, kind: 'message', createRequestId,
      requestId, expectedRevision: 1, content: { text: 'PRIVATE_COMMITTED_REVISION' } });
    const rejected = assert.rejects(running, lateResponseUnavailable); await held.entered;
    try {
      const published = await f.point.readPublished(f.scope('bob', createRequestId));
      assert.equal(published.id, original.data.entry.id); assert.equal(published.revision, 2);
      assert.equal(published.content.text, 'PRIVATE_COMMITTED_REVISION');
      const persisted = persistedResponseRecord(f, published.id);
      assert.equal(persisted.requests[`r_${createRequestId}`], true); assert.equal(persisted.requests[`r_${requestId}`], true);
      await f.point.erase(f.scope('bob', createRequestId));
    } finally { held.release(); }
    await rejected; assert.equal(await f.point.readPublished(f.scope('bob', createRequestId)), null);
  });
}


test('member response handles bind requester Pod and purpose and burn wrong-binding attempts', async () => {
  const f = await fixture(); await f.create('bob');
  for (const [requester, podId, purpose] of [[f.accounts.alice, f.pod.id, 'history'], [f.accounts.bob, 'pod_other', 'history'],
    [f.accounts.bob, f.pod.id, 'create'], [f.accounts.bob, f.pod.id, 'revise'], [f.accounts.bob, f.pod.id, 'export']]) {
    const handle = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
    assert.deepEqual(Object.keys(handle), []);
    await assert.rejects(f.registry.finalizeMemberResponse(requester, podId, purpose, handle), { status: 400 });
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle), { status: 400 });
  }
  const entry = await f.point.readPublished(f.scope('bob'));
  const mutation = f.registry.prepareMemberMutation(f.accounts.bob, 'create', f.scope('bob'), entry);
  await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'revise', mutation), { status: 400 });
  await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'create', mutation), { status: 400 });
});

test('member response handles reject cross-instance export and public-result forgery without stealing other handles', async () => {
  const f = await fixture(); await f.create('bob'); const other = new PodGroupRegistry({ store: f.store });
  const handle = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
  await assert.rejects(other.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle), { status: 400 });
  assert.equal((await f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle)).entries.length, 1);
  const owned = await f.registry.prepareOwnedExport(f.accounts.bob);
  const publicPage = await f.registry.history(f.pod.id);
  for (const forged of [{}, publicPage, owned, null]) {
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', forged), { status: 400 });
  }
  assert.equal((await f.registry.finalizeOwnedExport(f.accounts.bob, owned)).entries.length, 1);
});

test('member response finalization consumes before its first await and rejects concurrent reuse', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.create('bob'); const handle = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
  const held = holdOnce(f.store, 'read', path => path === `pod-group-registry-v1/${f.pod.id}/head.json`, true);
  t.after(() => { held.release(); held.restore(); });
  const running = f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle); await held.entered;
  try { await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle), { status: 400 }); }
  finally { held.release(); }
  assert.equal((await running).entries.length, 1);
});

test('member response finalization rejects synchronous reentry from a metadata dependency', async () => {
  const f = await fixture(); await f.create('bob'); const handle = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
  const read = f.store.read.bind(f.store); let attempted = false, reentry;
  f.store.read = async path => {
    if (!attempted) { attempted = true; reentry = assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle), { status: 400 }); }
    return read(path);
  };
  assert.equal((await f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle)).entries.length, 1); await reentry;
});

test('member response metadata failure is safe and permanently consumes the handle', async () => {
  for (const failure of [new Error('PRIVATE_METADATA'), false, undefined]) {
    const f = await fixture(); await f.create('bob'); const handle = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
    const read = f.store.read.bind(f.store);
    f.store.read = async path => { if (path.includes('/locators/')) throw failure; return read(path); };
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle), error => error.status === 503 && !error.message.includes('PRIVATE'));
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle), { status: 400 });
  }
});

test('member response Pod closure overrides private and falsy held metadata failures', { timeout: 10000 }, async t => {
  for (const failure of [new Error('PRIVATE_METADATA'), false]) {
    const f = await fixture(); await f.create('bob'); const handle = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
    const entered = deferred(), gate = deferred(), read = f.store.read.bind(f.store); let held = false;
    t.after(() => gate.resolve());
    f.store.read = async path => { if (!held && path.includes('/locators/')) { held = true; entered.resolve(); await gate.promise; throw failure; } return read(path); };
    const running = f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', handle);
    const rejected = assert.rejects(running, error => error.code === 'GROUP_REGISTRY_CLOSED' && !error.message.includes('PRIVATE'));
    await entered.promise; try { await f.registry.closePod(f.pod.id); } finally { gate.resolve(); } await rejected;
  }
});

test('member response mutation batches detach exact scope and entry and reject literal foreign ownership', async () => {
  const f = await fixture(); await f.create('bob', 'detached_response', 'Detached retained text');
  const value = f.scope('bob', 'detached_response'), entry = await f.point.readPublished(value);
  const handle = f.registry.prepareMemberMutation(f.accounts.bob, 'create', value, entry);
  value.podId = 'pod_changed'; value.ownerId = f.accounts.alice; entry.content.text = 'PRIVATE_CHANGED_CALLER'; entry.ownerId = f.accounts.alice;
  const final = await f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'create', handle);
  assert.equal(final.content.text, 'Detached retained text');
  const original = f.scope('bob', 'detached_response'), published = await f.point.readPublished(original);
  for (const [requester, scope, point] of [[f.accounts.alice, original, published], [f.accounts.bob, original, { ...published, ownerId: f.accounts.alice }]]) {
    assert.throws(() => f.registry.prepareMemberMutation(requester, 'create', scope, point), error => [400, 503].includes(error.status) && !error.message.includes('PRIVATE'));
  }
  assert.throws(() => f.registry.prepareMemberMutation(f.accounts.bob, 'history', original, published), { status: 400 });
});

test('late response history retains an empty physical continuation after author closure without refill', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.create('alice', 'empty_late_0001', 'PRIVATE_REMOVED'); f.tick();
  await f.create('bob', 'empty_late_0002', 'Next physical row'); f.store.pages = [];
  const held = lateResponseGate(t, f, 'account'), running = f.history('bob', { limit: 1 }); await held.entered;
  try { await f.registry.closeAuthor(f.accounts.alice); } finally { held.release(); }
  const result = await running; assert.deepEqual(result.data.entries, []); assert.ok(result.data.nextCursor); assert.equal(f.store.pages.length, 1);
  assert.equal((await f.history('bob', { limit: 1, cursor: result.data.nextCursor })).data.entries[0].content.text, 'Next physical row');
});

for (const phase of ['account', 'member']) {
  test(`late response finalization after ${phase} gate uses metadata without new payload reads`, { timeout: 10000 }, async t => {
    for (const operation of ['history', 'create', 'revise']) {
      const f = await fixture(); if (operation !== 'create') await f.create('bob', 'metadata_original', 'Retained original');
      const held = lateResponseGate(t, f, phase, operation === 'history' ? 3 : 4);
      const running = operation === 'history' ? f.history('bob') : operation === 'create' ? f.create('bob', 'metadata_created', 'Retained create')
        : f.service.reviseOwn('bob', f.accounts.bob, { podId: f.pod.id, kind: 'message', createRequestId: 'metadata_original',
          requestId: 'metadata_revised', expectedRevision: 1, content: { text: 'Retained revision' } });
      await held.entered; const read = f.store.read.bind(f.store);
      f.store.read = async path => { assert.ok(!path.includes('/entries/'), 'Fresh payload read after final authority waits.'); return read(path); };
      held.release(); const result = await running; assert.equal(result.data.entries?.length ?? result.data.entry.revision, operation === 'revise' ? 2 : 1);
    }
  });
}

test('late response native independent adapters filter real point erasure during final account wait', { timeout: 15000 }, async t => {
  const { PodGroupService } = await import('../src/pod-group-service.js');
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const writer = () => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only'; return store; };
  const leftStore = writer(), rightStore = writer(); let sequence = 0;
  const leftHistory = new AccountHistory({ store: leftStore, createId: () => `response_native${++sequence}` }), rightHistory = new AccountHistory({ store: rightStore });
  const alice = await leftHistory.ensureAccount('alice'), bob = await leftHistory.ensureAccount('bob');
  const domain = new Competitions({ store: leftStore, createId: () => `response_pod${++sequence}` });
  const pod = await domain.createPod(alice, { name: 'Native response Pod', displayName: 'Alice' });
  const invite = await domain.invite(alice, 'pod', pod.id); await domain.joinPod(bob, invite.token, { displayName: 'Bob' });
  const left = new PodGroupRegistry({ store: leftStore, now: () => 1000 }), right = new PodGroupRegistry({ store: rightStore });
  const target = { podId: pod.id, ownerId: alice, createRequestId: 'native_response', kind: 'message' };
  await left.stage(target, { text: 'PRIVATE_NATIVE_REMOVED' }); await left.publish(target, 1);
  const service = new PodGroupService({ accountHistory: rightHistory, competitions: new Competitions({ store: rightStore }), registry: right });
  let reads = 0; const held = holdOnce(rightHistory, 'isAccountAvailable', () => ++reads === 2, true); t.after(() => { held.release(); held.restore(); });
  const running = service.history('bob', bob, { podId: pod.id }); await held.entered;
  try { await new PodGroupStore({ store: leftStore }).erase(target); } finally { held.release(); }
  const result = await running; assert.deepEqual(result.data.entries, []); privateFree(result);
});

test('member history preparation detaches caller paging before its first metadata await', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.create('alice', 'capture_page_a', 'First row'); f.tick(); await f.create('bob', 'capture_page_b', 'Second row');
  const options = { limit: 1, direction: 'asc', cursor: null };
  const held = holdOnce(f.store, 'read', path => path === `pod-group-registry-v1/${f.pod.id}/head.json`, true);
  t.after(() => { held.release(); held.restore(); });
  const preparing = f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id, options); await held.entered;
  options.limit = 20; options.direction = 'desc'; options.cursor = 'PRIVATE_CHANGED_CURSOR'; held.release();
  const result = await f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', await preparing);
  assert.deepEqual(result.entries.map(entry => entry.content.text), ['First row']); assert.ok(result.nextCursor);
});

test('late response requester author closure filters only its rows while another author remains readable', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.create('bob', 'requester_closed', 'PRIVATE_REQUESTER_TEXT'); f.tick();
  await f.create('alice', 'other_retained', 'Independent author survives');
  const held = lateResponseGate(t, f, 'account'), running = f.history('bob'); await held.entered;
  try { await f.registry.closeAuthor(f.accounts.bob); } finally { held.release(); }
  const result = await running; assert.deepEqual(result.data.entries.map(entry => entry.content.text), ['Independent author survives']); privateFree(result);
});

test('ID controls fresh session edits and cancels one canonical meetup without its create request', async () => {
  const f = await fixture(), created = await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'meetup',
    createRequestId: 'id_fresh_create', content: meetup('Original meeting') });
  const { PodGroupService } = await import('../src/pod-group-service.js');
  const fresh = new PodGroupService({ accountHistory: new AccountHistory({ store: f.store }),
    competitions: new Competitions({ store: f.store }), registry: new PodGroupRegistry({ store: f.store }) });
  const opened = await fresh.open('alice', { podId: f.pod.id }), id = opened.data.entries[0].id;
  assert.equal(id, created.data.entry.id); assert.deepEqual(Object.keys(opened.data.entries[0]).sort(), keys);
  const locatorPath = [...f.store.values.keys()].find(path => path.includes('/locators/') && path.endsWith(`/${id}.json`));
  const placement = structuredClone(f.store.values.get(locatorPath));
  const edited = await fresh.reviseOwnById('alice', opened.targetAccountId, { podId: f.pod.id, id,
    requestId: 'id_fresh_edit', expectedRevision: 1, content: meetup('Corrected meeting') });
  const cancelled = await fresh.cancelOwnById('alice', opened.targetAccountId, { podId: f.pod.id, id,
    requestId: 'id_fresh_cancel', expectedRevision: 2 });
  assert.equal(edited.data.entry.id, id); assert.equal(edited.data.entry.revision, 2);
  assert.equal(cancelled.data.entry.id, id); assert.equal(cancelled.data.entry.revision, 3);
  assert.deepEqual(cancelled.data.entry.content, { ...meetup('Corrected meeting'), status: 'cancelled' });
  assert.deepEqual(f.store.values.get(locatorPath), placement);
  assert.equal((await fresh.history('bob', f.accounts.bob, { podId: f.pod.id })).data.entries[0].revision, 3);
});

const idSafe = statuses => error => statuses.includes(error?.status) && !String(error.message).includes('PRIVATE');
const idArgs = (f, id, extra = {}) => ({ podId: f.pod.id, id, requestId: 'id_control_0001', expectedRevision: 1, ...extra });
async function idMeetup(f, subject = 'bob', request = 'id_meetup_create') {
  return (await f.service.create(subject, f.accounts[subject], { podId: f.pod.id, kind: 'meetup', createRequestId: request, content: meetup('Owned meeting') })).data.entry;
}

test('ID controls edit message text but reject cancelling a message without writes', async () => {
  const f = await fixture(), created = await f.create('bob', 'id_message_create', 'Original message');
  const edited = await f.service.reviseOwnById('bob', f.accounts.bob, idArgs(f, created.data.entry.id, { content: { text: 'Corrected message' } }));
  assert.equal(edited.data.entry.revision, 2); assert.equal(edited.data.entry.content.text, 'Corrected message');
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, created.data.entry.id, { expectedRevision: 2 })), idSafe([400]));
  assert.deepEqual(f.store.values, before);
});

test('ID controls recover lost edit and cancel results with exact retries and reject changed or older requests', async () => {
  const f = await fixture(), entry = await idMeetup(f), revise = f.registry.revise.bind(f.registry); let lose = true;
  f.registry.revise = async (...args) => { const result = await revise(...args); if (lose) { lose = false; throw new Error('PRIVATE_LOST_RESULT'); } return result; };
  const edit = idArgs(f, entry.id, { content: meetup('Edited meeting') });
  await assert.rejects(f.service.reviseOwnById('bob', f.accounts.bob, edit), idSafe([503]));
  const recovered = await f.service.reviseOwnById('bob', f.accounts.bob, edit); assert.equal(recovered.data.entry.revision, 2);
  await assert.rejects(f.service.reviseOwnById('bob', f.accounts.bob, { ...edit, content: meetup('Changed retry') }), idSafe([409]));
  lose = true; const cancel = idArgs(f, entry.id, { requestId: 'id_cancel_retry', expectedRevision: 2 });
  await assert.rejects(f.service.cancelOwnById('bob', f.accounts.bob, cancel), idSafe([503]));
  const cancelled = await f.service.cancelOwnById('bob', f.accounts.bob, cancel); assert.equal(cancelled.data.entry.revision, 3);
  assert.deepEqual(cancelled.data.entry.content, { ...meetup('Edited meeting'), status: 'cancelled' });
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.reviseOwnById('bob', f.accounts.bob, edit), idSafe([409])); assert.deepEqual(f.store.values, before);
});

test('ID controls preserve the caller revision while a held lookup loses to another correction', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await idMeetup(f), held = holdOnce(f.registry, 'resolvePublished', () => true, true);
  t.after(() => { held.release(); held.restore(); });
  const running = f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, entry.id)); const rejected = assert.rejects(running, idSafe([409])); await held.entered;
  try { await new PodGroupRegistry({ store: f.store }).revise(f.scope('bob', 'id_meetup_create', 'meetup'),
    { requestId: 'id_concurrent_edit', expectedRevision: 1, content: meetup('Concurrent correction') }); } finally { held.release(); }
  await rejected; const saved = await f.point.readPublished(f.scope('bob', 'id_meetup_create', 'meetup'));
  assert.equal(saved.revision, 2); assert.deepEqual(saved.content, meetup('Concurrent correction'));
});

test('ID controls deny other members and Pod admins editing or cancelling another author', async () => {
  const f = await fixture(), entry = await idMeetup(f), before = structuredClone(f.store.values);
  for (const subject of ['alice', 'carol']) {
    await assert.rejects(f.service.reviseOwnById(subject, f.accounts[subject], idArgs(f, entry.id, { content: meetup('PRIVATE_FOREIGN_EDIT') })), idSafe([404]));
    await assert.rejects(f.service.cancelOwnById(subject, f.accounts[subject], idArgs(f, entry.id)), idSafe([404]));
  }
  assert.deepEqual(f.store.values, before);
});

test('ID controls require captured accounts and retain canonical account and membership denial', async () => {
  for (const reason of ['missing-target', 'recreated', 'left', 'identity-closed', 'author-closed', 'Pod-closed']) {
    const f = await fixture(), entry = await idMeetup(f); let target = f.accounts.bob;
    if (reason === 'missing-target') target = undefined;
    if (reason === 'recreated') { await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); }
    if (reason === 'left') await f.leave('bob');
    if (reason === 'identity-closed') await f.competitions.eraseAccount(f.accounts.bob);
    if (reason === 'author-closed') await f.registry.closeAuthor(f.accounts.bob);
    if (reason === 'Pod-closed') await f.registry.closePod(f.pod.id);
    const before = structuredClone(f.store.values);
    for (const method of ['reviseOwnById', 'cancelOwnById']) await assert.rejects(f.service[method]('bob', target,
      idArgs(f, entry.id, method === 'reviseOwnById' ? { content: meetup('PRIVATE_DENIED') } : {})), idSafe(reason === 'left' || reason === 'identity-closed' ? [403] : [409]));
    assert.deepEqual(f.store.values, before);
  }
});

test('ID controls reject private scope fields malformed IDs and missing revisions before account reads', async () => {
  const f = await fixture(), entry = await idMeetup(f); f.accountHistory.existingAccount = () => assert.fail('Invalid ID shape reached account reads.');
  for (const method of ['reviseOwnById', 'cancelOwnById']) {
    const base = idArgs(f, entry.id, method === 'reviseOwnById' ? { content: meetup('Valid shape') } : {});
    for (const extra of [{ id: '../PRIVATE' }, { id: 'plan_bad' }, { podId: 'invalid' }, { expectedRevision: 0 }, { expectedRevision: undefined },
      { createRequestId: 'PRIVATE_CREATE' }, { kind: 'meetup' }, { ownerId: f.accounts.bob }, { requestId: 'short' }]) {
      await assert.rejects(f.service[method]('bob', f.accounts.bob, { ...base, ...extra }), idSafe([400]));
    }
  }
});

test('ID controls detach nested content and all request fields before the first account await', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await idMeetup(f), edit = idArgs(f, entry.id, { content: meetup('Captured correction') });
  const held = holdOnce(f.accountHistory, 'existingAccount'); t.after(() => { held.release(); held.restore(); });
  const running = f.service.reviseOwnById('bob', f.accounts.bob, edit); await held.entered;
  edit.id = 'plan_' + '0'.repeat(64); edit.podId = 'pod_changed'; edit.requestId = 'changed_request'; edit.expectedRevision = 99;
  edit.content.title = 'PRIVATE_CHANGED'; edit.content.place.label = 'PRIVATE_CHANGED'; held.release();
  const result = await running; assert.equal(result.data.entry.id, entry.id); assert.deepEqual(result.data.entry.content, meetup('Captured correction'));
});

test('ID resolver reads one known locator and body without list pages and returns bound detached metadata', async () => {
  const f = await fixture(), entry = await idMeetup(f), locatorPath = [...f.store.values.keys()].find(path => path.includes('/locators/') && path.endsWith(`/${entry.id}.json`));
  const placement = structuredClone(f.store.values.get(locatorPath)), read = f.store.read.bind(f.store), paths = [];
  f.store.page = () => assert.fail('Known ID resolution scanned a page.'); f.store.read = async path => { paths.push(path); return read(path); };
  const resolved = await f.point.resolvePublished(f.pod.id, entry.id);
  assert.deepEqual(resolved.scope, f.scope('bob', 'id_meetup_create', 'meetup'));
  assert.deepEqual(resolved.placement, { id: entry.id, key: placement.key });
  assert.ok(paths.every(path => path === locatorPath || path === `pod-group-v1/${f.pod.id}/entries/${placement.key}.json`));
  resolved.scope.ownerId = f.accounts.alice; resolved.entry.content.title = 'PRIVATE_CHANGED';
  const result = await f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, entry.id));
  assert.equal(result.data.entry.content.title, 'Owned meeting'); assert.equal(result.data.entry.content.status, 'cancelled');
});

test('ID controls reject unknown wrong-Pod erased and corrupted locators without writes', async () => {
  for (const damage of ['unknown', 'wrong-Pod', 'erased', 'corrupt-locator']) {
    const f = await fixture(), entry = await idMeetup(f); let id = entry.id, podId = f.pod.id;
    if (damage === 'unknown') id = 'plan_' + '0'.repeat(64);
    if (damage === 'wrong-Pod') podId = (await f.competitions.createPod(f.accounts.bob, { name: 'Other Pod', displayName: 'Bob' })).id;
    if (damage === 'erased') await f.point.erase(f.scope('bob', 'id_meetup_create', 'meetup'));
    if (damage === 'corrupt-locator') { const path = [...f.store.values.keys()].find(path => path.includes('/locators/')); f.store.values.set(path, { schemaVersion: 1, state: 'open', key: `i_0000000000001000_plan_${'0'.repeat(64)}` }); }
    const before = structuredClone(f.store.values);
    await assert.rejects(f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, id, { podId })), idSafe(damage === 'corrupt-locator' ? [503] : [404]));
    assert.deepEqual(f.store.values, before);
  }
});

test('ID controls reject resolver ID Pod and original placement substitution before writing', async () => {
  for (const field of ['id', 'Pod', 'placement']) {
    const f = await fixture(), entry = await idMeetup(f), resolve = f.registry.resolvePublished.bind(f.registry);
    f.registry.resolvePublished = async (...args) => { const value = await resolve(...args);
      if (field === 'id') value.entry.id = 'plan_' + '0'.repeat(64);
      if (field === 'Pod') value.scope.podId = 'pod_substituted';
      if (field === 'placement') value.placement.key = `i_0000000000001001_${entry.id}`;
      return value; };
    const before = structuredClone(f.store.values);
    await assert.rejects(f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, entry.id)), idSafe([503])); assert.deepEqual(f.store.values, before);
  }
});

test('ID controls exclude an uncertain staged create without damaging its original exact retry', async () => {
  const f = await fixture(), body = { podId: f.pod.id, kind: 'meetup', createRequestId: 'id_staged_create', content: meetup('Staged meeting') };
  const stage = f.registry.stage.bind(f.registry); let staged, lose = true;
  f.registry.stage = async (...args) => { staged = await stage(...args); if (lose) { lose = false; throw new Error('PRIVATE_STAGE_ACK'); } return staged; };
  await assert.rejects(f.service.create('bob', f.accounts.bob, body), idSafe([503])); const before = structuredClone(f.store.values);
  await assert.rejects(f.service.reviseOwnById('bob', f.accounts.bob, idArgs(f, staged.id, { content: meetup('Not admitted') })), idSafe([404]));
  await assert.rejects(f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, staged.id)), idSafe([404])); assert.deepEqual(f.store.values, before);
  const recovered = await f.service.create('bob', f.accounts.bob, body); assert.equal(recovered.data.entry.id, staged.id); assert.equal(recovered.data.entry.revision, 1);
});

test('ID controls retain private and falsy resolver failures and account or member denial precedence', { timeout: 10000 }, async t => {
  for (const outcome of ['stable', 'account', 'member']) for (const failure of [new Error('PRIVATE_RESOLVER'), false]) {
    const f = await fixture(), entry = await idMeetup(f), resolve = f.registry.resolvePublished.bind(f.registry), entered = deferred(), gate = deferred();
    t.after(() => gate.resolve()); f.registry.resolvePublished = async (...args) => { await resolve(...args); entered.resolve(); await gate.promise; throw failure; };
    const running = f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, entry.id));
    const rejected = assert.rejects(running, outcome === 'account' ? changed : outcome === 'member' ? denied : idSafe([503])); await entered.promise;
    try { if (outcome === 'account') { await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); } if (outcome === 'member') await f.leave('bob'); }
    finally { gate.resolve(); } await rejected;
  }
});

test('ID controls keep final response erasure guards and never fetch a body after final account waits', { timeout: 10000 }, async t => {
  for (const method of ['reviseOwnById', 'cancelOwnById']) for (const erased of [false, true]) {
    const f = await fixture(), entry = await idMeetup(f), held = lateResponseGate(t, f, 'account');
    const running = f.service[method]('bob', f.accounts.bob, idArgs(f, entry.id, method === 'reviseOwnById' ? { content: meetup('Final correction') } : {}));
    const rejected = erased ? assert.rejects(running, lateResponseUnavailable) : null; await held.entered;
    try { if (erased) await f.point.erase(f.scope('bob', 'id_meetup_create', 'meetup'));
      else { const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/'), 'ID control fetched new payload after final account waits.'); return read(path); }; }
    } finally { held.release(); }
    if (erased) await rejected; else assert.equal((await running).data.entry.revision, 2);
  }
});

test('ID controls native edit and cancel with the same revision have exactly one conditional winner', { timeout: 15000 }, async t => {
  const { PodGroupService } = await import('../src/pod-group-service.js'); let armed = false, puts = 0; const gate = deferred(); t.after(() => gate.resolve());
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path }) => { if (armed && path.includes('/entries/') && ++puts <= 2) { if (puts === 2) gate.resolve(); await gate.promise; } } });
  t.after(() => database.close()); const writer = () => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only'; return store; };
  const leftStore = writer(), rightStore = writer(); let sequence = 0;
  const history = new AccountHistory({ store: leftStore, createId: () => `id_native${++sequence}` }), account = await history.ensureAccount('owner');
  const domain = new Competitions({ store: leftStore, createId: () => `id_pod${++sequence}` }), pod = await domain.createPod(account, { name: 'ID race Pod', displayName: 'Owner' });
  const service = (store, accounts) => new PodGroupService({ accountHistory: accounts, competitions: new Competitions({ store }), registry: new PodGroupRegistry({ store, now: () => 1000 }) });
  const left = service(leftStore, history), right = service(rightStore, new AccountHistory({ store: rightStore }));
  const created = await left.create('owner', account, { podId: pod.id, kind: 'meetup', createRequestId: 'id_native_create', content: meetup('Native meeting') }); armed = true;
  const common = { podId: pod.id, id: created.data.entry.id, expectedRevision: 1 };
  const results = await Promise.allSettled([left.reviseOwnById('owner', account, { ...common, requestId: 'id_native_edit', content: meetup('Native correction') }),
    right.cancelOwnById('owner', account, { ...common, requestId: 'id_native_cancel' })]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1); assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
  const resolved = await new PodGroupStore({ store: writer() }).resolvePublished(pod.id, common.id); assert.equal(resolved.entry.revision, 2); assert.ok(database.conflicts > 0);
});


test('ID controls future revision cancellation rejects an older lookup snapshot after a concurrent correction', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await idMeetup(f), held = holdOnce(f.registry, 'resolvePublished', () => true, true);
  t.after(() => { held.release(); held.restore(); });
  const running = f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, entry.id, { expectedRevision: 2 }));
  const rejected = assert.rejects(running, idSafe([409])); await held.entered;
  const correction = { ...meetup('Concurrent newer fields'), startsAt: 1_900_003_600_000, timeZone: 'UTC', place: { kind: 'remote', label: 'Another service' } };
  try { await new PodGroupRegistry({ store: f.store }).revise(f.scope('bob', 'id_meetup_create', 'meetup'),
    { requestId: 'id_future_correction', expectedRevision: 1, content: correction }); } finally { held.release(); }
  await rejected; const saved = await f.point.readPublished(f.scope('bob', 'id_meetup_create', 'meetup'));
  assert.equal(saved.revision, 2); assert.deepEqual(saved.content, correction);
});

test('ID controls pin the lookup placement across a held canonical member check before revision', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await idMeetup(f), resolve = f.registry.resolvePublished.bind(f.registry); let resolved = false;
  f.registry.resolvePublished = async (...args) => { const result = await resolve(...args); resolved = true; return result; };
  const held = holdOnce(f.competitions, 'readScope', () => resolved, true); t.after(() => { held.release(); held.restore(); });
  const running = f.service.reviseOwnById('bob', f.accounts.bob, idArgs(f, entry.id, { content: meetup('PRIVATE_REDIRECTED_EDIT') }));
  const rejected = assert.rejects(running, idSafe([503])); await held.entered;
  const locatorPath = [...f.store.values.keys()].find(path => path.includes('/locators/') && path.endsWith(`/${entry.id}.json`));
  const original = f.store.values.get(locatorPath), newKey = `i_0000000000001001_${entry.id}`;
  const record = structuredClone(f.store.values.get(`pod-group-v1/${f.pod.id}/entries/${original.key}.json`));
  record.createdAt = 1001; record.updatedAt = 1001;
  const { state, bodyDigest: ignored, ...body } = record; const { createHash } = await import('node:crypto');
  record.bodyDigest = createHash('sha256').update(JSON.stringify({ podId: f.pod.id, ...body,
    requests: Object.fromEntries(Object.keys(body.requests).sort().map(request => [request, true])) })).digest('hex');
  f.store.values.set(`pod-group-v1/${f.pod.id}/entries/${newKey}.json`, record);
  f.store.values.set(locatorPath, { ...original, key: newKey }); const before = structuredClone(f.store.values);
  held.release(); await rejected; assert.deepEqual(f.store.values, before);
});

test('ID controls reject an unpublished state at revision CAS after a published lookup', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await idMeetup(f), resolve = f.registry.resolvePublished.bind(f.registry); let resolved = false;
  f.registry.resolvePublished = async (...args) => { const result = await resolve(...args); resolved = true; return result; };
  const held = holdOnce(f.competitions, 'readScope', () => resolved, true); t.after(() => { held.release(); held.restore(); });
  const running = f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, entry.id));
  const rejected = assert.rejects(running, idSafe([404])); await held.entered;
  // The existing validator permits staged records. Source replacement must not
  // turn an ID revision into an unpublished-content editor at its write boundary.
  const path = [...f.store.values.keys()].find(path => path.includes('/entries/') && path.includes(entry.id));
  f.store.values.get(path).state = 'staged'; const before = structuredClone(f.store.values);
  held.release(); await rejected; assert.deepEqual(f.store.values, before);
});

for (const method of ['reviseOwnById', 'cancelOwnById']) for (const witness of ['omitted', 'undefined']) {
  test(`ID controls placement witness ${method} ${witness} rejects before revising an actual staged replacement`, async () => {
    const f = await fixture(), stage = f.registry.stage.bind(f.registry); let staged, path;
    f.registry.stage = async (...args) => {
      const result = await stage(...args); path = [...f.store.values.keys()].find(key => key.includes('/entries/') && key.includes(result.id));
      staged = structuredClone(f.store.values.get(path)); return result;
    };
    const entry = await idMeetup(f); assert.equal(staged.state, 'staged'); assert.equal(staged.revision, 1);
    assert.equal(staged.requests.r_id_meetup_create, true);
    const resolve = f.registry.resolvePublished.bind(f.registry), revise = f.registry.revise.bind(f.registry); let before, dispatches = 0;
    f.registry.resolvePublished = async (...args) => {
      const found = await resolve(...args); f.store.values.set(path, structuredClone(staged)); before = structuredClone(f.store.values);
      if (witness === 'omitted') delete found.placement; else found.placement = undefined;
      return found;
    };
    f.registry.revise = async (...args) => { dispatches++; return revise(...args); };
    await assert.rejects(f.service[method]('bob', f.accounts.bob, idArgs(f, entry.id,
      method === 'reviseOwnById' ? { content: meetup('PRIVATE_UNPINNED_EDIT') } : {})), idSafe([503]));
    assert.equal(dispatches, 0); assert.deepEqual(f.store.values, before);
    assert.deepEqual(f.store.values.get(path), staged); assert.equal(f.store.values.get(path).requests.r_id_meetup_create, true);
  });
}

// Individual removal is deliberately independent of revision/edit controls.
const removalArgs = (f, id, extra = {}) => ({ podId: f.pod.id, id, ...extra });
function removalPaths(f, id) {
  const locator = `pod-group-v1/${f.pod.id}/locators/${id}.json`, placement = f.store.values.get(locator);
  return { locator, body: `pod-group-v1/${f.pod.id}/entries/${placement.key}.json`, key: placement.key };
}
async function removalAdmin(f, subject = 'carol', enabled = true) {
  const member = (await f.competitions.getPod(f.accounts.alice, f.pod.id)).members.find(row => row.name === (subject === 'carol' ? 'Carol' : 'Bob'));
  await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'admin', targetId: member.id, enabled });
  return member.id;
}
async function freshRemovalService(f) {
  const { PodGroupService } = await import('../src/pod-group-service.js');
  return new PodGroupService({ accountHistory: f.accountHistory, competitions: f.competitions, registry: new PodGroupRegistry({ store: f.store, now: () => 1000 }) });
}
function removalLateAccountGate(t, f, id) {
  const paths = removalPaths(f, id), held = holdOnce(f.accountHistory, 'isAccountAvailable', () => f.store.values.get(paths.body)?.state === 'erased', true);
  t.after(() => { held.release(); held.restore(); }); return held;
}
const removedReceipt = (f, subject, id) => ({ targetAccountId: f.accounts[subject], data: { podId: f.pod.id, id, removed: true } });

test('individual removal author receipt fences and drains one current contribution while retaining both raw enrollments', async () => {
  const f = await fixture(), own = await f.create('bob', 'remove_owned_01', 'PRIVATE_REMOVED_TEXT');
  const other = await f.create('alice', 'remove_other_01', 'Independent author');
  const sameAuthor = await f.create('bob', 'remove_owned_02', 'Independent contribution');
  const plan = await idMeetup(f), rawRefs = new Map([...f.store.values].filter(([path]) => path.startsWith('pod-group-registry-v1/')));
  const paths = removalPaths(f, own.data.entry.id);
  const rootVersion = await f.registry.discussionRootVersion(f.pod.id, own.data.entry.id);
  assert.deepEqual(await f.service.remove('bob', f.accounts.bob, removalArgs(f, own.data.entry.id)), removedReceipt(f, 'bob', own.data.entry.id));
  assert.deepEqual(f.store.values.get(paths.locator), { schemaVersion: 1, state: 'erased', key: paths.key, rootVersion });
  assert.deepEqual(f.store.values.get(paths.body), { schemaVersion: 1, state: 'erased' });
  assert.deepEqual(new Map([...f.store.values].filter(([path]) => path.startsWith('pod-group-registry-v1/'))), rawRefs);
  assert.deepEqual((await f.history()).data.entries.map(row => row.id).sort(), [other.data.entry.id, sameAuthor.data.entry.id, plan.id].sort());
  assert.deepEqual(await (await freshRemovalService(f)).remove('bob', f.accounts.bob, removalArgs(f, own.data.entry.id)), removedReceipt(f, 'bob', own.data.entry.id));
  await f.service.remove('bob', f.accounts.bob, removalArgs(f, plan.id));
  assert.equal(await f.point.readPublished(f.scope('bob', 'id_meetup_create', 'meetup')), null);
  assert.equal((await f.create('bob', 'remove_after_01', 'Author remains usable')).data.entry.content.text, 'Author remains usable');
});

test('individual removal accepts a current canonical admin but denies another ordinary member and preserves author-only edits', async () => {
  const f = await fixture(), plan = await idMeetup(f), other = await f.create('alice', 'remove_admin_other');
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.remove('carol', f.accounts.carol, removalArgs(f, plan.id)), denied);
  await assert.rejects(f.service.remove('bob', f.accounts.bob, removalArgs(f, other.data.entry.id)), denied);
  for (const method of ['reviseOwnById', 'cancelOwnById']) await assert.rejects(f.service[method]('alice', f.accounts.alice,
    idArgs(f, plan.id, method === 'reviseOwnById' ? { content: meetup('PRIVATE_ADMIN_EDIT') } : {})), idSafe([404]));
  assert.deepEqual(f.store.values, before);
  assert.deepEqual(await f.service.remove('alice', f.accounts.alice, removalArgs(f, plan.id)), removedReceipt(f, 'alice', plan.id));
  assert.equal((await f.point.readPublished(f.scope('alice', 'remove_admin_other'))).id, other.data.entry.id);
});

test('individual removal strictly bounds the known-ID DTO and requires an existing frozen target', async () => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry, before = structuredClone(f.store.values);
  await assert.rejects(f.service.remove('bob', undefined, removalArgs(f, entry.id)), { code: 'ACCOUNT_TARGET_REQUIRED' });
  const existingAccount = f.accountHistory.existingAccount;
  f.accountHistory.existingAccount = () => assert.fail('Malformed removal reached account reads.');
  try {
    for (const extra of [{ expectedRevision: 1 }, { requestId: 'PRIVATE_RETRY' }, { content: { text: 'PRIVATE_BODY' } },
      { ownerId: f.accounts.bob }, { createRequestId: 'PRIVATE_CREATE' }, { kind: 'message' }, { role: 'admin' },
      { id: 'message_bad' }, { id: '../PRIVATE' }, { id: undefined }, { podId: 'invalid' }]) {
      await assert.rejects(f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id, extra)), idSafe([400]));
    }
    for (const value of [null, [], {}, { id: entry.id }, { podId: f.pod.id }]) await assert.rejects(f.service.remove('bob', f.accounts.bob, value), idSafe([400]));
  } finally { f.accountHistory.existingAccount = existingAccount; }
  await assert.rejects(f.service.remove('', f.accounts.bob, removalArgs(f, entry.id)), idSafe([400]));
  await assert.rejects(f.service.remove('stranger', f.accounts.stranger, removalArgs(f, entry.id)), denied);
  assert.deepEqual(f.store.values, before);
});

test('individual removal rejects unknown unpublished foreign-Pod and missing raw scope without creating a fence', async () => {
  for (const reason of ['unknown', 'staged', 'foreign-Pod', 'missing-ref', 'marker-only']) {
    const f = await fixture(), entry = (await f.create('bob', 'remove_known_01')).data.entry; let id = entry.id, podId = f.pod.id;
    if (reason === 'unknown') id = 'message_' + '0'.repeat(64);
    if (reason === 'staged') id = (await f.registry.stage(f.scope('bob', 'remove_staged_01'), { text: 'Unpublished original' })).id;
    if (reason === 'foreign-Pod') podId = (await f.competitions.createPod(f.accounts.alice, { name: 'Other Pod', displayName: 'Alice' })).id;
    if (reason === 'missing-ref') {
      const path = [...f.store.values.keys()].find(path => path.startsWith(`pod-group-registry-v1/${f.pod.id}/buckets/`));
      f.store.values.delete(path);
    }
    if (reason === 'marker-only') assert.equal((await f.registry.eraseAuthor(f.accounts.bob)).erased, true);
    const before = structuredClone(f.store.values);
    await assert.rejects(f.service.remove('alice', f.accounts.alice, { podId, id }), idSafe([404]));
    assert.deepEqual(f.store.values, before);
  }
});

test('individual removal detaches the target DTO before the first account wait', { timeout: 5000 }, async t => {
  const f = await fixture(), first = (await f.create('bob', 'remove_detach_01')).data.entry, second = (await f.create('bob', 'remove_detach_02')).data.entry;
  const args = removalArgs(f, first.id), held = holdOnce(f.accountHistory, 'existingAccount'); t.after(() => { held.release(); held.restore(); });
  const running = f.service.remove('bob', f.accounts.bob, args); await held.entered;
  args.id = second.id; args.podId = 'pod_changed'; held.release();
  assert.deepEqual(await running, removedReceipt(f, 'bob', first.id));
  assert.equal((await f.point.readPublished(f.scope('bob', 'remove_detach_02'))).id, second.id);
});

for (const loss of ['demotion', 'leave', 'removed', 'identity', 'account']) {
  test(`individual removal observes ${loss} during held lookup and dispatches no unauthorized erase`, { timeout: 5000 }, async t => {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, memberId = await removalAdmin(f);
    const paths = removalPaths(f, entry.id), before = [structuredClone(f.store.values.get(paths.locator)), structuredClone(f.store.values.get(paths.body))];
    const held = holdOnce(f.store, 'read', path => path === paths.locator, true); t.after(() => { held.release(); held.restore(); });
    const update = f.store.update.bind(f.store); let dispatches = 0;
    f.store.update = async (path, change) => { if (path === paths.locator || path === paths.body) dispatches++; return update(path, change); };
    const running = f.service.remove('carol', f.accounts.carol, removalArgs(f, entry.id));
    const rejected = assert.rejects(running, loss === 'account' ? changed : denied); await held.entered;
    try {
      if (loss === 'demotion') await removalAdmin(f, 'carol', false);
      if (loss === 'leave') await f.leave('carol');
      if (loss === 'removed') await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'remove', targetId: memberId });
      if (loss === 'identity') await f.competitions.eraseAccount(f.accounts.carol);
      if (loss === 'account') { await f.accountHistory.deleteAccount('carol'); await f.accountHistory.ensureAccount('carol'); }
    } finally { held.release(); }
    await rejected; assert.equal(dispatches, 0);
    assert.deepEqual([f.store.values.get(paths.locator), f.store.values.get(paths.body)], before);
  });
}

for (const loss of ['demotion', 'leave', 'identity', 'account']) {
  test(`individual removal observes ${loss} after committed drain in the final account wait without implying rollback`, { timeout: 5000 }, async t => {
    const f = await fixture(), entry = (await f.create('bob')).data.entry; await removalAdmin(f);
    const paths = removalPaths(f, entry.id), held = removalLateAccountGate(t, f, entry.id);
    const running = f.service.remove('carol', f.accounts.carol, removalArgs(f, entry.id));
    const rejected = assert.rejects(running, loss === 'account' ? changed : denied); await held.entered;
    try {
      assert.equal(f.store.values.get(paths.locator).state, 'erased'); assert.deepEqual(f.store.values.get(paths.body), { schemaVersion: 1, state: 'erased' });
      if (loss === 'demotion') await removalAdmin(f, 'carol', false);
      if (loss === 'leave') await f.leave('carol');
      if (loss === 'identity') await f.competitions.eraseAccount(f.accounts.carol);
      if (loss === 'account') { await f.accountHistory.deleteAccount('carol'); await f.accountHistory.ensureAccount('carol'); }
    } finally { held.release(); }
    await rejected;
    assert.deepEqual(await (await freshRemovalService(f)).remove('bob', f.accounts.bob, removalArgs(f, entry.id)), removedReceipt(f, 'bob', entry.id));
  });
}

for (const failure of [new Error('PRIVATE_REMOVE_FAILURE'), false, undefined]) {
  test(`individual removal safely rebuilds ${failure === undefined ? 'undefined' : failure === false ? 'falsy' : 'private'} lookup failure and retains authority precedence`, { timeout: 10000 }, async t => {
    for (const loss of ['stable', 'demotion', 'account']) {
      const f = await fixture(), entry = (await f.create('bob')).data.entry; await removalAdmin(f);
      const resolve = f.registry.resolveRemoval.bind(f.registry), entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
      f.registry.resolveRemoval = async (...args) => { await resolve(...args); entered.resolve(); await gate.promise; throw failure; };
      const running = f.service.remove('carol', f.accounts.carol, removalArgs(f, entry.id));
      const rejected = assert.rejects(running, loss === 'account' ? changed : loss === 'demotion' ? denied : idSafe([503])); await entered.promise;
      try { if (loss === 'demotion') await removalAdmin(f, 'carol', false);
        if (loss === 'account') { await f.accountHistory.deleteAccount('carol'); await f.accountHistory.ensureAccount('carol'); } }
      finally { gate.resolve(); }
      await rejected;
      assert.equal((await f.point.readPublished(f.scope('bob'))).id, entry.id);
    }
  });
}

for (const lost of ['locator', 'body']) {
  test(`individual removal resumes a lost ${lost} ACK through a fresh instance and repeats exact completion`, async () => {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, paths = removalPaths(f, entry.id);
    const update = f.store.update.bind(f.store); let lose = true;
    f.store.update = async (path, change) => { const result = await update(path, change);
      if (lose && path === paths[lost]) { lose = false; return undefined; } return result; };
    await assert.rejects(f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), idSafe([503]));
    assert.equal(f.store.values.get(paths.locator).state, 'erased');
    if (lost === 'locator') assert.equal(f.store.values.get(paths.body).state, 'published');
    else assert.deepEqual(f.store.values.get(paths.body), { schemaVersion: 1, state: 'erased' });
    assert.deepEqual(await (await freshRemovalService(f)).remove('bob', f.accounts.bob, removalArgs(f, entry.id)), removedReceipt(f, 'bob', entry.id));
    assert.deepEqual(f.store.values.get(paths.body), { schemaVersion: 1, state: 'erased' });
    assert.deepEqual(await f.service.remove('alice', f.accounts.alice, removalArgs(f, entry.id)), removedReceipt(f, 'alice', entry.id));
  });
}

test('individual removal checks exact final fence after account waits and performs no new body or name enrichment', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry, held = removalLateAccountGate(t, f, entry.id);
  const running = f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)); await held.entered;
  const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/'), 'Removal reread a body after final account waits.'); return read(path); };
  f.competitions.name = () => assert.fail('Removal enriched a name after final gates.'); held.release();
  assert.deepEqual(await running, removedReceipt(f, 'bob', entry.id));
});

test('individual removal refuses a changed terminal locator after the late account wait', { timeout: 5000 }, async t => {
  for (const damage of ['open', 'missing', 'different-key']) {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, paths = removalPaths(f, entry.id), held = removalLateAccountGate(t, f, entry.id);
    const running = f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), rejected = assert.rejects(running, idSafe([503])); await held.entered;
    try {
      if (damage === 'open') f.store.values.set(paths.locator, { schemaVersion: 1, state: 'open', key: paths.key });
      if (damage === 'missing') f.store.values.delete(paths.locator);
      if (damage === 'different-key') f.store.values.set(paths.locator, { schemaVersion: 1, state: 'erased', key: `i_0000000000001001_${entry.id}` });
    } finally { held.release(); }
    await rejected;
  }
});

for (const evidence of ['omitted', 'undefined', 'changed-key', 'changed-owner', 'changed-Pod']) {
  test(`individual removal rejects ${evidence} resolution evidence before dispatch`, async () => {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, resolve = f.registry.resolveRemoval.bind(f.registry);
    f.registry.resolveRemoval = async (...args) => { const found = await resolve(...args);
      if (evidence === 'omitted') delete found.placement;
      if (evidence === 'undefined') found.placement = undefined;
      if (evidence === 'changed-key') found.placement.key = `i_0000000000001001_${entry.id}`;
      if (evidence === 'changed-owner') found.scope.ownerId = f.accounts.alice;
      if (evidence === 'changed-Pod') found.scope.podId = 'pod_substituted';
      return found; };
    const remove = f.registry.removePublished.bind(f.registry), before = structuredClone(f.store.values); let dispatches = 0;
    f.registry.removePublished = async (...args) => { dispatches++; return remove(...args); };
    await assert.rejects(f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), idSafe([503]));
    if (evidence !== 'changed-key') assert.equal(dispatches, 0); assert.deepEqual(f.store.values, before);
  });
}

test('individual removal pins its original retained key across the last canonical role wait', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry, paths = removalPaths(f, entry.id);
  const resolve = f.registry.resolveRemoval.bind(f.registry); let resolved = false;
  f.registry.resolveRemoval = async (...args) => { const found = await resolve(...args); resolved = true; return found; };
  const held = holdOnce(f.competitions, 'readScope', () => resolved, true); t.after(() => { held.release(); held.restore(); });
  const running = f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), rejected = assert.rejects(running, idSafe([503])); await held.entered;
  const replacementKey = `i_0000000000001001_${entry.id}`;
  f.store.values.set(paths.locator, { schemaVersion: 1, state: 'open', key: replacementKey }); const before = structuredClone(f.store.values);
  held.release(); await rejected; assert.deepEqual(f.store.values, before);
});

test('individual removal does not turn an open staged replacement into a new removal fence', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry, paths = removalPaths(f, entry.id);
  const resolve = f.registry.resolveRemoval.bind(f.registry); let resolved = false;
  f.registry.resolveRemoval = async (...args) => { const found = await resolve(...args); resolved = true; return found; };
  const held = holdOnce(f.competitions, 'readScope', () => resolved, true); t.after(() => { held.release(); held.restore(); });
  const running = f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), rejected = assert.rejects(running, idSafe([404])); await held.entered;
  f.store.values.get(paths.body).state = 'staged'; const before = structuredClone(f.store.values);
  held.release(); await rejected; assert.deepEqual(f.store.values, before);
});

async function preparedRemoval(f, entry) {
  const found = await f.registry.resolveRemoval(f.pod.id, entry.id), receipt = await f.registry.removePublished(found.scope, found.placement);
  return { found, receipt, batch: await f.registry.prepareMemberRemoval(f.accounts.bob, found.scope, found.placement, receipt) };
}

test('individual removal finalization binds requester Pod purpose and exact registry and burns recognized failures', async () => {
  for (const binding of ['requester', 'Pod', 'purpose']) {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, { batch } = await preparedRemoval(f, entry);
    assert.deepEqual(Object.keys(batch), []); assert.equal(JSON.stringify(batch), '{}');
    await assert.rejects(f.registry.finalizeMemberRemoval(binding === 'requester' ? f.accounts.alice : f.accounts.bob,
      binding === 'Pod' ? 'pod_other' : f.pod.id, binding === 'purpose' ? 'history' : 'remove', batch), { status: 400 });
    await assert.rejects(f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), { status: 400 });
  }
  const f = await fixture(), entry = (await f.create('bob')).data.entry, { batch } = await preparedRemoval(f, entry);
  await assert.rejects(new PodGroupRegistry({ store: f.store }).finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), { status: 400 });
  await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', batch), { status: 400 });
  assert.deepEqual(await f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), { podId: f.pod.id, id: entry.id, removed: true });
  await assert.rejects(f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), { status: 400 });
  const history = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
  await assert.rejects(f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', history), { status: 400 });
  assert.deepEqual(await f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', history), { entries: [], nextCursor: null });
});

test('individual removal finalization consumes before awaits and rejects reentry and failed observation replay', { timeout: 5000 }, async t => {
  for (const fail of [false, true]) {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, { batch } = await preparedRemoval(f, entry), paths = removalPaths(f, entry.id);
    const held = holdOnce(f.store, 'read', path => path === paths.locator); t.after(() => { held.release(); held.restore(); });
    const running = f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), rejected = fail ? assert.rejects(running, idSafe([503])) : null; await held.entered;
    await assert.rejects(f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), { status: 400 });
    if (fail) f.store.values.delete(paths.locator); held.release();
    if (fail) await rejected; else assert.deepEqual(await running, { podId: f.pod.id, id: entry.id, removed: true });
    await assert.rejects(f.registry.finalizeMemberRemoval(f.accounts.bob, f.pod.id, 'remove', batch), { status: 400 });
  }
});

test('individual removal point seam requires exact placement and an opaque same-instance one-use drain receipt', async () => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry, value = f.scope('bob'), original = await f.point.resolveRemoval(value, entry.id), before = structuredClone(f.store.values);
  for (const witness of [undefined, null, {}, { id: entry.id }, { id: entry.id, key: original.key, extra: true }]) await assert.rejects(f.point.removePublished(value, witness), idSafe([400, 503]));
  assert.deepEqual(f.store.values, before);
  const receipt = await f.point.removePublished(value, original); assert.deepEqual(Object.keys(receipt), []); assert.equal(JSON.stringify(receipt), '{}');
  await assert.rejects(new PodGroupStore({ store: f.store }).finalizeRemoval(value, original, receipt), { status: 400 });
  await assert.rejects(f.point.finalizeRemoval(value, original, { removed: true }), { status: 400 });
  assert.deepEqual(await f.point.finalizeRemoval(value, original, receipt), { removed: true });
  await assert.rejects(f.point.finalizeRemoval(value, original, receipt), { status: 400 });
  const again = await f.point.removePublished(value, original);
  await assert.rejects(f.point.finalizeRemoval(value, { id: entry.id, key: `i_0000000000001001_${entry.id}` }, again), { status: 400 });
  await assert.rejects(f.point.finalizeRemoval(value, original, again), { status: 400 });
});

test('individual removal retains raw whole-author and whole-Pod cleanup and other Pod and author usability', async () => {
  const f = await fixture(), first = (await f.create('bob', 'remove_cleanup_01')).data.entry;
  await f.create('bob', 'remove_cleanup_02'); await f.create('alice', 'remove_cleanup_03');
  const otherPod = await f.competitions.createPod(f.accounts.alice, { name: 'Independent Pod', displayName: 'Alice' });
  const other = await f.service.create('alice', f.accounts.alice, input(otherPod.id, 'remove_other_pod', 'Independent Pod body'));
  await f.service.remove('bob', f.accounts.bob, removalArgs(f, first.id));
  let completed = false; for (let count = 0; count < 10; count++) if ((await f.registry.eraseAuthor(f.accounts.bob)).erased) { completed = true; break; }
  assert.equal(completed, true); assert.equal(await f.point.readPublished(f.scope('bob', 'remove_cleanup_02')), null);
  assert.equal((await f.history('alice')).data.entries.length, 1);
  completed = false; for (let count = 0; count < 10; count++) if ((await f.registry.erasePod(f.pod.id)).erased) { completed = true; break; }
  assert.equal(completed, true);
  const page = await f.service.history('alice', f.accounts.alice, { podId: otherPod.id }); assert.equal(page.data.entries[0].id, other.data.entry.id);
  assert.equal((await f.service.create('alice', f.accounts.alice, input(otherPod.id, 'remove_post_cleanup', 'Still usable'))).data.entry.content.text, 'Still usable');
});

test('individual removal independent native conditional writers retain exact completion after a real 412 race', { timeout: 20000 }, async t => {
  const { PodGroupService } = await import('../src/pod-group-service.js'); let armed = false, puts = 0;
  const gate = deferred(); t.after(() => gate.resolve());
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path }) => {
    if (armed && path.includes('/locators/') && ++puts <= 2) { if (puts === 2) gate.resolve(); await gate.promise; }
  } }); t.after(() => database.close());
  const writer = () => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only'; return store; };
  const leftStore = writer(), rightStore = writer(); let sequence = 0;
  const history = new AccountHistory({ store: leftStore, createId: () => `rem_native${++sequence}` }), account = await history.ensureAccount('owner');
  const domain = new Competitions({ store: leftStore, createId: () => `rem_pod${++sequence}` }), pod = await domain.createPod(account, { name: 'Removal race Pod', displayName: 'Owner' });
  const service = (store, accounts) => new PodGroupService({ accountHistory: accounts, competitions: new Competitions({ store }), registry: new PodGroupRegistry({ store, now: () => 1000 }) });
  const left = service(leftStore, history), right = service(rightStore, new AccountHistory({ store: rightStore }));
  const created = await left.create('owner', account, input(pod.id, 'remove_native_create', 'PRIVATE_NATIVE_REMOVED')); armed = true;
  const target = { podId: pod.id, id: created.data.entry.id }, expected = { targetAccountId: account, data: { ...target, removed: true } };
  const results = await Promise.all([left.remove('owner', account, target), right.remove('owner', account, target)]);
  assert.deepEqual(results, [expected, expected]); assert.ok(database.conflicts > 0, 'Native removal did not exercise an independent REST 412.');
  const bodies = database.read(`pod-group-v1/${pod.id}/entries.json`); assert.deepEqual(Object.values(bodies), [{ schemaVersion: 1, state: 'erased' }]);
  assert.equal((await right.history('owner', account, { podId: pod.id })).data.entries.length, 0);
});

test('individual removal committed source failures retain fresh demotion leave and account denial precedence', { timeout: 15000 }, async t => {
  for (const failure of [new Error('PRIVATE_COMMITTED_REMOVE'), false, undefined]) for (const loss of ['demotion', 'leave', 'account']) {
    const f = await fixture(), entry = (await f.create('bob')).data.entry; await removalAdmin(f);
    const paths = removalPaths(f, entry.id), remove = f.registry.removePublished.bind(f.registry), entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
    f.registry.removePublished = async (...args) => { await remove(...args); entered.resolve(); await gate.promise; throw failure; };
    const running = f.service.remove('carol', f.accounts.carol, removalArgs(f, entry.id)), rejected = assert.rejects(running, loss === 'account' ? changed : denied); await entered.promise;
    try {
      assert.deepEqual(f.store.values.get(paths.body), { schemaVersion: 1, state: 'erased' });
      if (loss === 'demotion') await removalAdmin(f, 'carol', false);
      if (loss === 'leave') await f.leave('carol');
      if (loss === 'account') { await f.accountHistory.deleteAccount('carol'); await f.accountHistory.ensureAccount('carol'); }
    } finally { gate.resolve(); }
    await rejected; assert.equal(f.store.values.get(paths.locator).state, 'erased');
    assert.deepEqual(await (await freshRemovalService(f)).remove('bob', f.accounts.bob, removalArgs(f, entry.id)), removedReceipt(f, 'bob', entry.id));
  }
});

test('individual removal malformed returned drain receipts remain pending after physical completion', async () => {
  for (const malformed of [undefined, null, { removed: true }]) {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, paths = removalPaths(f, entry.id), remove = f.registry.removePublished.bind(f.registry);
    f.registry.removePublished = async (...args) => { await remove(...args); return malformed; };
    await assert.rejects(f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), error => idSafe([503])(error)
      && /may have applied/i.test(error.message) && /same item/i.test(error.message));
    assert.equal(f.store.values.get(paths.locator).state, 'erased'); assert.deepEqual(f.store.values.get(paths.body), { schemaVersion: 1, state: 'erased' });
    assert.deepEqual(await (await freshRemovalService(f)).remove('bob', f.accounts.bob, removalArgs(f, entry.id)), removedReceipt(f, 'bob', entry.id));
  }
});

test('individual removal rechecks its exact terminal fence after the trailing canonical member wait', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry, paths = removalPaths(f, entry.id);
  const available = f.accountHistory.isAccountAvailable.bind(f.accountHistory); let postDrainAccounts = 0;
  f.accountHistory.isAccountAvailable = async (...args) => { const result = await available(...args);
    if (f.store.values.get(paths.body)?.state === 'erased') postDrainAccounts++; return result; };
  const held = holdOnce(f.competitions, 'readScope', () => postDrainAccounts >= 2, true); t.after(() => { held.release(); held.restore(); });
  const running = f.service.remove('bob', f.accounts.bob, removalArgs(f, entry.id)), rejected = assert.rejects(running, idSafe([503])); await held.entered;
  assert.equal(postDrainAccounts, 2); assert.equal(f.store.values.get(paths.locator).state, 'erased');
  f.store.values.set(paths.locator, { schemaVersion: 1, state: 'open', key: paths.key });
  const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/'), 'Removal enriched a body after the trailing member gate.'); return read(path); };
  held.release(); await rejected;
});

test('individual removal native drain wins over a held concurrent edit without a revision or rollback promise', { timeout: 20000 }, async t => {
  const { PodGroupService } = await import('../src/pod-group-service.js'); let armed = false, puts = 0, lostEditAck = false;
  const entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path }) => {
    if (armed && path.includes('/entries/') && ++puts <= 2) { if (puts === 1) entered.resolve(); if (puts === 2) gate.resolve(); await gate.promise; }
  } }); t.after(() => database.close());
  const writer = (fetchImpl = fetch) => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl }); store.accessToken = async () => 'local-fixture-only'; return store; };
  const leftStore = writer(), rightStore = writer(async (url, options) => { const response = await fetch(url, options);
    if (armed && !lostEditAck && options?.method === 'PUT' && new URL(url).pathname.includes('/entries/') && response.ok) {
      lostEditAck = true; await response.arrayBuffer(); throw new Error('PRIVATE_NATIVE_EDIT_ACK'); } return response; });
  let sequence = 0; const history = new AccountHistory({ store: leftStore, createId: () => `rem_edit${++sequence}` }), account = await history.ensureAccount('owner');
  const domain = new Competitions({ store: leftStore, createId: () => `rem_editpod${++sequence}` }), pod = await domain.createPod(account, { name: 'Removal edit race Pod', displayName: 'Owner' });
  const service = (store, accounts) => new PodGroupService({ accountHistory: accounts, competitions: new Competitions({ store }), registry: new PodGroupRegistry({ store, now: () => 1000 }) });
  const left = service(leftStore, history), right = service(rightStore, new AccountHistory({ store: rightStore }));
  const created = await left.create('owner', account, input(pod.id, 'remove_native_race', 'Original canonical body'));
  const survivor = await left.create('owner', account, input(pod.id, 'remove_native_kept', 'Independent canonical body')); armed = true;
  const target = { podId: pod.id, id: created.data.entry.id };
  const editing = right.reviseOwnById('owner', account, { ...target, requestId: 'remove_race_edit', expectedRevision: 1, content: { text: 'PRIVATE_CONCURRENT_REVISION' } });
  const editResult = Promise.allSettled([editing]); await entered.promise;
  const removed = await left.remove('owner', account, target); assert.deepEqual(removed, { targetAccountId: account, data: { ...target, removed: true } });
  const [edited] = await editResult; assert.equal(edited.status, 'rejected'); assert.ok([409, 503].includes(edited.reason.status)); privateFree(edited.reason);
  assert.ok(database.conflicts > 0, 'Removal/edit race did not exercise native REST 412.');
  assert.equal(await new PodGroupStore({ store: writer() }).resolvePublished(pod.id, target.id), null);
  const page = await left.history('owner', account, { podId: pod.id }); assert.deepEqual(page.data.entries.map(row => row.id), [survivor.data.entry.id]);
});

// Author labels and action hints use request-local canonical Pod context only.
const labelActions = (edit, cancel, remove) => ({ edit, cancel, remove });
async function labelAlias(f, subject, name, podId = f.pod.id) {
  const identityId = await f.competitions.identity(f.accounts[subject]);
  const scope = await f.competitions.readScope('pod', podId), member = Object.values(scope.members).find(row => row.identityId === identityId);
  await f.competitions.setAlias(identityId, podId, member.id, name);
  return { identityId, memberId: member.id };
}

test('author labels show actual Pod aliases on create and history without crossing distinct Pod names', async () => {
  const f = await fixture(); await labelAlias(f, 'bob', 'Bob at Friday');
  const first = await f.create('bob', 'label_first_pod');
  assert.deepEqual(first.data.entry.author, { label: 'Bob at Friday' });
  const secondPod = await f.competitions.createPod(f.accounts.bob, { name: 'Second Pod', displayName: 'Bob at Sunday' });
  const second = await f.service.create('bob', f.accounts.bob, input(secondPod.id, 'label_second_pod'));
  assert.deepEqual(second.data.entry.author, { label: 'Bob at Sunday' });
  const page = await f.history('alice'); assert.equal(page.data.entries[0].id, first.data.entry.id);
  assert.deepEqual(page.data.entries[0].author, { label: 'Bob at Friday' });
  assert.equal(JSON.stringify(page).includes('Bob at Sunday'), false);
});

test('author labels action hints use actual author and current admin roles without granting edit or host authority', async () => {
  const f = await fixture(), message = await f.create('bob', 'label_role_message'), plan = await idMeetup(f, 'bob', 'label_role_plan');
  assert.deepEqual(message.data.entry.actions, labelActions(true, false, true));
  assert.deepEqual(plan.actions, labelActions(true, true, true));
  const admin = await f.history('alice'), ordinary = await f.history('carol');
  for (const row of admin.data.entries) assert.deepEqual(row.actions, labelActions(false, false, true));
  for (const row of ordinary.data.entries) assert.deepEqual(row.actions, labelActions(false, false, false));
  const cancelled = await f.service.cancelOwnById('bob', f.accounts.bob, idArgs(f, plan.id, { requestId: 'label_cancel_plan' }));
  assert.deepEqual(cancelled.data.entry.actions, labelActions(true, false, true));
  await assert.rejects(f.service.cancelOwnById('alice', f.accounts.alice, idArgs(f, plan.id)), idSafe([404]));
});
async function labelDeleteAlias(f, subject) {
  const identityId = await f.competitions.identity(f.accounts[subject]), scope = await f.competitions.readScope('pod', f.pod.id);
  const member = Object.values(scope.members).find(row => row.identityId === identityId);
  await f.competitions.changeDirectory(directory => { delete directory.aliases[`${f.pod.id}_${member.id}`]; return directory; });
  return { identityId, memberId: member.id };
}

for (const status of ['left', 'removed']) {
  test(`author labels preserve an available ${status} author's Pod alias and independent retained content`, async () => {
    const f = await fixture(), entry = (await f.create('bob', 'label_former_keep', 'Retained authored body')).data.entry;
    const author = await labelAlias(f, 'bob', 'Retained Bob alias');
    if (status === 'left') await f.leave('bob');
    else await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'remove', targetId: author.memberId });
    const row = (await f.history('alice')).data.entries.find(row => row.id === entry.id);
    assert.deepEqual(row.author, { label: 'Retained Bob alias' }); assert.equal(row.content.text, 'Retained authored body');
    assert.deepEqual(row.actions, labelActions(false, false, true));
  });
}

for (const status of ['active', 'left', 'removed']) {
  test(`author labels use an honest ${status} missing-alias fallback without inferring deletion`, async () => {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, author = await labelDeleteAlias(f, 'bob');
    if (status === 'left') await f.leave('bob');
    if (status === 'removed') await f.competitions.podMemberAction(f.accounts.alice, f.pod.id, { action: 'remove', targetId: author.memberId });
    const row = (await f.history('alice')).data.entries.find(row => row.id === entry.id);
    assert.deepEqual(row.author, { label: status === 'active' ? 'Pod member unavailable' : 'Former Pod member' });
    assert.equal(row.author.label.includes('Deleted'), false);
  });
}

for (const missing of ['closed', 'missing-profile', 'missing-mapping']) {
  test(`author labels do not recover aliases for a ${missing} canonical identity`, async () => {
    const f = await fixture(), entry = (await f.create('bob')).data.entry, author = await labelAlias(f, 'bob', 'PRIVATE_RETIRED_ALIAS');
    if (missing === 'closed') await f.competitions.eraseAccount(f.accounts.bob);
    else await f.competitions.changeDirectory(directory => {
      if (missing === 'missing-profile') delete directory.identities[author.identityId];
      else for (const key of Object.keys(directory.accounts)) if (directory.accounts[key] === author.identityId) delete directory.accounts[key];
      return directory;
    });
    const before = structuredClone(f.store.values), page = await f.history('alice'), row = page.data.entries.find(row => row.id === entry.id);
    assert.deepEqual(row.author, { label: 'Pod member unavailable' }); privateFree(page);
    assert.deepEqual(f.store.values, before, 'Label lookup repaired or created identity/profile data.');
  });
}

for (const failure of [new Error('PRIVATE_ALIAS_STORAGE'), false, undefined]) {
  test(`author labels fail safely on ${failure === undefined ? 'undefined' : failure === false ? 'falsy' : 'private'} alias-source failure instead of inferring deletion`, async () => {
    const f = await fixture(); await f.create('bob'); const before = structuredClone(f.store.values);
    f.competitions.participantDirectory = async () => { throw failure; };
    await assert.rejects(f.history('alice'), idSafe([503])); assert.deepEqual(f.store.values, before);
  });
}
test('author labels suppress a captured alias when canonical identity closes during the label read', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry; await labelAlias(f, 'bob', 'PRIVATE_CAPTURED_ALIAS');
  const held = holdOnce(f.competitions, 'participantDirectory', () => true, true); t.after(() => { held.release(); held.restore(); });
  const running = f.history('alice'); await held.entered;
  try { await f.competitions.eraseAccount(f.accounts.bob); } finally { held.release(); }
  const page = await running, row = page.data.entries.find(row => row.id === entry.id);
  assert.deepEqual(row.author, { label: 'Pod member unavailable' }); privateFree(page);
});

test('author labels suppress known late identity loss and never enrich a body or name after account gates', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry; await labelAlias(f, 'bob', 'PRIVATE_LATE_ALIAS');
  const held = lateResponseGate(t, f, 'account'), running = f.history('alice'); await held.entered;
  try { await f.competitions.eraseAccount(f.accounts.bob); } finally { held.release(); }
  const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/'), 'Late attribution fetched a body.'); return read(path); };
  f.competitions.name = () => assert.fail('Late attribution fetched a fresh name.');
  f.competitions.participantDirectory = () => assert.fail('Late attribution fetched a fresh alias directory.');
  const page = await running; assert.deepEqual(page.data.entries.find(row => row.id === entry.id).author, { label: 'Pod member unavailable' }); privateFree(page);
});

test('author labels keep a captured alias across a late rename without fetching the replacement name', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry; await labelAlias(f, 'bob', 'Captured Pod alias');
  const held = lateResponseGate(t, f, 'account'), running = f.history('alice'); await held.entered;
  try { await labelAlias(f, 'bob', 'PRIVATE_REPLACEMENT_ALIAS'); } finally { held.release(); }
  f.competitions.name = () => assert.fail('Late rename triggered fresh name work.');
  f.competitions.participantDirectory = () => assert.fail('Late rename triggered alias enrichment.');
  const page = await running; assert.deepEqual(page.data.entries.find(row => row.id === entry.id).author, { label: 'Captured Pod alias' }); privateFree(page);
});

test('author labels downgrade foreign removal hints after admin demotion during the final account wait', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry; await removalAdmin(f);
  const held = lateResponseGate(t, f, 'account'), running = f.history('carol'); await held.entered;
  try { await removalAdmin(f, 'carol', false); } finally { held.release(); }
  const row = (await running).data.entries.find(row => row.id === entry.id);
  assert.deepEqual(row.author, { label: 'Bob' }); assert.deepEqual(row.actions, labelActions(false, false, false));
});

test('author labels remain bounded to distinct authors on one physical page without refill', async () => {
  const f = await fixture(), created = [];
  for (let index = 0; index < 23; index++) { f.tick(); created.push((await f.create(index < 20 ? 'bob' : 'carol', `label_bound_${String(index).padStart(3, '0')}`)).data.entry); }
  const directory = f.competitions.participantDirectory.bind(f.competitions), name = f.competitions.name.bind(f.competitions), requested = []; let names = 0;
  f.competitions.participantDirectory = async (scope, auth, participants) => { requested.push([...participants]); return directory(scope, auth, participants); };
  f.competitions.name = (...args) => { names++; return name(...args); }; f.store.pages = [];
  const page = await f.history('alice', { limit: 20 });
  assert.deepEqual(page.data.entries.map(row => row.id), created.slice(0, 20).map(row => row.id)); assert.ok(page.data.nextCursor);
  assert.equal(f.store.pages.length, 1); assert.equal(names, 1, 'Repeated rows repeated canonical name work.');
  assert.equal(requested.length, 1); assert.equal(requested[0].length, 1, 'The bounded page requested off-page or duplicate authors.');
  assert.ok(page.data.entries.every(row => row.author.label === 'Bob'));
});

test('author labels preserve physical continuation when a captured author closes without refilling from later rows', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.create('bob', 'label_closed_first'); f.tick(); const next = await f.create('carol', 'label_survivor_next');
  const held = lateResponseGate(t, f, 'account'), running = f.history('alice', { limit: 1 }); await held.entered;
  try { await f.registry.closeAuthor(f.accounts.bob); } finally { held.release(); }
  f.store.pages = []; const page = await running;
  assert.deepEqual(page.data.entries, []); assert.ok(page.data.nextCursor); assert.equal(f.store.pages.length, 0);
  const later = await f.history('alice', { limit: 1, cursor: page.data.nextCursor }); assert.equal(later.data.entries[0].id, next.data.entry.id);
  assert.deepEqual(later.data.entries[0].author, { label: 'Carol' });
});
test('author labels formerly missing alias does not retain Former after a rejoin during final account waits', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = (await f.create('bob')).data.entry; await labelDeleteAlias(f, 'bob'); await f.leave('bob');
  const held = lateResponseGate(t, f, 'account'), running = f.history('alice'); await held.entered;
  try { await f.competitions.joinPod(f.accounts.bob, f.invite.token, { displayName: 'PRIVATE_REJOIN_ALIAS' }); } finally { held.release(); }
  f.competitions.name = () => assert.fail('A late rejoin acquired a new name.'); f.competitions.participantDirectory = () => assert.fail('A late rejoin acquired aliases.');
  const page = await running; assert.deepEqual(page.data.entries.find(row => row.id === entry.id).author, { label: 'Pod member unavailable' }); privateFree(page);
});

test('author labels late fixed-identity observation denies requester closure with mixed own and foreign rows', { timeout: 5000 }, async () => {
  const f = await fixture(); await f.create('alice', 'label_requester_own'); await f.create('bob', 'label_requester_foreign');
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry), identity = f.competitions.identity.bind(f.competitions); let armed = false, erased = false;
  f.registry.finalizeMemberResponse = (...args) => { armed = true; return finalize(...args); };
  f.competitions.identity = async (accountId, ...args) => {
    if (armed && !erased && accountId === f.accounts.alice) { erased = true; await f.competitions.eraseAccount(accountId); }
    return identity(accountId, ...args);
  };
  await assert.rejects(f.history('alice'), denied); assert.equal(erased, true);
});
async function labelScopedFixture(t) {
  const { CompetitionIdentityStore } = await import('../src/competition-identity-store.js'), { PodGroupService } = await import('../src/pod-group-service.js');
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
  store.accessToken = async () => 'local-fixture-only'; let sequence = 0;
  const accountHistory = new AccountHistory({ store, createId: () => `label_account${++sequence}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol']) accounts[subject] = await accountHistory.ensureAccount(subject);
  const identities = new CompetitionIdentityStore({ store, createId: () => `label_identity${++sequence}` });
  const competitions = new Competitions({ store, identityStore: identities, createId: () => `label_pod${++sequence}` });
  const pod = await competitions.createPod(accounts.alice, { name: 'Scoped labels Pod', displayName: 'Alice' }), invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject === 'bob' ? 'Bob' : 'Carol' });
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), point = new PodGroupStore({ store }), service = new PodGroupService({ accountHistory, competitions, registry });
  return { database, store, accounts, accountHistory, identities, competitions, pod, invite, registry, point, service,
    create: (subject, request = 'label_scoped_01') => service.create(subject, accounts[subject], input(pod.id, request)),
    history: (subject = 'alice', options = {}) => service.history(subject, accounts[subject], { podId: pod.id, ...options }),
    leave: subject => competitions.podMemberAction(accounts[subject], pod.id, { action: 'leave' }) };
}

test('author labels scoped native mode resolves only requested Pod aliases with the real identity store', { timeout: 20000 }, async t => {
  const f = await labelScopedFixture(t), author = await labelAlias(f, 'bob', 'Scoped Friday Bob');
  const otherPod = await f.competitions.createPod(f.accounts.bob, { name: 'Scoped second Pod', displayName: 'PRIVATE_SCOPED_OTHER_ALIAS' });
  const first = await f.create('bob', 'label_scoped_first'); await f.create('bob', 'label_scoped_second');
  const scopeProfile = f.identities.scopeProfile.bind(f.identities), profiles = [];
  f.identities.scopeProfile = async (...args) => { profiles.push(structuredClone(args)); return scopeProfile(...args); }; f.database.calls.splice(0);
  const page = await f.history('alice'); assert.equal(page.data.entries.length, 2); assert.equal(page.data.entries[0].id, first.data.entry.id);
  for (const row of page.data.entries) { assert.deepEqual(row.author, { label: 'Scoped Friday Bob' }); assert.deepEqual(row.actions, labelActions(false, false, true));
    assert.deepEqual(Object.keys(row.author), ['label']); assert.deepEqual(Object.keys(row.actions).sort(), ['cancel', 'edit', 'remove']); }
  const names = profiles.filter(([, , participants]) => participants.length > 0);
  assert.deepEqual(names, [[author.identityId, f.pod.id, [author.memberId]]]);
  assert.equal(f.database.calls.some(call => call.path.endsWith('/competitions/directory.json')), false);
  assert.equal(JSON.stringify(page).includes(otherPod.id), false); privateFree(page);
});

test('Discussions keeps scoped Pod lookups independent of the shared directory', { timeout: 20000 }, async t => {
  const f = await labelScopedFixture(t);
  const saved = await f.create('bob');
  f.database.calls.splice(0);
  const page = await f.service.openDiscussions('alice', { podId: f.pod.id, limit: 1 });
  assert.deepEqual(page.data.entries.map(row => [row.id, row.author.label]), [[saved.data.entry.id, 'Bob']]);
  assert.equal(f.database.calls.some(call => call.path.endsWith('/competitions/directory.json')), false);
});

test('author labels scoped native mode retains former aliases and uses honest missing or closed identity fallbacks', { timeout: 20000 }, async t => {
  const f = await labelScopedFixture(t), author = await labelAlias(f, 'bob', 'Scoped retained Bob'), entry = (await f.create('bob')).data.entry;
  await f.leave('bob'); assert.deepEqual((await f.history()).data.entries[0].author, { label: 'Scoped retained Bob' });
  await f.store.update(`competitions-v2/identities/${author.identityId}.json`, current => {
    const next = structuredClone(current); delete next.aliases[f.pod.id][author.memberId]; return next;
  });
  assert.deepEqual((await f.history()).data.entries[0].author, { label: 'Former Pod member' });
  await f.identities.eraseAccount(f.accounts.bob);
  const page = await f.history(), row = page.data.entries.find(row => row.id === entry.id);
  assert.deepEqual(row.author, { label: 'Pod member unavailable' }); assert.equal(JSON.stringify(page).includes('Scoped retained Bob'), false);
});

test('author labels scoped native mode suppresses captured aliases after erasure during final account waits', { timeout: 20000 }, async t => {
  const f = await labelScopedFixture(t), entry = (await f.create('bob')).data.entry; await labelAlias(f, 'bob', 'PRIVATE_SCOPED_CAPTURED_ALIAS');
  const held = lateResponseGate(t, f, 'account'), running = f.history(); await held.entered;
  try { await f.identities.eraseAccount(f.accounts.bob); } finally { held.release(); }
  const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/'), 'Scoped late label finalization fetched a body.'); return read(path); };
  f.competitions.participantDirectory = () => assert.fail('Scoped finalization requested aliases.'); f.competitions.name = () => assert.fail('Scoped finalization selected a new name.');
  const page = await running; assert.deepEqual(page.data.entries.find(row => row.id === entry.id).author, { label: 'Pod member unavailable' }); privateFree(page);
});

test('author labels scoped native profile outages remain failures rather than deleted-player evidence', { timeout: 20000 }, async t => {
  const f = await labelScopedFixture(t); await f.create('bob');
  for (const failure of [new Error('PRIVATE_SCOPED_PROFILE'), false, undefined]) {
    f.identities.scopeProfile = async () => { throw failure; }; await assert.rejects(f.history(), idSafe([503]));
  }
});
async function labelWitness(f) {
  const identityId = await f.competitions.identity(f.accounts.bob), scope = await f.competitions.readScope('pod', f.pod.id);
  const participantId = Object.values(scope.members).find(row => row.identityId === identityId).id;
  return { identityId, participantId, label: 'Bob' };
}

test('author labels projected handles bind requester Pod purpose and registry before alias acquisition and burn attempts', async () => {
  const f = await fixture(); await f.create('bob'); const witness = await labelWitness(f);
  for (const binding of ['requester', 'Pod', 'purpose']) {
    const raw = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
    await assert.rejects(f.registry.projectMemberAuthors(binding === 'requester' ? f.accounts.alice : f.accounts.bob,
      binding === 'Pod' ? 'pod_other' : f.pod.id, binding === 'purpose' ? 'create' : 'history', raw, () => assert.fail('Wrong binding acquired aliases.')), { status: 400 });
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', raw), { status: 400 });
  }
  const raw = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id), acquire = owners => new Map(owners.map(owner => [owner, witness]));
  await assert.rejects(new PodGroupRegistry({ store: f.store }).projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', raw, acquire), { status: 400 });
  const projected = await f.registry.projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', raw, acquire);
  assert.deepEqual(Object.keys(projected), []); assert.equal(JSON.stringify(projected), '{}');
  await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', raw), { status: 400 });
  await assert.rejects(new PodGroupRegistry({ store: f.store }).finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', projected, () => new Map()), { status: 400 });
  const result = await f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', projected, fixed => new Map([...fixed].map(([owner]) => [owner, 'Bob'])));
  assert.deepEqual(result.entries[0].author, { label: 'Bob' });
  await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', projected), { status: 400 });
});

test('author labels projection consumes before alias awaits and rejects reentry or replay after failure', { timeout: 5000 }, async t => {
  for (const fail of [false, true]) {
    const f = await fixture(); await f.create('bob'); const witness = await labelWitness(f), raw = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
    const entered = deferred(), gate = deferred(); t.after(() => gate.resolve());
    const running = f.registry.projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', raw, async owners => {
      entered.resolve(); await gate.promise; if (fail) throw new Error('PRIVATE_ACQUIRE'); return new Map(owners.map(owner => [owner, witness]));
    }), rejected = fail ? assert.rejects(running, error => error.message === 'PRIVATE_ACQUIRE') : null; await entered.promise;
    await assert.rejects(f.registry.projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', raw, () => assert.fail('Projection reentry acquired aliases.')), { status: 400 });
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', raw), { status: 400 }); gate.resolve();
    if (fail) await rejected; else {
      const projected = await running; await assert.rejects(f.registry.projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', projected, () => assert.fail('A projected handle acquired twice.')), { status: 400 });
      await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', projected), { status: 400 });
    }
  }
});

test('author labels projected finalization cannot introduce replacement names or omit mandatory confirmation including empty pages', async () => {
  for (const empty of [false, true]) {
    const f = await fixture(); if (!empty) await f.create('bob'); const witness = await labelWitness(f);
    const acquire = owners => new Map(owners.map(owner => [owner, witness]));
    const raw = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id);
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', raw, () => assert.fail('Unprojected response confirmed authors.')), { status: 400 });
    const fresh = await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id), projected = await f.registry.projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', fresh, acquire);
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', projected), { status: 400 });
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', projected, () => new Map()), { status: 400 });
    if (!empty) {
      const candidate = await f.registry.projectMemberAuthors(f.accounts.bob, f.pod.id, 'history', await f.registry.prepareMemberHistory(f.accounts.bob, f.pod.id), acquire);
      await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', candidate,
        fixed => new Map([...fixed].map(([owner]) => [owner, 'PRIVATE_NEW_NAME']))), idSafe([503]));
      await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.bob, f.pod.id, 'history', candidate), { status: 400 });
    }
  }
});
test('author labels late requester authority denial outranks concurrent registry Pod closure', async () => {
  const f = await fixture(); await f.create('alice', 'label_precedence_own', 'PRIVATE_REQUESTER_BODY'); await f.create('bob', 'label_precedence_other', 'PRIVATE_OTHER_BODY');
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry), identity = f.competitions.identity.bind(f.competitions); let armed = false, erased = false;
  f.registry.finalizeMemberResponse = (...args) => { armed = true; return finalize(...args); };
  f.competitions.identity = async (accountId, ...args) => {
    if (armed && !erased && accountId === f.accounts.alice) {
      erased = true; await f.competitions.eraseAccount(accountId); await f.registry.closePod(f.pod.id);
    }
    return identity(accountId, ...args);
  };
  await assert.rejects(f.history('alice'), error => { privateFree(error); return denied(error) && !String(error.message).includes('PRIVATE'); });
  assert.equal(erased, true);
});
for (const shape of ['foreign-only', 'own-first-mixed', 'empty']) {
  test(`author labels P2 healthy ${shape} confirmation observes the requester once after all foreign authors`, async () => {
    const f = await fixture();
    if (shape === 'own-first-mixed') { await f.create('alice', 'label_p2_order_own'); f.tick(); }
    if (shape !== 'empty') await f.create('bob', 'label_p2_order_other');
    const finalize = f.registry.finalizeMemberResponse.bind(f.registry), identity = f.competitions.identity.bind(f.competitions), observed = []; let armed = false;
    f.registry.finalizeMemberResponse = (...args) => { armed = true; return finalize(...args); };
    f.competitions.identity = async (...args) => { if (armed) { observed.push(args[0]); assert.equal(args.length, 1, 'Final confirmation attempted identity creation.'); } return identity(...args); };
    const page = await f.history('alice'); assert.equal(page.data.entries.length, shape === 'empty' ? 0 : shape === 'foreign-only' ? 1 : 2);
    assert.deepEqual(observed, shape === 'empty' ? [f.accounts.alice] : [f.accounts.bob, f.accounts.alice]);
  });
}
async function labelReplaceRequesterIdentity(f) {
  const originalIdentity = await f.competitions.identity(f.accounts.alice);
  await f.competitions.joinPod(f.accounts.stranger, f.invite.token, { displayName: 'PRIVATE_REPLACEMENT_MEMBER' });
  const replacementIdentity = await f.competitions.identity(f.accounts.stranger);
  assert.notEqual(replacementIdentity, originalIdentity);
  // Simulate an identity remap in the disposable canonical backing record. The
  // replacement identity and Pod membership were created by real domain APIs.
  await f.competitions.changeDirectory(directory => {
    const oldKey = Object.keys(directory.accounts).find(key => directory.accounts[key] === originalIdentity);
    const replacementKey = Object.keys(directory.accounts).find(key => directory.accounts[key] === replacementIdentity);
    assert.ok(oldKey && replacementKey); delete directory.accounts[replacementKey];
    directory.accounts[oldKey] = replacementIdentity; directory.identities[replacementIdentity].accountKey = oldKey;
    return directory;
  });
  assert.equal(await f.competitions.identity(f.accounts.alice), replacementIdentity);
  return replacementIdentity;
}

for (const shape of ['foreign-only', 'own-first-mixed']) for (const change of ['closure', 'replacement']) {
  test(`author labels P2 corrected ${shape} denies requester ${change} during a held foreign identity lookup`, { timeout: 5000 }, async t => {
    const f = await fixture();
    if (shape === 'own-first-mixed') { await f.create('alice', 'label_p2_lifecycle_own', 'PRIVATE_OWN_CONTEXT'); f.tick(); }
    await f.create('bob', 'label_p2_lifecycle_foreign', 'PRIVATE_FOREIGN_CONTEXT');
    const finalize = f.registry.finalizeMemberResponse.bind(f.registry); let armed = false;
    f.registry.finalizeMemberResponse = (...args) => { armed = true; return finalize(...args); };
    const held = holdOnce(f.competitions, 'identity', accountId => armed && accountId === f.accounts.bob, true); t.after(() => { held.release(); held.restore(); });
    const running = f.history('alice'), rejected = assert.rejects(running, error => { privateFree(error); return denied(error) && !String(error.message).includes('PRIVATE'); });
    await held.entered;
    try { if (change === 'closure') await f.competitions.eraseAccount(f.accounts.alice); else await labelReplaceRequesterIdentity(f); }
    finally { held.release(); }
    await rejected;
  });
}

test('author labels P2 corrected requester denial outranks a foreign identity read failure after a held lookup', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.create('bob', 'label_p2_failure_foreign', 'PRIVATE_FOREIGN_CONTEXT');
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry), identity = f.competitions.identity.bind(f.competitions), entered = deferred(), gate = deferred();
  let armed = false, held = false; t.after(() => gate.resolve());
  f.registry.finalizeMemberResponse = (...args) => { armed = true; return finalize(...args); };
  f.competitions.identity = async (...args) => {
    const result = await identity(...args);
    if (armed && !held && args[0] === f.accounts.bob) { held = true; entered.resolve(); await gate.promise; throw new Error('PRIVATE_FOREIGN_LOOKUP'); }
    return result;
  };
  const running = f.history('alice'), rejected = assert.rejects(running, error => { privateFree(error); return denied(error) && !String(error.message).includes('PRIVATE'); });
  await entered.promise; try { await f.competitions.eraseAccount(f.accounts.alice); } finally { gate.resolve(); }
  await rejected;
});
test('member history returns the validated physical revision across an ordinary edit and a fresh read picks up that edit', { timeout: 5000 }, async t => {
  const f = await fixture(), saved = await f.create('alice', 'captured_revision_01', 'First revision');
  const held = holdOnce(f.store, 'page', path => path.endsWith('/entries.json'), true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.history('bob'); await held.entered;
  await f.registry.revise(f.scope('alice', 'captured_revision_01'), {
    requestId: 'captured_revision_02', expectedRevision: 1, content: { text: 'Second revision' } });
  held.release();
  const [first] = (await pending).data.entries;
  assert.equal(first.id, saved.data.entry.id); assert.equal(first.revision, 1); assert.equal(first.content.text, 'First revision');
  const [next] = (await f.history('bob')).data.entries;
  assert.equal(next.id, first.id); assert.equal(next.revision, 2); assert.equal(next.content.text, 'Second revision');
});

test('member history reads bodies only in the bounded physical page while direct registry history keeps its publication reads', async () => {
  const f = await fixture(); await f.create('alice', 'single_page_row1'); f.tick(); await f.create('bob', 'single_page_row2');
  const read = f.store.read.bind(f.store), directBodyReads = [];
  f.store.read = async path => { if (path.includes('/entries/')) directBodyReads.push(path); return read(path); };
  f.store.pages = [];
  assert.equal((await f.history('bob')).data.entries.length, 2);
  assert.equal(f.store.pages.length, 1); assert.deepEqual(directBodyReads, []);
  assert.equal((await f.registry.history(f.pod.id)).entries.length, 2); assert.equal(directBodyReads.length, 4);
});

for (const change of ['missing locator', 'erased point', 'changed key']) {
  test('member history preserves the original physical placement when a sibling waits: ' + change, { timeout: 5000 }, async t => {
    const f = await fixture(), scope = f.scope('alice', 'pinned_history_A');
    const first = (await f.create('alice', 'pinned_history_A', 'Original A')).data.entry;
    f.tick(); const second = (await f.create('bob', 'pinned_history_B', 'Sibling B')).data.entry;
    f.tick(); const third = (await f.create('carol', 'pinned_history_C', 'Continuation C')).data.entry;
    const path = 'pod-group-v1/' + f.pod.id + '/locators/' + first.id + '.json';
    const held = holdOnce(f.store, 'read', key => key.endsWith('/locators/' + second.id + '.json'), true);
    t.after(() => { held.release(); held.restore(); });
    const pending = f.history('bob', { limit: 2 }); await held.entered;
    if (change === 'missing locator') f.store.values.delete(path);
    if (change === 'erased point') await f.point.erase(scope);
    if (change === 'changed key') {
      const otherStore = new MemoryStore(), independent = new PodGroupRegistry({ store: otherStore, now: () => 9000 });
      await independent.stage(scope, { text: 'PRIVATE_REPLACEMENT' }); await independent.publish(scope, 1);
      const replacement = otherStore.values.get(path), body = 'pod-group-v1/' + f.pod.id + '/entries/' + replacement.key + '.json';
      assert.notEqual(replacement.key, f.store.values.get(path).key);
      f.store.values.set(path, structuredClone(replacement)); f.store.values.set(body, structuredClone(otherStore.values.get(body)));
      const original = f.store.read.bind(f.store);
      const bodyReads = [];
      f.store.read = async key => { if (key === body) bodyReads.push(key); return original(key); };
      held.release();
      await assert.rejects(pending, error => error.status === 503 && !error.message.includes('PRIVATE')); assert.deepEqual(bodyReads, []);
    } else {
      held.release();
      const page = (await pending).data; assert.deepEqual(page.entries.map(row => row.id), [second.id]); assert.ok(page.nextCursor);
      assert.deepEqual((await f.history('bob', { limit: 2, cursor: page.nextCursor })).data.entries.map(row => row.id), [third.id]);
    }
  });
}

test('member history treats a private or falsy storage failure after capture as a failure', async () => {
  for (const failure of [undefined, false, new Error('PRIVATE_READ_FAILURE')]) {
    const f = await fixture(), first = (await f.create('alice')).data.entry, read = f.store.read.bind(f.store);
    let observations = 0;
    f.store.read = async path => {
      if (path.endsWith('/locators/' + first.id + '.json') && ++observations === 2) throw failure;
      return read(path);
    };
    await assert.rejects(f.history('bob'), error => error.status === 503 && !error.message.includes('PRIVATE')); assert.equal(observations, 2);
  }
});

test('member history cannot substitute an untrusted high-level candidate page for its physical source', async t => {
  const f = await fixture(), first = (await f.create('alice', 'untrusted_page_1', 'Canonical text')).data.entry;
  const original = PodGroupStore.prototype.historyCandidates;
  t.after(() => { PodGroupStore.prototype.historyCandidates = original; });
  PodGroupStore.prototype.historyCandidates = async function(...args) {
    const result = await original.apply(this, args); result.candidates[0].entry.content.text = 'PRIVATE_SUBSTITUTED_TEXT';
    return result;
  };
  const answer = (await f.history('bob')).data; assert.equal(answer.entries[0].id, first.id);
  assert.equal(answer.entries[0].content.text, 'Canonical text'); privateFree(answer);
});

test('member history pins the source page key and cursor before a locator waits', { timeout: 5000 }, async t => {
  const f = await fixture(), first = (await f.create('alice', 'mutable_history_row')).data.entry;
  f.tick(); const second = (await f.create('bob', 'mutable_history_sibling')).data.entry;
  const page = f.store.page.bind(f.store);
  let returned;
  f.store.page = async (...args) => (returned = await page(...args));
  const locatorPath = 'pod-group-v1/' + f.pod.id + '/locators/' + first.id + '.json';
  const held = holdOnce(f.store, 'read', path => path === locatorPath);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.history('bob', { limit: 1 }); await held.entered;
  const replacement = 'i_0000000000009000_' + first.id;
  returned.items[0].key = replacement; returned.nextCursor = replacement;
  held.release();
  const result = (await pending).data;
  assert.deepEqual(result.entries.map(row => row.id), [first.id]); assert.ok(result.nextCursor);
  assert.deepEqual((await f.history('bob', { limit: 1, cursor: result.nextCursor })).data.entries.map(row => row.id), [second.id]);
});

test('member history captures rows from the original point store when registry metadata has a separate reader', async () => {
  const f = await fixture(), saved = (await f.create('alice', 'same_point_history', 'Original point')).data.entry;
  const other = new MemoryStore(), replacement = new PodGroupRegistry({ store: other, now: () => saved.createdAt });
  const scope = f.scope('alice', 'same_point_history');
  await replacement.stage(scope, { text: 'Different source' }); await replacement.publish(scope, 1);
  f.registry.store = other;
  const result = (await f.history('bob')).data;
  assert.equal(result.entries[0].id, saved.id); assert.equal(result.entries[0].content.text, 'Original point');
});

for (const loss of ['membership', 'account']) {
  test('member history requester ' + loss + ' loss outranks a falsy point failure after capture', { timeout: 5000 }, async t => {
    const f = await fixture(), first = (await f.create('alice')).data.entry;
    const read = f.store.read.bind(f.store), entered = deferred(), gate = deferred();
    let reads = 0; t.after(() => gate.resolve());
    f.store.read = async path => {
      if (path.endsWith('/locators/' + first.id + '.json') && ++reads === 2) {
        entered.resolve(); await gate.promise; throw undefined;
      }
      return read(path);
    };
    const rejected = assert.rejects(f.history('bob'), loss === 'membership' ? denied : changed);
    await entered.promise;
    if (loss === 'membership') await f.leave('bob');
    else { await f.accountHistory.deleteAccount('bob'); await f.accountHistory.ensureAccount('bob'); }
    gate.resolve(); await rejected;
  });
}

// Each fixture below starts with one registered contribution and two literal refs.
function messageEnrollmentPaths(f, id) {
  const paths = [...f.store.values.keys()].filter(path => path.startsWith('pod-group-registry-v1/'));
  const authorBucket = paths.find(path => path.includes('/author_') && path.includes('/buckets/'));
  const podBucket = paths.find(path => path.startsWith('pod-group-registry-v1/' + f.pod.id + '/buckets/'));
  assert.ok(authorBucket && podBucket);
  const authorHead = authorBucket.split('/buckets/')[0] + '/head.json';
  return { authorHead, authorBucket, podBucket, locator: removalPaths(f, id).locator };
}

test('history enrollment reads the original author tuple once and still checks the Pod tuple at every boundary', async () => {
  const f = await fixture(), row = (await f.create('alice')).data.entry, paths = messageEnrollmentPaths(f, row.id);
  const original = f.store.read.bind(f.store), reads = [];
  f.store.read = path => { reads.push(path); return original(path); };
  const result = (await f.history('bob')).data;
  assert.deepEqual(result.entries.map(entry => entry.id), [row.id]);
  assert.equal(reads.filter(path => path === paths.authorBucket).length, 1);
  assert.equal(reads.filter(path => path === paths.authorHead).length, 6);
  assert.equal(reads.filter(path => path === paths.podBucket).length, 5);
  assert.equal(reads.filter(path => path === paths.locator).length, 3);
});

for (const side of ['authorBucket', 'podBucket']) {
  test('history enrollment rejects a malformed initial literal reference in ' + side, async () => {
    const f = await fixture(), row = (await f.create('alice')).data.entry;
    const bucket = f.store.values.get(messageEnrollmentPaths(f, row.id)[side]);
    const ref = Object.keys(bucket.refs)[0]; bucket.refs[ref].ownerId = f.accounts.carol;
    await assert.rejects(f.history('bob'), error => error.code === 'GROUP_REGISTRY_STORAGE' && error.status === 503);
  });
}

for (const action of ['author drain', 'Pod close']) {
  test('history enrollment observes ' + action + ' after the final author head captured active', { timeout: 5000 }, async t => {
    const f = await fixture(), row = (await f.create('alice')).data.entry, paths = messageEnrollmentPaths(f, row.id);
    let locators = 0;
    const held = holdOnce(f.store, 'read', path => {
      if (path === paths.locator) locators++;
      return locators === 3 && path === paths.authorHead;
    }, true);
    t.after(() => { held.release(); held.restore(); });
    const pending = f.history('bob');
    const deniedPage = action === 'Pod close' ? assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED' }) : null;
    await held.entered;
    if (action === 'author drain') {
      assert.equal((await f.registry.eraseAuthor(f.accounts.alice)).erased, true);
      const bucket = f.store.values.get(paths.podBucket);
      assert.equal(bucket.state, 'active'); assert.equal(Object.values(bucket.refs)[0].state, 'erased');
    } else await f.registry.closePod(f.pod.id);
    held.release();
    if (deniedPage) await deniedPage;
    else assert.deepEqual((await pending).data.entries, []);
  });
}

test('history enrollment keeps individual point removal effective when both raw tuples remain active', { timeout: 5000 }, async t => {
  const f = await fixture(), row = (await f.create('alice')).data.entry, paths = messageEnrollmentPaths(f, row.id);
  let locators = 0;
  const held = holdOnce(f.store, 'read', path => path === paths.locator && ++locators === 3);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.history('bob'); await held.entered;
  await f.service.remove('alice', f.accounts.alice, removalArgs(f, row.id));
  for (const path of [paths.authorBucket, paths.podBucket]) {
    const bucket = f.store.values.get(path); assert.equal(bucket.state, 'active');
    assert.equal(Object.values(bucket.refs)[0].ownerId, f.accounts.alice);
  }
  held.release(); assert.deepEqual((await pending).data.entries, []);
});

for (const outcome of ['closed author', 'closed Pod', 'former requester']) {
  test('history enrollment preserves ' + outcome + ' precedence after a falsy admission read', async () => {
    const f = await fixture(), row = (await f.create('alice')).data.entry, paths = messageEnrollmentPaths(f, row.id);
    const read = f.store.read.bind(f.store); let locators = 0;
    f.store.read = async path => {
      if (path === paths.locator && ++locators === 2) {
        if (outcome === 'closed author') await f.registry.closeAuthor(f.accounts.alice);
        else await f.registry.closePod(f.pod.id);
        if (outcome === 'former requester') await f.leave('bob');
        throw false;
      }
      return read(path);
    };
    if (outcome === 'closed author') assert.deepEqual((await f.history('bob')).data.entries, []);
    else await assert.rejects(f.history('bob'), outcome === 'closed Pod' ? { code: 'GROUP_REGISTRY_CLOSED' } : denied);
    assert.equal(locators, 2);
  });
}

test('Pod moderator may remove content and handle reports but cannot edit other authors or act after revocation', async () => {
  const f = await fixture(), podId = f.pod.id, { service, competitions, accounts } = f;
  const targetId = (await competitions.getPod(accounts.carol, podId)).me;
  const set = enabled => competitions.podMemberAction(accounts.alice, podId, { action: 'moderator', targetId, enabled });
  const message = (await f.create('bob', 'moderator_message')).data.entry;
  const post = (await service.createFeed('bob', accounts.bob, { podId, kind: 'post', createRequestId: 'moderator_post', content: { text: 'Post' } })).data.entry;
  const report = (await service.submitReport('alice', accounts.alice, { podId, id: message.id,
    requestId: 'moderator_report', observedRevision: 1, reason: 'privacy' })).data.report;
  const open = () => service.openReport('carol', accounts.carol, { podId, reportId: report.id });
  await assert.rejects(open(), denied);
  await set(true);
  const rows = (await service.openDiscussions('carol', { podId })).data.entries;
  assert.equal(rows.length, 2);
  for (const row of rows) assert.deepEqual(row.actions, { edit: false, cancel: false, remove: true });
  await assert.rejects(service.reviseOwnById('carol', accounts.carol, { podId, id: message.id, expectedRevision: 1,
    requestId: 'moderator_edit', content: { text: 'Overwritten' } }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.equal((await service.reviewReports('carol', accounts.carol, { podId })).data.reports[0].id, report.id);
  assert.equal((await open()).data.report.source.text, message.content.text);
  const held = holdOnce(f.registry, 'reportSourceRevision', () => true, true);
  const pending = assert.rejects(open(), denied);
  await held.entered;
  try { assert.equal((await set(false)).audit.at(-1).action, 'moderator_removed'); }
  finally { held.release(); }
  await pending;
  const remove = () => service.removeFeed('carol', accounts.carol, { podId, id: post.id });
  const decide = () => service.decideReport('carol', accounts.carol, { podId, reportId: report.id, decision: 'remove', expectedRevision: 1 });
  await assert.rejects(remove(), denied);
  await assert.rejects(decide(), denied);
  await set(true);
  assert.equal((await remove()).data.removed, true);
  assert.equal((await decide()).data.report.state, 'removed');
});

test('post reports export only the safe reference and a moderator removes the exact reported revision', async () => {
  const f = await fixture(), podId = f.pod.id, { service, competitions, accounts } = f;
  const targetId = (await competitions.getPod(accounts.carol, podId)).me;
  await competitions.podMemberAction(accounts.alice, podId, { action: 'moderator', targetId, enabled: true });
  const post = (await service.createFeed('bob', accounts.bob, { podId, kind: 'post', createRequestId: 'report_root_post',
    content: { text: 'PRIVATE canonical post' } })).data.entry;
  const input = { podId, id: post.id, observedRevision: 1, reason: 'spam', requestId: 'report_root_post_reason' };
  const { id: reportId } = (await service.submitReport('alice', accounts.alice, input)).data.report;
  const { PodGroupOwnedExportService } = await import('../src/pod-group-owned-export-service.js');
  const owned = new PodGroupOwnedExportService(f);
  const page = await owned.exportPage('alice', accounts.alice, { includeReports: true });
  const exported = page.data.entries.find(entry => entry.id === reportId);
  assert.equal(exported.sourceId, post.id);
  privateFree(exported);
  const detail = (await service.openReport('carol', accounts.carol, { podId, reportId })).data.report;
  assert.equal(detail.kind, 'post');
  assert.deepEqual(detail.source, { state: 'current', revision: 1, text: post.content.text });
  await service.editFeed('bob', accounts.bob, { podId, id: post.id, expectedRevision: 1, requestId: 'report_post_change',
    content: { text: 'Updated text' } });
  const remove = expectedRevision => service.decideReport('carol', accounts.carol, { podId, reportId, decision: 'remove', expectedRevision });
  await assert.rejects(remove(1), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal((await remove(2)).data.report.state, 'removed');
  assert.deepEqual((await service.openFeed('alice', { podId })).data.entries, [{ id: post.id, kind: 'post', removed: true }]);
});

test('admin demotion during the final report source revision check suppresses private detail', { timeout: 5000 }, async () => {
  const f = await fixture(), podId = f.pod.id;
  const { id } = (await f.create('bob', 'admin_late_report', 'PRIVATE detail')).data.entry;
  const { report } = (await f.service.submitReport('alice', f.accounts.alice, {
    podId, id, observedRevision: 1, reason: 'privacy', requestId: 'report_admin_late',
  })).data;
  await removalAdmin(f);
  const open = () => f.service.openReport('carol', f.accounts.carol, { podId, reportId: report.id });
  assert.equal((await open()).data.report.source.text, 'PRIVATE detail');
  const held = holdOnce(f.registry, 'reportSourceRevision', () => true, true);
  const pending = assert.rejects(open(), denied);
  await held.entered;
  try { await removalAdmin(f, 'carol', false); } finally { held.release(); }
  await pending;
  await assert.rejects(open(), denied);
});

test('since-joining filters history and old reports, edits, retries and meetup actions while preserving moderator review', async () => {
  const f = await fixture({ podOwnershipEnabled: true }), podId = f.pod.id;
  const { service, competitions, accounts } = f;
  const old = (await f.create('bob')).data.entry;
  const plan = (await service.create('alice', accounts.alice, { podId, kind: 'meetup', createRequestId: 'plan_earlier', content: meetup() })).data.entry;
  const submission = { podId, id: old.id, observedRevision: 1, reason: 'privacy', requestId: 'old_report_1' };
  const report = (await service.submitReport('alice', accounts.alice, submission)).data.report;
  await f.leave('bob');
  await competitions.podMemberAction(accounts.alice, podId, { action: 'history', historyPolicy: 'since-joining' });
  const invite = await competitions.invite(accounts.alice, 'pod', podId);
  await competitions.joinPod(accounts.bob, invite.token, { displayName: 'Bob' });
  f.tick();
  const fresh = (await f.create('bob', 'fresh_0001')).data.entry;
  const deniedRoot = { code: 'GROUP_CONTENT_UNAVAILABLE' };
  assert.deepEqual((await f.history('bob')).data.entries.map(row => row.id), [fresh.id]);
  const page = (await f.history('bob', { limit: 1 })).data;
  assert.ok(page.nextCursor);
  assert.deepEqual(page.entries, []);
  await assert.rejects(f.create('bob'), deniedRoot);
  await assert.rejects(service.reviseOwnById('bob', accounts.bob, { podId, id: old.id,
    expectedRevision: 1, requestId: 'old_update_1', content: { text: 'New body' } }), deniedRoot);
  await assert.rejects(service.submitReport('bob', accounts.bob, submission), deniedRoot);
  const point = { podId, planId: plan.id, planRevision: 1 };
  await assert.rejects(service.challengeState('bob', accounts.bob, point), deniedRoot);
  const targetId = (await competitions.getPod(accounts.bob, podId)).me;
  await assert.rejects(service.changeChallenge('alice', accounts.alice, { ...point, operation: 'invite', memberId: targetId,
    expectedVersion: 0, requestId: 'invite_older_01' }), deniedRoot);
  await competitions.podMemberAction(accounts.alice, podId, { action: 'moderator', targetId, enabled: true });
  assert.deepEqual((await f.history('bob')).data.entries.map(row => row.id), [fresh.id]);
  const detail = await service.openReport('bob', accounts.bob, { podId, reportId: report.id });
  assert.equal(detail.data.report.source.text, old.content.text);
});

for (const method of ['reviseOwnById', 'reviseOwn', 'create', 'reply']) test('replacement membership prevents pending ' + method + ' publication', async () => {
  const f = await fixture({ podOwnershipEnabled: true }), { competitions, service, registry, accounts } = f;
  const podId = f.pod.id, old = (await f.create('bob')).data.entry;
  await competitions.podMemberAction(accounts.alice, podId, { action: 'history', historyPolicy: 'since-joining' });
  const edit = { podId, requestId: 'edit_pending', expectedRevision: 1, content: { text: 'Replacement text' } };
  const gate = method === 'reviseOwnById' ? 'resolvePublished' : method === 'reviseOwn' ? 'readPublished' : 'stage';
  const held = holdOnce(registry, gate, () => true, true);
  const operation = {
    reviseOwnById: () => service.reviseOwnById('bob', accounts.bob, { ...edit, id: old.id }),
    reviseOwn: () => service.reviseOwn('bob', accounts.bob, { ...edit, createRequestId: 'create_0001', kind: 'message' }),
    create: () => f.create('bob', 'delayed_message_01'),
    reply: () => service.createFeed('bob', accounts.bob, { podId, kind: 'comment', parentId: old.id,
      createRequestId: 'delayed_reply_01', content: { text: 'Replacement reply' } }),
  }[method];
  const pending = assert.rejects(operation(), denied);
  await held.entered;
  try {
    await f.leave('bob');
    const invite = await competitions.invite(accounts.alice, 'pod', podId);
    await competitions.joinPod(accounts.bob, invite.token, { displayName: 'Bob' });
  } finally { held.release(); }
  await pending;
  assert.deepEqual((await f.history('alice')).data.entries.map(entry => entry.content.text), [old.content.text]);
  assert.deepEqual((await service.comments('alice', accounts.alice, { podId, parentId: old.id })).data.entries, []);
});

test('report queue and detail watches retire on role loss without watching decisions or unverified readers', async () => {
  const f = await fixture(), podId = f.pod.id, account = f.accounts.carol;
  const { watchPendingRead } = await import('../src/pending-read.js');
  const message = (await f.create('bob')).data.entry;
  const reportId = (await f.service.submitReport('alice', f.accounts.alice, { podId, id: message.id,
    requestId: 'review_snapshot', observedRevision: 1, reason: 'privacy' })).data.report.id;
  const stopped = new Set(), cleanup = [];
  const options = label => ({ watchAccess: (store, keys) => {
    cleanup.push(watchPendingRead(store, keys, () => stopped.add(label)));
  } });
  try {
    await assert.rejects(f.service.openReport('carol', account, { podId, reportId }, options('denied')), denied);
    assert.equal(cleanup.length, 0);
    await removalAdmin(f);
    await f.service.reviewReports('carol', account, { podId }, options('queue'));
    await f.service.openReport('carol', account, { podId, reportId }, options('detail'));
    await f.service.openReport('alice', f.accounts.alice, { podId, reportId }, options('owner'));
    await f.service.decideReport('carol', account, { podId, reportId, decision: 'dismiss' }, options('decision'));
    assert.equal(stopped.size, 0);
    await removalAdmin(f, 'carol', false);
    assert.deepEqual(stopped, new Set(['queue', 'detail']));
    await f.registry.closePod(podId);
    assert.ok(stopped.has('owner'));
  } finally {
    for (const finish of cleanup) finish();
  }
});

test('report review captures one private seat digest across queue and detail without extra reads', async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  const reportId = (await f.service.submitReport('alice', f.accounts.alice, { podId, id: message.id,
    requestId: 'seat_snapshot', observedRevision: 1, reason: 'privacy' })).data.report.id;
  await removalAdmin(f);
  const seats = [], options = { captureSeat: digest => seats.push(digest) };
  const original = f.store.read.bind(f.store);
  let reads = 0;
  f.store.read = key => { reads++; return original(key); };
  const queue = opts => f.service.reviewReports('carol', f.accounts.carol, { podId }, opts);
  const data = await queue();
  const baseline = reads;
  reads = 0;
  assert.deepEqual(await queue(options), data);
  assert.equal(reads, baseline);
  await f.service.openReport('carol', f.accounts.carol, { podId, reportId }, options);
  await f.service.reviewReports('alice', f.accounts.alice, { podId }, options);
  assert.equal(seats.length, 3);
  assert.match(seats[0], /^[a-f0-9]{64}$/);
  assert.equal(seats[1], seats[0]);
  assert.notEqual(seats[2], seats[0]);
  assert.ok(!JSON.stringify(data).includes(seats[0]));
  await f.leave('carol');
  await f.competitions.joinPod(f.accounts.carol, f.invite.token, { displayName: 'Carol' });
  await removalAdmin(f);
  assert.deepEqual(await queue(options), data);
  assert.notEqual(seats[3], seats[0]);
});

test('report review refuses a different authorized role at the last observation without a local invalidation', async () => {
  const f = await fixture(), podId = f.pod.id;
  await removalAdmin(f);
  const member = f.competitions.member.bind(f.competitions);
  let calls = 0;
  f.competitions.member = (...args) => {
    const current = member(...args);
    return ++calls === 3 ? { ...current, role: 'member', moderator: true } : current;
  };
  const seats = [];
  await assert.rejects(f.service.reviewReports('carol', f.accounts.carol, { podId },
    { captureSeat: seat => seats.push(seat) }), denied);
  assert.equal(calls, 3);
  assert.deepEqual(seats, []);
});

test('report detail never captures a seat invalidated during final source proof', { timeout: 5000 }, async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = (await f.create('bob')).data.entry;
  const reportId = (await f.service.submitReport('alice', f.accounts.alice, { podId, id: message.id,
    requestId: 'seat_final_guard', observedRevision: 1, reason: 'privacy' })).data.report.id;
  await removalAdmin(f);
  const held = holdOnce(f.registry, 'reportSourceRevision'), seats = [];
  const pending = assert.rejects(f.service.openReport('carol', f.accounts.carol, { podId, reportId },
    { captureSeat: seat => seats.push(seat) }), denied);
  await held.entered;
  try { await removalAdmin(f, 'carol', false); } finally { held.release(); }
  await pending;
  assert.deepEqual(seats, []);
});

for (const surface of ['conversation', 'feed', 'discussions']) test('live seat continuity for ' + surface + ' requires the same active membership even after rejoin', async t => {
  const f = await fixture(), { accounts, service, competitions, store } = f, podId = f.pod.id;
  const { id, kind } = (surface === 'feed'
    ? await service.createFeed('alice', accounts.alice, { podId, kind: 'post', createRequestId: 'seat_feed_post', content: { text: 'Post' } })
    : await f.create('alice')).data.entry;
  const subscription = { podId, surface }, entry = { ...subscription, id, kind };
  const captures = [], captureSeat = seat => captures.push(seat);
  const authorize = options => service.authorizeLive('bob', accounts.bob, subscription, options);
  const open = await authorize({ captureSeat });
  assert.equal(captures.length, 1);
  assert.match(captures[0], /^[a-f0-9]{64}$/);
  assert.deepEqual(open, { targetAccountId: accounts.bob, data: { podId } });
  const options = { expectedSeat: captures[0], readOnly: true };
  const live = () => service.liveEntry('bob', accounts.bob, entry, options);
  const readScope = competitions.readScope, read = store.read.bind(store);
  const update = store.update, write = store.write;
  let reads = 0;
  try {
    competitions.readScope = () => assert.fail('live recheck must use observeScope');
    store.update = store.write = () => assert.fail('live recheck must not write');
    store.read = key => { reads++; return read(key); };
    assert.deepEqual(await authorize(options), open);
    t.diagnostic(surface + ' idle service point reads ' + reads);
    assert.equal((await live()).data.entry.id, id);
    await assert.rejects(service.authorizeLive('carol', accounts.carol, subscription, options), denied);
    await assert.rejects(authorize({ ...options, expectedSeat: null }), denied);
  } finally {
    competitions.readScope = readScope;
    store.read = read;
    store.update = update;
    store.write = write;
  }
  await f.leave('bob');
  await competitions.joinPod(accounts.bob, f.invite.token, { displayName: 'Bob' });
  await assert.rejects(authorize({ ...options, captureSeat }), denied);
  await assert.rejects(live(), denied);
  assert.equal(captures.length, 1);
  assert.deepEqual(await authorize({ captureSeat }), open);
  assert.notEqual(captures[1], captures[0]);
  assert.equal((await service.liveEntry('bob', accounts.bob, entry)).data.entry.id, id);
});

test('live seat continuity checks every observation including an intermediate role or history change', async () => {
  const f = await fixture(), { service, accounts, competitions } = f;
  const subscription = { podId: f.pod.id, surface: 'discussions' };
  const { id, kind } = (await f.create('alice')).data.entry;
  const captures = [], captureSeat = seat => captures.push(seat);
  const authorize = options => service.authorizeLive('bob', accounts.bob, subscription, options);
  await authorize({ captureSeat });
  const options = { expectedSeat: captures[0], readOnly: true };
  const member = competitions.member.bind(competitions);
  for (const delta of [{ role: 'admin' }, { moderator: true }, { historyFromVersion: 1 }]) {
    for (const position of [1, 2, 3]) {
      let count = 0;
      competitions.member = (...args) => {
        const original = member(...args);
        return ++count === position ? { ...original, ...delta } : original;
      };
      await assert.rejects(authorize({ ...options, captureSeat }), denied);
      count = 0;
      await assert.rejects(service.liveEntry('bob', accounts.bob, { ...subscription, id, kind }, options), denied);
      if (position !== 1) {
        count = 0;
        await assert.rejects(authorize({ captureSeat }), denied);
      }
    }
  }
  assert.equal(captures.length, 1);
});
