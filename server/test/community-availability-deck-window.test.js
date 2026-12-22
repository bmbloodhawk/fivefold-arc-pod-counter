import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { CommunityAvailability } from '../src/community-availability.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';

const invalid = { status: 400 }, conflict = { status: 409 };
const deckWindow = { publicationRevision: 1, positions: [0, 2] };

async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const owner = await accountHistory.ensureAccount('owner'), peer = await accountHistory.ensureAccount('peer');
  const areaId = 'fixture-salem', accounts = [{ providerSubject: 'owner', accountId: owner }, { providerSubject: 'peer', accountId: peer }];
  let now = 1000;
  const discovery = createNearbyDiscovery({ appEnv: 'test', manifest: { accounts, areas: [areaId] }, accountHistory });
  const service = new CommunityAvailability(store, discovery, () => now);
  async function publish(expectedRevision, discoverable = true, withRoster = true) {
    const general = { bracket: 0, pace: 0, consistency: 'unknown' };
    const roster = ['First', 'Second', 'Third'].map(commander => ({
      commander, ...general, earliest: 0, disruption: [], combo: 'unknown',
    }));
    return discovery.save('owner', owner, { expectedRevision, discoverable, acceptChallenges: false, areaId,
      displayName: 'Owner', introduction: 'Update ' + expectedRevision, deckExpectations: [], availability: [],
      matching: { ...general, ...(withRoster ? { roster } : {}) } }, true, true, true);
  }
  await publish(0);
  const read = async (body = { deckWindow: true }) => (await service.availability('owner', owner, body)).data;
  const save = async (revision, extra = {}, name = 'owner', target = owner) =>
    (await service['set-availability'](name, target, { revision, mode: 'ready', durationMinutes: 60, ...extra })).data;
  return { store, service, discovery, owner, peer, publish, read, save, advance: delta => { now += delta; } };
}

test('temporary public deck choices use one guarded status read and retain legacy owner shape and original expiry', async () => {
  const f = await fixture();
  const listing = await f.discovery.profiles.read(f.owner, true);
  const original = await f.save(0, { deckWindow });
  const status = { mode: 'ready', revision: 1, expiresAt: 3601000, now: 1000 };
  assert.deepEqual(original, { ...status, deckWindow });
  original.deckWindow.positions.pop();
  assert.deepEqual(await f.read({}), status);
  assert.deepEqual(await f.read(), { ...status, deckWindow });
  assert.deepEqual(await f.discovery.profiles.read(f.owner, true), listing);
  const guards = [], read = f.store.read.bind(f.store), paths = [];
  f.store.read = key => { paths.push(key); return read(key); };
  assert.deepEqual(await f.service.status(f.owner, guards), { ...status, deckWindow });
  assert.equal(paths.length, 1);
  assert.match(paths[0], /personal-availability-v1/);
  assert.doesNotMatch(JSON.stringify(await read(paths[0])), /First|Second|Third|Owner|acct_|deckId|listingId/);
  f.advance(500);
  assert.deepEqual(await f.save(0, { deckWindow }), { ...status, deckWindow, now: 1500 });
  await assert.rejects(f.save(0, { deckWindow: { ...deckWindow, positions: [1] } }), conflict);
  await assert.rejects(f.save(0), conflict);
  f.advance(3599500);
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.deepEqual(await f.read(), { mode: 'normal', revision: 1, expiresAt: null, now: 3601000 });
  assert.deepEqual(await f.save(0, { deckWindow }), await f.read());
  assert.equal((await f.save(1, { mode: 'planning' })).mode, 'planning');
});

test('active deck selection must be explicitly changed or cleared and remains under owner export and erasure', async () => {
  const f = await fixture(), offline = new CommunityAvailability(f.store);
  await f.save(0, { deckWindow });
  const guards = [];
  assert.equal(await f.service.mode(f.owner, guards), 'ready');
  for (const mode of ['ready', 'planning', 'connections']) await assert.rejects(f.save(1, { mode }), conflict);
  const selection = { publicationRevision: 1, positions: [1] };
  await f.save(1, { mode: 'planning', deckWindow: selection });
  assert.ok(guards.map(finish => finish()).some(Boolean));
  assert.deepEqual(await offline.export(f.owner), {
    mode: 'planning', durationMinutes: 60, revision: 2, expiresAt: 3601000, deckWindow: selection,
  });
  assert.equal(await offline.export(f.peer), undefined);
  await f.save(2, { mode: 'connections', deckWindow: null });
  assert.equal((await f.read()).deckWindow, undefined);
  for (const [revision, mode, durationMinutes] of [[3, 'unavailable', 60], [5, 'normal', 0]]) {
    await f.save(revision, { mode: 'connections', deckWindow });
    await f.save(revision + 1, { mode, durationMinutes });
    assert.equal((await f.read()).deckWindow, undefined);
    assert.equal((await offline.export(f.owner)).deckWindow, undefined);
  }
  await f.save(7, { deckWindow });
  await offline.erase(f.owner);
  assert.equal(await offline.pending(f.owner), false);
  assert.equal(await offline.export(f.owner), undefined);
  await assert.rejects(f.save(8, { deckWindow }), conflict);
});

test('deck window accepts only exact current published owner positions and rejects malformed or unsafe fields', async () => {
  const f = await fixture();
  for (const patch of [{ deckId: 'private' }, { deckWindow: true }, { deckWindow: {} },
    { deckWindow, mode: 'normal', durationMinutes: 0 }, { deckWindow, mode: 'unavailable' },
    { deckWindow: { ...deckWindow, deckId: 'private' } },
    ...[0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1].map(publicationRevision => ({ deckWindow: { ...deckWindow, publicationRevision } })),
    ...[[], [0, 0], [2, 1], [-1], [6], ['0'], [0.5], [null], [, 1], '1'].map(positions => ({ deckWindow: { ...deckWindow, positions } }))]) {
    await assert.rejects(f.save(0, patch), invalid);
  }
  for (const body of [{ deckWindow: false }, { deckWindow: null }, { deckWindow: true, revision: 1 }]) {
    await assert.rejects(f.read(body), invalid);
  }
  await assert.rejects(f.save(0, { deckWindow }, 'peer', f.owner), conflict);
  await assert.rejects(f.save(0, { deckWindow }, 'peer', f.peer), conflict);
  await assert.rejects(f.save(0, { deckWindow: { ...deckWindow, positions: [3] } }), conflict);
  await f.publish(1, false);
  await assert.rejects(f.save(0, { deckWindow: { ...deckWindow, publicationRevision: 2 } }), conflict);
  await f.publish(2, true, false);
  await assert.rejects(f.save(0, { deckWindow: { ...deckWindow, publicationRevision: 3 } }), conflict);
  assert.equal((await f.read()).revision, 0);
});

test('changed roster defeats both lost acknowledgement replay and a conditional write retry', async () => {
  const f = await fixture();
  await f.save(0, { deckWindow });
  await f.publish(1);
  await assert.rejects(f.save(0, { deckWindow }), conflict);
  await assert.rejects(f.save(1, { deckWindow }), conflict);
  assert.equal((await f.read()).revision, 1);
  const update = f.store.update.bind(f.store);
  let attempts = 0;
  f.store.update = async (key, change, options) => {
    if (!key.includes('personal-availability-v1')) return update(key, change, options);
    const raw = await f.store.read(key);
    change(raw);
    await options.beforeWrite();
    attempts++;
    await f.publish(2);
    return update(key, change, { beforeWrite: async () => { attempts++; await options.beforeWrite(); } });
  };
  await assert.rejects(f.save(1, { deckWindow: { ...deckWindow, publicationRevision: 2 } }), conflict);
  assert.equal(attempts, 2);
  assert.equal((await f.read()).revision, 1);
});

test('opted-in owner never receives stale positions after replacement or hiding, but export retains the original record', async () => {
  for (const discoverable of [true, false]) {
    const f = await fixture();
    await f.save(0, { deckWindow });
    await f.publish(1, discoverable);
    assert.deepEqual(await f.read(), { mode: 'ready', expiresAt: 3601000, revision: 1, now: 1000 });
    assert.deepEqual((await f.service.export(f.owner)).deckWindow, deckWindow);
  }
});

test('owner read fails closed on roster storage failure or a concurrent publication change', async () => {
  const f = await fixture();
  await f.save(0, { deckWindow });
  const profiles = f.discovery.profiles, read = profiles.read.bind(profiles);
  profiles.read = async () => { throw new Error('offline'); };
  await assert.rejects(f.read(), /offline/);
  assert.equal((await f.read({})).mode, 'ready');
  profiles.read = async account => {
    const profile = await read(account);
    await f.publish(1);
    return profile;
  };
  await assert.rejects(f.read(), conflict);
});

test('legacy status edits can drop a verified stale deck window but cannot bypass an unreadable roster', async () => {
  for (const [visible, roster] of [[true, true], [true, false], [false, true]]) {
    const f = await fixture();
    await f.save(0, { deckWindow });
    await f.publish(1, visible, roster);
    const profiles = f.discovery.profiles, read = profiles.read.bind(profiles);
    profiles.read = async () => { throw new Error('offline'); };
    await assert.rejects(f.save(1, { mode: 'planning' }), /offline/);
    assert.deepEqual((await f.service.export(f.owner)).deckWindow, deckWindow);
    profiles.read = read;
    const saved = await f.save(1, { mode: 'planning' });
    assert.deepEqual(saved, { mode: 'planning', revision: 2, now: 1000, expiresAt: 3601000 });
    assert.deepEqual(await f.save(1, { mode: 'planning' }), saved);
    assert.equal((await f.service.export(f.owner)).deckWindow, undefined);
  }
});
