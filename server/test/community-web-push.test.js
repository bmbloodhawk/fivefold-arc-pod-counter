import { createHash, randomUUID } from 'node:crypto';
import { communityPushFixtureRoute } from '../src/community-push-fixture.js';
import { PlayingNow, capturePlayingNowChange } from '../src/playing-now.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { CommunityInboxStore, mentionPreference } from '../src/community-inbox-store.js';
import { CommunityWebPushDevices, createCommunityWebPush, validPushEndpoint } from '../src/community-web-push.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { CommunityMentionDelivery } from '../src/community-mention-delivery.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';

const endpoint = 'https://fcm.googleapis.com/fcm/send/' + 'example_'.repeat(4);
const categories = ['pod-friendly-challenge', 'pod-invitation', 'pod-mention', 'pod-reply'];
const publicKey = 'B' + 'a'.repeat(86);
const podId = 'pod_example', member = { id: 'member_alice', revision: 1 };
const post = n => 'post_' + String(n).padStart(64, '0');
async function setup() {
  let t = 1000;
  const now = () => t;
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store, now });
  const owner = await accountHistory.ensureAccount('alice');
  const devices = new CommunityWebPushDevices(store, now), inbox = new CommunityInboxStore({ store, now });
  const sent = [], transport = { publicKey, send: async (...args) => sent.push(args) };
  const service = createCommunityWebPush({ accounts: [{ providerSubject: 'alice', accountId: owner }], devices, inbox, accountHistory, transport });
  const device = (...args) => service.device('alice', owner, ...args).then(value => value.data);
  const deliver = async (n, observe = async () => true) => {
    const witness = mentionPreference(await inbox.preferences(owner), podId, member.id, member.revision);
    return inbox.deliverMention(owner, { kind: 'pod-mention', podId, postId: post(n), attention: 'quiet' }, n, member, witness, observe);
  };
  return { sent, owner, device, devices, inbox, service, transport, deliver, store, tick: (n = 1) => (t += n) };
}

test('device enrollment is explicit, replaces one generation and omits endpoints from export', async () => {
  const { owner, device, devices, service } = await setup();
  assert.equal((await device('state')).enabled, false);
  for (const invalid of ['https://example.com/example', endpoint + '?query', 'http://localhost/']) assert.equal(validPushEndpoint(invalid), false);
  await assert.rejects(device('enable', 0, { endpoint, categories: [] }));
  await assert.rejects(device('enable', 0, { endpoint, categories: ['pod-meetup-announcement'] }));
  await assert.rejects(service.device('other', owner, 'enable', 0, { endpoint, categories }));
  const first = await device('enable', 0, { endpoint, categories });
  assert.deepEqual(first, { enabled: true, generation: 1, categories, publicKey });
  assert.deepEqual(await device('enable', 0, { endpoint, categories }), first);
  assert.deepEqual(await devices.export(owner), { enabled: true, categories, changedAt: 1000 });
  await assert.rejects(device('disable', 0));
  assert.equal((await device('disable', 1)).enabled, false);
  assert.equal((await devices.read(owner)).endpoint, undefined);
  await devices.erase(owner);
  assert.equal(await devices.pending(owner), false);
  assert.equal(await devices.export(owner), undefined);
  await assert.rejects(device('enable', 2, { endpoint, categories }));
});

test('a new browser can synchronize games before alerting without losing or replaying inbox items', async () => {
  const { owner, devices, device, service, sent, tick, deliver, inbox } = await setup();
  const registration = { endpoint, categories, syncGames: true };
  await inbox.setPreferences(owner, { podId, mentions: true }, member);
  const jobs = [];
  inbox.notifyDevice = (...args) => { const job = service.notify(...args); jobs.push(job); return job; };
  const send = async ms => { await deliver(tick(ms)); await new Promise(setImmediate); await Promise.all(jobs); };
  await assert.rejects(device('enable', 0, { ...registration, syncGames: 1 }), { status: 400 });
  const enabled = await device('enable', 0, registration);
  await send(5000);
  assert.equal((await inbox.list(owner)).items.length, 1);
  assert.deepEqual(sent, []);
  assert.deepEqual(await device('enable', 0, registration), enabled);
  const row = await devices.read(owner);
  assert.equal(row.quietThrough, 61000);
  assert.ok(!Object.hasOwn(row, 'syncGames'));
  await send(55000);
  assert.deepEqual(sent, []);
  await send(1);
  assert.deepEqual(sent, [[endpoint]]);
  await device('enable', 1, { ...registration, endpoint: endpoint + 'other' });
  await send(1);
  assert.deepEqual(sent, [[endpoint]]);
});

test('one new opted-in mention causes one empty signal, never a catch-up or private payload', async () => {
  const { owner, device, inbox, service, deliver, tick, sent } = await setup();
  const jobs = [];
  inbox.notifyDevice = (...args) => { const pending = service.notify(...args); jobs.push(pending); return pending; };
  const wait = async () => { await new Promise(setImmediate); await Promise.all(jobs); };
  await inbox.setPreferences(owner, { podId, mentions: true }, member);
  await deliver(tick()); await wait();
  await device('enable', 0, { endpoint, categories });
  await deliver(tick(0)); await wait();
  assert.deepEqual(sent, []);
  const createdAt = tick();
  await deliver(createdAt); await wait(); await deliver(createdAt); await wait();
  assert.deepEqual(sent, [[endpoint]]);
  await deliver(tick());
  await inbox.setPreferences(owner, { podId, muted: true });
  await inbox.setPreferences(owner, { podId, muted: false }); await wait();
  assert.deepEqual(sent, [[endpoint]]);
  await deliver(tick()); await device('disable', 1); await wait();
  assert.deepEqual(sent, [[endpoint]]);
  await device('enable', 2, { endpoint, categories: ['pod-reply'] });
  await deliver(tick()); await wait();
  assert.deepEqual(sent, [[endpoint]]);
});

test('delivery rechecks live sources, read state and provider revocation', async () => {
  const { owner, device, inbox, service, tick, sent, transport } = await setup();
  await device('enable', 0, { endpoint, categories });
  const append = () => inbox.append(owner, { kind: 'pod-reply', attention: 'quiet', podId, postId: post(1), replyId: 'comment_' + String(tick()).padStart(64, '0') });
  const fresh = await append();
  let count = 0;
  await service.notify(owner, fresh.id, () => true, async () => ++count === 1);
  const read = await append();
  await inbox.markRead(owner, read.id);
  await service.notify(owner, read.id, () => true, async () => true);
  const late = await append(); tick(61000);
  await service.notify(owner, late.id, () => true, async () => true);
  assert.deepEqual(sent, []);
  transport.send = async () => { throw Object.assign(new Error('gone'), { statusCode: 410 }); };
  const expired = await append();
  await service.notify(owner, expired.id, () => true, async () => true);
  assert.equal((await device('state')).enabled, false);
  assert.deepEqual(await inbox.get(owner, expired.id), expired);
});

test('active playing and delayed reservations cannot interrupt with stale device alerts', async () => {
  const { owner, device, inbox, service, tick, sent, store } = await setup();
  await device('enable', 0, { endpoint, categories });
  const playing = new PlayingNow(store);
  await playing.change(owner, 'declare', capturePlayingNowChange({ expectedRevision: 0, requestId: 'declare_monday' }), tick());
  const reply = async () => inbox.append(owner, { kind: 'pod-reply', attention: 'quiet', podId, postId: post(1), replyId: 'comment_' + String(tick()).padStart(64, '0') });
  const first = await reply();
  await service.notify(owner, first.id, () => true, async () => true);
  assert.deepEqual(sent, []);
  await playing.change(owner, 'withdraw', capturePlayingNowChange({ expectedRevision: 1, requestId: 'withdraw_monday' }), tick());
  const jobs = [];
  inbox.notifyDevice = (...args) => { const job = service.notify(...args); jobs.push(job); return job; };
  const delayed = await reply();
  tick(); await inbox.setPreferences(owner, { ownPostReplies: false });
  tick(); const prefs = await inbox.setPreferences(owner, { ownPostReplies: true });
  const admission = { globalEpoch: prefs.globalEpoch, replyEpoch: prefs.replyEpoch, podEpoch: 0 };
  const next = await reply();
  for (const row of [delayed, next]) inbox.alertReply(owner, row.id, { ...row, admission }, async () => true);
  await new Promise(setImmediate); await Promise.all(jobs);
  assert.deepEqual(sent, [[endpoint]]);
});

const pauseFor = (paused = true, id = randomUUID()) => ({
  id, paused, subscription: createHash('sha256').update(endpoint).digest('hex'),
});
async function enrolled() {
  const fixture = await setup();
  const { owner, device, inbox, service, tick } = fixture;
  await device('enable', 0, { endpoint, categories });
  const reply = () => inbox.append(owner, { kind: 'pod-reply', attention: 'quiet', podId, postId: post(1),
    replyId: 'comment_' + String(tick()).padStart(64, '0') });
  const notify = (row, check = async () => true) => service.notify(owner, row.id, () => true, check);
  return { ...fixture, reply, notify };
}

test('each game pauses only this device and releasing one tab leaves other games quiet', async () => {
  const { owner, device, devices, reply, notify, sent, tick, inbox } = await enrolled();
  const first = pauseFor(), other = pauseFor();
  const before = await devices.export(owner);
  tick(); await device('quiet', 1, first);
  await device('quiet', 1, other);
  const missed = await reply();
  await notify(missed);
  await device('quiet', 1, pauseFor(false, first.id));
  await notify(await reply());
  tick(); await device('quiet', 1, pauseFor(false, other.id));
  await notify(missed);
  assert.deepEqual(await inbox.get(owner, missed.id), missed);
  assert.deepEqual(await devices.export(owner), before);
  assert.deepEqual(sent, []);
  await notify(await reply());
  assert.deepEqual(sent, [[endpoint]]);
});

test('a pause arriving during the final source check wins and a crashed tab eventually expires', async () => {
  const { device, reply, notify, sent, tick } = await enrolled();
  const pause = pauseFor();
  let checks = 0;
  await notify(await reply(), async () => {
    if (++checks === 2) await device('quiet', 1, pause);
    return true;
  });
  assert.equal(checks, 2);
  tick(3600000); await device('quiet', 1, pause);
  tick(3600000); await notify(await reply());
  tick(3599990); const held = await reply();
  tick(20); await notify(held);
  assert.deepEqual(sent, []);
  await notify(await reply());
  assert.deepEqual(sent, [[endpoint]]);
});

test('category changes retain the game pause, device replacement and erasure discard it', async () => {
  const { device, devices, owner, tick, reply, notify, sent } = await enrolled();
  const pause = pauseFor();
  await device('quiet', 1, pause);
  tick(); await device('enable', 1, { endpoint, categories: ['pod-reply'] });
  await assert.rejects(device('quiet', 1, pauseFor(false, pause.id)), { status: 409 });
  await notify(await reply()); assert.deepEqual(sent, []);
  tick(); await device('enable', 2, { endpoint: endpoint + 'new', categories });
  await assert.rejects(device('quiet', 3, pause), { status: 409 });
  await notify(await reply()); assert.deepEqual(sent, [[endpoint + 'new']]);
  await device('disable', 3);
  await assert.rejects(device('quiet', 4, pause));
  await devices.erase(owner);
  await assert.rejects(device('quiet', 4, pause));
  assert.deepEqual(await devices.read(owner), { state: 'closed' });
});

test('editing categories keeps the enrolled browser quiet without a replacement or pause renewal', async () => {
  const { owner, device, devices, service, tick, reply, notify, sent } = await enrolled();
  const pause = pauseFor(), hours = { start: '12:00', end: '13:00', timeZone: 'UTC' };
  await device('quiet', 1, pause);
  await device('hours', 1, hours);
  const path = '/api/community/updates/push/categories';
  const req = { url: path, method: 'POST', headers: { 'content-type': 'application/json' } };
  const change = { subscription: pause.subscription, categories: ['pod-reply'] };
  const body = { targetAccountId: owner, expectedGeneration: 2, change };
  let verified = 0;
  const run = (input = body, options = {}) => communityPushFixtureRoute({ req, url: new URL(path, 'https://example.test'), service,
    verifySubject: async () => { verified++; return 'alice'; }, admit: async () => true, readBody: async () => input, ...options });
  assert.equal((await run(body, { service: { web: false } })).status, 404);
  assert.equal(verified, 0);
  assert.equal((await run(body, { verifySubject: async () => 'other' })).status, 403);
  assert.notEqual((await run({ ...body, targetAccountId: 'acct_other' })).status, 200);
  const before = await devices.read(owner);
  for (const patch of [{ categories: [] }, { categories: ['pod-reply', 'pod-reply'] }, { categories: ['invalid'] }, { endpoint }, { subscription: endpoint }]) {
    assert.equal((await run({ ...body, change: { ...change, ...patch } })).status, 400);
  }
  const different = { ...body, change: { ...change, subscription: 'a'.repeat(64) } };
  const mismatch = await run(different);
  assert.equal(mismatch.status, 409); assert.equal(mismatch.data.error.code, 'INBOX_PUSH_DIFFERENT_DEVICE');
  assert.deepEqual(await devices.read(owner), before);
  tick();
  const saved = await run();
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.data, { enabled: true, generation: 3, categories: ['pod-reply'], quietHours: hours, publicKey });
  assert.deepEqual(await run(), saved);
  assert.equal((await run(different)).data.error.code, 'INBOX_PUSH_CONFLICT');
  assert.equal((await run({ ...body, change: { ...change, categories } })).status, 409);
  await notify(await reply()); assert.deepEqual(sent, []);
  await device('quiet', 3, pauseFor(false, pause.id));
  await notify(await reply()); assert.deepEqual(sent, [[endpoint]]);
  await device('disable', 3);
  assert.equal((await run({ ...body, expectedGeneration: 4 })).data.error.code, 'INBOX_PUSH_CONFLICT');
});

test('only the enrolled account and current subscription can pause alerts through the web route', async () => {
  const { owner, service, device, tick } = await enrolled();
  const path = '/api/community/updates/push/quiet';
  const req = { url: path, method: 'POST', headers: { 'content-type': 'application/json' } };
  const body = { targetAccountId: owner, expectedGeneration: 1, pause: pauseFor() };
  let verified = 0;
  const run = options => communityPushFixtureRoute({ req, url: new URL(path, 'https://example.test'), service,
    verifySubject: async () => { verified++; return 'alice'; }, admit: async () => true, readBody: async () => body, ...options });
  assert.equal((await run({ service: { web: false } })).status, 404);
  assert.equal(verified, 0);
  assert.equal((await run({ verifySubject: async () => 'other' })).status, 403);
  assert.notEqual((await run({ readBody: async () => ({ ...body, targetAccountId: 'acct_other' }) })).status, 200);
  for (const patch of [{ id: 'game' }, { paused: 1 }, { table: 'extra' }, { subscription: endpoint }]) {
    assert.equal((await run({ readBody: async () => ({ ...body, pause: { ...body.pause, ...patch } }) })).status, 400);
  }
  const saved = await run();
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.data, await device('state'));
  for (let i = 0; i < 7; i++) await device('quiet', 1, pauseFor());
  await assert.rejects(device('quiet', 1, pauseFor()), { status: 409 });
  tick(7200001); await device('quiet', 1, pauseFor());
});

const overnight = { start: '22:00', end: '08:00', timeZone: 'America/Los_Angeles' };

test('quiet hours use the saved zone, keep inbox items and never catch up after the morning boundary', async () => {
  const { owner, device, devices, tick, reply, inbox, notify, sent } = await enrolled();
  const saved = await device('hours', 1, overnight);
  assert.deepEqual(saved.quietHours, overnight);
  assert.deepEqual(await device('hours', 1, overnight), saved);
  assert.deepEqual((await devices.export(owner)).quietHours, overnight);
  const move = value => tick(Date.parse(value) - tick(0) - 1);
  move('2026-01-01T05:59:59Z'); await notify(await reply());
  assert.equal(sent.length, 1);
  move('2026-01-01T06:00:00Z'); await notify(await reply());
  move('2026-01-01T08:00:00Z'); await notify(await reply());
  move('2026-01-01T15:59:59Z'); const held = await reply();
  tick(1000); await notify(held);
  assert.deepEqual(await inbox.get(owner, held.id), held);
  assert.equal(sent.length, 1);
  await notify(await reply());
  assert.equal(sent.length, 2);
  await device('enable', 2, { endpoint: endpoint + 'another', categories });
  assert.deepEqual((await device('state')).quietHours, overnight);
  await device('disable', 3);
  assert.equal((await devices.export(owner)).quietHours, undefined);
  await devices.erase(owner); assert.equal(await devices.export(owner), undefined);
});

test('quiet hours recheck dispatch time and handle both occurrences of a repeated hour', async () => {
  const { device, tick, reply, notify, sent } = await enrolled();
  await device('hours', 1, { ...overnight, start: '01:00', end: '02:00' });
  const move = value => tick(Date.parse(value) - tick(0) - 1);
  move('2026-11-01T07:59:59Z');
  let checks = 0;
  await notify(await reply(), async () => { if (++checks === 2) tick(1000); return true; });
  assert.equal(checks, 2);
  for (const instant of ['2026-11-01T08:15:00Z', '2026-11-01T09:15:00Z']) {
    move(instant); await notify(await reply());
  }
  assert.deepEqual(sent, []);
  move('2026-11-01T10:00:00Z'); await notify(await reply());
  assert.deepEqual(sent, [[endpoint]]);
});

test('changing quiet hours preserves a game pause and retires old delivery work', async () => {
  const { device, tick, reply, notify, sent } = await enrolled();
  const pause = pauseFor();
  await device('quiet', 1, pause);
  await device('hours', 1, overnight);
  await device('hours', 2, null);
  await notify(await reply());
  assert.equal(sent.length, 0);
  await device('quiet', 3, pauseFor(false, pause.id));
  await notify(await reply()); assert.equal(sent.length, 1);
  const held = await reply(); tick();
  await device('hours', 3, overnight); await device('hours', 4, null);
  await notify(held); assert.equal(sent.length, 1);
});

test('web-only quiet hours reject malformed, stale, cross-account and disabled enrollment requests', async () => {
  const { service, owner, device } = await enrolled();
  const path = '/api/community/updates/push/hours';
  const req = { url: path, method: 'POST', headers: { 'content-type': 'application/json' } };
  const run = (quietHours, overrides) => communityPushFixtureRoute({ req, url: new URL(path, 'https://example.test'),
    service, verifySubject: async () => 'alice', admit: async () => true,
    readBody: async () => ({ targetAccountId: owner, expectedGeneration: 1, quietHours }), ...overrides });
  assert.equal((await run(overnight, { service: { web: false } })).status, 404);
  assert.equal((await run(overnight, { verifySubject: async () => 'other' })).status, 403);
  for (const change of [{ end: '22:00' }, { start: '24:00' }, { start: '4:00' }, { end: '10:66' },
    { timeZone: 'Fake/Town' }, { timeZone: 123 }, { label: 'extra' }]) {
    assert.equal((await run({ ...overnight, ...change })).status, 400);
  }
  const result = await run(overnight);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.data, await device('state'));
  assert.equal((await run(null)).status, 409);
  await device('disable', 2);
  await assert.rejects(device('hours', 3, overnight), { status: 409 });
});

for (const change of ['pause', 'disable', 'mute', 'hours', 'category', 'playing', 'read', 'read all',
  'unenroll', 'global off', 'retire Pod', 'another Pod', 'same enrollment', 'new notice', 'unrelated category']) {
  test(`device alert after a delayed final snapshot respects ${change}`, async () => {
    const { owner, store, device, devices, inbox, sent, tick, deliver, service } = await setup();
    const subscription = createHash('sha256').update(endpoint).digest('hex');
    await inbox.setPreferences(owner, { podId, mentions: true }, member);
    const registration = { endpoint, categories, syncGames: true };
    await device('enable', 0, registration);
    await deliver(tick(61000));
    const [notice] = (await inbox.list(owner)).items;
    const read = devices.read.bind(devices), held = Promise.withResolvers(), release = Promise.withResolvers();
    devices.read = async id => {
      const value = await read(id);
      if (value?.claims?.[notice.id]) { held.resolve(); await release.promise; }
      return value;
    };
    const job = service.notify(owner, notice.id, prefs => !!mentionPreference(prefs, podId, member.id, member.revision), async () => true);
    await Promise.race([held.promise, job.then(() => assert.fail('Missing the post-claim snapshot'))]);
    const time = tick();
    try {
      switch (change) {
        case 'pause': await device('quiet', 1, { id: randomUUID(), subscription, paused: true }); break;
        case 'disable': await device('disable', 1); break;
        case 'mute': await inbox.setPreferences(owner, { podId, muted: true }); break;
        case 'hours': await device('hours', 1, { start: '00:00', end: '08:00', timeZone: 'UTC' }); break;
        case 'category': await device('categories', 1, { categories: ['pod-reply'], subscription }); break;
        case 'playing': await new PlayingNow(store).change(owner, 'declare',
          capturePlayingNowChange({ expectedRevision: 0, requestId: 'playing_test_001' }), time); break;
        case 'read': await inbox.markRead(owner, notice.id, { includeMentions: true }); break;
        case 'read all': await inbox.markAllRead(owner, true, true, true, true); break;
        case 'unenroll': await inbox.setPreferences(owner, { podId, mentions: false }, member); break;
        case 'global off': await inbox.setPreferences(owner, { mode: 'off' }); break;
        case 'retire Pod': await inbox.eraseMeetupAnnouncements(owner, podId, 5); break;
        case 'another Pod': await inbox.setPreferences(owner, { podId: 'pod_other', muted: true }); break;
        case 'same enrollment': await device('enable', 0, registration); break;
        case 'new notice': await deliver(time); break;
        case 'unrelated category': await inbox.setPreferences(owner, { podId, privateInvitations: true }, member); break;
      }
    } finally { release.resolve(); await job; }
    const allowed = ['another Pod', 'same enrollment', 'new notice', 'unrelated category'].includes(change);
    assert.deepEqual(sent, allowed ? [[endpoint]] : []);
    if (change !== 'retire Pod') assert.equal((await inbox.get(owner, notice.id)).read, change === 'read' || change === 'read all');
  });
}

for (const change of ['block sender', 'block viewer', 'leave', 'sender closure', 'other block']) {
  test(`a published mention respects ${change} while the device response is in flight`, async () => {
    let time = 1000;
    const now = () => time, store = new MemoryAccountHistoryStore(), podStore = new MemoryAccountHistoryStore();
    const accountHistory = new AccountHistory({ store, now }), invitationBlocks = new MeetupInvitationBlocks(store);
    const sender = await accountHistory.ensureAccount('sender'), viewer = await accountHistory.ensureAccount('viewer');
    const registry = new PodGroupRegistry({ store: podStore, now });
    const competitions = new Competitions({ store: podStore, now, podContentEraser: registry });
    const { id: podId } = await competitions.createPod(sender, { name: 'Private', displayName: 'Sender' });
    const invite = await competitions.invite(sender, 'pod', podId);
    await competitions.joinPod(viewer, invite.token, { displayName: 'Viewer' });
    const member = competitions.member(await competitions.observeScope('pod', podId), await competitions.identity(viewer));
    const inbox = new CommunityInboxStore({ store: podStore, now });
    const mentionDelivery = new CommunityMentionDelivery({ accountHistory, competitions, registry, inbox, invitationBlocks });
    await mentionDelivery.enroll(viewer, podId, member.id);
    await inbox.setPreferences(viewer, { podId, mentions: true }, { id: member.id, revision: member.membershipRevision ?? 0 });
    const groups = new PodGroupService({ accountHistory, competitions, registry, mentionDelivery });
    const devices = new CommunityWebPushDevices(store, now), sent = [];
    const push = createCommunityWebPush({ accounts: [{ providerSubject: 'viewer', accountId: viewer }], devices, inbox,
      accountHistory, transport: { publicKey, send: async (...args) => sent.push(args) } });
    await push.device('viewer', viewer, 'enable', 0, { endpoint, categories, syncGames: true });
    time += 61000;
    const held = Promise.withResolvers(), release = Promise.withResolvers(), read = devices.read.bind(devices);
    let job;
    devices.read = async owner => {
      const value = await read(owner);
      if (value?.claims) { held.resolve(); await release.promise; }
      return value;
    };
    inbox.notifyDevice = (...args) => (job = push.notify(...args));
    await groups.createFeed('sender', sender, { podId, kind: 'post', mentionMemberId: member.id,
      createRequestId: 'mention_after_opt_in', content: { text: 'Friday' } });
    await new Promise(setImmediate);
    assert.ok(job);
    await Promise.race([held.promise, job.then(() => assert.fail('Missing post-claim device read'))]);
    try {
      if (change === 'block sender') await invitationBlocks.block(viewer, sender, 'Sender');
      if (change === 'block viewer') await invitationBlocks.block(sender, viewer, 'Viewer');
      if (change === 'leave') await competitions.podMemberAction(viewer, podId, { action: 'leave' });
      if (change === 'sender closure') await accountHistory.closeDeletionTarget(sender);
      if (change === 'other block') await invitationBlocks.block(viewer, await accountHistory.ensureAccount('other'), 'Other');
    } finally { release.resolve(); await job; }
    assert.deepEqual(sent, change === 'other block' ? [[endpoint]] : []);
    assert.equal((await inbox.list(viewer)).items.length, 1);
  });
}
