import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealtimeServer } from '../src/app.js';
import { AccountHistory } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { PublicIntroductions } from '../src/public-introductions.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const prefix = '/api/community/follows';
const profile = { published: true, displayName: 'Fictional Rowan', introduction: 'Precons welcome.', locationLabel: 'Fixture North' };
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
async function fixture(t, options) {
  const database = await startCompetitionRestFixture(options);
  const connect = (fetchImpl = fetch) => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl }); store.accessToken = async () => 'local-fixture-only'; return store; };
  const personal = connect(), raw = connect(), history = new AccountHistory({ store: personal }), accounts = {};
  for (const subject of ['publisher', 'follower', 'other']) accounts[subject] = await history.ensureAccount(subject);
  const points = new PublicIntroductions({ store: personal }), published = await points.save(accounts.publisher, { expectedRevision: 0, ...profile });
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })) };
  const registry = new PodGroupRegistry({ store: raw }), setups = new TrackerSetupStore({ store: raw, authorize: () => false });
  const competitions = new Competitions({ store: raw, podContentEraser: registry });
  const apps = []; let verifications = 0;
  history.ensureAccount = () => assert.fail('Follow must never create an account.');
  t.after(async () => { for (const app of apps) { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); } await database.close(); });
  async function open(overrides = {}) {
    const app = createRealtimeServer({ appEnv: 'test', autoRecoverRooms: false, durableRecoveryEnabled: false, ledger: new MemoryPlaytestLedger(),
      accountHistory: history, competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups },
      publicIntroductionTestManifest: manifest, privateFollowTestManifest: manifest,
      accountVerifier: { async verify(token) { verifications++; if (!Object.hasOwn(accounts, token)) throw { status: 401 }; return { providerSubject: token }; } }, ...overrides });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); apps.push(app);
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    async function call(operation, { subject = 'follower', body, method = 'POST', rawBody, headers = {} } = {}) {
      const path = operation.startsWith('/') ? operation : prefix + '/' + operation;
      const payload = method === 'GET' ? undefined : rawBody ?? JSON.stringify(body ?? {});
      const response = await fetch(origin + path, { method, headers: { ...(subject ? { authorization: 'Bearer ' + subject } : {}),
        'x-account-target': accounts[subject] ?? accounts.follower, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(payload === undefined ? {} : { body: payload }), signal: AbortSignal.timeout(10_000) });
      const text = await response.text(); return { status: response.status, data: text ? JSON.parse(text) : null, text, headers: response.headers };
    }
    return { call, origin };
  }
  return { database, connect, personal, raw, history, registry, competitions, accounts, points, published, manifest, open, verifications: () => verifications };
}
const ok = result => { assert.equal(result.status, 200, result.text); assert.equal(result.headers.get('cache-control'), 'no-store'); return result.data.data; };

test('mounted private Follow survives ordinary edits, requires fresh Follow after republish, and never lets stale retries undo Unfollow', { timeout: 25_000 }, async t => {
  const f = await fixture(t), { call } = await f.open(), introductionId = f.published.introductionId;
  assert.equal((await call('capability', { method: 'GET' })).status, 200);
  assert.deepEqual(ok(await call('state', { body: { introductionId } })), { state: { introductionId, revision: 0, following: false } });
  const follow = { introductionId, publicationRevision: 1, expectedRevision: 0, requestId: 'mounted_follow_1' };
  assert.deepEqual(ok(await call('follow', { body: follow })), { state: { introductionId, revision: 1, following: true } });
  const saved = async () => ok(await call('saved', { body: { limit: 12, cursor: null } }));
  assert.equal((await saved()).cards.length, 1);
  assert.deepEqual(ok(await call('saved', { subject: 'publisher', body: { limit: 12, cursor: null } })).cards, []);
  await f.points.save(f.accounts.publisher, { expectedRevision: 1, ...profile, introduction: 'Ordinary edit.' });
  assert.equal((await saved()).cards[0].introduction.publicationRevision, 2);
  await f.points.save(f.accounts.publisher, { expectedRevision: 2, ...profile, published: false });
  assert.deepEqual((await saved()).cards, []);
  await f.points.save(f.accounts.publisher, { expectedRevision: 3, ...profile });
  assert.deepEqual((await saved()).cards, []);
  assert.equal(ok(await call('follow', { body: follow })).state.following, false);
  const fresh = { ...follow, publicationRevision: 4, expectedRevision: 1, requestId: 'mounted_follow_2' };
  assert.equal(ok(await call('follow', { body: fresh })).state.revision, 2);
  assert.equal((await saved()).cards.length, 1);
  const remove = { introductionId, expectedRevision: 2, requestId: 'mounted_unfollow_1' };
  assert.deepEqual(ok(await call('unfollow', { body: remove })), { state: { introductionId, revision: 3, following: false } });
  assert.equal(ok(await call('follow', { body: fresh })).state.following, false);
  assert.deepEqual((await saved()).cards, []);
  assert.equal((await call('follow', { body: { ...fresh, expectedRevision: 1, requestId: 'stale_follow_new_id' } })).status, 409);
});

test('mounted absent Unfollow acknowledges inactive without enrolling either locator or creating a canonical row', { timeout: 10_000 }, async t => {
  const f = await fixture(t), { call } = await f.open(), introductionId = f.published.introductionId, before = f.database.calls.length;
  assert.deepEqual(ok(await call('unfollow', { body: { introductionId, expectedRevision: 0, requestId: 'absent_unfollow_1' } })), { state: { introductionId, revision: 0, following: false } });
  assert.ok(f.database.calls.slice(before).every(call => call.method === 'GET'));
  assert.equal(f.database.read('private-follows-v1.json'), null);
  assert.equal(f.database.read('pod-group-registry-v1.json'), null);
});

for (const heldMethod of ['assertPrivateFollowOwner', 'assertPrivateFollowPair']) test(`withdrawal during final saved ${heldMethod} cannot release an old public card`, { timeout: 15_000 }, async t => {
  const f = await fixture(t), { call } = await f.open(), introductionId = f.published.introductionId;
  ok(await call('follow', { body: { introductionId, publicationRevision: 1, expectedRevision: 0, requestId: 'held_saved_follow' } }));
  const entered = deferred(), gate = deferred(), original = f.registry[heldMethod].bind(f.registry); let calls = 0;
  t.after(() => gate.release());
  f.registry[heldMethod] = async (...args) => {
    const result = await original(...args);
    if (++calls === (heldMethod === 'assertPrivateFollowPair' ? 2 : 1)) { entered.release(); await gate.promise; }
    return result;
  };
  const pending = call('saved', { body: { limit: 12, cursor: null } }); await entered.promise;
  await f.points.save(f.accounts.publisher, { expectedRevision: 1, ...profile, published: false });
  gate.release(); const result = ok(await pending); assert.deepEqual(result.cards, []);
});

test('mounted default, invalid and non-test Follow routes deny before dependencies while incomplete nominal privacy blocks deletion early', { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  for (const overrides of [{ privateFollowTestManifest: undefined }, { privateFollowTestManifest: {} }, { appEnv: 'production' }, { appEnv: 'staging' },
    { privateFollowTestManifest: { accounts: [...f.manifest.accounts, f.manifest.accounts[0]] } }, { podContentPrivacy: undefined }]) {
    const { call } = await f.open(overrides), before = f.database.calls.length, verifications = f.verifications();
    for (const operation of ['follow', 'unfollow', 'state', 'saved', 'capability']) {
      const result = await call(operation, { subject: null, rawBody: '{BROKEN', method: operation === 'capability' ? 'GET' : 'POST', headers: { 'x-event-viewer-token': 'not-an-account' } });
      assert.equal(result.status, 404, result.text); assert.equal(result.data.error.code, 'FOLLOW_UNAVAILABLE');
    }
    if (overrides.podContentPrivacy === undefined && Object.hasOwn(overrides, 'podContentPrivacy')) {
      const result = await call('/api/account', { method: 'DELETE', subject: null, rawBody: '{BROKEN' });
      assert.equal(result.status, 503, result.text); assert.equal(result.data.error.code, 'ACCOUNT_DELETION_UNAVAILABLE');
    }
    assert.equal(f.verifications(), verifications); assert.equal(f.database.calls.length, before);
  }
});

test('Follow cannot widen the ready introduction producer or its exact admitted account pairs', { timeout: 10_000 }, async t => {
  const f = await fixture(t);
  for (const publicIntroductionTestManifest of [undefined, { accounts: f.manifest.accounts.filter(pair => pair.providerSubject !== 'publisher') },
    { accounts: f.manifest.accounts.map(pair => pair.providerSubject === 'publisher' ? { ...pair, accountId: 'acct_another_publisher' } : pair) }]) {
    const { call } = await f.open({ publicIntroductionTestManifest }), before = f.database.calls.length, verifications = f.verifications();
    for (const operation of ['follow', 'saved', 'capability']) {
      const result = await call(operation, { method: operation === 'capability' ? 'GET' : 'POST', body: { introductionId: f.published.introductionId,
        publicationRevision: 1, expectedRevision: 0, requestId: 'visibility_follow_1' } });
      assert.equal(result.status, 404, result.text);
    }
    assert.equal(f.verifications(), verifications); assert.equal(f.database.calls.length, before);
  }
});

for (const operation of ['saved', 'state']) test(`a follower closed during the final ${operation} pair wait receives no retained state or public text`, { timeout: 15_000 }, async t => {
  const f = await fixture(t), { call } = await f.open(), introductionId = f.published.introductionId;
  ok(await call('follow', { body: { introductionId, publicationRevision: 1, expectedRevision: 0, requestId: 'actor_close_follow' } }));
  const entered = deferred(), gate = deferred(), original = f.registry.assertPrivateFollowPair.bind(f.registry); let calls = 0;
  t.after(() => gate.release());
  f.registry.assertPrivateFollowPair = async (...args) => {
    const result = await original(...args);
    if (++calls === 2) { entered.release(); await gate.promise; }
    return result;
  };
  const pending = call(operation, { body: operation === 'saved' ? { limit: 12, cursor: null } : { introductionId } });
  await entered.promise; await f.history.closeDeletionTarget(f.accounts.follower); gate.release();
  const result = await pending;
  assert.equal(result.status, 409, result.text); assert.equal(result.data.error.code, 'ACCOUNT_TARGET_CHANGED');
  assert.ok(!result.text.includes(profile.displayName)); assert.ok(!result.text.includes(profile.introduction));
});

test('an introduction block follows the current public revision and hides both sides without changing publication', async t => {
  const f = await fixture(t), { call } = await f.open(), { introductionId } = f.published;
  const base = '/api/community/introductions/', body = { introductionId, publicationRevision: 1 };
  const block = (data, subject = 'follower') => call(base + 'block', { subject, body: data });
  const saved = async () => ok(await call('saved', { body: { limit: 12, cursor: null } })).cards;
  const blocks = new MeetupInvitationBlocks(f.personal);
  ok(await call('follow', { body: { ...body, expectedRevision: 0, requestId: 'intro_block_test' } }));
  assert.equal((await saved()).length, 1);
  assert.equal((await block(body, 'publisher')).status, 404);
  assert.equal((await block({ ...body, ownerId: f.accounts.other })).status, 400);
  const updated = await f.points.save(f.accounts.publisher, { ...profile, expectedRevision: 1, introduction: 'Changed' });
  assert.equal((await block(body)).status, 404);
  assert.deepEqual(await blocks.list(f.accounts.follower), []);
  const target = { introductionId, publicationRevision: updated.revision };
  for (let i = 0; i < 2; i++) assert.deepEqual(ok(await block(target)), { introductionId, blocked: true });
  const [entry] = await blocks.list(f.accounts.follower);
  assert.equal(entry.label, 'Introduction ' + introductionId.slice(-8));
  assert.equal((await blocks.list(f.accounts.follower)).length, 1);
  assert.deepEqual(await saved(), []);
  assert.equal((await call(base + 'open', { body: { introductionId } })).status, 404);
  assert.equal(ok(await call(base + 'open', { subject: 'other', body: { introductionId } })).introduction.introduction, 'Changed');
  const reverse = await f.points.save(f.accounts.follower, { ...profile, expectedRevision: 0 });
  assert.equal((await call(base + 'open', { subject: 'publisher', body: { introductionId: reverse.introductionId } })).status, 404);
  await blocks.unblock(f.accounts.follower, entry.id);
  assert.equal((await saved()).length, 1);
  assert.deepEqual(await f.points.own(f.accounts.publisher), updated);
  assert.equal((await block(target)).status, 409);
  assert.deepEqual(await blocks.list(f.accounts.follower), []);
  const opened = ok(await call(base + 'open', { body: { introductionId } }));
  assert.equal(opened.blockVersion, 1);
  assert.equal((await block({ ...target, blockVersion: '1' })).status, 400);
  ok(await block({ ...target, blockVersion: opened.blockVersion }));
});
