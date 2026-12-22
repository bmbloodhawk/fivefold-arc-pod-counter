import test from 'node:test';
import assert from 'node:assert/strict';
import { availabilityIds } from '../../client/nearby-preferences.mjs';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { CommunityAvailability } from '../src/community-availability.js';
import { CommunityWeeklySchedule } from '../src/community-weekly-schedule.js';

async function setup() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const a = await accountHistory.ensureAccount('alice'), b = await accountHistory.ensureAccount('bob');
  const accounts = [{ providerSubject: 'alice', accountId: a }, { providerSubject: 'bob', accountId: b }];
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  const service = new CommunityWeeklySchedule(store, discovery);
  const read = () => service['weekly-schedule']('alice', a, {});
  const set = (revision, slots) => service['set-weekly-schedule']('alice', a, { revision, slots });
  const location = () => [...store.values.keys()].find(key => key.includes('/weekly-schedule-v1/'));
  return { store, discovery, service, read, set, location, a, b };
}

test('unset, any, ordered selections and clear remain distinct across retries and storage elision', async () => {
  const { read, set, location, store, service, a } = await setup();
  assert.deepEqual(await read(), { accountId: a, data: { revision: 0, slots: null } });
  assert.equal(await service.export(a), undefined);
  assert.equal(await service.pending(a), false);
  const any = await set(0, []);
  assert.deepEqual(any, { accountId: a, data: { revision: 1, slots: [] } });
  assert.equal(Object.hasOwn(await store.read(location()), 'slots'), false);
  assert.deepEqual(await read(), any);
  assert.deepEqual(await service.export(a), any.data);
  assert.deepEqual(await set(0, []), any);
  await assert.rejects(set(0, null), { status: 409 });
  const selected = await set(1, [...availabilityIds].reverse());
  assert.deepEqual(selected.data, { revision: 2, slots: availabilityIds });
  assert.deepEqual(await set(1, availabilityIds), selected);
  selected.data.slots.pop();
  assert.deepEqual((await read()).data.slots, availabilityIds);
  const cleared = await set(2, null);
  assert.deepEqual(cleared.data, { revision: 3, slots: null });
  assert.deepEqual(await set(2, null), cleared);
  assert.deepEqual(await read(), cleared);
  assert.equal(await service.export(a), undefined);
  await assert.rejects(set(1, availabilityIds), { status: 409 });
  assert.equal(Object.hasOwn(await store.read(location()), 'slots'), false);
});

test('owner-only schedule cannot affect temporary status and cleanup works without discovery', async () => {
  const { read, set, discovery, store, service, a, b } = await setup();
  const status = new CommunityAvailability(store, discovery, () => 123);
  const before = await status['set-availability']('alice', a, { mode: 'ready', revision: 0, durationMinutes: 60 });
  const saved = await set(0, ['mon-evening']);
  assert.deepEqual(await status.availability('alice', a, {}), before);
  await assert.rejects(service['weekly-schedule']('bob', a, {}));
  await assert.rejects(service['set-weekly-schedule']('bob', a, { revision: 1, slots: [] }));
  await assert.rejects(service['weekly-schedule']('outsider', a, {}), { status: 403 });
  assert.equal((await service['weekly-schedule']('bob', b, {})).data.slots, null);
  const cleanup = new CommunityWeeklySchedule(store);
  assert.equal(await cleanup.export(b), undefined);
  assert.deepEqual(await cleanup.export(a), saved.data);
  assert.equal(await cleanup.pending(a), true);
  await cleanup.erase(a);
  assert.equal(await cleanup.pending(a), false);
  assert.equal(await cleanup.export(a), undefined);
  await assert.rejects(read(), { status: 409 });
  await assert.rejects(set(0, []), { status: 409 });
});

test('invalid writes never save and corrupt selected rows never default to any', async () => {
  const { service, a, set, read, store, location } = await setup();
  for (const slots of [undefined, {}, false, 'mon-morning', ['mon-morning', 'mon-morning'], ['mon-night'], [null]]) {
    await assert.rejects(set(0, slots), { status: 400 });
  }
  for (const revision of ['0', -1, 0.1, Number.MAX_SAFE_INTEGER]) await assert.rejects(set(revision, []), { status: 400 });
  await assert.rejects(service['weekly-schedule']('alice', a, { accountId: a }), { status: 400 });
  await assert.rejects(service['set-weekly-schedule']('alice', a, { revision: 0, slots: [], public: true }), { status: 400 });
  assert.equal(location(), undefined);
  await set(0, ['mon-morning']);
  store.values.set(location(), { state: 'selected', revision: 1 });
  await assert.rejects(read(), { status: 503 });
  await assert.rejects(set(1, []), { status: 503 });
  await assert.rejects(service.export(a), { status: 503 });
});

test('erasure during an owner read or export retires the in-flight snapshot', async () => {
  for (const operation of ['read', 'export']) {
    const { set, read, service, a, store, location } = await setup();
    await set(0, ['wed-evening']);
    const original = store.read.bind(store);
    store.read = async key => {
      const row = await original(key);
      if (key === location()) {
        store.read = original;
        await service.erase(a);
      }
      return row;
    };
    await assert.rejects(operation === 'read' ? read() : service.export(a), { status: 409 });
  }
});
