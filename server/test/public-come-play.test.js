import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { AccountHistory } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { comePlayHiddenBy, comePlayPath } from '../src/public-come-play.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';

const base = '/api/community/come-play';
const title = 'Fictional Saturday Commander';
const caption = 'Fixture library game room';
const content = {
  title, startsAt: 20_000, timeZone: 'America/Los_Angeles', status: 'scheduled',
  place: { kind: 'private-area', label: 'Private logistics must stay private' },
};
const now = () => 1000;
async function fixture(t, dbOptions, place = content.place) {
  const db = await startCompetitionRestFixture(dbOptions);
  t.after(() => db.close());
  const store = new FirebasePlaytestLedger({
    databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture',
    fetchImpl: (url, init) => { assert.equal(new URL(url).origin, db.url); return fetch(url, init); },
  });
  store.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store }), accounts = {};
  for (const name of ['host', 'guest', 'admin']) accounts[name] = await history.ensureAccount('come-play-' + name);
  const registry = new PodGroupRegistry({ store, now });
  const competitions = new Competitions({ store, podContentEraser: registry, podOwnershipEnabled: true, now });
  const pod = await competitions.createPod(accounts.host, { name: 'Private fixture Pod', displayName: 'Private fixture host' });
  const state = await competitions.observeScope('pod', pod.id);
  const scope = { kind: 'meetup', podId: pod.id, ownerId: accounts.host, createRequestId: 'come_play_plan_fixture' };
  const staged = await registry.stage(scope, { ...content, place }, { id: state.ownerId, epoch: 0 });
  await registry.publish(scope, staged.revision);
  const plan = { podId: pod.id, planId: staged.id, planRevision: staged.revision };
  const manifest = {
    accounts: Object.entries(accounts).map(([name, accountId]) => ({ providerSubject: 'come-play-' + name, accountId })),
    plans: [{ podId: plan.podId, planId: plan.planId, venueCaption: caption }],
  };
  const mount = async (options = {}) => {
    let calls = 0;
    const { enabled = true, ...overrides } = options;
    const app = createRealtimeServer({
      appEnv: 'test', now, autoRecoverRooms: false, durableRecoveryEnabled: false, ledger: new MemoryPlaytestLedger(),
      accountHistory: history, competitions, competitionEraser: competitions,
      podContentPrivacy: { registry, setups: new TrackerSetupStore({ store, authorize: () => false }) },
      accountVerifier: { verify: async subject => { calls++; return { providerSubject: subject }; } },
      ...(enabled ? { publicComePlayTestManifest: manifest } : {}), ...overrides,
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); });
    const request = async (path, { subject = 'host', body, method, headers } = {}) => {
      const response = await fetch('http://127.0.0.1:' + app.server.address().port + path, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          authorization: 'Bearer come-play-' + subject, 'x-account-target': accounts[subject] ?? accounts.guest,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const raw = await response.text();
      return { status: response.status, headers: response.headers, raw, data: raw ? JSON.parse(raw) : null };
    };
    return { request, tournaments: app.tournaments, verificationCount: () => calls };
  };
  return { mount, db, store, history, accounts, registry, competitions, pod, scope, plan, manifest };
}
function expectStatus(response, status = 200) {
  assert.equal(response.status, status, response.raw);
  return response.data?.data;
}
const preview = async (server, plan) => expectStatus(await server.request(base + '/preview', { body: plan }));
const publish = async (server, plan, { expectedRevision, previewDigest }) => expectStatus(await server.request(base + '/publish', {
  body: { ...plan, expectedRevision, previewDigest },
}));
async function owned(server, f, subject = 'host') {
  let cursor = null;
  const result = [];
  for (let page = 0; page < 20; page++) {
    const data = expectStatus(await server.request('/api/account/export/pod-content', {
      subject, body: { targetAccountId: f.accounts[subject], cursor, limit: 20 },
    }));
    result.push(...data.entries);
    cursor = data.nextCursor;
    if (cursor === null) return result.filter(row => row.kind === 'public-come-play');
  }
  assert.fail('export did not finish within fixture bound');
}

test('mounted Come play is explicitly published by the original current host and projects only the preview', async t => {
  const f = await fixture(t), server = await f.mount();
  const invite = await f.competitions.invite(f.accounts.host, 'pod', f.pod.id);
  const pod = await f.competitions.joinPod(f.accounts.admin, invite.token, { displayName: 'Fixture admin' });
  const member = pod.members.find(row => row.name === 'Fixture admin');
  await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'admin', targetId: member.id, enabled: true });
  for (const subject of ['guest', 'admin']) expectStatus(await server.request(base + '/preview', { subject, body: f.plan }), 404);
  const before = f.db.calls.filter(call => call.method === 'PUT').length;
  const offered = await preview(server, f.plan);
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, before);
  assert.match(offered.card.id, /^come_play_[a-f0-9]{64}$/);
  assert.deepEqual(offered.card, { id: offered.card.id, title, startsAt: content.startsAt, timeZone: content.timeZone, venueCaption: caption });
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } }), 404);
  expectStatus(await server.request(base + '/publish', { body: { ...f.plan, expectedRevision: 0, previewDigest: '0'.repeat(64) } }), 409);
  expectStatus(await server.request(base + '/publish', { subject: 'admin', body: { ...f.plan, expectedRevision: 0, previewDigest: offered.previewDigest } }), 404);
  const saved = await publish(server, f.plan, offered);
  assert.deepEqual(saved, { card: offered.card, revision: 1 });
  const writes = f.db.calls.filter(call => call.method === 'PUT').length;
  assert.deepEqual(await publish(server, f.plan, offered), saved);
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, writes);
  const opened = await server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } });
  assert.equal(opened.headers.get('cache-control'), 'no-store');
  assert.equal(opened.data.targetAccountId, f.accounts.guest);
  assert.deepEqual(expectStatus(opened), { card: offered.card });
  assert.doesNotMatch(JSON.stringify(opened.data.data), /acct_|Private logistics|Private fixture Pod|member_|plan_/);
  const body = { id: offered.card.id, expectedRevision: 1 };
  expectStatus(await server.request(base + '/withdraw', { subject: 'guest', body }), 404);
  for (let i = 0; i < 2; i++) assert.deepEqual(expectStatus(await server.request(base + '/withdraw', { body })), { id: body.id, revision: 2 });
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: body.id } }), 404);
  expectStatus(await server.request(base + '/publish', { body: { ...f.plan, expectedRevision: 0, previewDigest: offered.previewDigest } }), 409);
});

test('mounted disabled and malformed Come play paths are refused before authentication or storage', async t => {
  const f = await fixture(t);
  for (const options of [
    { enabled: false }, { appEnv: 'staging' }, { podContentPrivacy: undefined }, { publicComePlayTestManifest: { ...f.manifest, plans: [] } },
  ]) {
    const server = await f.mount(options), before = f.db.calls.length;
    expectStatus(await server.request(base + '/capability'), 404);
    expectStatus(await server.request(base + '/publish', { body: { invalid: true } }), 404);
    assert.equal(server.verificationCount(), 0);
    assert.equal(f.db.calls.length, before);
  }
  const enabled = await f.mount(), before = f.db.calls.length;
  expectStatus(await enabled.request(base + '/open?unexpected=1', { body: {} }), 404);
  expectStatus(await enabled.request(base + '/open', { body: {}, headers: { 'x-event-viewer-token': 'fictional-token' } }), 403);
  assert.equal(enabled.verificationCount(), 0);
  assert.equal(f.db.calls.length, before);
});

test('mounted Come Play browse uses configured areas and only current published future cards', async t => {
  const f = await fixture(t), disabled = await f.mount(), north = 'fixture-salem', south = 'fixture-salem-south';
  const browse = base + '/browse', before = f.db.calls.length;
  expectStatus(await disabled.request(browse + '/list', { subject: 'guest', body: { areaId: north } }), 404);
  assert.equal(disabled.verificationCount(), 0);
  assert.equal(f.db.calls.length, before);

  const hostId = (await f.competitions.observeScope('pod', f.pod.id)).ownerId;
  async function stage(suffix, startsAt) {
    const scope = { ...f.scope, createRequestId: 'come_play_browse_' + suffix };
    const staged = await f.registry.stage(scope, { ...content, title: 'Fictional meetup ' + suffix, startsAt }, { id: hostId, epoch: 0 });
    await f.registry.publish(scope, staged.revision);
    return { podId: scope.podId, planId: staged.id, planRevision: staged.revision };
  }
  const early = await stage('early', 15_000), past = await stage('past', 500), unpublished = await stage('unpublished', 25_000),
    southern = await stage('south', 30_000);
  const point = ({ podId, planId }) => ({ podId, planId });
  const server = await f.mount({
    publicComePlayTestManifest: { ...f.manifest, plans: [...f.manifest.plans, ...[early, past, unpublished, southern].map(point)] },
    publicComePlayBrowseTestManifest: { areas: [
      { areaId: north, plans: [f.plan, early, past, unpublished].map(point) }, { areaId: south, plans: [point(southern)] },
    ] },
  });
  assert.equal((await server.request(browse + '/capability', { subject: 'guest' })).data.enabled, true);
  for (const body of [{ areaId: 'not-configured' }, { areaId: north, latitude: 0 }]) {
    expectStatus(await server.request(browse + '/list', { subject: 'guest', body }), 400);
  }
  const cards = [];
  for (const plan of [f.plan, early, past, southern]) cards.push((await publish(server, plan, await preview(server, plan))).card);
  const [first, sooner, , elsewhere] = cards;
  const list = async areaId => expectStatus(await server.request(browse + '/list', { subject: 'guest', body: { areaId } }));
  const writes = f.db.calls.filter(row => row.method === 'PUT').length;
  assert.deepEqual(await list(north), { areaId: north, cards: [sooner, first] });
  assert.deepEqual(await list(south), { areaId: south, cards: [elsewhere] });
  assert.equal(f.db.calls.filter(row => row.method === 'PUT').length, writes);
  expectStatus(await server.request(base + '/withdraw', { body: { id: first.id, expectedRevision: 1 } }));
  assert.deepEqual(await list(north), { areaId: north, cards: [sooner] });
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: first.id } }), 404);
});

test('a linked tournament uses its exact published announcement and keeps ordinary invitation authority', async t => {
  const f = await fixture(t), host = { accountId: f.accounts.host };
  const scope = { ...f.scope, createRequestId: 'come_play_tournament_fixture' };
  const hostId = (await f.competitions.observeScope('pod', f.pod.id)).ownerId;
  const staged = await f.registry.stage(scope, { ...content, startsAt: content.startsAt + 1000 }, { id: hostId, epoch: 0 });
  await f.registry.publish(scope, staged.revision);
  const plan = { podId: scope.podId, planId: staged.id, planRevision: staged.revision };
  const point = { podId: plan.podId, planId: plan.planId };
  const publicComePlayTestManifest = { ...f.manifest, plans: [...f.manifest.plans, { ...point, venueCaption: caption }] };
  const ordinary = await f.mount({ publicComePlayTestManifest });
  const event = await ordinary.tournaments.create(host.accountId, { name: 'Fixture Commander Tournament', displayName: 'Private tournament host', preferredSize: 2 });
  const areaId = 'fixture-salem', server = await f.mount({
    publicComePlayTestManifest,
    publicComePlayTournamentTestManifest: { links: [{ ...point, eventId: event.id }] },
    publicComePlayBrowseTestManifest: { areas: [
      { areaId, plans: f.manifest.plans.map(({ podId, planId }) => ({ podId, planId })).concat(point) },
      { areaId: 'fixture-salem-south', plans: [] },
    ] },
  });
  const stagedServer = await f.mount({ appEnv: 'staging', podConversationEnabled: true, podFeedEnabled: true,
    nearbyStagingCohort: { accounts: f.manifest.accounts, pods: [point.podId], areas: [areaId], plans: [point] },
    publicStagingGames: [{ ...point, eventId: event.id, areaId, venueCaption: caption }] });
  const meetup = (await publish(server, f.plan, await preview(server, f.plan))).card;
  const offered = await preview(server, plan), { id } = offered.card;
  assert.deepEqual(offered.card, { id, kind: 'tournament', title: event.name,
    startsAt: content.startsAt + 1000, timeZone: content.timeZone, venueCaption: caption });
  const list = async () => expectStatus(await server.request(base + '/browse/list', { subject: 'guest', body: { areaId } })).cards;
  const open = (writer = server) => writer.request(base + '/open', { subject: 'guest', body: { id } });
  expectStatus(await open(), 404);
  assert.deepEqual(await list(), [meetup]);
  await publish(server, plan, offered);
  assert.deepEqual(await list(), [meetup, offered.card]);
  assert.deepEqual(expectStatus(await open()), { card: offered.card });
  expectStatus(await open(ordinary), 404);
  assert.deepEqual(expectStatus(await open(stagedServer)), { card: offered.card });
  assert.deepEqual((await preview(stagedServer, plan)).card, offered.card);
  expectStatus(await stagedServer.request('/api/community/external-attendance/open', {
    subject: 'guest', body: { inviteId: id } }), 404);
  assert.equal((await server.request('/api/competitions/tournament/' + event.id, { subject: 'guest' })).status, 403);

  const invite = await f.competitions.invite(host.accountId, 'tournament', event.id);
  await server.tournaments.join(host.accountId, invite.token, { displayName: 'Private tournament host' });
  await server.tournaments.join(f.accounts.guest, invite.token, { displayName: 'Private tournament entrant' });
  const drafted = await server.tournaments.prepareRound(host, event.id);
  assert.deepEqual(expectStatus(await open()), { card: offered.card });
  await server.tournaments.startRound(host, event.id, { roundId: drafted.rounds[0].id, baseVersion: drafted.version });
  expectStatus(await open(), 404);
  expectStatus(await open(stagedServer), 404);
  assert.deepEqual(await list(), [meetup]);
  assert.deepEqual(expectStatus(await server.request(base + '/withdraw', { body: { id, expectedRevision: 1 } })), { id, revision: 2 });
  assert.deepEqual(expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: meetup.id } })), { card: meetup });
});

test('mounted announcement reports authorize exact Hide and retain reporter-only cleanup in staging with producers off', async t => {
  const f = await fixture(t), reports = '/api/community/come-play-reports';
  const disabled = await f.mount();
  const off = await disabled.request(reports + '/submit', { subject: 'guest', body: {} });
  expectStatus(off, 404);
  assert.equal(disabled.verificationCount(), 0);
  const recovery = await f.mount({ appEnv: 'staging', enabled: false });
  const beforeClosedRoutes = f.db.calls.length;
  for (const path of [base + '/capability', base + '/browse/capability', reports + '/capability']) {
    const unavailable = await recovery.request(path, { subject: 'guest' });
    expectStatus(unavailable, 404);
    assert.equal(unavailable.headers.get('cache-control'), 'no-store');
  }
  assert.equal(recovery.verificationCount(), 0);
  assert.equal(f.db.calls.length, beforeClosedRoutes);
  const server = await f.mount({ publicComePlayReportTestManifest: { accounts: f.manifest.accounts } });
  const grantPath = 'account-history/come-play-report-grants-v1/' + f.accounts.admin + '.json';
  const grant = { scope: 'public-come-play', revision: 1, active: true };
  await f.store.update(grantPath, () => grant);
  const observations = () => f.registry.resolvePublished(f.plan.podId, f.plan.planId, undefined, true);
  const source = await observations();
  const published = await publish(server, f.plan, await preview(server, f.plan));
  const comePlayId = published.card.id;
  const post = (operation, subject, body) => server.request(reports + '/' + operation, { subject, body });
  const context = expectStatus(await post('context', 'guest', { comePlayId }));
  assert.deepEqual(context, { card: published.card, publicationRevision: published.revision, canReport: true });
  assert.deepEqual(expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: comePlayId } })), { card: published.card });
  const report = { comePlayId, publicationRevision: context.publicationRevision, reason: 'spam', requestId: 'fixture_report_old_card' };
  expectStatus(await post('submit', 'host', report), 403);
  expectStatus(await post('submit', 'guest', { ...report, publicationRevision: 2 }), 409);
  const first = expectStatus(await post('submit', 'guest', report)).report.reportId;
  expectStatus(await post('detail', 'host', { reportId: first }), 403);
  expectStatus(await server.request(base + '/withdraw', { body: { id: comePlayId, expectedRevision: published.revision } }));
  expectStatus(await post('decide', 'admin', { reportId: first, action: 'hide', requestId: 'fixture_never_hide_old' }), 409);
  expectStatus(await post('decide', 'admin', { reportId: first, action: 'decline', requestId: 'fixture_decline_old' }));

  const republished = await publish(server, f.plan, await preview(server, f.plan));
  const next = { ...report, publicationRevision: republished.revision, requestId: 'fixture_report_live_card' };
  const { reportId } = expectStatus(await post('submit', 'guest', next)).report;
  assert.deepEqual(expectStatus(await post('submit', 'guest', next)), { report: { reportId } });
  const detail = expectStatus(await post('detail', 'admin', { reportId })).report;
  assert.deepEqual(detail, { reportId, comePlayId, publicationRevision: republished.revision, reason: 'spam', submittedAt: now(), state: 'open' });
  await f.store.update(grantPath, () => ({ ...grant, revision: 2, active: false }));
  expectStatus(await post('decide', 'admin', { reportId, action: 'hide', requestId: 'fixture_report_hide' }), 403);
  await f.store.update(grantPath, () => ({ ...grant, revision: 3 }));
  const hide = { reportId, action: 'hide', requestId: 'fixture_report_hide' };
  const finishHide = { reportId, action: 'finish-hide' };
  expectStatus(await post('decide', 'admin', finishHide), 409);
  const update = f.store.update.bind(f.store);
  let unavailableBeforeWrite = true, lost = false;
  f.store.update = async (key, ...args) => {
    if (unavailableBeforeWrite && key === comePlayPath(comePlayId) && args[1]?.beforeWrite) {
      unavailableBeforeWrite = false;
      throw new Error('announcement Hide temporarily unavailable');
    }
    const saved = await update(key, ...args);
    if (!lost && key === comePlayPath(comePlayId) && comePlayHiddenBy(saved, reportId, republished.revision)) {
      lost = true;
      throw new Error('lost announcement Hide acknowledgement');
    }
    return saved;
  };
  expectStatus(await post('decide', 'admin', hide), 503);
  assert.equal(unavailableBeforeWrite, false);
  const recoveryDetail = () => post('detail', 'admin', { reportId });
  assert.deepEqual(expectStatus(await recoveryDetail()), { report: { ...detail, canFinishHide: true } });
  assert.equal((await f.registry.readPublicComePlay(comePlayId)).published, true);
  expectStatus(await post('decide', 'host', finishHide), 403);
  expectStatus(await post('decide', 'admin', finishHide), 503);
  assert.equal(lost, true);
  assert.deepEqual(expectStatus(await recoveryDetail()), { report: { ...detail, canFinishHide: true } });
  expectStatus(await post('context', 'admin', { comePlayId }), 404);
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: comePlayId } }), 404);
  const pendingPreview = await preview(server, f.plan);
  expectStatus(await server.request(base + '/publish', { body: {
    ...f.plan, expectedRevision: pendingPreview.expectedRevision, previewDigest: pendingPreview.previewDigest,
  } }), 409);
  const hidden = { report: { reportId, state: 'hidden' } };
  for (const input of [finishHide, hide, finishHide]) assert.deepEqual(expectStatus(await post('decide', 'admin', input)), hidden);
  expectStatus(await post('decide', 'admin', { ...hide, requestId: 'different_hide_intent' }), 409);
  assert.deepEqual(expectStatus(await recoveryDetail()), { report: { ...detail, state: 'hidden' } });
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: comePlayId } }), 404);
  expectStatus(await server.request(base + '/withdraw', { body: { id: comePlayId, expectedRevision: republished.revision } }), 409);
  assert.deepEqual((await observations()).entry, source.entry);

  const exportHeaders = { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION };
  const personal = async subject => {
    const result = await recovery.request('/api/account/export', { subject, headers: exportHeaders });
    assert.equal(result.status, 200, result.raw);
    return result.data.export.preferences.publicComePlayReports;
  };
  const retained = await personal('guest');
  assert.ok(Array.isArray(retained), 'The reporter keeps their owned reports when staging producers are off.');
  assert.deepEqual(retained.find(row => row.reportId === reportId), { ...detail, state: 'hidden' });
  assert.equal(await personal('host'), undefined);
  const later = await publish(server, f.plan, await preview(server, f.plan));
  const different = expectStatus(await post('submit', 'admin', { ...report, publicationRevision: later.revision, requestId: 'fixture_report_later_card' })).report.reportId;
  unavailableBeforeWrite = true;
  expectStatus(await post('decide', 'admin', { ...hide, reportId: different }), 503);
  const beforeCancel = await f.registry.readPublicComePlay(comePlayId);
  await f.registry.revise(f.scope, { requestId: 'come_play_report_stale', expectedRevision: 1,
    content: { ...content, status: 'cancelled' } }, source.placement);
  const stale = expectStatus(await post('detail', 'admin', { reportId: different })).report;
  assert.equal(stale.state, 'open');
  assert.equal(Object.hasOwn(stale, 'canFinishHide'), false);
  expectStatus(await post('decide', 'admin', { ...finishHide, reportId: different }), 409);
  assert.deepEqual(expectStatus(await post('decide', 'admin', { reportId: different, action: 'decline', requestId: 'decline_stale_report' })),
    { report: { reportId: different, state: 'declined' } });
  assert.deepEqual(await f.registry.readPublicComePlay(comePlayId), { ...beforeCancel, revision: beforeCancel.revision + 1 });
  const erase = async (subject, deletionId) => {
    const body = { targetAccountId: f.accounts[subject], deletionId };
    for (let attempt = 0; attempt < 24; attempt++) {
      const deleted = await recovery.request('/api/account', { subject, method: 'DELETE', body });
      if (deleted.status === 204) return;
      expectStatus(deleted, 503);
    }
    assert.fail('account erasure did not finish within the fixture bound');
  };
  await erase('guest', 'a745d33b-c250-4ecd-a1de-fdca23e0d488');
  expectStatus(await post('detail', 'admin', { reportId }), 404);
  assert.deepEqual((await personal('admin')).map(entry => entry.reportId), [different]);
  await erase('host', '7aecc789-a6aa-4db5-a1de-ddcd50fbb881');
  assert.equal(await personal('admin'), undefined);
});

test('a disabled Come play manifest leaves existing competition and account routes available', async t => {
  const f = await fixture(t);
  for (const options of [
    { appEnv: 'staging', publicComePlayTestManifest: f.manifest },
    { appEnv: 'test', publicComePlayTestManifest: { accounts: [], plans: [] } },
    { appEnv: 'test', publicComePlayTestManifest: f.manifest },
  ]) {
    const server = await f.mount({ podContentPrivacy: undefined, ...options }), before = f.db.calls.length;
    expectStatus(await server.request(base + '/capability'), 404);
    assert.equal(server.verificationCount(), 0);
    assert.equal(f.db.calls.length, before);
    const configuration = await server.request('/api/competitions/config');
    expectStatus(configuration);
    assert.equal(configuration.data.enabled, true);
    expectStatus(await server.request('/api/account/deletion-context'));
  }
});

test('an accepted exact preview can replay after restart, but an unused preview cannot authorize a new write after restart', async t => {
  const f = await fixture(t), first = await f.mount(), offered = await preview(first, f.plan);
  const restarted = await f.mount();
  expectStatus(await restarted.request(base + '/publish', { body: { ...f.plan, expectedRevision: 0, previewDigest: offered.previewDigest } }), 409);
  const saved = await publish(first, f.plan, offered);
  const before = f.db.calls.filter(call => call.method === 'PUT').length;
  assert.deepEqual(await publish(restarted, f.plan, offered), saved);
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, before);
});

test('editing or canceling the canonical plan invalidates the old exact public revision', async t => {
  const f = await fixture(t), server = await f.mount(), offered = await preview(server, f.plan);
  await publish(server, f.plan, offered);
  const source = await f.registry.resolvePublished(f.plan.podId, f.plan.planId);
  await f.registry.revise(f.scope, { requestId: 'come_play_change_01', expectedRevision: 1, content: { ...content, title: 'Fictional revised title' } }, source.placement);
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } }), 404);
  expectStatus(await server.request(base + '/publish', { body: { ...f.plan, expectedRevision: 0, previewDigest: offered.previewDigest } }), 404);
  const edited = { ...f.plan, planRevision: 2 }, fresh = await preview(server, edited);
  assert.notEqual(fresh.card.id, offered.card.id);
  assert.equal(fresh.card.title, 'Fictional revised title');
  await publish(server, edited, fresh);
  await f.registry.revise(f.scope, { requestId: 'come_play_cancel_01', expectedRevision: 2, content: { ...content, status: 'cancelled' } }, source.placement);
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: fresh.card.id } }), 404);
  expectStatus(await server.request(base + '/preview', { body: { ...edited, planRevision: 3 } }), 404);
  assert.deepEqual(expectStatus(await server.request(base + '/withdraw', { body: { id: fresh.card.id, expectedRevision: 1 } })),
    { id: fresh.card.id, revision: 2 });
});

test('a held canonical-plan read cannot release a public card after the original host leaves', async t => {
  const f = await fixture(t), server = await f.mount(), offered = await preview(server, f.plan);
  await publish(server, f.plan, offered);
  const invite = await f.competitions.invite(f.accounts.host, 'pod', f.pod.id);
  const joined = await f.competitions.joinPod(f.accounts.admin, invite.token, { displayName: 'Fixture successor' });
  const member = joined.members.find(row => row.name === 'Fixture successor');
  await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'admin', targetId: member.id, enabled: true });
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  t.after(() => released.resolve());
  const resolvePublished = f.registry.resolvePublished.bind(f.registry);
  let hold = true;
  f.registry.resolvePublished = async (...args) => {
    const result = await resolvePublished(...args);
    if (hold) { hold = false; entered.resolve(); await released.promise; }
    return result;
  };
  const opening = server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } });
  await entered.promise;
  await f.competitions.podMemberAction(f.accounts.host, f.pod.id, { action: 'leave' });
  released.resolve();
  expectStatus(await opening, 404);
  expectStatus(await server.request(base + '/preview', { subject: 'admin', body: f.plan }), 404);
});

for (const revocation of ['canonical cancellation', 'viewer closure', 'publisher closure']) test(`a held final card check observes ${revocation}`, async t => {
  const f = await fixture(t), server = await f.mount(), offered = await preview(server, f.plan);
  await publish(server, f.plan, offered);
  const source = await f.registry.resolvePublished(f.plan.podId, f.plan.planId);
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  const confirm = f.registry.confirmPublicComePlay.bind(f.registry);
  let checks = 0;
  f.registry.confirmPublicComePlay = async point => {
    const retained = await confirm(point);
    if (++checks === 2) { entered.resolve(); await released.promise; }
    return retained;
  };
  const opening = server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } });
  let response;
  try {
    await entered.promise;
    if (revocation === 'canonical cancellation') {
      await f.registry.revise(f.scope, { requestId: 'come_play_race_cancel', expectedRevision: 1, content: { ...content, status: 'cancelled' } }, source.placement);
    } else {
      const subject = revocation === 'viewer closure' ? 'guest' : 'host';
      await f.history.closeDeletionTarget(f.accounts[subject]);
    }
  } finally {
    released.resolve();
    response = await opening;
  }
  expectStatus(response, 404);
});

test('withdrawal during the trailing viewer check prevents the cached public card from escaping', { timeout: 30_000 }, async t => {
  const f = await fixture(t), server = await f.mount(), offered = await preview(server, f.plan);
  await publish(server, f.plan, offered);
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  const confirm = f.registry.confirmPublicComePlay.bind(f.registry), available = f.history.isAccountAvailable.bind(f.history);
  let checks = 0, held = false;
  f.registry.confirmPublicComePlay = async point => {
    const retained = await confirm(point);
    if (point.published) checks++;
    return retained;
  };
  f.history.isAccountAvailable = async account => {
    const current = await available(account);
    if (!held && account === f.accounts.guest && checks >= 2) {
      held = true;
      entered.resolve();
      await released.promise;
    }
    return current;
  };
  const opening = server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } });
  let response;
  try {
    await Promise.race([entered.promise, opening.then(result => assert.fail('Missing viewer hold: ' + result.raw))]);
    expectStatus(await server.request(base + '/withdraw', { body: { id: offered.card.id, expectedRevision: 1 } }));
  } finally {
    released.resolve();
    response = await opening;
  }
  expectStatus(response, 404);
});

test('cancellation during the trailing Pod observation prevents the cached public card from escaping', { timeout: 30_000 }, async t => {
  const f = await fixture(t), server = await f.mount(), offered = await preview(server, f.plan);
  await publish(server, f.plan, offered);
  const plan = await f.registry.resolvePublished(f.plan.podId, f.plan.planId);
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  const observe = f.competitions.observeScope.bind(f.competitions);
  const confirm = f.registry.confirmPublicComePlay.bind(f.registry);
  let checks = 0, held = false;
  f.registry.confirmPublicComePlay = async point => {
    const retained = await confirm(point);
    if (point.published) checks++;
    return retained;
  };
  f.competitions.observeScope = async (...args) => {
    const pod = await observe(...args);
    if (!held && checks >= 2) {
      held = true;
      entered.resolve();
      await released.promise;
    }
    return pod;
  };
  const opening = server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } });
  let response;
  try {
    await Promise.race([entered.promise, opening.then(result => assert.fail('Missing Pod hold: ' + result.raw))]);
    await f.registry.revise(f.scope, { requestId: 'come_play_tail_cancel', expectedRevision: 1, content: { ...content, status: 'cancelled' } }, plan.placement);
  } finally {
    released.resolve();
    response = await opening;
  }
  expectStatus(response, 404);
});

test('producer-off owned export survives restart and reconciled account erasure removes the point', async t => {
  const f = await fixture(t), server = await f.mount(), offered = await preview(server, f.plan);
  await publish(server, f.plan, offered);
  const off = await f.mount({ enabled: false });
  expectStatus(await off.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } }), 404);
  assert.deepEqual(await owned(off, f), [{
    kind: 'public-come-play', id: offered.card.id, podId: f.plan.podId, planId: f.plan.planId, planRevision: 1,
    published: true, revision: 1, venueCaption: caption,
  }]);
  assert.deepEqual(await owned(off, f, 'guest'), []);
  const body = { deletionId: 'a0345270-2d41-4ae5-9a5b-e2ee12bd125e', targetAccountId: f.accounts.host };
  let response;
  for (let i = 0; i < 24; i++) {
    response = await off.request('/api/account', { body, method: 'DELETE' });
    if (response.status === 204) break;
    expectStatus(response, 503);
  }
  expectStatus(response, 204);
  assert.deepEqual(await f.registry.readPublicComePlay(offered.card.id), { schemaVersion: 1, state: 'closed' });
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } }), 404);
});

test('Pod erasure fences a native first-publish conditional write before the card exists', async t => {
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  t.after(() => released.resolve());
  let hold = true;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!hold || !path.startsWith('/public-come-play-v1/')) return;
    hold = false;
    entered.resolve();
    await released.promise;
  } });
  const server = await f.mount(), offered = await preview(server, f.plan);
  const publishing = server.request(base + '/publish', {
    body: { ...f.plan, expectedRevision: offered.expectedRevision, previewDigest: offered.previewDigest },
  });
  let landed;
  try {
    await entered.promise;
    let deleted = false;
    for (let attempts = 0; attempts < 16 && !deleted; attempts++) {
      try {
        const receipt = await f.competitions.deletePod(f.accounts.host, f.pod.id, { confirmationName: 'Private fixture Pod' });
        deleted = receipt.deleted === true;
      } catch (cause) {
        assert.equal(cause.code, 'POD_DELETION_PENDING');
      }
    }
    assert.equal(deleted, true);
  } finally {
    released.resolve();
    landed = await publishing;
  }
  expectStatus(landed, 404);
  assert.ok(f.db.conflicts > 0);
  assert.deepEqual(await f.registry.readPublicComePlay(offered.card.id), { schemaVersion: 1, state: 'closed' });
  const off = await f.mount({ enabled: false });
  assert.deepEqual(await owned(off, f), []);
  expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } }), 404);
});

test('scoped public games use canonical seats, host confirmation, two-way blocking and withdrawal', async t => {
  const f = await fixture(t), { podId, planId } = f.plan, areaId = 'us-or-salem';
  const options = { appEnv: 'staging', podConversationEnabled: true, podFeedEnabled: true,
    nearbyStagingCohort: { accounts: f.manifest.accounts, pods: [podId], plans: [{ podId, planId }], areas: [areaId] } };
  const disabled = await f.mount(options);
  expectStatus(await disabled.request(base + '/capability'), 404);
  const signals = [];
  const server = await f.mount({ ...options, publicStagingGames: [{ podId, planId, areaId }], communityUpdatesEnabled: true,
    webPushTransport: { publicKey: 'B' + 'x'.repeat(86), send: endpoint => signals.push(endpoint) } });
  const alerts = (action, props = {}, subject = 'guest') => server.request('/api/community/updates/push/' + action,
    { subject, body: { targetAccountId: f.accounts.guest, ...props } });
  assert.equal(expectStatus(await alerts('state')).enabled, false);
  const registration = { endpoint: 'https://fcm.googleapis.com/fcm/send/fictional_endpoint_123', categories: ['pod-reply'] };
  assert.equal(expectStatus(await alerts('enable', { expectedGeneration: 0, registration })).enabled, true);
  expectStatus(await alerts('state', {}, 'outside'), 403);
  assert.equal(expectStatus(await alerts('disable', { expectedGeneration: 1 })).enabled, false);
  assert.deepEqual(signals, []);
  const capability = async path => {
    const r = await server.request('/api/community/' + path + '/capability');
    assert.equal(r.status, 200, path + ' ' + r.raw); return r.data;
  };
  assert.deepEqual((await capability('nearby')).areas.map(a => a.id), [areaId]);
  for (const path of ['introductions','follows','playing-now','come-play','introduction-reports','nearby/player-reports','nearby/pod-reports','come-play-reports']) {
    assert.deepEqual(await capability(path), { enabled: true, syntheticOnly: false });
  }
  assert.deepEqual((await capability('come-play/browse')).areas, [{ id: areaId, label: 'Salem, OR' }]);
  assert.notEqual((await server.request(base + '/capability', { subject: 'outside' })).status, 200);
  const hostPath = '/api/competitions/pods/' + podId + '/conversation/plans/' + planId + '/attendance/';
  const host = async (op, props = {}) => expectStatus(await server.request(hostPath + op, { body: { targetAccountId: f.accounts.host, externalAttendance: true, ...props } }));
  const logistics = 'Private host directions';
  await host('change', { operation: 'configure', termsRevision: 0, expectedVersion: 0, requestId: 'public_configure', capacity: 1, logistics });
  const saved = await publish(server, f.plan, await preview(server, f.plan));
  let id = saved.card.id;
  const seats = (subject, props) => server.request('/api/community/external-attendance/' + (props ? 'change' : 'open'),
    { subject, body: { inviteId: id, ...props } });
  const list = async subject => expectStatus(await server.request(base + '/browse/list', { subject, body: { areaId } })).cards;
  assert.deepEqual(await list('guest'), [saved.card]);
  const before = expectStatus(await seats('guest'));
  assert.equal(before.logistics, null);
  const ask = { operation: 'request', termsRevision: before.termsRevision, expectedVersion: 0, requestId: 'public_guest_ask' };
  const pending = expectStatus(await seats('guest', ask));
  assert.equal(pending.seat.state, 'requested'); assert.equal(pending.logistics, null);
  const state = await host('state'), [seat] = state.requests;
  await host('change', { operation: 'confirm', termsRevision: state.termsRevision, expectedVersion: seat.version,
    externalId: seat.externalId, requestId: 'public_guest_approved' });
  assert.equal(expectStatus(await seats('guest')).logistics, logistics);
  expectStatus(await server.request('/api/competitions/pods/' + podId + '/conversation/entries/' + planId, { method: 'PATCH',
    body: { targetAccountId: f.accounts.host, expectedRevision: f.plan.planRevision, requestId: 'public_change_time',
      content: { ...content, startsAt: content.startsAt + 3600000 } } }));
  const changed = { ...f.plan, planRevision: f.plan.planRevision + 1 };
  assert.equal(expectStatus(await seats('guest')).status, 'withdraw-only');
  const next = await publish(server, changed, await preview(server, changed));
  assert.notEqual(next.card.id, id); id = next.card.id;
  const held = expectStatus(await seats('guest'));
  assert.equal(held.seat.state, 'held'); assert.equal(held.logistics, null);
  const again = expectStatus(await seats('guest', { operation: 'reconfirm', termsRevision: held.termsRevision,
    expectedVersion: held.seat.version, requestId: 'public_renew_after_change' }));
  assert.equal(again.seat.state, 'confirmed'); assert.equal(again.logistics, logistics);
  const blocks = new MeetupInvitationBlocks(f.store);
  ask.termsRevision = held.termsRevision;
  expectStatus(await seats('admin', { ...ask, requestId: 'public_admin_ask' }));
  assert.equal((await host('state')).requests.length, 1);
  await blocks.block(f.accounts.host, f.accounts.guest, 'Guest');
  await blocks.block(f.accounts.admin, f.accounts.host, 'Host');
  assert.equal((await host('state')).requests.length, 0);
  for (const subject of ['guest', 'admin']) {
    assert.deepEqual(await list(subject), []);
    expectStatus(await server.request(base + '/open', { subject, body: { id } }), 404);
    expectStatus(await seats(subject, ask), 404);
  }
  const restricted = expectStatus(await seats('guest'));
  assert.equal(restricted.status, 'withdraw-only'); assert.equal(restricted.logistics, null); assert.equal(restricted.meetup, null);
  const removed = expectStatus(await seats('guest', { operation: 'withdraw', expectedVersion: restricted.seat.version,
    termsRevision: restricted.termsRevision, requestId: 'public_guest_withdraw' }));
  assert.equal(removed.seat.state, 'withdrawn');
});

test('public guests need a saved account, can report and request only, and retain a private exit during rollback', async t => {
  const f = await fixture(t), { podId, planId } = f.plan, areaId = 'us-or-salem';
  const accounts = f.manifest.accounts.filter(row => row.accountId !== f.accounts.guest);
  const options = { appEnv: 'staging', podConversationEnabled: true, podFeedEnabled: true,
    nearbyStagingCohort: { accounts, pods: [podId], plans: [{ podId, planId }], areas: [areaId] },
    publicStagingGames: [{ podId, planId, areaId }] };
  const disabled = await f.mount(options), server = await f.mount({ ...options, publicGuestMode: 'on' });
  const request = (path, body, app = server, extra = {}) => app.request('/api/community/' + path, { subject: 'guest', body, ...extra });
  const capability = 'come-play/capability';
  expectStatus(await request(capability, undefined, disabled), 403);
  expectStatus(await request(capability, undefined, server, { subject: 'outside' }), 409);
  assert.equal(await f.history.existingAccount('come-play-outside'), null);
  expectStatus(await request(capability, undefined, server, { headers: { 'x-account-target': f.accounts.admin } }), 409);
  assert.deepEqual((await request(capability)).data, { enabled: true, syntheticOnly: false, canPublish: false });
  assert.deepEqual((await request('come-play/browse/capability')).data.areas, [{ id: areaId, label: 'Salem, OR' }]);
  for (const path of ['nearby', 'introductions', 'playing-now', 'follows']) {
    assert.notEqual((await request(path + '/capability')).status, 200);
  }
  for (const action of ['preview', 'publish', 'withdraw']) expectStatus(await request('come-play/' + action, f.plan), 403);
  const hostPath = '/api/competitions/pods/' + podId + '/conversation/plans/' + planId + '/attendance/';
  const host = async (action, props = {}, app = server) => expectStatus(await app.request(hostPath + action,
    { body: { targetAccountId: f.accounts.host, externalAttendance: true, ...props } }));
  const logistics = 'Guest directions only after admission';
  await host('change', { operation: 'configure', termsRevision: 0, expectedVersion: 0, requestId: 'guest_configure', capacity: 2, logistics });
  const saved = await publish(server, f.plan, await preview(server, f.plan)), id = saved.card.id;
  assert.deepEqual(expectStatus(await request('come-play/browse/list', { areaId })).cards, [saved.card]);
  assert.deepEqual(expectStatus(await request('come-play/open', { id })), { card: saved.card });
  assert.equal(expectStatus(await server.request(base + '/open', { body: { id } })).canRequestSeat, false);
  const report = { comePlayId: id, publicationRevision: saved.revision, reason: 'spam', requestId: 'guest_report_game' };
  assert.equal(expectStatus(await request('come-play-reports/context', { comePlayId: id })).canReport, true);
  const { reportId } = expectStatus(await request('come-play-reports/submit', report)).report;
  for (const action of ['detail', 'decide']) expectStatus(await request('come-play-reports/' + action, { reportId }), 403);
  expectStatus(await request('external-attendance/capability'));
  expectStatus(await request('external-attendance/open', { inviteId: 'nearby_request_' + 'a'.repeat(64) }), 404);
  const seats = (props, app = server) => request('external-attendance/' + (props ? 'change' : 'open'), { inviteId: id, ...props }, app);
  const before = expectStatus(await seats());
  const ask = { operation: 'request', termsRevision: before.termsRevision, expectedVersion: 0, requestId: 'guest_ask_once' };
  const pending = expectStatus(await seats(ask));
  assert.equal(pending.logistics, null); assert.equal(pending.seat.state, 'requested');
  const state = await host('state'), [seat] = state.requests;
  assert.equal(state.requests.length, 1);
  const recovery = await f.mount({ ...options, publicGuestMode: 'withdraw-only' });
  assert.equal((await host('state', {}, recovery)).requests.length, 0);
  expectStatus(await request('come-play/browse/capability', undefined, recovery), 403);
  expectStatus(await request(capability, undefined, recovery));
  expectStatus(await request('come-play/open', { id }, recovery), 404);
  expectStatus(await seats(ask, recovery), 404);
  await host('change', { operation: 'confirm', termsRevision: state.termsRevision, expectedVersion: seat.version,
    externalId: seat.externalId, requestId: 'guest_host_ok' });
  assert.equal(expectStatus(await seats()).logistics, logistics);
  const linked = await f.mount({ ...options, publicGuestMode: 'on',
    publicStagingGames: [{ podId, planId, areaId, eventId: 'event_changed' }] });
  const retired = expectStatus(await seats(undefined, linked));
  assert.equal(retired.status, 'withdraw-only'); assert.equal(retired.logistics, null);
  const blocks = new MeetupInvitationBlocks(f.store);
  expectStatus(await server.request(base + '/block', { body: { id } }), 404);
  expectStatus(await request('come-play/block', { id, accountId: f.accounts.admin }), 400);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(expectStatus(await request('come-play/block', { id })), { id, blocked: true });
  }
  assert.deepEqual((await blocks.list(f.accounts.guest)).map(b => b.label), ['Game host ' + id.slice(-8)]);
  assert.deepEqual(expectStatus(await request('come-play/browse/list', { areaId })).cards, []);
  assert.equal(expectStatus(await seats()).logistics, null);
  const hidden = expectStatus(await seats(undefined, recovery));
  assert.equal(hidden.status, 'withdraw-only'); assert.equal(hidden.meetup, null); assert.equal(hidden.logistics, null);
  const withdrawn = expectStatus(await seats({ operation: 'withdraw', termsRevision: hidden.termsRevision,
    expectedVersion: hidden.seat.version, requestId: 'guest_exit_once' }, recovery));
  assert.equal(withdrawn.seat.state, 'withdrawn');
  const [blocked] = await blocks.list(f.accounts.guest);
  await blocks.unblock(f.accounts.guest, blocked.id);
  expectStatus(await request('come-play/block', { id }), 409);
  assert.deepEqual(await blocks.list(f.accounts.guest), []);
  const opened = expectStatus(await request('come-play/open', { id }));
  assert.equal(opened.blockVersion, 1);
  expectStatus(await request('come-play/block', { id, blockVersion: opened.blockVersion }));
});

test('public moderators discover pending guest reports under current separate grants, with no identity or source data', async t => {
  const f = await fixture(t), { podId, planId } = f.plan, areaId = 'us-or-salem';
  const accounts = f.manifest.accounts.filter(row => row.accountId !== f.accounts.guest);
  const options = { appEnv: 'staging', podConversationEnabled: true, podFeedEnabled: true,
    nearbyStagingCohort: { accounts, pods: [podId], plans: [{ podId, planId }], areas: [areaId] } };
  const route = '/api/community/report-review/', reports = '/api/community/come-play-reports/';
  const off = await f.mount(options), previous = f.db.calls.length;
  expectStatus(await off.request(route + 'capability'), 404);
  expectStatus(await off.request(route + 'list', { body: {} }), 404);
  assert.equal(off.verificationCount(), 0); assert.equal(f.db.calls.length, previous);
  const server = await f.mount({ ...options, publicStagingGames: [{ podId, planId, areaId }], publicGuestMode: 'on' });
  const probe = (subject = 'admin') => server.request(route + 'capability', { subject });
  const list = (body = { scope: 'come-play', offset: 0 }, subject = 'admin') => server.request(route + 'list', { subject, body });
  expectStatus(await probe('guest'), 403);
  expectStatus(await probe('host'), 403);
  expectStatus(await probe(), 403);
  const grantPath = 'account-history/come-play-report-grants-v1/' + f.accounts.admin + '.json';
  const grant = { scope: 'public-come-play', revision: 1, active: true };
  await f.store.update(grantPath, () => grant);
  assert.deepEqual((await probe()).data, { enabled: true, syntheticOnly: false, scopes: ['come-play'] });
  expectStatus(await list({ scope: 'introduction', offset: 0 }), 403);
  expectStatus(await list({ scope: 'come-play', offset: 1 }), 400);
  expectStatus(await list({ scope: 'come-play', offset: 0, accountId: f.accounts.host }), 400);
  expectStatus(await list(undefined, 'guest'), 403);
  expectStatus(await server.request(route + 'capability', { subject: 'admin', headers: { 'x-account-target': f.accounts.host } }), 409);
  const card = await publish(server, f.plan, await preview(server, f.plan));
  const { reportId } = expectStatus(await server.request(reports + 'submit', { subject: 'guest', body: {
    comePlayId: card.card.id, publicationRevision: card.revision, reason: 'spam', requestId: 'guest_public_queue' } })).report;
  const result = await list();
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(expectStatus(result), { scope: 'come-play', offset: 0, more: false, items: [
    { reportId, submittedAt: now(), reason: 'spam', pendingHide: false }] });
  const read = f.store.read.bind(f.store);
  let revoke = true;
  f.store.read = async key => {
    const value = await read(key);
    if (revoke && key.endsWith('/' + reportId + '.json')) {
      revoke = false;
      await f.store.update(grantPath, () => ({ ...grant, revision: 2 }));
    }
    return value;
  };
  const refused = await list();
  expectStatus(refused, 403); assert.equal(revoke, false);
  assert.equal(refused.raw.includes(reportId), false);
  f.store.read = read;
  expectStatus(await server.request(reports + 'decide', { subject: 'admin', body: {
    reportId, action: 'decline', requestId: 'close_guest_public_queue' } }));
  assert.deepEqual(expectStatus(await list()).items, []);
  await f.store.update(grantPath, () => ({ ...grant, revision: 3, active: false }));
  expectStatus(await probe(), 403); expectStatus(await list(), 403);
});

test('moderation list keeps each pilot scope separate and reopens an interrupted introduction Hide', async t => {
  const f = await fixture(t), { podId, planId } = f.plan, areaId = 'us-or-salem';
  const app = await f.mount({ appEnv: 'staging', podConversationEnabled: true, podFeedEnabled: true,
    nearbyStagingCohort: { accounts: f.manifest.accounts, pods: [podId], plans: [{ podId, planId }], areas: [areaId] },
    publicStagingGames: [{ podId, planId, areaId }] });
  const send = async (route, body, subject = 'host', method) =>
    expectStatus(await app.request('/api/community/' + route, { body, subject, method }));
  const profiles = { discoverable: true, acceptChallenges: true, areaId, displayName: 'Fixture host',
    introduction: 'Fixture only', deckExpectations: ['precon'], availability: ['sat-evening'], expectedRevision: 0 };
  const grants = [
    ['account-history/introduction', 'public-introduction'],
    ['account-history/nearby-player', 'nearby-player-listing'],
    ['nearby-pod', 'nearby-pod-listing'],
  ];
  for (const [prefix, scope] of grants) await f.store.update(prefix + '-report-grants-v1/' + f.accounts.admin + '.json',
    () => ({ scope, revision: 1, active: true }));
  const probe = await app.request('/api/community/report-review/capability', { subject: 'admin' });
  assert.deepEqual(probe.data.scopes, ['introduction', 'nearby-player', 'nearby-pod']);
  const list = async scope => (await send('report-review/list', { scope, offset: 0 }, 'admin')).items;
  const profile = (await send('introductions/profile', { published: true, displayName: 'Fixture host',
    introduction: 'Only the submitted introduction', locationLabel: '', expectedRevision: 0 }, 'host', 'PUT')).profile;
  const { reportId } = (await send('introduction-reports/submit', { introductionId: profile.introductionId,
    publicationRevision: profile.revision, reason: 'spam', requestId: 'intro_for_review' }, 'guest')).report;
  for (const kind of ['player', 'pod']) {
    const card = (await send(kind === 'pod' ? 'nearby/pods/profile' : 'nearby/profile',
      { ...profiles, ...(kind === 'pod' ? { podId, displayName: 'Fixture Pod' } : {}) }, 'host', 'PUT')).profile;
    const type = 'nearby-' + kind;
    const result = await send('nearby/' + kind + '-reports/submit', { areaId, listingId: card.listingId, publicationRevision: card.revision,
      reason: 'harassment', requestId: 'listing_for_review_' + kind }, 'guest');
    assert.deepEqual(await list(type), [{ reportId: result.report.reportId, reason: 'harassment', submittedAt: now(), pendingHide: false }]);
  }
  assert.deepEqual(await list('introduction'), [{ reportId, reason: 'spam', submittedAt: now(), pendingHide: false }]);
  const path = 'account-history/introduction-reports-v1/' + reportId + '.json';
  await f.store.update(path, previous => ({ ...previous, state: 'hiding', decisionKey: 'a'.repeat(64) }));
  assert.deepEqual(await list('introduction'), [{ reportId, reason: 'spam', submittedAt: now(), pendingHide: true }]);
  assert.equal((await f.store.read(path)).state, 'hiding');
  assert.equal((await send('introduction-reports/decide', { reportId, action: 'finish-hide' }, 'admin')).report.state, 'hidden');
  assert.deepEqual(await list('introduction'), []);
});

for (const [kind, venueCaption] of [['public-venue', 'Friday Games Club'], ['remote', 'Remote game'], ['private-area', 'General area']]) {
  test('only the previewed caption reaches public guests for ' + kind, async t => {
    const f = await fixture(t, undefined, { kind, label: 'Private Pod meeting location' });
    const manifest = { ...f.manifest, plans: [{ ...f.manifest.plans[0], venueCaption }] };
    const server = await f.mount({ publicComePlayTestManifest: manifest });
    const offered = await preview(server, f.plan);
    assert.equal(offered.card.venueCaption, venueCaption);
    await publish(server, f.plan, offered);
    const opened = expectStatus(await server.request(base + '/open', { subject: 'guest', body: { id: offered.card.id } }));
    assert.deepEqual(opened, { card: { id: offered.card.id, title, startsAt: content.startsAt, timeZone: content.timeZone, venueCaption } });
  });
}
test('Pod deletion retires current and legacy Come Play report metadata even with the producer off', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  const server = await f.mount({ publicComePlayReportTestManifest: { accounts: f.manifest.accounts } });
  const published = await publish(server, f.plan, await preview(server, f.plan));
  const route = '/api/community/come-play-reports/';
  const submit = subject => server.request(route + 'submit', { subject, body: { comePlayId: published.card.id,
    publicationRevision: published.revision, reason: 'spam', requestId: 'retained_card_' + subject } });
  const first = expectStatus(await submit('guest')).report.reportId;
  const second = expectStatus(await submit('admin')).report.reportId;
  const refs = 'account-history/come-play-report-refs-v1/' + f.accounts.host + '.json';
  await f.store.update(refs, raw => ({ ...raw, reports: { ...raw.reports, [first]: { role: 'author' } } }));
  assert.equal(expectStatus(await submit('guest')).report.reportId, first);
  assert.equal((await f.registry.comePlayReports.export(f.accounts.admin))[0].reportId, second);
  const recovery = await f.mount({ publicComePlayTestManifest: undefined, publicComePlayReportTestManifest: undefined });
  expectStatus(await recovery.request(route + 'capability', { subject: 'guest' }), 404);
  const update = f.store.update.bind(f.store);
  let dropped = false;
  f.store.update = async (path, ...args) => {
    const saved = await update(path, ...args);
    if (!dropped && path.endsWith('/' + first + '.json') && saved?.state === 'closed') {
      dropped = true;
      throw new Error('Lost report closure acknowledgement');
    }
    return saved;
  };
  let deleted = false;
  for (let attempt = 0; attempt < 16 && !deleted; attempt++) {
    try { deleted = (await f.competitions.deletePod(f.accounts.host, f.pod.id, { confirmationName: 'Private fixture Pod' })).deleted; }
    catch (error) {
      if (error.code === 'POD_DELETION_PENDING') continue;
      assert.equal(error.code, 'POD_DELETION_UNAVAILABLE');
      assert.equal(dropped, true);
      for (const subject of ['guest', 'admin']) assert.deepEqual(await f.registry.comePlayReports.export(f.accounts[subject]), []);
    }
  }
  assert.equal(dropped, true);
  assert.equal(deleted, true);
  assert.equal((await f.store.read(refs)).reports, undefined);
  for (const id of [first, second]) assert.deepEqual(await f.registry.comePlayReports.read(id), { state: 'closed' });
  for (const subject of ['guest', 'admin']) assert.deepEqual(await f.registry.comePlayReports.export(f.accounts[subject]), []);
});
