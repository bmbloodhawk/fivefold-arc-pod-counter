import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createCommunityInboxRequest } from './community-inbox-request.mjs';
import { createGameAlertPause } from './game-alert-pause.mjs';

const endpoint = 'https://example.test/fictional-subscription';
const settle = () => new Promise(setImmediate);
function setup(storage = new Map()) {
  const requests = [], timers = new Map(), listeners = new Map();
  const signed = { uid: 'alice', targetAccountId: 'acct_alice', status: 'authorized', sessionKey: {},
    hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const state = { lease: signed, sub: { endpoint }, enabled: true };
  const getAccess = () => state.lease;
  const openDevice = () => createCommunityInboxRequest({
    getAccountAccess: getAccess, isAccountAccessCurrent: lease => lease === state.lease,
    getAccountToken: async () => 'fixture',
    async fetchImpl(url, init) {
      const body = JSON.parse(init.body);
      requests.push({ url, body });
      await state.onRequest?.(body);
      return Response.json({ targetAccountId: body.targetAccountId, data: { enabled: state.enabled, generation: 2,
        publicKey: 'B' + 'a'.repeat(86), categories: state.enabled ? ['pod-reply'] : [] } });
    },
  }).openDevice();
  const controller = createGameAlertPause({
    openDevice, getAccess, getSubscription: async () => state.sub,
    crypto: { randomUUID, subtle: { digest: async (name, bytes) => {
      assert.equal(name, 'SHA-256'); return createHash('sha256').update(bytes).digest();
    } } },
    tab: () => ({ getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }),
    timers: {
      addEventListener: (type, fn) => listeners.set(type, fn),
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout: fn => timers.delete(fn),
    },
  });
  return { controller, requests, state, signed, storage, timers, listeners,
    pauses: () => requests.filter(r => r.body.pause).map(r => r.body.pause),
    async fire(ms) {
      const fn = [...timers].find(([, delay]) => delay === ms)?.[0];
      assert.ok(fn, 'timer scheduled for ' + ms); timers.delete(fn); await fn(); await settle();
    } };
}

test('a restored game waits for sign-in and enrollment without prompting or fetching the inbox', async () => {
  const { controller, state, signed, requests, pauses, fire, timers } = setup();
  state.lease = { status: 'guest' };
  controller.update(true); await settle();
  state.lease = signed; state.sub = null;
  controller.reconnect(); await settle();
  assert.deepEqual(requests, []);
  state.sub = { endpoint }; state.enabled = false;
  controller.reconnect(); await settle();
  assert.equal(requests.length, 1); assert.deepEqual(pauses(), []);
  state.enabled = true;
  controller.reconnect(); await settle(); controller.update(true); await settle();
  assert.deepEqual(requests.map(r => r.url), ['state', 'state', 'quiet'].map(p => '/api/community/updates/push/' + p));
  const first = pauses()[0];
  assert.deepEqual(requests[2].body, { targetAccountId: 'acct_alice', expectedGeneration: 2,
    pause: { id: first.id, paused: true, subscription: createHash('sha256').update(endpoint).digest('hex') } });
  await fire(1800000);
  controller.update(false); await settle();
  assert.deepEqual(pauses(), [first, first, { ...first, paused: false }]);
  assert.equal(timers.size, 0);
});

test('a duplicate tab gets a different ID and a normal reload releases the original pause', async () => {
  const original = setup();
  original.controller.update(true); await settle();
  const first = original.pauses()[0];
  const copy = setup(new Map(original.storage));
  copy.controller.update(true); await settle();
  assert.notEqual(copy.pauses()[0].id, first.id);
  original.listeners.get('pagehide')({ persisted: false });
  const reload = setup(original.storage);
  reload.controller.reconnect(); await settle();
  assert.deepEqual(reload.requests, []);
  reload.controller.update(true); reload.controller.tableReady(); await settle();
  reload.controller.update(false); await settle();
  assert.deepEqual(reload.pauses(), [first, { ...first, paused: false }]);
  assert.equal(original.storage.size, 0);
});

test('a reload without a recoverable seat releases only once after table recovery finishes', async () => {
  const original = setup();
  original.controller.update(true); await settle();
  original.listeners.get('pagehide')({ persisted: false });
  const reload = setup(original.storage);
  reload.controller.reconnect(); await settle();
  assert.deepEqual(reload.requests, []);
  reload.controller.tableReady(); await settle();
  assert.deepEqual(reload.pauses(), [{ ...original.pauses()[0], paused: false }]);
});

test('a lost response retries with the same ID and a pending finish releases it in order', async () => {
  const { controller, state, pauses, fire, timers } = setup();
  state.onRequest = body => { if (body.pause) throw Error('offline'); };
  controller.update(true); await settle();
  const first = pauses()[0], hold = Promise.withResolvers();
  state.onRequest = body => body.pause && hold.promise;
  const retry = fire(15000); await settle();
  controller.update(false); await settle();
  assert.deepEqual(pauses(), [first, first]);
  hold.resolve(); await retry;
  assert.deepEqual(pauses(), [first, first, { ...first, paused: false }]);
  assert.equal(timers.size, 0);
});

test('switching accounts retires a pending enrollment read before a pause is sent', async () => {
  const { state, controller, requests, pauses } = setup();
  const hold = Promise.withResolvers();
  state.onRequest = () => hold.promise;
  controller.update(true); await settle();
  assert.equal(requests.length, 1);
  state.lease = { status: 'guest' };
  hold.resolve(); await settle();
  assert.deepEqual(pauses(), []);
});
