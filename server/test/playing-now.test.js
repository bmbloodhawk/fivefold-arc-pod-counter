import assert from 'node:assert/strict';
import test from 'node:test';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION, captureAccountExportManifest } from '../../client/account-export-contract.mjs';
import { AccountHistory } from '../src/account-history.js';
import { createRealtimeServer } from '../src/app.js';
import { Competitions } from '../src/competitions.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';

const base = '/api/community/playing-now';
const ttl = 2 * 60 * 60_000;
const firstIntent = { expectedRevision: 0, requestId: 'fixture_playing_start_001' };
const erasure = { state: 'closed' };
const pathFor = id => 'account-history/playing-now-v1/' + id + '.json';

async function fixture(t, options) {
  let time = 1000;
  const now = () => time;
  const db = await startCompetitionRestFixture(options);
  t.after(() => db.close());
  const store = new FirebasePlaytestLedger({
    databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture',
    fetchImpl: (url, init) => { assert.equal(new URL(url).origin, db.url); return fetch(url, init); },
  });
  store.accessToken = async () => 'local-fixture-only';
  const history = new AccountHistory({ store, now }), accounts = {};
  for (const name of ['owner', 'viewer', 'outsider']) accounts[name] = await history.ensureAccount('playing-now-' + name);
  const manifest = { accounts: ['owner', 'viewer'].map(name => ({ providerSubject: 'playing-now-' + name, accountId: accounts[name] })) };
  const registry = new PodGroupRegistry({ store, now });
  const competitions = new Competitions({ store, podContentEraser: registry, now });
  async function mount(options = {}) {
    const { enabled = true, ...overrides } = options;
    let verifications = 0;
    const app = createRealtimeServer({
      appEnv: 'test', now, autoRecoverRooms: false, durableRecoveryEnabled: false, ledger: new MemoryPlaytestLedger(),
      accountHistory: history, competitions, competitionEraser: competitions,
      podContentPrivacy: { registry, setups: new TrackerSetupStore({ store, authorize: () => false }) },
      accountVerifier: { verify: async subject => { verifications++; return { providerSubject: subject }; } },
      ...(enabled ? { playingNowTestManifest: manifest } : {}), ...overrides,
    });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); });
    async function call(path, { subject = 'owner', body, method, headers } = {}) {
      const response = await fetch('http://127.0.0.1:' + app.server.address().port + path, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          authorization: 'Bearer playing-now-' + subject, 'x-account-target': accounts[subject],
          ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const raw = await response.text();
      return { status: response.status, headers: response.headers, raw, data: raw ? JSON.parse(raw) : null };
    }
    return { call, verifications: () => verifications };
  }
  return { mount, db, history, store, accounts, manifest, now, setTime(value) { time = value; } };
}
function status(response, expected = 200) {
  assert.equal(response.status, expected, response.raw);
  return response.data?.data;
}
const start = async (app, body = firstIntent) => status(await app.call(base + '/declare', { body })).declaration;
const open = (app, point, options) => app.call(base + '/open', { subject: 'viewer', body: { id: point.id, revision: point.revision }, ...options });
const reference = ({ id, revision, expiresAt }) => ({ id, revision, expiresAt });
const writes = f => f.db.calls.filter(call => call.method === 'PUT').length;

test('only explicit declare creates one point, exact retry does not extend it, and an older reference never revives', async t => {
  const f = await fixture(t), app = await f.mount(), initialWrites = writes(f);
  assert.deepEqual((await app.call(base + '/capability')).data, { enabled: true, syntheticOnly: true });
  const initial = status(await app.call(base + '/state')).declaration;
  assert.match(initial.id, /^playing_now_[a-f0-9]{64}$/);
  assert.deepEqual(initial, { id: initial.id, revision: 0, active: false, declaredAt: null, expiresAt: null });
  assert.equal(writes(f), initialWrites);
  const first = await start(app);
  assert.deepEqual(first, { id: initial.id, revision: 1, active: true, declaredAt: f.now(), expiresAt: f.now() + ttl });
  const afterFirst = writes(f);
  const opened = await open(app, first);
  assert.equal(opened.headers.get('cache-control'), 'no-store');
  assert.equal(opened.data.targetAccountId, f.accounts.viewer);
  assert.deepEqual(status(opened), { declaration: reference(first) });
  assert.doesNotMatch(JSON.stringify(opened.data.data), /acct_|declaredAt|requestDigest|Table|Pod/);
  f.setTime(first.expiresAt - 1);
  assert.deepEqual(await start(app), first);
  status(await app.call(base + '/declare', { body: { expectedRevision: 0, requestId: 'fixture_stale_extend_001' } }), 409);
  assert.equal(writes(f), afterFirst);
  f.setTime(first.expiresAt);
  status(await open(app, first), 404);
  assert.deepEqual(await start(app), { ...first, active: false });
  status(await app.call(base + '/declare', { body: { ...firstIntent, expectedRevision: 1 } }), 409);
  const second = await start(app, { expectedRevision: 1, requestId: 'fixture_playing_start_002' });
  assert.deepEqual(second, { ...first, revision: 2, declaredAt: f.now(), expiresAt: f.now() + ttl });
  status(await open(app, first), 404);
  status(await app.call(base + '/declare', { body: firstIntent }), 409);
  const withdraw = { expectedRevision: 2, requestId: 'fixture_playing_withdraw_002' };
  const stopped = status(await app.call(base + '/withdraw', { body: withdraw })).declaration;
  assert.deepEqual(stopped, { ...second, revision: 3, active: false });
  const afterWithdraw = writes(f);
  assert.deepEqual(status(await app.call(base + '/withdraw', { body: withdraw })).declaration, stopped);
  status(await open(app, second), 404);
  assert.equal(writes(f), afterWithdraw);
});

test('disabled, non-test, invalid, and lookalike requests deny before verifier or storage', async t => {
  const f = await fixture(t);
  for (const options of [{ enabled: false }, { appEnv: 'staging' }, { playingNowTestManifest: { accounts: [] } }]) {
    const app = await f.mount(options), before = f.db.calls.length;
    status(await app.call(base + '/capability'), 404);
    status(await app.call(base + '/declare', { body: { invalid: true } }), 404);
    assert.equal(app.verifications(), 0);
    assert.equal(f.db.calls.length, before);
  }
  const app = await f.mount(), before = f.db.calls.length;
  status(await app.call(base + '/state?lookalike=true'), 404);
  status(await app.call(base + '/open', { body: {}, headers: { 'x-event-viewer-token': 'fixture' } }), 403);
  assert.equal(app.verifications(), 0);
  assert.equal(f.db.calls.length, before);
  status(await app.call(base + '/declare', { body: { ...firstIntent, expiresAt: 99_999 } }), 400);
  status(await app.call(base + '/state', { headers: { 'x-account-target': f.accounts.viewer } }), 409);
  status(await app.call(base + '/state', { subject: 'outsider' }), 403);
});

test('successful Playing Now actions expose the service clock separately from their exact payload', async t => {
  const f = await fixture(t), app = await f.mount();
  const read = await app.call(base + '/state');
  const observed = response => assert.equal(response.headers.get('x-playing-now-observed-at'), String(f.now()));
  const inactive = status(read).declaration;
  observed(read);
  assert.deepEqual(inactive, { id: inactive.id, revision: 0, active: false, declaredAt: null, expiresAt: null });
  f.setTime(7521);
  const declared = await app.call(base + '/declare', { body: firstIntent });
  observed(declared);
  const point = status(declared).declaration;
  assert.equal(point.expiresAt, f.now() + ttl);
  f.setTime(point.expiresAt - 1);
  const opened = await open(app, point);
  observed(opened);
  assert.deepEqual(status(opened), { declaration: reference(point) });
  f.setTime(point.expiresAt);
  const expired = await open(app, point);
  status(expired, 404);
  assert.equal(expired.headers.get('x-playing-now-observed-at'), null);
  const withdrawn = await app.call(base + '/withdraw', { body: { expectedRevision: 1, requestId: 'fixture_clock_withdraw' } });
  observed(withdrawn);
  assert.deepEqual(status(withdrawn).declaration, { ...point, revision: 2, active: false });
});

test('a lost declare acknowledgement replays the same server deadline after restart and expiry', async t => {
  const f = await fixture(t), app = await f.mount();
  const { declaration: initial } = status(await app.call(base + '/state'));
  assert.deepEqual(status(await app.call(base + '/withdraw', { body: { ...firstIntent, requestId: 'absent_playing_now_withdraw' } })).declaration, initial);
  assert.equal(await f.store.read(pathFor(initial.id)), null);
  const update = f.store.update.bind(f.store);
  let lose = true;
  f.store.update = async (path, change) => {
    const saved = await update(path, change);
    if (lose && path === pathFor(initial.id)) { lose = false; throw new Error('Fixture lost write acknowledgement'); }
    return saved;
  };
  const response = await app.call(base + '/declare', { body: firstIntent });
  status(response, 503);
  assert.equal(response.data.error.code, 'PLAYING_NOW_SAVE_UNKNOWN');
  const originalDeadline = f.now() + ttl;
  f.setTime(originalDeadline + 1);
  const restarted = await f.mount(), before = writes(f);
  const replay = await start(restarted);
  assert.deepEqual(replay, { id: initial.id, revision: 1, active: false, declaredAt: originalDeadline - ttl, expiresAt: originalDeadline });
  assert.equal(writes(f), before);
  status(await open(restarted, replay), 404);
});

const revocations = [
  [2, 'withdrawal'], [2, 'expiry'], [2, 'viewer block'], [2, 'owner block'],
  [3, 'viewer block'], [3, 'owner block'], [3, 'viewer closure'], [3, 'owner closure'],
  [4, 'withdrawal'], [4, 'renewal'], [4, 'viewer block'], [4, 'owner block'], [4, 'viewer closure'], [4, 'owner closure'],
];
for (const [observation, revocation] of revocations) {
  test(`held declaration observation ${observation} observes ${revocation}`, { timeout: 30_000 }, async t => {
    const f = await fixture(t), app = await f.mount(), point = await start(app);
    const entered = Promise.withResolvers(), released = Promise.withResolvers();
    const read = f.store.read.bind(f.store);
    let reads = 0;
    f.store.read = async path => {
      const captured = await read(path);
      if (path === pathFor(point.id) && ++reads === observation) {
        entered.resolve();
        await released.promise;
      }
      return captured;
    };
    const reading = open(app, point);
    let response;
    try {
      await Promise.race([entered.promise, reading.then(result => assert.fail('Missing point wait: ' + result.raw))]);
      if (revocation === 'withdrawal') {
        status(await app.call(base + '/withdraw', { body: { expectedRevision: 1, requestId: 'held_playing_withdraw' } }));
      } else if (revocation === 'renewal') {
        f.setTime(f.now() + 1);
        await start(app, { expectedRevision: 1, requestId: 'held_playing_renewal' });
      } else if (revocation === 'expiry') {
        f.setTime(point.expiresAt);
      } else if (revocation.endsWith('closure')) {
        const closing = revocation === 'viewer closure' ? 'viewer' : 'owner';
        await f.history.closeDeletionTarget(f.accounts[closing]);
      } else {
        const blockedBy = revocation === 'viewer block' ? 'viewer' : 'owner';
        const blocked = blockedBy === 'viewer' ? 'owner' : 'viewer';
        await new MeetupInvitationBlocks(f.store).block(f.accounts[blockedBy], f.accounts[blocked], 'Fictional player');
      }
    } finally {
      released.resolve();
      response = await reading;
    }
    status(response, 404);
    assert.equal(response.headers.has('x-playing-now-observed-at'), false);
    assert.equal(response.raw.includes(point.id), false);
    status(await open(app, point), revocation === 'viewer closure' ? 409 : 404);
  });
}

for (const change of ['lost withdrawal response', 'lost block response', 'unrelated block', 'exact retry', 'owner state', 'stale block']) {
  test('Playing Now handles ' + change + ' during the final point response', { timeout: 30_000 }, async t => {
    const f = await fixture(t), app = await f.mount(), point = await start(app);
    const blocks = new MeetupInvitationBlocks(f.store);
    const read = f.store.read.bind(f.store), update = f.store.update.bind(f.store);
    const entered = Promise.withResolvers(), released = Promise.withResolvers();
    const own = change === 'owner state', blocking = change === 'stale block';
    let reads = 0;
    f.store.read = async path => {
      const result = await read(path);
      if (path === pathFor(point.id) && ++reads === (own || blocking ? 2 : 4)) {
        entered.resolve();
        await released.promise;
      }
      return result;
    };
    const pending = own ? app.call(base + '/state') : blocking
      ? app.call(base + '/block', { subject: 'viewer', body: { id: point.id, revision: point.revision } })
      : open(app, point);
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail('Missing final point wait'))]);
      if (change.startsWith('lost')) {
        f.store.update = async (...args) => {
          const result = await update(...args);
          if (args[0] === pathFor(point.id) || args[0].includes('/meetup-invitation-blocks/')) throw new Error('Lost response');
          return result;
        };
      }
      if (change === 'unrelated block') await blocks.block(f.accounts.owner, f.accounts.outsider, 'Another player');
      else if (change === 'exact retry') assert.deepEqual(await start(app), point);
      else if (change === 'lost block response') await assert.rejects(blocks.block(f.accounts.owner, f.accounts.viewer, 'Viewer'), /Lost response/);
      else status(await app.call(base + '/withdraw', { body: { expectedRevision: 1, requestId: 'late_withdrawal' } }),
        change === 'lost withdrawal response' ? 503 : 200);
    } finally { released.resolve(); }
    const response = await pending;
    if (change === 'unrelated block' || change === 'exact retry') assert.deepEqual(status(response).declaration, reference(point));
    else {
      status(response, own ? 409 : 404);
      assert.equal(response.raw.includes(point.id), false);
      assert.equal(response.headers.has('x-playing-now-observed-at'), false);
      if (blocking) assert.deepEqual(await blocks.list(f.accounts.viewer), []);
    }
  });
}

for (const first of ['read', 'write']) for (const action of ['withdraw', 'block']) {
  test('Playing Now denies stale ' + action + ' while its acknowledgement waits · ' + first + ' first', { timeout: 30_000 }, async t => {
    const f = await fixture(t), app = await f.mount(), point = await start(app);
    const read = f.store.read.bind(f.store), update = f.store.update.bind(f.store);
    const prepared = Promise.withResolvers(), commit = Promise.withResolvers(), saved = Promise.withResolvers(), ack = Promise.withResolvers();
    const captured = Promise.withResolvers(), release = Promise.withResolvers();
    const target = action === 'withdraw' ? pathFor(point.id) : 'account-history/meetup-invitation-blocks/' + f.accounts.viewer + '.json';
    let observations = 0, held = false;
    f.store.read = async path => {
      const value = await read(path);
      if (path === pathFor(point.id) && ++observations === 4) { captured.resolve(); await release.promise; }
      return value;
    };
    f.store.update = async (path, change, options) => {
      if (path !== target || held) return update(path, change, options);
      held = true;
      const result = await update(path, change, { beforeWrite: async () => {
        await options?.beforeWrite?.(); prepared.resolve(); await commit.promise;
      } });
      saved.resolve(); await ack.promise;
      return result;
    };
    const write = () => app.call(base + '/' + action, action === 'withdraw'
      ? { body: { expectedRevision: 1, requestId: 'held_ack_withdrawal' } }
      : { subject: 'viewer', body: { id: point.id, revision: point.revision } });
    let reading, writing;
    try {
      // The block action has point reads of its own. Count only the link open.
      if (first === 'write') { writing = write(); await prepared.promise; observations = 0; }
      reading = open(app, point);
      await Promise.race([captured.promise, reading.then(() => assert.fail('Missing link wait'))]);
      if (first === 'read') { writing = write(); await prepared.promise; }
      commit.resolve(); await saved.promise;
      status(await write());
      release.resolve();
      status(await reading, 404);
    } finally { commit.resolve(); ack.resolve(); release.resolve(); }
    status(await writing);
  });
}

for (const [lastWait, observation] of [['viewer authority', 2], ['point', 3], ['viewer authority', 3], ['point', 4]]) {
  test(`open rechecks ${lastWait === 'point' ? 'expiry' : 'visibility'} after ${lastWait} wait at observation ${observation}`, { timeout: 30_000 }, async t => {
    const f = await fixture(t), app = await f.mount(), point = await start(app);
    const entered = Promise.withResolvers(), released = Promise.withResolvers();
    const read = f.store.read.bind(f.store), available = f.history.isAccountAvailable.bind(f.history);
    let reads = 0, held = false;
    f.store.read = async path => {
      const captured = await read(path);
      if (path === pathFor(point.id) && ++reads === observation && lastWait === 'point') {
        entered.resolve();
        await released.promise;
      }
      return captured;
    };
    f.history.isAccountAvailable = async owner => {
      const current = await available(owner);
      if (lastWait === 'viewer authority' && !held && owner === f.accounts.viewer && reads === observation) {
        held = true;
        entered.resolve();
        await released.promise;
      }
      return current;
    };
    const reading = open(app, point);
    let response;
    try {
      await Promise.race([entered.promise, reading.then(result => assert.fail('Missing trailing wait: ' + result.raw))]);
      if (lastWait === 'point') f.setTime(point.expiresAt);
      else status(await app.call(base + '/withdraw', { body: { expectedRevision: 1, requestId: 'trailing_playing_withdraw' } }));
    } finally {
      released.resolve();
      response = await reading;
    }
    status(response, 404);
  });
}

test('producer-off owned export carries the declaration and full account erasure closes it', async t => {
  const f = await fixture(t), app = await f.mount(), point = await start(app), off = await f.mount({ enabled: false });
  status(await open(off, point), 404);
  const exported = await off.call('/api/account/export', {
    headers: { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
      'x-pod-game-story-representation': '1', 'x-pod-report-representation': '1' },
  });
  status(exported);
  assert.deepEqual(captureAccountExportManifest(exported.data, f.accounts.owner).export.preferences.playingNow, point);
  const deletion = { deletionId: 'b25322e2-20a9-4db3-a60b-b48913e393a2', targetAccountId: f.accounts.owner };
  status(await off.call('/api/account', { method: 'DELETE', body: deletion }), 204);
  assert.deepEqual(await f.store.read(pathFor(point.id)), erasure);
  status(await open(app, point), 404);
});

test('producer-off account erasure wins a native held first declare CAS', { timeout: 30_000 }, async t => {
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  let armed = false;
  const f = await fixture(t, { beforeConditionalPut: async ({ path }) => {
    if (!armed || !path.startsWith('/account-history/playing-now-v1/')) return;
    armed = false;
    entered.resolve();
    await released.promise;
  } });
  const app = await f.mount(), off = await f.mount({ enabled: false });
  const { declaration } = status(await app.call(base + '/state'));
  armed = true;
  const declaring = app.call(base + '/declare', { body: firstIntent });
  let response;
  try {
    await Promise.race([entered.promise, declaring.then(result => assert.fail('Missing first CAS wait: ' + result.raw))]);
    status(await off.call('/api/account', { method: 'DELETE',
      body: { deletionId: 'b95322e2-20a9-4db3-a60b-b48913e393a2', targetAccountId: f.accounts.owner } }), 204);
  } finally {
    released.resolve();
    response = await declaring;
  }
  status(response, 409);
  assert.ok(f.db.conflicts > 0);
  assert.deepEqual(await f.store.read(pathFor(declaration.id)), erasure);
});

test('manual renewal starts a new two-hour window once and replaces the previous link', async t => {
  const f = await fixture(t), app = await f.mount(), first = await start(app);
  f.setTime(first.declaredAt + 60000);
  const intent = { expectedRevision: first.revision, requestId: 'fixture_manual_renewal' };
  const renewed = await start(app, intent);
  assert.equal(renewed.expiresAt, f.now() + ttl);
  assert.equal(renewed.revision, first.revision + 1);
  f.setTime(first.expiresAt);
  assert.deepEqual(await start(app, intent), renewed);
  status(await app.call(base + '/declare', { body: { ...intent, requestId: 'fixture_duplicate_renewal' } }), 409);
});

test('only a current Playing Now viewer can block the exact player, with quiet retry and account unblock', async t => {
  const f = await fixture(t), app = await f.mount(), first = await start(app), blocks = new MeetupInvitationBlocks(f.store);
  const block = (body, subject = 'viewer') => app.call(base + '/block', { subject, body });
  const link = { id: first.id, revision: first.revision };
  assert.equal(status(await open(app, first, { subject: 'owner' })).canBlock, false);
  status(await block(link, 'owner'), 404); status(await block(link, 'outsider'), 403);
  status(await block({ ...link, ownerId: f.accounts.owner }), 400);
  f.setTime(first.expiresAt);
  status(await block(link), 404);
  const renewed = await start(app, { expectedRevision: first.revision, requestId: 'block_current_renewal' });
  status(await block(link), 404);
  assert.deepEqual(await blocks.list(f.accounts.viewer), []);
  for (let i = 0; i < 2; i++) {
    const response = await block({ ...link, revision: renewed.revision });
    assert.deepEqual(status(response), { id: first.id, blocked: true });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.has('x-playing-now-observed-at'), false);
  }
  const entries = await blocks.list(f.accounts.viewer);
  assert.deepEqual(entries.map(row => row.label), ['Playing Now ' + first.id.slice(-8)]);
  status(await open(app, renewed), 404);
  assert.deepEqual(status(await app.call(base + '/state')).declaration, renewed);
  await blocks.unblock(f.accounts.viewer, entries[0].id);
  const visible = status(await open(app, renewed));
  assert.deepEqual(visible.declaration, reference(renewed));
  assert.equal(visible.blockVersion, 1);
  status(await block({ ...link, revision: renewed.revision }), 409);
  assert.deepEqual(await blocks.list(f.accounts.viewer), []);
  status(await block({ ...link, revision: renewed.revision, blockVersion: visible.blockVersion }));
});

test('removing an existing Nearby block also invalidates older public link actions', async t => {
  const f = await fixture(t), app = await f.mount(), point = await start(app);
  const blocks = new MeetupInvitationBlocks(f.store);
  const link = { id: point.id, revision: point.revision };
  assert.equal(status(await open(app, point)).blockVersion, undefined);
  await blocks.block(f.accounts.viewer, f.accounts.owner, 'Nearby peer');
  const [entry] = await blocks.list(f.accounts.viewer);
  await blocks.unblock(f.accounts.viewer, entry.id);
  await blocks.unblock(f.accounts.viewer, entry.id);
  status(await app.call(base + '/block', { subject: 'viewer', body: link }), 409);
  assert.equal(status(await open(app, point)).blockVersion, 1);
  assert.deepEqual(await blocks.list(f.accounts.viewer), []);
});
