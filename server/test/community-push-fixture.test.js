import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';
import { createAccountDeletionWithCleanup } from '../src/account-cleanup-participants.js';
import { AccountHistory } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { Competitions } from '../src/competitions.js';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

const push = '/api/community/updates/push/';
const fixtureDevice = 'push_device_' + 'a'.repeat(64);
const active = { quiet: false, playing: false };

test('TEST push uses one owned device, one canonical unread reply, and a private producer-off cleanup', async t => {
  const db = await startCompetitionRestFixture();
  t.after(() => db.close());
  let clock = 1000, verifications = 0, attention = active, loseEnable = false;
  const now = () => clock;
  const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture',
    async fetchImpl(input, options) {
      assert.equal(new URL(input).origin, db.url);
      const response = await fetch(input, options);
      if (loseEnable && options?.method === 'PUT' && new URL(input).pathname.endsWith('/push-fixture.json') && response.ok) {
        loseEnable = false; await response.arrayBuffer(); throw new Error('fixture lost enable acknowledgement');
      }
      return response;
    } });
  store.accessToken = async () => 'local-fixture-only';
  const accountHistory = new AccountHistory({ store, now }), registry = new PodGroupRegistry({ store, now });
  const competitions = new Competitions({ store, podContentEraser: registry, now });
  const setups = new TrackerSetupStore({ store, authorize: () => false }), inbox = new CommunityInboxStore({ store, now });
  const owner = await accountHistory.ensureAccount('recipient'), writer = await accountHistory.ensureAccount('writer');
  const pod = await competitions.createPod(writer, { name: 'Private fixture Pod', displayName: 'Writer' });
  await competitions.joinPod(owner, (await competitions.invite(writer, 'pod', pod.id)).token, { displayName: 'Recipient' });
  const scope = { podId: pod.id, ownerId: owner, kind: 'post', createRequestId: 'fixture_push_parent' };
  const parent = await registry.stage(scope, { text: 'Private fixture parent' });
  await registry.publish(scope, parent.revision);
  let replies = 0;
  const notice = async (mode = 'normal', target = owner) => {
    clock++;
    const child = { podId: pod.id, ownerId: writer, kind: 'comment', parentId: parent.id, createRequestId: 'fixture_push_child_' + ++replies };
    const saved = await registry.stage(child, { text: 'Private fixture reply' });
    await registry.publish(child, saved.revision);
    return inbox.append(target, { kind: 'pod-reply', podId: pod.id, postId: parent.id, replyId: saved.id, attention: mode });
  };
  const sink = [];
  const manifest = { accounts: [{ providerSubject: 'recipient', accountId: owner, deviceId: fixtureDevice }] };
  const fixture = { attention: () => attention, sink: (device, payload) => sink.push({ device, payload }) };
  async function mount(overrides) {
    const app = createRealtimeServer({ appEnv: 'test', now, accountHistory, competitions, competitionEraser: competitions,
      ledger: new MemoryPlaytestLedger(), durableRecoveryEnabled: false, autoRecoverRooms: false,
      accountVerifier: { async verify(providerSubject) { verifications++; return { providerSubject }; } },
      podContentPrivacy: { registry, setups }, podConversationEnabled: true, podFeedEnabled: true, communityUpdatesEnabled: true,
      ...overrides });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(() => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); return new Promise(resolve => app.server.close(resolve)); });
    const call = async (route, { subject = 'recipient', body, method = 'POST', headers } = {}) => {
      const response = await fetch('http://127.0.0.1:' + app.server.address().port + route, { method,
        headers: { authorization: 'Bearer ' + subject, ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const raw = await response.text();
      return { status: response.status, data: raw ? JSON.parse(raw) : null, headers: response.headers };
    };
    return { call, deliver: app.communityPushFixture?.deliver };
  }
  const off = await mount({}), on = await mount({ communityPushTestManifest: manifest, communityPushTestFixture: fixture });
  const staging = await mount({ appEnv: 'staging', communityPushTestManifest: manifest, communityPushTestFixture: fixture });
  // Existing inbox recovery can read other paths concurrently at app startup.
  const pushCalls = () => db.calls.filter(call => call.path.endsWith('/push-fixture.json')).length;
  const before = [verifications, pushCalls()];
  for (const app of [off, staging]) {
    assert.equal(app.deliver, undefined);
    const denied = await app.call(push + 'enable');
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
  }
  assert.deepEqual([verifications, pushCalls()], before);
  const call = (action, fields = {}, subject = 'recipient') => on.call(push + action, { body: { targetAccountId: owner, ...fields }, subject });
  const state = (enabled, generation) => ({ targetAccountId: owner, data: { enabled, generation } });
  assert.deepEqual((await call('state')).data, state(false, 0));
  assert.equal((await call('state', { targetAccountId: writer })).status, 409);
  assert.equal((await call('state', {}, 'writer')).status, 403);
  assert.equal((await call('deliver')).status, 404);
  const old = await notice();
  clock++;
  loseEnable = true;
  assert.equal((await call('enable', { expectedGeneration: 0 })).status, 503);
  assert.equal(loseEnable, false);
  assert.deepEqual((await call('enable', { expectedGeneration: 0 })).data, state(true, 1));
  const deliver = row => on.deliver({ accountId: owner, noticeId: row.id });
  assert.equal(await deliver(old), false);
  const positive = await notice();
  assert.deepEqual((await Promise.all([deliver(positive), deliver(positive)])).sort(), [false, true]);
  assert.deepEqual(sink, [{ device: fixtureDevice, payload: { title: 'Fivefold Arc', body: 'You have an update.' } }]);
  assert.deepEqual(await inbox.get(owner, positive.id), positive);

  const blocks = new MeetupInvitationBlocks(accountHistory.store);
  for (const [from, to] of [[writer, owner], [owner, writer]]) {
    const waiting = await notice();
    await blocks.block(from, to, 'Player');
    assert.equal(await deliver(waiting), false);
    await blocks.unblock(from, (await blocks.list(from))[0].id);
    assert.equal(await deliver(waiting), false);
  }
  assert.equal(await deliver(await notice('quiet')), false);
  for (const suppression of [undefined, { quiet: true, playing: false }, { quiet: false, playing: true }]) {
    attention = suppression;
    const row = await notice();
    assert.equal(await deliver(row), false);
    attention = active;
    assert.equal(await deliver(row), false);
    assert.deepEqual(await inbox.get(owner, row.id), row);
  }
  for (const [block, restore] of [[{ mode: 'off' }, { mode: 'quiet' }],
    [{ ownPostReplies: false }, { ownPostReplies: true }], [{ podId: pod.id, muted: true }, { podId: pod.id, muted: false }]]) {
    const delayed = await notice();
    await inbox.setPreferences(owner, block);
    const row = await notice();
    assert.equal(await deliver(row), false);
    await inbox.setPreferences(owner, restore);
    assert.equal(await deliver(delayed), false, 'first attempt after restoring preferences cannot send old alerts');
    assert.deepEqual(await inbox.get(owner, delayed.id), delayed);
    assert.equal(await deliver(row), false);
    assert.deepEqual(await inbox.get(owner, row.id), row);
  }
  const read = await notice();
  await inbox.markRead(owner, read.id);
  assert.equal(await deliver(read), false);
  const prepareSelectedReply = registry.prepareMemberSelectedReply.bind(registry);
  const lateChanges = [
    async () => inbox.setPreferences(owner, { podId: pod.id, muted: true }),
    async row => inbox.markRead(owner, row.id),
  ];
  const lateResults = [];
  for (const change of lateChanges) {
    const row = await notice(), held = Promise.withResolvers(), release = Promise.withResolvers();
    let sourceReads = 0;
    registry.prepareMemberSelectedReply = async (account, input) => {
      const prepared = await prepareSelectedReply(account, input);
      if (input.id === row.replyId && ++sourceReads === 2) {
        held.resolve();
        await release.promise;
      }
      return prepared;
    };
    const pending = deliver(row);
    try {
      await Promise.race([held.promise, pending.then(() => assert.fail('Delivery did not reach its second canonical source lookup.'))]);
      await change(row);
    } finally {
      release.resolve();
      registry.prepareMemberSelectedReply = prepareSelectedReply;
    }
    lateResults.push(await pending);
    await inbox.setPreferences(owner, { podId: pod.id, muted: false });
    assert.equal(await deliver(row), false, 'the same delivery attempt is still consumed');
  }
  assert.deepEqual(lateResults, [false, false], 'mute and mark-read during the final source lookup both suppress push');

  const wrongRecipient = await notice('normal', writer);
  assert.equal(await deliver(wrongRecipient), false);
  const missingSource = await inbox.append(owner, { ...Object.fromEntries(['kind', 'podId', 'postId', 'attention'].map(key => [key, positive[key]])),
    replyId: 'comment_' + 'f'.repeat(64) });
  assert.equal(await deliver(missingSource), false);
  assert.equal(sink.length, 1);

  assert.deepEqual((await call('disable', { expectedGeneration: 1 })).data, state(false, 2));
  assert.deepEqual((await call('disable', { expectedGeneration: 1 })).data, state(false, 2));
  assert.equal((await call('enable', { expectedGeneration: 0 })).status, 409);
  const exportResult = await off.call('/api/account/export', { method: 'GET', headers: {
    'x-account-target': owner, accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } });
  assert.equal(exportResult.status, 200);
  assert.deepEqual(exportResult.data.export.preferences.communityPush, { enabled: false, changedAt: clock });
  const devicePoint = 'community-inbox-v1/recipient_' + createHash('sha256').update(owner).digest('hex') + '/push-fixture.json';
  const olderDeletion = createAccountDeletionWithCleanup({ accountHistory, competitionEraser: competitions, registry, setups, inbox, now });
  const intent = { targetAccountId: owner, deletionId: '122fac3e-1869-4196-b3b3-0c9e2c0c22c0' };
  let receipt;
  for (let attempt = 0; attempt < 24 && !receipt; attempt++) {
    try { receipt = await olderDeletion.delete('recipient', intent); }
    catch (error) { assert.equal(error.code, 'ACCOUNT_DELETION_UNAVAILABLE'); }
  }
  assert.equal(receipt?.status, 'complete');
  assert.equal((await store.read(devicePoint)).state, 'active');
  const resumed = await off.call('/api/account', { method: 'DELETE', body: intent });
  assert.equal(resumed.status, 204);
  assert.deepEqual(await store.read(devicePoint), { state: 'closed' });
  assert.equal((await call('enable', { expectedGeneration: 2 })).status, 409);
});
