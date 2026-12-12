import { createHash, randomUUID } from 'node:crypto';
import { communityPushFixtureRoute } from '../src/community-push-fixture.js';
import { PlayingNow, capturePlayingNowChange } from '../src/playing-now.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { CommunityInboxStore, mentionPreference } from '../src/community-inbox-store.js';
import { CommunityWebPushDevices, createCommunityWebPush, validPushEndpoint } from '../src/community-web-push.js';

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
