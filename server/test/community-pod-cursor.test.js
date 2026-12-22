import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createCommunityPodCursor } from '../src/community-pod-cursor.js';

test('Community continuations hide boundary content and length and travel only within the selected account and Pod', () => {
  const key = randomBytes(32), first = createCommunityPodCursor(key), second = createCommunityPodCursor(key);
  const target = 'acct_owner', podId = 'pod_local';
  for (const cursor of ['pd1.abc', 'pd1.' + 'A'.repeat(508)]) {
    const value = first.seal(target, podId, cursor);
    assert.match(value, /^cp1\.[A-Za-z0-9_-]{731}$/);
    assert.notEqual(value, first.seal(target, podId, cursor));
    assert.equal(second.open(target, podId, value), cursor);
    assert.throws(() => second.open('acct_other', podId, value), /Community page unavailable/);
    assert.throws(() => second.open(target, 'pod_other', value), /Community page unavailable/);
    assert.throws(() => createCommunityPodCursor().open(target, podId, value), /Community page unavailable/);
    assert.throws(() => first.open(target, podId, cursor), /Community page unavailable/);
  }
  assert.throws(() => createCommunityPodCursor(Buffer.alloc(31)), /configuration/);
});

test('an expired Pod page requires reopening from current history', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 });
  const pager = createCommunityPodCursor();
  const token = pager.seal('acct_owner', 'pod_local', 'pd1.abc');
  t.mock.timers.tick(4 * 60 * 60 * 1000);
  assert.throws(() => pager.open('acct_owner', 'pod_local', token), /Community page unavailable/);
});
