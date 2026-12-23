import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions, scopePath } from '../src/competitions.js';

async function setup() {
  const store = new MemoryAccountHistoryStore();
  const options = { store, podOwnershipEnabled: true };
  const enabled = new Competitions({ ...options, podPolicyWritesEnabled: true });
  const paused = new Competitions({ ...options, podPolicyWritesEnabled: false });
  const pod = await enabled.createPod('alice', { name: 'Friday', displayName: 'Alice' });
  const invite = await enabled.invite('alice', 'pod', pod.id);
  const join = actor => paused.joinPod(actor, invite.token, { displayName: actor });
  const member = await join('bob');
  const change = (body, actor = 'alice') => enabled.podMemberAction(actor, pod.id, body);
  return { store, enabled, paused, pod, member, change, join };
}

test('paused Pod policy actions stop before identity or scope writes and leave legacy actions available', async () => {
  const { store, paused, pod, member, change } = await setup();
  const before = structuredClone(store.values);
  const identity = paused.identity;
  paused.identity = () => assert.fail('Policy rejection must precede identity lookup');
  const targetId = member.me;
  for (const body of [
    { action: 'visibility', visibility: 'public' }, { action: 'history', historyPolicy: 'since-joining' },
    { action: 'ackVisibility', version: 1 }, { action: 'moderator', enabled: true, targetId },
    { action: 'ban', targetId }, { action: 'unban', targetId },
  ]) {
    await assert.rejects(paused.podMemberAction('alice', pod.id, body), { status: 403, code: 'POD_POLICY_DISABLED' });
  }
  assert.deepEqual(store.values, before);
  paused.identity = identity;
  const renamed = await paused.podMemberAction('alice', pod.id, { action: 'rename', name: 'Saturday' });
  assert.equal(renamed.name, 'Saturday');
  assert.equal(renamed.podPolicyWritesEnabled, false);
  await paused.podMemberAction('alice', pod.id, { action: 'admin', targetId, enabled: true });
  assert.equal((await paused.getPod('bob', pod.id)).role, 'admin');
  await change({ action: 'admin', targetId, enabled: false });
  await paused.podMemberAction('alice', pod.id, { action: 'remove', targetId });
  await assert.rejects(paused.getPod('bob', pod.id), { status: 403 });
});

test('paused Pod detail hides policy controls and keeps membership history, bans and notices intact', async () => {
  const { store, enabled, paused, pod, member, change, join } = await setup();
  const targetId = member.me;
  await change({ action: 'history', historyPolicy: 'since-joining' });
  const published = await change({ action: 'visibility', visibility: 'public' });
  assert.equal(published.visibility, 'public');
  assert.equal(published.publicFromVersion, published.version);
  assert.equal(published.historyPolicy, 'since-joining');
  assert.equal(Object.hasOwn(published, 'podPolicyWritesEnabled'), false);
  for (const actor of ['alice', 'bob']) {
    const detail = await paused.getPod(actor, pod.id);
    assert.equal(detail.podPolicyWritesEnabled, false);
    for (const key of ['visibility', 'publicFromVersion', 'historyPolicy']) assert.equal(Object.hasOwn(detail, key), false);
  }
  const notice = { visibility: 'public', version: published.version };
  assert.deepEqual((await paused.getPod('bob', pod.id)).visibilityNotice, notice);
  assert.equal(Object.hasOwn((await paused.list('bob')).pods[0], 'visibilityNotice'), false);
  assert.deepEqual((await enabled.list('bob')).pods[0].visibilityNotice, notice);
  await change({ action: 'ackVisibility', version: notice.version }, 'bob');
  await change({ action: 'moderator', targetId, enabled: true });
  assert.equal((await paused.getPod('bob', pod.id)).moderator, true);
  await change({ action: 'ban', targetId });
  await assert.rejects(join('bob'), { status: 403, code: 'COMPETITION_ACCESS' });
  await change({ action: 'unban', targetId });
  const carol = await join('carol');
  assert.equal(carol.historyRestricted, true);
  const scope = await paused.readScope('pod', pod.id);
  assert.equal(scope.members[carol.me].historyFromVersion, carol.version);
  await store.update(scopePath('pod', pod.id), state => ({ ...state, historyPolicy: 'unknown' }));
  await assert.rejects(paused.getPod('carol', pod.id), { code: 'POD_HISTORY_UNAVAILABLE' });
});
