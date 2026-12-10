import assert from 'node:assert/strict';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { AccountHistory } from '../src/account-history.js';
import { PublicIntroductions, introductionIdFor, introductionPath } from '../src/public-introductions.js';
import { createPublicIntroductionService } from '../src/public-introduction-service.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION, captureAccountExportManifest } from '../../client/account-export-contract.mjs';

const desired = { published: true, displayName: 'Mira', introduction: 'Precons welcome.', locationLabel: 'Fictional North' };
const gate = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
async function fixture(t, options) {
  const db = await startCompetitionRestFixture(options); t.after(() => db.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture', namespace: 'public-introduction-test' });
  store.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store }), accounts = {};
  for (const subject of ['intro-owner', 'intro-viewer']) accounts[subject] = await history.ensureAccount(subject);
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })) };
  const service = createPublicIntroductionService({ appEnv: 'test', manifest, accountHistory: history });
  return { db, store, history, accounts, manifest, service, points: new PublicIntroductions({ store }) };
}
test('default-off and invalid/non-test introduction factories inspect no dependencies', () => {
  const poisoned = new Proxy({}, { get() { assert.fail('Disabled feature touched a dependency'); } });
  for (const options of [{}, { appEnv: 'production', manifest: { accounts: [] } }, { appEnv: 'test', manifest: { accounts: [] } }]) {
    assert.equal(createPublicIntroductionService({ ...options, accountHistory: poisoned }), null);
  }
});
test('native owner revision, exact duplicate retry and conditional conflict preserve one point', async t => {
  const f = await fixture(t), owner = f.accounts['intro-owner'];
  const first = await f.service.save('intro-owner', owner, { expectedRevision: 0, ...desired });
  assert.equal(first.data.profile.revision, 1); assert.equal(first.data.profile.introductionId, introductionIdFor(owner));
  const retry = await f.service.save('intro-owner', owner, { expectedRevision: 0, ...desired }); assert.deepEqual(retry, first);
  await assert.rejects(f.service.save('intro-owner', owner, { expectedRevision: 0, ...desired, displayName: 'Other' }), { code: 'INTRODUCTION_CONFLICT' });
  await assert.rejects(f.service.save('intro-viewer', owner, { expectedRevision: 1, ...desired }), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.service.save('intro-owner', owner, { expectedRevision: 1, ...desired, accountId: owner }), { code: 'INTRODUCTION_INPUT' });
  assert.equal((await f.points.own(owner)).revision, 1);
});
test('native lost storage ACK recovers only exact desired state and revision', async t => {
  const f = await fixture(t), owner = f.accounts['intro-owner'], original = f.store.update.bind(f.store); let lose = true;
  f.store.update = async (path, change) => { const saved = await original(path, change); if (path === introductionPath(introductionIdFor(owner)) && lose) { lose = false; throw new Error('lost ACK'); } return saved; };
  await assert.rejects(f.points.save(owner, { expectedRevision: 0, ...desired }), { code: 'INTRODUCTION_SAVE_UNKNOWN' });
  assert.equal((await f.points.save(owner, { expectedRevision: 0, ...desired })).revision, 1);
});
test('owner GET final account wait cannot return a profile after terminal owner closure', async t => {
  const f = await fixture(t), owner = f.accounts['intro-owner']; await f.service.save('intro-owner', owner, { expectedRevision: 0, ...desired });
  const entered = gate(), released = gate(), original = f.history.existingAccount.bind(f.history); let count = 0;
  t.after(() => released.release());
  f.history.existingAccount = async subject => { const account = await original(subject); if (subject === 'intro-owner' && ++count === 4) { entered.release(); await released.promise; } return account; };
  const reading = f.service.get('intro-owner', owner), rejected = assert.rejects(reading, { code: 'INTRODUCTION_UNAVAILABLE' });
  await entered.promise; await f.history.closeDeletionTarget(owner); released.release(); await rejected;
});
test('exact signed-in nonmember read releases only chosen fields and fails after withdrawal', async t => {
  const f = await fixture(t), owner = f.accounts['intro-owner'], viewer = f.accounts['intro-viewer'], introductionId = introductionIdFor(owner);
  await f.service.save('intro-owner', owner, { expectedRevision: 0, ...desired });
  const read = await f.service.open('intro-viewer', viewer, { introductionId });
  assert.deepEqual(read.data, { introduction: { introductionId, publicationRevision: 1, displayName: 'Mira', introduction: 'Precons welcome.', locationLabel: 'Fictional North' } });
  assert.equal(JSON.stringify(read.data).includes('acct_'), false);
  await f.service.save('intro-owner', owner, { expectedRevision: 1, ...desired, published: false });
  await assert.rejects(f.service.open('intro-viewer', viewer, { introductionId }), { code: 'INTRODUCTION_UNAVAILABLE' });
});
test('producer-off AccountHistory export retains introduction and terminal owner closure fences a held first PUT', async t => {
  let armed = false; const entered = gate(), released = gate();
  const f = await fixture(t, { beforeConditionalPut: async call => { if (armed && call.path.includes('public-introductions-v1')) { armed = false; entered.release(); await released.promise; } } });
  const owner = f.accounts['intro-owner']; t.after(() => released.release());
  armed = true;
  const saving = f.points.save(owner, { expectedRevision: 0, ...desired }); const rejected = assert.rejects(saving, { code: 'ACCOUNT_TARGET_CHANGED' });
  await entered.promise; await f.history.closeDeletionTarget(owner); released.release(); await rejected;
  assert.deepEqual(await f.store.read(introductionPath(introductionIdFor(owner))), { state: 'closed' });
  const peer = f.accounts['intro-viewer']; await f.points.save(peer, { expectedRevision: 0, ...desired });
  const recovered = new AccountHistory({ store: f.store });
  assert.equal((await recovered.export(peer)).preferences.publicIntroduction.displayName, 'Mira');
  await recovered.closeDeletionTarget(peer); await recovered.purgeDeletionTarget(peer);
  assert.equal(await f.points.export(peer), undefined);
  await assert.rejects(f.points.save(peer, { expectedRevision: 1, ...desired }), { code: 'ACCOUNT_TARGET_CHANGED' });
});
test('mounted disabled route touches no verifier; producer-off complete export and account deletion retain introduction privacy', async t => {
  const f = await fixture(t), owner = f.accounts['intro-owner'], registry = new PodGroupRegistry({ store: f.store }), setups = new TrackerSetupStore({ store: f.store, authorize: () => false });
  const competitions = new Competitions({ store: f.store, podContentEraser: registry }); let verifications = 0;
  async function mounted(enabled) {
    const app = createRealtimeServer({ appEnv: 'test', accountHistory: f.history, accountVerifier: { verify: async value => { verifications++; return { providerSubject: value }; } },
      competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups }, autoRecoverRooms: false,
      ...(enabled ? { publicIntroductionTestManifest: f.manifest } : {}) });
    await new Promise(done => app.server.listen(0, '127.0.0.1', done));
    t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(done => app.server.close(done)); });
    return async (path, method = 'GET', body, headers = {}) => {
      const response = await fetch(`http://127.0.0.1:${app.server.address().port}` + path, { method, headers: { authorization: 'Bearer intro-owner', 'x-account-target': owner,
        ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, headers: response.headers, body: response.status === 204 ? null : await response.json() };
    };
  }
  const off = await mounted(false), calls = f.db.calls.length;
  assert.equal((await off('/api/community/introductions/profile', 'PUT', { expectedRevision: 0, ...desired })).status, 404);
  assert.equal(f.db.calls.length, calls); assert.equal(verifications, 0);
  const on = await mounted(true);
  assert.deepEqual((await on('/api/community/introductions/capability')).body, { enabled: true, syntheticOnly: true });
  assert.equal((await on('/api/community/introductions/profile', 'PUT', { expectedRevision: 0, ...desired })).status, 200);
  const exported = await off('/api/account/export', 'GET', undefined, { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION, 'x-pod-game-story-representation': '1', 'x-pod-report-representation': '1' });
  assert.equal(exported.status, 200);
  const captured = captureAccountExportManifest(exported.body, owner); assert.equal(captured.export.preferences.publicIntroduction.displayName, 'Mira');
  const context = await off('/api/account/deletion-context'); assert.equal(context.status, 200);
  assert.equal((await off('/api/account', 'DELETE', { deletionId: '32345678-1234-1234-1234-123456789abc', targetAccountId: owner })).status, 204);
  assert.deepEqual(await f.store.read(introductionPath(introductionIdFor(owner))), { state: 'closed' });
});
