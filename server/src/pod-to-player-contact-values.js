import { cleanText, competitionError, digest } from './competition-values.js';

export const podToPlayerHandoffKind = 'pod-to-player-handoff';
export const podToPlayerContactKind = 'pod-to-player-contact';
const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
export const handoffHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const handoffSecret = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const invalid = () => competitionError('Invalid group request.', 400, 'GROUP_CONTENT_INPUT');

export function capturePodToPlayerHandoffAttempt(value) {
  if (!exact(value, ['authority', 'secret', 'expectedVersion'])) throw invalid();
  const { authority, secret, expectedVersion } = value;
  if (!handoffHash(authority) || !handoffSecret(secret) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) throw invalid();
  return { authority, secret, expectedVersion };
}

// This source-only reference is also the immutable handoff identity. Mutable
// source authority and random code generations never consume registry slots.
export function capturePodToPlayerHandoff(value) {
  if (!exact(value, ['kind', 'podId', 'memberId', 'identityId', 'subjectKey', 'direction', 'hostIncarnation', 'planId', 'planRevision'])
    || value.kind !== podToPlayerHandoffKind || value.direction !== 'pod-to-player'
    || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
    || typeof value.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(value.memberId)
    || typeof value.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(value.identityId)
    || !handoffHash(value.subjectKey) || !handoffHash(value.hostIncarnation)
    || typeof value.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(value.planId)
    || !Number.isInteger(value.planRevision) || value.planRevision < 1 || value.planRevision > 128) throw invalid();
  const { kind, podId, memberId, identityId, subjectKey, direction, hostIncarnation, planId, planRevision } = value;
  return { kind, podId, memberId, identityId, subjectKey, direction, hostIncarnation, planId, planRevision };
}
export function podToPlayerHandoffId(input) {
  const { kind, direction, podId, memberId, identityId, subjectKey, hostIncarnation, planId, planRevision } = capturePodToPlayerHandoff(input);
  return digest([kind, direction, { podId, memberId, identityId, subjectKey }, hostIncarnation, planId, planRevision]);
}
export function captureOwnedPodToPlayerHandoff(value) {
  if (!exact(value, ['kind', 'id', 'podId', 'planId', 'planRevision']) || value.kind !== podToPlayerHandoffKind
    || typeof value.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(value.id)
    || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
    || typeof value.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(value.planId)
    || !Number.isInteger(value.planRevision) || value.planRevision < 1 || value.planRevision > 128) throw invalid();
  const { kind, id, podId, planId, planRevision } = value;
  return { kind, id, podId, planId, planRevision };
}

export function capturePodToPlayerConsentIdentity(value) {
  if (!exact(value, ['source', 'recipient'])) throw invalid();
  const source = capturePodToPlayerHandoff(value.source), recipient = value.recipient;
  if (!exact(recipient, ['kind', 'accountId', 'subjectKey'])) throw invalid();
  const { kind, accountId, subjectKey } = recipient;
  if (kind !== 'account' || typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)
    || subjectKey !== digest(accountId) || subjectKey === source.subjectKey) throw invalid();
  return { source, recipient: { kind, accountId, subjectKey } };
}
export function podToPlayerContactId(input) {
  const { source, recipient } = capturePodToPlayerConsentIdentity(input);
  const { podId, memberId, identityId, subjectKey, hostIncarnation, planId, planRevision } = source;
  return digest([podToPlayerContactKind, 'pod-to-player', { podId, memberId, identityId, subjectKey }, hostIncarnation, planId, planRevision, recipient]);
}
export function capturePodToPlayerConsentReference(value) {
  const sender = value?.role === 'sender', fields = sender ? ['podId', 'memberId', 'identityId', 'subjectKey'] : ['sourcePodId', 'accountId', 'subjectKey'];
  if (!exact(value, ['kind', 'role', 'direction', ...fields, 'contactId']) || value.kind !== podToPlayerContactKind
    || value.direction !== 'pod-to-player' || !handoffHash(value.contactId) || !handoffHash(value.subjectKey)) throw invalid();
  const { kind, role, direction, contactId, subjectKey } = value;
  if (sender) {
    const { podId, memberId, identityId } = value;
    if (typeof podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)
      || typeof memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(memberId)
      || typeof identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(identityId)) throw invalid();
    return { kind, role, direction, podId, memberId, identityId, subjectKey, contactId };
  }
  const { sourcePodId, accountId } = value;
  if (role !== 'recipient' || typeof sourcePodId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(sourcePodId)
    || typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId) || subjectKey !== digest(accountId)) throw invalid();
  return { kind, role, direction, sourcePodId, accountId, subjectKey, contactId };
}
export function podToPlayerConsentReferences(input) {
  const identity = capturePodToPlayerConsentIdentity(input), contactId = podToPlayerContactId(identity);
  const { podId, memberId, identityId, subjectKey } = identity.source;
  return {
    sender: capturePodToPlayerConsentReference({ kind: podToPlayerContactKind, role: 'sender', direction: 'pod-to-player',
      podId, memberId, identityId, subjectKey, contactId }),
    recipient: capturePodToPlayerConsentReference({ kind: podToPlayerContactKind, role: 'recipient', direction: 'pod-to-player',
      sourcePodId: podId, accountId: identity.recipient.accountId, subjectKey: identity.recipient.subjectKey, contactId }),
  };
}
function consentLabel(value) {
  try { if (cleanText(value, 'Private label', 24) !== value) throw invalid(); }
  catch { throw invalid(); }
  return value;
}
export function capturePodToPlayerConsentAttempt(value) {
  if (!exact(value, ['privateLabel', 'enabled', 'authority', 'generation', 'expectedVersion', 'expectedGeneration'])) throw invalid();
  const { privateLabel, enabled, authority, generation, expectedVersion, expectedGeneration } = value;
  if (typeof enabled !== 'boolean' || !handoffHash(authority) || !handoffHash(generation)
    || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0
    || (expectedVersion === 0 ? expectedGeneration !== null : !handoffHash(expectedGeneration))) throw invalid();
  return { privateLabel: consentLabel(privateLabel), enabled, authority, generation, expectedVersion, expectedGeneration };
}
export function captureOwnedPodToPlayerConsent(value) {
  if (!exact(value, ['kind', 'id', 'sourcePodId', 'planId', 'planRevision', 'enabled', 'privateLabel']) || value.kind !== podToPlayerContactKind) throw invalid();
  const { kind, id, sourcePodId, planId, planRevision, enabled, privateLabel } = value;
  if (typeof id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(id)
    || typeof sourcePodId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(sourcePodId)
    || typeof planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(planId)
    || !Number.isInteger(planRevision) || planRevision < 1 || planRevision > 128 || typeof enabled !== 'boolean') throw invalid();
  return { kind, id, sourcePodId, planId, planRevision, enabled, privateLabel: consentLabel(privateLabel) };
}
