import { comePlayCaption } from './public-come-play.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { nearbyFixtureAreas, validNearbyAreas } from '../../client/nearby-areas.mjs';
import { nearbyAccountId } from './database-nearby-query.js';
import { exactPodListingShape as exact, podListingId } from './community-nearby-pod-listings.js';

export const nearbyStagingCohortLimit = 8;
// The complete public gazetteer stays on the server. Only the configured
// towns are shared, never any participant's saved location or coordinates.
let towns;
export function configuredNearbyAreas(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > nearbyStagingCohortLimit) return null;
  const synthetic = ids.every(id => nearbyFixtureAreas.some(area => area.id === id));
  if (!synthetic && !ids.every(id => typeof id === 'string' && id.startsWith('us-'))) return null;
  if (!synthetic && !towns) {
    const file = new URL('../static-data/nearby-towns.json.gz', import.meta.url);
    const rows = JSON.parse(gunzipSync(readFileSync(file), { maxOutputLength: 8_000_000 }));
    towns = new Map(rows.map(area => [area.id, area]));
  }
  const areas = ids.map(id => synthetic ? nearbyFixtureAreas.find(area => area.id === id) : towns.get(id));
  return validNearbyAreas(areas, synthetic) ? { areas, syntheticOnly: synthetic } : null;
}
const unique = values => new Set(values).size === values.length;
const bounded = (values, minimum = 1) => Array.isArray(values) && values.length >= minimum && values.length <= nearbyStagingCohortLimit;

export function captureNearbyStagingCohort(value) {
  if (!exact(value, ['accounts', 'areas', 'pods', 'plans']) || !bounded(value.accounts, 2)
    || !bounded(value.areas) || !bounded(value.pods) || !bounded(value.plans)) return null;
  const { accounts, areas, pods, plans } = value;
  if (!accounts.every(pair => exact(pair, ['providerSubject', 'accountId']) && typeof pair.providerSubject === 'string'
      && pair.providerSubject.length <= 128 && pair.providerSubject.trim() === pair.providerSubject && pair.providerSubject.length > 0
      && !/[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) && nearbyAccountId(pair.accountId))
    || !unique(accounts.map(pair => pair.providerSubject)) || !unique(accounts.map(pair => pair.accountId))
    || !configuredNearbyAreas(areas) || !pods.every(podListingId) || !unique(pods)
    || !plans.every(plan => exact(plan, ['podId', 'planId']) && pods.includes(plan.podId)
      && typeof plan.planId === 'string' && /^plan_[a-f0-9]{64}$/.test(plan.planId))
    || !unique(plans.map(plan => plan.podId + '/' + plan.planId))) return null;
  return structuredClone(value);
}

export function nearbyStagingCohortFromEnvironment(env) {
  const raw = env.POD_NEARBY_STAGING_COHORT;
  if (env.APP_ENV !== 'staging' || env.POD_NEARBY_STAGING_MODE !== 'on' || env.POD_CONVERSATION_MODE !== 'on'
    || env.POD_FEED_MODE !== 'on' || env.COMPETITIONS_ENABLED !== 'true' || typeof raw !== 'string' || raw.length > 8192) return null;
  try { return captureNearbyStagingCohort(JSON.parse(raw)); } catch { return null; }
}

// Staging testers have a fixed small roster. Point reads avoid area index
// dependencies and cannot load profiles or Pods outside that roster.
export async function readNearbyStagingArea(ids, areaId, read) {
  const points = await Promise.allSettled([...ids].map(async id => [id, await read(id)]));
  if (points.some(point => point.status === 'rejected')) throw new Error('Staging Nearby profile is unavailable.');
  return points.map(point => point.value).filter(([, point]) => point?.state === 'active' && point.browseAreaId === areaId);
}

// Public posting is a separate opt-in. A private scheduled game is never
// announced by configuration. Its current host must review and publish it.
export function scopedPublicGames(cohort, value) {
  if (!cohort || !bounded(value)) return null;
  const plans = [], links = [], areas = cohort.areas.map(areaId => ({ areaId, plans: [] }));
  for (const row of value) {
    const caption = Object.hasOwn(row ?? {}, 'venueCaption'), linked = Object.hasOwn(row ?? {}, 'eventId');
    if (!exact(row, ['podId', 'planId', 'areaId', ...(caption ? ['venueCaption'] : []), ...(linked ? ['eventId'] : [])])
      || caption && !comePlayCaption(row.venueCaption)
      || linked && (typeof row.eventId !== 'string' || !/^event_[A-Za-z0-9_-]{1,94}$/.test(row.eventId))) return null;
    const { podId, planId, areaId, venueCaption, eventId } = row, area = areas.find(a => a.areaId === areaId);
    if (!area || !cohort.plans.some(p => p.podId === podId && p.planId === planId)) return null;
    plans.push({ podId, planId, ...(caption ? { venueCaption } : {}) });
    area.plans.push({ podId, planId });
    if (linked) links.push({ podId, planId, eventId });
  }
  if (!unique(plans.map(row => row.podId + '/' + row.planId)) || !unique(links.map(row => row.eventId))) return null;
  return { accounts: cohort.accounts, plans, areas, links };
}

export function publicGamesFromEnvironment(env) {
  const raw = env.POD_COMMUNITY_PUBLIC_GAMES;
  if (env.APP_ENV !== 'staging' || env.POD_COMMUNITY_PUBLIC_MODE !== 'on' || typeof raw !== 'string' || raw.length > 4096) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

// A saved profile is the existing, available account behind the verified
// provider. A preferred name and a public introduction are both optional.
// Never let either half of a roster entry fall back to guest access.
export function publicGameGuests(appEnv, scope, mode, accountHistory) {
  if (appEnv !== 'staging' || !scope || !['on', 'withdraw-only'].includes(mode)) return null;
  const authority = new ExistingAccountAuthority({ accountHistory });
  const accepts = (subject, accountId) => !scope.accounts.some(pair =>
    pair.providerSubject === subject || pair.accountId === accountId);
  return {
    enabled: mode === 'on',
    accepts,
    async verify(subject, target) {
      const result = await authority.run(subject, target, {}, account => accepts(subject, account));
      return result.data;
    },
  };
}
