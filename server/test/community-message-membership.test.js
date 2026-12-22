import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions, scopePath } from '../src/competitions.js';
import { CompetitionIdentityStore } from '../src/competition-identity-store.js';
import { watchPendingRead } from '../src/pending-read.js';
import { resolveMessageMembership } from '../src/community-message-membership.js';

async function fixture(t, scoped = false) {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const competitions = new Competitions({ store, identityStore: scoped ? new CompetitionIdentityStore({ store }) : null });
  const alice = await history.ensureAccount('alice'), bob = await history.ensureAccount('bob');
  const accounts = new Set([alice, bob]), discovery = { history, manifest: { accounts } };
  const pod = await competitions.createPod(alice, { name: 'Friday', displayName: 'Captain' });
  const invite = await competitions.invite(alice, 'pod', pod.id);
  const join = () => competitions.joinPod(bob, invite.token, { displayName: 'Scout' });
  const joined = await join();
  const target = { podId: pod.id, memberId: joined.me };
  const reverse = { podId: pod.id, memberId: pod.me };
  const leave = () => competitions.podMemberAction(bob, pod.id, { action: 'leave' });
  let retired = false;
  const observe = async (viewer = alice, source = target) => {
    const guards = [];
    const scope = { viewer, track: finish => guards.push(finish), watchAccess(store, keys) {
      t.after(watchPendingRead(store, keys, () => { retired = true; }));
    } };
    const value = await resolveMessageMembership(discovery, competitions, scope, source);
    return { value, invalidated: guards.map(finish => finish()).some(Boolean) };
  };
  return { discovery, store, accounts, competitions, alice, bob, pod, joined, target, reverse, leave, join, observe, retired: () => retired };
}

test('a shared Pod outside the social scope cannot establish or renew either direction of a contact', async t => {
  const f = await fixture(t, true);
  f.discovery.socialScope = { allowsPod: id => id === f.pod.id };
  assert.equal((await f.observe()).value.peer, f.bob);
  const read = t.mock.method(f.competitions, 'identity');
  f.discovery.socialScope = { allowsPod: id => id === 'pod_elsewhere' };
  assert.equal((await f.observe()).value, null);
  assert.equal((await f.observe(f.bob, f.reverse)).value, null);
  f.discovery.socialScope = {};
  assert.equal((await f.observe()).value, null);
  assert.equal(read.mock.callCount(), 0);
});

for (const scoped of [false, true]) test('message contacts bind current Pod aliases and both admissions, scoped identities ' + scoped, async t => {
  const f = await fixture(t, scoped);
  await f.competitions.createPod(f.bob, { name: 'Elsewhere', displayName: 'Unrelated' });
  const { value, invalidated } = await f.observe();
  assert.equal(invalidated, false);
  assert.match(value.token, /^[a-f0-9]{64}$/);
  assert.deepEqual(value, { peer: f.bob, viewerMemberId: f.pod.me, version: f.joined.version, podName: 'Friday',
    displayName: 'Scout', viewerName: 'Captain', token: value.token });
  const reverse = (await f.observe(f.bob, f.reverse)).value;
  assert.equal(reverse.token, value.token);
  assert.equal(reverse.displayName, 'Captain');
  await f.competitions.invite(f.alice, 'pod', f.pod.id);
  assert.equal((await f.observe()).value.token, value.token);
  assert.equal(f.retired(), false);
  await f.leave();
  assert.equal(f.retired(), true);
  assert.equal((await f.observe()).value, null);
  assert.equal((await f.observe(f.bob, f.reverse)).value, null);
  assert.equal((await f.join()).me, f.joined.me);
  assert.notEqual((await f.observe()).value.token, value.token);
});

test('self, malformed, non-cohort and erased contacts are unavailable without a live subscription', async t => {
  const f = await fixture(t);
  assert.equal((await f.observe(f.alice, f.reverse)).value, null);
  assert.equal((await f.observe(f.alice, { ...f.target, podId: 'pod_b/other' })).value, null);
  f.accounts.delete(f.bob);
  assert.equal((await f.observe()).value, null);
  assert.equal((await f.observe(f.bob, f.reverse)).value, null);
  f.accounts.add(f.bob);
  await f.competitions.eraseAccount(f.bob);
  assert.equal(f.retired(), false);
  assert.equal((await f.observe()).value, null);
});

test('alias read cannot carry a request across a leave and rejoin, even with the same seat ID', async t => {
  const f = await fixture(t);
  const lookup = f.competitions.participantDirectory.bind(f.competitions);
  f.competitions.participantDirectory = async (...args) => {
    const directory = await lookup(...args);
    await f.leave();
    await f.join();
    return directory;
  };
  assert.deepEqual(await f.observe(), { value: null, invalidated: true });
});

test('invalid membership history fails closed and deleting the Pod retires an active contact', async t => {
  const f = await fixture(t);
  assert.ok((await f.observe()).value);
  await f.store.update(scopePath('pod', f.pod.id), row => {
    row.members[f.joined.me].membershipRevision = row.version + 1;
    return row;
  });
  assert.equal((await f.observe()).value, null);
  await f.competitions.deletePod(f.alice, f.pod.id, { confirmationName: 'Friday' });
  assert.equal(f.retired(), true);
  assert.equal((await f.observe()).value, null);
});

test('a stale Pod version cannot pair the earlier aliases with a later request version', async t => {
  const f = await fixture(t);
  const lookup = f.competitions.participantDirectory.bind(f.competitions);
  f.competitions.participantDirectory = async (...args) => {
    const directory = await lookup(...args);
    await f.competitions.invite(f.alice, 'pod', f.pod.id);
    return directory;
  };
  assert.equal((await f.observe()).value, null);
});
