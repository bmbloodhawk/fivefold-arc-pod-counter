import assert from 'node:assert/strict';
import test from 'node:test';
import { monitorNearbyPod } from '../src/community-nearby-pod-snapshot.js';

test('identical Nearby text cannot carry a changed audience or reviewer grant into the old snapshot', async () => {
  for (const reviewer of [false, true]) {
    const target = 'acct_viewer', original = 'a'.repeat(64);
    let proof = original, subject = 'viewer', enabled = true, check, reads = 0;
    const data = reviewer ? { post: { text: 'Same words' } } : { posts: [{ text: 'Same words' }] };
    const result = { accountId: target, data };
    const read = (actor, account, input, capture) => {
      reads++;
      assert.equal(actor, 'viewer');
      assert.equal(account, target);
      assert.deepEqual(input, { ref: 'original' });
      input.ref = 'changed';
      capture(proof);
      return result;
    };
    const service = { allowsSubject: () => enabled,
      context: (actor, account, input, hooks) => read(actor, account, input, hooks.captureGrant) };
    const posts = { read(actor, account, input, watch, references, capture) {
      assert.equal(references, false);
      assert.equal(watch, undefined);
      return read(actor, account, input, capture);
    } };
    const options = { authorization: 'Bearer fixture', verifySubject: () => subject, subject, target, service,
      posts: reviewer ? undefined : posts, references: false, input: { ref: 'original' } };
    assert.throws(() => monitorNearbyPod(() => {}, options, result, undefined));
    monitorNearbyPod(registered => { check = registered; }, options, result, original);
    assert.equal(await check(), true);
    proof = 'b'.repeat(64);
    assert.equal(await check(), false);
    proof = original;
    subject = 'other';
    assert.equal(await check(), false);
    subject = 'viewer';
    enabled = false;
    assert.equal(await check(), false);
    assert.equal(reads, 2);
  }
});
