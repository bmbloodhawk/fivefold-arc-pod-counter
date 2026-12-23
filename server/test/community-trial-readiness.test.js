import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions, scopePath } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { trialReadiness } from '../src/community-trial-readiness.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore();
  store.page = () => assert.fail('unexpected page');
  const accountHistory = new AccountHistory({ store });
  const competitions = new Competitions({ store, podOwnershipEnabled: true });
  const registry = new PodGroupRegistry({ store });
  const service = new PodGroupService({ accountHistory, competitions, registry });
  const accounts = [];
  for (const providerSubject of ['fixture-owner', 'fixture-host', 'fixture-standalone']) {
    accounts.push({ providerSubject, accountId: await accountHistory.ensureAccount(providerSubject) });
  }
  const [owner, host] = accounts;
  const { id: podId } = await competitions.createPod(owner.accountId, { name: 'Example', displayName: 'Owner' });
  const invite = await competitions.invite(owner.accountId, 'pod', podId);
  await competitions.joinPod(host.accountId, invite.token, { displayName: 'Host' });
  const meet = async (request, startsAt) => {
    const { data } = await service.create(host.providerSubject, host.accountId, {
      kind: 'meetup', podId, createRequestId: request, content: { title: 'Example meetup', startsAt,
        timeZone: 'America/Los_Angeles', place: { kind: 'private-area', label: 'Example' }, status: 'scheduled' },
    });
    return { podId, planId: data.entry.id };
  };
  const cohort = { accounts, pods: [podId], areas: ['fixture-salem'], plans: [await meet('fixture_future', Date.now() + 86400000)] };
  const reads = [], writes = [];
  const check = async () => {
    // Fail even if the checker catches an exception from a prohibited call.
    const read = store.read.bind(store);
    store.read = async path => { reads.push(path); return read(path); };
    for (const method of ['write','update','page','readIdentityDirectory']) {
      store[method] = () => { writes.push(method); throw new Error('unexpected operation'); };
    }
    const result = await trialReadiness({ cohort, accountHistory, competitions, registry });
    assert.deepEqual(writes, []);
    assert.ok(!reads.includes('competitions/directory.json'));
    assert.ok(reads.length < 100);
    return result;
  };
  return { cohort, accountHistory, registry, check, store, reads, meet, path: scopePath('pod', podId) };
}

test('trial verifies current owner, different host and standalone account with bounded reads', async () => {
  const { check } = await fixture();
  assert.deepEqual(await check(), { ready: true, accounts: 3, pods: 1, plans: 1 });
});

test('invalid or oversized cohorts are rejected before reading storage', async () => {
  for (const mutate of [
    c => { c.pods = Array(9).fill(c.pods[0]); },
    c => { c.areas = ['invalid-town']; },
    c => { c.plans[0].podId = 'pod_not_listed'; },
  ]) {
    const { check, cohort, reads } = await fixture();
    mutate(cohort);
    assert.deepEqual(await check(), { ready: false, accounts: 0, pods: 0, plans: 0 });
    assert.equal(reads.length, 0);
  }
});

test('wrong subject, outsider, deleted Pod or unresolved owner fail without any repair', async () => {
  const wrong = await fixture();
  wrong.cohort.accounts[0].providerSubject = 'different-subject';
  assert.deepEqual(await wrong.check(), { ready: false, accounts: 2, pods: 0, plans: 0 });
  const outsider = await fixture();
  outsider.cohort.accounts.splice(1, 1);
  assert.deepEqual(await outsider.check(), { ready: false, accounts: 2, pods: 0, plans: 0 });
  for (const change of [{ deleted: true }, { ownerId: 'member_unknown' }]) {
    const f = await fixture();
    await f.store.update(f.path, pod => ({ ...pod, ...change }));
    assert.deepEqual(await f.check(), { ready: false, accounts: 3, pods: 0, plans: 0 });
  }
});

test('expired meeting retains aggregate progress and cannot authorize the cohort', async () => {
  const { check, meet, cohort } = await fixture();
  cohort.plans.push(await meet('fixture_expired', Date.now() - 86400000));
  assert.deepEqual(await check(), { ready: false, accounts: 3, pods: 1, plans: 1 });
});

test('an unavailable standalone account and an ineligible owner prevent a positive check', async () => {
  const missing = await fixture();
  missing.accountHistory.isAccountAvailable = async accountId => accountId !== missing.cohort.accounts[2].accountId;
  assert.deepEqual(await missing.check(), { ready: false, accounts: 2, pods: 0, plans: 0 });
  const restricted = await fixture();
  await restricted.store.update(restricted.path, pod => {
    pod.members[pod.ownerId].scopedChallenge = { restricted: true, generation: 'a'.repeat(32) };
    return pod;
  });
  assert.deepEqual(await restricted.check(), { ready: false, accounts: 3, pods: 0, plans: 0 });
});

test('a stale attendance binding or an unavailable registry never returns source details', async () => {
  for (const problem of ['epoch', 'cancelled', 'error']) {
    const { registry, check } = await fixture();
    const resolve = registry.resolvePublished.bind(registry);
    registry.resolvePublished = async (...args) => {
      if (problem === 'error') throw new Error('sensitive source details');
      const point = await resolve(...args);
      if (problem === 'cancelled') return { ...point, entry: { ...point.entry,
        content: { ...point.entry.content, status: 'cancelled' } } };
      return { ...point, attendanceHost: { ...point.attendanceHost, epoch: 999 } };
    };
    assert.deepEqual(await check(), { ready: false, accounts: 3, pods: 1, plans: 0 });
  }
});
