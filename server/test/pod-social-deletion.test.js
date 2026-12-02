import assert from 'node:assert/strict';
import test from 'node:test';
import { Competitions, scopePath } from '../src/competitions.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const directoryPath = 'competitions/directory.json';
const pending = { status: 409, code: 'POD_DELETION_PENDING' };
const unavailable = error => error?.status === 503 && error.code === 'POD_DELETION_UNAVAILABLE'
  && !String(error.message).includes('PRIVATE');
const meetup = title => ({ title, startsAt: 1_900_000_000_000, timeZone: 'UTC',
  place: { kind: 'public-venue', label: 'Local shop' }, status: 'scheduled' });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

// Test-only detached storage with physical bounded pages for real registry work.
class MemoryStore extends MemoryAccountHistoryStore {
  async read(path) { return structuredClone(await super.read(path)); }
  async write(path, value) { return super.write(path, structuredClone(value)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    let entries;
    if (path.endsWith('/refs.json')) entries = Object.entries(this.values.get(path.slice(0, -10) + '.json')?.refs || {});
    else {
      const prefix = path.slice(0, -5) + '/';
      entries = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null)
        .map(([key, value]) => [key.slice(prefix.length, -5), value]);
    }
    const sign = direction === 'asc' ? 1 : -1;
    const rows = entries.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })),
      nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
async function fixture({ eraser, withEraser = true, ownership = false } = {}) {
  const store = new MemoryStore(); let sequence = 0;
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), point = new PodGroupStore({ store, now: () => 1000 });
  const config = { store, createId: () => `delete${++sequence}`, now: () => 1000, podOwnershipEnabled: ownership,
    ...(withEraser ? { podContentEraser: eraser || registry } : {}) };
  const domain = new Competitions(config);
  const pod = await domain.createPod('acct_owner', { name: 'Remove this Pod', displayName: 'Owner' });
  const invite = await domain.invite('acct_owner', 'pod', pod.id);
  const member = await domain.joinPod('acct_member', invite.token, { displayName: 'Member' });
  await store.update(directoryPath, current => { current.tables.deleted = { kind: 'pod', id: pod.id, roomCode: 'ABCDEF' }; return current; });
  const scope = (request = 'create_0001', kind = 'message', ownerId = 'acct_owner', podId = pod.id) => ({ podId, ownerId, createRequestId: request, kind });
  return { store, registry, point, config, domain, pod, member, scope,
    remove: (current = domain) => current.deletePod('acct_owner', pod.id, { confirmationName: pod.name }),
    save: async (target = scope(), content = { text: 'PRIVATE_MESSAGE' }) => { await registry.stage(target, content); return registry.publish(target, 1); } };
}
async function finish(f, domain = f.domain) {
  for (let step = 0; step < 300; step++) {
    try { return await f.remove(domain); }
    catch (error) { if (error.code !== pending.code) throw error; }
  }
  assert.fail('Test repair did not complete within its finite bound.');
}
function assertWitnesses(directory, before, podId) {
  assert.equal(directory.deletedScopes[podId], undefined);
  assert.deepEqual(directory.aliases, before.aliases);
  assert.deepEqual(directory.scopes, before.scopes);
  assert.deepEqual(directory.tables, before.tables);
}

test('pending social cleanup preserves canonical deletion and every directory repair witness', async () => {
  const calls = [], f = await fixture({ eraser: { erasePod: async (...args) => { calls.push(args); return { erased: false }; } } });
  const before = await f.domain.directory();
  await assert.rejects(f.remove(), pending);
  assert.deepEqual(calls, [[f.pod.id, { limit: 20 }]]);
  assert.equal((await f.store.read(scopePath('pod', f.pod.id))).deleted, true);
  assertWitnesses(await f.domain.directory(), before, f.pod.id);
});

test('canonical deletion resumes real message and meetup cleanup before retiring directory references', async () => {
  const f = await fixture(), message = f.scope(), plan = f.scope('meetup_0001', 'meetup', 'acct_member');
  await f.save(message); await f.save(plan, meetup('PRIVATE_MEETUP'));
  assert.deepEqual(await finish(f), { deleted: true });
  assert.equal(await f.point.readPublished(message), null);
  assert.equal(await f.point.readPublished(plan), null);
  const directory = await f.domain.directory();
  assert.equal(directory.deletedScopes[f.pod.id], true);
  assert.equal(Object.keys(directory.aliases).some(key => key.startsWith(f.pod.id + '_')), false);
  assert.equal(directory.tables.deleted, undefined);
});

test('one finite batch per fresh-instance repair drains multiple buckets and preserves another Pod and its author', async () => {
  const f = await fixture(), targets = [];
  for (let index = 0; index < 25; index++) {
    const kind = index % 2 ? 'meetup' : 'message';
    const target = f.scope(`batch_${String(index).padStart(4, '0')}`, kind, index % 3 ? 'acct_owner' : 'acct_member');
    await f.save(target, kind === 'meetup' ? meetup(`Meetup ${index}`) : { text: `Message ${index}` }); targets.push(target);
  }
  const other = await f.domain.createPod('acct_owner', { name: 'Retain this Pod', displayName: 'Owner' });
  const retained = f.scope('retained_0001', 'message', 'acct_owner', other.id); await f.save(retained, { text: 'Retained' });
  const calls = [], before = await f.domain.directory();
  const config = { ...f.config, podContentEraser: { erasePod: async (...args) => {
    calls.push(args); return new PodGroupRegistry({ store: f.store }).erasePod(...args);
  } } };
  assert.ok([...f.store.values.keys()].filter(path => path.includes(`/${f.pod.id}/buckets/`)).length > 1);
  let completed = false, repairs = 0;
  for (; repairs < 80; repairs++) {
    const previous = calls.length, fresh = new Competitions(config);
    try { assert.deepEqual(await f.remove(fresh), { deleted: true }); completed = true; }
    catch (error) { assert.equal(error.code, pending.code); assertWitnesses(await fresh.directory(), before, f.pod.id); }
    assert.equal(calls.length - previous, 1); if (completed) break;
  }
  assert.equal(completed, true); assert.ok(repairs > 0);
  assert.ok(calls.every(([id, options]) => id === f.pod.id && JSON.stringify(options) === '{"limit":20}'));
  for (const target of targets) assert.equal(await f.point.readPublished(target), null);
  assert.equal((await f.point.readPublished(retained)).content.text, 'Retained');
  assert.equal((await f.domain.getPod('acct_owner', other.id)).id, other.id);
  await f.save(f.scope('fresh_0001', 'message', 'acct_owner', other.id), { text: 'Author remains open' });
});

test('a lost real erasure ACK retains directory witnesses and fresh instances finish the same Pod', async () => {
  const f = await fixture(), target = f.scope(); await f.save(target);
  const before = await f.domain.directory(), update = f.store.update.bind(f.store); let lost = false;
  f.store.update = async (...args) => {
    const saved = await update(...args);
    if (!lost && args[0].includes('/entries/') && saved?.state === 'erased') { lost = true; throw new Error('PRIVATE_ERASE_ACK'); }
    return saved;
  };
  await assert.rejects(f.remove(), unavailable); assert.equal(lost, true);
  assertWitnesses(await f.domain.directory(), before, f.pod.id);
  const fresh = new Competitions({ ...f.config, podContentEraser: new PodGroupRegistry({ store: f.store }) });
  await finish(f, fresh);
  assert.equal(await f.point.readPublished(target), null);
  assert.equal((await fresh.directory()).deletedScopes[f.pod.id], true);
});

test('only exact plain eraser acknowledgements can retire references and dependency errors stay private', async () => {
  const outcomes = [null, false, true, [], {}, { erased: 1 }, { erased: true, podId: 'pod_other' },
    { erased: false, extra: true }, Object.assign(new Date(0), { erased: true }),
    { failure: new Error('PRIVATE_ERASER') },
    { failure: Object.assign(new Error('PRIVATE_SPOOFED_PENDING'), pending) },
    { failure: false }, { failure: undefined }];
  for (const outcome of outcomes) {
    const f = await fixture({ eraser: { erasePod: async () => {
      if (outcome && Object.hasOwn(outcome, 'failure')) throw outcome.failure;
      return outcome;
    } } });
    const before = await f.domain.directory();
    await assert.rejects(f.remove(), unavailable);
    assertWitnesses(await f.domain.directory(), before, f.pod.id);
    assert.equal((await f.store.read(scopePath('pod', f.pod.id))).deleted, true);
  }
});

test('owner, current name, accepted games and unsupported storage deny deletion without calling the eraser', async () => {
  for (const denial of ['member', 'nonowner-admin', 'name', 'active-game', 'scope-store', 'identity-store']) {
    let calls = 0;
    const f = await fixture({ ownership: true, eraser: { erasePod: async () => { calls++; return { erased: true }; } } });
    let actor = 'acct_owner', expected = denial === 'name' ? 400 : denial === 'active-game' ? 409 : denial.endsWith('store') ? 501 : 403;
    if (denial === 'member') actor = 'acct_member';
    if (denial === 'nonowner-admin') {
      await f.domain.podMemberAction('acct_owner', f.pod.id, { action: 'admin', targetId: f.member.me, enabled: true }); actor = 'acct_member';
    }
    if (denial === 'active-game') await f.store.update(scopePath('pod', f.pod.id), scope => {
      scope.tables.active = { captures: { playing: { status: 'accepted' } } }; return scope;
    });
    if (denial === 'scope-store') f.domain.scopeStore = {};
    if (denial === 'identity-store') f.domain.identityStore = {};
    await assert.rejects(f.domain.deletePod(actor, f.pod.id, { confirmationName: denial === 'name' ? 'Old name' : f.pod.name }), error => error.status === expected);
    assert.equal(calls, 0); assert.equal((await f.store.read(scopePath('pod', f.pod.id))).deleted, undefined);
  }
});

test('leaving and removing a member do not invoke Pod erasure or remove authored records', async () => {
  let calls = 0; const f = await fixture({ eraser: { erasePod: async () => { calls++; return { erased: true }; } } });
  const target = f.scope('member_0001', 'message', 'acct_member'); await f.save(target);
  await f.domain.podMemberAction('acct_member', f.pod.id, { action: 'leave' });
  assert.equal((await f.point.readPublished(target)).content.text, 'PRIVATE_MESSAGE');
  const invite = await f.domain.invite('acct_owner', 'pod', f.pod.id);
  await f.domain.joinPod('acct_member', invite.token, { displayName: 'Member' });
  await f.domain.podMemberAction('acct_owner', f.pod.id, { action: 'remove', targetId: f.member.me });
  assert.equal(calls, 0); assert.equal((await f.point.readPublished(target)).content.text, 'PRIVATE_MESSAGE');
});

test('missing, live, malformed and wrong-target tombstone readbacks cannot trigger content erasure', async () => {
  for (const mode of ['missing', 'live', 'wrong-id', 'wrong-kind', 'extra', 'invalid-time']) {
    let calls = 0; const f = await fixture({ eraser: { erasePod: async () => { calls++; return { erased: true }; } } });
    const before = await f.domain.directory(), path = scopePath('pod', f.pod.id), live = await f.store.read(path);
    const read = f.store.read.bind(f.store); let markerWritten = false;
    const update = f.store.update.bind(f.store);
    f.store.update = async (...args) => { const saved = await update(...args); if (args[0] === path && saved?.deleted) markerWritten = true; return saved; };
    f.store.read = async key => {
      const value = await read(key);
      if (key !== path || !markerWritten) return value;
      if (mode === 'missing') return null;
      if (mode === 'live') return live;
      if (mode === 'wrong-id') return { ...value, id: 'pod_other' };
      if (mode === 'wrong-kind') return { ...value, kind: 'tournament' };
      if (mode === 'extra') return { ...value, private: 'PRIVATE_MARKER' };
      return { ...value, deletedAt: -1 };
    };
    await assert.rejects(f.remove(), unavailable);
    assert.equal(calls, 0); assertWitnesses(await f.domain.directory(), before, f.pod.id);
  }
});

test('a plausible tombstone update ACK cannot authorize cleanup when the actual Pod stays live', async () => {
  let calls = 0; const f = await fixture({ eraser: { erasePod: async () => { calls++; return { erased: true }; } } });
  const path = scopePath('pod', f.pod.id), before = await f.domain.directory(), live = await f.store.read(path), update = f.store.update.bind(f.store);
  f.store.update = async (key, change) => key === path ? change(structuredClone(live)) : update(key, change);
  await assert.rejects(f.remove(), unavailable);
  assert.equal(calls, 0); assert.deepEqual(await f.store.read(path), live);
  assertWitnesses(await f.domain.directory(), before, f.pod.id);
});

test('DELETE, readScope and list each run one cleanup batch before directory early-return repair', async () => {
  for (const entry of ['delete', 'read', 'list', 'already-retired']) {
    let calls = 0; const f = await fixture({ eraser: { erasePod: async () => { calls++; return { erased: false }; } } });
    await assert.rejects(f.remove(), pending); assert.equal(calls, 1);
    if (entry === 'already-retired') await f.store.update(directoryPath, current => { current.deletedScopes[f.pod.id] = true; return current; });
    const fresh = new Competitions(f.config);
    const action = entry === 'delete' || entry === 'already-retired' ? () => f.remove(fresh)
      : entry === 'read' ? () => fresh.readScope('pod', f.pod.id) : () => fresh.list('acct_member');
    await assert.rejects(action(), pending); assert.equal(calls, 2);
    assert.equal((await f.store.read(scopePath('pod', f.pod.id))).deleted, true);
  }
});

test('a directory lost ACK after confirmed content erasure fails safely and known-ID repair stays possible', async () => {
  const f = await fixture(), target = f.scope(); await f.save(target);
  const update = f.store.update.bind(f.store); let armed = true;
  f.store.update = async (...args) => {
    const saved = await update(...args);
    if (armed && args[0] === directoryPath && saved.deletedScopes?.[f.pod.id]) { armed = false; throw new Error('PRIVATE_DIRECTORY_ACK'); }
    return saved;
  };
  await assert.rejects(f.remove(), unavailable);
  assert.equal(await f.point.readPublished(target), null);
  assert.equal((await f.domain.directory()).deletedScopes[f.pod.id], true);
  assert.equal((await f.store.read(scopePath('pod', f.pod.id))).deleted, true);
  const fresh = new Competitions({ ...f.config, podContentEraser: new PodGroupRegistry({ store: f.store }) });
  assert.deepEqual(await f.remove(fresh), { deleted: true });
});

test('absence of the optional seam preserves legacy behavior and malformed supplied seams reject configuration', async () => {
  const f = await fixture({ withEraser: false }), target = f.scope(); await f.save(target);
  assert.deepEqual(await f.remove(), { deleted: true });
  assert.equal((await f.point.readPublished(target)).content.text, 'PRIVATE_MESSAGE');
  for (const podContentEraser of [{}, [], { erasePod: true }]) {
    assert.throws(() => new Competitions({ store: new MemoryStore(), podContentEraser }), TypeError);
  }
});

test('late stage and publication lose to canonical Pod deletion and permanent registry fences', { timeout: 10000 }, async () => {
  for (const phase of ['stage', 'publish']) {
    const f = await fixture(), target = f.scope('late_0001');
    if (phase === 'publish') await f.registry.stage(target, { text: 'PRIVATE_LATE_BODY' });
    const update = f.store.update.bind(f.store), entered = deferred(), release = deferred(); let held = false;
    f.store.update = async (...args) => {
      if (!held && args[0].startsWith('pod-group-v1/') && args[0].includes(phase === 'stage' ? '/locators/' : '/entries/')) {
        held = true; entered.resolve(); await release.promise;
      }
      return update(...args);
    };
    const running = phase === 'stage' ? f.registry.stage(target, { text: 'PRIVATE_LATE_BODY' }) : f.registry.publish(target, 1);
    const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' });
    await entered.promise;
    try { await finish(f); } finally { release.resolve(); }
    await rejected;
    assert.equal(await f.point.readPublished(target), null);
    await assert.rejects(f.registry.stage(target, { text: 'Later retry' }), { code: 'GROUP_REGISTRY_CLOSED' });
    assert.ok(!JSON.stringify([...f.store.values].filter(([path]) => path.startsWith('pod-group-v1/'))).includes('PRIVATE_LATE_BODY'));
  }
});

test('a held native REST point writer cannot recreate content after canonical deletion completes', { timeout: 15000 }, async t => {
  const entered = deferred(), release = deferred(); t.after(() => release.resolve()); let held = false;
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path }) => {
    if (!held && path.startsWith('/pod-group-v1/') && path.includes('/entries/')) { held = true; entered.resolve(); await release.promise; }
  } });
  t.after(() => database.close());
  const writer = () => {
    const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only'; return store;
  };
  const left = writer(), right = writer(); let sequence = 0;
  const registry = new PodGroupRegistry({ store: left, now: () => 1000 });
  const cleanup = new PodGroupRegistry({ store: right });
  const domain = new Competitions({ store: right, createId: () => `native${++sequence}`, podContentEraser: cleanup });
  const pod = await domain.createPod('acct_owner', { name: 'Native deletion', displayName: 'Owner' });
  const target = { podId: pod.id, ownerId: 'acct_owner', createRequestId: 'native_0001', kind: 'message' };
  const running = registry.stage(target, { text: 'PRIVATE_NATIVE_LATE' });
  const rejected = assert.rejects(running, { code: 'GROUP_REGISTRY_CLOSED' });
  await entered.promise;
  try { assert.deepEqual(await domain.deletePod('acct_owner', pod.id, { confirmationName: pod.name }), { deleted: true }); }
  finally { release.resolve(); }
  await rejected;
  assert.ok(database.conflicts > 0);
  assert.equal(await new PodGroupStore({ store: writer() }).readPublished(target), null);
  assert.equal(database.read('competitions/directory.json').deletedScopes[pod.id], true);
  assert.ok(!JSON.stringify(database.read(`pod-group-v1/${pod.id}.json`)).includes('PRIVATE_NATIVE_LATE'));
  await assert.rejects(new PodGroupRegistry({ store: writer() }).stage(target, { text: 'Retry after restart' }), { code: 'GROUP_REGISTRY_CLOSED' });
});
