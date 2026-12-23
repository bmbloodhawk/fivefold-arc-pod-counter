import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { configuredNearbyAreas, nearbyStagingCohortFromEnvironment } from './community-nearby-staging.js';

function key(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === 32 && bytes.toString('base64url') === value ? bytes : null;
}

// Hash only a validated cohort. Keep array order significant, as for a JSON
// scope, but ignore object key order. The pin is configuration, never a login.
export function stagingScopePin({ accounts, areas, pods, plans }) {
  const snapshot = [accounts.map(a => [a.providerSubject, a.accountId]), areas, pods,
    plans.map(p => [p.podId, p.planId])];
  return 'sha256:' + createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

// The existing Nearby roster alone is not approval to join Social. Pin a
// second, explicitly approved snapshot so changing either closes the pilot.
// Never log or return the raw environment. Privacy survives removal of every
// pilot setting. Production has no Social option, including retention.
export function communitySocialStagingOptions(env) {
  if (env.APP_ENV !== 'staging') return {};
  // Pod receipts and cursors still cross workers while Social is paused.
  // Install both keys together or keep only the account privacy duties.
  const podAudienceReceiptKey = key(env.POD_COMMUNITY_AUDIENCE_KEY);
  const communityPodCursorKey = key(env.POD_COMMUNITY_CURSOR_KEY);
  if (!podAudienceReceiptKey || !communityPodCursorKey || podAudienceReceiptKey.equals(communityPodCursorKey)) return { communitySocialRehearsal: 'privacy' };
  const paused = { communitySocialRehearsal: 'privacy', podAudienceReceiptKey, communityPodCursorKey };
  if (env.POD_COMMUNITY_SOCIAL_MODE !== 'synthetic' || env.POD_COMMUNITY_PUBLIC_MODE === 'on'
    || env.POD_COMMUNITY_WEB_PUSH_MODE === 'on') return paused;
  const roster = nearbyStagingCohortFromEnvironment(env);
  const raw = env.POD_COMMUNITY_SOCIAL_SCOPE;
  if (!roster || !configuredNearbyAreas(roster.areas)?.syntheticOnly || typeof raw !== 'string' || raw.length > 8192) return paused;
  try {
    if (raw.startsWith('sha256:')) {
      if (raw !== stagingScopePin(roster)) return paused;
    } else if (!isDeepStrictEqual(JSON.parse(raw), roster)) return paused;
  } catch { return paused; }
  return { ...paused, communitySocialRehearsal: 'on' };
}
