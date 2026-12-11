import assert from 'node:assert/strict';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION, captureAccountExportManifest } from '../../client/account-export-contract.mjs';
import { AccountHistory, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { nearbyPlayerReportIdFor } from '../src/community-nearby-player-reports.js';

const nearby = '/api/community/nearby', reports = nearby + '/player-reports', requests = nearby + '/requests';
const reportPath = id => 'account-history/nearby-player-reports-v1/' + id + '.json';
const refsPath = account => 'account-history/nearby-player-report-refs-v1/' + account + '.json';
const grantPath = account => 'account-history/nearby-player-report-grants-v1/' + account + '.json';
const preference = { deckExpectations: ['precon'], availability: ['sat-afternoon'] };
const profile = { ...preference, areaId: 'fixture-salem', discoverable: true, acceptChallenges: true,
  displayName: 'A fictional player', introduction: 'Original listing.' };
const grant = { scope: 'nearby-player-listing', revision: 1, active: true };
const result = (response, status = 200) => {
  assert.equal(response.status, status, response.text);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.data?.data;
};

async function fixture(t, hooks, storeEnvironment = 'test') {
  const db = await startCompetitionRestFixture(hooks);
  t.after(() => db.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture',
    fetchImpl: (url, init) => { assert.equal(new URL(url).origin, db.url); return fetch(url, init); } });
  store.accessToken = async () => 'local-fixture-only';
  const personal = accountHistoryStoreForEnvironment(store, storeEnvironment);
  const now = () => 1000, history = new AccountHistory({ store: personal, now }), accounts = {};
  for (const subject of ['author', 'reporter', 'reviewer', 'observer']) accounts[subject] = await history.ensureAccount(subject);
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })),
    areas: ['fixture-salem', 'fixture-other'] };
  const registry = new PodGroupRegistry({ store, now }), competitions = new Competitions({ store, now, podContentEraser: registry });
  await personal.write(grantPath(accounts.reviewer), grant);
  async function mount({ enabled = true, ...options } = {}) {
    let verifications = 0;
    const app = createRealtimeServer({ appEnv: 'test', now, accountHistory: history, autoRecoverRooms: false,
      accountVerifier: { verify: async providerSubject => { verifications++; return { providerSubject }; } },
      competitions, competitionEraser: competitions,
      podContentPrivacy: { registry, setups: new TrackerSetupStore({ store: personal, authorize: () => false }) },
      nearbyTestManifest: manifest, nearbyRequestTestManifest: { ...manifest, pods: [], plans: [] },
      ...(enabled ? { nearbyPlayerReportTestManifest: { accounts: manifest.accounts } } : {}), ...options });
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
        ...(body === undefined ? {} : { body: init.raw ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(7000),
      });
      const text = await response.text();
      return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null, text };
    }
    return { call, close, verifications: () => verifications };
  }
  return { db, store, accounts, mount };
}

const publish = async (app, expectedRevision, changes = {}) =>
  result(await app.call(nearby + '/profile', 'author', { ...profile, expectedRevision, ...changes }, { method: 'PUT' })).profile;
const browse = async (app, areaId, subject = 'reporter') =>
  result(await app.call(nearby + '/browse', subject, { areaId, preferences: preference })).players;
const report = (app, areaId, card, requestId) => app.call(reports + '/submit', 'reporter',
  { areaId, listingId: card.listingId, publicationRevision: card.publicationRevision, reason: 'harassment', requestId });
const detail = (app, reportId, subject = 'reviewer', init) => app.call(reports + '/detail', subject, { reportId }, init);
const context = (app, reportId, subject = 'reviewer') => app.call(reports + '/context', subject, { reportId });
const decide = (app, reportId, action = 'hide') => app.call(reports + '/decide', 'reviewer',
  { reportId, action, ...(action !== 'finish-hide' ? { requestId: 'review_fixture_' + action } : {}) });
const challenge = (areaId, row) => ({ requestId: 'nearby_moderation_challenge', sender: { kind: 'self' },
  target: { kind: 'player', areaId, listingId: row.listingId, publicationRevision: row.publicationRevision },
  mode: 'arrange', privateLabel: 'Fictional observer', text: 'Care for a game?' });
async function ownExport(app, subject, account) {
  const headers = { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION };
  const response = await app.call('/api/account/export', subject, undefined, { headers });
  result(response);
  return captureAccountExportManifest(response.data, account).export.preferences;
}
const erase = (app, subject, account) => app.call('/api/account', subject, {
  deletionId: '32345678-1234-1234-1234-123456789abc', targetAccountId: account,
}, { method: 'DELETE' });

test('Nearby player reports default off before verification, malformed body or native storage access', async t => {
  const f = await fixture(t);
  for (const options of [{ enabled: false }, { appEnv: 'staging' }, { appEnv: 'production' }, { nearbyPlayerReportTestManifest: { accounts: [] } }]) {
    const app = await f.mount(options), before = f.db.calls.length;
    const response = await app.call(reports + '/submit', 'reporter', '{', { raw: true });
    result(response, 404);
    assert.equal(response.data.error.code, 'NEARBY_PLAYER_REPORT_DISABLED');
    assert.equal(app.verifications(), 0);
    assert.equal(f.db.calls.length, before);
  }
});

test('native mounted exact report, lost Hide acknowledgement, republish, Finish and producer-off privacy', { timeout: 20000 }, async t => {
  const f = await fixture(t), first = await f.mount();
  await publish(first, 0);
  const [old] = await browse(first, profile.areaId);
  const oldReport = result(await report(first, profile.areaId, old, 'submit_fixture_old')).report;
  assert.deepEqual(result(await report(first, profile.areaId, old, 'submit_fixture_old')).report, oldReport);
  result(await detail(first, oldReport.reportId, 'reporter'), 403);
  result(await detail(first, oldReport.reportId, 'author'), 403);
  assert.equal(result(await detail(first, oldReport.reportId)).report.canHide, true);
  assert.deepEqual(result(await context(first, oldReport.reportId)),
    { card: { displayName: profile.displayName, introduction: profile.introduction }, publicationRevision: 1 });

  await publish(first, 1, { introduction: 'Second listing.' });
  result(await report(first, profile.areaId, old, 'submit_fixture_late'), 409);
  result(await decide(first, oldReport.reportId), 409);
  const outdated = result(await detail(first, oldReport.reportId));
  assert.equal(outdated.report.publicationRevision, 1);
  assert.equal(Object.hasOwn(outdated, 'card'), false);
  assert.equal(Object.hasOwn(outdated.report, 'canHide'), false);
  result(await context(first, oldReport.reportId), 404);

  const [current] = await browse(first, profile.areaId);
  const intent = challenge(profile.areaId, current);
  const existing = result(await first.call(requests + '/send', 'observer', intent)).request;
  const { reportId } = result(await report(first, profile.areaId, current, 'submit_fixture_current')).report;
  const sourcePath = nearbyProfilePath(f.accounts.author), nativeFetch = f.store.fetch;
  let lost = false;
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!lost && init?.method === 'PUT' && new URL(url).pathname === '/' + sourcePath && response.ok
      && JSON.parse(init.body).moderationReceipt === reportId) {
      lost = true;
      await response.arrayBuffer();
      throw new Error('Fixture lost Hide acknowledgement.');
    }
    return response;
  };
  try {
    result(await decide(first, reportId), 503);
  } finally { f.store.fetch = nativeFetch; }
  assert.equal(lost, true);
  assert.deepEqual(await browse(first, profile.areaId), []);
  result(await report(first, profile.areaId, current, 'submit_fixture_withdrawn'), 409);
  result(await first.call(requests + '/preview', 'observer', { ...intent, requestId: 'nearby_moderation_stale' }), 409);
  assert.deepEqual(result(await first.call(requests + '/open', 'observer', { id: existing.id })).request, existing);
  const hidden = result(await first.call(nearby + '/profile', 'author')).profile;
  assert.equal(hidden.revision, 3);
  assert.equal(hidden.discoverable, false);
  assert.equal(hidden.acceptChallenges, true);
  assert.equal(Object.hasOwn(hidden, 'moderationReceipt'), false);

  const reposted = await publish(first, 3, { areaId: 'fixture-other', introduction: 'New listing in a different fixture area.' });
  assert.equal(reposted.listingId, current.listingId);
  await first.close();
  const restarted = await f.mount();
  const review = result(await detail(restarted, reportId));
  assert.deepEqual(review, { report: { reportId, listingId: current.listingId, publicationRevision: 2,
    reason: 'harassment', submittedAt: 1000, state: 'hidden', canFinishHide: true } });
  assert.deepEqual(result(await decide(restarted, reportId, 'finish-hide')).report, { reportId, state: 'hidden' });
  assert.deepEqual(result(await restarted.call(nearby + '/profile', 'author')).profile, reposted);
  const [newer] = await browse(restarted, reposted.areaId);
  assert.equal(newer.publicationRevision, reposted.revision);
  result(await restarted.call(requests + '/preview', 'observer', { ...challenge(reposted.areaId, newer), requestId: 'nearby_moderation_new' }));
  assert.deepEqual(await browse(restarted, profile.areaId), []);
  assert.equal(Object.hasOwn(await f.store.read(sourcePath), 'moderationReceipt'), false);

  const off = await f.mount({ enabled: false });
  const owned = await ownExport(off, 'reporter', f.accounts.reporter);
  assert.equal(owned.nearbyPlayerReports.length, 2);
  assert.ok(owned.nearbyPlayerReports.some(row => row.reportId === reportId && row.state === 'hidden'));
  assert.ok(owned.nearbyPlayerReports.every(row => Object.keys(row).sort().join(',') === 'listingId,publicationRevision,reason,reportId,state,submittedAt'));
  assert.equal(Object.hasOwn(await ownExport(off, 'author', f.accounts.author), 'nearbyPlayerReports'), false);
  assert.equal((await erase(off, 'reporter', f.accounts.reporter)).status, 204);
  assert.deepEqual(await f.store.read(reportPath(reportId)), { state: 'closed' });
  result(await detail(restarted, reportId), 404);
  assert.deepEqual(result(await restarted.call(nearby + '/profile', 'author')).profile, reposted);
  assert.equal((await erase(off, 'reviewer', f.accounts.reviewer)).status, 204);
  assert.equal(await f.store.read(grantPath(f.accounts.reviewer)), null);
});

test('native private report recovery distinguishes a committed receipt from an opaque orphan', { timeout: 15000 }, async t => {
  const f = await fixture(t), app = await f.mount();
  await publish(app, 0);
  const [first] = await browse(app, profile.areaId);
  const firstId = nearbyPlayerReportIdFor(f.accounts.reporter, first.listingId, first.publicationRevision);
  const nativeFetch = f.store.fetch;
  let committed = false;
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!committed && init?.method === 'PUT' && new URL(url).pathname === '/' + reportPath(firstId) && response.ok) {
      committed = true;
      await response.arrayBuffer();
      throw new Error('Fixture lost committed report acknowledgement.');
    }
    return response;
  };
  try { result(await report(app, profile.areaId, first, 'lost_receipt_fixture'), 503); }
  finally { f.store.fetch = nativeFetch; }
  assert.equal(committed, true);
  await publish(app, 1, { introduction: 'Second revision.' });
  assert.deepEqual(result(await report(app, profile.areaId, first, 'lost_receipt_fixture')), { report: { reportId: firstId } });
  result(await report(app, 'fixture-other', first, 'lost_receipt_fixture'), 409);

  const [second] = await browse(app, profile.areaId);
  const secondId = nearbyPlayerReportIdFor(f.accounts.reporter, second.listingId, second.publicationRevision);
  let aborted = false;
  f.store.fetch = (url, init) => {
    if (init?.method === 'PUT' && new URL(url).pathname === '/' + reportPath(secondId)) {
      aborted = true;
      throw new Error('Fixture failed before native report PUT.');
    }
    return nativeFetch(url, init);
  };
  try { result(await report(app, profile.areaId, second, 'abandoned_report_fixture'), 503); }
  finally { f.store.fetch = nativeFetch; }
  assert.equal(aborted, true);
  for (const account of [f.accounts.reporter, f.accounts.author]) {
    assert.ok((await f.store.read(refsPath(account))).reports[secondId]);
  }
  await publish(app, 2, { discoverable: false });
  result(await report(app, profile.areaId, second, 'abandoned_report_fixture'), 409);
  assert.deepEqual(Object.keys((await f.store.read(refsPath(f.accounts.reporter))).reports), [firstId]);
  const orphan = (await f.store.read(refsPath(f.accounts.author))).reports[secondId];
  assert.deepEqual(orphan, { role: 'author' });
  assert.deepEqual(await f.store.read(reportPath(secondId)), { state: 'closed' });
  const off = await f.mount({ enabled: false });
  assert.equal((await erase(off, 'author', f.accounts.author)).status, 204);
  assert.deepEqual(await f.store.read(refsPath(f.accounts.author)), { state: 'closed' });
});

test('review detail stays private and Context and Hide use current block and publication visibility', { timeout: 15000 }, async t => {
  const f = await fixture(t), app = await f.mount();
  await publish(app, 0);
  const [row] = await browse(app, profile.areaId);
  const { reportId } = result(await report(app, profile.areaId, row, 'submit_fixture_context')).report;
  const nativeFetch = f.store.fetch, held = Promise.withResolvers(), release = Promise.withResolvers();
  let grantReads = 0;
  t.after(() => release.resolve());
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (new URL(url).pathname === '/' + grantPath(f.accounts.reviewer) && ++grantReads === 2) {
      held.resolve();
      await release.promise;
    }
    return response;
  };
  const reading = context(app, reportId);
  try {
    await Promise.race([held.promise, reading.then(response => assert.fail('No final Context grant read held: ' + response.text))]);
    await publish(app, 1, { discoverable: false });
  } finally {
    release.resolve();
    f.store.fetch = nativeFetch;
  }
  const withdrawn = await reading;
  result(withdrawn, 404);
  assert.doesNotMatch(withdrawn.text, /Original listing/);
  result(await detail(app, reportId));

  await publish(app, 2, { introduction: 'A new visible listing.' });
  const [fresh] = await browse(app, profile.areaId);
  const second = result(await report(app, profile.areaId, fresh, 'submit_fixture_block')).report.reportId;
  result(await app.call(requests + '/block', 'reviewer', { target: challenge(profile.areaId, fresh).target }));
  result(await context(app, second), 404);
  result(await decide(app, second), 404);
  const metadata = result(await detail(app, second));
  assert.equal(metadata.report.state, 'open');
  assert.equal(Object.hasOwn(metadata, 'card'), false);
  assert.equal((await browse(app, profile.areaId, 'observer'))[0].publicationRevision, fresh.publicationRevision);
});

test('an uncertain first reservation cannot retain the erased author identity', { timeout: 15000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let reservationPath, held = false;
  t.after(() => release.resolve());
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (held || path !== reservationPath) return;
    held = true;
    entered.resolve();
    await release.promise;
  } });
  const app = await f.mount(), off = await f.mount({ enabled: false });
  await publish(app, 0);
  const [card] = await browse(app, profile.areaId);
  const reportId = nearbyPlayerReportIdFor(f.accounts.reporter, card.listingId, card.publicationRevision);
  reservationPath = '/' + refsPath(f.accounts.reporter);
  const nativeFetch = f.store.fetch;
  let lost = false;
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!lost && init?.method === 'PUT' && new URL(url).pathname === reservationPath && response.ok) {
      lost = true;
      await response.arrayBuffer();
      throw new Error('Fixture lost reporter reservation acknowledgement.');
    }
    return response;
  };
  const sending = report(app, profile.areaId, card, 'late_reservation_fixture');
  try {
    await Promise.race([entered.promise, sending.then(response => assert.fail('No reporter reservation held: ' + response.text))]);
    assert.equal((await erase(off, 'author', f.accounts.author)).status, 204);
  } finally { release.resolve(); }
  try { result(await sending, 503); } finally { f.store.fetch = nativeFetch; }
  assert.equal(lost, true);
  const retained = await f.store.read(refsPath(f.accounts.reporter));
  const reservation = retained.reports[reportId];
  assert.deepEqual(Object.keys(reservation).sort(), ['intentKey', 'requestKey', 'role']);
  assert.equal(reservation.role, 'reporter');
  assert.equal(JSON.stringify(retained).includes(f.accounts.author), false);
  assert.equal(await f.store.read(reportPath(reportId)), null);
  assert.deepEqual(await f.store.read(refsPath(f.accounts.author)), { state: 'closed' });
  result(await report(app, profile.areaId, card, 'late_reservation_fixture'), 409);
  assert.equal(Object.hasOwn(await f.store.read(refsPath(f.accounts.reporter)), 'reports'), false);
});

test('staging account namespace preserves the native listing Hide guard after grant revocation', { timeout: 15000 }, async t => {
  const f = await fixture(t, undefined, 'staging'), app = await f.mount();
  const first = await publish(app, 0);
  const [card] = await browse(app, profile.areaId);
  const { reportId } = result(await report(app, profile.areaId, card, 'staging_namespace_revoke')).report;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const listing = nearbyProfilePath(f.accounts.author), path = '/staging/' + listing;
  const nativeFetch = f.store.fetch;
  let held = false;
  t.after(() => release.resolve());
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (!held && new URL(url).pathname === path && init?.headers?.['x-firebase-etag']) {
      held = true;
      entered.resolve();
      await release.promise;
    }
    return response;
  };

  const hiding = decide(app, reportId);
  let sinceRevocation;
  try {
    await Promise.race([entered.promise, hiding.then(response => assert.fail('No staging listing CAS held: ' + response.text))]);
    await f.store.write('staging/' + grantPath(f.accounts.reviewer), { ...grant, revision: 2, active: false });
    sinceRevocation = f.db.calls.length;
  } finally { release.resolve(); }
  try { result(await hiding, 403); }
  finally { f.store.fetch = nativeFetch; }

  assert.ok(f.db.calls.slice(sinceRevocation).every(call => call.path !== path || call.method !== 'PUT'),
    'The revoked grant must stop the listing write, even when the HTTP response ultimately denies access.');
  assert.deepEqual(result(await app.call(nearby + '/profile', 'author')).profile, first);
  assert.equal(f.db.read('staging/' + reportPath(reportId)).state, 'hiding');
  assert.equal(f.db.read(listing), null);
});

test('native Hide rechecks the reviewer grant after its last visibility read', { timeout: 15000 }, async t => {
  const f = await fixture(t), app = await f.mount();
  const first = await publish(app, 0);
  const [card] = await browse(app, profile.areaId);
  const { reportId } = result(await report(app, profile.areaId, card, 'revoked_reviewer_fixture')).report;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const sourcePath = '/' + nearbyProfilePath(f.accounts.author), nativeFetch = f.store.fetch;
  let checking = false, profileReads = 0;
  t.after(() => release.resolve());
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (new URL(url).pathname === sourcePath && init?.method !== 'PUT') {
      if (init.headers['x-firebase-etag']) checking = true;
      else if (checking && ++profileReads === 2) {
        entered.resolve();
        await release.promise;
      }
    }
    return response;
  };
  const hiding = decide(app, reportId);
  try {
    await Promise.race([entered.promise, hiding.then(response => assert.fail('No final Hide visibility read held: ' + response.text))]);
    await f.store.write(grantPath(f.accounts.reviewer), { ...grant, revision: 2, active: false });
  } finally {
    release.resolve();
    f.store.fetch = nativeFetch;
  }
  result(await hiding, 403);
  assert.deepEqual(result(await app.call(nearby + '/profile', 'author')).profile, first);
  assert.equal((await f.store.read(reportPath(reportId))).state, 'hiding');
  await f.store.write(grantPath(f.accounts.reviewer), { ...grant, revision: 3 });
  assert.equal(result(await detail(app, reportId)).report.canFinishHide, true);

  result(await app.call(requests + '/block', 'reviewer', { target: challenge(profile.areaId, card).target }));
  const review = () => detail(app, reportId, 'reviewer', { headers: { 'x-nearby-player-report-representation': '2' } });
  const readsStarted = f.db.calls.length;
  assert.deepEqual(result(await review()), { report: { reportId, listingId: card.listingId,
    publicationRevision: card.publicationRevision, reason: 'harassment', submittedAt: 1000, state: 'open', hidePending: true } });
  result(await detail(app, reportId), 409);
  result(await detail(app, reportId, 'reviewer', { headers: { 'x-nearby-player-report-representation': 'unknown' } }), 409);
  assert.ok(f.db.calls.slice(readsStarted).every(call => call.method === 'GET'));
  result(await decide(app, reportId, 'finish-hide'), 404);
  result(await decide(app, reportId, 'decline'), 409);
  assert.deepEqual(result(await app.call(nearby + '/profile', 'author')).profile, first);

  const visibility = Promise.withResolvers(), allowVisibility = Promise.withResolvers();
  const blocks = '/api/account/meetup-invitation-blocks';
  const reviewerBlocks = '/account-history/meetup-invitation-blocks/' + f.accounts.reviewer + '.json';
  t.after(() => allowVisibility.resolve());
  f.store.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    if (new URL(url).pathname === reviewerBlocks && init?.method !== 'PUT') {
      visibility.resolve();
      await allowVisibility.promise;
    }
    return response;
  };
  const pendingDetail = review();
  try {
    await Promise.race([visibility.promise, pendingDetail.then(response => assert.fail('No pending visibility read held: ' + response.text))]);
    await f.store.write(grantPath(f.accounts.reviewer), { ...grant, revision: 4, active: false });
  } finally {
    allowVisibility.resolve();
    f.store.fetch = nativeFetch;
  }
  result(await pendingDetail, 403);
  await f.store.write(grantPath(f.accounts.reviewer), { ...grant, revision: 5 });
  const [block] = result(await app.call(blocks, 'reviewer')).blocks;
  result(await app.call(blocks + '/' + block.id, 'reviewer', undefined, { method: 'DELETE' }));
  assert.equal(result(await review()).report.canFinishHide, true);
  assert.equal(result(await decide(app, reportId, 'finish-hide')).report.state, 'hidden');
});

test('reporter erasure fences a dispatched native Hide before touching a surviving listing', { timeout: 15000 }, async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  let holdPath, held = false;
  t.after(() => release.resolve());
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!held && path === holdPath) {
      held = true;
      entered.resolve();
      await release.promise;
    }
  } });
  const app = await f.mount(), off = await f.mount({ enabled: false });
  const first = await publish(app, 0);
  const [card] = await browse(app, profile.areaId);
  const { reportId } = result(await report(app, profile.areaId, card, 'submit_fixture_held')).report;
  holdPath = '/' + nearbyProfilePath(f.accounts.author);
  const hiding = decide(app, reportId);
  try {
    await Promise.race([entered.promise, hiding.then(response => assert.fail('No conditional Hide held: ' + response.text))]);
    assert.equal((await erase(off, 'reporter', f.accounts.reporter)).status, 204);
  } finally { release.resolve(); }
  assert.ok([404, 409].includes((await hiding).status));
  const retained = result(await app.call(nearby + '/profile', 'author')).profile;
  assert.deepEqual(retained, { ...first, revision: 2 });
  assert.equal((await browse(app, profile.areaId, 'observer'))[0].publicationRevision, 2);
  assert.deepEqual(await f.store.read(reportPath(reportId)), { state: 'closed' });
  assert.ok(f.db.conflicts > 0);
});

test('producer-off author erasure closes the listing and report reference for a surviving reporter', async t => {
  const f = await fixture(t), app = await f.mount(), off = await f.mount({ enabled: false });
  await publish(app, 0);
  const [card] = await browse(app, profile.areaId);
  const { reportId } = result(await report(app, profile.areaId, card, 'submit_fixture_erase')).report;
  assert.equal((await erase(off, 'author', f.accounts.author)).status, 204);
  assert.deepEqual(await f.store.read(reportPath(reportId)), { state: 'closed' });
  assert.deepEqual(await f.store.read(nearbyProfilePath(f.accounts.author)), { state: 'closed' });
  assert.equal(Object.hasOwn(await ownExport(off, 'reporter', f.accounts.reporter), 'nearbyPlayerReports'), false);
});
