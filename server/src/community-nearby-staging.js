import { nearbyFixtureAreas } from '../../client/nearby-areas.mjs';
import { nearbyAccountId } from './database-nearby-query.js';
import { exactPodListingShape as exact, podListingId } from './community-nearby-pod-listings.js';

export const nearbyStagingCohortLimit = 8;
const areaIds = new Set(nearbyFixtureAreas.map(area => area.id));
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
    || !areas.every(area => areaIds.has(area)) || !unique(areas) || !pods.every(podListingId) || !unique(pods)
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
