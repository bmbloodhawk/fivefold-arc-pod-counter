import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { retireFriendlyChallengeWork } from './community-friendly-challenge-delivery.js';
import { CommunityInboxStore } from './community-inbox-store.js';
import { mentionEnrollmentPath, mentionMemberKey, readMentionEnrollment } from './community-mention-delivery.js';
import { closeMeetupAnnouncementPod, closeMeetupAnnouncementRecipient, registerMeetupAnnouncementRecipient,
  confirmMeetupAnnouncementRecipient, readMeetupAnnouncementRecipient } from './community-meetup-announcement-index.js';
import { cleanText, competitionId, digest } from './competition-values.js';
import { scopePath } from './competitions.js';
import {
  captureFriendlyChallengeIdentity, capturePodToPlayerChallengeIdentity, captureFriendlyUpdate, captureFriendlyChallengeScope, captureFriendlyChallengePoint, changeFriendlyChallengePoint,
  encodeFriendlyChallengePoint, publishFriendlyChallengePoint, reserveFriendlyChallengePoint, erasedFriendlyChallenge, friendlyChallengeId, friendlyChallengeKind, friendlyChallengePath,
  friendlyCanonicalPod, friendlyChallengeRef, friendlyMissing, friendlyPodId, friendlyTime, ownedFriendlyChallenge, redactFriendlyChallenge,
  redactedFriendlyExport, playerToPodContactKind, captureOwnedPlayerToPodContact,
  playerToPodHandoffKind, playerToPodHandoffKey, friendlyPlanRevision, capturePlayerToPodHandoffScope, captureOwnedPlayerToPodHandoff,
  podToPodContactKind, podToPodHandoffKind, friendlyRepresentation, friendlyRequestId, friendlyRole,
} from './pod-friendly-challenge-values.js';
import { captureOwnedChallengePolicy, challengeGrant, challengeMemberId, challengePolicyKind, challengeRevision, eraseChallengePolicy, ownedChallengePolicy,
  challengeGeneration, challengeMembershipEpoch, challengeRestricted } from './pod-scoped-challenge-values.js';
import { PodGroupStore, readMemberHistoryPage, readMemberFeedPage, readMemberDiscussionPage, captureGroupDiscussions, captureGroupScope, captureGroupStage, captureRootVersion, capturePublicAudience, captureGroupChange, captureGroupPublication, captureGroupHistory, captureGroupId, captureGroupRemoval, captureGroupFeed, captureGroupComments, groupIdForScope, captureGroupText } from './pod-group-store.js';
import { createPlanParticipation } from './pod-plan-participation.js';
import { podToPlayerChallengeKind, challengeLifecyclePod } from './pod-to-player-challenge-values.js';
import { podToPlayerHandoffKind, capturePodToPlayerHandoff, capturePodToPlayerHandoffAttempt, podToPlayerContactKind,
  capturePodToPlayerConsentReference, capturePodToPlayerConsentIdentity, capturePodToPlayerConsentAttempt, podToPlayerConsentReferences } from './pod-to-player-contact-values.js';
import { PodToPlayerContactStore } from './pod-to-player-contact-store.js';
import { attendanceCapacity, attendancePositive, attendanceLogistics, attendanceStates, attendanceExternal, attendanceParticipant } from '../../client/pod-attendance-values.mjs';
import { captureStoryIntent, capturePublicStory, selectedStorySource } from './pod-game-story.js';
import { captureOwnedPodReport, isPodReportId, isPodReportReason, isPodReportRevision, podReportKinds } from '../../client/pod-report-values.mjs';
import { PodPublicListings, capturePodListingReference, capturePodPublisherBinding, captureOwnedPodListing, podListingKind } from './community-nearby-pod-listings.js';
import { NearbyRequests } from './community-nearby-request-store.js';
import { NearbyPodReports } from './community-nearby-pod-reports.js';
import { nearbyRequestKind, nearbyRequestId, captureNearbyRequestReference, nearbyRequestAuthorRoot, nearbyRequestPodRoot, nearbyAuthorRoot, nearbyPodRoot,
  nearbyRequestReferencePod, nearbyRequestReferences, classifyNearbyRequestReference, ownedNearbyRequest } from './community-nearby-request-values.js';
import { PrivateFollows, privateFollowKind, capturePrivateFollowReference, privateFollowReferences,
  privateFollowRoot, isPrivateFollowRoot, ownedPrivateFollow } from './private-follows.js';
import { PublicComePlay, comePlayId, publicComePlayKind, captureComePlayReference, comePlayIdFor, ownedComePlay } from './public-come-play.js';
import { createComePlayReportRepository } from './public-come-play-report-service.js';
import { beginReadInvalidation, watchPendingRead } from './pending-read.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const ownerId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const podId = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const bucketId = value => typeof value === 'string' && /^b_[a-f0-9]{2}$/.test(value);
const referenceId = value => typeof value === 'string' && /^ref_[a-f0-9]{64}$/.test(value);
class RegistryError extends Error {
  constructor(code, status, message) { super(message); this.code = `GROUP_REGISTRY_${code}`; this.status = status; }
}
const invalid = () => new RegistryError('INPUT', 400, 'Invalid group registry input.');
const closed = () => new RegistryError('CLOSED', 409, 'Group content enrollment is closed or unavailable.');
const corrupt = () => new RegistryError('STORAGE', 503, 'Group content cleanup or enrollment could not be confirmed.');
const full = () => new RegistryError('LIMIT', 409, 'Group registry storage capacity was reached.');
const unavailableContent = () => Object.assign(new Error('That group content is unavailable.'), { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' });
const removedParent = () => Object.assign(new Error('That parent post was removed.'), { status: 409, code: 'GROUP_CONTENT_ERASED' });
const io = async operation => { try { return await operation(); } catch (error) { throw error instanceof RegistryError ? error : corrupt(); } };
const terminal = () => ({ schemaVersion: 1, state: 'closed' });
const removed = (namespace, id, peer, cross) => ({ state: 'erased', peer, ...(cross ? { cross } : {}), binding: hash({ namespace, id, peer, ...(cross ? { cross } : {}) }) });
const sorted = map => Object.fromEntries(Object.keys(map).sort().map(key => [key, map[key]]));
// Reuse the point's exact private input/binding schema; registry admission and
// lifecycle authority remain separate from the point's state transitions.
const participation = createPlanParticipation({ hash, invalid, conflict: closed, erased: closed, corrupt, full });

function scope(input) {
  if (input?.kind === publicComePlayKind) {
    try { return captureComePlayReference(input); } catch { throw invalid(); }
  }
  if (input?.kind === privateFollowKind) {
    try { return capturePrivateFollowReference(input); } catch { throw invalid(); }
  }
  if (input?.kind === nearbyRequestKind) {
    try { return captureNearbyRequestReference(input); } catch { throw invalid(); }
  }
  if (input?.kind === podListingKind) {
    try { return capturePodListingReference(input); } catch { throw invalid(); }
  }
  if (input?.kind === podToPlayerContactKind) {
    try { return capturePodToPlayerConsentReference(input); } catch { throw invalid(); }
  }
  if (input?.kind === podToPlayerHandoffKind) {
    try { return capturePodToPlayerHandoff(input); } catch { throw invalid(); }
  }
  if (input?.kind === podToPlayerChallengeKind) {
    try { return captureFriendlyChallengeScope(input); } catch { throw invalid(); }
  }
  if ([playerToPodHandoffKind, podToPodHandoffKind].includes(input?.kind)) {
    try { return capturePlayerToPodHandoffScope(input); } catch { throw invalid(); }
  }
  if (crossKinds.includes(input?.kind)) {
    try { return captureFriendlyChallengeScope(input); } catch { throw invalid(); }
  }
  if (input?.kind === challengePolicyKind) {
    if (!exact(input, ['kind', 'podId', 'memberId', 'identityId', 'subjectKey']) || !podId(input.podId)
      || !challengeMemberId(input.memberId) || typeof input.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(input.identityId)
      || !challengeRevision(input.subjectKey)) throw invalid();
    const { kind, podId: id, memberId, identityId, subjectKey } = input;
    return { kind, podId: id, memberId, identityId, subjectKey };
  }
  if (['meetup-announcement-recipient', 'friendly-challenge-update-recipient'].includes(input?.kind)) {
    if (!exact(input, ['kind', 'podId', 'ownerId']) || !podId(input.podId) || !ownerId(input.ownerId)) throw invalid();
    return { kind: input.kind, podId: input.podId, ownerId: input.ownerId };
  }
  if (input?.kind === 'mention-recipient') {
    if (!exact(input, ['kind', 'podId', 'ownerId', 'memberKey']) || !podId(input.podId) || !ownerId(input.ownerId)
      || typeof input.memberKey !== 'string' || !/^[a-f0-9]{64}$/.test(input.memberKey)) throw invalid();
    return { kind: input.kind, podId: input.podId, ownerId: input.ownerId, memberKey: input.memberKey };
  }
  if (input?.kind === 'pod-report') {
    if (!exact(input, ['kind', 'podId', 'ownerId', 'requestId']) || !podId(input.podId) || !ownerId(input.ownerId)
      || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)) throw invalid();
    return { kind: 'pod-report', podId: input.podId, ownerId: input.ownerId, requestId: input.requestId };
  }
  try { return input?.kind === 'plan-participation' ? participation.owned(input) : captureGroupScope(input); } catch { throw invalid(); }
}
export function captureMemberLive(input, entry = false) {
  if (typeof entry !== 'boolean' || !plain(input) || !['conversation', 'feed', 'discussions'].includes(input.surface)
    || !exact(input, ['podId', 'surface', ...(entry ? ['kind', 'id'] : []), ...(Object.hasOwn(input, 'parentId') ? ['parentId'] : [])])) throw invalid();
  pod(input.podId);
  const hasParent = Object.hasOwn(input, 'parentId');
  if (hasParent) {
    if (!['feed', 'discussions'].includes(input.surface) || typeof input.parentId !== 'string') throw invalid();
    captureGroupComments(input.podId, input.parentId, { limit: 1 });
  }
  if (entry) {
    const value = captureGroupId({ podId: input.podId, id: input.id, ...(hasParent ? { parentId: input.parentId } : {}) });
    if (value.kind !== input.kind || !(input.surface === 'discussions' ? ['post', 'message', 'meetup', 'comment']
      : input.surface === 'feed' ? ['post', 'comment'] : ['message', 'meetup']).includes(value.kind)) throw invalid();
  }
  return { podId: input.podId, surface: input.surface, ...(entry ? { kind: input.kind, id: input.id } : {}), ...(hasParent ? { parentId: input.parentId } : {}) };
}
function author(owner) { if (!ownerId(owner)) throw invalid(); return `author_${hash(owner)}`; }
// Admins know a current roster identity and its existing competition digest.
// Keep this index separate from authored content and merge it in owned export.
const policyAuthor = key => `author_${hash({ challengePolicy: key })}`;
const contactKinds = [playerToPodContactKind, podToPodContactKind];
const handoffKinds = [playerToPodHandoffKind, podToPodHandoffKind];
const crossKinds = [friendlyChallengeKind, ...contactKinds];
const privateChallengeKinds = [challengePolicyKind, podToPlayerChallengeKind, podToPlayerHandoffKind, podToPlayerContactKind, ...handoffKinds, ...crossKinds];
const threadKinds = [friendlyChallengeKind, podToPlayerChallengeKind];
const authorOf = value => value.kind === privateFollowKind ? privateFollowRoot(value.ownerId, value.role)
  : value.kind === nearbyRequestKind ? nearbyRequestAuthorRoot(value.ownerId)
  : privateChallengeKinds.includes(value.kind) ? policyAuthor(value.subjectKey) : author(value.ownerId);
// Only the outgoing reference needs a Pod cleanup entry. It belongs to
// the existing private Nearby lifecycle, never the Pod discussion index.
const lifecyclePod = value => value.kind === privateFollowKind
  ? (value.podId && value.role === 'outgoing' ? nearbyRequestPodRoot(value.podId) : null)
  : value.kind === nearbyRequestKind ? (nearbyRequestReferencePod(value) ? nearbyRequestPodRoot(nearbyRequestReferencePod(value)) : null)
  : value.kind === podToPlayerContactKind
  ? value.role === 'recipient' ? value.sourcePodId : value.podId : challengeLifecyclePod(value);
const challengeAccountPath = value => 'pod-challenge-contact-accounts-v1/' + value.podId + '/' + value.subjectKey + '.json';
function contactAccountRecord(raw, key) {
  if (raw === null || isDeepStrictEqual(raw, terminal())) return raw;
  if (!exact(raw, ['accountId']) || !ownerId(raw.accountId) || digest(raw.accountId) !== key) throw corrupt();
  return raw;
}
function pod(pod) { if (!podId(pod)) throw invalid(); return pod; }
const publicTextGuard = id => 'nearby-public-text/' + id;
function publicHideTarget(podId, owner, target) {
  if (!ownerId(owner) || !exact(target, ['postId', 'postRef', 'reportId'])) throw invalid();
  const { postId, postRef, reportId } = target;
  if (typeof postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(postId)
    || typeof postRef !== 'string' || !/^[a-f0-9]{64}$/.test(postRef)
    || typeof reportId !== 'string' || !/^nearby_pod_report_[a-f0-9]{64}$/.test(reportId)) throw invalid();
  return { postId, postRef, receipt: hash(['nearby-public-hide-v1', pod(podId), owner, postId, postRef, reportId]) };
}
const refKey = value => `ref_${hash(value)}`;
const authorKey = value => typeof value === 'string' && /^author_[a-f0-9]{64}$/.test(value);
const contactKind = value => value.direction === 'pod-to-pod' ? podToPodContactKind : playerToPodContactKind;
const crossAnchor = value => ({ kind: value.kind, canonicalPodId: value.canonicalPodId, challengeId: value.challengeId, ...friendlyRepresentation(value) });
const crossPointPath = ({ kind, canonicalPodId, challengeId }) => kind === friendlyChallengeKind
  ? friendlyChallengePath(canonicalPodId, challengeId) : `${kind === podToPodContactKind ? 'pod-to-pod-contacts-v1' : 'pod-player-to-pod-contacts-v1'}/${canonicalPodId}/${challengeId}.json`;
const crossCleanupPath = ({ kind, canonicalPodId, challengeId }) => `pod-cross-challenge-cleanup-v1/${kind}/${canonicalPodId}/${challengeId}.json`;
function validCrossAnchor(value) {
  try {
    const represented = friendlyRepresentation(value);
    return exact(value, ['kind', 'canonicalPodId', 'challengeId', ...Object.keys(represented)]) && crossKinds.includes(value.kind)
      && represented.direction !== 'pod-to-player'
      && friendlyPodId(value.canonicalPodId) && friendlyChallengeId(value.challengeId)
      && (value.kind === friendlyChallengeKind || (value.kind === podToPodContactKind) === Boolean(represented.direction))
      && (!represented.direction || value.kind !== friendlyChallengeKind || represented.actingSourcePodId === value.canonicalPodId);
  } catch { return false; }
}
function crossCleanupRecord(raw, anchor) {
  if (raw === null || isDeepStrictEqual(raw, terminal())) return raw;
  if (!exact(raw, ['sender', 'recipient', 'binding']) || ![raw.sender, raw.recipient].every(tuple => exact(tuple, ['podId', 'author', 'id'])
    && friendlyPodId(tuple.podId) && authorKey(tuple.author) && referenceId(tuple.id))
    || raw.sender.podId === raw.recipient.podId || raw.sender.author === raw.recipient.author || raw.sender.id === raw.recipient.id
    || (anchor.kind === friendlyChallengeKind ? raw.sender : raw.recipient).podId !== anchor.canonicalPodId
    || raw.binding !== hash({ anchor, sender: raw.sender, recipient: raw.recipient })) throw corrupt();
  return raw;
}
function crossContactRecord(raw, expected) {
  if (raw === null || isDeepStrictEqual(raw, terminal())) return raw;
  let represented;
  try { represented = friendlyRepresentation(raw); } catch { throw corrupt(); }
  if (represented.direction === 'pod-to-player'
    || !exact(raw, ['generation', 'authority', 'enabled', ...Object.keys(represented)]) || !challengeRevision(raw.generation) || !challengeRevision(raw.authority)
    || expected && !isDeepStrictEqual(represented, friendlyRepresentation(expected))
    || typeof raw.enabled !== 'boolean') throw corrupt();
  return raw;
}
const handoffPath = key => `pod-player-to-pod-handoffs-v1/${key}.json`;
function handoffRecord(raw, key) {
  if (raw === null || isDeepStrictEqual(raw, terminal())) return raw;
  if (!exact(raw, ['source', 'planRevision', 'secret', 'witness']) || !friendlyPlanRevision(raw.planRevision) || !challengeRevision(raw.witness)
    || typeof raw.secret !== 'string' || !/^[a-f0-9]{32}$/.test(raw.secret)) throw corrupt();
  let source;
  try { source = capturePlayerToPodHandoffScope(raw.source); } catch { throw corrupt(); }
  if (playerToPodHandoffKey(source.podId, source.planId, source.kind) !== key) throw corrupt();
  return { ...raw, source };
}
const reportKey = value => `report_${hash(value)}`;
const reportsPath = id => `pod-group-reports-v1/${id}`;
const reportPath = (id, key) => `${reportsPath(id)}/${key}.json`;
const erasedReport = () => ({ state: 'erased' });
const reportTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;

function reportRecord(raw, key, pod) {
  if (raw === null || isDeepStrictEqual(raw, erasedReport())) return raw;
  if (!exact(raw, ['scope', 'target', 'reason', 'state', 'createdAt', 'updatedAt', ...(raw.state === 'removing' ? ['removeRevision'] : [])])
    || !['open', 'dismissed', 'removing', 'removed'].includes(raw.state) || !isPodReportReason(raw.reason)
    || raw.state === 'removing' && !isPodReportRevision(raw.removeRevision)
    || !reportTime(raw.createdAt) || !reportTime(raw.updatedAt) || raw.updatedAt < raw.createdAt) throw corrupt();
  try {
    const value = scope(raw.scope);
    const { observedRevision, ...target } = raw.target;
    const point = captureGroupId({ podId: pod, ...target });
    if (value.kind !== 'pod-report' || value.podId !== pod || reportKey(value) !== key || !Object.hasOwn(podReportKinds, point.kind)
      || !exact(raw.target, ['id', 'observedRevision', ...(point.kind === 'comment' ? ['parentId'] : [])])
      || !isPodReportRevision(observedRevision)) throw corrupt();
  } catch { throw corrupt(); }
  return raw;
}
const bucketKey = key => `b_${key.slice(4, 6)}`;
const headPath = key => `pod-group-registry-v1/${key}/head.json`;
const bucketPath = (key, bucket) => `pod-group-registry-v1/${key}/buckets/${bucket}.json`;
function head(raw) {
  if (raw === null) return null;
  if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') return terminal();
  if (!exact(raw, ['schemaVersion', 'state', 'buckets']) || raw.schemaVersion !== 1 || !['active', 'closing'].includes(raw.state)
    || !plain(raw.buckets) || Object.keys(raw.buckets).length < 1 || Object.keys(raw.buckets).length > 256
    || Object.entries(raw.buckets).some(([key, value]) => !bucketId(key) || value !== true)) throw corrupt();
  return { schemaVersion: 1, state: raw.state, buckets: sorted(raw.buckets) };
}
function reference(raw, namespaceKey, bucket, key) {
  if (!referenceId(key) || bucketKey(key) !== bucket) throw corrupt();
  if (isPrivateFollowRoot(namespaceKey) || raw?.kind === privateFollowKind) {
    let value; try { value = capturePrivateFollowReference(raw); } catch { throw corrupt(); }
    if (refKey(value) !== key || ![authorOf(value), lifecyclePod(value)].includes(namespaceKey)) throw corrupt();
    return value;
  }
  if (nearbyAuthorRoot(namespaceKey) || nearbyPodRoot(namespaceKey) || raw?.kind === nearbyRequestKind) {
    let value; try { value = captureNearbyRequestReference(raw); } catch { throw corrupt(); }
    if (refKey(value) !== key || ![authorOf(value), lifecyclePod(value)].includes(namespaceKey)) throw corrupt();
    return value;
  }
  if (raw?.state === 'erased') {
    const cross = Object.hasOwn(raw, 'cross');
    if (!exact(raw, ['state', 'peer', 'binding', ...(cross ? ['cross'] : [])])
      || !(namespaceKey.startsWith('author_') ? podId(raw.peer) : authorKey(raw.peer))
      || cross && (namespaceKey.startsWith('author_') || !validCrossAnchor(raw.cross))
      || raw.binding !== removed(namespaceKey, key, raw.peer, raw.cross).binding) throw corrupt();
    return removed(namespaceKey, key, raw.peer, raw.cross);
  }
  let value;
  try { value = scope(raw); } catch { throw corrupt(); }
  if (refKey(value) !== key || (namespaceKey.startsWith('author_') ? authorOf(value) !== namespaceKey : lifecyclePod(value) !== namespaceKey)) throw corrupt();
  return value;
}
function bucket(raw, namespaceKey, key) {
  if (raw === null) return null;
  if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') return terminal();
  if (!exact(raw, ['schemaVersion', 'state', 'refs']) || raw.schemaVersion !== 1 || !['active', 'closing'].includes(raw.state)
    || !plain(raw.refs) || Object.keys(raw.refs).length < 1 || Object.keys(raw.refs).length > 128) throw corrupt();
  return { schemaVersion: 1, state: raw.state,
    refs: Object.fromEntries(Object.keys(raw.refs).sort().map(id => [id, reference(raw.refs[id], namespaceKey, key, id)])) };
}
function options(input, allowed) {
  if (!plain(input) || Object.keys(input).some(key => !allowed.includes(key))) throw invalid();
  const { limit = 5 } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
  return limit;
}
const cursorFor = (key, bucket, after) => 'gr1.' + Buffer.from(JSON.stringify({ key, bucket, after })).toString('base64url');
function cursor(value, key) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 512 || !/^gr1\.[A-Za-z0-9_-]+$/.test(value)) throw invalid();
  let parsed;
  try { parsed = JSON.parse(Buffer.from(value.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!exact(parsed, ['key', 'bucket', 'after']) || parsed.key !== key || !bucketId(parsed.bucket)
    || parsed.after !== null && (!referenceId(parsed.after) || bucketKey(parsed.after) !== parsed.bucket)
    || cursorFor(key, parsed.bucket, parsed.after) !== value) throw invalid();
  return parsed;
}
const privateChallengeCursorFor = (subjectKey, position) => 'pfc1.'
  + Buffer.from(JSON.stringify({ subjectKey, kind: podToPlayerChallengeKind, position })).toString('base64url');
// Pure caller validation shared with HTTP. Position is never access authority;
// the reader repeats this against the actual verified account before storage.
export function capturePodToPlayerChallengePage(accountId, input) {
  const limit = options(input, ['limit', 'cursor']);
  if (!ownerId(accountId) || limit > 8) throw invalid();
  const subjectKey = digest(accountId), key = policyAuthor(subjectKey);
  let position = null;
  if (input.cursor !== null && input.cursor !== undefined) {
    const token = input.cursor;
    try {
      if (typeof token !== 'string' || token.length > 1400 || !/^pfc1\.[A-Za-z0-9_-]+$/.test(token)) throw invalid();
      const value = JSON.parse(Buffer.from(token.slice(5), 'base64url').toString('utf8'));
      if (!exact(value, ['subjectKey', 'kind', 'position']) || value.subjectKey !== subjectKey || value.kind !== podToPlayerChallengeKind
        || typeof value.position !== 'string' || privateChallengeCursorFor(subjectKey, value.position) !== token) throw invalid();
      cursor(value.position, key); position = value.position;
    } catch { throw invalid(); }
  }
  return { limit, position };
}

// Public continuation exposes only the requester's own target and physical position.
// It is editable position data, never identity or access authority.
const ownedCursorFor = (owner, position) => 'oe1.' + Buffer.from(JSON.stringify({
  version: 1, targetAccountId: owner, bucket: position.bucket, after: position.after, ...(['policy', 'nearby', 'follows'].includes(position.phase) ? { phase: position.phase } : {}),
})).toString('base64url');
function ownedOptions(owner, input) {
  if (!plain(input) || Object.keys(input).some(key => !['limit', 'cursor', 'includeReports'].includes(key))) throw invalid();
  const { limit = 20, cursor: token = null, includeReports = false } = input, key = author(owner);
  if (typeof includeReports !== 'boolean') throw invalid();
  options({ limit }, ['limit']);
  if (token === null) return { limit, cursor: null, includeReports, policy: false, nearby: false, follows: false };
  if (typeof token !== 'string' || token.length > 1024 || !/^oe1\.[A-Za-z0-9_-]+$/.test(token)) throw invalid();
  let position;
  try { position = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  const policy = position?.phase === 'policy', nearby = position?.phase === 'nearby', follows = position?.phase === 'follows';
  if (!exact(position, ['version', 'targetAccountId', 'bucket', 'after', ...(policy || nearby || follows ? ['phase'] : [])])
    || position.version !== 1 || position.targetAccountId !== owner || ownedCursorFor(owner, position) !== token) throw invalid();
  // Reuse the existing namespace/position validator inside the registry only.
  const namespace = follows ? privateFollowRoot(owner) : nearby ? nearbyRequestAuthorRoot(owner) : policy ? policyAuthor(digest(owner)) : key;
  const internal = cursorFor(namespace, position.bucket, position.after);
  cursor(internal, namespace);
  return { limit, cursor: internal, includeReports, policy, nearby, follows };
}
function invitations(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 32) throw corrupt();
  const result = value.map(item => {
    if (!exact(item, ['memberId', 'planRevision']) || !/^member_[A-Za-z0-9_-]{1,93}$/.test(item.memberId)
      || !Number.isInteger(item.planRevision) || item.planRevision < 1 || item.planRevision > 128) throw corrupt();
    return { memberId: item.memberId, planRevision: item.planRevision };
  });
  if (new Set(result.map(item => item.memberId)).size !== result.length) throw corrupt();
  return result;
}
function participantEntry(value, entry) {
  const own = Object.hasOwn(entry, 'state'), seat = Object.hasOwn(entry, 'attendance');
  if (!own && !seat || !exact(entry, [...(own ? ['state', 'version', 'planRevision'] : []), ...(seat ? ['attendance'] : [])])
    || own && (!['available', 'interested', 'declined', 'withdrawn'].includes(entry.state)
      || !attendancePositive(entry.version) || !Number.isInteger(entry.planRevision) || entry.planRevision < 1 || entry.planRevision > 128)
    || seat && (!exact(entry.attendance, ['state', 'version', 'termsRevision']) || !attendanceStates.includes(entry.attendance.state)
      || !attendancePositive(entry.attendance.version) || !attendancePositive(entry.attendance.termsRevision))) throw corrupt();
  return { kind: value.kind, podId: value.podId, planId: value.planId, ...attendanceParticipant(value),
    ...(own ? { state: entry.state, version: entry.version, planRevision: entry.planRevision } : {}),
    ...(seat ? { attendance: { ...entry.attendance } } : {}) };
}
function ownedEntry(value, entry, includeInvitations = false) {
  if (entry.ownerId !== value.ownerId || entry.kind !== value.kind
    || entry.id !== groupIdForScope(value) || entry.parentId !== value.parentId
    || !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0 || entry.createdAt > 8_640_000_000_000_000
    || !Number.isSafeInteger(entry.updatedAt) || entry.updatedAt < entry.createdAt || entry.updatedAt > 8_640_000_000_000_000
    || !Number.isInteger(entry.revision) || entry.revision < 1 || entry.revision > 128) throw corrupt();
  let content, story;
  try { content = captureGroupStage(value, entry.content).content; } catch { throw corrupt(); }
  if (Object.hasOwn(entry, 'story')) { if (value.kind !== 'post') throw corrupt(); story = capturePublicStory(entry.story); }
  const seating = includeInvitations && value.kind === 'meetup' ? entry.attendance : undefined;
  if (seating !== undefined && (!exact(seating, ['capacity', 'logistics', 'termsRevision', 'closed']) || !attendanceCapacity(seating.capacity)
    || !attendanceLogistics(seating.logistics) || !attendancePositive(seating.termsRevision) || typeof seating.closed !== 'boolean')) throw corrupt();
  return { id: entry.id, podId: value.podId, kind: value.kind, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), createdAt: entry.createdAt,
    updatedAt: entry.updatedAt, revision: entry.revision, content,
    ...(story ? { story } : {}),
    ...(seating ? { attendance: { ...seating } } : {}),
    ...(includeInvitations && value.kind === 'meetup' && Object.hasOwn(entry, 'invitations') ? { invitations: invitations(entry.invitations) } : {}) };
}
const genericAuthorLabels = new Set(['Former Pod member', 'Pod member unavailable']);
function authorWitness(value) {
  if (!exact(value, ['identityId', 'participantId', 'label'])) throw corrupt();
  try {
    if (value.label !== null && cleanText(value.label, 'Author label') !== value.label) throw corrupt();
    if (value.identityId === null && value.participantId === null) {
      if (value.label !== null) throw corrupt();
    } else {
      competitionId(value.identityId); competitionId(value.participantId);
      if (!value.identityId.startsWith('identity_') || !value.participantId.startsWith('member_')) throw corrupt();
    }
  } catch { throw corrupt(); }
  return { identityId: value.identityId, participantId: value.participantId, label: value.label };
}
function authorWitnesses(owners, acquired) {
  if (!(acquired instanceof Map) || acquired.size !== owners.length || owners.some(owner => !acquired.has(owner))) throw corrupt();
  return new Map(owners.map(owner => [owner, authorWitness(acquired.get(owner))]));
}
function confirmedAuthorLabels(authors, confirmed) {
  if (!(confirmed instanceof Map) || confirmed.size !== authors.size) throw corrupt();
  const labels = new Map();
  for (const [owner, witnessed] of authors) {
    if (!confirmed.has(owner)) throw corrupt();
    const label = confirmed.get(owner);
    // Final observations may suppress captured names, never acquire new ones.
    if (typeof label !== 'string' || (label !== witnessed.label && !genericAuthorLabels.has(label))) throw corrupt();
    labels.set(owner, label);
  }
  return labels;
}
// Each registration check can itself issue a pair of reads. Bound the number
// of concurrent rows, drain a failed group and preserve omissions by index.
async function checkDiscussionRows(candidates, width, check) {
  const rows = [];
  for (let i = 0; i < candidates.length; i += width) {
    const results = await Promise.allSettled(candidates.slice(i, i + width).map((candidate, j) => check(candidate, i + j)));
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      rows.push(result.value);
    }
  }
  return rows;
}
// Cleanup enrollment only. Callers still supply verified identity, current source
// admission and permissions; neither registry membership nor a scope ID grants them.
export class PodGroupRegistry {
  #point;
  #podListings;
  #nearbyRequests;
  #follows;
  #comePlay;
  #accountContact;
  #ownedBatches = new WeakMap();
  #memberBatches = new WeakMap();
  #removalBatches = new WeakMap();
  #participationResults = new WeakMap();
  #participationBatches = new WeakMap();
  constructor({ store, reportStore = store, now = Date.now } = {}) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function' || typeof store?.page !== 'function') {
      throw new TypeError('Group registry requires conditional storage and bounded pages.');
    }
    this.store = store; this.now = now; this.#point = new PodGroupStore({ store, now }); this.#follows = new PrivateFollows({ store });
    this.#accountContact = new PodToPlayerContactStore({ store });
    this.#podListings = new PodPublicListings({ store });
    this.#nearbyRequests = new NearbyRequests({ store });
    this.#comePlay = new PublicComePlay(store);
    this.comePlayReports = createComePlayReportRepository(reportStore, this);
  }
  async #change(path, change, check) {
    let expected;
    const raw = await io(() => this.store.update(path, current => {
      const next = change(current); expected = JSON.stringify(check(next)); return next;
    }));
    const saved = check(raw);
    if (expected === undefined || JSON.stringify(saved) !== expected) throw corrupt();
    return saved;
  }
  async #head(key) { return head(await io(() => this.store.read(headPath(key)))); }
  async #bucket(key, id) { return bucket(await io(() => this.store.read(bucketPath(key, id))), key, id); }
  async #available(key) {
    const value = await this.#head(key);
    if (value && value.state !== 'active') throw closed();
    return value;
  }
  async #assertOne(key, value) {
    const id = refKey(value);
    await this.#assertReference(key, id, bucketKey(id));
  }
  async #assertActiveHead(key, part, observed) {
    const current = observed === undefined ? await this.#head(key) : observed;
    if (!current || current.state !== 'active' || !current.buckets[part]) throw closed();
  }
  async #assertReference(key, id, part) {
    await this.#assertActiveHead(key, part);
    await this.#confirmReference(key, id, part);
  }
  async #confirmReference(key, id, part) {
    await this.#checkBucketReference(key, id, part);
    await this.#assertActiveHead(key, part);
  }
  async #checkBucketReference(key, id, part) {
    const row = await this.#bucket(key, part);
    if (!row || row.state !== 'active' || !row.refs[id] || row.refs[id].state === 'erased') throw closed();
  }
  async #assertBoth(value) {
    if (value.kind === privateFollowKind) {
      await this.#available(author(value.ownerId));
      if (value.podId) await this.#available(value.podId);
    }
    if (value.kind === nearbyRequestKind) {
      await this.#available(author(value.ownerId));
      const realPod = nearbyRequestReferencePod(value); if (realPod) await this.#available(realPod);
    }
    await this.#assertOne(authorOf(value), value);
    const podRoot = lifecyclePod(value); if (podRoot) await this.#assertOne(podRoot, value);
  }
  async #enroll(key, value) {
    const id = refKey(value), part = bucketKey(id);
    await this.#change(headPath(key), current => {
      const row = head(current);
      if (row && row.state !== 'active') throw closed();
      if (row?.buckets[part]) return current;
      return { schemaVersion: 1, state: 'active', buckets: { ...row?.buckets, [part]: true } };
    }, head);
    await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      if (row && row.state !== 'active' || row?.refs[id]?.state === 'erased') throw closed();
      if (row?.refs[id]) return current;
      if (Object.keys(row?.refs || {}).length >= 128) throw full();
      return { schemaVersion: 1, state: 'active', refs: { ...row?.refs, [id]: value } };
    }, raw => bucket(raw, key, part));
  }
  async #enrollRoots(value) {
    const key = authorOf(value), podRoot = lifecyclePod(value);
    if (value.kind === privateFollowKind) {
      await this.#available(author(value.ownerId));
      if (value.podId) await this.#available(value.podId);
    }
    // Request availability includes both request-specific roots.
    if (value.kind === nearbyRequestKind) await this.assertNearbyRequestAvailable(value);
    else { await this.#available(key); if (podRoot) await this.#available(podRoot); }
    await this.#enroll(key, value);
    if (podRoot) {
      await this.#assertOne(key, value);
      await this.#enroll(podRoot, value);
    }
    if (value.kind !== nearbyRequestKind) await this.#assertOne(podRoot || key, value);
  }
  async register(input) {
    const value = scope(input);
    await this.#enrollRoots(value);
    await this.#assertBoth(value);
    return { registered: true, referenceId: refKey(value) };
  }
  async readPublicComePlay(id) { return io(() => this.#comePlay.read(id)); }
  async confirmPublicComePlay(point) {
    const value = captureComePlayReference(point.reference);
    return this.#withBoth(value, async () => isDeepStrictEqual(await this.readPublicComePlay(comePlayIdFor(value)), point));
  }
  async commitPublicComePlay(input, expectedRevision, desired, confirm) {
    const value = captureComePlayReference(input);
    if (desired.published) await this.register(value);
    return this.#withBoth(value, async () => {
      if (confirm) await confirm();
      return this.#comePlay.commit(value, expectedRevision, desired);
    });
  }
  async hidePublicComePlay(id, point, reportId, confirm) {
    const value = captureComePlayReference(point.reference);
    return this.#withBoth(value, () => this.#comePlay.hide(id, point, reportId, confirm));
  }
  async fenceStalePublicComePlayReport(id, point, confirm) {
    return this.#comePlay.fenceStaleReport(id, point, confirm);
  }
  async settlePublicComePlayReport(id, owner, reportId, revision, fence) {
    return io(() => this.#comePlay.settleReport(id, owner, reportId, revision, fence));
  }
  async readPrivateFollow(owner, introductionId) {
    await this.#available(author(owner)); await this.#available(privateFollowRoot(owner));
    const point = await io(() => this.#follows.read(owner, introductionId));
    if (point?.state === 'active') await this.#assertBoth(privateFollowReferences(point)[0]);
    await this.#available(author(owner)); await this.#available(privateFollowRoot(owner)); return point;
  }
  async assertPrivateFollowOwner(owner) {
    await this.#available(author(owner)); await this.#available(privateFollowRoot(owner));
  }
  async assertPrivateFollowPair(pair) {
    for (const ref of privateFollowReferences(pair)) await this.#assertBoth(ref);
  }
  async changePrivateFollow(pair, input, lifetime) {
    const attempt = await this.#follows.prepare(pair, input, lifetime), refs = privateFollowReferences(attempt.next);
    try {
      for (const ref of refs) await this.register(ref);
      await this.assertPrivateFollowPair(attempt.next);
      const result = await this.#follows.commit(pair, attempt);
      await this.assertPrivateFollowPair(result); return result;
    } catch (cause) {
      // A peer can finish erasing the pair while another registration is
      // still in flight. Only permanent closure permits retiring late refs.
      if (pair.podId && cause?.code === 'GROUP_REGISTRY_CLOSED') {
        for (const root of [pair.podId, lifecyclePod(refs[0]), ...refs.flatMap(ref => [author(ref.ownerId), authorOf(ref)])]) {
          const state = await this.#head(root);
          if (!state || state.state === 'active') continue;
          await io(() => this.#follows.erase(refs[0]));
          await this.#forgetPrivateFollowPeer(null, refs[0]);
          break;
        }
      }
      throw cause;
    }
  }
  async privateFollowRetained(point, shared = false) {
    if (shared) await this.assertPrivateFollowPair(point); else await this.#assertBoth(privateFollowReferences(point)[0]);
    const retained = await io(() => this.#follows.retained(point));
    if (shared) await this.assertPrivateFollowPair(point); else await this.#assertBoth(privateFollowReferences(point)[0]);
    return retained;
  }
  async listPrivateFollows(owner, input) {
    await this.#available(author(owner)); const key = privateFollowRoot(owner);
    await this.#available(key); const page = await this.#list(key, input);
    if (page.items.some(value => value.kind !== privateFollowKind || value.role !== 'outgoing' || value.ownerId !== owner)) throw corrupt();
    await this.#available(author(owner)); await this.#available(key); return page;
  }
  #requestRoots(value) {
    const realPod = nearbyRequestReferencePod(value);
    return [author(value.ownerId), authorOf(value), ...(realPod ? [realPod, lifecyclePod(value)] : [])];
  }
  async assertNearbyRequestAvailable(input) {
    const value = scope(input); if (value.kind !== nearbyRequestKind) throw invalid();
    for (const key of this.#requestRoots(value)) await this.#available(key);
  }
  async assertNearbyRequestOwn(input) {
    const value = scope(input); if (value.kind !== nearbyRequestKind || value.purpose !== 'actor') throw invalid();
    await this.#available(author(value.ownerId)); await this.#assertOne(authorOf(value), value);
  }
  async #confirmRequestSet(refs) {
    if (refs.length < 2 || refs.length > 3 || refs.some(ref => ref.kind !== nearbyRequestKind
      || ref.id !== refs[0].id || ref.intentDigest !== refs[0].intentDigest)) throw invalid();
    const source = refs.find(ref => ref.purpose === 'plan-source');
    const sender = refs.find(ref => ref.role === 'sender');
    if (!sender || !refs.some(ref => ref.role === 'recipient') || Boolean(source) !== (refs.length === 3)) throw invalid();
    if (!source || sender.actor.kind !== 'pod' || source.ownerId !== sender.ownerId || source.source.podId !== sender.actor.podId) {
      for (const ref of refs) await this.#assertBoth(ref);
      return;
    }

    // A represented host and the plan share two roots. Share reads only within
    // one phase, never across a bucket read, a write attempt or a later check.
    const slots = [];
    for (const ref of refs) {
      const id = refKey(ref), part = bucketKey(id), podId = nearbyRequestReferencePod(ref);
      const start = slots.length;
      slots.push({ key: authorOf(ref), lifetime: author(ref.ownerId), id, part, start });
      if (podId) slots.push({ key: lifecyclePod(ref), lifetime: podId, id, part, start });
    }
    let failure;
    const phase = async (address, read, validate, wholeReference = false) => {
      const reads = new Map();
      const results = await Promise.allSettled(slots.map(async slot => {
        const path = address(slot);
        if (!reads.has(path)) reads.set(path, read(slot));
        validate(await reads.get(path), slot);
      }));
      // Earlier references still take precedence over a faster later failure.
      const index = results.findIndex(result => result.status === 'rejected');
      if (index >= 0) {
        failure = results[index].reason;
        // Both ordinary lifetimes precede either enrollment for that reference.
        slots.length = wholeReference ? slots[index].start : index;
        if (!slots.length) throw failure;
      }
    };
    await phase(slot => slot.lifetime, slot => this.#head(slot.lifetime), head => {
      if (head && head.state !== 'active') throw closed();
    }, true);
    const heads = () => phase(slot => slot.key, slot => this.#head(slot.key), (head, slot) => {
      if (!head || head.state !== 'active' || !head.buckets[slot.part]) throw closed();
    });
    await heads();
    await phase(slot => bucketPath(slot.key, slot.part), slot => this.#bucket(slot.key, slot.part), (row, slot) => {
      if (!row || row.state !== 'active' || !row.refs[slot.id] || row.refs[slot.id].state === 'erased') throw closed();
    });
    await heads();
    if (failure) throw failure;
    // Check each lifetime at its final occurrence, in order. A Pod may close
    // while its owner's last availability check is still in flight.
    const last = new Set(slots.map(slot => slot.lifetime).reverse());
    for (const key of [...last].reverse()) await this.#available(key);
  }
  async confirmNearbyRequest(input) {
    if (Array.isArray(input)) {
      if (input.length < 2 || input.length > 3) throw invalid();
      return this.#confirmRequestSet(Array.from(input, scope));
    }
    const value = scope(input); if (value.kind !== nearbyRequestKind) throw invalid();
    await this.#assertBoth(value);
  }
  async confirmNearbyPlan(witness) {
    const value = scope(witness.scope);
    if (value.kind !== 'meetup') throw invalid();
    const id = refKey(value), enrollment = { scope: value, authorKey: authorOf(value), id, part: bucketKey(id) };
    // Read both registrations together. After the revision, keep the full
    // author then Pod checks so closure during either read is still observed.
    await this.#readDiscussionReferences(enrollment);
    const retained = await io(() => this.#point.reportSourceRevision(value, witness.placement)) === witness.revision;
    await this.#assertBoth(value); return retained;
  }
  async nearbyRequestRetained(point, role, shared, planWitness) {
    const refs = nearbyRequestReferences(point), own = refs.find(ref => ref.purpose === 'actor' && ref.role === role);
    if (!own) return false;
    // For list cards the account and block checks run after plan confirmation.
    // A cancellation changes the meetup revision independently of the request.
    if (shared && planWitness) {
      const { scope: plan, placement, revision } = planWitness;
      if (!point.plan || plan.kind !== 'meetup' || plan.podId !== point.plan.podId || placement.id !== point.plan.planId
        || plan.ownerId !== point.plan.hostBinding.accountId || revision !== point.plan.planRevision
        || await io(() => this.#point.reportSourceRevision(plan, placement)) !== revision) return false;
    }
    if (shared) await this.#confirmRequestSet(refs); else await this.assertNearbyRequestOwn(own);
    const path = 'nearby-requests-v1/' + point.id;
    const [id, state, revision, intent, actor] = await io(() => Promise.all([
      this.store.read(path + '/id.json'), this.store.read(path + '/state.json'), this.store.read(path + '/revision.json'),
      this.store.read(path + '/intentDigest.json'), this.store.read(path + '/actors/' + role + '/accountId.json'),
    ]));
    return id === point.id && state === point.state && revision === point.revision && intent === point.intentDigest && actor === own.ownerId;
  }
  async saveNearbyRequest(inputs, attempt, confirm) {
    if (!Array.isArray(inputs) || inputs.length < 2 || inputs.length > 3 || typeof confirm !== 'function' || attempt?.operation !== undefined) throw invalid();
    const refs = inputs.map(scope);
    if (refs.some(ref => ref.kind !== nearbyRequestKind || ref.id !== attempt.next.id || ref.intentDigest !== attempt.next.intentDigest)) throw invalid();
    const identities = values => values.map(ref => JSON.stringify(ref)).sort();
    if (!isDeepStrictEqual(identities(refs), identities(nearbyRequestReferences(attempt.next)))) throw invalid();
    // A plan can share the sender's roots. Observe each at its last occurrence
    // before confirmation. Each later enrollment still checks its own roots.
    const roots = refs.flatMap(ref => this.#requestRoots(ref));
    for (const key of roots.filter((key, index) => roots.lastIndexOf(key) === index)) await this.#available(key);
    await confirm();
    for (const ref of refs.slice(0, -1)) await this.register(ref);
    // changeNearbyRequest verifies the whole set, including this last exact
    // registration, before the next write. Only sends take this path.
    await this.#enrollRoots(refs.at(-1));
    return this.changeNearbyRequest(refs, attempt, confirm);
  }
  async changeNearbyRequest(inputs, attempt, confirm) {
    if (!Array.isArray(inputs) || !inputs.length || inputs.length > 3 || typeof confirm !== 'function') throw invalid();
    const refs = inputs.map(scope), reduce = attempt.operation?.operation === 'decline';
    if (refs.some(ref => ref.kind !== nearbyRequestKind || ref.id !== attempt.next.id || ref.intentDigest !== attempt.next.intentDigest)) throw invalid();
    const expected = nearbyRequestReferences(attempt.next).map(ref => JSON.stringify(ref)), supplied = refs.map(ref => JSON.stringify(ref));
    if (new Set(supplied).size !== supplied.length || supplied.some(ref => !expected.includes(ref))
      || !reduce && !isDeepStrictEqual([...supplied].sort(), [...expected].sort())) throw invalid();
    const selected = reduce ? refs.filter(ref => ref.purpose === 'actor' && ref.role === attempt.role) : refs;
    if (!selected.length) throw invalid();
    const check = () => reduce ? this.assertNearbyRequestOwn(selected[0]) : this.#confirmRequestSet(selected);
    // Matching consent or a planned host's permissions may change while
    // the conditional read waits. Recheck before each attempted write.
    const beforeWrite = (attempt.operation === undefined || attempt.next.plan) && !reduce ? confirm : undefined;
    await check();
    if (!beforeWrite) await confirm();
    let saved, failure;
    try { saved = await this.#nearbyRequests.commit(attempt.next.id, attempt, beforeWrite); } catch (cause) { failure = cause; }
    await confirm(); await check();
    if (failure) throw failure;
    return saved;
  }
  async listNearbyRequests(owner, input = {}) {
    const limit = options(input, ['limit', 'cursor']); if (limit > 8) throw invalid();
    const key = nearbyRequestAuthorRoot(owner), previous = cursor(input.cursor ?? null, key);
    await this.#available(author(owner));
    const observed = await this.#head(key);
    if (observed && observed.state !== 'active') throw closed();
    const parts = Object.keys(observed?.buckets ?? {}).filter(part => !previous || part >= previous.bucket);
    let remaining = limit, nextCursor = null;
    const items = [];
    for (const [index, part] of parts.entries()) {
      // The bounded bucket already contains sorted, validated references.
      // Skip cleanup records without a second query or an unbounded scan.
      const state = await this.#bucket(key, part);
      const after = previous?.bucket === part ? previous.after : null;
      const rows = Object.entries(state?.refs ?? {}).filter(([id]) => !after || id > after);
      const selected = rows.slice(0, remaining);
      for (const [, ref] of selected) if (ref.kind !== nearbyRequestKind || ref.ownerId !== owner) throw corrupt();
      const actors = selected.filter(([, ref]) => ref.purpose === 'actor');
      if (items.length && actors.length) {
        nextCursor = cursorFor(key, part, after);
        break;
      }
      for (const [, ref] of actors) items.push(ref);
      if (rows.length > remaining) {
        nextCursor = cursorFor(key, part, selected.at(-1)[0]);
        break;
      }
      nextCursor = parts[index + 1] ? cursorFor(key, parts[index + 1], null) : null;
      remaining -= Math.max(1, selected.length);
      if (!remaining) break;
    }
    await this.#available(author(owner)); await this.#available(key);
    return { items, nextCursor };
  }
  async registerChallengePolicy(binding) {
    return this.register({ kind: challengePolicyKind, ...binding });
  }
  async assertPublicPodListingAvailable(input) {
    const value = scope(input);
    if (value.kind !== podListingKind) throw invalid();
    await this.#available(authorOf(value)); await this.#available(value.podId);
  }
  watchPublicPodListing(id, owner) {
    return watchPendingRead(this.store, [pod(id), author(owner)]);
  }
  async confirmPublicPodListing(input) {
    const value = scope(input);
    if (value.kind !== podListingKind) throw invalid();
    await this.#assertBoth(value);
  }
  async savePublicPodListing(input, attempt, confirm) {
    const value = scope(input);
    if (value.kind !== podListingKind || typeof confirm !== 'function') throw invalid();
    await this.assertPublicPodListingAvailable(value);
    await confirm();
    await this.register(value);
    return this.#withBoth(value, async () => {
      await confirm();
      const saved = await this.#podListings.commit(value.podId, attempt);
      await confirm(); return saved;
    });
  }
  async #ownedPublicPodListing(value) {
    return this.#withBoth(value, async () => {
      const source = await io(() => this.store.read(scopePath('pod', value.podId)));
      if (!source || source.deleted) return null;
      if (source.id !== value.podId || source.kind !== 'pod' || source.schemaVersion !== 1
        || !Number.isSafeInteger(source.version) || source.version < 1 || !plain(source.members)) throw corrupt();
      const point = await io(() => this.#podListings.read(value.podId));
      if (point?.state !== 'active' || !isDeepStrictEqual(point.ownerBinding, value.ownerBinding)) return null;
      const { ownerBinding, browseAreaId, schemaVersion, state, moderationReceipt, publicationLifetime, ...profile } = point;
      return { entry: captureOwnedPodListing({ kind: podListingKind, podId: value.podId, ...profile }), revision: point.revision };
    });
  }
  async assertChallengeSubjectsAvailable(bindings) {
    for (const binding of bindings) {
      const value = scope({ kind: challengePolicyKind, ...binding });
      await this.#available(authorOf(value));
      await this.#available(value.podId);
    }
  }
  async confirmChallengePolicy(bindings) {
    for (const binding of bindings) await this.#assertBoth(scope({ kind: challengePolicyKind, ...binding }));
  }
  async bindChallengeContactAccount(binding, accountId) {
    const value = scope({ kind: challengePolicyKind, ...binding });
    if (!ownerId(accountId) || digest(accountId) !== value.subjectKey) throw invalid();
    const path = challengeAccountPath(value), capture = raw => contactAccountRecord(raw, value.subjectKey);
    return this.#withBoth(value, () => this.#change(path, raw => {
      const current = capture(raw);
      if (current?.state === 'closed') throw closed();
      return current ?? { accountId };
    }, capture));
  }
  async challengeContactAccount(binding) {
    const value = scope({ kind: challengePolicyKind, ...binding });
    return this.#withBoth(value, async () => {
      const record = contactAccountRecord(await io(() => this.store.read(challengeAccountPath(value))), value.subjectKey);
      if (record?.state === 'closed') throw closed();
      return record?.accountId ?? null;
    });
  }
  async #withChallenge(record, operation, kind = friendlyChallengeKind) {
    if (record.direction === 'pod-to-player') {
      return this.#withConsent(friendlyChallengeRef(record, 'sender', kind), friendlyChallengeRef(record, 'recipient', kind), operation);
    }
    return this.#withBoth(friendlyChallengeRef(record, 'sender', kind),
      () => this.#withBoth(friendlyChallengeRef(record, 'recipient', kind), operation));
  }
  async #bindCrossCleanup(sender, recipient) {
    const anchor = crossAnchor(sender);
    const tuple = value => ({ podId: value.podId, author: authorOf(value), id: refKey(value) });
    const body = { sender: tuple(sender), recipient: tuple(recipient) }, value = { ...body, binding: hash({ anchor, ...body }) };
    const saved = await this.#change(crossCleanupPath(anchor), raw => raw ?? value, raw => crossCleanupRecord(raw, anchor));
    if (saved.state === 'closed') throw closed();
    if (!isDeepStrictEqual(saved, value)) throw corrupt();
  }
  async assertFriendlyChallengeReference(record, role) {
    await this.#assertBoth(friendlyChallengeRef(record, role));
  }
  async mintPodToPlayerHandoff(input, attempt, confirm) {
    const source = scope(input);
    let captured;
    try { captured = capturePodToPlayerHandoffAttempt(attempt); } catch { throw invalid(); }
    if (source.kind !== podToPlayerHandoffKind || typeof confirm !== 'function') throw invalid();
    await this.register(source);
    return this.#withBoth(source, () => this.#accountContact.mintHandoff(source, captured, async () => {
      await confirm();
      await this.#assertBoth(source);
    }));
  }
  async readPodToPlayerHandoff(key, secret) {
    const saved = await this.#accountContact.readHandoff(key, secret);
    return this.#withBoth(saved.source, () => saved);
  }
  async #withAvailableBoth(value, operation, accountId) {
    const confirm = async () => {
      await this.#available(authorOf(value)); await this.#available(lifecyclePod(value));
      if (accountId !== undefined) await this.assertAccountLifetimesAvailable(accountId);
    };
    await confirm();
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    try { await confirm(); }
    catch (error) { throw failed && failure?.code === 'GROUP_REGISTRY_CLOSED' ? failure : error; }
    if (failed) throw failure;
    return result;
  }
  async #withAvailableConsent(sender, recipient, operation) {
    let closure;
    const observe = async action => {
      try { return await action(); }
      catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') closure = error; throw error; }
    };
    try {
      return await observe(() => this.#withAvailableBoth(sender,
        () => observe(() => this.#withAvailableBoth(recipient, () => observe(operation), recipient.accountId))));
    } catch (error) { throw closure ?? error; }
  }
  async preparePodToPlayerHandoff(input) {
    const source = scope(input);
    if (source.kind !== podToPlayerHandoffKind) throw invalid();
    return this.#withAvailableBoth(source, async () => {
      const prepared = await this.#accountContact.prepareHandoff(source);
      if (prepared.current) await this.#assertBoth(source);
      return prepared;
    });
  }
  async preparePodToPlayerConsent(input) {
    let identity;
    try { identity = capturePodToPlayerConsentIdentity(input); } catch { throw invalid(); }
    const { sender, recipient } = podToPlayerConsentReferences(identity);
    return this.#withAvailableConsent(sender, recipient, async () => {
      const prepared = await this.#accountContact.prepareConsent(identity);
      if (prepared.current) {
        // The body is already loaded. Keep the original trailing reference
        // order and closure precedence without bracketing a literal return.
        let failure, failed = false;
        try { await this.#assertBoth(recipient); } catch (error) { failure = error; failed = true; }
        try { await this.#assertBoth(sender); }
        catch (error) { throw failed && failure?.code === 'GROUP_REGISTRY_CLOSED' ? failure : error; }
        if (failed) throw failure;
      }
      return prepared;
    });
  }
  async readOwnPodToPlayerConsent(input, accountId) {
    if (!exact(input, ['sourcePodId', 'contactId']) || !ownerId(accountId)) throw invalid();
    let ref;
    try { ref = capturePodToPlayerConsentReference({ kind: podToPlayerContactKind, role: 'recipient', direction: 'pod-to-player',
      sourcePodId: input.sourcePodId, contactId: input.contactId, accountId, subjectKey: digest(accountId) }); } catch { throw invalid(); }
    const saved = await this.#withAvailableBoth(ref,
      () => this.#accountContact.readOwnConsent({ sourcePodId: ref.sourcePodId, contactId: ref.contactId }, accountId), accountId);
    const { sender, recipient } = podToPlayerConsentReferences(saved.identity);
    return this.#withAvailableConsent(sender, recipient, () => this.#withConsent(sender, recipient, () => saved));
  }
  async #withConsent(sender, recipient, operation) {
    // A later source-root I/O failure must not obscure an already observed
    // recipient closure. Keep the established nested lifetime ordering.
    let closure;
    const observe = async action => {
      try { return await action(); }
      catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') closure = error; throw error; }
    };
    try {
      return await observe(() => this.#withBoth(sender,
        () => observe(() => this.#withBoth(recipient, () => observe(operation)))));
    } catch (error) { throw closure ?? error; }
  }
  async savePodToPlayerConsent(input, attempt, confirm) {
    let identity, captured;
    try { identity = capturePodToPlayerConsentIdentity(input); captured = capturePodToPlayerConsentAttempt(attempt); }
    catch { throw invalid(); }
    if (typeof confirm !== 'function') throw invalid();
    const { sender, recipient } = podToPlayerConsentReferences(identity);
    await this.register(sender); await this.register(recipient);
    return this.#withConsent(sender, recipient, () => this.#accountContact.saveConsent(identity, captured,
      () => this.#withConsent(sender, recipient, confirm)));
  }
  async readPodToPlayerConsent(sourcePodId, contactId, generation) {
    const saved = await this.#accountContact.readConsent(sourcePodId, contactId, generation);
    const { sender, recipient } = podToPlayerConsentReferences(saved.identity);
    return this.#withConsent(sender, recipient, () => saved);
  }
  async disableOwnPodToPlayerConsent(input, attempt, confirm) {
    let identity, captured;
    try { identity = capturePodToPlayerConsentIdentity(input); captured = capturePodToPlayerConsentAttempt(attempt); }
    catch { throw invalid(); }
    if (captured.enabled || captured.expectedVersion < 1 || typeof confirm !== 'function') throw invalid();
    const { sender, recipient } = podToPlayerConsentReferences(identity);
    // A reduction uses retained refs only. Never repair or enroll missing refs.
    return this.#withAvailableConsent(sender, recipient, () => this.#withConsent(sender, recipient,
      () => this.#accountContact.saveConsent(identity, captured, () => this.#withConsent(sender, recipient, confirm))));
  }
  async #readPlayerToPodContact(record) {
    const anchor = crossAnchor(friendlyChallengeRef(record, 'recipient', contactKind(record)));
    const raw = await io(() => this.store.read(crossPointPath(anchor)));
    const current = crossContactRecord(raw, record);
    if (current?.state === 'closed') throw closed();
    return current;
  }
  async readPlayerToPodContact(record) { return this.#readPlayerToPodContact(record); }
  async confirmPlayerToPodContact(record, expected) {
    if (!isDeepStrictEqual(await this.#readPlayerToPodContact(record), expected)) throw friendlyMissing();
  }
  async mintPlayerToPodHandoff(input, planRevision, secret, witness, confirm) {
    const source = capturePlayerToPodHandoffScope(input), key = playerToPodHandoffKey(source.podId, source.planId, source.kind);
    await this.register(source);
    const saved = await this.#withBoth(source, async () => {
      const before = handoffRecord(await io(() => this.store.read(handoffPath(key))), key);
      await confirm();
      return this.#change(handoffPath(key), raw => {
        const current = handoffRecord(raw, key);
        if (current?.state === 'closed') throw closed();
        if (!isDeepStrictEqual(current, before) || current?.planRevision > planRevision
          || current?.planRevision === planRevision && current.witness === witness) return raw;
        return { source, planRevision, secret, witness };
      }, raw => handoffRecord(raw, key));
    });
    if (saved?.planRevision !== planRevision || saved.witness !== witness || !isDeepStrictEqual(saved.source, source)) throw friendlyMissing();
    return `${source.direction ? 'gc1' : 'pc1'}.${key}.${saved.secret}`;
  }
  async readPlayerToPodHandoff(key, secret) {
    if (!challengeRevision(key)) throw invalid();
    const value = handoffRecord(await io(() => this.store.read(handoffPath(key))), key);
    if (!value || value.secret !== secret) throw friendlyMissing();
    await this.#assertBoth(value.source);
    return value;
  }
  async #ownedPlayerToPodHandoff(value) {
    const key = playerToPodHandoffKey(value.podId, value.planId, value.kind);
    const saved = handoffRecord(await io(() => this.store.read(handoffPath(key))), key);
    if (!saved || saved.state === 'closed') return null;
    if (!isDeepStrictEqual(saved.source, value)) throw corrupt();
    return { witness: saved.witness, entry: captureOwnedPlayerToPodHandoff({ kind: value.kind, id: refKey(value), podId: value.podId, planId: value.planId,
      planRevision: saved.planRevision, ...friendlyRepresentation(value) }) };
  }
  async #ownedPlayerToPodContact(value) {
    if (value.role !== 'recipient') return null;
    const anchor = crossAnchor(value);
    const recovered = crossCleanupRecord(await io(() => this.store.read(crossCleanupPath(anchor))), anchor);
    if (!recovered || recovered.state === 'closed') return null;
    if (recovered.recipient.id !== refKey(value) || recovered.recipient.author !== authorOf(value)) throw corrupt();
    const peer = recovered.sender, part = bucketKey(peer.id);
    await this.#assertReference(peer.author, peer.id, part);
    await this.#assertReference(peer.podId, peer.id, part);
    const current = crossContactRecord(await io(() => this.store.read(crossPointPath(anchor))), value);
    if (!current || current.state === 'closed') return null;
    const entry = captureOwnedPlayerToPodContact({ kind: value.kind, podId: value.podId, id: refKey(value), enabled: current.enabled, ...friendlyRepresentation(value) });
    return { entry, generation: current.generation };
  }
  async changePlayerToPodContact(record, change) {
    const kind = contactKind(record), capture = raw => crossContactRecord(raw, record);
    const sender = friendlyChallengeRef(record, 'sender', kind);
    const recipient = friendlyChallengeRef(record, 'recipient', kind);
    const anchor = crossAnchor(recipient);
    await this.register(sender);
    await this.#bindCrossCleanup(sender, recipient);
    await this.register(recipient);
    return this.#withChallenge(record, async () => {
      let rejected;
      const saved = await this.#change(crossPointPath(anchor), raw => {
        rejected = undefined;
        const current = capture(raw);
        if (current?.state === 'closed') throw closed();
        try { return change(current); }
        catch (error) {
          if (error?.code !== 'GROUP_CONTENT_CONFLICT') throw error;
          rejected = error;
          return raw;
        }
      }, capture);
      if (rejected) throw rejected;
      return saved;
    }, kind);
  }
  async #changeFriendlyPoint(podId, id, operation) {
    const path = friendlyChallengePath(podId, id), capture = raw => captureFriendlyChallengePoint(raw, podId, id);
    let rejection;
    const result = await this.#change(path, raw => {
      rejection = undefined;
      const current = capture(raw);
      try {
        const next = operation(current);
        return next === current ? raw : encodeFriendlyChallengePoint(next);
      } catch (error) {
        if (['GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_LIMIT'].includes(error?.code)) {
          rejection = error;
          return raw;
        }
        throw error;
      }
    }, capture);
    if (rejection) throw rejection;
    return result;
  }
  async createFriendlyChallenge(input, prepareUpdate, confirm) {
    const identity = captureFriendlyChallengeIdentity(input), { podId, id } = identity;
    // Generic creation cannot establish account-direction consent. Only the
    // separately confirmed private producer may create that direction.
    if (identity.direction === 'pod-to-player') throw friendlyMissing();
    const sender = friendlyChallengeRef(identity, 'sender');
    await this.register(sender);
    // Claim the exact sender request first. A conflicting retry must never
    // enroll a different recipient against the original thread's identifier.
    const reserved = await this.#withBoth(sender,
      () => this.#changeFriendlyPoint(podId, id, current => reserveFriendlyChallengePoint(current, identity)));
    try {
      const recipient = friendlyChallengeRef(identity, 'recipient');
      if (sender.canonicalPodId) await this.#bindCrossCleanup(sender, recipient);
      await this.register(recipient);
    }
    catch (error) {
      if (['GROUP_REGISTRY_CLOSED', 'GROUP_REGISTRY_LIMIT'].includes(error?.code)) {
        await this.#changeFriendlyPoint(podId, id, current => current?.state === 'reserved' ? erasedFriendlyChallenge() : current);
      }
      throw error;
    }
    return this.#withChallenge(identity, async () => {
      await confirm?.();
      const update = reserved.state === 'reserved' ? await prepareUpdate?.(identity) : undefined;
      return this.#changeFriendlyPoint(podId, id, current => publishFriendlyChallengePoint(current, identity, this.now(), update));
    });
  }
  async createApprovedPodToPlayerChallenge(input, confirm) {
    const identity = capturePodToPlayerChallengeIdentity(input), { podId, id } = identity;
    if (typeof confirm !== 'function') throw invalid();
    const sender = friendlyChallengeRef(identity, 'sender');
    await this.register(sender);
    // Freeze the exact recipient/plan/witness before enrolling its refs. The
    // stable sender request ID alone never establishes the target audience.
    await this.#withBoth(sender,
      () => this.#changeFriendlyPoint(podId, id, current => reserveFriendlyChallengePoint(current, identity)));
    try { await this.register(friendlyChallengeRef(identity, 'recipient')); }
    catch (error) {
      if (['GROUP_REGISTRY_CLOSED', 'GROUP_REGISTRY_LIMIT'].includes(error?.code)) {
        try { await this.#changeFriendlyPoint(podId, id, current => current?.state === 'reserved' ? erasedFriendlyChallenge() : current); }
        catch (cleanupError) { throw error.code === 'GROUP_REGISTRY_CLOSED' ? error : cleanupError; }
      }
      throw error;
    }
    return this.#withChallenge(identity, async () => {
      if (await confirm() !== true) throw corrupt();
      return this.#changeFriendlyPoint(podId, id, current => publishFriendlyChallengePoint(current, identity, this.now()));
    });
  }
  async listFriendlyChallengeReferences(accountId, podId, input, cross = false) {
    const limit = options(input, ['limit', 'cursor']);
    if (!ownerId(accountId) || !friendlyPodId(podId)) throw invalid();
    const key = policyAuthor(digest(accountId));
    const encode = position => 'fc1.' + Buffer.from(JSON.stringify({ podId, position, ...(cross ? { cross: true } : {}) })).toString('base64url');
    let position = null;
    if (input.cursor !== null && input.cursor !== undefined) {
      const token = input.cursor;
      if (typeof token !== 'string' || token.length > 768 || !/^fc1\.[A-Za-z0-9_-]+$/.test(token)) throw invalid();
      try {
        const value = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8'));
        if (value.podId !== podId || typeof value.position !== 'string' || encode(value.position) !== token) throw invalid();
        cursor(value.position, key);
        position = value.position;
      } catch { throw invalid(); }
    }
    await this.#available(key);
    const items = [];
    // These references are indexed by owner. Bound physical work even if
    // most of an account's references belong to other Pods or policy rows.
    for (let step = 0; step < 12 && items.length < limit; step++) {
      const page = await this.#list(key, { limit: limit - items.length, cursor: position });
      items.push(...page.items.filter(value => value.kind === friendlyChallengeKind && value.podId === podId && Boolean(value.canonicalPodId) === cross));
      position = page.nextCursor;
      if (!position) break;
    }
    await this.#available(key);
    return { items, nextCursor: position ? encode(position) : null };
  }
  async listPodToPlayerChallengeReferences(accountId, input) {
    const captured = capturePodToPlayerChallengePage(accountId, input), limit = captured.limit;
    const subjectKey = digest(accountId), key = policyAuthor(subjectKey);
    let position = captured.position;
    await this.assertAccountLifetimesAvailable(accountId);
    const items = [];
    for (let step = 0; step < 12 && items.length < limit; step++) {
      const page = await this.#list(key, { limit: limit - items.length, cursor: position });
      items.push(...page.items.filter(value => value.kind === podToPlayerChallengeKind));
      position = page.nextCursor;
      if (!position) break;
    }
    await this.assertAccountLifetimesAvailable(accountId);
    return { items, nextCursor: position ? privateChallengeCursorFor(subjectKey, position) : null };
  }
  async enrollFriendlyChallengeRecipient(ownerId, podId) {
    return this.register({ kind: 'friendly-challenge-update-recipient', podId, ownerId });
  }
  async readFriendlyChallengeUpdate(podId, id) {
    if (!friendlyChallengeId(id)) throw invalid();
    const path = friendlyChallengePath(pod(podId), id).slice(0, -5);
    const state = await io(() => this.store.read(path + '/state.json'));
    if (state === 'reserved') return { state };
    if (state !== 'open') return null;
    const point = await this.inspectFriendlyChallenge(podId, id);
    return this.#withChallenge(point, async () => {
      const [raw, createdAt] = await Promise.all([
        io(() => this.store.read(path + '/friendlyUpdate.json')),
        io(() => this.store.read(path + '/createdAt.json')),
      ]);
      await this.confirmFriendlyChallengeState(point);
      if (!friendlyTime(createdAt)) throw corrupt();
      return { ...point, createdAt, ...(raw ? { friendlyUpdate: captureFriendlyUpdate(raw) } : {}) };
    });
  }
  async inspectFriendlyChallenge(podId, id) {
    if (!friendlyChallengeId(id)) throw invalid();
    const path = friendlyChallengePath(pod(podId), id).slice(0, -5);
    const [state, source] = await Promise.all([
      io(() => this.store.read(path + '/state.json')),
      io(() => this.store.read(path + '/admission.json')),
    ]);
    if (!['open', 'declined'].includes(state) || !source) throw friendlyMissing();
    try {
      const identity = captureFriendlyChallengeIdentity(source);
      if (identity.podId !== podId || identity.id !== id) throw friendlyMissing();
      return { ...identity, state };
    } catch { throw friendlyMissing(); }
  }
  async #readFriendlyPoint(podId, id) {
    if (!friendlyChallengeId(id)) throw invalid();
    const path = friendlyChallengePath(pod(podId), id);
    const point = captureFriendlyChallengePoint(await io(() => this.store.read(path)), podId, id);
    if (!point || !['open', 'declined'].includes(point.state)) throw friendlyMissing();
    return point;
  }
  async readFriendlyChallenge(podId, id) {
    const point = await this.#readFriendlyPoint(podId, id);
    return this.#withChallenge(point, () => point);
  }
  // Internal typed read: the service owns admission and terminal release.
  async readAdmittedPodToPlayerChallenge(input) {
    const identity = capturePodToPlayerChallengeIdentity(captureFriendlyChallengeIdentity(input));
    const point = await this.#readFriendlyPoint(identity.podId, identity.id);
    if (!isDeepStrictEqual(captureFriendlyChallengeIdentity(point), identity)) throw friendlyMissing();
    return point;
  }
  async #readOwnedFriendlyChallenge(value) {
    const { challengeId, role } = value, podId = friendlyCanonicalPod(value), path = friendlyChallengePath(podId, challengeId);
    return this.#withBoth(value, async () => {
      const point = captureFriendlyChallengePoint(await io(() => this.store.read(path)), podId, challengeId);
      if (!point || ['reserved', 'erased'].includes(point.state)) return null;
      const owned = point.state === 'survivor' ? point.owner : friendlyChallengeRef(point, role);
      if (!isDeepStrictEqual(owned, value)) throw corrupt();
      const entry = ownedFriendlyChallenge(point, role, refKey(value)), version = point.version;
      if (point.state === 'survivor') return { entry, version };
      const peer = friendlyChallengeRef(point, role === 'sender' ? 'recipient' : 'sender');
      try { await this.#assertBoth(peer); return { entry, version, friendlyPeer: peer }; }
      catch (error) {
        if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
        const redacted = redactedFriendlyExport(entry);
        return redacted ? { entry: redacted, version } : null;
      }
    });
  }
  async confirmFriendlyChallengeStreamVersion(point) {
    const path = friendlyChallengePath(point.podId, point.id).slice(0, -5);
    const version = await io(() => this.store.read(path + '/version.json'));
    await this.confirmFriendlyChallengeState(point);
    if (!Number.isSafeInteger(version) || version < 1) throw friendlyMissing();
    return version;
  }
  async confirmFriendlyChallengeState(point) {
    const path = friendlyChallengePath(point.podId, point.id).slice(0, -5) + '/state.json';
    // An unrelated append must not invalidate the acknowledgement of a
    // committed reply. A decline or erasure changes the state permanently.
    if (await io(() => this.store.read(path)) !== point.state) throw friendlyMissing();
  }
  async changeFriendlyChallenge(point, input, confirm) {
    const { podId, id } = point;
    return this.#withChallenge(point, async () => {
      await confirm?.();
      return this.#changeFriendlyPoint(podId, id, current => changeFriendlyChallengePoint(current, { ...input, now: this.now() }));
    });
  }
  async changeApprovedPodToPlayerChallenge(point, input, confirm) {
    const identity = capturePodToPlayerChallengeIdentity(captureFriendlyChallengeIdentity(point));
    const reply = input?.operation === 'reply';
    if (!['open', 'declined'].includes(point.state) || !exact(input, ['operation', 'role', 'requestId', ...(reply ? ['text'] : [])])
      || !['reply', 'decline'].includes(input.operation) || !friendlyRole(input.role) || !friendlyRequestId(input.requestId)
      || !reply && input.role !== 'recipient' || typeof confirm !== 'function') throw invalid();
    const change = { operation: input.operation, role: input.role, requestId: input.requestId };
    if (reply) { change.text = captureGroupText(input.text); if (change.text !== input.text) throw invalid(); }
    return this.#withChallenge(identity, async () => {
      if (await confirm() !== true) throw corrupt();
      return this.#changeFriendlyPoint(identity.podId, identity.id, current => {
        if (!current || !['open', 'declined'].includes(current.state)
          || !isDeepStrictEqual(captureFriendlyChallengeIdentity(current), identity)) throw friendlyMissing();
        return changeFriendlyChallengePoint(current, { ...change, now: this.now() });
      });
    });
  }
  async #withBoth(value, operation) {
    await this.#assertBoth(value);
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    await this.#assertBoth(value);
    if (failed) throw failure;
    return result;
  }
  // Internal evidence only. Membership and publication checks still apply.
  async discussionRootVersion(podId, id) {
    return this.#point.discussionRootVersion(podId, id);
  }
  // Nearby checks the listing and current owner outside this boundary. Keep
  // invalidation guards active through those final authorization checks.
  async publicPodTexts(podId, owner, publicAudience, track, watchAccess, { references = false, postRef, postId, onResolved } = {}) {
    const key = pod(podId), audience = capturePublicAudience(publicAudience);
    if (!ownerId(owner) || track !== undefined && typeof track !== 'function') throw invalid();
    if (postRef !== undefined && (typeof postRef !== 'string' || !/^[a-f0-9]{64}$/.test(postRef))) throw invalid();
    if (postId !== undefined && (postRef === undefined || typeof postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(postId))) throw invalid();
    if (onResolved !== undefined && (postRef === undefined || typeof onResolved !== 'function')) throw invalid();
    const guards = [this.watchPublicPodListing(key, owner)];
    let transferred = false;
    try {
      watchAccess?.(this.store, [key, author(owner)]);
      await this.#available(key);
      await this.#available(author(owner));
      // A stored report locator only selects a candidate. Resolve the
      // canonical source and match its full public reference on every read.
      const ref = entry => hash(['nearby-public-post-v1', key, owner, audience.publicFromVersion, audience.listingLifetime,
        entry.id, entry.revision, entry.createdAt, entry.content.text]);
      let ids;
      if (postId !== undefined) ids = [postId];
      else {
        const { candidates } = await this.#point.publicPostCandidates(key, audience);
        ids = candidates.filter(row => row.scope.ownerId === owner && (postRef === undefined || ref(row.entry) === postRef))
          .slice(0, postRef === undefined ? 3 : 1).map(row => row.entry.id);
      }
      if (ids.length) {
        const publicKeys = ids.map(publicTextGuard);
        guards.push(watchPendingRead(this.store, [...ids, ...publicKeys]));
        watchAccess?.(this.store, ids);
        watchAccess?.(this.store, publicKeys);
      }
      const texts = [];
      for (const id of ids) {
        const current = await this.resolvePublished(key, id, undefined, false, audience);
        if (current?.entry.revision !== 1 || current.scope.ownerId !== owner) continue;
        const { entry } = current;
        if (postRef !== undefined && ref(entry) !== postRef) continue;
        texts.push({ text: entry.content.text, createdAt: entry.createdAt, ...(references ? { postRef: ref(entry) } : {}) });
        onResolved?.(entry.id);
      }
      if (track) {
        track(() => guards.splice(0).map(finish => finish()).some(Boolean));
        transferred = true;
      }
      return texts;
    } finally {
      if (!transferred && guards.map(finish => finish()).some(Boolean)) throw unavailableContent();
    }
  }

  async publicPodTextHidden(podId, owner, target) {
    const { postId, receipt } = publicHideTarget(podId, owner, target);
    return this.#point.publicPodTextHidden(podId, postId, receipt);
  }

  async publicPodTextRetired(podId, owner, target, currentAudience) {
    const { postId, receipt } = publicHideTarget(podId, owner, target);
    return this.#point.publicPodTextRetired(podId, postId, receipt, currentAudience);
  }

  async fencePublicPodText(podId, owner, target) {
    const { postId, receipt } = publicHideTarget(podId, owner, target);
    return this.#point.fencePublicPodText(podId, postId, receipt);
  }

  async hidePublicPodText(podId, owner, publicAudience, target, confirm) {
    const { postId, postRef, receipt } = publicHideTarget(podId, owner, target);
    const audience = capturePublicAudience(publicAudience);
    if (typeof confirm !== 'function') throw invalid();
    if (await this.#point.publicPodTextHidden(podId, postId, receipt)) return true;
    const [source] = await this.publicPodTexts(podId, owner, audience, undefined, undefined, { postId, postRef });
    if (!source) throw unavailableContent();
    let finish;
    try {
      return await this.#point.hidePublicPodText(podId, postId, audience, receipt, async () => {
        // A retried CAS must let its own authorization read the current
        // public source. Retire only Nearby readers, never Pod discussions.
        finish?.();
        finish = undefined;
        if (await confirm() === false) return false;
        finish = beginReadInvalidation(this.store, publicTextGuard(postId));
      });
    } finally { finish?.(); }
  }

  async stage(input, content, attendanceHost, selectedMention, rootVersion, publicAudience) {
    const { scope: value, content: body } = captureGroupStage(input, content);
    captureRootVersion(value.kind, rootVersion);
    if (publicAudience !== undefined) {
      publicAudience = capturePublicAudience(publicAudience);
      if (value.kind !== 'post' || selectedMention !== undefined || !rootVersion || publicAudience.publicFromVersion > rootVersion) throw invalid();
    }
    if (value.kind === 'comment') {
      await this.#available(author(value.ownerId)); await this.#available(value.podId);
      const observed = await this.#point.assertCommentStage(value, async () => {
        if ((await this.#postState(value.podId, value.parentId)).removed) throw removedParent();
      });
      if (!exact(observed, ['admitted']) || typeof observed.admitted !== 'boolean') throw corrupt();
    }
    // #withBoth checks both registrations immediately after enrollment and
    // again after staging, including on failure.
    await this.#enrollRoots(value);
    return this.#withBoth(value, () => this.#point.stage(value, body, attendanceHost, selectedMention, rootVersion, publicAudience));
  }
  async stageStory(input, content, selection, resolve, rootVersion) {
    const { scope: value, content: body } = captureGroupStage(input, content), selected = captureStoryIntent(selection);
    if (value.kind !== 'post' || selectedStorySource(selected) && typeof resolve !== 'function') throw invalid();
    captureRootVersion(value.kind, rootVersion);
    await this.#enrollRoots(value); return this.#withBoth(value, () => this.#point.stageStory(value, body, selected, resolve, rootVersion));
  }
  async prepareReplyDelivery(input, expiresAt) { const value = scope(input); return this.#withBoth(value, () => this.#point.prepareReplyDelivery(value, expiresAt)); }
  async cancelReplyDelivery(input, workId, abort = false) { const value = scope(input); return this.#withBoth(value, () => this.#point.cancelReplyDelivery(value, workId, abort)); }
  async inspectReplyDelivery(podId, replyId, parentId) {
    await this.#available(podId);
    const observed = await this.#point.inspectReplyDelivery(podId, replyId, parentId);
    if (observed) await this.#assertBoth(observed.scope);
    await this.#available(podId); return observed;
  }
  async enrollMeetupAnnouncementRecipient(ownerId, podId) {
    const value = scope({ kind: 'meetup-announcement-recipient', podId, ownerId });
    await this.register(value);
    await this.#withBoth(value, () => io(() => registerMeetupAnnouncementRecipient(this.store, podId, ownerId)));
  }
  async enrollMentionRecipient(ownerId, podId, memberId) {
    const value = scope({ kind: 'mention-recipient', podId, ownerId, memberKey: mentionMemberKey(memberId) });
    await this.register(value);
    return this.#withBoth(value, async () => {
      const saved = await this.#change(mentionEnrollmentPath(podId, value.memberKey),
        raw => raw ?? { accountId: ownerId }, readMentionEnrollment);
      if (saved?.accountId !== ownerId) throw closed();
    });
  }
  async readMentionRecipient(podId, memberKey) {
    if (!/^[a-f0-9]{64}$/.test(memberKey)) throw invalid();
    await this.#available(pod(podId));
    const saved = readMentionEnrollment(await io(() => this.store.read(mentionEnrollmentPath(podId, memberKey))));
    if (saved) await this.#assertBoth(scope({ kind: 'mention-recipient', podId, ownerId: saved.accountId, memberKey }));
    return saved;
  }
  async readPostMention(podId, postId) {
    const key = pod(podId);
    await this.#available(key);
    const saved = await this.#point.readPostMention(key, postId);
    if (saved?.scope) await this.#assertBoth(saved.scope);
    await this.#available(key);
    return saved;
  }
  async confirmMeetupAnnouncementRecipient(ownerId, podId, epoch) {
    const value = scope({ kind: 'meetup-announcement-recipient', podId, ownerId });
    await this.#withBoth(value, () => io(() => confirmMeetupAnnouncementRecipient(this.store, podId, ownerId, epoch, this.now())));
  }
  async meetupAnnouncementPreferenceConfirmed(ownerId, podId, epoch) {
    const hint = await io(() => readMeetupAnnouncementRecipient(this.store, podId, ownerId));
    return hint?.requestEpoch === epoch;
  }
  async readMeetupAnnouncement(podId, planId) {
    await this.#available(pod(podId));
    const saved = await this.#point.readMeetupAnnouncement(podId, planId);
    if (saved) await this.#assertBoth(saved.scope);
    await this.#available(podId);
    return saved;
  }
  async advanceMeetupAnnouncement(saved, nextCursor) {
    return this.#withBoth(saved.scope, () => this.#point.advanceMeetupAnnouncement(saved.scope, saved.placement, saved.work, nextCursor));
  }
  async pageMeetupAnnouncements(podId, cursor, limit) {
    await this.#available(pod(podId));
    return this.#point.pageMeetupAnnouncements(podId, cursor, limit);
  }
  async publish(input, revision, delivery, announceMeetup) {
    const { scope: value } = captureGroupPublication(input, revision);
    return this.#withBoth(value, () => this.#point.publish(value, revision, value.kind === 'comment' ? async () => {
      if ((await this.#postState(value.podId, value.parentId)).removed) throw removedParent();
    } : undefined, delivery, announceMeetup));
  }
  async revise(input, change, original) { const { scope: value, change: edit, placement } = captureGroupChange(input, change, original); return this.#withBoth(value, () => this.#point.revise(value, edit, placement)); }
  async readPublished(input) { const value = scope(input); return this.#withBoth(value, () => this.#point.readPublished(value)); }
  async readOwned(input) { const value = scope(input); return this.#withBoth(value, () => this.#point.readOwned(value)); }

  async #report(id, key) {
    if (!isPodReportId(key)) throw invalid();
    const saved = reportRecord(await io(() => this.store.read(reportPath(pod(id), key))), key, id);
    if (saved === null || saved.state === 'erased') return null;
    try { return await this.#withBoth(scope(saved.scope), async () => {
      const fresh = reportRecord(await io(() => this.store.read(reportPath(id, key))), key, id);
      return fresh?.state === 'erased' ? null : fresh;
    }); }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') return null; throw error; }
  }

  async reportByRequest(podId, ownerId, requestId) {
    const value = scope({ kind: 'pod-report', podId, ownerId, requestId }), key = reportKey(value);
    return this.#report(podId, key);
  }

  async createReport(podId, ownerId, requestId, target, reason) {
    const value = scope({ kind: 'pod-report', podId, ownerId, requestId }), key = reportKey(value), time = this.now();
    const candidate = reportRecord({ scope: value, target, reason, createdAt: time, updatedAt: time, state: 'open' }, key, podId);
    await this.register(value);
    const row = await this.#withBoth(value, () => this.#change(reportPath(podId, key), raw => {
      const saved = reportRecord(raw, key, podId);
      if (saved?.state === 'erased') throw closed();
      if (saved && (!isDeepStrictEqual(saved.target, target) || saved.reason !== reason)) throw closed();
      return saved ?? candidate;
    }, raw => reportRecord(raw, key, podId)));
    return { key, row };
  }

  async readReport(podId, key) {
    const row = await this.#report(podId, key);
    if (!row) throw unavailableContent();
    return row;
  }

  async reportPage(podId, after = null) {
    const id = pod(podId), limit = 15;
    if (after !== null && !isPodReportId(after)) throw invalid();
    await this.#available(id);
    const page = await io(() => this.store.page(`${reportsPath(id)}.json`, { limit, cursor: after, direction: 'asc' }));
    if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > limit
      || page.nextCursor !== null && (!isPodReportId(page.nextCursor) || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
    let last = after;
    for (const item of page.items) {
      if (!exact(item, ['key', 'value']) || !isPodReportId(item.key) || last !== null && item.key <= last) throw corrupt();
      reportRecord(item.value, item.key, id);
      last = item.key;
    }
    await this.#available(id);
    return { keys: page.items.filter(item => item.value?.state !== 'erased').map(item => item.key), nextCursor: page.nextCursor };
  }

  async finalizeReportPage(podId, keys) {
    const id = pod(podId);
    const rows = await Promise.all(keys.map(async key => ({ key, row: await this.#report(id, key) })));
    await this.#available(id);
    return rows.filter(item => item.row !== null);
  }

  async transitionReport(podId, key, from, to, revision) {
    const row = await this.readReport(podId, key), value = scope(row.scope), time = this.now();
    return this.#withBoth(value, () => this.#change(reportPath(podId, key), raw => {
      const saved = reportRecord(raw, key, podId);
      if (!saved || saved.state === 'erased') throw closed();
      if (saved.state === to && to !== 'removing' || to === 'removing' && saved.state === 'removed') return saved;
      if (to === 'removing' && saved.state === 'removing') {
        if (saved.removeRevision > revision) throw closed();
        if (saved.removeRevision === revision) return saved;
      } else if (saved.state !== from || from === 'removing' && saved.removeRevision !== revision) throw closed();
      const { removeRevision, ...rest } = saved;
      return { ...rest, state: to, updatedAt: Math.max(saved.updatedAt, time), ...(to === 'removing' ? { removeRevision: revision } : {}) };
    }, raw => reportRecord(raw, key, podId)));
  }

  async reportSource(podId, target) {
    const value = captureGroupId({ podId, id: target.id, ...(target.parentId ? { parentId: target.parentId } : {}) });
    await this.#available(podId);
    const key = `ref_${value.id.slice(value.id.indexOf('_') + 1)}`;
    const found = (await this.#bucket(podId, bucketKey(key)))?.refs?.[key];
    if (!found || found.kind !== value.kind || found.parentId !== value.parentId) return null;
    try { return await this.resolvePublished(podId, value.id, value.parentId); }
    catch (error) {
      if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
      await this.#available(podId);
      return null;
    }
  }

  async reportSourceRevision(found) {
    try { return await this.#withBoth(scope(found.scope), () => this.#point.reportSourceRevision(found.scope, found.placement)); }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') return null; throw error; }
  }
  async #participantPlan(value, original) {
    if (!exact(original, ['id', 'key']) || original.id !== value.planId) throw invalid();
    const found = await this.resolvePublished(value.podId, value.planId);
    if (!found) throw unavailableContent();
    const pinned = captureGroupRemoval(found.scope, original);
    if (found.scope.kind !== 'meetup' || found.entry.kind !== 'meetup' || found.entry.revision !== value.planRevision
      || found.entry.content.status !== 'scheduled' || pinned.placement.key !== found.placement.key) throw closed();
    return { planScope: scope(found.scope), placement: pinned.placement };
  }
  async #participantScope(value, token) {
    token = participation.binding(token);
    const key = pod(value.podId), part = bucketKey(token.referenceId), before = await this.#head(key);
    if (!before || before.state !== 'active' || !before.buckets[part]) throw closed();
    const row = await this.#bucket(key, part), literal = row?.refs?.[token.referenceId];
    if (!literal || literal.state === 'erased' || literal.kind !== 'plan-participation' || literal.planId !== value.planId
      || literal.memberId !== value.memberId || literal.externalId !== value.externalId
      || literal.podId !== key || !participation.sameBinding(participation.ownerBinding(literal), token)) throw closed();
    await this.#assertBoth(literal); return literal;
  }
  async #withParticipant(proof, operation) {
    await this.#assertBoth(proof.planScope);
    if (proof.recipientScope) await this.#assertBoth(proof.recipientScope);
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    await this.#assertBoth(proof.planScope);
    if (proof.recipientScope) await this.#assertBoth(proof.recipientScope);
    if (failed) throw failure; return result;
  }
  #participantResult(value, proof, result) {
    if (!exact(result, ['state', 'version']) || !['none', 'available', 'invited', 'interested', 'declined', 'withdrawn'].includes(result.state)
      || !Number.isSafeInteger(result.version) || result.version < 0) throw corrupt();
    const saved = { state: result.state, version: result.version };
    this.#participationResults.set(saved, { ...proof, input: value, result: { ...saved } }); return saved;
  }
  async readPlanParticipant(input, original) {
    const value = participation.capture(input), proof = await this.#participantPlan(value, original);
    const observed = await this.#withParticipant(proof, () => this.#point.inspectPlanParticipant(value, proof.placement));
    if (!exact(observed, ['state', 'version', 'binding'])) throw corrupt();
    proof.binding = observed.binding === null ? null : participation.binding(observed.binding);
    proof.recipientScope = proof.binding ? await this.#participantScope(value, proof.binding) : null;
    return this.#withParticipant(proof, () => this.#participantResult(value, proof, { state: observed.state, version: observed.version }));
  }
  async #withAttendance(found, run) {
    const { scope: planScope, placement } = captureGroupRemoval(found.scope, found.placement);
    if (planScope.kind !== 'meetup') throw invalid();
    const input = { podId: planScope.podId, planId: placement.id };
    return this.#withBoth(planScope, () => run(input, placement));
  }
  async changePlanAttendance(found, authority, change, requester, observe) {
    authority = { ...authority, viewerActorKey: participation.actorKey(requester) };
    return this.#withAttendance(found, async (input, placement) => {
      const point = await this.#point.inspectPlanAttendance(input, placement);
      const slot = change.operation === 'confirm' ? point.attendance?.slots[participation.key(change.externalId ?? change.memberId)]
        : this.#point.ownAttendanceSlot(point, authority);
      const nearbyRequest = change.operation === 'request' && (nearbyRequestId(authority.inviteId) || comePlayId(authority.inviteId));
      // An existing member slot has no external proof field. Keep its ordinary
      // member flow instead of dropping the proof from a new external request.
      if (nearbyRequest && slot?.memberId) throw closed();
      const proof = { planScope: found.scope, placement };
      let binding;
      if (change.operation === 'request') {
        const projected = this.#point.projectPlanAttendance(point, input.podId, authority);
        if (projected.status !== 'open' || projected.isHost) throw closed();
        if (!slot) {
          const participant = attendanceExternal(authority.viewerId) ? { externalId: authority.viewerId } : { memberId: authority.viewerId };
          proof.recipientScope = participation.owned({ ...input, kind: 'plan-participation', ...participant, ownerId: requester });
          await this.register(proof.recipientScope);
          binding = participation.ownerBinding(proof.recipientScope);
        }
      }
      if (change.operation !== 'configure' && !binding) {
        if (!slot || slot.state === 'erased') throw closed();
        if (change.externalId) {
          const exactVersion = slot.state === 'requested' ? change.expectedVersion === slot.version
            : slot.state === 'confirmed' && change.expectedVersion === slot.version - 1 && slot.last.requestId === change.requestId;
          // A newer pending seat must obtain its own invitation proof, even
          // when the caller already expects its next version.
          if (!exactVersion) throw closed();
        }
        proof.recipientScope = await this.#participantScope({ ...input, ...attendanceParticipant(slot) }, slot.binding);
        if (change.operation !== 'confirm' && requester !== proof.recipientScope.ownerId) throw closed();
        binding = slot.binding;
      }
      return this.#withParticipant(proof, async () => {
        // Exact replay of an already confirmed seat has no pending invitation
        // to authorize. The point's terms and receipt still decide that retry.
        const pendingInvite = change.externalId && slot?.state === 'requested' ? slot.inviteId : undefined;
        const admittingNearby = nearbyRequest || nearbyRequestId(pendingInvite) || comePlayId(pendingInvite)
          || change.operation === 'reconfirm' && comePlayId(authority.inviteId);
        const canonical = admittingNearby ? { ...input, planRevision: found.entry.revision } : input;
        const verify = () => observe(proof.recipientScope?.ownerId, pendingInvite);
        if (await verify() === false) throw closed();
        return this.#point.changePlanAttendance(canonical, placement, authority, change, binding,
          attendanceExternal(authority.viewerId) || change.externalId ? verify : undefined);
      });
    });
  }
  // Read-only authority for voluntary comparisons. Project reconciled seats
  // in memory, never run the attendance repair write or return logistics.
  async observeDeckAttendance(found, authority, accounts, guard) {
    return this.#withAttendance(found, async (input, placement) => {
      const point = await this.#point.inspectPlanAttendance(input, placement);
      const projection = this.#point.projectPlanAttendance(point, input.podId, authority);
      if (projection.status !== 'open' || point.revision !== found.entry.revision
        || !projection.isHost && projection.mySeat?.state !== 'confirmed') return null;
      guard(found.scope.ownerId, authority.hostId, author(found.scope.ownerId));
      const eligible = new Map([...accounts].map(account => [participation.actorKey(account), account]));
      const seats = [];
      for (const slot of Object.values(point.attendance.slots)) {
        if (!slot.memberId || slot.state !== 'confirmed' || authority.members.get(slot.memberId) !== slot.epoch) continue;
        const accountId = eligible.get(slot.binding.actorKey);
        if (!accountId) continue;
        guard(accountId, slot.memberId, author(accountId));
        const scope = await this.#participantScope({ ...input, memberId: slot.memberId }, slot.binding);
        if (scope.ownerId !== accountId) throw corrupt();
        seats.push({ accountId, memberId: slot.memberId, version: slot.version });
      }
      return { seats, occupied: projection.occupied, termsRevision: projection.termsRevision,
        configVersion: projection.configVersion, revision: point.revision, digest: hash(point.attendance) };
    });
  }
  async readPlanAttendance(found, authority, requester) {
    authority = { ...authority, viewerActorKey: participation.actorKey(requester) };
    return this.#withAttendance(found, async (input, placement) => {
      let point = await this.#point.inspectPlanAttendance(input, placement);
      if (this.#point.needsPlanAttendanceReconciliation(point, authority)) {
        point = await this.#point.changePlanAttendance(input, placement, authority);
      }
      const projection = this.#point.projectPlanAttendance(point, input.podId, authority);
      const own = this.#point.ownAttendanceSlot(point, authority);
      let recipientScope;
      if (own && own.state !== 'erased' && projection.mySeat && projection.mySeat.state !== 'none') {
        recipientScope = await this.#participantScope({ ...input, ...attendanceParticipant(own) }, own.binding);
        if (recipientScope.ownerId !== requester) throw closed();
      }
      const pendingNearby = projection.isHost && authority.externalEnabled ? projection.requests.flatMap(row => {
        const slot = row.externalId && point.attendance.slots[participation.key(row.externalId)];
        return nearbyRequestId(slot?.inviteId) || comePlayId(slot?.inviteId) ? [slot] : [];
      }) : [];
      return { projection, revision: point.revision, digest: hash(point.attendance ?? null), recipientScope, inviteId: own?.inviteId, pendingNearby };
    });
  }
  async filterNearbyAttendanceRequests(found, observed, authorize) {
    if (!observed.pendingNearby.length) return observed.projection.requests;
    const omitted = new Set(await Promise.all(observed.pendingNearby.map(async slot => {
      try {
        const recipient = await this.#participantScope({ podId: found.scope.podId, planId: found.entry.id, externalId: slot.externalId }, slot.binding);
        if (await authorize(recipient.ownerId, slot.inviteId)) return null;
      } catch (cause) {
        if (cause?.code !== 'GROUP_REGISTRY_CLOSED') throw cause;
      }
      return slot.externalId;
    })));
    return observed.projection.requests.filter(row => !omitted.has(row.externalId));
  }
  async confirmPlanAttendance(found, observed, recheckAuthority) {
    const { scope: planScope, placement } = captureGroupRemoval(found.scope, found.placement);
    if (planScope.kind !== 'meetup') throw invalid();
    await this.#assertBoth(planScope);
    if (observed.recipientScope) await this.#assertBoth(observed.recipientScope);
    if (await recheckAuthority() !== true) return false;
    // Source last. Account and roster I/O can outlast a withdrawal, cancellation
    // or a terms change without changing the Pod membership revision.
    const point = await this.#point.inspectPlanAttendance({ podId: planScope.podId, planId: placement.id }, placement);
    return point.revision === observed.revision && hash(point.attendance ?? null) === observed.digest;
  }
  async inspectPlanInvitation(route) {
    const { podId, planId, planRevision, memberKey } = route;
    if (typeof memberKey !== 'string' || !/^p_[a-f0-9]{64}$/.test(memberKey)) throw invalid();
    const found = await this.resolvePublished(podId, planId);
    if (!found || found.entry.revision !== planRevision || found.entry.content.status !== 'scheduled') throw unavailableContent();
    const slot = await this.#point.inspectPlanInvitation(route);
    if (!slot || slot.state === 'erased') return { slot, found };
    const recipient = await this.#participantScope({ podId, planId, memberId: slot.memberId }, slot.binding);
    await this.#assertBoth(found.scope);
    await this.#assertBoth(recipient);
    // Enrollment reads may wait. Confirm the exact canonical slot after them.
    const current = await this.#point.inspectPlanInvitation(route);
    if (!isDeepStrictEqual(current, slot)) throw corrupt();
    return { slot, found, recipientAccountId: recipient.ownerId };
  }
  async confirmPlanInvitation({ found, slot, recipientAccountId }) {
    const { scope: plan, placement } = captureGroupRemoval(found.scope, found.placement);
    if (plan.kind !== 'meetup' || !slot?.inviteUpdate || slot.planRevision !== found.entry.revision) throw invalid();
    const { memberId, planRevision, hostEpoch, memberEpoch, state, version, binding, inviteUpdate } = slot;
    const input = participation.capture({ podId: plan.podId, planId: placement.id, planRevision, memberId, hostEpoch, memberEpoch });
    await this.#assertBoth(plan);
    const recipient = await this.#participantScope(input, binding);
    if (recipient.ownerId !== recipientAccountId) throw closed();
    return this.#point.confirmPlanParticipant(input, placement, { state, version }, binding, inviteUpdate);
  }
  async changePlanParticipant(input, original, recipientOwnerId, prepareInvitation, authorizeInvitation) {
    const captured = participation.capture(input, true), value = participation.capture(Object.fromEntries(Object.entries(captured).filter(([key]) => !['operation', 'expectedVersion', 'requestId'].includes(key))));
    const proof = await this.#participantPlan(value, original);
    let available = false;
    if (captured.operation === 'allow') {
      if (!ownerId(recipientOwnerId)) throw invalid();
      proof.recipientScope = participation.owned({ kind: 'plan-participation', podId: value.podId, planId: value.planId, memberId: value.memberId, ownerId: recipientOwnerId });
      await this.register(proof.recipientScope); proof.binding = participation.ownerBinding(proof.recipientScope);
    } else {
      const observed = await this.#withParticipant(proof, () => this.#point.inspectPlanParticipant(value, proof.placement));
      if (!exact(observed, ['state', 'version', 'binding']) || observed.binding === null) throw closed();
      available = observed.state === 'available' && observed.version === captured.expectedVersion;
      proof.binding = participation.binding(observed.binding); proof.recipientScope = await this.#participantScope(value, proof.binding);
      if (recipientOwnerId !== undefined && recipientOwnerId !== proof.recipientScope.ownerId) throw invalid();
    }
    const result = await this.#withParticipant(proof, async () => {
      const newInvitation = available && captured.operation === 'invite';
      if (newInvitation && authorizeInvitation) await authorizeInvitation(proof.recipientScope.ownerId);
      const marker = newInvitation && typeof prepareInvitation === 'function'
        ? await prepareInvitation(proof.recipientScope.ownerId) : undefined;
      if (newInvitation && prepareInvitation && authorizeInvitation) await authorizeInvitation(proof.recipientScope.ownerId);
      return this.#point.changePlanParticipant(captured, proof.placement, proof.binding, marker);
    });
    return this.#participantResult(captured, proof, result);
  }
  prepareMemberPlanParticipant(requester, purpose, input, original, result) {
    const proof = this.#participationResults.get(result); if (!proof) throw invalid();
    this.#participationResults.delete(result);
    if (!ownerId(requester) || !['read', 'change'].includes(purpose) || JSON.stringify(proof.input) !== JSON.stringify(participation.capture(input, purpose === 'change'))
      || !exact(original, ['id', 'key']) || original.id !== proof.placement.id || original.key !== proof.placement.key) throw invalid();
    const handle = Object.freeze(Object.create(null)); this.#participationBatches.set(handle, { ...proof, requester, purpose }); return handle;
  }
  async finalizeMemberPlanParticipant(requester, purpose, input, handle) {
    const proof = this.#participationBatches.get(handle); if (!proof) throw invalid();
    this.#participationBatches.delete(handle);
    if (proof.requester !== requester || proof.purpose !== purpose || JSON.stringify(proof.input) !== JSON.stringify(participation.capture(input, purpose === 'change'))) throw invalid();
    const value = participation.capture(Object.fromEntries(Object.entries(proof.input).filter(([key]) => !['operation', 'expectedVersion', 'requestId'].includes(key))));
    // Finish enrollment observations before the single final point confirmation,
    // so their waits cannot hide a newer plan or participant-slot change.
    await this.#assertBoth(proof.planScope);
    if (proof.recipientScope) await this.#assertBoth(proof.recipientScope);
    if (await this.#point.confirmPlanParticipant(value, proof.placement, proof.result, proof.binding) !== true) throw corrupt();
    return { ...proof.result };
  }
  async resolvePublished(id, recordId, parentId, includeAttendanceHost = false, publicAudience) {
    const value = captureGroupId({ podId: id, id: recordId, ...(parentId === undefined ? {} : { parentId }) }), key = pod(value.podId);
    await this.#available(key);
    let result, observedScope, failure, failed = false;
    try {
      result = await this.#point.resolvePublished(key, value.id, value.parentId, includeAttendanceHost, publicAudience);
      if (result) {
        if (result.scope.podId !== key || result.entry.id !== value.id || result.entry.kind !== value.kind) throw corrupt();
        observedScope = result.scope;
        if (!await io(() => this.#point.isRetained(result.scope, result.placement))) result = null;
      }
    } catch (error) { failure = error; failed = true; }
    if (observedScope) {
      try { await this.#assertBoth(observedScope); }
      catch (error) { failure = error; failed = true; }
    }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  // A known ID hashes the existing literal scope. Use only its exact Pod slot;
  // cleanup markers route namespace work but cannot establish an author's rights.
  async resolveRemoval(id, recordId, authorize, parentId) {
    const value = captureGroupId({ podId: id, id: recordId, ...(parentId === undefined ? {} : { parentId }) }), key = pod(value.podId);
    if (authorize !== undefined && typeof authorize !== 'function') throw invalid();
    await this.#available(key);
    let result, failure, failed = false;
    try {
      const referenceId = `ref_${value.id.slice(value.id.indexOf('_') + 1)}`, part = bucketKey(referenceId);
      const before = await this.#head(key);
      if (before?.buckets?.[part]) {
        const slot = await this.#bucket(key, part), raw = slot?.refs?.[referenceId];
        if (raw && raw.state !== 'erased') {
          const found = scope(raw);
          if (found.podId !== key || found.kind !== value.kind || found.parentId !== value.parentId || refKey(found) !== referenceId) throw corrupt();
          await this.#assertBoth(found);
          // Let the source boundary retain the literal owner even if later point
          // I/O fails. This callback conveys no durable or copied permission hint.
          if (authorize) await authorize(structuredClone(found));
          const original = await this.#point.resolveRemoval(found, value.id);
          if (original) {
            let captured;
            try { captured = captureGroupRemoval(found, original); } catch { throw corrupt(); }
            await this.#assertBoth(found);
            result = captured;
          }
        }
      }
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result ?? null;
  }
  async removePublished(input, original, expectedRevision) {
    const { scope: value, placement } = captureGroupRemoval(input, original);
    return this.#withBoth(value, () => this.#point.removePublished(value, placement, expectedRevision));
  }
  prepareMemberRemoval(requester, input, original, receipt) {
    if (!ownerId(requester)) throw invalid();
    const { scope: value, placement } = captureGroupRemoval(input, original);
    const handle = Object.freeze(Object.create(null));
    this.#removalBatches.set(handle, { requester, podId: value.podId, purpose: 'remove', scope: value, placement, receipt });
    return handle;
  }
  async finalizeMemberRemoval(requester, id, purpose, handle) {
    const batch = this.#removalBatches.get(handle);
    if (!batch) throw invalid();
    this.#removalBatches.delete(handle);
    if (batch.requester !== requester || batch.podId !== id || batch.purpose !== purpose) throw invalid();
    await this.#withBoth(batch.scope, async () => {
      const result = await this.#point.finalizeRemoval(batch.scope, batch.placement, batch.receipt);
      if (!exact(result, ['removed']) || result.removed !== true) throw corrupt();
    });
    return { podId: id, id: batch.placement.id, ...(batch.scope.kind === 'comment' ? { parentId: batch.scope.parentId } : {}), removed: true };
  }
  // Consult only the registered root owner, never the body or a caller-supplied
  // author. Erased roots have no owner; their replies retain separate authors.
  async discussionParentOwner(id, recordId) {
    return (await this.#knownPost(pod(id), recordId))?.ownerId;
  }
  async #knownPost(id, recordId) {
    const value = captureGroupId({ podId: id, id: recordId });
    if (!['post', 'message', 'meetup'].includes(value.kind)) throw invalid();
    const ref = `ref_${recordId.slice(recordId.indexOf('_') + 1)}`, part = bucketKey(ref), before = await this.#head(id);
    if (!before || before.state !== 'active' || !before.buckets[part]) return null;
    const slot = await this.#bucket(id, part), raw = slot?.refs?.[ref];
    if (!raw || raw.state === 'erased') return null;
    const found = scope(raw);
    if (found.kind !== value.kind || found.podId !== id || groupIdForScope(found) !== recordId) throw corrupt();
    return found;
  }
  async #postState(id, recordId, originalScope, originalPlacement, enrollment, timing) {
    // Only a previously admitted Discussions root has fixed registration
    // addresses. Finish both observations before interpreting either result.
    const pair = enrollment && await Promise.allSettled([
      this.#point.observeDiscussionCandidate(id, recordId, originalPlacement?.key, 'preliminary'),
      this.#readDiscussionReferences(enrollment, timing?.initialHeads),
    ]);
    if (pair && pair[0].status === 'rejected') throw pair[0].reason;
    const observed = pair ? pair[0].value : await this.#point.observePost(id, recordId, originalPlacement?.key);
    if (observed === null) throw unavailableContent();
    if (!exact(observed, ['removed']) || typeof observed.removed !== 'boolean') throw corrupt();
    if (observed.removed) return { removed: true };
    const value = originalScope ?? await this.#knownPost(id, recordId);
    if (!value) {
      const after = await this.#point.observePost(id, recordId, originalPlacement?.key);
      if (exact(after, ['removed']) && after.removed === true) return { removed: true };
      throw corrupt();
    }
    const closedAuthor = async () => { const head = await this.#head(author(value.ownerId)); return head !== null && head.state !== 'active'; };
    try {
      if (enrollment) {
        if (pair[1].status === 'rejected') throw pair[1].reason;
        // Either the captured status or the registration reads could finish
        // last. Check both lifetimes after the slower observation.
        await this.#discussionHeads(enrollment);
      } else {
        if (await closedAuthor()) return { removed: true };
        await this.#assertBoth(value);
      }
    }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED' && await closedAuthor()) return { removed: true }; throw error; }
    // On a page, the ordered final observation waits for all registrations.
    // This provisional status alone can never authorize a response.
    if (enrollment && timing?.deferFinal) return observed;
    if (enrollment) {
      const { scope, placement } = captureGroupRemoval(originalScope, originalPlacement);
      if (scope.podId !== id || placement.id !== recordId) throw corrupt();
    }
    const after = enrollment
      ? await this.#point.observeDiscussionCandidate(id, recordId, originalPlacement?.key, 'final')
      : await this.#point.observePost(id, recordId, originalPlacement?.key);
    if (!exact(after, ['removed']) || typeof after.removed !== 'boolean') throw corrupt();
    return after;
  }
  async #feedCandidate(candidate, parentId) {
    if (parentId === undefined) {
      const { scope, placement } = candidate.enrollment ?? candidate, { entry } = candidate;
      const marker = { id: entry.id, kind: 'post', removed: true };
      if ((await this.#postState(scope.podId, entry.id, scope, placement)).removed) return marker;
      try {
        const admitted = await this.#admitMemberRow({ scope, placement, entry });
        if (admitted) return admitted;
      } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      return (await this.#postState(scope.podId, entry.id, scope, placement)).removed ? marker : null;
    }
    if (!exact(candidate, ['scope', 'entry'])) throw corrupt();
    let value;
    try { value = scope(candidate.scope); } catch { throw corrupt(); }
    if (value.kind !== 'comment' || value.parentId !== parentId
      || candidate.entry?.id !== groupIdForScope(value) || candidate.entry.kind !== value.kind || candidate.entry.parentId !== parentId) throw corrupt();
    ownedEntry(value, candidate.entry);
    const entry = await this.#historyEntry(value);
    return entry ? { scope: value, entry } : null;
  }
  async #feedResponse(id, input, parentId) {
    const key = pod(id), options = parentId === undefined ? captureGroupFeed(key, input) : captureGroupComments(key, parentId, input);
    await this.#available(key);
    let result, failure, failed = false;
    try {
      const page = parentId === undefined ? await readMemberFeedPage(this.#point, key, options) : await this.#point.commentCandidates(key, parentId, options);
      if (!exact(page, parentId === undefined ? ['candidates', 'nextCursor'] : ['candidates', 'nextCursor', 'parentRemoved'])
        || !Array.isArray(page.candidates) || page.candidates.length > options.limit
        || page.nextCursor !== null && typeof page.nextCursor !== 'string'
        || parentId !== undefined && typeof page.parentRemoved !== 'boolean') throw corrupt();
      try {
        if (parentId === undefined) captureGroupFeed(key, { ...options, cursor: page.nextCursor });
        else captureGroupComments(key, parentId, { ...options, cursor: page.nextCursor });
      } catch { throw corrupt(); }
      const resolved = [];
      for (const candidate of page.candidates) {
        if (candidate?.removed === true) {
          if (parentId !== undefined || !exact(candidate, ['id', 'kind', 'removed']) || candidate.kind !== 'post') throw corrupt();
          if ((await this.#postState(key, candidate.id)).removed) resolved.push({ id: candidate.id, kind: 'post', removed: true });
        } else {
          if (candidate?.scope?.podId !== key) throw corrupt();
          const found = await this.#feedCandidate(candidate, parentId); if (found) resolved.push(found);
        }
      }
      const candidates = [];
      for (const candidate of resolved) {
        if (candidate.removed === true) { if ((await this.#postState(key, candidate.id)).removed) candidates.push(candidate); }
        else { const found = await this.#feedCandidate(candidate, parentId); if (found) candidates.push(found); }
      }
      if (parentId !== undefined) await this.#postState(key, parentId);
      result = { candidates, nextCursor: page.nextCursor };
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  async #historyEntry(value) {
    try { return await this.readPublished(value); }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') return null; throw error; }
  }
  async #historyResponse(id, input = {}) {
    const key = pod(id), options = captureGroupHistory(key, input);
    await this.#available(key);
    let result, failure, failed = false;
    try {
      const { candidates, nextCursor } = await this.#point.historyCandidates(key, options), eligible = [];
      for (const candidate of candidates) {
        if (await this.#historyEntry(candidate.scope)) eligible.push(candidate.scope);
      }
      // Re-read after candidate resolution: an earlier author or point may have
      // closed while a later candidate awaited its source. Never refill a page.
      const resolved = [];
      for (const value of eligible) {
        const entry = await this.#historyEntry(value);
        if (entry) resolved.push({ scope: value, entry });
      }
      const entries = [];
      for (const candidate of resolved) {
        try { await this.#assertBoth(candidate.scope); entries.push(candidate); }
        catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      result = { candidates: entries, nextCursor };
    } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }

  async history(id, input = {}) {
    const page = await this.#historyResponse(id, input);
    return { entries: page.candidates.map(candidate => candidate.entry), nextCursor: page.nextCursor };
  }
  #prepareMember(requester, podId, purpose, candidates, nextCursor = null, context = {}) {
    if (!ownerId(requester)) throw invalid();
    const handle = Object.freeze(Object.create(null));
    const saved = candidates.map(candidate => {
      if (candidate.removed === true) return { id: candidate.id, kind: candidate.kind, removed: true };
      const enrolled = ['history', 'feed', 'discussions'].includes(purpose);
      const value = enrolled ? candidate.enrollment.scope : scope(candidate.scope);
      const entry = ownedEntry(value, candidate.entry), row = { scope: value, entry: { ...entry, ownerId: value.ownerId } };
      if (enrolled) return { ...row, placement: candidate.enrollment.placement, enrollment: candidate.enrollment };
      const placement = { id: entry.id, key: `i_${String(entry.createdAt).padStart(16, '0')}_${entry.id}` };
      // Live Discussions roots already resolved the published scope. Bind it
      // to this one delivery so it uses the same final checks as a page row.
      if (purpose === 'live-entry' && context.collection === 'discussions') {
        return { ...row, placement, enrollment: this.#memberEnrollment(value, placement, true) };
      }
      return { ...row, placement };
    });
    this.#memberBatches.set(handle, { requester, podId, purpose, candidates: saved, nextCursor, ...context });
    return handle;
  }
  #memberEnrollment(scope, placement, discussions) {
    const authorKey = author(scope.ownerId), id = refKey(scope), part = bucketKey(id);
    return Object.freeze({ scope, placement, authorKey, id, part, discussions });
  }
  async #admitMemberRow({ scope, placement, entry }, discussionCount = 0) {
    const discussions = discussionCount > 0;
    const enrollment = this.#memberEnrollment(scope, placement, discussions);
    if (discussions) {
      // Read both exact registrations here and again at delivery.
      await this.#readDiscussionReferences(enrollment);
    } else {
      const { authorKey, id, part } = enrollment;
      await this.#assertReference(authorKey, id, part);
      await this.#assertReference(scope.podId, id, part);
    }
    let retained;
    try { retained = await this.#point.isMemberHistoryRetained(scope, placement); }
    finally {
      // A Discussion registration can retire only through author or Pod
      // closure. Check both after the locator, even when its read failed.
      if (discussionCount === 1 && retained === true) {
        // End a single admission with the Pod check, after the author.
        // It also proves this row's bucket is still registered.
        await this.#assertActiveHead(enrollment.authorKey, enrollment.part);
        await this.#assertActiveHead(scope.podId, enrollment.part);
      } else if (discussions) await this.#discussionHeads(enrollment);
      else await this.#confirmMemberEnrollment(enrollment);
    }
    if (typeof retained !== 'boolean') throw corrupt();
    return retained ? { entry, enrollment } : null;
  }
  async #discussionPair({ authorKey, scope }, check) {
    // A phase always settles both reads and reports author errors first.
    const checks = await Promise.allSettled([check(authorKey), check(scope.podId)]);
    for (const result of checks) if (result.status === 'rejected') throw result.reason;
  }
  async #discussionHeads(enrollment, podHead) {
    return this.#discussionPair(enrollment, key =>
      this.#assertActiveHead(key, enrollment.part, key === enrollment.scope.podId ? podHead : undefined));
  }
  async #readDiscussionReferences(enrollment, initialHeads) {
    if (!initialHeads) await this.#discussionHeads(enrollment);
    else if (initialHeads.status === 'rejected') throw initialHeads.reason;
    await this.#discussionPair(enrollment, key => this.#checkBucketReference(key, enrollment.id, enrollment.part));
  }
  async #confirmMemberEnrollment(enrollment) {
    const { scope, authorKey, id, part, discussions } = enrollment;
    // Once enrolled, an author's tuple can retire only through author or Pod
    // cleanup. A completed author drain leaves its marker in the Pod bucket.
    if (discussions) {
      await this.#discussionHeads(enrollment);
      return this.#confirmReference(scope.podId, id, part);
    }
    await this.#assertActiveHead(authorKey, part);
    await this.#assertReference(scope.podId, id, part);
  }
  async prepareMemberHistory(requester, id, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupHistory(key, input);
    await this.#available(key);
    let nextCursor;
    const retained = [], ready = [];
    try {
      const page = await readMemberHistoryPage(this.#point.store, key, options);
      nextCursor = page.nextCursor;
      for (const candidate of page.candidates) {
        try {
          const admitted = await this.#admitMemberRow(candidate);
          if (admitted) retained.push(admitted);
        } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      // An earlier author can close while a sibling's point observation waits.
      for (const candidate of retained) {
        try { await this.#confirmMemberEnrollment(candidate.enrollment); ready.push(candidate); }
        catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
    } finally {
      await this.#available(key);
    }
    return this.#prepareMember(requester, key, 'history', ready, nextCursor);
  }
  async prepareMemberFeed(requester, id, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupFeed(key, input), page = await this.#feedResponse(key, options);
    return this.#prepareMember(requester, key, 'feed', page.candidates, page.nextCursor, { collection: 'feed' });
  }
  async #discussionState(id, recordId, originalScope, originalPlacement, enrollment, timing) {
    try { return await this.#postState(id, recordId, originalScope, originalPlacement, enrollment, timing); }
    catch (error) { if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') return null; throw error; }
  }
  async prepareMemberDiscussions(requester, id, input = {}, preference) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupDiscussions(key, input); await this.#available(key);
    let ready = [], nextCursor, opening, checkedPod = false;
    try {
      const page = await readMemberDiscussionPage(this.#point, key, options, preference); nextCursor = page.nextCursor;
      captureGroupDiscussions(key, { ...options, cursor: nextCursor });
      // Only the one-slot opener can carry a second physical page. Keep the
      // first cursor and its optional marker separate even if the suffix is empty.
      if (preference?.includeFollowing === true && options.limit === 1 && options.cursor === null
        && nextCursor && !page.candidates.some(candidate => candidate.entry)) {
        const tail = await readMemberDiscussionPage(this.#point, key, { limit: 3, cursor: nextCursor }, { firstReadable: true });
        opening = { cursor: nextCursor, marker: page.candidates[0]?.id };
        page.candidates.push(...tail.candidates);
        nextCursor = tail.nextCursor;
        captureGroupDiscussions(key, { limit: 3, cursor: nextCursor });
      }
      // When a body precedes another slot, recheck the whole page after
      // admission. A single trailing body after markers must stay last.
      const recheck = page.candidates.slice(0, -1).some(candidate => candidate.entry);
      const admittedRows = await checkDiscussionRows(page.candidates, recheck ? 2 : 1, async candidate => {
        const recordId = candidate.entry?.id ?? candidate.id;
        if (!candidate.removed) {
          // The bounded page captured this published body and exact placement.
          // Enroll it now. The finalizer checks current state before delivery.
          let admitted;
          try { admitted = await this.#admitMemberRow(candidate, page.candidates.length); }
          catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
          if (admitted) return admitted;
        }
        // Failed admission can still retain an anonymous published root. Keep
        // fallback failures observable, including a missing/corrupt author root.
        const state = await this.#discussionState(key, recordId, candidate.scope, candidate.placement);
        if (!state) return;
        if (state.removed) return { id: recordId, kind: candidate.entry?.kind ?? candidate.kind, removed: true };
        if (candidate.removed) throw corrupt();
      });
      ready = admittedRows.filter(Boolean);
      if (recheck) {
        const confirmed = await checkDiscussionRows(ready, 2, async candidate => {
          if (candidate.removed) return candidate;
          try { await this.#confirmMemberEnrollment(candidate.enrollment); return candidate; }
          catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
        });
        ready = confirmed.filter(Boolean);
      }
      checkedPod = page.candidates.length === 1 && Boolean(ready[0]?.enrollment);
    } finally {
      if (!checkedPod) await this.#available(key);
    }
    return this.#prepareMember(requester, key, 'discussions', ready, nextCursor, { collection: 'discussions', opening });
  }
  async prepareMemberComments(requester, id, parentId, input = {}) {
    if (!ownerId(requester)) throw invalid();
    const key = pod(id), options = captureGroupComments(key, parentId, input), page = await this.#feedResponse(key, options, parentId);
    return this.#prepareMember(requester, key, 'comments', page.candidates, page.nextCursor, { collection: 'comments', parentId });
  }
  async prepareMemberSelectedReply(requester, input) {
    const value = captureMemberLive(input, true);
    if (value.kind !== 'comment' || value.surface !== 'discussions') throw invalid();
    await this.#available(value.podId);
    const parentState = await this.#postState(value.podId, value.parentId);
    const parent = parentState.removed ? { id: value.parentId, kind: 'post', removed: true }
      : await this.resolvePublished(value.podId, value.parentId);
    if (!parent) throw unavailableContent();
    const page = await this.#point.selectedCommentCandidates(value.podId, value.parentId, value.id);
    await this.#available(value.podId);
    return this.#prepareMember(requester, value.podId, 'selected-reply', [parent.removed ? parent : { scope: parent.scope, entry: parent.entry }, ...page.candidates],
      page.nextCursor, { parentId: value.parentId, selectedReplyId: value.id, liveBinding: JSON.stringify(value) });
  }
  async prepareMemberLiveAuthorization(requester, input) {
    const value = captureMemberLive(input);
    await this.#available(value.podId);
    if (value.parentId !== undefined) {
      await this.#postState(value.podId, value.parentId);
      await this.#available(value.podId);
    }
    return this.#prepareMember(requester, value.podId, 'live-authorize', [], null, { parentId: value.parentId, liveBinding: JSON.stringify(value) });
  }
  async prepareMemberLiveEntry(requester, input) {
    const value = captureMemberLive(input, true);
    const rootDiscussion = value.surface === 'discussions' && value.kind !== 'comment';
    if (rootDiscussion && (await this.#discussionState(value.podId, value.id))?.removed) {
      return this.#prepareMember(requester, value.podId, 'live-entry', [{ id: value.id, kind: value.kind, removed: true }], null,
        { collection: 'discussions', liveBinding: JSON.stringify(value) });
    }
    let found;
    try { found = await this.resolvePublished(value.podId, value.id, value.parentId); }
    catch (error) {
      if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
      await this.#available(value.podId);
      throw unavailableContent();
    }
    if (!found) throw unavailableContent();
    let literal;
    try { literal = scope(found.scope); } catch { throw corrupt(); }
    if (literal.podId !== value.podId || literal.kind !== value.kind || literal.parentId !== value.parentId
      || found.entry?.id !== value.id || found.entry.kind !== value.kind || found.entry.parentId !== value.parentId) throw corrupt();
    return this.#prepareMember(requester, value.podId, 'live-entry', [{ scope: literal, entry: found.entry }], null,
      { parentId: value.parentId, ...(rootDiscussion ? { collection: 'discussions' } : {}), liveBinding: JSON.stringify(value) });
  }
  prepareMemberMutation(requester, purpose, input, entry) {
    if (!['create', 'revise'].includes(purpose) || !ownerId(requester)) throw invalid();
    const value = scope(input);
    if (value.ownerId !== requester || entry?.ownerId !== requester) throw corrupt();
    return this.#prepareMember(requester, value.podId, purpose, [{ scope: value, entry }]);
  }
  async projectMemberAuthors(requester, id, purpose, handle, acquire, parentId, liveBinding) {
    const batch = this.#memberBatches.get(handle);
    if (!batch) throw invalid();
    // Projection consumes its source before any validation, callback or await.
    this.#memberBatches.delete(handle);
    if (batch.requester !== requester || batch.podId !== id || batch.purpose !== purpose
      || (['comments', 'live-authorize', 'live-entry', 'selected-reply'].includes(purpose) ? batch.parentId !== parentId : parentId !== undefined)
      || batch.liveBinding !== liveBinding
      || batch.authors !== undefined || typeof acquire !== 'function') throw invalid();
    const owners = [...new Set(batch.candidates.filter(candidate => !candidate.removed).map(candidate => candidate.scope.ownerId))];
    const authors = authorWitnesses(owners, await acquire([...owners]));
    const projected = Object.freeze(Object.create(null));
    this.#memberBatches.set(projected, { ...batch, authors });
    return projected;
  }
  // A sibling's delivery can outlast an earlier row's last observation.
  // Keep only the captured body or a published removal marker. Never fetch
  // replacement content, author names or another page here.
  async #recheckDiscussionRow(candidate, entry) {
    if (!entry || entry.removed) return entry;
    const { scope, placement, enrollment } = candidate;
    let state;
    try { state = await this.#point.observeDiscussionCandidate(scope.podId, entry.id, placement.key, 'final'); }
    catch (error) { if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') return; throw error; }
    if (state === null) return;
    if (!exact(state, ['removed']) || typeof state.removed !== 'boolean') throw corrupt();
    if (!state.removed) {
      try {
        await this.#assertActiveHead(enrollment.authorKey, enrollment.part);
        return entry;
      } catch (error) {
        if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
        if (!(await this.#discussionState(scope.podId, entry.id, scope, placement, enrollment))?.removed) return;
      }
    }
    return { id: entry.id, kind: entry.kind, removed: true };
  }
  async finalizeMemberResponse(requester, id, purpose, handle, confirmAuthors, parentId, liveBinding, confirmReader, guardPage) {
    const batch = this.#memberBatches.get(handle);
    if (!batch) throw invalid();
    // Every recognized attempt consumes the handle, including invalid bindings,
    // failed I/O and reentry while its first finalizer is still awaiting storage.
    this.#memberBatches.delete(handle);
    if (batch.requester !== requester || batch.podId !== id || batch.purpose !== purpose
      || (['comments', 'live-authorize', 'live-entry', 'selected-reply'].includes(purpose) ? batch.parentId !== parentId : parentId !== undefined)
      || batch.liveBinding !== liveBinding
      || batch.authors === undefined && confirmAuthors !== undefined) throw invalid();
    const key = pod(id), discussionRows = batch.collection === 'discussions' && batch.candidates.length > 0;
    const siblings = discussionRows && batch.candidates.length > 1;
    const podHead = await this.#available(key);
    let result, failure, failed = false;
    try {
      let labels, firstHeads;
      if (batch.authors !== undefined) {
        if (typeof confirmAuthors !== 'function') throw invalid();
        const witnesses = new Map([...batch.authors].map(([owner, value]) => [owner, { ...value }]));
        // Include empty threads and anonymous removal markers. A reply is
        // governed by the original root even when its own timestamp is newer.
        const roots = new Set(batch.parentId ? [batch.parentId] : []);
        for (const row of batch.candidates) roots.add(row.removed ? row.id : row.scope.parentId ?? row.entry.id);
        const first = batch.candidates.length === 1 && batch.candidates[0].enrollment;
        // Only start the first admitted root's lifetime checks early. Read
        // locators and buckets after identity, including a slow viewer denial.
        if (first?.discussions) {
          const [authors, heads] = await Promise.allSettled([confirmAuthors(witnesses, [...roots]), this.#discussionHeads(first, podHead)]);
          if (authors.status === 'rejected') throw authors.reason;
          labels = confirmedAuthorLabels(batch.authors, authors.value);
          firstHeads = heads;
        } else labels = confirmedAuthorLabels(batch.authors, await confirmAuthors(witnesses, [...roots]));
      }
      const rootCollection = batch.collection === 'feed' || batch.collection === 'discussions';
      const stateOf = (recordId, candidate, timing) => batch.collection === 'discussions'
        ? this.#discussionState(key, recordId, candidate?.scope, candidate?.placement, candidate?.enrollment, timing)
        : this.#postState(key, recordId, candidate?.scope, candidate?.placement);
      const deliver = async candidate => {
        const rootCandidate = rootCollection || purpose === 'selected-reply' && (candidate.removed ? candidate.id : candidate.entry.id) === batch.parentId;
        if (candidate.removed === true) {
          if (!rootCandidate || !(await stateOf(candidate.id))?.removed) throw corrupt();
          return { id: candidate.id, kind: candidate.kind, removed: true };
        }
        try {
          if (rootCandidate) {
            const state = await stateOf(candidate.entry.id, candidate, { initialHeads: firstHeads, deferFinal: siblings });
            if (!state) return;
            if (state.removed) return { id: candidate.entry.id, kind: candidate.entry.kind, removed: true };
          }
          const confirmEnrollment = candidate.enrollment
            ? () => this.#confirmMemberEnrollment(candidate.enrollment)
            : () => this.#assertBoth(candidate.scope);
          // Discussion roots just confirmed both exact registrations in stateOf.
          if (!candidate.enrollment?.discussions) await confirmEnrollment();
          // A single Discussion just checked its exact locator after all
          // publication reads. Siblings still have a deferred final status.
          const checkedPlacement = candidate.enrollment?.discussions && !siblings;
          if (!checkedPlacement && !await io(() => this.#point.isRetained(candidate.scope, candidate.placement))) {
            if (rootCandidate && (await stateOf(candidate.entry.id, candidate))?.removed) {
              return { id: candidate.entry.id, kind: candidate.entry.kind, removed: true };
            }
            return;
          }
          await confirmEnrollment();
          return labels === undefined ? candidate.entry
            : { ...candidate.entry, author: { label: labels.get(candidate.scope.ownerId) } };
        } catch (error) {
          if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
          if (rootCandidate && (await stateOf(candidate.entry.id, candidate))?.removed) {
            return { id: candidate.entry.id, kind: candidate.entry.kind, removed: true };
          }
        }
      };
      const entries = [];
      if (discussionRows) {
        const captured = siblings && await checkDiscussionRows(batch.candidates, 2, deliver);
        const keys = batch.candidates.flatMap(row => row.removed ? [row.id] : [row.entry.id, row.enrollment.authorKey]);
        keys.push(key);
        guardPage?.(this.store, keys);
        const checked = await this.#point.checkDiscussionPage(keys, async attempt => {
          if (attempt) firstHeads = undefined;
          const page = [];
          for (const [i, candidate] of batch.candidates.entries()) {
            const row = siblings ? await this.#recheckDiscussionRow(candidate, captured[i]) : await deliver(candidate);
            if (row) page.push(row);
          }
          if (siblings && batch.authors !== undefined) {
            if (typeof confirmReader !== 'function') throw invalid();
            await confirmReader();
          }
          // A single surviving body ended with a stronger check of the
          // active Pod and its bucket. All other paths need their own read.
          if (siblings || !page.length || page[0].removed) await this.#available(key);
          return page;
        });
        entries.push(...checked);
      } else {
        for (const candidate of batch.candidates) {
          const entry = await deliver(candidate);
          if (entry) entries.push(entry);
        }
      }
      if (purpose === 'live-authorize') {
        if (batch.candidates.length !== 0) throw corrupt();
        if (batch.parentId !== undefined) await this.#postState(key, batch.parentId);
        result = { podId: key };
      } else if (purpose === 'selected-reply') {
        const roots = entries.filter(entry => entry.id === batch.parentId), replies = entries.filter(entry => entry.kind === 'comment');
        if (roots.length !== 1 || replies.filter(entry => entry.id === batch.selectedReplyId).length !== 1) throw unavailableContent();
        result = { root: roots[0], entries: replies, nextCursor: batch.nextCursor, parentRemoved: roots[0].removed === true };
      } else if (['history', 'feed', 'discussions', 'comments'].includes(purpose)) {
        result = { entries, nextCursor: batch.nextCursor };
        if (batch.opening) {
          const count = batch.opening.marker && entries[0]?.id === batch.opening.marker ? 1 : 0;
          result = { entries: entries.slice(0, count), nextCursor: batch.opening.cursor,
            following: { entries: entries.slice(count), nextCursor: batch.nextCursor } };
        }
        if (purpose === 'comments') result.parentRemoved = (await this.#postState(key, batch.parentId)).removed;
      }
      else {
        if (purpose === 'live-entry' && entries.length !== 1) throw unavailableContent();
        if (entries.length !== 1) throw Object.assign(new Error('The change may have been saved, but its content is no longer available. Check its status before retrying the original request.'),
          { status: 409, code: 'GROUP_RESPONSE_UNAVAILABLE' });
        result = entries[0];
      }
    } catch (error) { failure = error; failed = true; }
    // A closed Pod denies even an empty page or a failed row observation.
    if (failed || !discussionRows) await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  async assertAuthorAvailable(owner) { await this.#available(author(owner)); }
  async assertAccountLifetimesAvailable(owner) {
    if (!ownerId(owner)) throw invalid();
    await this.#available(author(owner)); await this.#available(policyAuthor(digest(owner)));
    return true;
  }
  async #withAuthor(owner, operation) {
    const key = author(owner);
    await this.#available(key);
    let result, failure, failed = false;
    try { result = await operation(); } catch (error) { failure = error; failed = true; }
    await this.#available(key);
    if (failed) throw failure;
    return result;
  }
  async #ownedInvitations(value, entry, witnesses) {
    if (!Object.hasOwn(entry, 'invitations')) {
      if (witnesses !== undefined) throw corrupt();
      return undefined;
    }
    const selected = invitations(entry.invitations);
    if (!Array.isArray(witnesses) || witnesses.length !== selected.length) throw corrupt();
    const retained = [];
    for (let index = 0; index < selected.length; index++) {
      const invitation = selected[index], witness = witnesses[index];
      if (!exact(witness, ['memberId', 'planRevision', 'binding']) || witness.memberId !== invitation.memberId || witness.planRevision !== invitation.planRevision) throw corrupt();
      const binding = participation.binding(witness.binding);
      try {
        const recipientScope = await this.#participantScope({ podId: value.podId, planId: entry.id, memberId: invitation.memberId }, binding);
        retained.push({ scope: recipientScope, binding, invitation });
      } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
    }
    return retained;
  }
  async #retainChallengeGrants(witnesses) {
    const retained = [];
    for (const witness of witnesses) {
      try { await this.#assertBoth(witness.scope); retained.push(witness); }
      catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
    }
    return retained;
  }
  async #nearbySource(id) {
    const source = await io(() => this.store.read(scopePath('pod', id)));
    if (!source || source.deleted) return null;
    if (source.id !== id || source.kind !== 'pod' || source.schemaVersion !== 1 || !Number.isSafeInteger(source.version) || source.version < 1 || !plain(source.members)) throw corrupt();
    return source;
  }
  async #nearbyOwned(value) {
    if (value.purpose !== 'actor') return null;
    await this.#assertBoth(value);
    const point = await io(() => this.#nearbyRequests.read(value.id));
    if (classifyNearbyRequestReference(point, value) !== 'matching' || !point.actors[value.role]) return null;
    let actorSource = null, planWitness = null;
    const actorPod = nearbyRequestReferencePod(value);
    if (actorPod) { const source = await this.#nearbySource(actorPod); if (!source) return null; actorSource = { podId: actorPod, version: source.version }; }
    if (point.plan) {
      const plan = point.plan;
      try {
        const source = await this.#nearbySource(plan.podId), host = source?.members[plan.hostBinding.memberId];
        await this.#available(author(plan.hostBinding.accountId));
        const validRestriction = host?.scopedChallenge == null || exact(host.scopedChallenge, ['generation', 'restricted']) && typeof host.scopedChallenge.restricted === 'boolean';
        if (host?.status === 'active' && host.kind === 'member' && host.identityId === plan.hostBinding.identityId && !host.scopedChallengeErased
          && validRestriction && !challengeRestricted(host) && challengeMembershipEpoch(host) === plan.hostBinding.membershipEpoch
          && challengeGeneration(host) === plan.hostBinding.restrictionGeneration) {
          const observed = await this.resolvePublished(plan.podId, plan.planId, undefined, true);
          if (observed?.scope.ownerId === plan.hostBinding.accountId && observed.entry.revision === plan.planRevision && observed.entry.content.status === 'scheduled'
            && (!observed.attendanceHost || observed.attendanceHost.id === host.id && observed.attendanceHost.epoch === plan.hostBinding.membershipEpoch))
            planWitness = { scope: observed.scope, placement: observed.placement, revision: plan.planRevision, source: { podId: plan.podId, version: source.version } };
        }
      } catch (cause) { if (![403, 404, 409].includes(cause?.status)) throw cause; }
    }
    const entry = ownedNearbyRequest(point, value, Boolean(planWitness));
    await this.#assertBoth(value);
    return entry ? { entry, revision: point.revision, actorSource, planWitness } : null;
  }
  async #nearbySourceRetained(witness) {
    const path = scopePath('pod', witness.podId).slice(0, -5);
    const [id, kind, deleted, version] = await io(() => Promise.all(['id', 'kind', 'deleted', 'version'].map(field => this.store.read(path + '/' + field + '.json'))));
    if (id !== null && (id !== witness.podId || kind !== 'pod') || deleted !== null && typeof deleted !== 'boolean') throw corrupt();
    return id === witness.podId && deleted !== true && version === witness.version;
  }
  async #finalizeNearbyOwned(candidate) {
    const value = candidate.scope;
    await this.#assertBoth(value);
    let entry = candidate.entry;
    if (candidate.planWitness) {
      const plan = candidate.planWitness; let retained = false;
      try {
        await this.#assertBoth(plan.scope);
        retained = await this.#nearbySourceRetained(plan.source) && await io(() => this.#point.reportSourceRevision(plan.scope, plan.placement)) === plan.revision;
        await this.#assertBoth(plan.scope);
      } catch (cause) { if (![403, 404, 409].includes(cause?.status)) throw cause; }
      if (!retained) entry = { ...entry, plan: null };
    }
    if (candidate.actorSource && !await this.#nearbySourceRetained(candidate.actorSource)) return null;
    const path = 'nearby-requests-v1/' + value.id;
    const [id, state, revision, intent, fingerprint, account] = await io(() => Promise.all([
      this.store.read(path + '/id.json'), this.store.read(path + '/state.json'), this.store.read(path + '/revision.json'),
      this.store.read(path + '/intentDigest.json'), this.store.read(path + '/fingerprints/' + value.role + '.json'), this.store.read(path + '/actors/' + value.role + '/accountId.json'),
    ]));
    if (id !== value.id || !['active', 'survivor'].includes(state) || revision !== candidate.revision || intent !== value.intentDigest || fingerprint !== value.fingerprint || account !== value.ownerId) return null;
    await this.#assertBoth(value); return entry;
  }
  async prepareOwnedExport(owner, input = {}) {
    const { includeReports, policy, nearby, follows, ...captured } = ownedOptions(owner, input);
    const ownerKey = digest(owner), policyKey = policyAuthor(ownerKey), nearbyKey = nearbyRequestAuthorRoot(owner), followKey = privateFollowRoot(owner),
      key = follows ? followKey : nearby ? nearbyKey : policy ? policyKey : author(owner);
    return this.#withAuthor(owner, async () => {
      const page = policy || nearby || follows ? await this.#list(key, captured) : await this.listAuthor(owner, captured);
      const candidates = [];
      // Validate continuation before retaining any request-local payload batch.
      let position = cursor(page.nextCursor, key);
      if (policy && position) position.phase = 'policy';
      if (nearby && position) position.phase = 'nearby';
      if (follows && position) position.phase = 'follows';
      if (!position && !follows) {
        for (const [phase, nextKey] of (nearby ? [['follows', followKey]] : policy
          ? [['nearby', nearbyKey], ['follows', followKey]] : [['policy', policyKey], ['nearby', nearbyKey], ['follows', followKey]])) {
          const next = await this.#head(nextKey), first = next?.state === 'active' ? Object.keys(next.buckets)[0] : null;
          if (first) { position = { bucket: first, after: null, phase }; break; }
        }
      }
      for (const candidate of page.items) {
        const value = scope(candidate);
        if (follows) {
          if (value.kind !== privateFollowKind || value.ownerId !== owner || value.role !== 'outgoing') throw corrupt();
          const point = await this.readPrivateFollow(owner, value.introductionId);
          if (point?.state === 'active') candidates.push({ scope: value, point, entry: ownedPrivateFollow(point) });
          continue;
        }
        if (nearby) {
          if (value.kind !== nearbyRequestKind || value.ownerId !== owner) throw corrupt();
          if (value.purpose === 'plan-source') continue;
          try {
            const saved = await this.#nearbyOwned(value);
            if (saved && !candidates.some(candidate => candidate.scope.id === value.id && candidate.scope.role === value.role)) candidates.push({ scope: value, ...saved });
          } catch (cause) { if (cause?.code !== 'GROUP_REGISTRY_CLOSED') throw cause; }
          continue;
        }
        if (policy) {
          if (!privateChallengeKinds.includes(value.kind) || value.subjectKey !== ownerKey) throw corrupt();
          if (value.kind === podToPlayerContactKind) {
            if (value.role === 'sender') continue;
            try {
              const saved = await this.#withBoth(value, () => this.#accountContact.prepareOwnedConsent(value, refKey(value)));
              if (saved && await this.#withConsent(saved.sender, saved.recipient, () => true)) candidates.push({ scope: value, ...saved });
            } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
            continue;
          }
          if (value.kind === podToPlayerHandoffKind) {
            try {
              const saved = await this.#withBoth(value, () => this.#accountContact.prepareOwnedHandoff(value, refKey(value)));
              if (saved) candidates.push({ scope: value, ...saved });
            } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
            continue;
          }
          if (threadKinds.includes(value.kind)) {
            try {
              const saved = await this.#readOwnedFriendlyChallenge(value);
              if (saved) candidates.push({ scope: value, ...saved });
            } catch (error) {
              if (!['GROUP_CONTENT_UNAVAILABLE', 'GROUP_REGISTRY_CLOSED'].includes(error?.code)) throw error;
            }
            continue;
          }
          if (contactKinds.includes(value.kind) || handoffKinds.includes(value.kind)) {
            try {
              const saved = await this.#withBoth(value, () => contactKinds.includes(value.kind)
                ? this.#ownedPlayerToPodContact(value) : this.#ownedPlayerToPodHandoff(value));
              if (saved) candidates.push({ scope: value, ...saved });
            } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
            continue;
          }
          try {
            const path = scopePath('pod', value.podId);
            const source = await this.#withBoth(value, () => io(() => this.store.read(path)));
            if (!source || source.deleted) continue;
            const entry = ownedChallengePolicy(source, { ...value, id: refKey(value) });
            if (!entry) continue;
            const witnesses = entry.grants.map(grant => {
              const sender = source.members[grant.memberId];
              const subjectKey = challengeGrant(source, value.memberId, grant.memberId)?.senderSubjectKey;
              return { grant, scope: scope({ kind: challengePolicyKind, podId: value.podId, memberId: grant.memberId,
                identityId: sender?.identityId, subjectKey }) };
            });
            const policyWitnesses = await this.#retainChallengeGrants(witnesses);
            const ownRestriction = Boolean(source.members[value.memberId].scopedChallenge);
            if (ownRestriction || policyWitnesses.length) {
              candidates.push({ scope: value, entry, policyWitnesses, ownRestriction, version: source.version,
                policyVersion: source.scopedChallengeVersion });
            }
          } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
          continue;
        }
        if (value.ownerId !== owner || privateChallengeKinds.includes(value.kind)) throw corrupt();
        if (['meetup-announcement-recipient', 'friendly-challenge-update-recipient', 'mention-recipient'].includes(value.kind)) continue;
        if (value.kind === publicComePlayKind) {
          try {
            const point = await this.#withBoth(value, () => this.readPublicComePlay(comePlayIdFor(value)));
            if (point?.state === 'active' && isDeepStrictEqual(point.reference, value)) {
              candidates.push({ scope: value, point, entry: ownedComePlay(point) });
            }
          } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
          continue;
        }
        if (value.kind === podListingKind) {
          try {
            const saved = await this.#ownedPublicPodListing(value);
            if (saved) candidates.push({ scope: value, ...saved });
          } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
          continue;
        }
        if (value.kind === 'pod-report') {
          if (!includeReports) continue;
          const id = reportKey(value), saved = await this.#report(value.podId, id);
          if (!saved) continue;
          const { target, reason, state, createdAt, updatedAt } = saved;
          const entry = captureOwnedPodReport({ kind: value.kind, id, podId: value.podId, sourceId: target.id, observedRevision: target.observedRevision,
            reason, state: state === 'removing' ? 'open' : state, createdAt, updatedAt, ...(target.parentId ? { parentId: target.parentId } : {}) });
          candidates.push({ scope: value, entry });
          continue;
        }
        if (value.kind === 'plan-participation') {
          let observed;
          try { observed = await this.#withBoth(value, () => this.#point.readOwnedPlanParticipant(value)); }
          catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') continue; throw error; }
          if (observed === null) continue;
          if (!exact(observed, ['entry', 'binding', 'planScope', 'placement'])) throw corrupt();
          const planScope = scope(observed.planScope), binding = participation.binding(observed.binding);
          if (planScope.kind !== 'meetup' || planScope.podId !== value.podId || groupIdForScope(planScope) !== value.planId
            || !participation.sameBinding(binding, participation.ownerBinding(value))) throw corrupt();
          const placement = captureGroupRemoval(planScope, observed.placement).placement;
          try { await this.#assertBoth(planScope); } catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') continue; throw error; }
          candidates.push({ scope: value, planScope, binding, placement, entry: participantEntry(value, observed.entry) }); continue;
        }
        let observed;
        try { observed = await this.readOwned(value); }
        catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') continue; throw error; }
        if (observed === null) continue;
        if (!plain(observed)) throw corrupt();
        const id = groupIdForScope(value);
        if (!exact(observed.placement, ['id', 'key']) || observed.placement.id !== id) throw corrupt();
        let saved;
        if (observed.state === 'body-unobserved') {
          if (!exact(observed, ['state', 'id', 'placement']) || observed.id !== id) throw corrupt();
          if (observed.placement.key !== null) {
            try { captureGroupRemoval(value, observed.placement); } catch { throw corrupt(); }
          }
          saved = { id, podId: value.podId, kind: value.kind, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), state: 'body-unobserved' };
        } else {
          if (!exact(observed, ['state', 'entry', 'placement', ...(Object.hasOwn(observed, 'invitationWitnesses') ? ['invitationWitnesses'] : [])]) || !['published', 'staged'].includes(observed.state)
            || observed.entry?.ownerId !== owner || observed.entry.id !== id) throw corrupt();
          saved = ownedEntry(value, observed.entry, true);
          if (observed.placement.key !== `i_${String(saved.createdAt).padStart(16, '0')}_${saved.id}`) throw corrupt();
          if (observed.state === 'staged') saved.state = 'staged';
        }
        const invitationWitnesses = value.kind === 'meetup' && observed.state !== 'body-unobserved'
          ? await this.#ownedInvitations(value, saved, observed.invitationWitnesses) : undefined;
        if (invitationWitnesses !== undefined) {
          if (invitationWitnesses.length) saved.invitations = invitationWitnesses.map(witness => witness.invitation);
          else delete saved.invitations;
        }
        candidates.push({ scope: value, entry: saved, invitationWitnesses,
          placement: { id, key: observed.placement.key } });
      }
      const handle = Object.freeze(Object.create(null));
      this.#ownedBatches.set(handle, { owner, candidates, position });
      return handle;
    });
  }
  async finalizeOwnedExport(owner, handle) {
    author(owner);
    const batch = this.#ownedBatches.get(handle);
    if (!batch || batch.owner !== owner) throw invalid();
    // Consume before awaiting: failures and concurrent calls cannot replay a batch.
    this.#ownedBatches.delete(handle);
    return this.#withAuthor(owner, async () => {
      const entries = [];
      for (const candidate of batch.candidates) {
        try {
          if (candidate.scope.kind === publicComePlayKind) {
            if (await this.confirmPublicComePlay(candidate.point)) entries.push(candidate.entry);
            continue;
          }
          if (candidate.scope.kind === privateFollowKind) {
            if (await this.privateFollowRetained(candidate.point)) entries.push(candidate.entry);
            continue;
          }
          if (candidate.scope.kind === nearbyRequestKind) {
            const entry = await this.#finalizeNearbyOwned(candidate); if (entry) entries.push(entry); continue;
          }
          if (candidate.scope.kind === podToPlayerContactKind) {
            const retained = await this.#withConsent(candidate.sender, candidate.recipient,
              () => this.#accountContact.isConsentRetained(candidate.scope, candidate));
            if (retained === true) entries.push(candidate.entry);
            else if (retained !== false) throw corrupt();
            continue;
          }
          await this.#assertBoth(candidate.scope);
          if (candidate.planScope) await this.#assertBoth(candidate.planScope);
          let entry = candidate.entry;
          let retained;
          if (candidate.scope.kind === podListingKind) {
            // Only final metadata is read after account authority; the captured
            // export payload cannot be replaced by a later owner's settings.
            const source = scopePath('pod', candidate.scope.podId).slice(0, -5);
            const point = 'pod-public-listings-v1/' + candidate.scope.podId;
            const [id, kind, deleted, state, revision, rawBinding] = await io(() => Promise.all([
              this.store.read(source + '/id.json'), this.store.read(source + '/kind.json'), this.store.read(source + '/deleted.json'),
              this.store.read(point + '/state.json'), this.store.read(point + '/revision.json'), this.store.read(point + '/ownerBinding.json'),
            ]));
            if (id !== null && (id !== candidate.scope.podId || kind !== 'pod') || deleted !== null && typeof deleted !== 'boolean') throw corrupt();
            const binding = rawBinding === null ? null : capturePodPublisherBinding(rawBinding);
            retained = id === candidate.scope.podId && deleted !== true && state === 'active' && revision === candidate.revision
              && isDeepStrictEqual(binding, candidate.scope.ownerBinding);
          } else if (candidate.scope.kind === podToPlayerHandoffKind) {
            retained = await this.#accountContact.isHandoffRetained(candidate.scope, candidate);
          } else if (threadKinds.includes(candidate.scope.kind)) {
            const marker = friendlyChallengePath(friendlyCanonicalPod(candidate.scope), candidate.scope.challengeId).slice(0, -5) + '/version.json';
            retained = await io(() => this.store.read(marker)) === candidate.version;
            if (retained && candidate.friendlyPeer) {
              try { await this.#assertBoth(candidate.friendlyPeer); }
              catch (error) {
                if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error;
                entry = redactedFriendlyExport(entry);
                if (!entry) continue;
              }
            }
          } else if (contactKinds.includes(candidate.scope.kind)) {
            retained = (await this.#ownedPlayerToPodContact(candidate.scope))?.generation === candidate.generation;
          } else if (handoffKinds.includes(candidate.scope.kind)) {
            const current = await this.#ownedPlayerToPodHandoff(candidate.scope);
            retained = current?.entry.planRevision === entry.planRevision && current.witness === candidate.witness;
          } else if (candidate.scope.kind === challengePolicyKind) {
            const marker = scopePath('pod', candidate.scope.podId).slice(0, -5);
            const checks = await Promise.all([
              io(() => this.store.read(marker + '/version.json')),
              io(() => this.store.read(marker + '/scopedChallengeVersion.json')),
            ]);
            retained = checks[0] === candidate.version && checks[1] === candidate.policyVersion;
          } else if (candidate.scope.kind === 'pod-report') {
            const marker = reportPath(candidate.scope.podId, entry.id).slice(0, -5) + '/state.json';
            const state = await io(() => this.store.read(marker));
            if (state !== null && !['open', 'dismissed', 'removing', 'removed', 'erased'].includes(state)) throw corrupt();
            retained = state !== null && state !== 'erased';
          } else if (candidate.scope.kind === 'plan-participation') {
            const invite = Object.hasOwn(entry, 'state') && await io(() => this.#point.isPlanParticipantRetained(candidate.scope, candidate.placement, candidate.binding));
            const seat = Object.hasOwn(entry, 'attendance') && await io(() => this.#point.isPlanParticipantRetained(candidate.scope, candidate.placement, candidate.binding, 'attendance'));
            if (invite || seat) {
              entry = { ...entry };
              if (!invite) { delete entry.state; delete entry.version; delete entry.planRevision; }
              if (!seat) delete entry.attendance;
              retained = true;
            } else retained = false;
          } else retained = await io(() => this.#point.isOwnedRetained(candidate.scope, candidate.placement));
          if (retained === false) continue;
          if (retained !== true) throw corrupt();
          await this.#assertBoth(candidate.scope);
          if (candidate.planScope) await this.#assertBoth(candidate.planScope);
          if (candidate.policyWitnesses !== undefined) {
            const grants = (await this.#retainChallengeGrants(candidate.policyWitnesses)).map(witness => witness.grant);
            if (!candidate.ownRestriction && !grants.length) continue;
            entry = captureOwnedChallengePolicy({ ...entry, grants });
          }
          if (candidate.invitationWitnesses !== undefined) {
            const retainedInvitations = [];
            for (const witness of candidate.invitationWitnesses) {
              try {
                await this.#assertBoth(witness.scope);
                const retained = await io(() => this.#point.isPlanParticipantRetained(witness.scope, candidate.placement, witness.binding));
                if (retained === false) continue;
                if (retained !== true) throw corrupt();
                await this.#assertBoth(witness.scope); retainedInvitations.push(witness.invitation);
              } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
            }
            entry = { ...entry }; delete entry.invitations;
            if (retainedInvitations.length) entry.invitations = retainedInvitations;
            // Recipient metadata can await after the plan's first retention
            // observation. Never return its cached body if that plan was removed.
            await this.#assertBoth(candidate.scope);
            const planRetained = await io(() => this.#point.isOwnedRetained(candidate.scope, candidate.placement));
            if (planRetained === false) continue;
            if (planRetained !== true) throw corrupt();
            await this.#assertBoth(candidate.scope);
          }
          entries.push(entry);
        } catch (error) { if (error?.code !== 'GROUP_REGISTRY_CLOSED') throw error; }
      }
      return { entries, nextCursor: batch.position === null ? null : ownedCursorFor(owner, batch.position) };
    });
  }
  async #close(key) {
    const finish = beginReadInvalidation(this.store, key);
    return this.#change(headPath(key), current => {
      const row = head(current);
      return !row || row.state === 'closed' ? terminal() : row.state === 'closing' ? current : { ...row, state: 'closing' };
    }, head).finally(finish);
  }
  async closeAuthor(owner) {
    const value = await this.#close(author(owner)); await this.#close(policyAuthor(digest(owner))); await this.#close(nearbyRequestAuthorRoot(owner));
    await this.#close(privateFollowRoot(owner)); await this.#close(privateFollowRoot(owner, 'incoming'));
    return { state: value.state };
  }
  async closePod(id) { const value = await this.#close(pod(id)); await this.#close(nearbyRequestPodRoot(id)); return { state: value.state }; }
  async #forgetPrivateFollowPeer(key, value) {
    for (const ref of privateFollowReferences(value)) {
      for (const peer of [authorOf(ref), lifecyclePod(ref)]) {
        if (peer && peer !== key) await this.#forgetReference(peer, ref);
      }
    }
  }
  async #forgetNearbyPeer(key, value) {
    const peer = key === authorOf(value) ? lifecyclePod(value) : authorOf(value);
    if (peer) await this.#forgetReference(peer, value);
  }
  async #forgetReference(peer, value) {
    const id = refKey(value), part = bucketKey(id);
    await this.#change(bucketPath(peer, part), current => {
      const row = bucket(current, peer, part);
      if (!row || row.state !== 'active' || !row.refs[id]) return current;
      if (!isDeepStrictEqual(row.refs[id], value)) throw corrupt();
      const refs = { ...row.refs }; delete refs[id];
      return Object.keys(refs).length ? { ...row, refs } : null;
    }, raw => bucket(raw, peer, part));
  }
  async #peerTombstone(key, id, origin, anchor, retireAnchor = false) {
    const part = bucketKey(id);
    const before = await this.#change(headPath(key), current => {
      const row = head(current);
      if (row && row.state !== 'active' || row?.buckets[part]) return current;
      return { schemaVersion: 1, state: 'active', buckets: { ...row?.buckets, [part]: true } };
    }, head);
    // No writer can reach a previously unregistered bucket behind a closed head.
    if (before.state === 'closed' || !before.buckets[part]) return;
    await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      if (row?.state === 'closed') return current;
      if (row?.refs[id]?.state === 'erased') {
        if (row.refs[id].peer !== origin) throw corrupt();
        if (anchor ? row.refs[id].cross : !retireAnchor || !row.refs[id].cross) return current;
      }
      // Active slots never disappear/evict; a full bucket already excludes this
      // absent key. Once closing, registrations are forbidden regardless of size.
      if (!row?.refs[id] && Object.keys(row?.refs || {}).length >= 128) return current;
      return { schemaVersion: 1, state: row?.state || 'active', refs: { ...row?.refs, [id]: removed(key, id, origin, anchor) } };
    }, raw => bucket(raw, key, part));
  }
  async #eraseCross(key, id, value, anchor) {
    const accountErased = key.startsWith('author_'), path = crossPointPath(anchor);
    if (anchor.kind === friendlyChallengeKind) {
      const capture = raw => captureFriendlyChallengePoint(raw, anchor.canonicalPodId, anchor.challengeId);
      const saved = await this.#change(path, raw => {
        const current = capture(raw), next = redactFriendlyChallenge(current, value, !accountErased);
        return next === current ? raw : encodeFriendlyChallengePoint(next);
      }, capture);
      if (saved.state === 'survivor') {
        // The account copy is erased. Its Pod must still be able to erase
        // the shared point even when only the other author's replies survive.
        await this.#peerTombstone(value.podId, id, key, anchor);
        return;
      }
    } else {
      await this.#change(path, terminal, crossContactRecord);
    }
    const routePath = crossCleanupPath(anchor), check = raw => crossCleanupRecord(raw, anchor);
    // Claim an absent route as closed, so an outstanding reservation cannot
    // install new references after this cleanup has acknowledged.
    const route = await this.#change(routePath, raw => raw ?? terminal(), check);
    if (route.state !== 'closed') {
      const tuples = [route.sender, route.recipient];
      if (!tuples.some(tuple => tuple.id === id && (key === tuple.podId || key === tuple.author))) throw corrupt();
      for (const tuple of tuples) {
        if (tuple.podId !== key) await this.#peerTombstone(tuple.podId, tuple.id, tuple.author, anchor);
        if (tuple.author !== key) await this.#peerTombstone(tuple.author, tuple.id, tuple.podId);
      }
      await this.#change(routePath, terminal, check);
    }
    const peer = value.state === 'erased' ? value.peer : accountErased ? value.podId : authorOf(value);
    await this.#peerTombstone(peer, id, key, undefined, true);
  }
  async #erase(key, input) {
    const limit = options(input, ['limit']), closedHead = await this.#close(key);
    if (closedHead.state === 'closed') return { erased: true };
    const part = Object.keys(closedHead.buckets)[0];
    const snapshot = await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      return !row || row.state === 'closed' ? terminal() : row.state === 'closing' ? current : { ...row, state: 'closing' };
    }, raw => bucket(raw, key, part));
    const selected = Object.keys(snapshot.refs || {}).slice(0, limit);
    for (const id of selected) {
      const value = snapshot.refs[id];
      if (value.kind === privateFollowKind) {
        const acknowledgement = await io(() => this.#follows.erase(value));
        if (!exact(acknowledgement, ['erased']) || acknowledgement.erased !== true) throw corrupt();
        await this.#forgetPrivateFollowPeer(key, value); continue;
      }
      if (value.kind === nearbyRequestKind) {
        const acknowledgement = await io(() => this.#nearbyRequests.erase(value));
        if (!exact(acknowledgement, ['erased']) || acknowledgement.erased !== true) throw corrupt();
        await this.#forgetNearbyPeer(key, value); continue;
      }
      const cross = value.state === 'erased' ? value.cross : value.canonicalPodId ? crossAnchor(value) : null;
      if (cross) {
        await this.#eraseCross(key, id, value, cross);
        continue;
      }
      if (value.state !== 'erased') {
        if (['meetup-announcement-recipient', 'friendly-challenge-update-recipient', 'mention-recipient'].includes(value.kind)) {
          if (value.kind === 'meetup-announcement-recipient')
            await io(() => closeMeetupAnnouncementRecipient(this.store, value.podId, value.ownerId));
          if (value.kind === 'mention-recipient')
            await this.#change(mentionEnrollmentPath(value.podId, value.memberKey), () => ({ state: 'closed' }), raw => {
              if (!isDeepStrictEqual(raw, { state: 'closed' })) throw corrupt();
              return raw;
            });
          const inbox = new CommunityInboxStore({ store: this.store, now: this.now });
          const result = await io(() => inbox.eraseMeetupAnnouncements(value.ownerId, value.podId, limit));
          if (!result.erased) return { erased: false };
        } else {
          const acknowledgement = await io(async () => {
            if (value.kind === publicComePlayKind) {
              const erased = await this.#comePlay.erase(value);
              if (!await this.comePlayReports.eraseSource(value.ownerId, digest(comePlayIdFor(value)))) return { erased: false };
              return erased;
            }
            if (value.kind === podListingKind) {
              if (!await new NearbyPodReports(this.store, this).eraseListingTenure(value)) return { erased: false };
              return this.#podListings.erase(value);
            }
            if (value.kind === podToPlayerContactKind) return this.#accountContact.eraseConsent(value);
            if (value.kind === podToPlayerHandoffKind) return this.#accountContact.eraseHandoff(value);
            if (threadKinds.includes(value.kind)) {
              const canonicalPod = friendlyCanonicalPod(value);
              const path = friendlyChallengePath(canonicalPod, value.challengeId), podErased = !key.startsWith('author_');
              const capture = raw => captureFriendlyChallengePoint(raw, canonicalPod, value.challengeId);
              await this.#change(path, raw => {
                const current = capture(raw), next = redactFriendlyChallenge(current, value, podErased);
                return next === current ? raw : encodeFriendlyChallengePoint(next);
              }, capture);
              const inbox = new CommunityInboxStore({ store: this.store, now: this.now });
              await retireFriendlyChallengeWork(this.store, inbox, canonicalPod, value.challengeId);
              return { erased: true };
            }
            if (value.kind === challengePolicyKind) {
              await this.#change(challengeAccountPath(value), terminal, raw => {
                if (!isDeepStrictEqual(raw, terminal())) throw corrupt();
                return raw;
              });
              await this.store.update(scopePath('pod', value.podId), current => {
                const next = eraseChallengePolicy(current, value);
                if (next !== current) next.scopedChallengeVersion = (current.scopedChallengeVersion ?? 0) + 1;
                return next;
              });
              return { erased: true };
            }
            if (handoffKinds.includes(value.kind)) {
              const handoff = playerToPodHandoffKey(value.podId, value.planId, value.kind);
              await this.#change(handoffPath(handoff), terminal, raw => handoffRecord(raw, handoff));
              return { erased: true };
            }
            if (value.kind === 'pod-report') {
              await this.#change(reportPath(value.podId, reportKey(value)), erasedReport, raw => {
                if (!isDeepStrictEqual(raw, erasedReport())) throw corrupt();
                return raw;
              });
              return { erased: true };
            }
            return value.kind === 'plan-participation' ? this.#point.erasePlanParticipant(value) : this.#point.erase(value);
          });
          if ([publicComePlayKind, podListingKind].includes(value.kind) && isDeepStrictEqual(acknowledgement, { erased: false })) return acknowledgement;
          if (!exact(acknowledgement, ['erased']) || acknowledgement.erased !== true) throw corrupt();
        }
      }
      // Even an erased marker retains a route to the other witness: its worker
      // may have lost the marker ACK before retiring the counterpart tuple.
      const peer = value.state === 'erased' ? value.peer : key.startsWith('author_') ? lifecyclePod(value) : authorOf(value);
      await this.#peerTombstone(peer, id, key);
    }
    const progress = await this.#change(bucketPath(key, part), current => {
      const row = bucket(current, key, part);
      if (row?.state === 'closed') return current;
      if (row?.state !== 'closing') throw corrupt();
      const remaining = { ...row.refs }; for (const id of selected) delete remaining[id];
      return Object.keys(remaining).length ? { ...row, refs: remaining } : terminal();
    }, raw => bucket(raw, key, part));
    if (progress.state !== 'closed') return { erased: false };
    const final = await this.#change(headPath(key), current => {
      const row = head(current);
      if (row?.state === 'closed') return current;
      if (row?.state !== 'closing') throw corrupt();
      const remaining = { ...row.buckets }; delete remaining[part];
      return Object.keys(remaining).length ? { ...row, buckets: remaining } : terminal();
    }, head);
    return { erased: final.state === 'closed' };
  }
  async eraseAuthor(owner, input = {}) {
    const key = author(owner), policyKey = policyAuthor(digest(owner)), nearbyKey = nearbyRequestAuthorRoot(owner);
    options(input, ['limit']);
    await this.#close(key); await this.#close(policyKey); await this.#close(nearbyKey);
    await this.#close(privateFollowRoot(owner)); await this.#close(privateFollowRoot(owner, 'incoming'));
    const current = await this.#erase(key, input);
    if (!current.erased) return current;
    const policy = await this.#erase(policyKey, input); if (!policy.erased) return policy;
    const nearby = await this.#erase(nearbyKey, input); return nearby.erased ? this.erasePrivateFollows(owner, input) : nearby;
  }
  async erasePrivateFollows(owner, input = {}) {
    options(input, ['limit']); const outgoing = privateFollowRoot(owner), incoming = privateFollowRoot(owner, 'incoming');
    await this.#close(outgoing); await this.#close(incoming);
    const first = await this.#erase(outgoing, input); return first.erased ? this.#erase(incoming, input) : first;
  }
  async hasPendingPrivateFollows(owner) {
    const roots = await Promise.all([this.#head(privateFollowRoot(owner)), this.#head(privateFollowRoot(owner, 'incoming'))]);
    return roots.some(row => row !== null && row.state !== 'closed');
  }
  async erasePod(id, input = {}) {
    const key = pod(id);
    options(input, ['limit']);
    const nearbyKey = nearbyRequestPodRoot(id);
    await this.#close(key); await this.#close(nearbyKey);
    await io(() => this.#podListings.close(key));
    await io(() => closeMeetupAnnouncementPod(this.store, key));
    const current = await this.#erase(key, input); return current.erased ? this.#erase(nearbyKey, input) : current;
  }

  async #list(key, input) {
    const limit = options(input, ['limit', 'cursor']), previous = cursor(input.cursor ?? null, key);
    const observed = await this.#head(key);
    const parts = Object.keys(observed?.buckets || {});
    const part = previous && parts.includes(previous.bucket) ? previous.bucket : parts.find(id => !previous || id > previous.bucket);
    if (!part) return { items: [], nextCursor: null };
    const state = await this.#bucket(key, part);
    const nextPart = parts.find(id => id > part);
    if (!state || state.state === 'closed') return { items: [], nextCursor: nextPart ? cursorFor(key, nextPart, null) : null };
    const after = previous?.bucket === part ? previous.after : null;
    const page = await io(() => this.store.page(`${bucketPath(key, part).slice(0, -5)}/refs.json`, { limit, cursor: after, direction: 'asc' }));
    if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > limit
      || page.nextCursor !== null && (!referenceId(page.nextCursor) || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
    const items = []; let last = after;
    for (const row of page.items) {
      if (!exact(row, ['key', 'value']) || last !== null && row.key <= last) throw corrupt();
      const value = reference(row.value, key, part, row.key); last = row.key;
      if (value.state !== 'erased') items.push(value);
    }
    return { items, nextCursor: page.nextCursor ? cursorFor(key, part, page.nextCursor) : nextPart ? cursorFor(key, nextPart, null) : null };
  }
  async listAuthor(owner, input = {}) { return this.#list(author(owner), input); }
  async listPod(id, input = {}) { return this.#list(pod(id), input); }
}
