import assert from 'node:assert/strict';
import test from 'node:test';
import { findPlayingAreas, nearestPlayingArea } from '../../client/nearby-areas.mjs';
import { publicGameGuests, scopedPublicGames, configuredNearbyAreas, nearbyStagingCohortFromEnvironment, readNearbyStagingArea } from '../src/community-nearby-staging.js';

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

test('town matching chooses a nearby postal center and keeps the saved ID at town granularity', () => {
  const ids = ['us-or-keizer', 'us-or-salem', 'us-ma-salem'];
  const configured = { ...cohort, areas: ids };
  const settings = { ...env, POD_NEARBY_STAGING_COHORT: JSON.stringify(configured) };
  assert.deepEqual(nearbyStagingCohortFromEnvironment(settings), configured);
  assert.equal(nearbyStagingCohortFromEnvironment({ ...settings, APP_ENV: 'production' }), null);
  assert.equal(configuredNearbyAreas(['us-or-salem', 'fixture-salem']), null);
  assert.equal(configuredNearbyAreas(['us-or-unknown']), null);
  const { areas, syntheticOnly } = configuredNearbyAreas(ids);
  assert.equal(syntheticOnly, false);
  for (const key of ['97301', ' Salem, OR ', 'salem or']) assert.deepEqual(findPlayingAreas(areas, key).map(a => a.id), ['us-or-salem']);
  assert.equal(findPlayingAreas(areas, 'Salem').length, 2);
  assert.equal(nearestPlayingArea(areas, 44.94, -123.03), 'us-or-salem');
  // Neighboring postal areas overlap city limits. Choose the closer ZIP center.
  assert.equal(nearestPlayingArea(areas, 45.00, -123.02), 'us-or-salem');
  assert.equal(nearestPlayingArea(areas, 44.99, -123.03), 'us-or-keizer');
  for (const [lat, lon] of [[47, -120], [NaN, 0], [45, 237], [44, null]]) assert.equal(nearestPlayingArea(areas, lat, lon), null);
});

test('optional public venue and tournament links are scoped to one approved game each', () => {
  const first = cohort.plans[0], second = { ...first, planId: 'plan_' + 'b'.repeat(64) };
  const two = { ...cohort, plans: [first, second] };
  const game = { ...first, areaId: cohort.areas[0], venueCaption: 'Community hall', eventId: 'event_local' };
  const scope = scopedPublicGames(two, [game]);
  assert.deepEqual(scope.links, [{ ...first, eventId: game.eventId }]);
  assert.deepEqual(scope.areas[0].plans, [first]);
  assert.deepEqual(scope.plans, [{ ...first, venueCaption: game.venueCaption }]);
  assert.equal(scopedPublicGames(two, [game, { ...game, ...second }]), null);
  for (const change of [{ eventId: 'private' }, { venueCaption: '' }, { areaId: 'elsewhere' }, { logistics: 'unapproved' }]) {
    assert.equal(scopedPublicGames(two, [{ ...game, ...change }]), null);
  }
  assert.equal(publicGameGuests('production', scope, 'on'), null);
  assert.equal(publicGameGuests('staging', null, 'on'), null);
  assert.equal(publicGameGuests('staging', scope, 'true'), null);
  const access = publicGameGuests('staging', scope, 'on', { existingAccount() {}, isAccountAvailable() {} });
  assert.equal(access.accepts('fixture-host', 'acct_guest_2'), false);
  assert.equal(access.accepts('another', 'acct_host'), false);
});
