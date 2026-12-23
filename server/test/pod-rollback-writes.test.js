import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { canReadPodRoot } from '../src/pod-history-policy.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore();
  store.page = () => assert.fail('No pagination expected on individual writes');
  const accountHistory = new AccountHistory({ store });
  const alice = await accountHistory.ensureAccount('alice');
  const bob = await accountHistory.ensureAccount('bob');
  const competitions = new Competitions({ store, podOwnershipEnabled: true, podPolicyWritesEnabled: false });
  const { id: podId } = await competitions.createPod(alice, { name: 'Friday', displayName: 'Alice' });
  const registry = new PodGroupRegistry({ store });
  const service = new PodGroupService({ accountHistory, competitions, registry });
  const create = async (kind, createRequestId) => {
    const input = { podId, kind, createRequestId, content: { text: 'Hello' } };
    const response = kind === 'post' ? await service.createFeed('alice', alice, input) : await service.create('alice', alice, input);
    return response.data.entry.id;
  };
  const locator = id => [...store.values].find(([path]) => path.endsWith('/locators/' + id + '.json'))[1];
  return { create, locator, competitions, podId, alice, bob, registry };
}

test('ordinary discussion roots keep the exact locator shape accepted by 9d9e7902', async () => {
  const { create, locator } = await fixture();
  for (const kind of ['message', 'post']) {
    const id = await create(kind, 'request_' + kind);
    const raw = locator(id);
    const expected = { schemaVersion: 1, state: 'open', key: raw.key };
    if (kind === 'post') Object.assign(expected, { schemaVersion: 2, published: true, admission: false });
    assert.deepEqual(raw, expected);
    assert.equal(await create(kind, 'request_' + kind), id);
    assert.deepEqual(locator(id), expected);
  }
});

test('a pause preserves earlier evidence and keeps seat-specific history restrictions enforceable', async () => {
  const { create, competitions, podId, alice, bob, registry, locator } = await fixture();
  competitions.podPolicyWritesEnabled = true;
  const old = await create('post', 'prior_root');
  const original = structuredClone(locator(old));
  const policy = historyPolicy => competitions.podMemberAction(alice, podId, { action: 'history', historyPolicy });
  await policy('since-joining');
  const invite = await competitions.invite(alice, 'pod', podId);
  await competitions.joinPod(bob, invite.token, { displayName: 'Bob' });
  await policy('full');
  competitions.podPolicyWritesEnabled = false;
  assert.equal(await create('post', 'prior_root'), old);
  assert.deepEqual(locator(old), original);
  const fresh = await create('post', 'fresh_root');
  const seat = competitions.member(await competitions.readScope('pod', podId), await competitions.identity(bob));
  assert.equal(await canReadPodRoot(registry, seat, podId, old), false);
  assert.equal(await canReadPodRoot(registry, seat, podId, fresh), true);
});

test('ordinary unblocks advance the legacy global version without introducing new fields', async () => {
  const store = new MemoryAccountHistoryStore();
  const blocks = new MeetupInvitationBlocks(store, { podPolicyWritesEnabled: false });
  const path = 'account-history/meetup-invitation-blocks/acct_a.json';
  await blocks.block('acct_a', 'acct_b', 'Bob');
  assert.deepEqual(Object.keys(await store.read(path)).sort(), ['blocks', 'state']);
  await blocks.unblock('acct_a', (await blocks.list('acct_a'))[0].id);
  assert.deepEqual(await store.read(path), { state: 'active', blockVersion: 1 });
  assert.equal(await blocks.matchingVersion('acct_a', 'acct_b'), 1);
});

test('a pause continues advancing existing pair versions without reviving older consent', async () => {
  const store = new MemoryAccountHistoryStore();
  const enabled = new MeetupInvitationBlocks(store);
  const paused = new MeetupInvitationBlocks(store, { podPolicyWritesEnabled: false });
  for (const [blocks, peer] of [[enabled, 'acct_b'], [paused, 'acct_c']]) {
    await blocks.block('acct_a', peer, 'Player');
    assert.equal(await blocks.matchingVersion('acct_a', peer), null);
    await blocks.unblock('acct_a', (await blocks.list('acct_a'))[0].id);
  }
  assert.equal(await paused.matchingVersion('acct_a', 'acct_b'), 1);
  assert.equal(await paused.matchingVersion('acct_a', 'acct_c'), 2);
});
