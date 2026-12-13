import assert from 'node:assert/strict';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION, captureAccountExportManifest, completeAccountExport } from '../../client/account-export-contract.mjs';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { introductionIdFor, introductionPath } from '../src/public-introductions.js';
import { PublicIntroductionReports, reportIdFor } from '../src/public-introduction-reports.js';

const base = '/api/community/introduction-reports', intro = '/api/community/introductions', follows = '/api/community/follows';
const profile = { published: true, displayName: 'Mira', introduction: 'Fictional precon player.', locationLabel: '' };
const path = reportId => 'account-history/introduction-reports-v1/' + reportId + '.json';
const grantPath = account => 'account-history/introduction-report-grants-v1/' + account + '.json';
const activeGrant = { scope: 'public-introduction', revision: 1, active: true };
const readStatus = (response, status = 200) => {
  assert.equal(response.status, status, JSON.stringify(response.data));
  return response.data?.data;
};

async function fixture(t, options) {
  const db = await startCompetitionRestFixture(options);
  t.after(() => db.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture' });
  store.accessToken = async () => 'local-fixture-only';
  const now = () => 1000, history = new AccountHistory({ store, now }), accounts = {};
  for (const subject of ['author', 'reporter', 'moderator', 'peer']) accounts[subject] = await history.ensureAccount(subject);
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })) };
  const registry = new PodGroupRegistry({ store }), competitions = new Competitions({ store, podContentEraser: registry });
  const grant = (value = activeGrant) => store.write(grantPath(accounts.moderator), value);
  await grant();
  async function mount(overrides = {}) {
    const { enabled = true, ...settings } = overrides;
    let verifications = 0;
    const app = createRealtimeServer({ appEnv: 'test', now, autoRecoverRooms: false,
      accountHistory: history, accountVerifier: { verify: async providerSubject => { verifications++; return { providerSubject }; } },
      competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups: new TrackerSetupStore({ store, authorize: () => false }) },
      publicIntroductionTestManifest: manifest, privateFollowTestManifest: manifest,
      ...(enabled ? { publicIntroductionReportTestManifest: manifest } : {}), ...settings });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); });
    async function call(route, subject, body, options = {}) {
      const response = await fetch('http://127.0.0.1:' + app.server.address().port + route, {
        method: options.method ?? (body === undefined ? 'GET' : 'POST'),
        headers: { authorization: 'Bearer ' + subject, 'x-account-target': accounts[subject],
          ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...options.headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, headers: response.headers, data: response.status === 204 ? null : await response.json() };
    }
    return { call, verifications: () => verifications };
  }
  return { db, accounts, store, grant, mount };
}

async function publish(app, expectedRevision = 0, changes = {}) {
  return readStatus(await app.call(intro + '/profile', 'author', { expectedRevision, ...profile, ...changes }, { method: 'PUT' })).profile;
}
const submit = (app, body) => app.call(base + '/submit', 'reporter', body);
const submission = source => ({ introductionId: source.introductionId, publicationRevision: source.revision, reason: 'spam', requestId: 'fixture_submit_1' });
const decide = (app, reportId, action = 'hide', requestId = 'fixture_decide_1') =>
  app.call(base + '/decide', 'moderator', { reportId, action, requestId });
const detail = (app, reportId, subject = 'moderator') => app.call(base + '/detail', subject, { reportId });

test('absent, invalid and non-TEST reports deny before auth and fixture storage', async t => {
  const f = await fixture(t);
  for (const options of [{ enabled: false }, { appEnv: 'staging' }, { publicIntroductionReportTestManifest: { accounts: [] } }]) {
    const app = await f.mount(options), before = f.db.calls.length;
    const reply = await app.call(base + '/submit', 'reporter', {});
    readStatus(reply, 404);
    assert.equal(reply.data.error.code, 'INTRODUCTION_REPORT_DISABLED');
    assert.equal(reply.headers.get('cache-control'), 'no-store');
    assert.equal(app.verifications(), 0);
    assert.equal(f.db.calls.length, before);
  }
});

test('exact submission and mutable scoped grant; stale source may be declined but cannot be hidden', async t => {
  const f = await fixture(t), app = await f.mount(), source = await publish(app), input = submission(source);
  readStatus(await submit(app, { ...input, publicationRevision: 2 }), 409);
  const receipt = readStatus(await submit(app, input)).report;
  assert.match(receipt.reportId, /^introduction_report_[a-f0-9]{64}$/);
  assert.deepEqual(readStatus(await submit(app, input)).report, receipt);
  readStatus(await submit(app, { ...input, reason: 'other' }), 409);
  readStatus(await submit(app, { ...input, requestId: 'different_submit' }), 409);
  readStatus(await detail(app, receipt.reportId, 'reporter'), 403);
  readStatus(await detail(app, receipt.reportId, 'author'), 403);
  await f.grant({ ...activeGrant, scope: 'pod' });
  readStatus(await detail(app, receipt.reportId), 403);
  await f.grant({ ...activeGrant, revision: 2 });
  const reviewed = readStatus(await detail(app, receipt.reportId)).report;
  assert.deepEqual(reviewed, { ...receipt, introductionId: source.introductionId, publicationRevision: 1,
    reason: 'spam', state: 'open', submittedAt: 1000 });
  assert.deepEqual(readStatus(await app.call(intro + '/open', 'moderator', { introductionId: source.introductionId })).introduction,
    { introductionId: source.introductionId, publicationRevision: 1, displayName: profile.displayName, introduction: profile.introduction, locationLabel: '' });
  await publish(app, 1, { introduction: 'Different revision.' });
  assert.deepEqual(readStatus(await detail(app, receipt.reportId)).report, reviewed);
  readStatus(await decide(app, receipt.reportId), 409);
  assert.deepEqual(readStatus(await decide(app, receipt.reportId, 'decline')).report, { ...receipt, state: 'declined' });
  assert.equal(readStatus(await app.call(intro + '/open', 'peer', { introductionId: source.introductionId })).introduction.publicationRevision, 2);
  await f.grant({ ...activeGrant, revision: 3, active: false });
  readStatus(await detail(app, receipt.reportId), 403);
  readStatus(await decide(app, receipt.reportId, 'decline'), 403);
});

test('retiring a stale submission preserves a concurrent accepted report for the same intent', { timeout: 20_000 }, async t => {
  const f = await fixture(t), app = await f.mount(), source = await publish(app), input = submission(source);
  const id = reportIdFor(f.accounts.reporter, source.introductionId, source.revision);
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), fetchRest = f.store.fetch;
  t.after(() => release.resolve());
  let held = false;
  f.store.fetch = async (url, options) => {
    const response = await fetchRest(url, options);
    if (!held && new URL(url).pathname === '/' + path(id) && options.headers['x-firebase-etag']) {
      held = true;
      entered.resolve();
      await release.promise;
    }
    return response;
  };
  const sending = submit(app, input);
  try {
    await Promise.race([entered.promise, sending.then(() => assert.fail('Expected the first conditional read to wait'))]);
    assert.deepEqual(readStatus(await submit(app, input)).report, { reportId: id });
    await publish(app, 1, { introduction: 'A later revision.' });
  } finally { release.resolve(); }
  readStatus(await sending, 409);
  assert.deepEqual(readStatus(await submit(app, input)).report, { reportId: id });
  const report = readStatus(await detail(app, id)).report;
  assert.equal(report.publicationRevision, 1);
  assert.equal(Object.hasOwn(report, 'introduction'), false);
});

test('lost Hide acknowledgement proves attribution across republish and ends only the old Follow lifetime', async t => {
  const f = await fixture(t), app = await f.mount(), source = await publish(app), input = submission(source);
  const { reportId } = readStatus(await submit(app, input)).report;
  const reference = { introductionId: source.introductionId }, sourcePath = introductionPath(source.introductionId);
  assert.equal(readStatus(await app.call(follows + '/follow', 'peer',
    { ...reference, publicationRevision: 1, expectedRevision: 0, requestId: 'fixture_follow_1' })).state.following, true);
  const update = f.store.update.bind(f.store);
  let lost = false;
  f.store.update = async (...args) => {
    const [key] = args;
    const value = await update(...args);
    if (key === sourcePath && value?.moderationReceipt === reportId && !lost) { lost = true; throw new Error('lost Hide acknowledgement'); }
    return value;
  };
  readStatus(await decide(app, reportId), 503);
  assert.equal(lost, true);
  assert.equal((await f.store.read(sourcePath)).moderationReceipt, reportId);
  readStatus(await app.call(intro + '/open', 'peer', reference), 404);
  assert.equal(readStatus(await app.call(follows + '/state', 'peer', reference)).state.following, false);
  await publish(app, 2, { introduction: 'A new publication.' });
  await f.grant({ ...activeGrant, revision: 2, active: false });
  readStatus(await decide(app, reportId), 403);
  await f.store.write(grantPath(f.accounts.peer), activeGrant);
  assert.equal(readStatus(await detail(app, reportId, 'peer')).report.state, 'hidden');
  assert.deepEqual(readStatus(await app.call(base + '/decide', 'peer', { reportId, action: 'hide', requestId: 'fixture_recover_1' })).report,
    { reportId, state: 'hidden' });
  await f.grant({ ...activeGrant, revision: 3 });
  assert.deepEqual(readStatus(await decide(app, reportId)).report, { reportId, state: 'hidden' });
  assert.deepEqual(readStatus(await decide(app, reportId)).report, { reportId, state: 'hidden' });
  readStatus(await decide(app, reportId, 'hide', 'different_decision'), 409);
  assert.equal(Object.hasOwn(await f.store.read(sourcePath), 'moderationReceipt'), false);
  assert.equal(readStatus(await app.call(intro + '/open', 'peer', reference)).introduction.publicationRevision, 3);
  assert.equal(readStatus(await app.call(follows + '/state', 'peer', reference)).state.following, false);
});

test('a reopened Introduction report finishes the original Hide without changing a newer publication or Follow', async t => {
  const f = await fixture(t), app = await f.mount(), source = await publish(app);
  const { reportId } = readStatus(await submit(app, submission(source))).report;
  const reference = { introductionId: source.introductionId }, sourcePath = introductionPath(source.introductionId);
  const recoveryHeader = 'x-introduction-report-can-finish-hide';
  const finish = (subject = 'moderator') => app.call(base + '/decide', subject, { reportId, action: 'finish-hide' });
  const reviewed = readStatus(await detail(app, reportId)).report;
  readStatus(await finish(), 409);
  assert.equal(readStatus(await app.call(follows + '/follow', 'peer',
    { ...reference, publicationRevision: 1, expectedRevision: 0, requestId: 'fixture_opening_follow' })).state.following, true);

  const update = f.store.update.bind(f.store);
  let failBeforeWrite = true, loseHideAck = true, loseReportAck = false;
  f.store.update = async (key, change, options) => {
    if (key === sourcePath && options?.beforeWrite && failBeforeWrite) {
      failBeforeWrite = false;
      throw new Error('fixture unavailable before Hide');
    }
    const saved = await update(key, change, options);
    if (key === sourcePath && saved?.moderationReceipt === reportId && loseHideAck) {
      loseHideAck = false;
      throw new Error('fixture lost Hide acknowledgement');
    }
    if (key === path(reportId) && saved?.state === 'hidden' && loseReportAck) {
      loseReportAck = false;
      throw new Error('fixture lost decision acknowledgement');
    }
    return saved;
  };
  readStatus(await decide(app, reportId), 503);
  assert.equal(failBeforeWrite, false);
  assert.equal((await f.store.read(sourcePath)).published, true);
  const beforeApply = await detail(app, reportId);
  assert.deepEqual(readStatus(beforeApply), { report: reviewed });
  assert.equal(beforeApply.headers.get(recoveryHeader), 'true');
  readStatus(await finish('reporter'), 403);
  readStatus(await finish(), 503);
  assert.equal(loseHideAck, false);
  const afterApply = await detail(app, reportId);
  const hidden = { ...reviewed, state: 'hidden' };
  assert.deepEqual(readStatus(afterApply), { report: hidden });
  assert.equal(afterApply.headers.get(recoveryHeader), 'true');
  readStatus(await app.call(intro + '/open', 'peer', reference), 404);
  const ended = readStatus(await app.call(follows + '/state', 'peer', reference)).state;
  assert.equal(ended.following, false);

  const newer = await publish(app, 2, { introduction: 'A different published introduction.' });
  const { reportId: laterReport } = readStatus(await submit(app, { ...submission(newer), requestId: 'fixture_submit_improved' })).report;
  readStatus(await decide(app, laterReport), 409);
  assert.equal(readStatus(await app.call(follows + '/follow', 'peer', { ...reference, publicationRevision: newer.revision,
    expectedRevision: ended.revision, requestId: 'fixture_renewed_follow' })).state.following, true);
  const { moderationReceipt, ...newerPoint } = await f.store.read(sourcePath);
  assert.equal(moderationReceipt, reportId);
  await f.grant({ ...activeGrant, revision: 2, active: false });
  readStatus(await finish(), 403);
  await f.store.write(grantPath(f.accounts.peer), activeGrant);
  loseReportAck = true;
  readStatus(await finish('peer'), 503);
  assert.equal(loseReportAck, false);
  const unsettled = await detail(app, reportId, 'peer');
  assert.deepEqual(readStatus(unsettled), { report: hidden });
  assert.equal(unsettled.headers.get(recoveryHeader), 'true');
  const receipt = { report: { reportId, state: 'hidden' } };
  assert.deepEqual(readStatus(await finish('peer')), receipt);
  assert.deepEqual(await f.store.read(sourcePath), newerPoint);
  const settled = await detail(app, reportId, 'peer');
  assert.deepEqual(readStatus(settled), { report: hidden });
  assert.equal(settled.headers.get(recoveryHeader), null);
  assert.equal(readStatus(await app.call(follows + '/state', 'peer', reference)).state.following, true);

  await f.grant({ ...activeGrant, revision: 3 });
  assert.deepEqual(readStatus(await decide(app, reportId)), receipt);
  readStatus(await decide(app, reportId, 'hide', 'different_decision'), 409);
  assert.deepEqual(readStatus(await decide(app, laterReport, 'hide', 'fixture_hide_newer')),
    { report: { reportId: laterReport, state: 'hidden' } });
  assert.equal(readStatus(await app.call(follows + '/state', 'peer', reference)).state.following, false);
});

test('reporter erasure fences a Hide held before its canonical introduction CAS', async t => {
  let holdPath;
  const arrived = Promise.withResolvers(), release = Promise.withResolvers();
  t.after(() => release.resolve());
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!holdPath || !path.endsWith(holdPath)) return;
    holdPath = undefined; arrived.resolve(); await release.promise;
  } });
  const app = await f.mount(), off = await f.mount({ enabled: false }), source = await publish(app), reference = { introductionId: source.introductionId };
  const { reportId } = readStatus(await submit(app, submission(source))).report;
  assert.equal(readStatus(await app.call(follows + '/follow', 'peer',
    { ...reference, publicationRevision: 1, expectedRevision: 0, requestId: 'fixture_follow_1' })).state.following, true);
  const sourcePath = introductionPath(source.introductionId);
  holdPath = sourcePath;
  const hiding = decide(app, reportId);
  await arrived.promise;
  try {
    assert.equal((await off.call('/api/account', 'reporter', { deletionId: '32345678-1234-1234-1234-123456789abc',
      targetAccountId: f.accounts.reporter }, { method: 'DELETE' })).status, 204);
  } finally { release.resolve(); }
  const result = await hiding;
  const retained = await f.store.read(sourcePath);
  assert.equal(retained.published, true);
  assert.equal(retained.revision, 2);
  assert.equal(retained.publicationLifetime, 1);
  assert.equal(Object.hasOwn(retained, 'moderationReceipt'), false);
  assert.ok([404, 409].includes(result.status));
  assert.equal(readStatus(await app.call(follows + '/state', 'peer', reference)).state.following, true);
  assert.deepEqual(await f.store.read(path(reportId)), { state: 'closed' });
});

for (const target of ['reporter', 'author']) test(`producer-off download and terminal ${target} cleanup keep report metadata private`, async t => {
  const f = await fixture(t), app = await f.mount(), off = await f.mount({ enabled: false }), source = await publish(app), input = submission(source);
  const { reportId } = readStatus(await submit(app, input)).report;
  const headers = { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    'x-pod-game-story-representation': '1', 'x-pod-report-representation': '1' };
  const exported = await off.call('/api/account/export', 'reporter', undefined, { headers });
  assert.deepEqual(captureAccountExportManifest(exported.data, f.accounts.reporter).export.preferences.publicIntroductionReports,
    [{ reportId, introductionId: source.introductionId, publicationRevision: 1, reason: 'spam', submittedAt: 1000, state: 'open' }]);
  const author = await off.call('/api/account/export', 'author', undefined, { headers });
  assert.equal(Object.hasOwn(captureAccountExportManifest(author.data, f.accounts.author).export.preferences, 'publicIntroductionReports'), false);
  readStatus(await off.call('/api/account/deletion-context', target));
  assert.equal((await off.call('/api/account', target, { deletionId: '32345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts[target] }, { method: 'DELETE' })).status, 204);
  assert.deepEqual(await f.store.read(path(reportId)), { state: 'closed' });
  readStatus(await detail(app, reportId), 404);
});

test('review paging bounds reads, skips completed rows and checks retention after parallel work', async () => {
  const author = 'acct_author', introductionId = introductionIdFor(author);
  const records = new Map(), reads = [];
  const reports = new PublicIntroductionReports({ read: async path => { reads.push(path); return records.get(path) ?? null; } });
  const ids = Array.from({ length: 7 }, (_, i) => {
    const reporter = 'acct_fictional' + i, id = reportIdFor(reporter, introductionId, 1);
    const point = reports.submission(id, { requestId: 'request_review_' + i, introductionId, publicationRevision: 1, reason: 'spam' },
      reporter, author, 1000);
    records.set('account-history/introduction-reports-v1/' + id + '.json', point);
    return id;
  }).sort((a, b) => a.localeCompare(b));
  const refs = Object.fromEntries(ids.map(id => [id, { role: 'author' }]));
  records.set('account-history/introduction-report-refs-v1/' + author + '.json', { state: 'active', generation: 1, reports: refs });
  for (const id of ids.slice(0, 6)) Object.assign(records.get('account-history/introduction-reports-v1/' + id + '.json'),
    { state: 'declined', decisionKey: 'a'.repeat(64) });
  const unexpected = () => assert.fail('No report detail or decision should run here');
  assert.deepEqual(await reports.reviewPage([author], 0, unexpected, unexpected), { more: true, items: [] });
  assert.equal(reads.length, 7);
  const second = await reports.reviewPage([author], 6, unexpected, async (id, point) => {
    assert.equal(id, ids[6]); assert.equal(point.state, 'open');
  });
  assert.deepEqual(second, { more: false, items: [{ reportId: ids[6], pendingHide: false, reason: 'spam', submittedAt: 1000 }] });
  assert.deepEqual(await reports.reviewPage([author], 6, unexpected, async () => { throw { status: 404 }; }),
    { more: false, items: [] });
});
test('disabled reports keep a bounded, account-bound export and deletion resumes after a full history page', { timeout: 90000 }, async t => {
  const f = await fixture(t), app = await f.mount({ enabled: false });
  const staging = new MemoryAccountHistoryStore(), reports = new PublicIntroductionReports(staging);
  const { reporter, author } = f.accounts, introductionId = introductionIdFor(author), expected = [];
  for (let n = 1; n <= 51; n++) {
    const id = reportIdFor(reporter, introductionId, n);
    const point = reports.submission(id, { introductionId, publicationRevision: n, reason: 'spam', requestId: 'large_export_' + n }, reporter, author, n);
    await reports.create(id, point, async () => {});
    await reports.transition(id, point, 'declined', 'd'.repeat(64), async () => {});
    expected.push(id);
  }
  // Seed through the real repository. All subsequent reads and erasure use native conditional writes.
  for (const [key, row] of staging.values) await f.store.write(key, row);
  const read = (subject, position) => app.call('/api/account/export', subject, undefined, { headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
    ...(position ? { 'x-community-report-pages': position } : {}),
  } });
  assert.equal((await read('reporter')).status, 406);
  const response = await read('reporter', '1');
  assert.equal(response.status, 200);
  assert.equal(response.data.export.preferences.publicIntroductionReports.length, 48);
  let calls = 0, continuation;
  const result = await completeAccountExport(response.data, reporter, async position => {
    continuation = position; calls++;
    const next = await read('reporter', position);
    assert.equal(next.status, 200);
    assert.equal(next.headers.get('cache-control'), 'no-store');
    return next.data;
  });
  assert.equal(calls, 1);
  assert.deepEqual(result.export.preferences.publicIntroductionReports.map(row => row.reportId).sort(), expected.sort());
  assert.notEqual((await read('author', continuation)).status, 200);
  assert.notEqual((await read('reporter', continuation.replace('publicIntroductionReports', 'nearbyPlayerReports'))).status, 200);
  assert.equal((await read('author', '1')).data.export.preferences.publicIntroductionReports, undefined);
  const repo = new PublicIntroductionReports(f.store);
  await assert.rejects(repo.erase(reporter), { code: 'INTRODUCTION_REPORT_CLEANUP_PENDING' });
  assert.equal(await repo.pending(reporter), true);
  assert.notEqual((await read('reporter', continuation)).status, 200);
  await repo.erase(reporter);
  assert.equal(await repo.pending(reporter), false);
  for (const id of expected) assert.deepEqual(await repo.read(id), { state: 'closed' });
});
