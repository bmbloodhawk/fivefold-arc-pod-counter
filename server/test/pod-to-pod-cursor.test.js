import assert from 'node:assert/strict';
import test from 'node:test';
import { capturePodToPodCursor, podToPodCursorFor } from '../src/pod-friendly-challenge-values.js';

test('represented cursor wraps unchanged personal physical paging with exact Pod and direction bounds', () => {
  const podId = 'pod_source', personal = 'fc1.' + Buffer.from(JSON.stringify({ podId, position: 'gr1.abc', cross: true })).toString('base64url');
  const wrap = value => 'fc2.' + Buffer.from(JSON.stringify(value)).toString('base64url');
  const represented = podToPodCursorFor(personal, podId);
  assert.equal(capturePodToPodCursor(represented, podId), personal);
  assert.equal(podToPodCursorFor(null, podId), null); assert.equal(capturePodToPodCursor(null, podId), null);
  for (const value of [personal, represented + '=', 'fc2.' + 'a'.repeat(1401), wrap({ podId: 'pod_other', direction: 'pod-to-pod', cursor: personal }),
    wrap({ podId, direction: 'player-to-pod', cursor: personal }), wrap({ podId, direction: 'pod-to-pod', cursor: null }),
    wrap({ podId, direction: 'pod-to-pod', cursor: personal, roster: [] }),
    wrap({ podId, direction: 'pod-to-pod', cursor: 'fc1.' + Buffer.from(JSON.stringify({ podId: 'pod_other', position: 'gr1.abc', cross: true })).toString('base64url') })]) {
    assert.throws(() => capturePodToPodCursor(value, podId), { code: 'GROUP_CONTENT_INPUT' });
  }
});
