import test from 'node:test';
import assert from 'node:assert/strict';
import { createSocialRechecks } from '../src/community-social-rechecks.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, concurrency = 2) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return createSocialRechecks({ interval: 100, deadline: 30, concurrency });
}

test('a current receipt schedules one further read, a change retires exactly once', async t => {
  const watch = fixture(t);
  let reads = 0, closes = 0;
  const stop = watch(async () => ++reads === 1, () => { closes++; });
  t.mock.timers.tick(99);
  assert.equal(reads, 0);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual([reads, closes], [1, 0]);
  t.mock.timers.tick(100);
  await settle();
  t.mock.timers.tick(500);
  assert.deepEqual([reads, closes], [2, 1]);
  stop();
});

test('recheck read errors and indeterminate responses close, disconnected snapshots remain silent', async t => {
  const watch = fixture(t);
  const closed = [];
  watch(async () => { throw new Error('storage'); }, () => closed.push('error'));
  watch(async () => undefined, () => closed.push('unknown'));
  let reads = 0;
  watch(async () => { reads++; }, () => closed.push('gone'))();
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(closed.sort(), ['error', 'unknown']);
  assert.equal(reads, 0);
});

test('deadline includes queue time, disconnected waiters drop and late success never revives a view', async t => {
  const watch = fixture(t, 1);
  let resolve, calls = 0, closed = 0;
  const hanging = () => { calls++; return new Promise(done => { resolve = done; }); };
  const close = () => { closed++; };
  watch(hanging, close);
  watch(hanging, close);
  const disconnect = watch(hanging, close);
  t.mock.timers.tick(100);
  disconnect();
  assert.equal(calls, 1);
  t.mock.timers.tick(30);
  assert.equal(closed, 2);
  resolve(true);
  await settle();
  t.mock.timers.tick(500);
  assert.deepEqual([calls, closed], [1, 2]);
});

test('disconnect while reading suppresses expiry and releases the next queued read on settlement', async t => {
  const watch = fixture(t, 1);
  let resolve, reads = 0, closes = 0;
  const first = watch(() => new Promise(done => { resolve = done; }), () => { closes++; });
  const second = watch(async () => { reads++; return true; }, () => { closes++; });
  t.mock.timers.tick(100);
  first();
  resolve(false);
  await settle();
  second();
  t.mock.timers.tick(500);
  assert.deepEqual([reads, closes], [1, 0]);
});
