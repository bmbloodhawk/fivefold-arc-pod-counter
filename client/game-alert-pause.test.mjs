import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createCommunityInboxRequest } from './community-inbox-request.mjs';
import { createGameAlertPause, changeBrowserSubscription, retireBrowserSubscription, signalDeviceChange } from './game-alert-pause.mjs';

const endpoint = 'https://example.test/fictional-subscription';
const settle = () => new Promise(setImmediate);
function setup(storage = new Map(), browser = {}) {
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
      ...browser,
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

test('an active game notices enrollment even without cross-tab storage or a channel', async () => {
  const Notification = { permission: 'default' };
  const f = setup(new Map(), { PushManager: {}, Notification });
  f.state.sub = null;
  f.controller.update(true); await settle();
  await f.fire(30000);
  assert.deepEqual(f.requests, []);
  Notification.permission = 'granted';
  f.state.sub = { endpoint }; f.state.enabled = false; await f.fire(30000);
  f.state.enabled = true; await f.fire(15000);
  assert.equal(f.pauses()[0].paused, true);
  const count = f.requests.length;
  await f.fire(30000); await f.fire(30000);
  assert.equal(f.requests.length, count, 'unchanged subscription costs no server checks');
  f.state.sub = { endpoint: endpoint + '-new' }; await f.fire(30000);
  assert.equal(f.pauses().length, 2);
  assert.notEqual(f.pauses()[0].subscription, f.pauses()[1].subscription);
  f.controller.update(false); await settle();
  assert.equal(f.timers.size, 0);
});

test('a private browser can announce device changes without sending account or endpoint data', async () => {
  const messages = [], channels = new Set();
  class Channel {
    constructor(name) { this.name = name; channels.add(this); }
    postMessage(data) {
      messages.push(data);
      for (const peer of channels) if (this !== peer && peer.name === this.name) peer.onmessage?.({ data });
    }
    close() { channels.delete(this); }
  }
  const browser = { BroadcastChannel: Channel, get localStorage() { throw new Error('unavailable'); } };
  const f = setup(new Map(), { BroadcastChannel: Channel });
  f.state.sub = null;
  f.controller.update(true); await settle();
  f.state.sub = { endpoint }; f.state.enabled = false;
  signalDeviceChange(browser); await settle();
  assert.deepEqual(messages, ['changed']);
  assert.deepEqual(f.pauses(), []);
  f.state.enabled = true; await f.fire(15000);
  assert.equal(f.pauses()[0].paused, true);
  f.listeners.get('pagehide')({ persisted: true });
  assert.equal(channels.size, 0);
  f.listeners.get('pageshow')({ persisted: true }); await settle();
  assert.deepEqual(f.pauses()[1], f.pauses()[0]);
  assert.equal(channels.size, 1);
});

test('an early enrollment hint retries a disabled device a bounded number of times', async () => {
  const f = setup();
  f.state.enabled = false;
  f.controller.update(true); await settle();
  f.listeners.get('storage')({ key: 'fivefold-arc:alert-change' }); await settle();
  for (let i = 0; i < 3; i++) await f.fire(15000);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.pauses(), []);
});

for (const locks of ['available', 'denied', 'absent']) test('sign-out settles before the next browser enrollment · locks ' + locks, async () => {
  const gate = Promise.withResolvers(), changes = [];
  let current = { unsubscribe: async () => { changes.push('old'); current = null; } };
  const worker = { pushManager: { getSubscription: async () => current } };
  const navigator = { serviceWorker: { getRegistration: () => gate.promise } };
  let tail = Promise.resolve();
  if (locks === 'denied') Object.defineProperty(navigator, 'locks', { get() { throw new Error('denied'); } });
  if (locks === 'available') navigator.locks = { request(name, fn) {
    assert.equal(name, 'fivefold-arc:device-alerts');
    return tail = tail.then(fn);
  } };
  const cleanup = retireBrowserSubscription({ navigator });
  const enroll = changeBrowserSubscription({ navigator }, async () => {
    current = { unsubscribe: async () => changes.push('new') };
    changes.push('enrolled');
  });
  await settle(); assert.deepEqual(changes, []);
  gate.resolve(worker); await Promise.all([cleanup, enroll]);
  assert.deepEqual(changes, ['old', 'enrolled']);
});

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
