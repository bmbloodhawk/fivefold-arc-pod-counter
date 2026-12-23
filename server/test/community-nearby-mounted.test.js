import assert from 'node:assert/strict';
import test from 'node:test';
import { createRealtimeServer } from '../src/app.js';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { NearbyProfiles, nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { captureAccountExportManifest, ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';

const prefix = '/api/community/nearby';
const profile = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Rowan', introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
async function fixture(t) {
  const store = new MemoryAccountHistoryStore(); let serial = 0, verifications = 0;
  const history = new AccountHistory({ store, now: () => 1000, createId: () => 'mounted_nearby_' + ++serial }), accounts = {};
  for (const subject of ['viewer', 'player', 'unlisted']) accounts[subject] = await history.ensureAccount(subject);
  const manifest = { accounts: ['viewer', 'player'].map(providerSubject => ({ providerSubject, accountId: accounts[providerSubject] })), areas: ['fixture-salem', 'fixture-other'] };
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), setups = new TrackerSetupStore({ store, authorize: () => false });
  const competitions = new Competitions({ store, now: () => 1000, podContentEraser: registry });
  const createAccount = history.ensureAccount.bind(history);
  history.ensureAccount = () => assert.fail('Mounted Nearby ensured an account.');
  const instances = [];
  t.after(async () => { for (const app of instances) { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(done => app.server.close(done)); } });
  async function open(overrides = {}) {
    const app = createRealtimeServer({ appEnv: 'test', now: () => 1000, autoRecoverRooms: false, accountHistory: history,
      accountVerifier: { verify: async token => { verifications++; if (!token) throw { status: 401 }; return { providerSubject: token }; } },
      competitions, competitionEraser: competitions, podContentPrivacy: { registry, setups }, nearbyTestManifest: manifest, ...overrides });
    await new Promise(done => app.server.listen(0, '127.0.0.1', done)); instances.push(app);
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    async function call(path, { subject = 'viewer', method = 'GET', body, rawBody, contentType = 'application/json', headers = {} } = {}) {
      const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
      const response = await fetch(origin + path, { method, headers: {
        ...(subject === null ? {} : { authorization: 'Bearer ' + subject }), 'x-account-target': accounts[subject] ?? accounts.viewer,
        ...(payload === undefined ? {} : { 'content-type': contentType }), ...headers,
      }, ...(payload === undefined ? {} : { body: payload }), signal: AbortSignal.timeout(5000) });
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) : null, headers: response.headers, text };
    }
    return { ...app, call };
  }
  return { store, history, accounts, manifest, registry, competitions, open, createAccount, verifications: () => verifications };
}
const ok = result => { assert.equal(result.status, 200, result.text); assert.equal(result.headers.get('cache-control'), 'no-store'); return result.data; };

test('Home reuses one sign-in check for the same four button decisions without reading content', async t => {
  const f = await fixture(t);
  const { accounts } = f.manifest;
  const app = await f.open({ publicIntroductionTestManifest: { accounts: accounts.slice(0, 1) },
    playingNowTestManifest: { accounts }, podToPlayerMode: 'read', podToPlayerActionKey: Buffer.alloc(32, 37),
    podToPlayerActionKeyId: 'mounted_fixture_only' });
  const path = '/api/community/home/capabilities';
  const routes = { challenges: 'private-challenges', nearby: 'nearby', introductions: 'introductions', playingNow: 'playing-now' };
  const reads = [], read = f.store.read.bind(f.store);
  f.store.read = key => { reads.push(key); return read(key); };
  for (const subject of ['viewer', 'player', 'unlisted']) {
    const before = f.verifications();
    const flags = ok(await app.call(path, { subject }));
    assert.equal(f.verifications() - before, 1);
    const expected = {};
    for (const [field, feature] of Object.entries(routes)) {
      const response = await app.call('/api/community/' + feature + '/capability', { subject });
      expected[field] = response.status === 200 && response.data.enabled === true;
    }
    assert.deepEqual(flags, expected);
    assert.equal(flags.challenges, true);
    assert.equal(flags.nearby, subject !== 'unlisted');
    assert.equal(flags.introductions, subject === 'viewer');
    assert.equal(flags.playingNow, subject !== 'unlisted');
  }
  assert.deepEqual(reads, []);
  assert.equal((await app.call(path, { subject: null })).status, 401);
  const count = f.verifications();
  for (const result of [await app.call(path + '?q=1'), await app.call(path, { method: 'POST' }),
    await app.call(path, { headers: { 'x-event-token': 'event' } }), await app.call(path, { headers: { 'x-event-viewer-token': 'event' } })]) {
    assert.ok(result.status >= 400);
  }
  assert.equal(f.verifications(), count);
});

test('Home hides disabled controls and a busy Nearby check leaves independent buttons available', async t => {
  const f = await fixture(t), path = '/api/community/home/capabilities';
  const off = await f.open({ nearbyTestManifest: undefined });
  assert.equal((await off.call(path)).status, 404);
  assert.equal(f.verifications(), 0);
  const app = await f.open({ playingNowTestManifest: { accounts: f.manifest.accounts } });
  for (let i = 0; i < 60; i++) ok(await app.call(prefix + '/capability'));
  assert.deepEqual(ok(await app.call(path)), { challenges: false, nearby: false, introductions: false, playingNow: true });
});

test('Nearby visit combines profile and enrolled controls with one sign-in and the same storage reads', async t => {
  const f = await fixture(t), manifest = { ...f.manifest, pods: [] };
  const app = await f.open({ nearbyPodTestManifest: manifest, publicIntroductionTestManifest: { accounts: manifest.accounts },
    privateFollowTestManifest: { accounts: manifest.accounts }, nearbyRequestTestManifest: { ...manifest, plans: [] },
    nearbyPlayerReportTestManifest: { accounts: manifest.accounts }, nearbyPodReportTestManifest: { accounts: manifest.accounts } });
  const read = f.store.read.bind(f.store), paths = [];
  f.store.read = key => { paths.push(key); return read(key); };
  const original = ok(await app.call(prefix + '/profile')), expectedReads = paths.splice(0);
  assert.deepEqual(Object.keys(original.data), ['profile']);
  const headers = { 'x-nearby-visit': '1' }, before = f.verifications();
  const visit = ok(await app.call(prefix + '/profile', { headers }));
  assert.equal(f.verifications() - before, 1);
  assert.deepEqual(paths, expectedReads);
  const enabled = async path => (await app.call(path)).status === 200;
  const pods = await enabled(prefix + '/pods/capability');
  assert.deepEqual(visit, { ...original, data: { ...original.data, discovery: ok(await app.call(prefix + '/capability')),
    controls: { requests: await enabled(prefix + '/requests/capability'), pods,
      playerReports: await enabled(prefix + '/player-reports/capability'),
      podReports: pods && await enabled(prefix + '/pod-reports/capability'),
      podFollows: pods && await enabled('/api/community/follows/pod-capability') } } });
  assert.equal((await app.call(prefix + '/profile', { headers, subject: 'unlisted' })).status, 403);
  assert.equal((await app.call(prefix + '/profile', { headers: { ...headers, 'x-account-target': f.accounts.player } })).status, 409);
  assert.equal((await app.call(prefix + '/profile', { headers, subject: null })).status, 401);
  assert.deepEqual(ok(await app.call(prefix + '/profile')), original);
});

test('Nearby visit hides disabled controls, keeps Requests rate limits and bypasses storage when Nearby is off', async t => {
  const f = await fixture(t), headers = { 'x-nearby-visit': '1' };
  const disabled = await f.open({ nearbyTestManifest: undefined });
  assert.equal((await disabled.call(prefix + '/profile', { headers })).status, 404);
  assert.equal(f.verifications(), 0);
  const app = await f.open();
  assert.deepEqual(ok(await app.call(prefix + '/profile', { headers })).data.controls,
    { requests: false, pods: false, playerReports: false, podReports: false, podFollows: false });
  const busy = await f.open({ nearbyRequestTestManifest: { ...f.manifest, pods: [], plans: [] } });
  for (let i = 0; i < 59; i++) ok(await busy.call(prefix + '/capability'));
  assert.equal((await busy.call(prefix + '/profile', { headers })).status, 429);
  const stale = await f.open({ nearbyRequestTestManifest: { ...f.manifest, pods: [], plans: [] } });
  for (let i = 0; i < 59; i++) ok(await stale.call(prefix + '/capability'));
  assert.equal((await stale.call(prefix + '/profile', { headers: { ...headers, 'x-account-target': f.accounts.player } })).status, 409);
});

test('mounted two-account zero-Pod publication, bounded browse and withdrawal preserve the private viewer', async t => {
  const f = await fixture(t), app = await f.open();
  assert.deepEqual(ok(await app.call(prefix + '/capability')), { enabled: true, syntheticOnly: true });
  assert.equal(ok(await app.call(prefix + '/profile')).data.profile.revision, 0);
  const saved = ok(await app.call(prefix + '/profile', { subject: 'player', method: 'PUT', body: { expectedRevision: 0, ...profile } }));
  const request = { areaId: 'fixture-salem', preferences: { deckExpectations: ['precon'], availability: ['sat-afternoon'] } };
  const found = ok(await app.call(prefix + '/browse', { method: 'POST', body: request }));
  assert.deepEqual(found.data.players, [{ listingId: saved.data.profile.listingId, publicationRevision: 1, displayName: 'Rowan', introduction: 'Precons welcome.',
    reasons: ['Both open to precon games', 'Both usually free Saturday afternoon'] }]);
  assert.equal(f.store.values.has(nearbyProfilePath(f.accounts.viewer)), false);
  assert.equal(JSON.stringify(found.data).includes('acct_'), false);
  ok(await app.call(prefix + '/profile', { subject: 'player', method: 'PUT', body: { expectedRevision: 1, ...profile, discoverable: false } }));
  assert.deepEqual(ok(await app.call(prefix + '/browse', { method: 'POST', body: request })).data.players, []);
});

test('expanded Nearby browse reranks only current eligible players and preserves the legacy first twelve', async t => {
  const f = await fixture(t);
  const profiles = new NearbyProfiles({ store: f.store });
  const seeded = new Map();
  for (let index = 0; index < 15; index++) {
    const providerSubject = 'additional_' + index;
    const accountId = await f.createAccount(providerSubject);
    f.accounts[providerSubject] = accountId;
    f.manifest.accounts.push({ providerSubject, accountId });
    const areaId = index === 14 ? 'fixture-other' : 'fixture-salem';
    const saved = await profiles.save(accountId, { ...profile, areaId, displayName: 'Nearby player ' + index, expectedRevision: 0 });
    seeded.set(saved.listingId, providerSubject);
  }
  const app = await f.open();
  const body = { areaId: 'fixture-salem', preferences: { deckExpectations: ['precon'], availability: ['sat-afternoon'] } };
  const browse = async limit => ok(await app.call(prefix + '/browse', {
    method: 'POST', body, headers: limit === undefined ? {} : { 'x-nearby-browse-limit': String(limit) },
  })).data;
  const legacy = await browse();
  assert.equal(legacy.players.length, 12);
  assert.deepEqual(Object.keys(legacy), ['players']);
  assert.deepEqual(await browse(12), { players: legacy.players, hasMore: true });
  const expanded = await browse(24);
  assert.equal(expanded.players.length, 14);
  assert.equal(expanded.hasMore, false);
  assert.deepEqual(expanded.players.slice(0, 12), legacy.players);
  assert.equal(expanded.players.some(row => row.displayName === 'Nearby player 14'), false);
  assert.equal(JSON.stringify(expanded).includes('acct_'), false);
  const withdrawn = expanded.players.at(-1);
  const subject = seeded.get(withdrawn.listingId);
  ok(await app.call(prefix + '/profile', { subject, method: 'PUT', body: { ...profile, expectedRevision: 1, discoverable: false } }));
  const refreshed = await browse(24);
  assert.equal(refreshed.players.length, 13);
  assert.equal(refreshed.players.some(row => row.listingId === withdrawn.listingId), false);
  const verifications = f.verifications();
  const invalid = await app.call(prefix + '/browse', { method: 'POST', body, headers: { 'x-nearby-browse-limit': '51' } });
  assert.equal(invalid.status, 400);
  assert.equal(f.verifications(), verifications);
});

test('default/invalid/non-test HTTP paths deny before verification or account/Nearby storage', async t => {
  const f = await fixture(t);
  for (const overrides of [{ nearbyTestManifest: undefined }, { nearbyTestManifest: {} }, { appEnv: 'production' }, { appEnv: 'staging' },
    { nearbyTestManifest: { ...f.manifest, areas: ['salem'] } }]) {
    const app = await f.open(overrides), before = f.verifications(), originalRead = f.store.read, originalUpdate = f.store.update;
    f.store.read = () => assert.fail('Disabled Nearby read storage.'); f.store.update = () => assert.fail('Disabled Nearby updated storage.');
    try {
      for (const [path, method, body] of [['/capability', 'GET'], ['/profile', 'GET'], ['/profile', 'PUT', { expectedRevision: 0, ...profile }], ['/browse', 'POST', {}]]) {
        const response = await app.call(prefix + path, { method, body });
        assert.equal(response.status, 404, response.text); assert.equal(response.headers.get('cache-control'), 'no-store');
      }
    } finally { f.store.read = originalRead; f.store.update = originalUpdate; }
    assert.equal(f.verifications(), before);
  }
});

test('enabled capability verifies a manifest subject without mapping or reading an account', async t => {
  const f = await fixture(t), app = await f.open(), read = f.store.read, update = f.store.update;
  f.store.read = () => assert.fail('Capability read storage.'); f.store.update = () => assert.fail('Capability updated storage.');
  try { assert.deepEqual(ok(await app.call(prefix + '/capability')), { enabled: true, syntheticOnly: true }); }
  finally { f.store.read = read; f.store.update = update; }
  assert.equal((await app.call(prefix + '/capability', { subject: 'unlisted' })).status, 403);
  assert.equal((await app.call(prefix + '/capability', { subject: null })).status, 401);
});

test('strict methods, paths, media, target and DTOs reject without profile writes', async t => {
  const f = await fixture(t), app = await f.open(), before = structuredClone(f.store.values);
  for (const [path, options, status] of [
    ['/profile/', {}, 404], ['/profile?x=1', {}, 404], ['/browse', { method: 'GET' }, 404],
    ['/profile', { method: 'POST', body: {} }, 404], ['/profile', { method: 'PUT', body: profile, contentType: 'text/plain' }, 415],
    ['/profile', { method: 'PUT', rawBody: '{' }, 400], ['/profile', { method: 'PUT', body: { expectedRevision: 0, ...profile, latitude: 44 } }, 400],
    ['/profile', { method: 'PUT', body: { expectedRevision: 0, ...profile, areaId: 'fixture-unlisted' } }, 400],
    ['/profile', { headers: { 'x-account-target': f.accounts.player } }, 409],
    ['/browse', { method: 'POST', body: { areaId: 'fixture-salem', preferences: { deckExpectations: [], availability: [] }, accountId: f.accounts.viewer } }, 400],
    ['/profile', { method: 'PUT', rawBody: ' '.repeat(9000) }, 413],
  ]) {
    const response = await app.call(prefix + path, options);
    assert.equal(response.status, status, response.text); assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(response.data), ['error']); assert.deepEqual(Object.keys(response.data.error).sort(), ['code', 'message']);
  }
  assert.deepEqual(f.store.values, before);
});

test('producer-off v2 capture keeps owned Nearby state and deletion closes it without a new participant', async t => {
  const f = await fixture(t), enabled = await f.open();
  ok(await enabled.call(prefix + '/profile', { subject: 'player', method: 'PUT', body: { expectedRevision: 0, ...profile } }));
  const off = await f.open({ nearbyTestManifest: undefined });
  const exported = ok(await off.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  const captured = captureAccountExportManifest(exported, f.accounts.player);
  assert.equal(captured.export.preferences.nearby.displayName, 'Rowan');
  assert.equal(JSON.parse(JSON.stringify(captured.export)).preferences.nearby.listingId, exported.export.preferences.nearby.listingId);
  const other = structuredClone(f.store.values.get(`account-history/accounts/${f.accounts.viewer}.json`));
  const deleted = await off.call('/api/account', { subject: 'player', method: 'DELETE', body: {
    deletionId: '32345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.player,
  } });
  assert.equal(deleted.status, 204, deleted.text);
  assert.deepEqual(f.store.values.get(nearbyProfilePath(f.accounts.player)), { state: 'closed' });
  assert.deepEqual(f.store.values.get(`account-history/accounts/${f.accounts.viewer}.json`), other);
  const journals = [...f.store.values].filter(([path]) => path.startsWith('account-history/deletions/'));
  assert.equal(journals.length, 1);
  const operation = Object.values(journals[0][1].operations)[0];
  assert.deepEqual(Object.keys(operation.participants).sort(), ['authorContent', 'communityInbox', 'trackerAccount']);
});

for (const action of ['retire', 'recreate']) test(`mounted v2 export rejects ${action} while history awaits and returns no stale Nearby or personal data`, async t => {
  const f = await fixture(t), app = await f.open(), summary = f.history.summary.bind(f.history);
  await new NearbyProfiles({ store: f.store }).save(f.accounts.player, { expectedRevision: 0, ...profile });
  let entered, release;
  const started = new Promise(done => { entered = done; }), gate = new Promise(done => { release = done; }); t.after(() => release());
  f.history.summary = async (...args) => { const value = await summary(...args); entered(); await gate; return value; };
  const exporting = app.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } });
  await started; await f.history.deleteAccount('player');
  if (action === 'recreate') assert.notEqual(await f.createAccount('player'), f.accounts.player);
  release(); const response = await exporting;
  assert.equal(response.status, 409, response.text); assert.equal(response.data.error.code, 'ACCOUNT_TARGET_CHANGED');
  assert.deepEqual(Object.keys(response.data), ['error']); assert.equal(response.text.includes('Rowan'), false);
});

test('Nearby browser transport publishes, matches and withdraws without sharing an incoming choice', async t => {
  const { createNearbyRequest } = await import('../../client/nearby-request.mjs');
  const f = await fixture(t), app = await f.open();
  function client(subject) {
    const lease = { uid: subject, status: 'authorized', targetAccountId: f.accounts[subject], sessionKey: 'testing',
      hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
    return createNearbyRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: () => true, getAccountToken: async () => subject,
      fetchImpl: (path, options) => fetch('http://127.0.0.1:' + app.server.address().port + path, options) }).open({ matchingEnabled: true });
  }
  const a = client('viewer'), b = client('player');
  await Promise.all([a.opened, b.opened]);
  const preferences = { deckExpectations: [], availability: [] };
  const matching = { bracket: 3, pace: 7, consistency: 'medium' };
  for (const handle of [a, b]) await handle.saveProfile({ ...profile, expectedRevision: 0, acceptChallenges: false, matching });
  const read = async handle => (await handle.browse('player', profile.areaId, preferences)).players[0];
  async function choose(handle, interested) {
    const { choice, listingId, publicationRevision } = await read(handle);
    await handle.interest({ revision: choice.revision, choiceVersion: choice.choiceVersion, interested,
      target: { kind: 'player', listingId, publicationRevision, areaId: profile.areaId } });
  }
  const before = await read(b);
  await choose(a, true);
  assert.deepEqual(await read(b), before);
  await choose(b, true);
  assert.equal((await read(a)).choice.state, 'matched');
  await choose(a, false);
  assert.equal((await read(b)).choice.state, 'interested');
  assert.equal((await read(a)).choice.state, 'available');
  a.close(); b.close();
});


test('legacy Nearby builds see only direct cards in the old shape, before paging and counts', async t => {
  const f = await fixture(t);
  const app = await f.open({ nearbyTestManifest: { ...f.manifest, accounts: [...f.manifest.accounts,
    { providerSubject: 'unlisted', accountId: f.accounts.unlisted }] } });
  const matching = { bracket: 3, pace: 8, consistency: 'medium' };
  const headers = { 'x-nearby-matching': '1' };
  const save = (subject, direct) => app.call(prefix + '/profile', { method: 'PUT', subject, headers,
    body: { ...profile, displayName: subject, expectedRevision: 0, matching, acceptChallenges: direct } });
  const hidden = ok(await save('player', false)).data.profile;
  const browse = extra => app.call(prefix + '/browse', { method: 'POST',
    headers: { 'x-nearby-browse-limit': '1', ...extra },
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } });
  assert.deepEqual(ok(await browse()).data, { players: [], hasMore: false });
  assert.equal(ok(await browse(headers)).data.players[0].listingId, hidden.listingId);
  const direct = ok(await save('unlisted', true)).data.profile;
  assert.deepEqual(ok(await browse()).data, { players: [{ listingId: direct.listingId, publicationRevision: 1,
    displayName: 'unlisted', introduction: profile.introduction, reasons: [] }], hasMore: false });
  assert.equal(ok(await browse(headers)).data.hasMore, true);
  assert.equal((await browse({ 'x-nearby-matching': 'true' })).status, 400);
});

test('legacy Nearby profile writes cannot opt in, overwrite or falsely hide an active matching listing', async t => {
  const f = await fixture(t), app = await f.open();
  const headers = { 'x-nearby-matching': '1' };
  const path = prefix + '/profile';
  const body = { ...profile, matching: { bracket: 0, pace: 0, consistency: 'unknown' }, acceptChallenges: false, expectedRevision: 0 };
  assert.equal((await app.call(path, { method: 'PUT', body })).status, 400);
  const saved = ok(await app.call(path, { method: 'PUT', headers, body })).data;
  const before = structuredClone(f.store.values);
  assert.equal((await app.call(path)).status, 409);
  assert.equal((await app.call(path, { method: 'PUT', body: { ...profile, expectedRevision: 1 } })).status, 409);
  assert.equal((await app.call(prefix + '/interest', { method: 'POST', body: {} })).status, 400);
  assert.deepEqual(ok(await app.call(path, { headers })).data, saved);
  assert.deepEqual(f.store.values, before);
  const closed = ok(await app.call(path, { method: 'PUT', headers, body: { ...profile, discoverable: false, expectedRevision: 1 } })).data;
  assert.deepEqual(ok(await app.call(path)).data, closed);
});

test('optional deck details require negotiation and survive legacy reads and producer-off export', async t => {
  const f = await fixture(t), app = await f.open();
  const legacy = { 'x-nearby-matching': '1' }, details = { ...legacy, 'x-community-deck-details': '1' };
  const standard = { bracket: 3, pace: 8, consistency: 'medium' };
  const extended = { ...standard, earliest: 4, combo: 'incidental', disruption: ['resource-denial', 'control'] };
  const save = (matching, expectedRevision, headers = details) => app.call(prefix + '/profile', {
    method: 'PUT', subject: 'player', headers, body: { ...profile, expectedRevision, matching },
  });
  const own = headers => app.call(prefix + '/profile', { subject: 'player', headers });
  const browse = headers => app.call(prefix + '/browse', { method: 'POST', headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } });
  assert.equal((await save(extended, 0, legacy)).status, 400);
  assert.equal((await browse({ ...legacy, 'x-community-deck-details': 'true' })).status, 400);
  assert.equal((await own({ 'x-community-deck-details': '1' })).status, 400);
  const saved = ok(await save(extended, 0)).data.profile;
  assert.deepEqual(saved.matching, extended);
  assert.deepEqual(ok(await own(details)).data.profile, saved);
  assert.deepEqual(ok(await own(legacy)).data.profile.matching, standard);
  assert.deepEqual(ok(await browse(details)).data.players[0].matching, extended);
  assert.deepEqual(ok(await browse(legacy)).data.players[0].matching, standard);
  assert.equal(ok(await browse({})).data.players[0].matching, undefined);
  assert.equal((await save(standard, 1, legacy)).status, 409);
  const off = await f.open({ nearbyTestManifest: undefined });
  const exported = ok(await off.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  assert.deepEqual(captureAccountExportManifest(exported, f.accounts.player).export.preferences.nearby.matching, extended);
  const omitted = ok(await save(standard, 1)).data.profile;
  assert.deepEqual(omitted.matching, standard);
  assert.equal(omitted.revision, 2);
  assert.equal((await save(extended, 1)).status, 409);
  assert.deepEqual(ok(await save(standard, 2, legacy)).data.profile, omitted);
});

test('deck detail inputs reject raw decks, scores, incomplete or contradictory values and decode absent stored empty arrays', async t => {
  const f = await fixture(t), app = await f.open();
  const headers = { 'x-nearby-matching': '1', 'x-community-deck-details': '1' };
  const matching = { bracket: 3, pace: 7, consistency: 'unknown', earliest: 0, combo: 'unknown', disruption: [] };
  const path = prefix + '/profile';
  const save = values => app.call(path, { headers, method: 'PUT', body: { ...profile, expectedRevision: 0, matching: values } });
  for (const fields of [{ disruption: undefined }, { disruption: ['stax', 'stax'] }, { combo: 'primary' },
    { disruption: ['custom'] }, { earliest: 8 }, { earliest: -1 }, { earliest: 0.5 }, { combo: undefined },
    { list: ['card'] }, { power: 7 }, { skill: 99 }, { deckId: 'private' }]) {
    assert.equal((await save({ ...matching, ...fields })).status, 400);
  }
  assert.deepEqual(ok(await save(matching)).data.profile.matching, matching);
  await f.store.update(nearbyProfilePath(f.accounts.viewer), value => {
    const raw = structuredClone(value);
    delete raw.matching.disruption;
    return raw;
  });
  assert.deepEqual(ok(await app.call(path, { headers })).data.profile.matching, matching);
  assert.equal(ok(await save(matching)).data.profile.revision, 1);
});

const matchingHeaders = { 'x-nearby-matching': '1' };
const detailHeaders = { ...matchingHeaders, 'x-community-deck-details': '1' };
const rosterHeaders = { ...detailHeaders, 'x-community-deck-roster': '1' };
const general = { bracket: 3, pace: 8, consistency: 'medium' };
const extended = { ...general, earliest: 5, combo: 'incidental', disruption: [] };
const roster = [{ ...extended, commander: 'Dr. Madison Li' },
  { ...extended, bracket: 4, disruption: ['stax', 'control'], commander: 'Veyran, Voice of Duality' }];

test('deck roster is opt-in, ordered, survives RTDB array omission and interest, and exports and erases offline', async t => {
  const f = await fixture(t), app = await f.open(), path = prefix + '/profile';
  const matching = { ...extended, roster };
  const save = (subject, summary, headers = rosterHeaders, expectedRevision = 0, discoverable = true) =>
    app.call(path, { method: 'PUT', subject, headers, body: { ...profile, discoverable, expectedRevision, matching: summary } });
  const read = async (subject, headers) => ok(await app.call(prefix + '/browse', { method: 'POST', subject, headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data.players[0];
  const own = async headers => ok(await app.call(path, { subject: 'player', headers })).data.profile;
  assert.equal((await save('player', matching, detailHeaders)).status, 400);
  assert.equal((await save('player', matching, { ...matchingHeaders, 'x-community-deck-roster': '1' })).status, 400);
  assert.equal((await save('player', matching, { ...rosterHeaders, 'x-community-deck-roster': 'true' })).status, 400);
  assert.deepEqual(ok(await save('player', matching)).data.profile.matching, matching);
  assert.deepEqual(ok(await save('viewer', { ...general, roster })).data.profile.matching, { ...general, roster });
  const location = nearbyProfilePath(f.accounts.player);
  await f.store.update(location, value => {
    const raw = structuredClone(value);
    delete raw.matching.disruption;
    delete raw.matching.roster[0].disruption;
    return raw;
  });
  assert.equal(ok(await save('player', matching)).data.profile.revision, 1);
  for (const [headers, expected] of [[matchingHeaders, general], [detailHeaders, extended], [rosterHeaders, matching]]) {
    assert.deepEqual((await own(headers)).matching, expected);
    assert.deepEqual((await read('viewer', headers)).matching, expected);
  }
  for (const subject of ['viewer', 'player']) {
    const { choice, listingId, publicationRevision } = await read(subject, rosterHeaders);
    ok(await app.call(prefix + '/interest', { method: 'POST', subject, headers: matchingHeaders, body: {
      revision: choice.revision, choiceVersion: choice.choiceVersion, interested: true,
      target: { kind: 'player', areaId: profile.areaId, listingId, publicationRevision },
    } }));
  }
  assert.equal((await read('viewer', rosterHeaders)).choice.state, 'matched');
  assert.deepEqual((await own(rosterHeaders)).matching, matching);
  assert.equal((await save('player', extended, detailHeaders, 1)).status, 409);
  const off = await f.open({ nearbyTestManifest: undefined });
  const exported = ok(await off.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  const nearby = captureAccountExportManifest(exported, f.accounts.player).export.preferences.nearby;
  assert.deepEqual(nearby.matching, matching);
  assert.equal(nearby.interests.length, 1);
  const hidden = ok(await save('player', extended, detailHeaders, 1, false)).data.profile;
  assert.deepEqual(hidden.matching, extended);
  assert.equal(hidden.discoverable, false);
  assert.deepEqual(ok(await save('player', extended, detailHeaders, 1, false)).data.profile, hidden);
  assert.equal(await read('viewer', rosterHeaders), undefined);
  assert.deepEqual((await own(rosterHeaders)).matching, matching);
  assert.equal((await save('player', extended, detailHeaders, 2)).status, 409);
  const deleted = await off.call('/api/account', { subject: 'player', method: 'DELETE', body: {
    deletionId: '32345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.player,
  } });
  assert.equal(deleted.status, 204, deleted.text);
  assert.deepEqual(await f.store.read(location), { state: 'closed' });
});

test('deck roster accepts only bounded, explicit commander summaries and remains off in cohort-only mode', async t => {
  const f = await fixture(t), app = await f.open();
  const save = (rows, expectedRevision = 0) => app.call(prefix + '/profile', { method: 'PUT', headers: rosterHeaders,
    body: { ...profile, expectedRevision, matching: { ...general, ...(rows ? { roster: rows } : {}) } } });
  const profiles = new NearbyProfiles({ store: f.store });
  const six = Array.from({ length: 6 }, (_, index) => ({ ...extended, commander: 'X'.repeat(79) + index }));
  for (const rows of [[], [...six, roster[0]], {}, [null], ...[
    { commander: '' }, { commander: ' X' }, { commander: 'https://example.org/list' }, { commander: 'example.com' },
    { commander: 'X'.repeat(81) }, { commander: 'A\nB' }, { commander: 'A\u200bB' }, { commander: undefined },
    { disruption: undefined }, { earliest: 9 }, { combo: 'always' }, { privateText: '1 Card' }, { deckId: 'identifier' },
    { power: 9 }, { skill: 7 }, { revision: 8 }, { list: [] }, { roster },
  ].map(fields => [{ ...roster[0], ...fields }])]) {
    await assert.rejects(profiles.save(f.accounts.viewer, { ...profile, expectedRevision: 0, matching: { ...general, roster: rows } },
      true, true, true), { status: 400 }, JSON.stringify(rows));
  }
  assert.deepEqual(ok(await save(six)).data.profile.matching.roster, six);
  const { createNearbyDiscovery } = await import('../src/community-nearby-service.js');
  const service = createNearbyDiscovery({ appEnv: 'staging', cohortOnly: true, manifest: f.manifest, accountHistory: f.history });
  assert.deepEqual((await service.get('viewer', f.accounts.viewer, true, true)).data.profile.matching, general);
  const submit = matching => service.save('player', f.accounts.player, { ...profile, matching, expectedRevision: 0 }, true, true, true);
  await assert.rejects(submit({ ...extended, roster }), { status: 400 });
  assert.deepEqual((await submit(extended)).data.profile.matching, extended);
  assert.deepEqual(ok(await save(undefined, 1)).data.profile.matching, general);
});

const skillHeaders = { ...rosterHeaders, 'x-community-player-skill': '1' };

test('self-declared player skill requires explicit negotiation and survives withdrawal and offline export', async t => {
  const f = await fixture(t), app = await f.open(), path = prefix + '/profile';
  const save = (matching, expectedRevision = 0, headers = skillHeaders, discoverable = true) =>
    app.call(path, { method: 'PUT', subject: 'player', headers, body: { ...profile, discoverable, expectedRevision, matching } });
  const read = async headers => ok(await app.call(prefix + '/browse', { method: 'POST', headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data.players[0];
  const own = async headers => ok(await app.call(path, { subject: 'player', headers })).data.profile;
  const publicDecks = { ...extended, roster }, declared = { ...publicDecks, skill: 5 };
  assert.equal((await save(declared, 0, rosterHeaders)).status, 400);
  assert.equal((await save(general, 0, { ...detailHeaders, 'x-community-player-skill': '1' })).status, 400);
  assert.equal((await save(general, 0, { ...rosterHeaders, 'x-community-player-skill': 'true' })).status, 400);
  assert.deepEqual(ok(await save(general)).data.profile.matching, general);
  assert.equal(Object.hasOwn((await read(skillHeaders)).matching, 'skill'), false);
  for (const [index, value] of [{ ...general, skill: 1 }, { ...extended, skill: 3 }, declared].entries()) {
    assert.deepEqual(ok(await save(value, index + 1)).data.profile.matching, value);
  }
  assert.equal(ok(await save(declared, 3)).data.profile.revision, 4);
  for (const [headers, expected] of [[matchingHeaders, general], [detailHeaders, extended], [rosterHeaders, publicDecks], [skillHeaders, declared]]) {
    assert.deepEqual((await own(headers)).matching, expected);
    assert.deepEqual((await read(headers)).matching, expected);
  }
  assert.equal((await save(publicDecks, 4, rosterHeaders)).status, 409);
  assert.equal((await save({ ...publicDecks, bracket: 4 }, 4, rosterHeaders, false)).status, 409);
  assert.deepEqual(ok(await save(publicDecks, 4, rosterHeaders, false)).data.profile.matching, publicDecks);
  assert.equal(await read(skillHeaders), undefined);
  assert.deepEqual((await own(skillHeaders)).matching, declared);
  const off = await f.open({ nearbyTestManifest: undefined });
  const exported = ok(await off.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  assert.deepEqual(captureAccountExportManifest(exported, f.accounts.player).export.preferences.nearby.matching, declared);
  assert.deepEqual(ok(await save(publicDecks, 5)).data.profile.matching, publicDecks);
  assert.deepEqual((await read(skillHeaders)).matching, publicDecks);
});

test('player skill rejects malformed storage and nested scores and stays outside cohort-only matching', async t => {
  const f = await fixture(t), owner = f.accounts.viewer;
  const profiles = new NearbyProfiles({ store: f.store });
  const submit = matching => profiles.save(owner, { ...profile, expectedRevision: 0, matching }, true, true, true, true);
  const invalid = [0, 6, -1, 2.5, '3', null, undefined, true, {}, []].map(skill => ({ ...general, skill }));
  invalid.push({ ...general, skill: 3, roster: [{ ...roster[0], skill: 1 }] }, { ...general, score: 3 });
  for (const value of invalid) await assert.rejects(submit(value), { code: 'NEARBY_INPUT' });
  const declared = { ...general, skill: 2 };
  await submit(declared);
  const { createNearbyDiscovery } = await import('../src/community-nearby-service.js');
  const service = createNearbyDiscovery({ appEnv: 'staging', cohortOnly: true, manifest: f.manifest, accountHistory: f.history });
  assert.deepEqual((await service.get('viewer', owner, true, true, true)).data.profile.matching, general);
  const browse = await service.browse('player', f.accounts.player, { areaId: profile.areaId,
    preferences: { deckExpectations: [], availability: [] } }, undefined, true, undefined, true, false, true, true);
  assert.deepEqual(browse.data.players[0].matching, general);
  await assert.rejects(service.save('player', f.accounts.player, { ...profile, expectedRevision: 0, matching: declared },
    true, true, true, true), { status: 400 });
  await assert.rejects(service.save('viewer', owner, { ...profile, expectedRevision: 1, matching: general },
    true, true, true, true), { status: 409 });
  const path = nearbyProfilePath(owner), canonical = await f.store.read(path);
  for (const matching of invalid) {
    await f.store.write(path, { ...canonical, matching });
    await assert.rejects(profiles.read(owner), { code: 'NEARBY_STORAGE' });
  }
  await profiles.close(owner);
  assert.deepEqual(await f.store.read(path), { state: 'closed' });
});

const playModeHeaders = { ...skillHeaders, 'x-community-play-mode': '1' };
test('play mode is voluntary, social pilot only, withdrawable by old clients and removable by current ones', async t => {
  const f = await fixture(t), path = prefix + '/profile';
  const app = await f.open({ communitySocialTestEnabled: true, podConversationEnabled: true, podFeedEnabled: true });
  const disabled = await f.open();
  const save = (matching, expectedRevision = 0, headers = playModeHeaders, discoverable = true, server = app) =>
    server.call(path, { method: 'PUT', subject: 'player', headers, body: { ...profile, discoverable, expectedRevision, matching } });
  const read = async (headers = playModeHeaders, server = app) => ok(await server.call(prefix + '/browse', { method: 'POST', headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data.players[0];
  const own = async (headers = playModeHeaders, server = app) => ok(await server.call(path, { subject: 'player', headers })).data.profile;
  const remote = { ...general, playMode: 'remote' }, previous = { ...extended, skill: 3, roster };
  const both = { ...previous, playMode: 'both' };
  assert.equal((await save(remote, 0, skillHeaders)).status, 400);
  assert.equal((await save(remote, 0, playModeHeaders, true, disabled)).status, 400);
  assert.equal((await save(general, 0, { ...rosterHeaders, 'x-community-play-mode': '1' })).status, 400);
  assert.equal((await save(general, 0, { ...skillHeaders, 'x-community-play-mode': 'true' })).status, 400);
  for (const [revision, matching] of [general, remote, { ...extended, playMode: 'in-person' }, both].entries()) {
    assert.deepEqual(ok(await save(matching, revision)).data.profile.matching, matching);
    assert.deepEqual((await own()).matching, matching);
    assert.deepEqual((await read()).matching, matching);
  }
  assert.equal(ok(await save(both, 3)).data.profile.revision, 4);
  for (const [headers, server] of [[skillHeaders, app], [playModeHeaders, disabled]]) {
    assert.deepEqual((await own(headers, server)).matching, previous);
    assert.deepEqual((await read(headers, server)).matching, previous);
    assert.equal((await save(previous, 4, headers, true, server)).status, 409);
  }
  assert.equal((await save({ ...previous, skill: 4 }, 4, skillHeaders, false)).status, 409);
  assert.deepEqual(ok(await save(previous, 4, skillHeaders, false)).data.profile.matching, previous);
  assert.equal(await read(), undefined);
  assert.deepEqual((await own()).matching, both);
  const exported = ok(await disabled.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  assert.deepEqual(captureAccountExportManifest(exported, f.accounts.player).export.preferences.nearby.matching, both);
  assert.deepEqual(ok(await save(previous, 5)).data.profile.matching, previous);
  assert.deepEqual((await read()).matching, previous);
});

test('play mode rejects location data, malformed storage and per-deck choices and remains absent on staging', async t => {
  const f = await fixture(t), owner = f.accounts.viewer;
  const profiles = new NearbyProfiles({ store: f.store });
  const submit = matching => profiles.save(owner, { ...profile, expectedRevision: 0, matching }, true, true, true, true, true);
  const mode = { ...general, playMode: 'in-person' };
  const invalid = ['online', 'in_person', 'both ', null, true, 1, ['remote'], { latitude: 10, longitude: 20 }].map(playMode => ({ ...general, playMode }));
  invalid.push({ ...mode, coordinates: [10, 20] }, { ...mode, roster: [{ ...roster[0], playMode: 'remote' }] });
  for (const value of invalid) await assert.rejects(submit(value), { code: 'NEARBY_INPUT' });
  await submit(mode);
  const { createNearbyDiscovery } = await import('../src/community-nearby-service.js');
  const service = createNearbyDiscovery({ appEnv: 'staging', cohortOnly: true, manifest: f.manifest, accountHistory: f.history });
  assert.deepEqual((await service.get('viewer', owner, true, true, true, true)).data.profile.matching, general);
  const browse = await service.browse('player', f.accounts.player, { areaId: profile.areaId,
    preferences: { deckExpectations: [], availability: [] } }, undefined, true, undefined, true, false, true, true, true);
  assert.deepEqual(browse.data.players[0].matching, general);
  await assert.rejects(service.save('player', f.accounts.player, { ...profile, expectedRevision: 0, matching: mode },
    true, true, true, true, true), { status: 400 });
  const path = nearbyProfilePath(owner), canonical = await f.store.read(path);
  for (const matching of invalid) {
    await f.store.write(path, { ...canonical, matching });
    await assert.rejects(profiles.read(owner), { code: 'NEARBY_STORAGE' });
  }
});

const levelHeaders = { ...playModeHeaders, 'x-community-disruption-level': '1' };
test('disruption levels need a current pilot client and survive RTDB, exact hides and owner export', async t => {
  const f = await fixture(t), path = prefix + '/profile';
  const app = await f.open({ communitySocialTestEnabled: true, podConversationEnabled: true, podFeedEnabled: true });
  const disabled = await f.open();
  const save = (matching, expectedRevision = 0, headers = levelHeaders, discoverable = true, server = app) =>
    server.call(path, { method: 'PUT', subject: 'player', headers, body: { ...profile, discoverable, expectedRevision, matching } });
  const read = async (headers = levelHeaders, server = app) => ok(await server.call(prefix + '/browse', { method: 'POST', headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data.players[0];
  const own = async (headers = levelHeaders, server = app) => ok(await server.call(path, { subject: 'player', headers })).data.profile;
  const previous = { ...extended, roster, skill: 2, playMode: 'both' };
  const declared = { ...previous, disruptionLevel: 'moderate', roster: [
    { ...roster[0], disruptionLevel: 'light' }, { ...roster[1], disruptionLevel: 'heavy' },
  ] };
  assert.equal((await save(declared, 0, playModeHeaders)).status, 400);
  assert.equal((await save(declared, 0, levelHeaders, true, disabled)).status, 400);
  assert.equal((await save(general, 0, { ...skillHeaders, 'x-community-disruption-level': '1' })).status, 400);
  assert.equal((await save(general, 0, { ...playModeHeaders, 'x-community-disruption-level': 'true' })).status, 400);
  assert.deepEqual(ok(await save(declared)).data.profile.matching, declared);
  await f.store.update(nearbyProfilePath(f.accounts.player), value => {
    const raw = structuredClone(value);
    delete raw.matching.disruption;
    delete raw.matching.roster[0].disruption;
    return raw;
  });
  assert.equal(ok(await save(declared)).data.profile.revision, 1);
  assert.deepEqual((await own()).matching, declared);
  assert.deepEqual((await read()).matching, declared);
  for (const [headers, server, expected] of [[playModeHeaders, app, previous], [levelHeaders, disabled, { ...extended, roster, skill: 2 }]]) {
    assert.deepEqual((await own(headers, server)).matching, expected);
    assert.deepEqual((await read(headers, server)).matching, expected);
    assert.equal((await save(expected, 1, headers, true, server)).status, 409);
  }
  assert.equal((await save({ ...previous, skill: 5 }, 1, playModeHeaders, false)).status, 409);
  assert.deepEqual(ok(await save(previous, 1, playModeHeaders, false)).data.profile.matching, previous);
  assert.equal(await read(), undefined);
  assert.deepEqual((await own()).matching, declared);
  const exported = ok(await disabled.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  assert.deepEqual(captureAccountExportManifest(exported, f.accounts.player).export.preferences.nearby.matching, declared);
  const nested = { ...general, roster: declared.roster };
  assert.deepEqual(ok(await save(nested, 2)).data.profile.matching, nested);
  assert.equal((await save({ ...general, roster }, 3, playModeHeaders)).status, 409);
  const only = { ...extended, disruptionLevel: 'light' };
  assert.deepEqual(ok(await save(only, 3)).data.profile.matching, only);
  assert.equal((await save(extended, 4, playModeHeaders)).status, 409);
  assert.deepEqual(ok(await save(extended, 4)).data.profile.matching, extended);
});

test('disruption levels reject incomplete details and malformed storage and are never projected on staging', async t => {
  const f = await fixture(t), owner = f.accounts.viewer;
  const profiles = new NearbyProfiles({ store: f.store });
  const submit = matching => profiles.save(owner, { ...profile, expectedRevision: 0, matching }, true, true, true, true, true, true);
  const declared = { ...extended, disruptionLevel: 'heavy' };
  await assert.rejects(profiles.save(owner, { ...profile, expectedRevision: 0, matching: declared },
    true, true, true, true, false, true), { code: 'NEARBY_INPUT' });
  const invalid = ['unknown', 'light ', 'Heavy', null, 1, false, ['heavy'], {}].flatMap(disruptionLevel =>
    [{ ...extended, disruptionLevel }, { ...general, roster: [{ ...roster[0], disruptionLevel }] }]);
  invalid.push({ ...general, disruptionLevel: 'light' });
  for (const value of invalid) await assert.rejects(submit(value), { code: 'NEARBY_INPUT' });
  await submit(declared);
  const { createNearbyDiscovery } = await import('../src/community-nearby-service.js');
  const service = createNearbyDiscovery({ appEnv: 'staging', cohortOnly: true, manifest: f.manifest, accountHistory: f.history });
  assert.deepEqual((await service.get('viewer', owner, true, true, true, true, true)).data.profile.matching, extended);
  const browse = await service.browse('player', f.accounts.player, { areaId: profile.areaId,
    preferences: { deckExpectations: [], availability: [] } }, undefined, true, undefined, true, false, true, true, true, true);
  assert.deepEqual(browse.data.players[0].matching, extended);
  await assert.rejects(service.save('player', f.accounts.player, { ...profile, expectedRevision: 0, matching: declared },
    true, true, true, true, true, true), { status: 400 });
  const path = nearbyProfilePath(owner), canonical = await f.store.read(path);
  for (const matching of invalid) {
    await f.store.write(path, { ...canonical, matching });
    await assert.rejects(profiles.read(owner), { code: 'NEARBY_STORAGE' });
  }
});

const traitHeaders = { ...levelHeaders, 'x-community-deck-traits': '1' };
test('playstyle requires deck traits, retains existing levels and allows an exact hide without losing unseen traits', async t => {
  const f = await fixture(t), path = prefix + '/profile';
  const app = await f.open({ communitySocialTestEnabled: true, podConversationEnabled: true, podFeedEnabled: true });
  const disabled = await f.open();
  const save = (matching, expectedRevision = 0, headers = traitHeaders, discoverable = true, server = app) =>
    server.call(path, { method: 'PUT', subject: 'player', headers, body: { ...profile, discoverable, expectedRevision, matching } });
  const read = async (headers = traitHeaders, server = app) => ok(await server.call(prefix + '/browse', { method: 'POST', headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data.players[0];
  const own = async (headers = traitHeaders, server = app) => ok(await server.call(path, { subject: 'player', headers })).data.profile;
  const prior = { ...extended, disruptionLevel: 'light', skill: 4, playMode: 'both',
    roster: [roster[0], { ...roster[1], disruptionLevel: 'moderate' }] };
  const declared = { ...prior, playstyle: 'aggro', roster: [
    { ...prior.roster[0], playstyle: 'midrange' }, { ...prior.roster[1], playstyle: 'aggro' },
  ] };
  assert.equal((await save(declared, 0, levelHeaders)).status, 400);
  assert.equal((await save(declared, 0, traitHeaders, true, disabled)).status, 400);
  assert.equal((await save(general, 0, { ...playModeHeaders, 'x-community-deck-traits': '1' })).status, 400);
  assert.equal((await save(general, 0, { ...levelHeaders, 'x-community-deck-traits': 'true' })).status, 400);
  assert.deepEqual(ok(await save(declared)).data.profile.matching, declared);
  await f.store.update(nearbyProfilePath(f.accounts.player), value => {
    const raw = structuredClone(value);
    delete raw.matching.disruption;
    delete raw.matching.roster[0].disruption;
    return raw;
  });
  assert.equal(ok(await save(declared)).data.profile.revision, 1);
  assert.deepEqual((await own()).matching, declared);
  assert.deepEqual((await read()).matching, declared);
  for (const [headers, server, expected] of [[levelHeaders, app, prior], [traitHeaders, disabled, { ...extended, roster, skill: 4 }]]) {
    assert.deepEqual((await own(headers, server)).matching, expected);
    assert.deepEqual((await read(headers, server)).matching, expected);
    assert.equal((await save(expected, 1, headers, true, server)).status, 409);
  }
  assert.equal((await save({ ...prior, disruptionLevel: 'heavy' }, 1, levelHeaders, false)).status, 409);
  assert.deepEqual(ok(await save(prior, 1, levelHeaders, false)).data.profile.matching, prior);
  assert.equal(await read(), undefined);
  assert.deepEqual((await own()).matching, declared);
  const exported = ok(await disabled.call('/api/account/export', { subject: 'player', headers: {
    accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
  } }));
  assert.deepEqual(captureAccountExportManifest(exported, f.accounts.player).export.preferences.nearby.matching, declared);
  const nested = { ...general, roster: [declared.roster[0]] };
  assert.deepEqual(ok(await save(nested, 2)).data.profile.matching, nested);
  assert.equal((await save({ ...general, roster: [roster[0]] }, 3, levelHeaders)).status, 409);
  const only = { ...extended, playstyle: 'midrange' };
  assert.deepEqual(ok(await save(only, 3)).data.profile.matching, only);
  assert.equal((await save(extended, 4, levelHeaders)).status, 409);
  assert.deepEqual(ok(await save(extended, 4)).data.profile.matching, extended);
});

test('playstyle rejects malformed or partial declarations and remains outside staging matching', async t => {
  const f = await fixture(t), owner = f.accounts.viewer;
  const profiles = new NearbyProfiles({ store: f.store });
  const submit = matching => profiles.save(owner, { ...profile, expectedRevision: 0, matching }, true, true, true, true, true, 'traits');
  const declared = { ...extended, playstyle: 'midrange' };
  const invalid = ['custom', 'aggro ', 'Aggro', null, 1, false, ['aggro'], {}].flatMap(playstyle =>
    [{ ...extended, playstyle }, { ...general, roster: [{ ...roster[0], playstyle }] }]);
  invalid.push({ ...general, playstyle: 'aggro' });
  for (const value of invalid) await assert.rejects(submit(value), { code: 'NEARBY_INPUT' });
  await submit(declared);
  const { createNearbyDiscovery } = await import('../src/community-nearby-service.js');
  const service = createNearbyDiscovery({ appEnv: 'staging', cohortOnly: true, manifest: f.manifest, accountHistory: f.history });
  assert.deepEqual((await service.get('viewer', owner, true, true, true, true, 'traits')).data.profile.matching, extended);
  const browse = await service.browse('player', f.accounts.player, { areaId: profile.areaId,
    preferences: { deckExpectations: [], availability: [] } }, undefined, true, undefined, true, false, true, true, true, 'traits');
  assert.deepEqual(browse.data.players[0].matching, extended);
  await assert.rejects(service.save('player', f.accounts.player, { ...profile, expectedRevision: 0, matching: declared },
    true, true, true, true, true, 'traits'), { status: 400 });
  const path = nearbyProfilePath(owner), canonical = await f.store.read(path);
  for (const matching of invalid) {
    await f.store.write(path, { ...canonical, matching });
    await assert.rejects(profiles.read(owner), { code: 'NEARBY_STORAGE' });
  }
});

test('temporary deck selection narrows only projected summaries and preserves matches across expiry', async t => {
  let now = 1000;
  const f = await fixture(t), app = await f.open({ communitySocialTestEnabled: true, podConversationEnabled: true, podFeedEnabled: true, now: () => now });
  const save = (subject, entries = roster, expectedRevision = 0) => app.call(prefix + '/profile', {
    method: 'PUT', subject, headers: rosterHeaders, body: { ...profile, expectedRevision, matching: { ...extended, roster: entries } },
  });
  const read = async (subject, headers = rosterHeaders) => ok(await app.call(prefix + '/browse', { method: 'POST', subject, headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data.players[0];
  const status = (revision, positions) => app.call('/api/community/social/set-availability', {
    method: 'POST', subject: 'player', body: { mode: 'ready', durationMinutes: 60, revision,
      deckWindow: { publicationRevision: 1, positions } },
  });
  ok(await save('player'));
  ok(await save('viewer'));
  for (const subject of ['viewer', 'player']) {
    const { choice, listingId, publicationRevision } = await read(subject);
    ok(await app.call(prefix + '/interest', { method: 'POST', subject, headers: matchingHeaders, body: {
      revision: choice.revision, choiceVersion: choice.choiceVersion, interested: true,
      target: { kind: 'player', areaId: profile.areaId, listingId, publicationRevision },
    } }));
  }
  const prior = await read('viewer');
  assert.equal(prior.choice.state, 'matched');
  const receipt = ok(await status(0, [1])).data;
  assert.deepEqual(receipt.deckWindow, { publicationRevision: 1, positions: [1] });
  const narrowed = await read('viewer');
  assert.deepEqual(narrowed, { ...prior, matching: { ...extended, roster: [roster[1]] } });
  assert.doesNotMatch(JSON.stringify(narrowed), /Madison|deckWindow|positions|expiresAt/);
  assert.deepEqual((await read('viewer', detailHeaders)).matching, extended);
  assert.deepEqual((await read('viewer', matchingHeaders)).matching, general);
  const owner = ok(await app.call(prefix + '/profile', { subject: 'player', headers: rosterHeaders })).data.profile;
  assert.deepEqual(owner.matching.roster, roster);
  assert.equal(owner.revision, 1);
  now = receipt.expiresAt;
  assert.deepEqual(await read('viewer'), prior);
  ok(await status(1, [0]));
  assert.deepEqual((await read('viewer')).matching.roster, [roster[0]]);
  const reversed = [...roster].reverse();
  ok(await save('player', reversed, 1));
  assert.deepEqual((await read('viewer')).matching.roster, reversed);
  assert.equal((await status(2, [0])).status, 409);
});

test('only the scoped synthetic trial exposes opted-in decks and a pause still honors Unavailable', async t => {
  const f = await fixture(t), podId = 'pod_example';
  const domain = new Competitions({ store: f.store, podContentEraser: f.registry, podOwnershipEnabled: true });
  const opts = { appEnv: 'staging', competitions: domain, competitionEraser: domain,
    podConversationEnabled: true, podFeedEnabled: true,
    nearbyStagingCohort: { ...f.manifest, areas: [profile.areaId], pods: [podId], plans: [{ podId, planId: 'plan_' + 'c'.repeat(64) }] } };
  const active = await f.open({ ...opts, communitySocialRehearsal: 'on' });
  const paused = await f.open({ ...opts, communitySocialRehearsal: 'privacy' });
  const headers = { ...traitHeaders, 'x-community-availability': '1' };
  const matching = { ...extended, skill: 2, playMode: 'both', playstyle: 'aggro', roster };
  const publish = server => server.call(prefix + '/profile', { method: 'PUT', subject: 'player',
    headers, body: { ...profile, expectedRevision: 0, matching } });
  const browse = (server, subject = 'viewer') => server.call(prefix + '/browse', { method: 'POST', subject,
    headers, body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } });
  const players = async server => ok(await browse(server)).data.players;
  const status = (mode, revision) => active.call('/api/community/social/set-availability', { subject: 'player',
    method: 'POST', body: { mode, durationMinutes: 60, revision } });
  assert.equal((await publish(paused)).status, 400);
  assert.deepEqual(ok(await publish(active)).data.profile.matching, matching);
  assert.equal((await browse(active, 'unlisted')).status, 403);
  assert.deepEqual((await players(active))[0].matching, matching);
  assert.equal((await status('ready', 0)).status, 200);
  assert.equal((await players(active))[0].availabilityMode, 'ready');
  const [limited] = await players(paused);
  assert.deepEqual(limited.matching, extended);
  assert.equal(limited.availabilityMode, undefined);
  assert.equal((await status('unavailable', 1)).status, 200);
  assert.deepEqual(await players(paused), []);
});

test('Nearby owner revision is matching-only, absent by default and follows a separate worker through withdrawal', async t => {
  const f = await fixture(t), app = await f.open();
  const remote = new MemoryAccountHistoryStore();
  remote.values = f.store.values;
  const writer = await f.open({ accountHistory: new AccountHistory({ store: remote }) });
  const body = { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } };
  const header = 'x-nearby-owner-revision', requested = { ...matchingHeaders, [header]: '1' };
  const browse = headers => app.call(prefix + '/browse', { method: 'POST', headers, body });
  for (const headers of [{ [header]: '1' }, { ...matchingHeaders, [header]: '0' }, { ...requested, [header]: '1, 1' }]) {
    const result = await browse(headers);
    assert.equal(result.status, 400);
    assert.equal(result.data.error.code, 'NEARBY_INPUT');
  }
  const path = nearbyProfilePath(f.accounts.viewer), read = f.store.read.bind(f.store);
  let ownReads = 0;
  f.store.read = key => { if (key === path) ownReads++; return read(key); };
  assert.deepEqual(ok(await browse(matchingHeaders)).data, { players: [] });
  assert.equal(ownReads, 0);
  assert.deepEqual(ok(await browse(requested)).data, { players: [], ownRevision: 0 });
  assert.equal(ownReads, 1);
  const save = async (expectedRevision, discoverable, cards) => ok(await writer.call(prefix + '/profile', {
    method: 'PUT', headers: rosterHeaders, body: { ...profile, expectedRevision, discoverable, matching: { ...general, roster: cards } },
  })).data.profile.revision;
  assert.equal(await save(0, true, roster), 1);
  assert.deepEqual(ok(await browse(requested)).data, { players: [], ownRevision: 1 });
  const changed = [...roster].reverse();
  assert.equal(await save(1, true, changed), 2);
  assert.equal(await save(1, true, changed), 2);
  assert.deepEqual(ok(await browse(requested)).data, { players: [], ownRevision: 2 });
  assert.equal(await save(2, false, changed), 3);
  const before = structuredClone(f.store.values);
  assert.deepEqual(ok(await browse({ ...requested, 'x-nearby-browse-limit': '1' })).data,
    { players: [], hasMore: false, ownRevision: 3 });
  assert.deepEqual(ok(await browse(matchingHeaders)).data, { players: [] });
  assert.deepEqual(f.store.values, before);
  await new NearbyProfiles({ store: remote }).close(f.accounts.viewer);
  assert.equal((await browse(requested)).status, 409);
});

test('Nearby owner revision shares the matching read and never projects private choices or changes on interest', async t => {
  const f = await fixture(t), app = await f.open();
  for (const subject of ['viewer', 'player']) ok(await app.call(prefix + '/profile', { method: 'PUT', subject,
    headers: matchingHeaders, body: { ...profile, expectedRevision: 0, matching: general } }));
  const body = { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } };
  const path = nearbyProfilePath(f.accounts.viewer), read = f.store.read.bind(f.store);
  let ownReads = 0;
  f.store.read = key => { if (key === path) ownReads++; return read(key); };
  const inspect = async () => {
    ownReads = 0;
    const legacy = ok(await app.call(prefix + '/browse', { method: 'POST', headers: matchingHeaders, body })).data;
    assert.equal(ownReads, 1);
    const response = ok(await app.call(prefix + '/browse', { method: 'POST', body,
      headers: { ...matchingHeaders, 'x-nearby-owner-revision': '1' } })).data;
    assert.equal(ownReads, 2);
    assert.deepEqual(response, { ...legacy, ownRevision: 1 });
    assert.equal(Object.hasOwn(response.players[0], 'ownRevision'), false);
    return response.players[0];
  };
  const { listingId, publicationRevision, choice } = await inspect();
  ok(await app.call(prefix + '/interest', { method: 'POST', headers: matchingHeaders, body: {
    revision: choice.revision, choiceVersion: choice.choiceVersion, interested: true,
    target: { kind: 'player', areaId: profile.areaId, listingId, publicationRevision },
  } }));
  assert.equal((await inspect()).choice.state, 'interested');
});

test('Nearby owner revision retires a concurrent local edit during candidate reads', async t => {
  const f = await fixture(t), app = await f.open(), profiles = new NearbyProfiles({ store: f.store });
  for (const subject of ['viewer', 'player']) await profiles.save(f.accounts[subject], { ...profile, expectedRevision: 0, matching: general });
  const read = f.store.read.bind(f.store);
  let edited = false;
  f.store.read = async key => {
    if (!edited && key === nearbyProfilePath(f.accounts.player)) {
      edited = true;
      await profiles.save(f.accounts.viewer, { ...profile, discoverable: false, expectedRevision: 1, matching: general });
    }
    return read(key);
  };
  const result = await app.call(prefix + '/browse', { method: 'POST',
    headers: { ...matchingHeaders, 'x-nearby-owner-revision': '1' },
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } });
  assert.equal(edited, true);
  assert.equal(result.status, 409);
  assert.doesNotMatch(result.text, /ownRevision|players/);
});

test('paused Nearby matching preserves the legacy storage shape on publish, edit and withdrawal', async t => {
  const f = await fixture(t), app = await f.open({ podPolicyWritesEnabled: false });
  const path = prefix + '/profile', location = nearbyProfilePath(f.accounts.viewer);
  const headers = { ...matchingHeaders, 'x-community-deck-details': '1' };
  let revision = 0, listingId;
  for (const desired of [profile, { ...profile, introduction: 'Hello!' }, { ...profile, discoverable: false }]) {
    const input = { method: 'PUT', body: { ...desired, expectedRevision: revision }, headers: revision ? headers : {} };
    const result = ok(await app.call(path, input)).data.profile;
    listingId ??= result.listingId;
    revision++;
    assert.deepEqual(result, { ...desired, revision, listingId });
    assert.deepEqual(ok(await app.call(path, input)).data.profile, result);
    assert.deepEqual(ok(await app.call(path)).data.profile, result);
    assert.deepEqual(await f.store.read(location), { schemaVersion: 1, state: 'active', ...result,
      browseAreaId: desired.discoverable ? desired.areaId : null });
  }
  const before = structuredClone(f.store.values);
  for (const extra of [{ matching: general }, { choiceVersion: 1 }, { interests: [] }])
    assert.equal((await app.call(path, { method: 'PUT', headers, body: { ...profile, expectedRevision: revision, ...extra } })).status, 400);
  assert.deepEqual(f.store.values, before);
});

test('paused Nearby matching rejects a real choice and withholds matching-only cards and private fields', async t => {
  const f = await fixture(t), active = await f.open(), paused = await f.open({ podPolicyWritesEnabled: false });
  const path = prefix + '/profile', headers = { ...matchingHeaders, 'x-nearby-owner-revision': '1' };
  for (const subject of ['viewer', 'player']) ok(await active.call(path, { method: 'PUT', subject, headers,
    body: { ...profile, expectedRevision: 0, matching: general } }));
  const browse = async app => ok(await app.call(prefix + '/browse', { method: 'POST', headers,
    body: { areaId: profile.areaId, preferences: { deckExpectations: [], availability: [] } } })).data;
  const { listingId, publicationRevision, choice } = (await browse(active)).players[0];
  const before = structuredClone(f.store.values);
  const input = { method: 'POST', headers, body: {
    revision: choice.revision, choiceVersion: choice.choiceVersion, interested: true,
    target: { kind: 'player', areaId: profile.areaId, listingId, publicationRevision },
  } };
  assert.equal((await paused.call(prefix + '/interest', input)).status, 404);
  assert.equal((await paused.call(path, { headers })).status, 409);
  assert.equal((await paused.call(path, { headers, method: 'PUT', body: { ...profile, expectedRevision: 1 } })).status, 409);
  const legacy = await browse(paused);
  assert.equal(legacy.players[0].listingId, listingId);
  for (const key of ['matching', 'choice', 'direct', 'friendship']) assert.equal(Object.hasOwn(legacy.players[0], key), false);
  assert.equal(Object.hasOwn(legacy, 'ownRevision'), false);
  assert.deepEqual(f.store.values, before);
  ok(await active.call(prefix + '/interest', input));
  assert.equal((await browse(active)).players[0].choice.state, 'interested');
  ok(await active.call(path, { method: 'PUT', subject: 'player', headers,
    body: { ...profile, acceptChallenges: false, expectedRevision: 1, matching: general } }));
  assert.deepEqual((await browse(paused)).players, []);
});
