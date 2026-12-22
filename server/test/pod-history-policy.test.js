import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { competitionRoute } from '../src/competition-http.js';
import { Competitions, scopePath } from '../src/competitions.js';

async function fixture(podOwnershipEnabled = true) {
  const store = new MemoryAccountHistoryStore();
  const domain = new Competitions({ store, podOwnershipEnabled });
  const pod = await domain.createPod('alice', { name: 'Friday', displayName: 'Alice' });
  const invite = (actor = 'alice') => domain.invite(actor, 'pod', pod.id);
  const original = await invite();
  const post = async (actor, path, body) => (await competitionRoute({
    req: { method: 'POST', headers: {} }, url: { pathname: '/api/competitions/' + path },
    account: () => actor, readBody: () => body, domain,
  })).data;
  const join = (actor, invitation = original, extra = {}) =>
    post(actor, 'join', { displayName: actor, token: invitation.token, ...extra });
  const change = (actor, body) => post(actor, 'pod/' + pod.id + '/members', body);
  const policy = (historyPolicy, actor = 'alice') => change(actor, { action: 'history', historyPolicy });
  const scope = () => domain.readScope('pod', pod.id);
  return { store, pod, invite, join, change, policy, scope };
}

test('only a verified owner can change the Pod history policy, with one audit entry per change', async () => {
  const { pod, join, change, policy, scope } = await fixture();
  assert.equal(pod.historyPolicy, 'full');
  assert.equal(pod.historyRestricted, false);
  const bob = await join('bob');
  await assert.rejects(policy('since-joining', 'bob'), { status: 403 });
  await change('alice', { action: 'admin', targetId: bob.me, enabled: true });
  await assert.rejects(policy('since-joining', 'bob'), { code: 'POD_OWNER_REQUIRED' });
  for (const bad of [undefined, null, false, 'all', ['full']]) {
    await assert.rejects(policy(bad), { code: 'COMPETITION_INPUT' });
  }
  const before = await scope();
  assert.equal(before.historyPolicy, undefined);
  const changed = await policy('since-joining');
  assert.equal(changed.historyPolicy, 'since-joining');
  assert.equal(changed.historyRestricted, false);
  assert.equal(changed.audit.at(-1).action, 'history_policy_changed');
  assert.equal(changed.audit.at(-1).actorId, pod.me);
  assert.equal((await policy('since-joining')).version, before.version + 1);
  const legacy = await fixture(false);
  await assert.rejects(legacy.policy('since-joining'), { code: 'POD_OWNER_REQUIRED' });
});

test('admission uses the current policy for old invites and clients, without changing active members on retry', async () => {
  const { join, invite, policy, scope } = await fixture();
  const bob = await join('bob');
  const oldInvite = await invite('bob');
  await policy('since-joining');
  assert.equal((await join('bob')).historyRestricted, false);
  const carol = await join('carol', oldInvite);
  assert.equal(carol.historyRestricted, true);
  const dave = await join('dave', oldInvite, { historyPolicy: 'full', historyFromVersion: 0 });
  assert.equal(dave.historyRestricted, true);
  const owner = await policy('full');
  assert.equal(owner.historyRestricted, false);
  assert.ok(owner.members.every(member => !('historyRestricted' in member) && !('historyFromVersion' in member)));
  const retry = await join('carol');
  assert.equal(retry.historyPolicy, 'full');
  assert.equal(retry.historyRestricted, true);
  const { members } = await scope();
  assert.equal(members[bob.me].historyFromVersion, undefined);
  assert.equal(members[carol.me].historyFromVersion, carol.version);
  assert.equal(members[dave.me].historyFromVersion, dave.version);
});

test('leave and removal require a fresh cutoff on restricted readmission and clear it on full readmission', async () => {
  const { join, invite, change, policy, scope } = await fixture();
  const bob = await join('bob');
  await change('bob', { action: 'leave' });
  await policy('since-joining');
  const rejoined = await join('bob');
  assert.equal(rejoined.me, bob.me);
  assert.equal((await scope()).members[bob.me].historyFromVersion, rejoined.version);
  await change('alice', { action: 'remove', targetId: bob.me });
  await assert.rejects(join('bob'), { code: 'ADMIN_READMISSION_REQUIRED' });
  const readmitted = await join('bob', await invite());
  assert.equal((await scope()).members[bob.me].historyFromVersion, readmitted.version);
  await change('bob', { action: 'leave' });
  await policy('full');
  assert.equal((await join('bob')).historyRestricted, false);
  assert.equal(Object.hasOwn((await scope()).members[bob.me], 'historyFromVersion'), false);
});

test('a policy change racing admission uses the policy at the conditional write and rejects corrupt settings', async () => {
  const { store, pod, join, scope } = await fixture();
  const update = store.update.bind(store);
  const podPath = scopePath('pod', pod.id);
  let pending = true;
  store.update = async (path, mutate) => {
    if (pending && path === podPath) {
      pending = false;
      await update(path, state => ({ ...state, version: state.version + 1, historyPolicy: 'since-joining' }));
    }
    return update(path, mutate);
  };
  const bob = await join('bob');
  assert.equal((await scope()).members[bob.me].historyFromVersion, bob.version);
  await update(podPath, state => ({ ...state, historyPolicy: 'invalid' }));
  await assert.rejects(join('carol'), { code: 'POD_HISTORY_UNAVAILABLE' });
  assert.equal(Object.keys((await scope()).members).length, 2);
});
