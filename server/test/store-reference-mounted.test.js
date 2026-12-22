import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolveStoreReference, storeReferenceUnavailable } from '../../client/store-reference-request.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealtimeServer, RoomService } from '../src/app.js';
import { AccountHistory } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { CompetitionTables } from '../src/competition-tables.js';
import { Tournaments } from '../src/tournaments.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const route = '/api/community/store-references';
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
async function fixture(t) {
  const database = await startCompetitionRestFixture();
  const connect = () => {
    const raw = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    raw.accessToken = async () => 'local-fixture-only'; return raw;
  };
  const personal = connect(), raw = connect(), history = new AccountHistory({ store: personal }), accounts = {};
  for (const subject of ['host', 'representative', 'unrelated']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store: raw });
  const competitions = new Competitions({ store: raw, podContentEraser: registry, podOwnershipEnabled: true });
  const pod = await competitions.createPod(accounts.host, { name: 'PRIVATE Pod', displayName: 'PRIVATE Host' });
  const groups = new PodGroupService({ accountHistory: history, competitions, registry });
  const meeting = { title: 'PRIVATE canonical meetup', startsAt: 1_900_000_000_000, timeZone: 'UTC', place: { kind: 'public-venue', label: 'Same fixture venue label' }, status: 'scheduled' };
  const plan = (await groups.create('host', accounts.host, { podId: pod.id, kind: 'meetup', createRequestId: 'store_fixture_meetup', content: meeting })).data.entry;
  const ledger = new MemoryPlaytestLedger(), tournaments = new Tournaments({ domain: competitions });
  tournaments.tables = new CompetitionTables({ domain: competitions, service: new RoomService({ ledger }), ledger, tournaments });
  const event = await tournaments.create(accounts.host, { name: 'PRIVATE canonical tournament', displayName: 'PRIVATE Host', requestId: 'store_fixture_event' });
  const sources = { meetup: { kind: 'meetup', podId: pod.id, planId: plan.id }, tournament: { kind: 'tournament', eventId: event.id } };
  const inputs = Object.fromEntries(Object.entries(sources).map(([kind, source]) => [kind, { organizationId: 'fixture-org', venueId: 'fixture-venue-north', grantId: 'fixture-grant', venueLinkId: 'fixture-link-' + kind, source }]));
  const grants = new Map([['fixture-grant', { id: 'fixture-grant', generation: 1, state: 'active', accountId: accounts.representative,
    organizationId: 'fixture-org', action: 'resolve-reference', venueId: 'fixture-venue-north' }]]);
  const links = new Map(Object.entries(sources).map(([kind, source]) => ['fixture-link-' + kind, { id: 'fixture-link-' + kind, generation: 1,
    state: 'active', organizationId: 'fixture-org', venueId: 'fixture-venue-north', source }]));
  const manifest = { accounts: Object.entries(accounts).map(([providerSubject, accountId]) => ({ providerSubject, accountId })),
    grantIds: ['fixture-grant'], venueLinkIds: [...links.keys()] };
  const counts = { verify: 0, grant: 0, link: 0, pair: 0 }, authority = {
    async readGrant(id) { counts.grant++; return structuredClone(grants.get(id) ?? null); },
    async readVenueLink(id) { counts.link++; return structuredClone(links.get(id) ?? null); },
    currentPair(grantId, linkId) { counts.pair++; return { grant: grants.get(grantId), link: links.get(linkId) }; },
  };
  const ensureAccount = history.ensureAccount.bind(history);
  history.ensureAccount = () => assert.fail('Store reference must not create an account.');
  const apps = [];
  t.after(async () => {
    for (const app of apps) { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); }
    await database.close();
  });
  async function open(overrides = {}) {
    const app = createRealtimeServer({ appEnv: 'test', autoRecoverRooms: false, durableRecoveryEnabled: false, ledger: new MemoryPlaytestLedger(),
      accountHistory: history, competitions, competitionEraser: competitions, podContentPrivacy: { registry },
      accountVerifier: { async verify(token) { counts.verify++; if (!Object.hasOwn(accounts, token)) throw { status: 401 }; return { providerSubject: token }; } },
      storeReferenceTestManifest: manifest, storeReferenceAuthority: authority, ...overrides });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); apps.push(app);
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    async function call(path = route, { method = 'POST', subject = 'representative', body = inputs.meetup, rawBody, headers = {} } = {}) {
      const payload = method === 'GET' ? undefined : rawBody ?? JSON.stringify(body);
      const response = await fetch(origin + path, { method, headers: { ...(subject ? { authorization: 'Bearer ' + subject } : {}),
        'x-account-target': accounts[subject] ?? accounts.representative, ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        ...(payload === undefined ? {} : { body: payload }), signal: AbortSignal.timeout(10_000) });
      const text = await response.text(); return { status: response.status, data: JSON.parse(text), text, headers: response.headers };
    }
    return { app, call };
  }
  return { database, history, ensureAccount, registry, competitions, groups, accounts, pod, plan, event, sources, inputs, grants, links, manifest, authority, counts, open };
}

test('mounted fixture resolves only canonical tournament and Pod meetup references without granting ordinary access or writing data', { timeout: 20_000 }, async t => {
  const f = await fixture(t), { call } = await f.open();
  const config = await call('/api/competitions/config', { method: 'GET' });
  assert.equal(config.status, 200); assert.equal(config.data.storeReferencesEnabled, true);
  const before = f.database.calls.length;
  for (const kind of ['tournament', 'meetup']) {
    const started = performance.now(), offset = f.database.calls.length;
    const response = await call(route, { body: f.inputs[kind] });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(response.data, { targetAccountId: f.accounts.representative, data: { reference: kind === 'tournament'
      ? { eventId: f.event.id, version: f.event.version } : { podId: f.pod.id, planId: f.plan.id, revision: f.plan.revision } } });
    assert.ok(!response.text.includes('PRIVATE')); assert.ok(!response.text.includes('Same fixture venue label'));
    t.diagnostic(`${kind}: ${f.database.calls.length - offset} actual database requests, ${Buffer.byteLength(response.text)} HTTP body bytes, ${(performance.now() - started).toFixed(1)}ms loopback`);
  }
  assert.ok(f.database.calls.slice(before).every(call => call.method === 'GET'), 'Reference resolution must be read-only.');
  f.history.ensureAccount = f.ensureAccount; // Ordinary routes retain their existing account path.
  for (const path of ['/api/competitions/tournament/' + f.event.id, '/api/competitions/pod/' + f.pod.id]) {
    const denied = await call(path, { method: 'GET' }); assert.equal(denied.status, 403, denied.text);
  }
});

test('mounted exact venue meetup requires ordinary membership and keeps the retained row current through release', { timeout: 30_000 }, async t => {
  const f = await fixture(t);
  const { call } = await f.open({ podConversationEnabled: true, podFeedEnabled: true,
    podContentPrivacy: { registry: f.registry, setups: new TrackerSetupStore({ store: f.history.store, authorize: () => false }) } });
  const body = { ...f.inputs.meetup, expectedRevision: f.plan.revision };
  const headers = { 'x-store-reference-representation': 'meetup-entry-v1' };
  const start = f.database.calls.length;
  const outsider = await call(route, { body, headers });
  assert.equal(outsider.status, 403, outsider.text);
  assert.ok(!outsider.text.includes(f.plan.content.title));
  const grant = f.grants.get('fixture-grant');
  f.grants.set(grant.id, { ...grant, accountId: f.accounts.host });
  const open = selected => call(route, { subject: 'host', body: selected, headers });
  const expected = await f.groups.liveEntry('host', f.accounts.host,
    { podId: f.pod.id, id: f.plan.id, kind: 'meetup', surface: 'discussions' });
  const checks = [];
  const currentPair = f.authority.currentPair.bind(f.authority);
  const pairProbe = t.mock.method(f.authority, 'currentPair', (...ids) => {
    checks.push('pair');
    return currentPair(...ids);
  });
  const readRepresentative = f.authority.readGrant.bind(f.authority);
  const readRevision = f.registry.reportSourceRevision.bind(f.registry);
  const representativeProbe = t.mock.method(f.authority, 'readGrant', async id => {
    const value = await readRepresentative(id);
    checks.push('representative');
    return value;
  });
  const revisionProbe = t.mock.method(f.registry, 'reportSourceRevision', async witness => {
    const revision = await readRevision(witness);
    checks.push('revision');
    return revision;
  });
  const selected = await open(body);
  pairProbe.mock.restore();
  representativeProbe.mock.restore();
  revisionProbe.mock.restore();
  assert.equal(selected.status, 200, selected.text);
  assert.deepEqual(selected.data, { targetAccountId: f.accounts.host, data: {
    reference: { podId: f.pod.id, planId: f.plan.id, revision: f.plan.revision }, entry: expected.data.entry,
  } });
  assert.ok(checks.includes('representative'));
  assert.deepEqual(checks.slice(-2), ['revision', 'pair'], 'check both fixture records synchronously after the last revision');
  assert.equal((await open({ ...body, expectedRevision: f.plan.revision + 1 })).status, 403);
  assert.ok(f.database.calls.slice(start).every(call => call.method === 'GET'), 'The selected meetup read must not write.');

  const entered = deferred(), gate = deferred(), readGrant = f.authority.readGrant.bind(f.authority);
  t.after(() => gate.release());
  let reads = 0;
  f.authority.readGrant = async id => {
    if (++reads === 2) { entered.release(); await gate.promise; }
    return readGrant(id);
  };
  const pending = open(body);
  await entered.promise;
  await f.registry.revise({ podId: f.pod.id, ownerId: f.accounts.host, kind: 'meetup', createRequestId: 'store_fixture_meetup' },
    { expectedRevision: f.plan.revision, requestId: 'cancel_venue_meetup', content: { ...f.plan.content, status: 'cancelled' } });
  gate.release();
  const stale = await pending;
  assert.equal(stale.status, 403, stale.text);
  assert.ok(!stale.text.includes(f.plan.content.title));
  assert.equal((await open({ ...body, expectedRevision: f.plan.revision + 1 })).status, 403);
});

for (const heldRead of [1, 2]) for (const change of ['grant revoked', 'grant replaced', 'venue link replaced']) test(
  'exact venue meetup denies when ' + change + ' during canonical revision read ' + heldRead,
  { timeout: 15000 }, async t => {
    const f = await fixture(t);
    const { call } = await f.open({ podConversationEnabled: true, podFeedEnabled: true,
      podContentPrivacy: { registry: f.registry, setups: new TrackerSetupStore({ store: f.history.store, authorize: () => false }) } });
    const body = { ...f.inputs.meetup, expectedRevision: f.plan.revision };
    const grant = { ...f.grants.get(body.grantId), accountId: f.accounts.host };
    f.grants.set(grant.id, grant);

    const entered = deferred(), release = deferred(), revision = f.registry.reportSourceRevision.bind(f.registry);
    t.after(() => release.release());
    let reads = 0;
    f.registry.reportSourceRevision = async witness => {
      const observed = await revision(witness);
      assert.equal(observed, f.plan.revision);
      if (++reads !== heldRead) return observed;
      entered.release();
      await release.promise;
      return observed;
    };
    const before = f.database.calls.length;
    const pending = call(route, { subject: 'host', body, headers: { 'x-store-reference-representation': 'meetup-entry-v1' } });
    try {
      await Promise.race([entered.promise, pending.then(response => assert.fail('No final canonical read held: ' + response.status))]);
      if (change === 'venue link replaced') {
        const link = f.links.get(body.venueLinkId);
        f.links.set(link.id, { ...link, generation: link.generation + 1 });
      } else {
        f.grants.set(grant.id, change === 'grant revoked' ? { ...grant, state: 'revoked' } : { ...grant, generation: grant.generation + 1 });
      }
    } finally { release.release(); }
    const denied = await pending;
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assert.deepEqual(denied.data, { error: { code: 'STORE_REFERENCE_DENIED', message: 'That store reference is unavailable.' } });
    assert.ok(f.database.calls.slice(before).every(call => call.method === 'GET'));
  });

test('mounted default, invalid and non-test gates deny before account, authority or storage work and config reflects the same gate', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  for (const options of [{ storeReferenceTestManifest: undefined }, { storeReferenceTestManifest: {} }, { appEnv: 'production' }, { appEnv: 'staging' },
    { storeReferenceAuthority: null }, { storeReferenceAuthority: { ...f.authority, currentPair: undefined } }]) {
    const { call } = await f.open(options), before = { ...f.counts }, calls = f.database.calls.length;
    assert.equal((await call('/api/competitions/config', { method: 'GET' })).data.storeReferencesEnabled, false);
    for (const headers of [{}, { 'x-event-viewer-token': 'not-a-store-grant' }]) {
      const result = await call(route, { subject: null, rawBody: '{MALFORMED', headers });
      assert.equal(result.status, 404, result.text); assert.equal(result.data.error.code, 'STORE_REFERENCE_UNAVAILABLE');
    }
    assert.deepEqual(f.counts, before); assert.equal(f.database.calls.length, calls);
  }
});

for (const change of ['revoked', 'replaced']) test(`a grant ${change} during the held final canonical confirmation suppresses the response`, { timeout: 15_000 }, async t => {
  const f = await fixture(t), entered = deferred(), gate = deferred(), observe = f.competitions.observeScope.bind(f.competitions);
  t.after(() => gate.release()); let reads = 0;
  f.competitions.observeScope = async (...args) => {
    const result = await observe(...args);
    if (args[0] === 'tournament' && ++reads === 2) { entered.release(); await gate.promise; }
    return result;
  };
  const { call } = await f.open(), pending = call(route, { body: f.inputs.tournament });
  await entered.promise;
  const grant = f.grants.get('fixture-grant');
  f.grants.set(grant.id, change === 'revoked' ? { ...grant, state: 'revoked' } : { ...grant, generation: grant.generation + 1 });
  gate.release(); const result = await pending;
  assert.equal(result.status, 403, result.text); assert.equal(result.data.error.code, 'STORE_REFERENCE_DENIED');
  assert.ok(!result.text.includes(f.event.id));
});

test('same-label venues require distinct exact IDs and unrelated organization, action, account or source roles never substitute for a grant', { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const venues = [{ id: 'fixture-venue-north', label: 'Same fixture venue label' }, { id: 'fixture-venue-south', label: 'Same fixture venue label' }];
  assert.equal(venues[0].label, venues[1].label); assert.notEqual(venues[0].id, venues[1].id);
  const grant = f.grants.get('fixture-grant');
  f.grants.set('fixture-grant-south', { ...grant, id: 'fixture-grant-south', venueId: venues[1].id });
  f.manifest.grantIds.push('fixture-grant-south');
  f.links.set('fixture-link-meetup', { ...f.links.get('fixture-link-meetup'), venueId: venues[1].id });
  const south = { ...f.inputs.meetup, venueId: venues[1].id, grantId: 'fixture-grant-south' };
  const { call } = await f.open();
  assert.equal((await call(route, { body: f.inputs.tournament })).status, 200);
  assert.equal((await call(route, { body: south })).status, 200);
  for (const body of [
    { ...south, venueId: venues[0].id }, { ...f.inputs.tournament, venueId: venues[1].id },
    { ...f.inputs.tournament, organizationId: 'fixture-another-org' },
    { ...f.inputs.tournament, source: f.sources.meetup },
    { ...f.inputs.tournament, grantId: 'fixture-unlisted' }, { ...f.inputs.tournament, venueLinkId: 'fixture-unlisted' },
  ]) assert.equal((await call(route, { body })).status, 403);
  for (const subject of ['host', 'unrelated']) assert.equal((await call(route, { subject, body: f.inputs.tournament })).status, 403);
  f.grants.set(grant.id, { ...grant, action: 'publish-event' });
  assert.equal((await call(route, { body: f.inputs.tournament })).status, 403);
  f.grants.set(grant.id, { role: 'admin', accountId: grant.accountId });
  assert.equal((await call(route, { body: f.inputs.tournament })).status, 403);
});

test('enabled mounted route rejects extra, malformed and role-shaped DTOs without resolving any source', { timeout: 15_000 }, async t => {
  const f = await fixture(t), { call } = await f.open(), counts = { ...f.counts }, before = f.database.calls.length;
  for (const body of [
    { ...f.inputs.meetup, accountId: f.accounts.host }, { ...f.inputs.meetup, action: 'resolve-reference' },
    { ...f.inputs.meetup, grantId: ['fixture-grant'] }, { ...f.inputs.meetup, source: { kind: 'pod', podId: f.pod.id } },
    { ...f.inputs.meetup, source: { ...f.sources.meetup, memberId: 'member_private' } },
    { ...f.inputs.meetup, source: { kind: 'tournament', eventId: f.pod.id } },
  ]) assert.equal((await call(route, { body })).status, 400);
  assert.equal(f.counts.grant, counts.grant); assert.equal(f.counts.link, counts.link); assert.equal(f.database.calls.length, before);
  const beforePath = { ...f.counts };
  for (const path of [route + 'X', route + '/', route + '?extra=1']) assert.equal((await call(path)).status, 404);
  assert.deepEqual(f.counts, beforePath); assert.equal(f.database.calls.length, before);
});

for (const change of ['grant', 'venue-link', 'tournament-version', 'meetup-revision', 'author-erasure', 'account-mapping'])
  test(`${change} changing during final account authority suppresses the captured reference`, { timeout: 15_000 }, async t => {
    const f = await fixture(t), entered = deferred(), gate = deferred(), available = f.history.isAccountAvailable.bind(f.history);
    t.after(() => gate.release()); let observations = 0, mapped = true;
    const existing = f.history.existingAccount.bind(f.history);
    f.history.existingAccount = subject => subject === 'representative' && !mapped ? Promise.resolve(null) : existing(subject);
    f.history.isAccountAvailable = async accountId => {
      const result = await available(accountId);
      if (accountId === f.accounts.representative && ++observations === 2) { entered.release(); await gate.promise; }
      return result;
    };
    const { call } = await f.open(), kind = ['meetup-revision', 'author-erasure'].includes(change) ? 'meetup' : 'tournament';
    const pending = call(route, { body: f.inputs[kind] }); await entered.promise;
    if (change === 'grant') f.grants.set('fixture-grant', { ...f.grants.get('fixture-grant'), state: 'revoked' });
    if (change === 'venue-link') f.links.set('fixture-link-tournament', { ...f.links.get('fixture-link-tournament'), generation: 2 });
    if (change === 'tournament-version') await f.competitions.changeScope('tournament', f.event.id, scope => { scope.status = 'completed'; });
    if (change === 'meetup-revision') await f.registry.revise({ podId: f.pod.id, ownerId: f.accounts.host, kind: 'meetup', createRequestId: 'store_fixture_meetup' },
      { expectedRevision: 1, requestId: 'store_changed_meetup', content: { ...f.plan.content, title: 'Changed canonical meeting' } });
    if (change === 'author-erasure') await f.registry.closeAuthor(f.accounts.host);
    if (change === 'account-mapping') mapped = false;
    gate.release(); const result = await pending;
    assert.equal(result.status, change === 'account-mapping' ? 409 : 403, result.text);
    assert.ok(!result.text.includes(f.event.id)); assert.ok(!result.text.includes(f.plan.id));
  });

test('only a requested venue meetup carries its audience into the same account session', { timeout: 20000 }, async t => {
  const f = await fixture(t), { call } = await f.open({ podConversationEnabled: true, podFeedEnabled: true,
    podAudienceReceiptKey: randomBytes(32),
    podContentPrivacy: { registry: f.registry, setups: new TrackerSetupStore({ store: f.history.store, authorize: () => false }) } });
  const targetAccountId = f.accounts.host, expectedRevision = f.plan.revision;
  const lease = { status: 'authorized', uid: 'host', targetAccountId, sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const body = { ...f.inputs.meetup, expectedRevision };
  const headers = { 'x-store-reference-representation': 'meetup-entry-v1' };
  f.grants.get('fixture-grant').accountId = targetAccountId;
  const start = f.database.calls.length;
  const legacy = await call(route, { subject: 'host', body, headers });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('x-pod-audience'), null);
  const reference = await call(route, { subject: 'host', headers: { 'x-pod-audience': '1' } });
  assert.equal(reference.status, 200);
  assert.equal(reference.headers.get('x-pod-audience'), null);
  let token;
  const options = { targetAccountId, lease, expectedRevision, accountToken: 'host', async fetchImpl(path, request) {
    assert.equal(request.headers['x-pod-audience'], '1');
    const result = await call(path, { subject: 'host', body: JSON.parse(request.body), headers: request.headers });
    token = result.headers.get('x-pod-audience');
    assert.match(token, /^[A-Za-z0-9_-]+$/);
    return result.status === 200 ? Response.json(result.data, { headers: result.headers }) : assert.fail(result.text);
  } };
  const selected = await resolveStoreReference(f.inputs.meetup, options);
  assert.deepEqual(selected, legacy.data);
  assert.ok(f.database.calls.slice(start).every(call => call.method === 'GET'));
  await assert.rejects(resolveStoreReference(f.inputs.meetup, { ...options, fetchImpl: async () =>
    Response.json(selected, { headers: { 'x-pod-audience': 'invalid!' } }) }), { message: storeReferenceUnavailable });

  // Load the same module instance as the client adapter. Receipts live only in its WeakMap.
  const source = await readFile(new URL('../../client/store-reference-request.mjs', import.meta.url), 'utf8');
  const pin = source.match(/pod-group-request\.mjs\?v=\d+/)[0];
  const { createPodDiscussionsRequest } = await import('../../client/' + pin);
  const sent = Promise.withResolvers();
  const discussions = createPodDiscussionsRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: () => true, getAccountToken: async () => 'host',
    async fetchImpl(path, request) { sent.resolve(JSON.parse(request.body)); return new Response(null, { status: 403 }); } });
  await assert.rejects(discussions.fromVenueMeetup({ ...lease }, selected).opened);
  const view = discussions.fromVenueMeetup(lease, selected);
  await view.opened;
  t.after(view.close);
  const closed = Promise.withResolvers();
  view.subscribe({}, { onClosed: closed.resolve, onMissed: assert.fail, onEntry: assert.fail });
  assert.deepEqual((await sent.promise).audience, [token]);
  await closed.promise;
});
