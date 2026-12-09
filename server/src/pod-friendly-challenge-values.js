import { digest, competitionError } from './competition-values.js';
import { challengeMemberId, challengeRevision } from './pod-scoped-challenge-values.js';
import { captureGroupText } from './pod-group-store.js';
import { captureChallengeAccount, capturePodToPlayerReference, podToPlayerChallengeKind,
  podToPlayerReference, challengeLifecyclePod, captureOwnedPodToPlayerChallenge as captureAccountOwned } from './pod-to-player-challenge-values.js';

export const friendlyChallengeKind = 'pod-friendly-challenge';
export const playerToPodContactKind = 'pod-player-to-pod-contact';
export const playerToPodHandoffKind = 'pod-player-to-pod-handoff';
export const podToPodContactKind = 'pod-to-pod-contact';
export const podToPodHandoffKind = 'pod-to-pod-handoff';
export const friendlyChallengeId = value => typeof value === 'string' && /^challenge_[a-f0-9]{64}$/.test(value);
export const friendlyPlanId = value => typeof value === 'string' && /^plan_[a-f0-9]{64}$/.test(value);
export const friendlyPlanRevision = value => Number.isInteger(value) && value >= 1 && value <= 128;
export const friendlyRequestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
export const friendlyPodId = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
export const friendlyRole = value => ['sender', 'recipient'].includes(value);
export const friendlyTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
export const playerToPodRequestCode = value => typeof value === 'string' && /^pc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/.test(value);
export const playerToPodApprovalCode = value => typeof value === 'string' && /^pa1\.pod_[A-Za-z0-9_-]{1,100}\.[a-f0-9]{64}$/.test(value);
export const podToPodRequestCode = value => typeof value === 'string' && /^gc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/.test(value);
export const podToPodApprovalCode = value => typeof value === 'string' && /^ga1\.pod_[A-Za-z0-9_-]{1,100}\.[a-f0-9]{64}$/.test(value);
export const playerToPodHandoffKey = (podId, planId, kind = playerToPodHandoffKind) => digest([kind, podId, planId]);
export function friendlyRepresentation(value) {
  if (!Object.hasOwn(value ?? {}, 'direction') && !Object.hasOwn(value ?? {}, 'actingSourcePodId')) return {};
  if (!['pod-to-pod', 'pod-to-player'].includes(value.direction) || !friendlyPodId(value.actingSourcePodId)) throw invalid();
  return { direction: value.direction, actingSourcePodId: value.actingSourcePodId };
}
const limit = 40;

const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length
  && fields.every(field => Object.hasOwn(value, field));
export function capturePodToPodCursor(value, podId) {
  if (value === null || value === undefined) return null;
  try {
    if (!friendlyPodId(podId) || typeof value !== 'string' || value.length > 1400 || !/^fc2\.[A-Za-z0-9_-]+$/.test(value)) throw invalid();
    const row = JSON.parse(Buffer.from(value.slice(4), 'base64url').toString('utf8'));
    if (!exact(row, ['podId', 'direction', 'cursor']) || row.podId !== podId || row.direction !== 'pod-to-pod'
      || typeof row.cursor !== 'string' || row.cursor.length > 768 || !/^fc1\.[A-Za-z0-9_-]+$/.test(row.cursor)) throw invalid();
    const inner = JSON.parse(Buffer.from(row.cursor.slice(4), 'base64url').toString('utf8'));
    if (!exact(inner, ['podId', 'position', 'cross']) || inner.podId !== podId || inner.cross !== true
      || typeof inner.position !== 'string' || !/^gr1\.[A-Za-z0-9_-]+$/.test(inner.position)
      || podToPodCursorFor(row.cursor, podId) !== value) throw invalid();
    return row.cursor;
  } catch { throw invalid(); }
}
export function podToPodCursorFor(cursor, podId) {
  return cursor === null ? null : 'fc2.' + Buffer.from(JSON.stringify({ podId, direction: 'pod-to-pod', cursor })).toString('base64url');
}
export const friendlyMissing = () => competitionError('That Pod or group content is unavailable.', 404, 'GROUP_CONTENT_UNAVAILABLE');
const invalid = () => competitionError('Invalid group request.', 400, 'GROUP_CONTENT_INPUT');
const conflict = () => competitionError('Group access or content changed. Reopen the group before continuing.', 409, 'GROUP_CONTENT_CONFLICT');
const corrupt = () => competitionError('Group content is unavailable. Try again later.', 503, 'GROUP_CONTENT_STORAGE');
const full = () => competitionError('This challenge reached its reply limit.', 409, 'GROUP_CONTENT_LIMIT');
export const erasedFriendlyChallenge = () => ({ schemaVersion: 1, state: 'erased' });
export const friendlyChallengePath = (podId, id) => 'pod-friendly-challenges-v1/' + podId + '/' + id + '.json';
export const friendlyIdFor = (podId, sender, requestId, cross = false) => 'challenge_'
  + digest([podId, sender.subjectKey, requestId, ...(cross ? [['pod-to-pod', 'pod-to-player'].includes(cross) ? cross : 'player-to-pod'] : [])]);
const replyIdFor = (id, role, requestId) => 'challenge_reply_' + digest([id, role, requestId]);
export { replyIdFor as friendlyReplyIdFor };

function participant(value) {
  if (!exact(value, ['podId', 'memberId', 'identityId', 'subjectKey']) || !friendlyPodId(value.podId)
    || !challengeMemberId(value.memberId) || typeof value.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(value.identityId)
    || !challengeRevision(value.subjectKey)) throw invalid();
  return { podId: value.podId, memberId: value.memberId, identityId: value.identityId, subjectKey: value.subjectKey };
}

export function captureFriendlyChallengeScope(value) {
  if (value?.kind === podToPlayerChallengeKind) return capturePodToPlayerReference(value);
  const cross = Object.hasOwn(value ?? {}, 'canonicalPodId');
  const represented = friendlyRepresentation(value);
  if (represented.direction === 'pod-to-player') throw invalid();
  if (!exact(value, ['kind', 'podId', 'memberId', 'identityId', 'subjectKey', 'challengeId', 'role', ...(cross ? ['canonicalPodId'] : []), ...Object.keys(represented)])
    || ![friendlyChallengeKind, playerToPodContactKind, podToPodContactKind].includes(value.kind) || !friendlyChallengeId(value.challengeId)
    || !friendlyRole(value.role) || cross && !friendlyPodId(value.canonicalPodId) || !cross && value.kind !== friendlyChallengeKind) throw invalid();
  if (value.kind !== friendlyChallengeKind && (value.kind === podToPodContactKind) !== Boolean(represented.direction)) throw invalid();
  if (represented.direction && (!cross || (value.kind === friendlyChallengeKind
    ? represented.actingSourcePodId !== value.canonicalPodId
    : represented.actingSourcePodId === value.canonicalPodId
      || value.podId !== (value.role === 'sender' ? represented.actingSourcePodId : value.canonicalPodId)))) throw invalid();
  const { kind, challengeId, role, canonicalPodId, direction, actingSourcePodId, ...binding } = value;
  return { kind, ...participant(binding), challengeId, role, ...(cross ? { canonicalPodId } : {}), ...represented };
}

export function friendlyChallengeRef(record, role, kind = friendlyChallengeKind) {
  if (record.direction === 'pod-to-player') {
    if (kind !== friendlyChallengeKind) throw invalid();
    return podToPlayerReference(record, role);
  }
  return captureFriendlyChallengeScope({ kind, ...record[role], challengeId: record.id, role,
    ...(record.sender.podId !== record.recipient.podId ? { canonicalPodId: record.podId } : {}),
    ...friendlyRepresentation(record) });
}
export const friendlyCanonicalPod = ref => ref.canonicalPodId ?? challengeLifecyclePod(ref);

export function captureFriendlyChallengeIdentity(value) {
  const { podId, id, planId, planRevision, witness, sender, recipient, requestId } = value;
  const represented = friendlyRepresentation(value);
  if (!friendlyPodId(podId) || !friendlyChallengeId(id) || !friendlyPlanId(planId) || !friendlyPlanRevision(planRevision)
    || !challengeRevision(witness) || !friendlyRequestId(requestId)) throw invalid();
  const account = represented.direction === 'pod-to-player';
  const author = participant(sender), target = account ? captureChallengeAccount(recipient) : participant(recipient);
  if (author.podId !== podId || author.podId === target.podId && author.memberId === target.memberId
    || author.identityId === target.identityId || author.subjectKey === target.subjectKey
    || represented.direction && (represented.actingSourcePodId !== podId || author.podId === target.podId)
    || friendlyIdFor(podId, author, requestId, represented.direction ?? author.podId !== target.podId) !== id) throw invalid();
  return { podId, id, planId, planRevision, witness, sender: author, recipient: target, requestId, ...represented };
}
export function capturePodToPlayerChallengeIdentity(value) {
  if (!exact(value, ['podId', 'id', 'planId', 'planRevision', 'witness', 'sender', 'recipient', 'requestId', 'direction', 'actingSourcePodId'])
    || value.direction !== 'pod-to-player') throw invalid();
  return captureFriendlyChallengeIdentity(value);
}

export function captureFriendlyUpdate(value) {
  if (!exact(value, ['globalEpoch', 'podEpoch', 'challengeEpoch'])
    || !Object.values(value).every(epoch => Number.isSafeInteger(epoch) && epoch >= 0)) throw corrupt();
  const { globalEpoch, podEpoch, challengeEpoch } = value;
  return { globalEpoch, podEpoch, challengeEpoch };
}
export function captureFriendlyChallengePoint(raw, podId, id) {
  if (raw === null || exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'erased') return raw;
  if (raw?.state === 'reserved') {
    if (!exact(raw, ['schemaVersion', 'state', 'intent']) || raw.schemaVersion !== 1 || !challengeRevision(raw.intent)) throw corrupt();
    return raw;
  }
  if (raw?.state === 'survivor') {
    if (!exact(raw, ['schemaVersion', 'state', 'version', 'owner', 'replies']) || raw.schemaVersion !== 1
      || !Number.isSafeInteger(raw.version) || raw.version < 2) throw corrupt();
    try {
      const owner = captureFriendlyChallengeScope(raw.owner), replies = captureFriendlyReplies(raw.replies);
      if (![friendlyChallengeKind, podToPlayerChallengeKind].includes(owner.kind) || friendlyCanonicalPod(owner) !== podId || owner.challengeId !== id
        || !replies.length || replies.some(reply => !reply.isMine)) throw corrupt();
      return { ...raw, owner, replies };
    } catch { throw corrupt(); }
  }
  const hasReplies = Object.hasOwn(raw ?? {}, 'replies'), declined = raw?.state === 'declined';
  const hasUpdate = Object.hasOwn(raw ?? {}, 'friendlyUpdate');
  if (!exact(raw, ['schemaVersion', 'state', 'version', 'admission', 'createdAt', ...(hasReplies ? ['replies'] : []),
    ...(hasUpdate ? ['friendlyUpdate'] : []), ...(declined ? ['declineRequestId'] : [])]) || raw.schemaVersion !== 1 || !['open', 'declined'].includes(raw.state)
    || !friendlyTime(raw.createdAt) || declined && !friendlyRequestId(raw.declineRequestId)) throw corrupt();
  let identity;
  try { identity = captureFriendlyChallengeIdentity(raw.admission); } catch { throw corrupt(); }
  if (identity.podId !== podId || identity.id !== id || hasUpdate && identity.recipient.podId !== podId) throw corrupt();
  const replies = raw.replies ?? {};
  if (!plain(replies) || Object.keys(replies).length > limit || raw.version !== Object.keys(replies).length + (declined ? 2 : 1)) throw corrupt();
  try {
    const revisions = new Set();
    for (const [key, row] of Object.entries(replies)) {
      if (!exact(row, ['id', 'role', 'requestId', 'text', 'createdAt', 'revision']) || row.id !== key || !friendlyRole(row.role)
        || !friendlyRequestId(row.requestId) || key !== replyIdFor(id, row.role, row.requestId) || !friendlyTime(row.createdAt)
        || !Number.isInteger(row.revision) || row.revision < 2 || row.revision > raw.version - (declined ? 1 : 0)
        || revisions.has(row.revision) || captureGroupText(row.text) !== row.text) throw corrupt();
      revisions.add(row.revision);
    }
  } catch { throw corrupt(); }
  return { schemaVersion: 1, state: raw.state, version: raw.version, ...identity, createdAt: raw.createdAt,
    ...(hasReplies ? { replies } : {}), ...(hasUpdate ? { friendlyUpdate: captureFriendlyUpdate(raw.friendlyUpdate) } : {}),
    ...(declined ? { declineRequestId: raw.declineRequestId } : {}) };
}

export function encodeFriendlyChallengePoint(point) {
  if (!point || !['open', 'declined'].includes(point.state)) return point;
  const { schemaVersion, state, version, createdAt, replies, declineRequestId, friendlyUpdate } = point;
  return { schemaVersion, state, version, admission: captureFriendlyChallengeIdentity(point), createdAt,
    ...(replies ? { replies } : {}), ...(declineRequestId ? { declineRequestId } : {}),
    ...(friendlyUpdate ? { friendlyUpdate: captureFriendlyUpdate(friendlyUpdate) } : {}) };
}

export function reserveFriendlyChallengePoint(current, identity) {
  if (current && !['reserved', 'open'].includes(current.state)) throw friendlyMissing();
  const intent = digest(identity);
  if (current) {
    const saved = current.state === 'reserved' ? current.intent : digest(captureFriendlyChallengeIdentity(current));
    if (saved !== intent) throw conflict();
    return current;
  }
  return { schemaVersion: 1, state: 'reserved', intent };
}

export function publishFriendlyChallengePoint(current, identity, now, friendlyUpdate) {
  if (!current) throw friendlyMissing();
  const reserved = reserveFriendlyChallengePoint(current, identity);
  if (reserved.state === 'open') return reserved;
  if (!friendlyTime(now)) throw corrupt();
  return { schemaVersion: 1, state: 'open', version: 1, ...identity, createdAt: now,
    ...(friendlyUpdate ? { friendlyUpdate: captureFriendlyUpdate(friendlyUpdate) } : {}) };
}

export function changeFriendlyChallengePoint(current, { operation, role, requestId, text, now }) {
  if (!current || !['open', 'declined'].includes(current.state)) throw friendlyMissing();
  if (operation === 'decline') {
    if (role !== 'recipient') throw friendlyMissing();
    if (current.state === 'declined') {
      if (current.declineRequestId !== requestId) throw friendlyMissing();
      return current;
    }
    return { ...current, state: 'declined', version: current.version + 1, declineRequestId: requestId };
  }
  if (current.state !== 'open') throw friendlyMissing();
  const id = replyIdFor(current.id, role, requestId);
  const saved = current.replies?.[id];
  if (saved) {
    if (saved.text !== text) throw conflict();
    return current;
  }
  if (Object.keys(current.replies ?? {}).length >= limit) throw full();
  if (!friendlyTime(now)) throw corrupt();
  const revision = current.version + 1, row = { id, role, requestId, text, createdAt: now, revision };
  return { ...current, version: revision, replies: { ...current.replies, [id]: row } };
}
export const friendlyReply = (point, role, requestId) => projectReply(point.replies?.[replyIdFor(point.id, role, requestId)], role);
function projectReply(row, role) {
  return { id: row.id, text: row.text, createdAt: row.createdAt, isMine: row.role === role };
}
const orderedReplies = point => Object.values(point.replies ?? {}).sort((a, b) => a.revision - b.revision);
export const friendlyReplies = (point, role) => orderedReplies(point).map(row => projectReply(row, role));
export function redactFriendlyChallenge(point, erased, podErased) {
  if (!point || podErased || ['erased', 'reserved'].includes(point.state)) return erasedFriendlyChallenge();
  if (point.state === 'survivor') {
    if (point.owner.role !== erased.role) return point;
    if (digest(point.owner) !== digest(erased)) throw corrupt();
    return erasedFriendlyChallenge();
  }
  if (digest(friendlyChallengeRef(point, erased.role)) !== digest(erased)) throw corrupt();
  const role = erased.role === 'sender' ? 'recipient' : 'sender';
  const replies = orderedReplies(point).filter(row => row.role === role).map(row => projectReply(row, role));
  if (!replies.length) return erasedFriendlyChallenge();
  return { schemaVersion: 1, state: 'survivor', version: point.version + 1, owner: friendlyChallengeRef(point, role), replies };
}

export function redactedFriendlyExport(value) {
  const { kind, id, podId, challengeId, role, replies } = value;
  return replies.length ? { kind, id, podId: kind === podToPlayerChallengeKind ? value.sourcePodId ?? podId : podId,
    challengeId, role, state: 'participant-erased', replies, ...friendlyRepresentation(value) } : null;
}

export function ownedFriendlyChallenge(point, role, refId) {
  if (point.state === 'survivor') return redactedFriendlyExport({ ...point.owner, id: refId, replies: point.replies });
  return {
    kind: point.direction === 'pod-to-player' ? podToPlayerChallengeKind : friendlyChallengeKind,
    id: refId, podId: point.direction === 'pod-to-player' ? point.podId : point[role].podId, challengeId: point.id, planId: point.planId,
    planRevision: point.planRevision, role, createdAt: point.createdAt,
    ...friendlyRepresentation(point),
    ...(role === 'recipient' ? { declined: point.state === 'declined' } : {}),
    ...(point.direction === 'pod-to-player' && role === 'recipient' ? { privateLabel: point.recipient.privateLabel } : {}),
    replies: orderedReplies(point).filter(row => row.role === role).map(row => projectReply(row, role)),
  };
}

export function captureOwnedPlayerToPodContact(value) {
  const represented = friendlyRepresentation(value);
  if (represented.direction === 'pod-to-player') throw invalid();
  if (!exact(value, ['kind', 'id', 'podId', 'enabled', ...Object.keys(represented)]) || value.kind !== (represented.direction ? podToPodContactKind : playerToPodContactKind) || !friendlyPodId(value.podId)
    || typeof value.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(value.id) || typeof value.enabled !== 'boolean') throw invalid();
  return { ...value };
}

export function capturePlayerToPodHandoffScope(value) {
  const represented = friendlyRepresentation(value);
  if (represented.direction === 'pod-to-player') throw invalid();
  if (!exact(value, ['kind', 'podId', 'memberId', 'identityId', 'subjectKey', 'planId', ...Object.keys(represented)]) || value.kind !== (represented.direction ? podToPodHandoffKind : playerToPodHandoffKind)
    || represented.direction && represented.actingSourcePodId !== value.podId
    || !friendlyPlanId(value.planId)) throw invalid();
  const { kind, planId, direction, actingSourcePodId, ...binding } = value;
  return { kind, ...participant(binding), planId, ...represented };
}

export function captureOwnedPlayerToPodHandoff(value) {
  const represented = friendlyRepresentation(value);
  if (represented.direction === 'pod-to-player') throw invalid();
  if (!exact(value, ['kind', 'id', 'podId', 'planId', 'planRevision', ...Object.keys(represented)]) || value.kind !== (represented.direction ? podToPodHandoffKind : playerToPodHandoffKind)
    || represented.direction && represented.actingSourcePodId !== value.podId
    || typeof value.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(value.id) || !friendlyPodId(value.podId)
    || !friendlyPlanId(value.planId) || !friendlyPlanRevision(value.planRevision)) throw invalid();
  return { ...value };
}

export function captureFriendlyReply(row) {
  if (!exact(row, ['id', 'text', 'createdAt', 'isMine']) || typeof row.id !== 'string' || !/^challenge_reply_[a-f0-9]{64}$/.test(row.id)
    || !friendlyTime(row.createdAt) || typeof row.isMine !== 'boolean' || captureGroupText(row.text) !== row.text) throw invalid();
  return { id: row.id, text: row.text, createdAt: row.createdAt, isMine: row.isMine };
}
export function captureFriendlyReplies(rows) {
  if (!Array.isArray(rows) || rows.length > limit || new Set(rows.map(row => row?.id)).size !== rows.length) throw invalid();
  return rows.map(captureFriendlyReply);
}
export const captureOwnedPodToPlayerChallenge = value => captureAccountOwned(value, captureFriendlyReplies);
export function captureOwnedFriendlyChallenge(value) {
  const represented = friendlyRepresentation(value);
  if (represented.direction === 'pod-to-player') throw invalid();
  if (value?.state === 'participant-erased') {
    if (!exact(value, ['kind', 'id', 'podId', 'challengeId', 'role', 'state', 'replies', ...Object.keys(represented)]) || value.kind !== friendlyChallengeKind
      || typeof value.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(value.id) || !friendlyPodId(value.podId)
      || !friendlyChallengeId(value.challengeId) || !friendlyRole(value.role)) throw invalid();
    const replies = captureFriendlyReplies(value.replies);
    if (!replies.length || replies.some(row => !row.isMine)) throw invalid();
    return { ...value, replies };
  }
  if (!exact(value, ['kind', 'id', 'podId', 'challengeId', 'planId', 'planRevision', 'role', 'createdAt', 'replies',
    ...(value?.role === 'recipient' ? ['declined'] : []), ...Object.keys(represented)])
    || value.kind !== friendlyChallengeKind || typeof value.id !== 'string' || !/^ref_[a-f0-9]{64}$/.test(value.id)
    || !friendlyPodId(value.podId) || !friendlyChallengeId(value.challengeId) || !friendlyPlanId(value.planId)
    || !friendlyPlanRevision(value.planRevision) || !friendlyTime(value.createdAt) || !friendlyRole(value.role)
    || value.role === 'recipient' && typeof value.declined !== 'boolean') throw invalid();
  const replies = captureFriendlyReplies(value.replies);
  if (replies.some(row => !row.isMine)) throw invalid();
  return { ...value, replies };
}
