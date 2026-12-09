import { cleanText, competitionError, digest } from './competition-values.js';

export const podToPlayerChallengeKind = 'pod-to-player-challenge';
const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length
  && fields.every(field => Object.hasOwn(value, field));
const pod = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const invalid = () => competitionError('Invalid group request.', 400, 'GROUP_CONTENT_INPUT');

export function captureChallengeAccount(value) {
  if (!exact(value, ['kind', 'accountId', 'subjectKey', 'privateLabel']) || value.kind !== 'account'
    || !account(value.accountId) || value.subjectKey !== digest(value.accountId)) throw invalid();
  try { if (cleanText(value.privateLabel, 'Private label', 24) !== value.privateLabel) throw invalid(); }
  catch { throw invalid(); }
  return { kind: value.kind, accountId: value.accountId, subjectKey: value.subjectKey, privateLabel: value.privateLabel };
}

// The recipient has no Pod/member identity. sourcePodId names only the actual
// canonical point's lifecycle root, shared by both independently owned refs.
export function capturePodToPlayerReference(value) {
  const sender = value?.role === 'sender';
  const participant = sender ? ['podId', 'memberId', 'identityId', 'subjectKey'] : ['sourcePodId', 'accountId', 'subjectKey'];
  if (!exact(value, ['kind', ...participant, 'challengeId', 'role', 'direction', 'actingSourcePodId'])
    || value.kind !== podToPlayerChallengeKind || value.direction !== 'pod-to-player'
    || !pod(value.actingSourcePodId) || !hash(value.subjectKey)
    || typeof value.challengeId !== 'string' || !/^challenge_[a-f0-9]{64}$/.test(value.challengeId)) throw invalid();
  if (sender) {
    if (value.podId !== value.actingSourcePodId || typeof value.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(value.memberId)
      || typeof value.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(value.identityId)) throw invalid();
    return { kind: value.kind, podId: value.podId, memberId: value.memberId, identityId: value.identityId, subjectKey: value.subjectKey,
      challengeId: value.challengeId, role: value.role, direction: value.direction, actingSourcePodId: value.actingSourcePodId };
  }
  if (value.role !== 'recipient' || value.sourcePodId !== value.actingSourcePodId
    || !account(value.accountId) || value.subjectKey !== digest(value.accountId)) throw invalid();
  return { kind: value.kind, sourcePodId: value.sourcePodId, accountId: value.accountId, subjectKey: value.subjectKey,
    challengeId: value.challengeId, role: value.role, direction: value.direction, actingSourcePodId: value.actingSourcePodId };
}

export const challengeLifecyclePod = value => value.kind === podToPlayerChallengeKind && value.role === 'recipient'
  ? value.sourcePodId : value.podId;

export function podToPlayerReference(point, role) {
  if (!['sender', 'recipient'].includes(role)) throw invalid();
  const { accountId, subjectKey } = point.recipient;
  return capturePodToPlayerReference({ kind: podToPlayerChallengeKind,
    ...(role === 'sender' ? point.sender : { sourcePodId: point.podId, accountId, subjectKey }),
    challengeId: point.id, role, direction: point.direction, actingSourcePodId: point.actingSourcePodId });
}

export function captureOwnedPodToPlayerChallenge(value, captureReplies) {
  const survivor = value?.state === 'participant-erased', recipient = value?.role === 'recipient';
  const identity = ['kind', 'id', 'podId', 'challengeId', 'role', 'replies', 'direction', 'actingSourcePodId'];
  if (!exact(value, [...identity, ...(survivor ? ['state'] : ['planId', 'planRevision', 'createdAt', ...(recipient ? ['declined', 'privateLabel'] : [])])])
    || value.kind !== podToPlayerChallengeKind || value.direction !== 'pod-to-player' || !pod(value.podId)
    || value.podId !== value.actingSourcePodId || typeof value.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(value.id)
    || typeof value.challengeId !== 'string' || !/^challenge_[a-f0-9]{64}$/.test(value.challengeId)
    || !['sender', 'recipient'].includes(value.role)) throw invalid();
  if (!survivor && (typeof value.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(value.planId)
    || !Number.isInteger(value.planRevision) || value.planRevision < 1 || value.planRevision > 128
    || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0 || value.createdAt > 8_640_000_000_000_000
    || recipient && typeof value.declined !== 'boolean')) throw invalid();
  if (!survivor && recipient) {
    try { if (cleanText(value.privateLabel, 'Private label', 24) !== value.privateLabel) throw invalid(); }
    catch { throw invalid(); }
  }
  const replies = captureReplies(value.replies);
  if (survivor && !replies.length || replies.some(row => !row.isMine)) throw invalid();
  return { ...value, replies };
}
