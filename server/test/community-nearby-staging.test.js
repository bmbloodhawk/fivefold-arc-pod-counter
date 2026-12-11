import assert from 'node:assert/strict';
import test from 'node:test';
import { nearbyStagingCohortFromEnvironment, readNearbyStagingArea } from '../src/community-nearby-staging.js';

const cohort = {
  accounts: [{ providerSubject: 'fixture-host', accountId: 'acct_host' }, { providerSubject: 'fixture-guest', accountId: 'acct_guest' }],
  areas: ['fixture-salem'], pods: ['pod_fixture'], plans: [{ podId: 'pod_fixture', planId: 'plan_' + 'a'.repeat(64) }],
};
const env = {
  APP_ENV: 'staging', POD_CONVERSATION_MODE: 'on', POD_FEED_MODE: 'on', COMPETITIONS_ENABLED: 'true',
  POD_NEARBY_STAGING_MODE: 'on', POD_NEARBY_STAGING_COHORT: JSON.stringify(cohort),
};

test('Nearby staging startup requires all opt-ins and one valid fictional cohort', () => {
  assert.deepEqual(nearbyStagingCohortFromEnvironment(env), cohort);
  for (const override of [{ APP_ENV: 'production' }, { APP_ENV: 'test' }, { POD_CONVERSATION_MODE: 'privacy' },
    { POD_FEED_MODE: undefined }, { POD_FEED_MODE: 'off' }, { COMPETITIONS_ENABLED: undefined },
    { POD_NEARBY_STAGING_MODE: undefined }, { POD_NEARBY_STAGING_MODE: 'off' },
    { POD_NEARBY_STAGING_MODE: 'ON' }, { POD_NEARBY_STAGING_COHORT: '{bad' }, { POD_NEARBY_STAGING_COHORT: ' '.repeat(9000) }]) {
    assert.equal(nearbyStagingCohortFromEnvironment({ ...env, ...override }), null);
  }
  for (const override of [{ areas: ['fixture-unlisted'] }, { areas: ['fixture-salem', 'fixture-salem'] },
    { accounts: [cohort.accounts[0], { ...cohort.accounts[1], accountId: 'acct_host' }] },
    { accounts: [cohort.accounts[0], { ...cohort.accounts[1], providerSubject: 'fixture-host' }] },
    { accounts: Array.from({ length: 9 }, (_, i) => ({ providerSubject: 'fixture-' + i, accountId: 'acct_' + i })) },
    { plans: [{ ...cohort.plans[0], podId: 'pod_outside' }] }, { plans: [] }, { ignoresPrivacy: true }]) {
    assert.equal(nearbyStagingCohortFromEnvironment({ ...env, POD_NEARBY_STAGING_COHORT: JSON.stringify({ ...cohort, ...override }) }), null);
  }
});

test('staging area reads exactly the fixed points and only returns currently published points in that area', async () => {
  const ids = ['allowed', 'withdrawn', 'other-area'];
  const captured = { state: 'active', browseAreaId: 'fixture-salem' };
  const points = { allowed: captured, withdrawn: { state: 'active', browseAreaId: null },
    'other-area': { state: 'active', browseAreaId: 'fixture-salem-south' }, outside: captured };
  const reads = [];
  const result = await readNearbyStagingArea(new Set(ids), 'fixture-salem', async id => {
    reads.push(id); return points[id];
  });
  assert.deepEqual(reads, ids);
  assert.deepEqual(result, [['allowed', captured]]);
});
