import assert from 'node:assert/strict';
import test from 'node:test';
import { Competitions, scopePath } from '../src/competitions.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { watchPendingRead } from '../src/pending-read.js';

async function fixture(podOwnershipEnabled = true) {
  const store = new MemoryAccountHistoryStore();
  const domain = new Competitions({ store, podOwnershipEnabled });
  const pod = await domain.createPod('alice', { name: 'Friday', displayName: 'Alice' });
  const invite = (actor = 'alice') => domain.invite(actor, 'pod', pod.id);
  const join = (actor, invitation) => domain.joinPod(actor, invitation.token, { displayName: actor });
  const original = await invite();
  const bob = await join('bob', original), carol = await join('carol', original);
  const change = (actor, action, targetId) => domain.podMemberAction(actor, pod.id, { action, targetId, enabled: true });
  const get = actor => domain.getPod(actor, pod.id);
  return { store, domain, pod, change, invite, join, original, bob, carol, get };
}

test('ban denies old and fresh invites, lift keeps membership removed until a new admin invite', async () => {
  const { domain, pod, change, invite, join, original, bob, carol, get } = await fixture();
  const byBob = await invite('bob');
  await change('alice', 'admin', carol.me);
  await change('alice', 'moderator', bob.me);
  const pending = watchPendingRead(domain.store, [pod.id + '/' + bob.me]);
  const result = await change('carol', 'ban', bob.me);
  assert.equal(pending(), true);
  const row = result.members.find(m => m.id === bob.me);
  assert.equal(row.banned, true);
  assert.equal(row.status, 'removed');
  assert.equal(row.moderator, undefined);
  const during = await invite();
  // A writer predating bans sees a normal removal whose cutoff rejects even a new invite.
  const scope = await domain.readScope('pod', pod.id);
  assert.ok(scope.invites[during.id].issuedVersion <= scope.members[bob.me].removedVersion);
  for (const token of [original, during]) await assert.rejects(join('bob', token), { status: 403 });
  await assert.rejects(get('bob'), { status: 403 });
  const lifted = await change('alice', 'unban', bob.me);
  assert.equal(lifted.members.find(m => m.id === bob.me).status, 'removed');
  await assert.rejects(get('bob'), { status: 403 });
  for (const token of [original, during]) await assert.rejects(join('bob', token), { code: 'ADMIN_READMISSION_REQUIRED' });
  const ordinary = await join('dave', original);
  assert.equal(ordinary.role, 'member');
  await assert.rejects(join('bob', await invite('dave')), { code: 'ADMIN_READMISSION_REQUIRED' });
  const returned = await join('bob', await invite('carol'));
  assert.equal(returned.me, bob.me);
  assert.equal(returned.role, 'member');
  assert.equal(returned.moderator, undefined);
  await assert.rejects(join('eve', byBob), { code: 'INVITE_UNAVAILABLE' });
});

test('only authorized admins manage bans and only a verified owner can ban an admin', async () => {
  const { pod, change, bob, carol, get } = await fixture();
  await change('alice', 'moderator', carol.me);
  await assert.rejects(change('carol', 'ban', bob.me), { status: 403 });
  await assert.rejects(change('alice', 'ban', pod.me));
  await change('alice', 'admin', bob.me);
  await assert.rejects(change('bob', 'ban', pod.me), { code: 'POD_OWNER_REQUIRED' });
  await change('alice', 'ban', bob.me);
  await assert.rejects(change('carol', 'unban', bob.me), { status: 403 });
  const view = await get('carol');
  assert.equal(view.members.find(m => m.id === bob.me).status, 'removed');
  assert.doesNotMatch(JSON.stringify(view), /banned/);
  await change('alice', 'unban', bob.me);
  assert.doesNotMatch(JSON.stringify(await get('carol')), /banned/);
  const legacy = await fixture(false);
  await legacy.change('alice', 'admin', legacy.bob.me);
  await assert.rejects(legacy.change('alice', 'ban', legacy.bob.me), { code: 'POD_OWNER_REQUIRED' });
});

test('erased members lose ban labels and ordinary removals retain the existing readmission flow', async () => {
  const { domain, change, get, join, invite, bob, carol } = await fixture();
  await change('alice', 'remove', carol.me);
  await assert.rejects(change('alice', 'unban', carol.me));
  assert.equal((await join('carol', await invite())).me, carol.me);
  await change('alice', 'ban', bob.me);
  await domain.eraseAccount('bob');
  const view = await get('alice');
  assert.equal(view.members.find(m => m.id === bob.me).status, 'deleted');
  assert.doesNotMatch(JSON.stringify(view), /banned|bob/);
  await assert.rejects(change('alice', 'unban', bob.me));
});

test('the conditional write rejects a stale admin lifting a ban after demotion', async () => {
  const { domain, store, pod, change, bob, carol, get } = await fixture();
  await change('alice', 'admin', carol.me);
  await change('alice', 'ban', bob.me);
  const update = store.update.bind(store);
  let demote = true;
  store.update = async (path, mutate) => {
    if (demote && path === scopePath('pod', pod.id)) {
      demote = false;
      await update(path, scope => {
        scope.members[carol.me].role = 'member';
        scope.version++;
        return scope;
      });
    }
    return update(path, mutate);
  };
  await assert.rejects(domain.podMemberAction('carol', pod.id, { action: 'unban', targetId: bob.me }), { status: 403 });
  assert.equal((await get('alice')).members.find(m => m.id === bob.me).banned, true);
});

for (const stage of ['scope', 'directory']) test('admin demotion retires pending review and denies a delayed ban roster during ' + stage, async () => {
  const { domain, pod, change, bob, carol, get } = await fixture();
  await change('alice', 'admin', bob.me);
  await change('alice', 'ban', carol.me);
  const pending = watchPendingRead(domain.store, [pod.id + '/' + bob.me]);
  const method = stage === 'scope' ? 'readScope' : 'directory';
  const original = domain[method].bind(domain);
  domain[method] = async (...args) => {
    const captured = await original(...args);
    if (stage === 'scope' || args[1] === 'bob') {
      domain[method] = original;
      await domain.podMemberAction('alice', pod.id, { action: 'admin', targetId: bob.me, enabled: false });
    }
    return captured;
  };
  await assert.rejects(get('bob'), { status: 403, code: 'COMPETITION_ACCESS' });
  assert.equal(pending(), true);
  assert.doesNotMatch(JSON.stringify(await get('bob')), /banned/);
});
