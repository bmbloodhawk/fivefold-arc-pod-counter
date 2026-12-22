import test from 'node:test';
import assert from 'node:assert/strict';
import { createPodLiveAudience } from '../src/pod-live-audience.js';

test('Pod live history monitors only the viewer and Pod that received an author, including a block before opening', async () => {
  const calls = [];
  const audience = createPodLiveAudience({ async blockedAmong(viewer, authors) {
    calls.push([viewer, authors]);
    return authors.includes('a') ? ['a'] : [];
  } });
  audience.delivered('v', 'p', ['v', 'a', 'a']);
  audience.retirePair('a', 'v');
  assert.ok(await audience.open('x', 'p').current());
  assert.ok(await audience.open('v', 'q').current());
  assert.deepEqual(calls, []);
  const first = audience.open('v', 'p'), second = audience.open('v', 'p');
  assert.equal(await first.current(), false);
  assert.equal(await second.current(), false);
  assert.deepEqual(calls, [['v', ['a']]]);
  const fresh = audience.open('v', 'p');
  first.close(); second.close();
  audience.delivered('v', 'p', ['b']);
  assert.ok(await fresh.current());
  assert.deepEqual(calls.at(-1), ['v', ['b']]);
  fresh.close();
});

test('Pod live history expires idle handoffs and keeps current subscriptions when the handoff map fills', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const audience = createPodLiveAudience({ async blockedAmong(viewer, authors) { calls.push(authors); return []; } });
  const live = audience.open('v', 'p');
  audience.delivered('v', 'p', ['one']);
  for (let i = 0; i < 66; i++) audience.delivered('v', 'pod' + i, ['two']);
  assert.ok(await audience.open('v', 'pod0').current());
  assert.deepEqual(calls, []);
  t.mock.timers.tick(60001);
  assert.ok(await audience.open('v', 'pod65').current());
  assert.ok(await live.current());
  live.close();
  const resumed = audience.open('v', 'p');
  assert.ok(await resumed.current());
  resumed.close();
  t.mock.timers.tick(60001);
  assert.ok(await audience.open('v', 'p').current());
  assert.deepEqual(calls, [['one'], ['one']]);
});

test('Pod live history limits parallel owner reads and retires an overfull audience', async () => {
  const calls = [];
  const audience = createPodLiveAudience({ async blockedAmong(viewer, authors) { calls.push(authors.length); return []; } });
  const live = audience.open('v', 'p');
  audience.delivered('v', 'p', Array.from({ length: 34 }, (_, i) => 'peer' + i));
  assert.ok(await live.current());
  assert.deepEqual(calls, [16, 16, 2]);
  audience.delivered('v', 'p', Array.from({ length: 257 }, (_, i) => 'peer' + i));
  assert.equal(await live.current(), false);
  assert.ok(await audience.open('v', 'p').current());
});
