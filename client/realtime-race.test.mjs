import assert from 'node:assert/strict';
import test from 'node:test';

function response(payload) { return { ok: true, json: async () => payload }; }

class FakeEventSource {
  static instances = [];
  constructor(url) { this.url = url; this.listeners = new Map(); this.closed = false; FakeEventSource.instances.push(this); }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  close() { this.closed = true; }
  emit(type, event = {}) { this.listeners.get(type)?.(event); }
}

test('automatic return requires the saved credential before opening a connection', async () => {
  const originals = Object.fromEntries(['fetch', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let adapter, requests = 0;
  try {
    globalThis.localStorage = { getItem: () => null, setItem() {} };
    globalThis.fetch = async () => { requests++; throw new Error('Unexpected network request'); };
    const { RealtimeAdapter } = await import('./realtime.js');
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await assert.rejects(adapter.claimRoom({ code: 'POD123', seatId: 1, reclaimOnly: true }), { code: 'RECLAIM_UNAVAILABLE' });
    assert.equal(requests, 0);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});

test('automatic return uses the strict endpoint and preserves account authentication', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let adapter, reclaimed = false;
  const snapshot = { code: 'POD123', version: 2 };
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: key => key === 'fivefold-arc:reclaim:POD123:1' ? 'fixture-seat-token' : null, setItem() {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms/POD123') return response({ snapshot });
      assert.equal(path, '/api/rooms/POD123/reclaim');
      assert.equal(options.headers.Authorization, 'Bearer fixture-account-token');
      assert.deepEqual(JSON.parse(options.body), { seatId: 1, reclaimToken: 'fixture-seat-token' });
      reclaimed = true;
      return response({ snapshot, seatId: 1 });
    };
    const { RealtimeAdapter } = await import('./realtime.js');
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.claimRoom({ code: 'pod123', seatId: 1, accountToken: 'fixture-account-token', reclaimOnly: true });
    assert.equal(reclaimed, true);
    assert.equal(adapter.status, 'connected');
    assert.equal(adapter.seatId, 1);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});

for (const newSeatOnly of [true, false]) test(`${newSeatOnly ? 'explicit new seat' : 'ordinary claim'} ${newSeatOnly ? 'ignores' : 'retains'} the stored reclaim credential`, async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const stored = new Map([['fivefold-arc:reclaim:POD123:2', 'obsolete-seat-credential']]);
  let adapter, claimed;
  const snapshot = { code: 'POD123', version: 2 };
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms/POD123') return response({ snapshot });
      assert.equal(path, '/api/rooms/POD123/claim'); claimed = JSON.parse(options.body);
      return response({ snapshot, seatId: 2, reclaimToken: 'fresh-seat-credential' });
    };
    const { RealtimeAdapter } = await import('./realtime.js');
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.claimRoom({ code: 'POD123', seatId: 2, name: 'Player', commanderCount: 1, commanderNames: ['Alpha'], commanderColors: [['R']], newSeatOnly });
    assert.deepEqual(claimed, newSeatOnly ? { seatId: 2, name: 'Player', commanderCount: 1, commanderNames: ['Alpha'], commanderColors: [['R']] } : { seatId: 2, reclaimToken: 'obsolete-seat-credential' });
    assert.equal(adapter.reclaimToken, 'fresh-seat-credential');
    assert.equal(stored.get('fivefold-arc:reclaim:POD123:2'), 'fresh-seat-credential');
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});

test('a failed room confirmation pauses writes until reconnect, without replaying failed input', async () => {
  const keys = ['fetch', 'EventSource', 'document', 'localStorage', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'];
  const originals = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const timers = [];
  let adapter;
  let offline = false;
  let adjustmentRequests = 0;
  let snapshot = { code: 'POD123', version: 1, life: 40 };
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; };
    globalThis.clearTimeout = timer => { if (timer) timer.cancelled = true; };
    globalThis.setInterval = () => ({});
    globalThis.clearInterval = () => {};
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (offline) throw new TypeError('Network unavailable');
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms') return response({ snapshot, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123' || path.endsWith('/claim')) return response({ snapshot });
      if (path.endsWith('/adjust')) {
        adjustmentRequests++;
        snapshot = { ...snapshot, version: snapshot.version + 1, life: snapshot.life + JSON.parse(options.body).delta };
        return response({ snapshot });
      }
      throw new Error(`Unexpected request: ${path}`);
    };
    const { RealtimeAdapter } = await import('./realtime.js');
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 8, startingLife: 40 });
    const oldStream = FakeEventSource.instances.at(-1);
    offline = true;

    await assert.rejects(adapter.refreshRoom(), /could not be reached/);
    assert.equal(adapter.status, 'disconnected');
    assert.equal(oldStream.closed, true);
    oldStream.emit('open');
    assert.equal(adapter.status, 'disconnected', 'a late event cannot re-enable writes');
    assert.deepEqual(await adapter.adjust({ counter: 'life', delta: 3 }), { blocked: true });
    assert.equal(adjustmentRequests, 0);

    const failedReconnect = timers.find(timer => timer.delay === 3000 && !timer.cancelled);
    assert.ok(failedReconnect, 'recovery is scheduled without needing another counter tap');
    await failedReconnect.callback();
    assert.equal(adapter.status, 'disconnected', 'a failed reconnect keeps writes paused');
    offline = false;
    const reconnect = timers.find(timer => timer !== failedReconnect && timer.delay === 3000 && !timer.cancelled);
    assert.ok(reconnect, 'recovery keeps retrying while the network is unavailable');
    await reconnect.callback();
    assert.equal(adapter.status, 'connected');
    assert.equal(adapter.snapshot.life, 40);
    assert.equal(adjustmentRequests, 0, 'input attempted while offline is never replayed');
    await adapter.adjust({ counter: 'life', delta: 1 });
    assert.equal(adapter.snapshot.life, 41);
    assert.equal(adjustmentRequests, 1);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('does not emit a second state event for an unchanged snapshot', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') {
        const { tableDeviceId, ...capabilities } = JSON.parse(options.body);
        assert.deepEqual(capabilities, { supportedTableProtocols: [1, 2, 3] });
        assert.match(tableDeviceId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i);
        return response({ connectionId: 'connection-1' });
      }
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123') return response({ snapshot: { code: 'POD123', version: 1 } });
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?same-snapshot=${Date.now()}`, import.meta.url));
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' }); const states = [];
    adapter.addEventListener('state', event => states.push(event.detail.version));
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    FakeEventSource.instances.at(-1).emit('snapshot', { data: JSON.stringify({ code: 'POD123', version: 1 }) });

    assert.deepEqual(states, [1]);
    adapter.clearSession();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('a delayed manual refresh returns the newer snapshot already received over SSE', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let adapter;
  let releaseRefresh;
  const initial = { code: 'POD123', version: 1 };
  const newer = { code: 'POD123', version: 2 };
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: initial, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123') return new Promise(resolve => { releaseRefresh = () => resolve(response({ snapshot: initial })); });
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import('./realtime.js');
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const refresh = adapter.refreshRoom();
    FakeEventSource.instances.at(-1).emit('snapshot', { data: JSON.stringify(newer) });
    releaseRefresh();

    assert.deepEqual(adapter.snapshot, newer);
    assert.deepEqual((await refresh).snapshot, newer);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('only identified life adjustments can finish across navigation, including the same-request retry', async t => {
  const { RealtimeAdapter } = await import('./realtime.js');
  const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
  const snapshot = { code: 'POD123', version: 7, lifeEpoch: 'current-game' };
  Object.assign(adapter, { localMode: false, status: 'connected', connectionId: 'current-owner', roomCode: snapshot.code, snapshot });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ path: new URL(url).pathname, ...options });
    if (requests.length === 1) throw new TypeError('Lost first response');
    return response({ snapshot });
  });
  const change = { counter: 'life', delta: -3, operationId: 'same-life-operation' };
  await adapter.adjust(change);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[0].keepalive, true);
  assert.equal(requests[0].path, '/api/rooms/POD123/adjust');
  assert.equal(requests[0].headers['X-Connection-Id'], 'current-owner');
  assert.deepEqual(JSON.parse(requests[0].body), { ...change, lifeEpoch: snapshot.lifeEpoch });
  await adapter.adjust({ counter: 'life', delta: 1 });
  await adapter.adjust({ counter: 'poison', delta: 1, operationId: 'different-operation' });
  await adapter.recordClientDiagnostic({ kind: 'visibility_changed' });
  assert.equal(requests.length, 5);
  assert.ok(requests.slice(2).every(request => !request.keepalive));
  adapter.clearSession();
  await adapter.adjust(change);
  assert.equal(requests.length, 5);
});

for (const failure of ['rotated connection', 'unreadable receipt', 'wrong room']) {
  test('life changes stay unconfirmed on ' + failure + ' without retrying on another connection', async t => {
    const { RealtimeAdapter } = await import('./realtime.js');
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    const snapshot = { code: 'POD123', version: 7 };
    Object.assign(adapter, { localMode: false, status: 'connected', connectionId: 'first', roomCode: snapshot.code, snapshot });
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
      calls.push(options.headers['X-Connection-Id']);
      if (failure === 'rotated connection') {
        adapter.connectionId = 'second';
        throw new TypeError('Lost response');
      }
      if (failure === 'unreadable receipt') return { ok: true, json: async () => { throw new SyntaxError(); } };
      return response({ snapshot: { code: 'OTHER1', version: 8 } });
    });
    await assert.rejects(adapter.adjust({ counter: 'life', delta: 1, operationId: 'pending-life-change' }));
    assert.deepEqual(calls, ['first']);
    assert.equal(adapter.snapshot, snapshot);
    adapter.clearSession();
  });
}

for (const reason of ['same seat', 'connection changed', 'new session', 'disconnected', 'wrong request']) {
  test('exit handoff is once-only and bound to the original in-flight life change, ' + reason, async t => {
    const { RealtimeAdapter } = await import('./realtime.js');
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    const snapshot = { code: 'POD123', version: 7 };
    Object.assign(adapter, { localMode: false, status: 'connected', connectionId: 'original', roomCode: snapshot.code, snapshot });
    const pending = Promise.withResolvers(), calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      calls.push({ path: new URL(url).pathname, ...options });
      if (calls.length === 1) return pending.promise;
      throw new TypeError('Tab closed');
    });
    const operationId = 'first-life-change-001';
    const saving = adapter.adjust({ counter: 'life', delta: -1, operationId });
    if (reason === 'new session') adapter.clearSession();
    if (reason === 'connection changed') adapter.connectionId = 'replacement';
    if (reason === 'disconnected') adapter.status = 'disconnected';
    const change = { afterOperationId: reason === 'wrong request' ? 'another-operation' : operationId,
      operationId: 'final-life-change-002', delta: 2 };
    adapter.finishLifeOnExit(change);
    adapter.finishLifeOnExit(change);
    pending.resolve(response({ snapshot }));
    await saving;
    adapter.finishLifeOnExit(change);
    assert.equal(calls.length, reason === 'same seat' ? 2 : 1);
    if (calls[1]) {
      assert.equal(calls[1].path, '/api/rooms/POD123/adjust-after');
      assert.equal(calls[1].keepalive, true);
      assert.equal(calls[1].headers['X-Connection-Id'], 'original');
      assert.deepEqual(JSON.parse(calls[1].body), change);
    }
    adapter.clearSession();
  });
}

test('a tap from the previous game adopts the new snapshot without sending another adjustment', async t => {
  const { RealtimeAdapter } = await import('./realtime.js');
  const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
  const snapshot = { code: 'POD123', version: 7, lifeEpoch: 'game-one' };
  Object.assign(adapter, { localMode: false, status: 'connected', connectionId: 'host', roomCode: snapshot.code, snapshot });
  const next = { ...snapshot, version: 9, lifeEpoch: 'game-two' };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: false, status: 409, json: async () => ({ error: { code: 'LIFE_GAME_CHANGED' }, snapshot: next }) };
  });
  const tap = { counter: 'life', delta: -1, operationId: 'old-life-operation' };
  assert.deepEqual(await adapter.adjust(tap), { locked: true });
  assert.deepEqual(calls, [{ ...tap, lifeEpoch: 'game-one' }]);
  assert.equal(adapter.snapshot, next);
  adapter.clearSession();
});

test('a locked post-game adjustment adopts confirmed state without interrupting the stream', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const playing = { code: 'POD123', version: 1, lifecycle: { status: 'playing' } };
  const complete = { ...playing, version: 2, lifecycle: { status: 'complete' } };
  const intermission = { ...playing, version: 3, lifecycle: { status: 'intermission' } };
  const locked = { ok: false, status: 409, json: async () => ({ error: { code: 'GAME_NOT_PLAYING' }, snapshot: complete }) };
  const states = [];
  const statuses = [];
  let adapter;
  let requests = 0;
  let finishDelayedAdjustment;
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async url => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms') return response({ snapshot: playing, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123/adjust') {
        requests += 1;
        if (requests === 1) return locked;
        return new Promise(resolve => { finishDelayedAdjustment = () => resolve(locked); });
      }
      throw new Error('Unexpected request: ' + path);
    };

    const { RealtimeAdapter } = await import('./realtime.js');
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    adapter.addEventListener('state', event => states.push(event.detail.version));
    adapter.addEventListener('status', event => statuses.push(event.detail));
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const stream = FakeEventSource.instances.at(-1);
    const adjustment = { counter: 'life', delta: -1, operationId: 'post-game-lock-test' };

    assert.deepEqual(await adapter.adjust(adjustment), { locked: true });
    assert.deepEqual(adapter.snapshot, complete);

    const delayed = adapter.adjust(adjustment);
    stream.emit('snapshot', { data: JSON.stringify(intermission) });
    finishDelayedAdjustment();
    assert.deepEqual(await delayed, { locked: true });
    assert.deepEqual(adapter.snapshot, intermission);
    assert.deepEqual(states, [1, 2, 3]);
    assert.deepEqual(statuses, ['waiting', 'connected']);
    assert.equal(stream.closed, false);
    assert.equal(requests, 2);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('30-second snapshot safety polling pauses while an SSE reconnect is pending', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage', 'setInterval', 'clearInterval'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const intervals = [];
  let roomReads = 0;
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.setInterval = (callback, delay) => { const timer = { callback, delay }; intervals.push(timer); return timer; };
    globalThis.clearInterval = () => {};
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123') { roomReads += 1; return response({ snapshot: { code: 'POD123', version: 2 } }); }
      if (path === '/api/rooms/POD123/client-diagnostics') return response({});
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?reconnect-poll=${Date.now()}`, import.meta.url));
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const snapshotPoll = intervals.find(timer => timer.delay === 30_000);
    assert.ok(snapshotPoll);
    FakeEventSource.instances.at(-1).emit('error');
    const readsBeforeSafetyPoll = roomReads;
    await snapshotPoll.callback();
    assert.equal(roomReads, readsBeforeSafetyPoll);
    adapter.clearSession();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('an SSE-only drop keeps scoring connected when the confirmed room read succeeds', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123') return response({ snapshot: { code: 'POD123', version: 2 } });
      if (path === '/api/rooms/POD123/client-diagnostics') return response({});
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?sse-recover=${Date.now()}`, import.meta.url));
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' }); const statuses = [];
    adapter.addEventListener('status', event => statuses.push(event.detail));
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    FakeEventSource.instances.at(-1).emit('error');
    await new Promise(resolve => setTimeout(resolve, 0));

    assert.equal(adapter.status, 'connected');
    assert.equal(adapter.snapshot.version, 2);
    assert.equal(FakeEventSource.instances.length, 2);
    assert.deepEqual(statuses, ['waiting', 'connected']);
    adapter.clearSession();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('coalesces rapid SSE recovery loops into one connection incident summary', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage', 'setTimeout', 'clearTimeout'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const diagnostics = [];
  const timers = [];
  let adapter;
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.setTimeout = (callback, delay) => { const timer = { callback, delay, cleared: false }; timers.push(timer); return timer; };
    globalThis.clearTimeout = timer => { if (timer) timer.cleared = true; };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123') return response({ snapshot: { code: 'POD123', version: 2 } });
      if (path === '/api/rooms/POD123/client-diagnostics') { diagnostics.push(JSON.parse(options.body)); return response({}); }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?incident-summary=${Date.now()}`, import.meta.url));
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    FakeEventSource.instances.at(-1).emit('error');
    await new Promise(resolve => setImmediate(resolve));
    FakeEventSource.instances.at(-1).emit('error');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(diagnostics.map(({ outcome, occurrences }) => ({ outcome, occurrences })), [{ outcome: 'failed', occurrences: 1 }]);
    const recovery = timers.find(timer => timer.delay === 30_000 && !timer.cleared);
    assert.ok(recovery);
    recovery.callback();
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(diagnostics.map(({ kind, operation, outcome, reason, occurrences, reconnectAttempts }) => ({ kind, operation, outcome, reason, occurrences, reconnectAttempts })), [
      { kind: 'connection_incident', operation: 'sse', outcome: 'failed', reason: 'event_source_error', occurrences: 1, reconnectAttempts: 0 },
      { kind: 'connection_incident', operation: 'sse', outcome: 'recovered', reason: 'event_source_error', occurrences: 2, reconnectAttempts: 2 },
    ]);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('an SSE recovery reclaims before reporting connected when the server no longer owns the seat', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let connectionNumber = 0; let reclaimCalls = 0;
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: `connection-${++connectionNumber}` });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123' && options.method !== 'POST') return response({ snapshot: { code: 'POD123', version: 2 }, ownership: { ownsSeat: false } });
      if (path === '/api/rooms/POD123/claim' && options.method === 'POST') {
        reclaimCalls += 1;
        assert.equal(options.headers['X-Connection-Id'], 'connection-2');
        return response({ snapshot: { code: 'POD123', version: 3 } });
      }
      if (path === '/api/rooms/POD123/client-diagnostics') return response({});
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?restart-reclaim=${Date.now()}`, import.meta.url));
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    FakeEventSource.instances.at(-1).emit('error');
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(reclaimCalls, 1);
    assert.equal(adapter.connectionId, 'connection-2');
    assert.equal(adapter.status, 'connected');
    assert.equal(adapter.snapshot.version, 3);
    adapter.clearSession();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('a transient heartbeat failure refreshes the room before attempting a reclaim', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage', 'setInterval', 'clearInterval'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const intervals = [];
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.setInterval = (callback, delay) => { const timer = { callback, delay }; intervals.push(timer); return timer; };
    globalThis.clearInterval = () => {};
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/connections/heartbeat') throw new Error('temporary heartbeat failure');
      if (path === '/api/rooms/POD123') return response({ snapshot: { code: 'POD123', version: 2 } });
      if (path === '/api/rooms/POD123/claim') throw new Error('a healthy room read must not reclaim the seat');
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?heartbeat-recover=${Date.now()}`, import.meta.url));
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const heartbeat = intervals.find(timer => timer.delay === 40_000);
    assert.ok(heartbeat);
    await heartbeat.callback();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(adapter.status, 'connected');
    assert.equal(adapter.snapshot.version, 2);
    assert.equal(FakeEventSource.instances.length, 2);
    adapter.clearSession();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('returning to a healthy foreground session refreshes its stream without reclaiming the seat', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: 'connection-1' });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/connections/heartbeat') return response({ ok: true });
      if (path === '/api/rooms/POD123') return response({ snapshot: { code: 'POD123', version: 2 } });
      if (path === '/api/rooms/POD123/claim') throw new Error('a healthy foreground return must not reclaim the seat');
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?healthy-resume=${Date.now()}`, import.meta.url));
    const adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    await adapter.resume();

    assert.equal(adapter.status, 'connected');
    assert.equal(adapter.snapshot.version, 2);
    assert.equal(FakeEventSource.instances.length, 2);
    adapter.clearSession();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('returning from background coalesces resume requests into one fresh claim and stream', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let connectionNumber = 0; let resumeClaims = 0; let releaseResumeClaim; let adapter;
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: `connection-${++connectionNumber}` });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123/claim' && options.method === 'POST') {
        resumeClaims += 1;
        return new Promise(resolve => { releaseResumeClaim = () => resolve(response({ snapshot: { code: 'POD123', version: 1 } })); });
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?resume=${Date.now()}`, import.meta.url));
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' });
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const originalStream = FakeEventSource.instances.at(-1);

    const firstResume = adapter.resume();
    const secondResume = adapter.resume();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(resumeClaims, 1);
    releaseResumeClaim();
    await Promise.all([firstResume, secondResume]);

    assert.equal(connectionNumber, 2);
    assert.equal(FakeEventSource.instances.length, 2);
    assert.equal(originalStream.closed, true);
    assert.equal(adapter.status, 'connected');
    adapter.clearSession();
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('an old stream error cannot interrupt an in-flight background reclaim', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let connectionNumber = 0; let releaseResumeClaim; let adapter;
  try {
    FakeEventSource.instances = [];
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: `connection-${++connectionNumber}` });
      if (path === '/api/rooms' && options.method === 'POST') return response({ snapshot: { code: 'POD123', version: 1 }, seatId: 0, reclaimToken: 'pod-token' });
      if (path === '/api/rooms/POD123/claim' && options.method === 'POST') return new Promise(resolve => { releaseResumeClaim = () => resolve(response({ snapshot: { code: 'POD123', version: 1 } })); });
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };
    const { RealtimeAdapter } = await import(new URL(`./realtime.js?resume-stream=${Date.now()}`, import.meta.url));
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' }); const statuses = [];
    adapter.addEventListener('status', event => statuses.push(event.detail));
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const originalStream = FakeEventSource.instances.at(-1);
    const resume = adapter.resume();
    originalStream.emit('error');
    await new Promise(resolve => setImmediate(resolve));
    releaseResumeClaim(); await resume;
    assert.equal(connectionNumber, 2);
    assert.equal(adapter.status, 'connected');
    assert.deepEqual(statuses, ['waiting', 'connected']);
    adapter.clearSession();
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});

test('a cleared room cannot overwrite or mutate a new room through late responses', async () => {
  const originals = Object.fromEntries(['fetch', 'EventSource', 'document', 'localStorage'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let connectionNumber = 0; let roomNumber = 0; let releaseOldMutation;
  let rejectOldAdjustment;
  const adjustmentPaths = [];
  const oldRefreshRequests = [];
  let adapter;
  try {
    globalThis.document = { visibilityState: 'visible' };
    globalThis.EventSource = FakeEventSource;
    globalThis.localStorage = { getItem: () => null, setItem: () => {} };
    globalThis.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === '/api/connections') return response({ connectionId: `connection-${++connectionNumber}` });
      if (path === '/api/rooms' && options.method === 'POST') {
        const code = roomNumber++ === 0 ? 'OLD111' : 'NEW222';
        return response({ snapshot: { code, version: 1 }, seatId: 0, reclaimToken: `${code}-token` });
      }
      if (path.endsWith('/me') && options.method === 'PATCH') return new Promise(resolve => { releaseOldMutation = () => resolve(response({ snapshot: { code: 'OLD111', version: 99 } })); });
      if (path === '/api/rooms/OLD111' && options.method === 'GET') {
        return new Promise((resolve, reject) => { oldRefreshRequests.push({ resolve, reject }); });
      }
      if (path.endsWith('/adjust')) {
        adjustmentPaths.push(path);
        if (path === '/api/rooms/OLD111/adjust') return new Promise((_, reject) => { rejectOldAdjustment = reject; });
        return response({ snapshot: { code: 'NEW222', version: 2 } });
      }
      throw new Error(`Unexpected request: ${options.method || 'GET'} ${path}`);
    };

    const { RealtimeAdapter } = await import(new URL(`./realtime.js?race=${Date.now()}`, import.meta.url));
    adapter = new RealtimeAdapter({ apiBase: 'https://pod.test' }); const states = [];
    adapter.addEventListener('state', event => states.push(event.detail.code));

    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    const oldEvents = FakeEventSource.instances.at(-1); const oldMutation = adapter.mutate({ counters: { life: 39 } });
    const oldAdjustment = adapter.adjust({ counter: 'life', delta: -3, operationId: 'test-old-life-operation' });
    const oldRefresh = adapter.refreshRoom();
    const failedOldRefresh = adapter.refreshRoom().catch(error => ({ error }));
    await Promise.resolve(); assert.equal(typeof releaseOldMutation, 'function');

    adapter.clearSession();
    await adapter.createRoom({ playerCount: 2, startingLife: 40 });
    oldEvents.emit('snapshot', { data: JSON.stringify({ code: 'OLD111', version: 100 }) });
    releaseOldMutation();
    rejectOldAdjustment(new TypeError('Old adjustment response dropped'));
    oldRefreshRequests[0].resolve(response({ snapshot: { code: 'OLD111', version: 101 } }));
    oldRefreshRequests[1].reject(new TypeError('Old refresh response dropped'));
    const [staleResult, staleAdjustment, staleRefresh, staleRefreshError] = await Promise.all([oldMutation, oldAdjustment, oldRefresh, failedOldRefresh]);

    assert.equal(staleResult.ignored, true);
    assert.equal(staleAdjustment.ignored, true);
    assert.deepEqual(staleRefresh, { ignored: true });
    assert.deepEqual(staleRefreshError, { ignored: true });
    assert.deepEqual(adjustmentPaths, ['/api/rooms/OLD111/adjust']);
    assert.equal(adapter.roomCode, 'NEW222');
    assert.equal(adapter.snapshot.code, 'NEW222');
    assert.equal(adapter.status, 'connected', 'an old failed refresh cannot pause the new table');
    assert.equal(adapter.events.closed, false);
    assert.deepEqual(states, ['OLD111', 'NEW222']);
  } finally {
    adapter?.clearSession();
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
