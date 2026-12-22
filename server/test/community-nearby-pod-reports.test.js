import assert from 'node:assert/strict';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION, captureAccountExportManifest } from '../../client/account-export-contract.mjs';
import { AccountHistory } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions, competitionStoreForEnvironment, scopePath } from '../src/competitions.js';
import { coordinateCompetitionWrites } from '../src/competition-write-coordinator.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { PodPublicListings, podListingPath } from '../src/community-nearby-pod-listings.js';
import { nearbyPodReportIdFor } from '../src/community-nearby-pod-reports.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';

const pods = '/api/community/nearby/pods', reports = '/api/community/nearby/pod-reports';
const representation = { 'x-nearby-pod-report-representation': '2' };
const reportPath = id => 'nearby-pod-reports-v1/' + id + '.json';
const refsPath = account => 'nearby-pod-report-refs-v1/' + account + '.json';
const grantPath = account => 'nearby-pod-report-grants-v1/' + account + '.json';
const preference = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const profile = { ...preference, areaId: 'fixture-salem', discoverable: true, acceptChallenges: true,
  displayName: 'A fictional Pod', introduction: 'Original Pod listing.' };
const activeGrant = { scope: 'nearby-pod-listing', revision: 1, active: true };

function result(response, status = 200) {
  assert.equal(response.status, status, response.text);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.data?.data;
}

async function fixture(t, hooks, namespace) {
  const db = await startCompetitionRestFixture(hooks);
  t.after(() => db.close());
  function connectNative() {
    const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture',
      fetchImpl: (url, init) => { assert.equal(new URL(url).origin, db.url); return fetch(url, init); } });
    store.accessToken = async () => 'local-fixture-only';
    return store;
  }
  const wrap = native => namespace ? coordinateCompetitionWrites(competitionStoreForEnvironment(native, namespace)) : native;
  const connect = () => wrap(connectNative());
  const native = connectNative(), store = wrap(native), personal = connectNative(), now = () => 1000;
  const history = new AccountHistory({ store: personal, now }), accounts = {};
  for (const subject of ['author', 'reporter', 'reviewer', 'successor']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now });
  const competitions = new Competitions({ store, now, podContentEraser: registry, podOwnershipEnabled: true });
  const source = await competitions.createPod(accounts.author, { name: 'Private fixture Pod', displayName: 'Author member' });
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })),
    pods: [source.id], areas: ['fixture-salem', 'fixture-other'] };
  await store.update(grantPath(accounts.reviewer), () => activeGrant);

  async function mount({ enabled = true, ...options } = {}) {
    let verifies = 0;
    const app = createRealtimeServer({ appEnv: 'test', now, accountHistory: history, autoRecoverRooms: false,
      accountVerifier: { verify: async providerSubject => { verifies++; return { providerSubject }; } },
      competitions, competitionEraser: competitions,
      podContentPrivacy: { registry, setups: new TrackerSetupStore({ store: personal, authorize: () => false }) },
      ...(enabled ? { nearbyPodTestManifest: manifest, nearbyPodReportTestManifest: { accounts: manifest.accounts } } : {}), ...options });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const close = () => {
      app.closePrivateChallengeLive(); app.server.closeAllConnections();
      return new Promise(resolve => app.server.close(resolve));
    };
    t.after(() => app.server.listening && close());
    async function call(path, subject, body, init = {}) {
      const response = await fetch('http://127.0.0.1:' + app.server.address().port + path, {
        method: init.method ?? (body === undefined ? 'GET' : 'POST'),
        headers: { authorization: 'Bearer ' + subject, 'x-account-target': accounts[subject],
          ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...init.headers },
        ...(body === undefined ? {} : { body: init.raw ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(12000),
      });
      const text = await response.text();
      return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null, text };
    }
    return { call, close, origin: 'http://127.0.0.1:' + app.server.address().port, verifications: () => verifies };
  }
  async function succeed() {
    const invite = await competitions.invite(accounts.author, 'pod', source.id);
    const joined = await competitions.joinPod(accounts.successor, invite.token, { displayName: 'Other member' });
    await competitions.podMemberAction(accounts.author, source.id, { action: 'admin', targetId: joined.me, enabled: true });
    await competitions.podMemberAction(accounts.author, source.id, { action: 'leave' });
  }
  async function deletePod(subject = 'author', interruptCleanup = false) {
    // An independently connected ledger represents a second executable while
    // the first producer still holds an actual conditional database write.
    const cleanupStore = connect(), cleanupRegistry = new PodGroupRegistry({ store: cleanupStore, now });
    const cleanup = new Competitions({ store: cleanupStore, now, podContentEraser: cleanupRegistry, podOwnershipEnabled: true });
    if (interruptCleanup) cleanupRegistry.erasePod = async () => { throw new Error('Fixture interrupted before Pod registry cleanup.'); };
    for (let tries = 0; tries < 5; tries++) {
      try { return await cleanup.deletePod(accounts[subject], source.id, { confirmationName: source.name }); }
      catch (cause) {
        if (cause.code !== 'POD_DELETION_PENDING') throw cause;
      }
    }
    assert.fail('Pod deletion did not finish.');
  }
  return { db, native, store, connect, personal, accounts, source, mount, succeed, deletePod, registry, competitions };
}

const publish = async (app, f, expectedRevision, changes = {}, subject = 'author') => result(await app.call(pods + '/profile', subject,
  { podId: f.source.id, ...profile, expectedRevision, ...changes }, { method: 'PUT' })).profile;
const browse = async (app, subject = 'reporter', areaId = profile.areaId) =>
  result(await app.call(pods + '/browse', subject, { areaId, preferences: preference })).pods;
const submit = (app, card, requestId, subject = 'reporter', areaId = profile.areaId) => app.call(reports + '/submit', subject,
  { areaId, listingId: card.listingId, publicationRevision: card.publicationRevision, reason: 'harassment', requestId });
const detail = (app, reportId, subject = 'reviewer', headers = representation) => app.call(reports + '/detail', subject, { reportId }, { headers });
const context = (app, reportId) => app.call(reports + '/context', 'reviewer', { reportId });
const decide = (app, reportId, action = 'hide') => app.call(reports + '/decide', 'reviewer',
  { reportId, action, ...(action !== 'finish-hide' ? { requestId: 'pod_review_' + action } : {}) });

async function ownExport(app, subject, account) {
  const headers = { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION };
  const response = await app.call('/api/account/export', subject, undefined, { headers });
  result(response);
  return captureAccountExportManifest(response.data, account).export.preferences;
}

async function erase(app, subject, targetAccountId) {
  const body = { deletionId: '32345678-1234-1234-1234-123456789abc', targetAccountId };
  for (let attempts = 0; attempts < 7; attempts++) {
    const response = await app.call('/api/account', subject, body, { method: 'DELETE' });
    if (response.status === 204) return;
    assert.equal(response.status, 503, response.text);
  }
  assert.fail('Account deletion did not finish.');
}

test('Pod listing report producer is fail-closed before verification, parsing or storage', async t => {
  const f = await fixture(t);
  for (const options of [{ enabled: false }, { appEnv: 'production' }, { appEnv: 'staging' }, { nearbyPodReportTestManifest: { accounts: [] } }]) {
    const app = await f.mount(options), before = f.db.calls.length;
    const response = await app.call(reports + '/submit', 'reporter', '{', { raw: true });
    result(response, 404);
    assert.equal(response.data.error.code, 'NEARBY_POD_REPORT_DISABLED');
    assert.equal(app.verifications(), 0);
    assert.equal(f.db.calls.length, before);
  }
});

test('Pod report metadata, exact reviewer visibility, successor publication and producer-off account and Pod erasure', { timeout: 30000 }, async t => {
  const f = await fixture(t), app = await f.mount();
  await publish(app, f, 0);
  const [old] = await browse(app);
  const { reportId } = result(await submit(app, old, 'submit_pod_original')).report;
  assert.deepEqual(result(await submit(app, old, 'submit_pod_original')).report, { reportId });
  result(await detail(app, reportId, 'reporter'), 403);
  result(await detail(app, reportId, 'author'), 403);
  assert.equal(result(await detail(app, reportId)).report.canHide, true);
  assert.deepEqual(result(await context(app, reportId)), {
    card: { displayName: profile.displayName, introduction: profile.introduction }, publicationRevision: 1,
  });

  const blocks = new MeetupInvitationBlocks(f.personal);
  await blocks.block(f.accounts.author, f.accounts.reviewer, 'Fixture reviewer');
  const [block] = await blocks.list(f.accounts.author);
  result(await context(app, reportId), 404);
  result(await decide(app, reportId), 404);
  assert.equal(Object.hasOwn(result(await detail(app, reportId)), 'card'), false);
  await blocks.unblock(f.accounts.author, block.id);
  await f.store.write(grantPath(f.accounts.reviewer), { ...activeGrant, revision: 2, active: false });
  result(await detail(app, reportId), 403);
  await f.store.write(grantPath(f.accounts.reviewer), { ...activeGrant, revision: 3 });

  await f.succeed();
  assert.deepEqual(await browse(app), []);
  const successor = await publish(app, f, 1, { displayName: 'Successor public Pod', introduction: 'Successor listing.' }, 'successor');
  assert.equal(successor.listingId, old.listingId);
  result(await context(app, reportId), 404);
  result(await decide(app, reportId), 409);
  result(await submit(app, old, 'stale_pod_publication'), 409);
  const retained = result(await detail(app, reportId));
  assert.deepEqual(retained, { report: { reportId, listingId: old.listingId, publicationRevision: 1,
    reason: 'harassment', submittedAt: 1000, state: 'open' } });
  assert.equal((await browse(app))[0].displayName, successor.displayName);
  const [fresh] = await browse(app);
  const child = result(await submit(app, fresh, 'submit_pod_successor')).report.reportId;
  assert.notEqual(child, reportId);

  const off = await f.mount({ enabled: false, competitions: null });
  const owned = await ownExport(off, 'reporter', f.accounts.reporter);
  assert.equal(owned.nearbyPodReports.length, 2);
  assert.ok(owned.nearbyPodReports.every(row => Object.keys(row).sort().join(',') === 'listingId,publicationRevision,reason,reportId,state,submittedAt'));
  assert.equal(Object.hasOwn(await ownExport(off, 'author', f.accounts.author), 'nearbyPodReports'), false);
  await erase(off, 'author', f.accounts.author);
  assert.deepEqual(await f.store.read(reportPath(reportId)), { state: 'closed' });
  assert.equal((await browse(app))[0].displayName, successor.displayName);
  assert.equal((await ownExport(off, 'reporter', f.accounts.reporter)).nearbyPodReports[0].reportId, child);
  assert.deepEqual(await f.deletePod('successor'), { deleted: true });
  assert.deepEqual(await f.store.read(podListingPath(f.source.id)), { state: 'closed' });
  assert.deepEqual(await f.store.read(reportPath(child)), { state: 'closed' });
  assert.equal(Object.hasOwn(await ownExport(off, 'reporter', f.accounts.reporter), 'nearbyPodReports'), false);
  await erase(off, 'reviewer', f.accounts.reviewer);
  assert.equal(await f.store.read(grantPath(f.accounts.reviewer)), null);
});

test('lost Pod Hide ACK settles without changing a successor, and a prepared save cannot restore the cleared receipt', { timeout: 25000 }, async t => {
  const f = await fixture(t), first = await f.mount();
  await publish(first, f, 0);
  const [old] = await browse(first);
  const { reportId } = result(await submit(first, old, 'submit_pod_lost_hide')).report;
  const sourcePath = podListingPath(f.source.id), nativeFetch = f.store.fetch;
  let lost = false;
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!lost && init?.method === 'PUT' && new URL(url).pathname === '/' + sourcePath && response.ok
      && JSON.parse(init.body).moderationReceipt === reportId) {
      lost = true;
      await response.arrayBuffer();
      throw new Error('Fixture lost Pod Hide acknowledgement.');
    }
    return response;
  };
  try { result(await decide(first, reportId), 503); }
  finally { f.store.fetch = nativeFetch; }
  assert.equal(lost, true);
  assert.deepEqual(await browse(first), []);
  const hidden = result(await first.call(pods + '/own', 'author', { podId: f.source.id })).profile;
  assert.equal(hidden.revision, 2);
  assert.equal(hidden.discoverable, false);
  assert.equal(hidden.acceptChallenges, true);
  assert.equal(Object.hasOwn(hidden, 'moderationReceipt'), false);
  const groupExport = await first.call('/api/account/export/pod-content', 'author', { targetAccountId: f.accounts.author, limit: 20, cursor: null },
    { headers: { 'x-pod-story-representation': '3', 'x-pod-report-representation': '1' } });
  assert.equal(result(groupExport).entries.find(row => row.kind === 'pod-public-listing').listingId, old.listingId);
  assert.doesNotMatch(groupExport.text, /moderationReceipt|nearby_pod_report_/);

  await f.succeed();
  const successor = await publish(first, f, 2, { areaId: 'fixture-other', introduction: 'Second owner choice.' }, 'successor');
  const listings = new PodPublicListings({ store: f.store }), current = await listings.read(f.source.id);
  assert.equal(current.moderationReceipt, reportId);
  const prepared = await listings.prepare(f.source.id, { ...profile, areaId: 'fixture-other',
    expectedRevision: successor.revision, introduction: 'A subsequent save.' }, current.ownerBinding);
  await first.close();
  const restarted = await f.mount();
  assert.equal(result(await detail(restarted, reportId)).report.canFinishHide, true);
  assert.deepEqual(result(await decide(restarted, reportId, 'finish-hide')).report, { reportId, state: 'hidden' });
  assert.deepEqual(result(await restarted.call(pods + '/own', 'successor', { podId: f.source.id })).profile, successor);
  const saved = await listings.commit(f.source.id, prepared);
  assert.equal(saved.introduction, 'A subsequent save.');
  assert.equal(Object.hasOwn(await listings.read(f.source.id), 'moderationReceipt'), false);
  assert.equal((await browse(restarted, 'reporter', 'fixture-other'))[0].publicationRevision, saved.revision);
  const off = await f.mount({ enabled: false });
  await erase(off, 'reporter', f.accounts.reporter);
  assert.deepEqual(await f.store.read(reportPath(reportId)), { state: 'closed' });
  assert.deepEqual(result(await restarted.call(pods + '/own', 'successor', { podId: f.source.id })).profile, saved);
});

for (const heldWrite of ['author reservation', 'first report point']) test(
  'producer-off Pod deletion fences the held ' + heldWrite + ' without retaining a private source',
  { timeout: 20000 }, async t => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let path, held = false;
    t.after(() => release.resolve());
    const f = await fixture(t, { beforeConditionalPut: async call => {
      if (held || call.path !== path) return;
      held = true; entered.resolve(); await release.promise;
    } });
    const app = await f.mount(), off = await f.mount({ enabled: false });
    await publish(app, f, 0);
    const [card] = await browse(app);
    const id = nearbyPodReportIdFor(f.accounts.reporter, card.listingId, card.publicationRevision);
    path = '/' + (heldWrite === 'first report point' ? reportPath(id) : refsPath(f.accounts.author));
    const writing = submit(app, card, 'held_pod_submission');
    try {
      await Promise.race([entered.promise, writing.then(response => assert.fail('No native call held: ' + response.text))]);
      if (heldWrite === 'first report point') {
        const ref = f.db.read(refsPath(f.accounts.author)).reports[id];
        assert.deepEqual(Object.keys(ref).sort(), ['role', 'sourceTag']);
        assert.match(ref.sourceTag, /^[a-f0-9]{64}$/);
      }
      assert.deepEqual(await f.deletePod(), { deleted: true });
      assert.equal(f.db.read(scopePath('pod', f.source.id)).deleted, true);
    } finally { release.resolve(); }
    const response = await writing;
    assert.ok([404, 409].includes(response.status), response.text);
    assert.equal(Object.hasOwn(response.data, 'data'), false);
    assert.deepEqual(await f.store.read(reportPath(id)), { state: 'closed' });
    assert.equal(f.db.read(refsPath(f.accounts.author)).reports?.[id], undefined);
    assert.equal(Object.hasOwn(await ownExport(off, 'reporter', f.accounts.reporter), 'nearbyPodReports'), false);
    assert.ok(f.db.conflicts > 0);
  });

test('namespaced coordinated Pod Hide forwards the native beforeWrite guard to the exact listing PUT', { timeout: 22000 }, async t => {
  const f = await fixture(t, undefined, 'staging'), app = await f.mount();
  await publish(app, f, 0);
  const [card] = await browse(app);
  const { reportId } = result(await submit(app, card, 'namespace_grant_revoke')).report;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const path = '/staging/' + podListingPath(f.source.id), nativeFetch = f.native.fetch;
  let held = false;
  t.after(() => release.resolve());
  f.native.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!held && new URL(url).pathname === path && init?.headers?.['x-firebase-etag']) {
      held = true;
      entered.resolve();
      await release.promise;
    }
    return response;
  };
  const hiding = decide(app, reportId);
  let marker;
  try {
    await Promise.race([entered.promise, hiding.then(response => assert.fail('No listing CAS held: ' + response.text))]);
    await f.connect().update(grantPath(f.accounts.reviewer), () => ({ ...activeGrant, revision: 2, active: false }));
    marker = f.db.calls.length;
  } finally { release.resolve(); }
  try { result(await hiding, 403); }
  finally { f.native.fetch = nativeFetch; }
  assert.equal(f.db.read(path).discoverable, true);
  assert.ok(f.db.calls.slice(marker).every(call => call.path !== path || call.method !== 'PUT'));
});

test('Context rechecks canonical Pod tenure after a held visibility read with registry cleanup still pending', { timeout: 22000 }, async t => {
  const f = await fixture(t, undefined, 'staging'), app = await f.mount();
  await publish(app, f, 0);
  const [card] = await browse(app);
  const { reportId } = result(await submit(app, card, 'pod_hold_context_blocks')).report;
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), nativeFetch = f.personal.fetch;
  const path = '/account-history/meetup-invitation-blocks/' + f.accounts.reviewer + '.json';
  let held = false;
  t.after(() => release.resolve());
  f.personal.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!held && new URL(url).pathname === path) {
      held = true;
      entered.resolve();
      await release.promise;
    }
    return response;
  };
  const opening = context(app, reportId);
  try {
    await Promise.race([entered.promise, opening.then(response => assert.fail('No Context visibility read held: ' + response.text))]);
    await assert.rejects(f.deletePod('author', true));
    assert.equal(f.db.read('/staging/' + scopePath('pod', f.source.id)).deleted, true);
    assert.equal(f.db.read('/staging/' + podListingPath(f.source.id)).discoverable, true);
    assert.equal(f.db.read('/staging/' + reportPath(reportId)).state, 'open');
  } finally { release.resolve(); }
  try {
    const response = await opening;
    assert.equal(response.status, 404, response.text);
    assert.deepEqual(Object.keys(response.data), ['error']);
    assert.doesNotMatch(response.text, /Original Pod listing/);
  } finally { f.personal.fetch = nativeFetch; }
});

test('the canonical Pod terminal marker suppresses report detail, context and decisions before listing cleanup', async t => {
  const f = await fixture(t), app = await f.mount();
  await publish(app, f, 0);
  const [card] = await browse(app);
  const { reportId } = result(await submit(app, card, 'pod_canonical_close')).report;
  const cleanup = f.registry.erasePod.bind(f.registry);
  f.registry.erasePod = async () => { throw new Error('Fixture interrupted before Pod registry cleanup.'); };
  try {
    await assert.rejects(f.competitions.deletePod(f.accounts.author, f.source.id, { confirmationName: f.source.name }));
  } finally { f.registry.erasePod = cleanup; }
  assert.equal(f.db.read(scopePath('pod', f.source.id)).deleted, true);
  assert.equal(f.db.read(podListingPath(f.source.id)).discoverable, true);
  assert.equal(f.db.read(reportPath(reportId)).state, 'open');
  const before = f.db.calls.length;
  result(await detail(app, reportId), 404);
  result(await context(app, reportId), 404);
  result(await decide(app, reportId), 404);
  assert.equal(Object.hasOwn(await ownExport(app, 'reporter', f.accounts.reporter), 'nearbyPodReports'), false);
  assert.ok(f.db.calls.slice(before).every(call => call.method === 'GET'));
  assert.deepEqual(await f.deletePod(), { deleted: true });
  assert.deepEqual(await f.store.read(reportPath(reportId)), { state: 'closed' });
});

async function publishedPostFixture(t) {
  const f = await fixture(t), app = await f.mount({ podConversationEnabled: true, podFeedEnabled: true });
  const { publicFromVersion } = await f.competitions.podMemberAction(f.accounts.author, f.source.id, { action: 'visibility', visibility: 'public' });
  const { listingId, revision: publicationRevision } = await publish(app, f, 0);
  const target = { listingId, publicationRevision, areaId: profile.areaId };
  for (const text of ['First public notice', 'Second public notice']) {
    result(await app.call(pods + '/post', 'author', { podId: f.source.id, publicationRevision, publicFromVersion,
      text, createRequestId: 'public_post_' + text[0] }));
  }
  const { posts } = result(await app.call(pods + '/posts', 'reporter', { ...target, kind: 'pod' }, { headers: { 'x-nearby-post-reports': '1' } }));
  assert.equal(posts.length, 2);
  const file = postRef => app.call(reports + '/submit', 'reporter', { ...target, reason: 'spam', requestId: 'submit_post_fixture', postRef });
  return { f, app, posts, file, target };
}

test('post reports are source-specific, require fresh reviewer access and explicit listing-wide action', async t => {
  const { f, app, posts, file, target } = await publishedPostFixture(t);
  const [first, second] = posts;
  result(await file('A'.repeat(64)), 400);
  result(await file('0'.repeat(64)), 409);
  const { reportId } = result(await file(first.postRef)).report;
  assert.equal(reportId, nearbyPodReportIdFor(f.accounts.reporter, target.listingId, target.publicationRevision, first.postRef));
  assert.equal(result(await file(first.postRef)).report.reportId, reportId);
  const other = result(await file(second.postRef)).report.reportId;
  assert.notEqual(other, reportId);
  const listingReport = result(await submit(app, target, 'report_listing_1')).report.reportId;
  assert.notEqual(listingReport, reportId);
  result(await decide(app, listingReport, 'hide-post'), 409);
  const stored = f.db.read(reportPath(reportId));
  assert.equal(stored.sourceBinding.postRef, first.postRef);
  assert.match(stored.sourceBinding.postId, /^post_[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(await ownExport(app, 'reporter', f.accounts.reporter)).includes(stored.sourceBinding.postId), false);
  assert.ok(!JSON.stringify(stored).includes(first.text));
  result(await app.call(reports + '/context', 'reporter', { reportId }), 403);
  const report = result(await detail(app, reportId)).report;
  assert.equal(Object.hasOwn(report, 'postId'), false);
  assert.equal(report.postRef, first.postRef); assert.equal(report.canHide, true);
  assert.deepEqual(result(await context(app, reportId)), { card: { displayName: profile.displayName, introduction: profile.introduction },
    publicationRevision: target.publicationRevision, post: first });
  result(await decide(app, reportId), 409);
  assert.equal((await browse(app)).length, 1);
  assert.equal(result(await decide(app, reportId, 'hide-listing')).report.state, 'hidden');
  assert.deepEqual(await browse(app), []);
  result(await context(app, other), 404);
  await f.deletePod();
  for (const id of [reportId, other]) assert.deepEqual(f.db.read(reportPath(id)), { state: 'closed' });
});

test('post reports cannot read, replay or hide a retired source after public visibility reopens', async t => {
  const { f, app, posts, file } = await publishedPostFixture(t);
  const { reportId } = result(await file(posts[0].postRef)).report;
  for (const visibility of ['private', 'public']) {
    await f.competitions.podMemberAction(f.accounts.author, f.source.id, { action: 'visibility', visibility });
  }
  result(await file(posts[0].postRef), 404);
  result(await file(posts[1].postRef), 409);
  result(await context(app, reportId), 404);
  assert.equal(result(await detail(app, reportId)).report.canHide, undefined);
  result(await decide(app, reportId, 'hide-listing'), 404);
  assert.equal((await browse(app)).length, 1);
  assert.equal(result(await decide(app, reportId, 'decline')).report.state, 'declined');
});

test('Reviewer post snapshot closes on a Pod visibility change without revealing the reason', async t => {
  const { f, app, posts, file } = await publishedPostFixture(t);
  const { reportId } = result(await file(posts[0].postRef)).report;
  const open = subject => fetch(app.origin + reports + '/context', {
    method: 'POST', signal: AbortSignal.timeout(12000),
    headers: { authorization: 'Bearer ' + subject, 'x-account-target': f.accounts[subject],
      'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ reportId }),
  });
  const denied = await open('author');
  assert.equal(denied.status, 403);
  assert.equal((await denied.text()).includes(posts[0].text), false);
  const response = await open('reviewer');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  const receipt = JSON.parse((await reader.read()).value.slice(6));
  assert.equal(receipt.targetAccountId, f.accounts.reviewer);
  assert.deepEqual(receipt.data.post, posts[0]);
  await f.competitions.podMemberAction(f.accounts.author, f.source.id, { action: 'visibility', visibility: 'hidden' });
  assert.equal((await reader.read()).value, 'data: {"type":"closed"}\n\n');
  assert.equal((await reader.read()).done, true);
});

test('Reviewer post context survives unchanged remote checks then closes on independent grant revocation', { timeout: 20000 }, async t => {
  const { f, posts, file } = await publishedPostFixture(t);
  const { reportId } = result(await file(posts[0].postRef)).report;
  // Independent connections share the fixture database but no access watchers.
  const store = f.connect(), personal = f.connect(), now = () => 1000;
  const registry = new PodGroupRegistry({ store, now });
  const competitions = new Competitions({ store, now, podContentEraser: registry, podOwnershipEnabled: true });
  const observer = await f.mount({
    accountHistory: new AccountHistory({ store: personal, now }), competitions, competitionEraser: competitions,
    podContentPrivacy: { registry, setups: new TrackerSetupStore({ store: personal, authorize: () => false }) },
    podConversationEnabled: true, podFeedEnabled: true, nearbyPodRecheckMs: 60,
  });
  const response = await fetch(observer.origin + reports + '/context', {
    method: 'POST', signal: AbortSignal.timeout(12000),
    headers: { authorization: 'Bearer reviewer', 'x-account-target': f.accounts.reviewer,
      'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify({ reportId }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let initial = '';
  while (!initial.includes('\n\n')) {
    const { value, done } = await reader.read();
    assert.equal(done, false);
    initial += value;
  }
  const receipt = JSON.parse(initial.slice(6));
  assert.equal(receipt.targetAccountId, f.accounts.reviewer);
  assert.deepEqual(receipt.data.post, posts[0]);

  // Reaching a second fresh authorization proves the first check kept the
  // same subscription open. Several grant lookups can occur within one check.
  const start = f.db.calls.length, verified = observer.verifications();
  for (let i = 0; i < 200 && observer.verifications() < verified + 2; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(observer.verifications() >= verified + 2);
  const checks = f.db.calls.slice(start), path = grantPath(f.accounts.reviewer);
  assert.ok(checks.some(call => call.path.endsWith('/' + path)));
  assert.ok(checks.every(call => call.method === 'GET'));
  await f.store.update(path, () => ({ ...activeGrant, revision: 2, active: false }));
  let tail = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    tail += value;
  }
  assert.equal(tail, 'data: {"type":"closed"}\n\n');
});

test('single post hide recovers a lost acknowledgement without withdrawing the listing or another post', async t => {
  const { f, app, posts, file, target } = await publishedPostFixture(t);
  const [first, second] = posts;
  const { reportId } = result(await file(first.postRef)).report;
  const duplicate = result(await app.call(reports + '/submit', 'successor', {
    ...target, postRef: first.postRef, requestId: 'duplicate_report_1', reason: 'spam',
  })).report.reportId;
  const original = f.db.read(podListingPath(f.source.id));
  const read = async () => result(await app.call(pods + '/posts', 'reporter', { ...target, kind: 'pod' },
    { headers: { 'x-nearby-post-reports': '1' } })).posts;
  assert.equal(result(await detail(app, reportId)).report.canHidePost, true);
  const hide = f.registry.hidePublicPodText.bind(f.registry);
  f.registry.hidePublicPodText = async (...args) => {
    await hide(...args);
    throw new Error('Simulated lost acknowledgement');
  };
  result(await decide(app, reportId, 'hide-post'), 503);
  assert.deepEqual(await read(), [second]);
  const pending = result(await detail(app, reportId)).report;
  assert.equal(pending.hideTarget, 'post');
  assert.equal(pending.state, 'hidden');
  assert.equal(pending.canFinishHide, true);
  result(await decide(app, reportId, 'hide-listing'), 409);
  result(await context(app, duplicate), 404);
  result(await decide(app, duplicate, 'hide-listing'), 404);
  assert.equal(result(await detail(app, duplicate)).report.canHide, undefined);
  assert.equal(result(await decide(app, reportId, 'finish-hide')).report.state, 'hidden');
  assert.equal(result(await decide(app, reportId, 'hide-post')).report.state, 'hidden');
  assert.deepEqual(f.db.read(podListingPath(f.source.id)), original);
  const { postId } = f.db.read(reportPath(reportId)).sourceBinding;
  assert.equal((await f.registry.resolvePublished(f.source.id, postId)).entry.content.text, first.text);
  await f.deletePod();
  assert.deepEqual(f.db.read(reportPath(reportId)), { state: 'closed' });
});

test('pending single post hide rechecks the reviewer grant, then finish-hide only hides that post', async t => {
  const { f, app, posts, file, target } = await publishedPostFixture(t);
  const { reportId } = result(await file(posts[0].postRef)).report;
  const hide = f.registry.hidePublicPodText.bind(f.registry);
  f.registry.hidePublicPodText = async (...args) => {
    await f.store.update(grantPath(f.accounts.reviewer), () => ({ ...activeGrant, active: false, revision: 2 }));
    return hide(...args);
  };
  result(await decide(app, reportId, 'hide-post'), 403);
  f.registry.hidePublicPodText = hide;
  await f.store.update(grantPath(f.accounts.reviewer), () => ({ ...activeGrant, revision: 3 }));
  const pending = result(await detail(app, reportId)).report;
  assert.equal(pending.state, 'open'); assert.equal(pending.hideTarget, 'post'); assert.equal(pending.canFinishHide, true);
  result(await decide(app, reportId, 'hide-listing'), 409);
  assert.equal(result(await decide(app, reportId, 'finish-hide')).report.state, 'hidden');
  assert.equal((await browse(app)).length, 1);
  const current = result(await app.call(pods + '/posts', 'reporter', { ...target, kind: 'pod' })).posts;
  assert.deepEqual(current, [{ text: posts[1].text, createdAt: posts[1].createdAt }]);
});

test('stale single post hides can be declined after another hide or a listing revision, without touching the listing', async t => {
  const { f, app, posts, file, target } = await publishedPostFixture(t);
  const first = result(await file(posts[0].postRef)).report.reportId;
  const second = result(await file(posts[1].postRef)).report.reportId;
  const other = result(await app.call(reports + '/submit', 'successor', {
    ...target, postRef: posts[0].postRef, requestId: 'other_post_report', reason: 'spam',
  })).report.reportId;
  const hide = f.registry.hidePublicPodText.bind(f.registry);
  f.registry.hidePublicPodText = async () => { throw new Error('Simulated interruption before write'); };
  for (const id of [first, second]) result(await decide(app, id, 'hide-post'), 503);
  f.registry.hidePublicPodText = hide;
  result(await decide(app, first, 'decline'), 409);
  assert.equal(result(await decide(app, other, 'hide-post')).report.state, 'hidden');
  for (const id of [first, second]) {
    if (id === second) await publish(app, f, 1, { introduction: 'Updated introduction' });
    const original = f.db.read(podListingPath(f.source.id));
    const pending = result(await detail(app, id)).report;
    assert.equal(pending.hideTarget, 'post');
    assert.equal(pending.canFinishHide, undefined);
    assert.equal(pending.hidePending, undefined);
    assert.equal(result(await decide(app, id, 'decline')).report.state, 'declined');
    assert.equal(result(await detail(app, id)).report.hideTarget, undefined);
    result(await decide(app, id, 'finish-hide'), 409);
    assert.deepEqual(f.db.read(podListingPath(f.source.id)), original);
  }
});

test('erasing a reporter during a pending single post hide fences the post without changing the listing', async t => {
  const { f, app, posts, file, target } = await publishedPostFixture(t);
  const { reportId } = result(await file(posts[0].postRef)).report;
  const original = f.db.read(podListingPath(f.source.id));
  f.registry.hidePublicPodText = async () => { throw new Error('Interrupted after reservation'); };
  result(await decide(app, reportId, 'hide-post'), 503);
  let fences = 0;
  const fence = f.registry.fencePublicPodText.bind(f.registry);
  f.registry.fencePublicPodText = async (...args) => { fences++; return fence(...args); };
  await erase(app, 'reporter', f.accounts.reporter);
  assert.ok(fences > 0);
  assert.deepEqual(f.db.read(reportPath(reportId)), { state: 'closed' });
  assert.deepEqual(f.db.read(podListingPath(f.source.id)), original);
  assert.equal(result(await app.call(pods + '/posts', 'successor', { ...target, kind: 'pod' })).posts.length, 2);
});

test('Pod removal closes an interrupted post hide without requiring the original reviewer', async t => {
  const { f, app, posts, file } = await publishedPostFixture(t);
  const { reportId } = result(await file(posts[0].postRef)).report;
  f.registry.hidePublicPodText = async () => { throw new Error('Interrupted before post write'); };
  result(await decide(app, reportId, 'hide-post'), 503);
  const pending = f.db.read(reportPath(reportId));
  assert.equal(pending.state, 'hiding');
  assert.equal(pending.sourceBinding.hideTarget, 'post');
  await f.store.update(grantPath(f.accounts.reviewer), () => null);
  assert.deepEqual(await f.deletePod(), { deleted: true });
  assert.deepEqual(f.db.read(reportPath(reportId)), { state: 'closed' });
});
