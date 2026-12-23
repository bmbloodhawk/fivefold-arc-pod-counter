import { captureNearbyStagingCohort, configuredNearbyAreas } from './community-nearby-staging.js';
import { captureNearbyHost, captureNearbyPlan } from './community-nearby-request-values.js';
import { exactPodListingShape } from './community-nearby-pod-listings.js';
import { digest } from './competition-values.js';
import { podVisibility } from './competitions.js';
import { podOwnership } from './pod-ownership.js';
import { challengeGeneration, challengeMemberId, challengeMembershipEpoch } from './pod-scoped-challenge-values.js';

// Advisory snapshot only. Authorization still belongs to the live services.
// Check the shared staging directory by exact leaves, never enumerate accounts.
async function seatsFor(competitions, podId, accounts) {
  // readScope can resume a pending deletion. observeScope never does.
  const scope = await competitions.observeScope('pod', podId);
  if (scope.id !== podId || scope.kind !== 'pod' || scope.deleted || podVisibility(scope) === 'hidden'
      || await competitions.store.read('competitions/directory/deletedScopes/' + podId + '.json') !== null) return null;
  const roster = Object.values(scope.members);
  if (roster.some(member => !['active', 'left', 'removed'].includes(member.status))) return null;
  const members = roster.filter(member => member.status === 'active');
  if (!members.length || members.length > accounts.size) return null;
  const identities = {}, seats = new Map();
  for (const member of members) {
    const identity = member.identityId;
    if (member.kind !== 'member' || !challengeMemberId(member.id) || scope.members[member.id] !== member
        || !['member', 'admin'].includes(member.role)
        || typeof identity !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(identity)) return null;
    const key = await competitions.store.read('competitions/directory/identities/' + identity + '/accountKey.json');
    const accountId = accounts.get(key);
    if (!accountId || seats.has(accountId) || await competitions.identity(accountId) !== identity
        || await competitions.store.read('competitions/directory/scopes/' + identity + '/' + podId + '.json') !== true) return null;
    identities[identity] = { accountKey: key };
    seats.set(accountId, member);
  }
  const policy = podOwnership(scope, { identities });
  if (policy.needsReview || !policy.ownerId || !eligible(scope.members[policy.ownerId])) return null;
  return seats;
}

function eligible(member) {
  return member && !member.scopedChallengeErased && (member.scopedChallenge == null
    || exactPodListingShape(member.scopedChallenge, ['generation', 'restricted'])
      && member.scopedChallenge.restricted === false && typeof member.scopedChallenge.generation === 'string'
      && /^[a-f0-9]{32}$/.test(member.scopedChallenge.generation));
}

async function scheduled(registry, podId, planId, seats) {
  const point = await registry.resolvePublished(podId, planId, undefined, true);
  if (point?.scope.kind !== 'meetup' || point.scope.podId !== podId
      || point.entry.kind !== 'meetup' || point.entry.id !== planId) return false;
  const accountId = point.scope.ownerId, host = seats.get(accountId);
  if (!eligible(host) || point.attendanceHost?.id !== host.id
      || point.attendanceHost.epoch !== challengeMembershipEpoch(host)) return false;
  const hostBinding = captureNearbyHost({ accountId, memberId: host.id, identityId: host.identityId,
    membershipEpoch: challengeMembershipEpoch(host), restrictionGeneration: challengeGeneration(host) });
  const { title, startsAt, timeZone, status } = point.entry.content;
  if (status !== 'scheduled' || startsAt <= Date.now()) return false;
  captureNearbyPlan({ podId, planId, planRevision: point.entry.revision, hostBinding,
    summary: { title, startsAt, timeZone, status } });
  return true;
}

export async function trialReadiness({ cohort, accountHistory, competitions, registry } = {}) {
  const result = { ready: false, accounts: 0, pods: 0, plans: 0 };
  try {
    const scope = captureNearbyStagingCohort(cohort);
    if (!scope || !configuredNearbyAreas(scope.areas)?.syntheticOnly) return result;
    const accounts = new Map(), pods = new Map();
    for (const { providerSubject, accountId } of scope.accounts) {
      if (await accountHistory.existingAccount(providerSubject) === accountId
          && await accountHistory.isAccountAvailable(accountId) === true) {
        accounts.set(digest(accountId), accountId);
        result.accounts++;
      }
    }
    if (result.accounts !== scope.accounts.length || competitions.podOwnershipEnabled !== true) return result;
    for (const id of scope.pods) {
      const seats = await seatsFor(competitions, id, accounts);
      if (seats) { pods.set(id, seats); result.pods++; }
    }
    for (const { podId, planId } of scope.plans) {
      if (pods.has(podId) && await scheduled(registry, podId, planId, pods.get(podId))) result.plans++;
    }
    result.ready = result.pods === scope.pods.length && result.plans === scope.plans.length;
  } catch {
    // Report verified counts only, never raw exceptions, subjects or content.
  }
  return result;
}
