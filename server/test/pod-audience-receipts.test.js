import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPodAudienceReceipts } from '../src/pod-audience-receipts.js';

const viewer = 'acct_test_viewer', pod = 'pod_test_pod', seat = randomBytes(32).toString('hex');
const authors = ['acct_first_author', 'acct_second_author'];
const unavailable = { name: 'Error', message: 'Pod audience receipt unavailable.' };

test('receipts require an explicit 32-byte Buffer and make a private copy at configuration', () => {
  assert.equal(createPodAudienceReceipts(), undefined);
  for (const value of [null, false, '', randomBytes(16).toString('hex'), new Uint8Array(32), randomBytes(31), randomBytes(33)]) {
    assert.throws(() => createPodAudienceReceipts(value), TypeError);
  }
  const key = randomBytes(32);
  const issuer = createPodAudienceReceipts(key), receiver = createPodAudienceReceipts(Buffer.from(key));
  key.fill(0);
  assert.deepEqual(receiver.open(viewer, pod, seat, issuer.seal(viewer, pod, seat, authors)), authors);
});

test('separate workers exchange opaque randomized receipts with unique foreign authors, including empty pages', () => {
  const key = randomBytes(32), a = createPodAudienceReceipts(key), b = createPodAudienceReceipts(key);
  const input = [viewer, ...authors, ...authors, viewer];
  const token = a.seal(viewer, pod, seat, input);
  assert.match(token, /^[a-zA-Z0-9_-]{1,6144}$/);
  assert.notEqual(a.seal(viewer, pod, seat, input), token);
  for (const id of [viewer, pod, seat, ...authors]) {
    assert.ok(!token.includes(id));
    assert.ok(!Buffer.from(token, 'base64url').includes(id));
  }
  assert.deepEqual(b.open(viewer, pod, seat, token), authors);
  for (const page of [[], [viewer, viewer]]) {
    assert.deepEqual(b.open(viewer, pod, seat, a.seal(viewer, pod, seat, page)), []);
  }
});

test('viewer, Pod, membership, configuration and invalid input failures are indistinguishable', () => {
  const receipts = createPodAudienceReceipts(randomBytes(32));
  const token = receipts.seal(viewer, pod, seat, authors);
  for (const args of [['acct_other', pod, seat], [viewer, 'pod_other', seat], [viewer, pod, randomBytes(32).toString('hex')]]) {
    assert.throws(() => receipts.open(...args, token), unavailable);
  }
  const other = createPodAudienceReceipts(randomBytes(32));
  assert.throws(() => other.open(viewer, pod, seat, token), unavailable);
  for (const args of [['viewer', pod, seat], [viewer, 'invalid', seat], [viewer, pod, 'short']]) {
    assert.throws(() => receipts.seal(...args, authors), unavailable);
    assert.throws(() => receipts.open(...args, token), unavailable);
  }
  for (const invalid of [null, [null], 'acct_user', ['not-an-account'], [...authors, {}], ['acct_' + 'a'.repeat(101)]]) {
    assert.throws(() => receipts.seal(viewer, pod, seat, invalid), unavailable);
  }
  for (const bad of [null, '', 'x'.repeat(6145), token + '=', token.slice(1), token.slice(0, -8), token.slice(0, 12)]) {
    assert.throws(() => receipts.open(viewer, pod, seat, bad), unavailable);
  }
});

test('maximum length account IDs fit a full page and excess bytes are never silently truncated', () => {
  const receipts = createPodAudienceReceipts(randomBytes(32));
  const many = Array.from({ length: 50 }, (_, i) => 'acct_' + String(i).padStart(100, 'x'));
  const page = many.slice(0, 20);
  const token = receipts.seal(viewer, pod, seat, page);
  assert.ok(token.length <= 6144);
  assert.deepEqual(receipts.open(viewer, pod, seat, token), page);
  assert.throws(() => receipts.seal(viewer, pod, seat, many), unavailable);
});

test('receipts expire exactly four hours from issue and reads do not renew them', t => {
  const receipts = createPodAudienceReceipts(randomBytes(32));
  const issued = Date.now();
  let now = issued;
  t.mock.method(Date, 'now', () => now);
  const token = receipts.seal(viewer, pod, seat, authors);
  now = issued - 1;
  assert.throws(() => receipts.open(viewer, pod, seat, token), unavailable);
  now = issued + 4 * 60 * 60 * 1000 - 1;
  assert.deepEqual(receipts.open(viewer, pod, seat, token), authors);
  now++;
  assert.throws(() => receipts.open(viewer, pod, seat, token), unavailable);
});
