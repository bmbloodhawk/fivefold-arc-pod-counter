import { digest } from './competition-values.js';

export const challengePolicyKind = 'pod-challenge-policy';
const own = (value, key) => Object.hasOwn(value ?? {}, key) ? value[key] : undefined;
export const challengeMemberId = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);
export const challengeRevision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const challengeGrantKey = (recipient, sender) => digest([recipient, sender]);
export const challengeGrant = (scope, recipient, sender) => own(scope.scopedChallengeGrants, challengeGrantKey(recipient, sender));
export const challengeGeneration = member => member.scopedChallenge?.generation ?? null;
export const challengeRestricted = member => member.scopedChallenge?.restricted === true;
export const challengeMembershipEpoch = member => member.membershipRevision ?? 0;
export const challengeContactAllowed = (recipient, sender, grant) => Boolean(grant?.enabled
  && recipient?.status === 'active' && sender?.status === 'active'
  && recipient.scopedChallengeErased !== true && sender.scopedChallengeErased !== true
  && !challengeRestricted(recipient) && !challengeRestricted(sender)
  && grant.recipient === recipient.id && grant.sender === sender.id
  && grant.recipientEpoch === challengeMembershipEpoch(recipient) && grant.senderEpoch === challengeMembershipEpoch(sender)
  && (grant.recipientGeneration ?? null) === challengeGeneration(recipient) && (grant.senderGeneration ?? null) === challengeGeneration(sender));

export function eraseChallengePolicy(scope, { memberId, identityId }) {
  const member = own(scope?.members, memberId);
  if (!member || member.identityId !== identityId || member.scopedChallengeErased === true) return scope;
  const next = structuredClone(scope);
  const grants = next.scopedChallengeGrants ?? {};
  for (const [key, grant] of Object.entries(grants)) {
    if (grant.sender === memberId || grant.recipient === memberId) delete grants[key];
  }
  if (!Object.keys(grants).length) delete next.scopedChallengeGrants;
  delete next.members[memberId].scopedChallenge;
  delete next.members[memberId].scopedChallengeConsentGeneration;
  // The canonical roster already retains this member ID. A nonpersonal fence
  // there stops a pre-erasure writer from restoring policy after cleanup.
  next.members[memberId].scopedChallengeErased = true;
  return next;
}

export function ownedChallengePolicy(scope, { podId, memberId, identityId, id }) {
  const member = own(scope?.members, memberId);
  if (!member || member.identityId !== identityId || member.scopedChallengeErased === true) return null;
  const grants = Object.values(scope.scopedChallengeGrants ?? {}).filter(grant => grant.recipient === memberId)
    .map(grant => ({ memberId: grant.sender, enabled: challengeContactAllowed(member, own(scope.members, grant.sender), grant) }));
  if (!member.scopedChallenge && !grants.length) return null;
  return captureOwnedChallengePolicy({ kind: challengePolicyKind, podId, id, restricted: challengeRestricted(member), grants });
}

export function captureOwnedChallengePolicy(row) {
  const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  if (!exact(row, ['kind', 'podId', 'id', 'restricted', 'grants']) || row.kind !== challengePolicyKind
    || typeof row.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(row.podId)
    || typeof row.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(row.id)
    || typeof row.restricted !== 'boolean' || !Array.isArray(row.grants) || row.grants.length > 32
    || !row.grants.every(grant => exact(grant, ['memberId', 'enabled']) && challengeMemberId(grant.memberId) && typeof grant.enabled === 'boolean')
    || new Set(row.grants.map(grant => grant.memberId)).size !== row.grants.length) throw new TypeError('Invalid owned challenge policy.');
  return { ...row, grants: row.grants.map(grant => ({ memberId: grant.memberId, enabled: grant.enabled })) };
}
