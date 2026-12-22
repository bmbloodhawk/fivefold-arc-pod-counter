import assert from 'node:assert/strict';
import test from 'node:test';
import { createWeeklyScheduleRequest } from './community-weekly-schedule.mjs';

function transport(t) {
  const lease = { status: 'authorized', targetAccountId: 'acct_a', sessionKey: {}, uid: 'a', profileEpoch: 1, hostEpoch: 1, viewGeneration: 1 };
  const calls = [], results = { 'weekly-schedule': { slots: null, revision: 0 } };
  const handle = createWeeklyScheduleRequest({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'token',
    async fetchImpl(path, init) {
      const operation = path.split('/').at(-1);
      assert.equal(path, '/api/community/social/' + operation);
      assert.equal(init.headers['x-account-target'], lease.targetAccountId);
      if (operation === 'capability') return Response.json({ enabled: true, syntheticOnly: true });
      calls.push({ operation, body: JSON.parse(init.body) });
      if (!results[operation]) throw new Error('Lost response');
      return Response.json({ targetAccountId: lease.targetAccountId, data: results[operation] });
    },
  }).open();
  t.after(handle.close);
  return { handle, lease, calls, results };
}

test('a private weekly schedule round trips ordered slots and rejects data outside its scope', async t => {
  const { handle, calls, results, lease } = transport(t);
  assert.deepEqual(await handle.week(), { slots: null, revision: 0 });
  for (const bad of [{ slots: ['sat-evening', 'sat-evening'] }, { slots: 'Monday' }, { slots: ['now'] },
    { slots: [], location: 'private' }, { slots: null, revision: -1 }, { slots: [], revision: Number.MAX_SAFE_INTEGER }]) {
    assert.throws(() => handle.setWeek({ revision: 0, ...bad }), { code: 'COMMUNITY_SOCIAL_INPUT' });
  }
  const saved = { revision: 1, slots: ['mon-morning', 'sat-evening'] };
  results['set-weekly-schedule'] = saved;
  assert.deepEqual(await handle.setWeek({ revision: 0, slots: saved.slots.slice().reverse() }), saved);
  assert.deepEqual(calls, [{ operation: 'weekly-schedule', body: {} },
    { operation: 'set-weekly-schedule', body: { revision: 0, slots: saved.slots } }]);
  for (const bad of [{ revision: 0, slots: [] }, { ...saved, private: true }, { ...saved, slots: [false] }]) {
    results['weekly-schedule'] = bad;
    await assert.rejects(handle.week(), { code: 'COMMUNITY_SOCIAL_UNAVAILABLE' });
  }
  lease.profileEpoch++;
  await assert.rejects(handle.week(), { code: 'COMMUNITY_SOCIAL_STALE' });
});

test('a lost save retries the exact week and does not confuse no preference with clearing', async t => {
  const { handle, calls, results } = transport(t);
  const input = { revision: 2, slots: [] };
  results['set-weekly-schedule'] = { revision: 3, slots: null };
  await assert.rejects(handle.setWeek(input), { code: 'COMMUNITY_SOCIAL_UNKNOWN' });
  input.slots.push('sat-evening');
  results['set-weekly-schedule'] = { revision: 3, slots: [] };
  assert.deepEqual(await handle.retry(), { revision: 3, slots: [] });
  assert.deepEqual(calls[0], calls[1]);
  results['set-weekly-schedule'] = { revision: 4, slots: null };
  assert.deepEqual(await handle.setWeek({ revision: 3, slots: null }), { revision: 4, slots: null });
});
