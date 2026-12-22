import assert from 'node:assert/strict';
import test from 'node:test';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';

const a = 'acct_alice', b = 'acct_bob', c = 'acct_carol', d = 'acct_dave';
const path = owner => 'account-history/meetup-invitation-blocks/' + owner + '.json';

test('pair checks preserve order and read each account once per batch, including reverse and repeated pairs', async () => {
  const store = new MemoryAccountHistoryStore(), writer = new MeetupInvitationBlocks(store);
  await writer.block(b, a, 'Alice');
  await writer.erase(d);
  const reads = [];
  const blocks = new MeetupInvitationBlocks({ read: key => { reads.push(key); return store.read(key); } });
  assert.deepEqual(await blocks.blockedPairs([]), []);
  assert.deepEqual(reads, []);
  const pairs = [[a, c], [b, a], [c, d], [a, b], [b, c], [a, b], [d, b], [c, c]];
  assert.deepEqual(await blocks.blockedPairs(pairs), [false, true, true, true, false, true, true, false]);
  assert.deepEqual(reads.sort(), [a, b, c, d].map(path).sort());
  reads.length = 0;
  await writer.unblock(b, (await writer.list(b))[0].id);
  await writer.block(c, a, 'Alice');
  assert.deepEqual(await blocks.blockedPairs(pairs), [true, false, true, false, false, false, true, false]);
  assert.deepEqual(reads.sort(), [a, b, c, d].map(path).sort());
});

test('a malformed pair, corrupt block record or failed read rejects the whole batch', async () => {
  const store = new MemoryAccountHistoryStore(), blocks = new MeetupInvitationBlocks(store);
  const failure = { code: 'GROUP_CONTENT_STORAGE', status: 503 };
  for (const pairs of [null, [null], Array(1), [[a]], [[a, b, c]], [[a, 'invalid']]]) {
    await assert.rejects(blocks.blockedPairs(pairs), failure);
  }
  await blocks.block(a, b, 'Bob');
  await store.write(path(b), { state: 'active', blocks: { invalid: true } });
  await assert.rejects(blocks.blockedPairs([[a, c], [a, b]]), failure);
  const offline = new MeetupInvitationBlocks({ read: async () => { throw new Error('Unavailable'); } });
  await assert.rejects(offline.blockedPairs([[a, b]]), failure);
});

test('a caller guard catches an in-flight block even if a batched read saw the previous state', async () => {
  const store = new MemoryAccountHistoryStore(), blocks = new MeetupInvitationBlocks(store);
  const read = store.read.bind(store);
  let release, started;
  const pending = new Promise(resolve => { release = resolve; });
  const sampled = new Promise(resolve => { started = resolve; });
  store.read = async key => {
    const value = await read(key);
    if (key === path(b)) { started(); await pending; }
    return value;
  };
  const guard = blocks.watchBetween(a, b), pairs = [[a, b]];
  const result = blocks.blockedPairs(pairs);
  await sampled;
  pairs[0][1] = c;
  await blocks.block(b, a, 'Alice');
  release();
  assert.deepEqual(await result, [false]);
  assert.equal(guard(), true);
  assert.deepEqual(await blocks.blockedPairs([[a, b]]), [true]);
});
