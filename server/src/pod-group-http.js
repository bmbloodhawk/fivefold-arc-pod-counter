import { createCommunityPodCursor } from './community-pod-cursor.js';
import { podAudienceToken } from './pod-live-audience.js';
import { assertDiscussionPageRange, assertFollowingDiscussionCursor, captureGroupComments, captureGroupFeed, captureGroupDiscussions, captureGroupHistory, captureGroupId, captureGroupIdChange, captureGroupStage, captureGroupText, groupIdForScope } from './pod-group-store.js';
import { captureFriendlyReply, captureFriendlyReplies, friendlyChallengeId, friendlyPlanId, friendlyPlanRevision,
  friendlyPodId, friendlyRequestId, friendlyRole, friendlyTime, playerToPodApprovalCode, playerToPodRequestCode, podToPodRequestCode, podToPodApprovalCode, capturePodToPodCursor } from './pod-friendly-challenge-values.js';
import { challengeMemberId, challengeRevision } from './pod-scoped-challenge-values.js';
import { cleanText, digest } from './competition-values.js';
import { captureStoryIntent, capturePublicStory, captureStorySourcePage, validateStorySourcePage, wantsStoryRepresentation, storyEntryRepresentation } from './pod-game-story.js';
import { captureDeckNotePage, validateDeckNotePage } from '../../client/deck-field-note-values.mjs';
import { captureAttendanceChange, validateAttendanceResult } from '../../client/pod-attendance-values.mjs';
import { isPodReportId, isPodReportReason, isPodReportRevision, podReportKinds, validatePodReportResult } from '../../client/pod-report-values.mjs';

const defaultPodPageCursor = createCommunityPodCursor();
const pageToken = token => typeof token === 'string' && /^cp1\.[A-Za-z0-9_-]{731}$/.test(token);
const prefix = /^\/api\/competitions\/pods\/([^/]*)\/(conversation|feed|discussions)(?:\/|$)/;
const postKey = /^post_[a-f0-9]{64}$/;
const parentKey = /^(?:post|message|plan)_[a-f0-9]{64}$/;
const commentKey = /^comment_[a-f0-9]{64}$/;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const bodyLimit = 32 * 1024;
const accountId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function fields(value, required, optional = []) {
  return plain(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
const response = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message) => response(status, { error: { code, message } });
const invalid = () => error(400, 'GROUP_HTTP_INPUT', 'Invalid conversation request.');
const unavailable = () => error(503, 'GROUP_HTTP_UNAVAILABLE', 'Conversation access is unavailable.');
const unauthenticated = () => error(401, 'GROUP_AUTH_REQUIRED', 'Sign in to open this conversation.');
const missing = () => error(404, 'GROUP_ROUTE_UNAVAILABLE', 'That conversation route is unavailable.');
const serviceStatus = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_SERVICE_INPUT: 400, GROUP_SERVICE_UNAVAILABLE: 503, GROUP_RESPONSE_UNAVAILABLE: 409,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_ERASED: 409, GROUP_CONTENT_ABORTED: 409,
  GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503, GROUP_CONTENT_LIMIT: 409,
  GROUP_CONTENT_ATTENDANCE_FULL: 409, GROUP_CONTENT_ATTENDANCE_ACCESS: 403,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
  GAME_STORY_INPUT: 400, GAME_STORY_CONFLICT: 409, GAME_STORY_UNAVAILABLE: 404, GAME_STORY_SOURCE_UNAVAILABLE: 503,
  DECK_NOTE_INPUT: 400, DECK_NOTE_CONFLICT: 409, DECK_NOTE_UNAVAILABLE: 404, DECK_NOTE_SOURCE_UNAVAILABLE: 503,
};
const serviceMessages = {
  400: 'Invalid conversation request.', 403: 'You do not have access to this Pod.',
  404: 'That Pod or entry is unavailable.', 409: 'Account access or conversation content changed.',
  503: 'Conversation access is unavailable.',
};
function failureField(cause, key) {
  try { return cause?.[key]; } catch { return undefined; }
}
function serviceFailure(cause, mutation) {
  let code = failureField(cause, 'code');
  if (typeof code !== 'string' || !Object.hasOwn(serviceStatus, code)) code = 'GROUP_SERVICE_UNAVAILABLE';
  const status = serviceStatus[code];
  if (code === 'GROUP_CONTENT_ATTENDANCE_FULL') return error(status, code, 'That meetup has no space at the selected capacity.');
  return error(status, code, serviceMessages[status] + (mutation
    ? ' The change may have applied. Check the same account and entry before retrying the original request.' : ''));
}

const open = { operation: 'open', method: 'POST', serviceMethod: 'open', required: [], optional: ['limit', 'latest'] };
const history = { operation: 'history', method: 'POST', serviceMethod: 'history',
  required: ['targetAccountId'], optional: ['limit', 'cursor', 'direction'] };
const create = { operation: 'create', method: 'POST', serviceMethod: 'create', required: ['targetAccountId', 'kind', 'createRequestId', 'content'] };
const edit = { operation: 'edit', method: 'PATCH', serviceMethod: 'reviseOwnById', required: ['targetAccountId', 'requestId', 'expectedRevision', 'content'] };
const cancel = { operation: 'cancel', method: 'POST', serviceMethod: 'cancelOwnById', required: ['targetAccountId', 'requestId', 'expectedRevision'] };
const remove = { operation: 'remove', method: 'DELETE', serviceMethod: 'remove', required: ['targetAccountId'] };

const participation = { operation: 'challengeState', method: 'POST', serviceMethod: 'challengeState',
  required: ['targetAccountId', 'planRevision'], optional: ['memberId'] };
const changeParticipation = { ...participation, operation: 'changeChallenge', serviceMethod: 'changeChallenge',
  required: [...participation.required, 'operation', 'expectedVersion', 'requestId'] };
const blockInvitations = { operation: 'blockMeetupInvitations', method: 'POST', serviceMethod: 'blockMeetupInvitations',
  required: ['targetAccountId', 'planRevision'] };
const attendance = { operation: 'attendanceState', method: 'POST', serviceMethod: 'attendanceState', required: ['targetAccountId'], optional: ['externalAttendance'] };
const changeAttendance = { ...attendance, operation: 'changeAttendance', serviceMethod: 'changeAttendance',
  required: [...attendance.required, 'operation', 'termsRevision', 'expectedVersion', 'requestId'], optional: ['memberId', 'externalId', 'capacity', 'logistics', 'externalAttendance'] };
const restriction = { operation: 'scopedChallengePolicy', method: 'POST', serviceMethod: 'restriction',
  required: ['targetAccountId'], optional: ['enabled', 'expectedRevision'] };
const contact = { ...restriction, serviceMethod: 'contact' };
const challengePolicies = [restriction, contact];
const friendlyCreate = { operation: 'createFriendlyChallenge', method: 'POST', serviceMethod: 'create',
  required: ['targetAccountId', 'planId', 'planRevision', 'memberId', 'requestId'] };
const friendlyPending = { operation: 'listFriendlyChallenges', method: 'POST', serviceMethod: 'pending',
  required: ['targetAccountId'], optional: ['limit', 'cursor'] };
const friendlyOpen = { operation: 'openFriendlyChallenge', method: 'POST', serviceMethod: 'open', required: ['targetAccountId'] };
const friendlyReply = { operation: 'replyToFriendlyChallenge', method: 'POST', serviceMethod: 'addReply',
  required: ['targetAccountId', 'requestId', 'text'] };
const friendlyDecline = { operation: 'declineFriendlyChallenge', method: 'POST', serviceMethod: 'decline',
  required: ['targetAccountId', 'requestId'] };
const friendlyRoutes = [friendlyCreate, friendlyPending, friendlyOpen, friendlyReply, friendlyDecline];
const crossContact = { operation: 'playerToPodContact', method: 'POST', serviceMethod: 'contact',
  required: ['targetAccountId', 'sourcePodId', 'sourceMemberId', 'planId', 'planRevision'], optional: ['enabled', 'expectedRevision'] };
const crossCreate = { ...friendlyCreate, operation: 'createPlayerToPodChallenge', required: ['targetAccountId', 'receivingPodId', 'planId', 'planRevision', 'requestId'] };
const crossPending = { ...friendlyPending, operation: 'listPlayerToPodChallenges' };
const crossOpen = { ...friendlyOpen, operation: 'openPlayerToPodChallenge', optional: ['sourcePodId'] };
const crossReply = { ...friendlyReply, operation: 'replyToPlayerToPodChallenge', optional: ['sourcePodId'] };
const crossDecline = { ...friendlyDecline, operation: 'declinePlayerToPodChallenge', optional: ['sourcePodId'] };
const crossRoutes = [crossContact, crossCreate, crossPending, crossOpen, crossReply, crossDecline];
const handoffMint = { operation: 'mintPlayerToPodRequest', method: 'POST', serviceMethod: 'request', required: ['targetAccountId', 'planId', 'planRevision'] };
const handoffPreflight = { ...handoffMint, operation: 'preflightPodToPodRequest', serviceMethod: 'preflight' };
const handoffReview = { operation: 'reviewPlayerToPodRequest', method: 'POST', serviceMethod: 'reviewRequest', required: ['targetAccountId', 'requestCode'] };
const handoffApprove = { operation: 'approvePlayerToPodRequest', method: 'POST', serviceMethod: 'approveRequest', required: ['targetAccountId', 'requestCode', 'expectedRevision'] };
const handoffRevoke = { ...handoffApprove, operation: 'revokePlayerToPodRequest', serviceMethod: 'revokeRequest' };
const handoffDestination = { ...handoffMint, operation: 'reviewPlayerToPodApproval', serviceMethod: 'reviewApproval', required: ['targetAccountId', 'planId', 'planRevision', 'approvalCode'] };
const handoffSend = { ...handoffDestination, operation: 'sendPlayerToPodChallenge', serviceMethod: 'sendApproved', required: [...handoffDestination.required, 'requestId'] };
const handoffRoutes = new Map([['preflight', handoffPreflight], ['request', handoffMint], ['review-request', handoffReview], ['approve-request', handoffApprove],
  ['revoke-request', handoffRevoke], ['review-approval', handoffDestination], ['send-approved', handoffSend]]);
const handoffRoute = route => [...handoffRoutes.values()].includes(route);
const challengeStates = Object.freeze({ allow: 'available', invite: 'invited', interested: 'interested', decline: 'declined', withdraw: 'withdrawn' });
const isMemberId = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);

function match(parts, method) {
  if (['player-to-pod-challenges', 'pod-to-pod-challenges'].includes(parts[0])) {
    if (parts.length === 2) {
      if (parts[1] === 'create') return crossCreate;
      if (parts[1] === 'pending') return crossPending;
      if (parts[1] === 'contact') return crossContact;
      return handoffRoutes.get(parts[1]) ?? null;
    }
    if (parts.length !== 3 || !friendlyChallengeId(parts[1])) return null;
    if (parts[2] === 'open') return crossOpen;
    if (parts[2] === 'replies') return crossReply;
    if (parts[2] === 'decline') return crossDecline;
    return null;
  }
  if (parts[0] === 'friendly-challenges') {
    if (parts.length === 2 && parts[1] === 'create') return friendlyCreate;
    if (parts.length === 2 && parts[1] === 'pending') return friendlyPending;
    if (parts.length !== 3 || !friendlyChallengeId(parts[1])) return null;
    if (parts[2] === 'open') return friendlyOpen;
    if (parts[2] === 'replies') return friendlyReply;
    if (parts[2] === 'decline') return friendlyDecline;
    return null;
  }
  if (parts.length === 3 && parts[0] === 'challenge-access' && challengeMemberId(parts[1])) {
    if (parts[2] === 'restriction') return restriction;
    if (parts[2] === 'contact') return contact;
  }
  if (parts.length === 4 && parts[0] === 'plans' && /^plan_[a-f0-9]{64}$/.test(parts[1]) && parts[2] === 'attendance') {
    if (parts[3] === 'state') return attendance;
    if (parts[3] === 'change') return changeAttendance;
  }
  if (parts.length === 4 && parts[0] === 'plans' && /^plan_[a-f0-9]{64}$/.test(parts[1]) && parts[2] === 'challenge') {
    if (parts[3] === 'state') return participation;
    if (parts[3] === 'change') return changeParticipation;
    if (parts[3] === 'block') return blockInvitations;
  }
  if (parts.length === 1) {
    if (parts[0] === 'open') return open;
    if (parts[0] === 'history') return history;
    if (parts[0] === 'entries') return create;
  }
  if (parts[0] === 'entries' && parts[1]) {
    if (parts.length === 2) return method === 'DELETE' ? remove : edit;
    if (parts.length === 3 && parts[2] === 'cancel') return cancel;
  }
  return null;
}

const feedOpen = { ...open, serviceMethod: 'openFeed', optional: ['limit'] };
const feedPage = { ...history, serviceMethod: 'feed', optional: ['limit', 'cursor'] };
const commentPage = { ...feedPage, serviceMethod: 'comments' };
const feedCreate = { ...create, serviceMethod: 'createFeed', required: ['targetAccountId', 'createRequestId', 'content'], optional: ['story', 'mentionMemberId'] };
const storySources = { operation: 'history', method: 'POST', serviceMethod: 'gameStorySources', required: ['targetAccountId'], optional: ['limit', 'cursor'] };
const momentSources = { ...storySources, serviceMethod: 'personalMomentSources' };
const deckSources = { ...storySources, serviceMethod: 'deckFieldNoteSources' };
const feedEdit = { ...edit, serviceMethod: 'editFeed' };
const feedRemove = { ...remove, serviceMethod: 'removeFeed' };
const communityFeed = { ...open, serviceMethod: 'communityFeed', optional: ['targetAccountId', 'podId', 'limit', 'cursor'] };
const discussionOpen = { ...feedOpen, serviceMethod: 'openDiscussions' };
const discussionMeetup = { ...history, serviceMethod: 'liveEntry',
  required: ['targetAccountId', 'planId', 'revision'], optional: [] };
const discussionHistory = { ...feedPage, serviceMethod: 'discussions' };
const report = { ...create, operation: 'report', serviceMethod: 'submitReport',
  required: ['targetAccountId', 'id', 'observedRevision', 'reason', 'requestId'], optional: ['parentId'] };
const reportQueue = { ...history, operation: 'reportQueue', serviceMethod: 'reviewReports', optional: ['cursor'] };
const reportOpen = { ...history, operation: 'reportOpen', serviceMethod: 'openReport', optional: [] };
const reportDecision = { ...create, operation: 'reportDecision', serviceMethod: 'decideReport', required: ['targetAccountId', 'decision'], optional: ['expectedRevision'] };
const reportRoutes = [report, reportQueue, reportOpen, reportDecision];

function matchDiscussions(parts) {
  if (parts.length === 1) {
    if (parts[0] === 'open') return discussionOpen;
    if (parts[0] === 'history') return discussionHistory;
    if (parts[0] === 'meetup') return discussionMeetup;
    if (parts[0] === 'reports') return report;
  }
  if (parts[0] !== 'reports') return null;
  if (parts.length === 2 && parts[1] === 'review') return reportQueue;
  if (parts.length === 3 && isPodReportId(parts[1])) {
    if (parts[2] === 'open') return reportOpen;
    if (parts[2] === 'decision') return reportDecision;
  }
  return null;
}

// Only read-only receipts can become revocation streams. Keep classification
// tied to the same route objects as input validation and authorization.
export function wantsPodSnapshot(req, url) {
  if (req.method !== 'POST' || req.headers.accept !== 'text/event-stream' || req.url !== url.pathname) return false;
  if (url.pathname === '/api/community/feed') return true;
  const path = prefix.exec(url.pathname);
  return path?.[2] === 'discussions' && [reportQueue, reportOpen].includes(matchDiscussions(url.pathname.slice(path[0].length).split('/')));
}

function matchFeed(parts, method) {
  const [collection, parent, comments, child] = parts;
  if (parts.length === 1) {
    if (collection === 'game-story-sources') return storySources;
    if (collection === 'personal-moment-sources') return momentSources;
    if (collection === 'deck-field-note-sources') return deckSources;
    if (collection === 'open') return feedOpen;
    if (collection === 'history') return feedPage;
    if (collection === 'posts') return feedCreate;
  }
  if (collection !== 'posts' || !parentKey.test(parent)) return null;
  if (parts.length === 2) return postKey.test(parent) ? method === 'DELETE' ? feedRemove : feedEdit : null;
  if (comments !== 'comments') return null;
  if (parts.length === 3) return feedCreate;
  if (parts.length !== 4) return null;
  if (child === 'history') return commentPage;
  if (commentKey.test(child)) return method === 'DELETE' ? feedRemove : feedEdit;
  return null;
}

function capturePage(feed, podId, parentId, input, discussions = false) {
  if (discussions) return captureGroupDiscussions(podId, input);
  if (!feed) return captureGroupHistory(podId, input);
  return parentId ? captureGroupComments(podId, parentId, input) : captureGroupFeed(podId, input);
}

function capture(route, { podId, id, parentId, feed, discussions, podToPod }, body, podPageCursor) {
  if (!fields(body, route.required, route.optional)) throw new TypeError();
  const { targetAccountId: target, ...input } = body;
  if (route === communityFeed) {
    if (target !== undefined && !accountId(target) || input.podId !== undefined && !friendlyPodId(input.podId)) throw new TypeError();
    if (Object.hasOwn(input, 'limit') || Object.hasOwn(input, 'cursor')) {
      if (!accountId(target) || !friendlyPodId(input.podId) || input.limit !== 6) throw new TypeError();
      if (Object.hasOwn(input, 'cursor') && input.cursor !== null) {
        if (!pageToken(input.cursor)) throw new TypeError();
        input.cursor = podPageCursor.open(target, input.podId, input.cursor);
        if (typeof input.cursor !== 'string') throw new TypeError();
      }
      captureGroupDiscussions(input.podId, { limit: input.limit, cursor: input.cursor });
    }
    return { target, input };
  }
  const context = parentId ? { podId, parentId } : { podId };
  if (route.operation !== 'open' && !accountId(target)) throw new TypeError();
  if (route === discussionMeetup) {
    if (!friendlyPlanId(input.planId) || !friendlyPlanRevision(input.revision)) throw new TypeError();
    return { target, input: { podId, id: input.planId, kind: 'meetup', surface: 'discussions' },
      expectedEntry: { id: input.planId, revision: input.revision } };
  }
  if (route === crossContact) {
    const change = Object.hasOwn(input, 'enabled');
    if (!friendlyPodId(input.sourcePodId) || input.sourcePodId === podId || !challengeMemberId(input.sourceMemberId)
      || !friendlyPlanId(input.planId) || !friendlyPlanRevision(input.planRevision)
      || change !== Object.hasOwn(input, 'expectedRevision') || change && (typeof input.enabled !== 'boolean' || !challengeRevision(input.expectedRevision))) throw new TypeError();
    return { target, input: { podId, ...input } };
  }
  if (handoffRoute(route)) {
    if (Object.hasOwn(input, 'requestCode') && !(podToPod ? podToPodRequestCode : playerToPodRequestCode)(input.requestCode)
      || Object.hasOwn(input, 'approvalCode') && !(podToPod ? podToPodApprovalCode : playerToPodApprovalCode)(input.approvalCode)
      || Object.hasOwn(input, 'expectedRevision') && !challengeRevision(input.expectedRevision)
      || Object.hasOwn(input, 'planId') && (!friendlyPlanId(input.planId) || !friendlyPlanRevision(input.planRevision))
      || Object.hasOwn(input, 'requestId') && !friendlyRequestId(input.requestId)) throw new TypeError();
    return { target, input: { podId, ...input }, friendlyExpected: input };
  }
  if (friendlyRoutes.includes(route) || crossRoutes.includes(route)) {
    if (route === friendlyPending || route === crossPending) {
      const { limit = 6, cursor = null } = input;
      if (podToPod) capturePodToPodCursor(cursor, podId);
      if (!Number.isInteger(limit) || limit < 1 || limit > 8
        || !podToPod && cursor !== null && (typeof cursor !== 'string' || cursor.length > 768 || !/^fc1\.[A-Za-z0-9_-]+$/.test(cursor))) throw new TypeError();
      return { target, input: { podId, limit, cursor } };
    }
    if (route === friendlyCreate || route === crossCreate) {
      if (!friendlyPlanId(input.planId) || !friendlyPlanRevision(input.planRevision)
        || (route === crossCreate ? !friendlyPodId(input.receivingPodId) || input.receivingPodId === podId : !challengeMemberId(input.memberId))
        || !friendlyRequestId(input.requestId)) throw new TypeError();
      return { target, input: { podId, ...input }, friendlyExpected: { planId: input.planId, planRevision: input.planRevision } };
    }
    if (route !== friendlyOpen && route !== crossOpen && !friendlyRequestId(input.requestId)
      || Object.hasOwn(input, 'sourcePodId') && !friendlyPodId(input.sourcePodId)) throw new TypeError();
    const reply = route === friendlyReply || route === crossReply;
    if (reply) input.text = captureGroupText(input.text);
    return { target, input: { podId, id, ...input }, ...(reply ? { friendlyExpected: { text: input.text } } : {}) };
  }
  if (challengePolicies.includes(route)) {
    const change = Object.hasOwn(input, 'enabled');
    if (change ? typeof input.enabled !== 'boolean' || !challengeRevision(input.expectedRevision)
      : Object.hasOwn(input, 'expectedRevision')) throw new TypeError();
    return { target, input: { podId, memberId: id, ...input } };
  }
  if (reportRoutes.includes(route)) {
    if (route === report) {
      const source = captureGroupId({ podId, id: input.id, ...(Object.hasOwn(input, 'parentId') ? { parentId: input.parentId } : {}) });
      if (!Object.hasOwn(podReportKinds, source.kind) || !isPodReportRevision(input.observedRevision) || !isPodReportReason(input.reason)
        || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)) throw new TypeError();
    } else if (route === reportQueue) {
      if (Object.hasOwn(input, 'cursor') && input.cursor !== null && !isPodReportId(input.cursor)) throw new TypeError();
    } else {
      if (!isPodReportId(id) || route === reportDecision
        && !(input.decision === 'dismiss' && !Object.hasOwn(input, 'expectedRevision')
          || input.decision === 'remove' && isPodReportRevision(input.expectedRevision))) throw new TypeError();
      input.reportId = id;
    }
    return { target, input: { podId, ...input } };
  }
  if ([storySources, momentSources].includes(route)) return { target, input: { podId, ...captureStorySourcePage(input) } };
  if (route === deckSources) return { target, input: { podId, ...captureDeckNotePage(input) } };
  if (route === attendance || route === changeAttendance) {
    const { externalAttendance, ...change } = input;
    if (externalAttendance !== undefined && externalAttendance !== true) throw invalid();
    return { target, input: { podId, planId: id, ...(route === changeAttendance ? captureAttendanceChange(change) : {}),
      ...(externalAttendance ? { externalAttendance } : {}) } };
  }
  if (route === participation || route === changeParticipation || route === blockInvitations) {
    if (!Number.isInteger(input.planRevision) || input.planRevision < 1 || input.planRevision > 128
      || Object.hasOwn(input, 'memberId') && !isMemberId(input.memberId)) throw new TypeError();
    if (route === changeParticipation && (typeof input.operation !== 'string' || !Object.hasOwn(challengeStates, input.operation)
      || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0
      || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId))) throw new TypeError();
    return { target, input: { podId, planId: id, ...input }, challenge: { ...input } };
  }
  if (route.operation === 'open' || route.operation === 'history') {
    const { latest, ...page } = input;
    if (Object.hasOwn(input, 'latest')) {
      if (latest !== true) throw new TypeError();
      page.direction = 'desc';
    }
    capturePage(feed, podId, parentId, page, discussions);
    return { target, input: { ...context, ...page } };
  }
  if (route.operation === 'create') {
    const kind = feed ? (parentId ? 'comment' : 'post') : input.kind;
    if (!feed && !['message', 'meetup'].includes(kind)) throw new TypeError();
    const { scope, content } = captureGroupStage({ ...context, ownerId: target, kind,
      createRequestId: input.createRequestId }, input.content);
    const story = Object.hasOwn(input, 'story') ? captureStoryIntent(input.story) : undefined;
    if (story && (!feed || parentId)) throw new TypeError();
    const mention = Object.hasOwn(input, 'mentionMemberId');
    if (mention && (!feed || parentId || story || !isMemberId(input.mentionMemberId))) throw new TypeError();
    return { target, input: { ...context, kind: scope.kind, createRequestId: scope.createRequestId, content, ...(story ? { story } : {}),
      ...(mention ? { mentionMemberId: input.mentionMemberId } : {}) },
      expectedEntry: { id: groupIdForScope(scope), revision: 1, content: structuredClone(content) } };
  }
  const point = { ...context, id };
  const { kind } = captureGroupId(point);
  if (feed ? kind !== (parentId ? 'comment' : 'post') : !['message', 'meetup'].includes(kind)) throw new TypeError();
  if (route.operation === 'remove') {
    return { target, input: point };
  }
  const { change } = captureGroupIdChange(point, input, route === cancel);
  const expectedEntry = { id, revision: change.expectedRevision + 1 };
  if (route.operation === 'edit') expectedEntry.content = structuredClone(change.content);
  return { target, input: { ...point, ...change }, expectedEntry };
}

// The member service owns content validation and authority. Check the public
// result envelope and nested shapes before handing a receipt to the transport.
export function memberRow(podId, entry, feed, parentId) {
  const scope = parentId ? { podId, id: entry?.id, parentId } : { podId, id: entry?.id };
  if (!fields(entry, ['id', 'kind', 'isMine', 'createdAt', 'updatedAt', 'revision', 'content', 'author', 'actions', ...(parentId ? ['parentId'] : [])], ['story'])
    || (feed ? entry.kind !== (parentId ? 'comment' : 'post') : !['message', 'meetup'].includes(entry.kind))
    || entry.parentId !== parentId || captureGroupId(scope).kind !== entry.kind || typeof entry.isMine !== 'boolean'
    || !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0 || !Number.isSafeInteger(entry.updatedAt)
    || entry.updatedAt < entry.createdAt || !Number.isInteger(entry.revision) || entry.revision < 1 || entry.revision > 128
    || !fields(entry.author, ['label']) || cleanText(entry.author.label, 'Author label') !== entry.author.label
    || !fields(entry.actions, ['edit', 'cancel', 'remove']) || Object.values(entry.actions).some(v => typeof v !== 'boolean')) return false;
  const body = entry.content;
  if (Object.hasOwn(entry, 'story')) { if (entry.kind !== 'post') return false; capturePublicStory(entry.story); }
  if (feed) {
    if (entry.actions.cancel || entry.actions.edit && !entry.isMine) return false;
    captureGroupIdChange(scope, { requestId: 'receipt_check', expectedRevision: entry.revision, content: body });
    return true;
  }
  if (entry.kind === 'message') return fields(body, ['text']) && typeof body.text === 'string';
  return fields(body, ['title', 'startsAt', 'timeZone', 'place', 'status'])
    && typeof body.title === 'string' && Number.isSafeInteger(body.startsAt) && typeof body.timeZone === 'string'
    && fields(body.place, ['kind', 'label']) && ['public-venue', 'private-area', 'remote'].includes(body.place.kind)
    && typeof body.place.label === 'string' && ['scheduled', 'cancelled'].includes(body.status);
}

function matchesContent(entry, expected) {
  const body = entry.content;
  if (entry.kind !== 'meetup') return body.text === expected.text;
  return body.title === expected.title && body.startsAt === expected.startsAt && body.timeZone === expected.timeZone
    && body.place.kind === expected.place.kind && body.place.label === expected.place.label && body.status === expected.status;
}

function validPageRow(entry, { podId, feed, parentId, discussions }) {
  if (discussions) {
    if (entry?.removed === true) return fields(entry, ['id', 'kind', 'removed']) && parentKey.test(entry.id)
      && captureGroupId({ podId, id: entry.id }).kind === entry.kind;
    return memberRow(podId, entry, entry?.kind === 'post');
  }
  if (feed && !parentId && entry?.removed === true) {
    return fields(entry, ['id', 'kind', 'removed']) && entry.kind === 'post' && typeof entry.id === 'string' && postKey.test(entry.id);
  }
  return memberRow(podId, entry, feed, parentId);
}

const safeCrossPlan = plan => fields(plan, ['id', 'revision', 'content']) && friendlyPlanId(plan.id) && friendlyPlanRevision(plan.revision)
  && fields(plan.content, ['title', 'startsAt', 'timeZone', 'status']) && friendlyTime(plan.content.startsAt)
  && typeof plan.content.title === 'string' && typeof plan.content.timeZone === 'string' && plan.content.status === 'scheduled';

function publicResult(route, { target, podId, id, expectedEntry, challenge, friendlyExpected, limit, cursor, direction, feed, parentId, discussions, podToPod, includeFollowing }, value) {
  // Detach the JSON result before inspecting it. A later change to a source
  // object cannot add fields between validation and HTTP serialization.
  const result = structuredClone(value);
  if (reportRoutes.includes(route)) return validatePodReportResult(result, { podId, accountId: target, operation: route.operation, reportId: id, cursor });
  if (!fields(result, ['targetAccountId', 'data']) || !accountId(result.targetAccountId)
    || route.operation !== 'open' && result.targetAccountId !== target || result.data?.podId !== podId) throw new TypeError();
  const { data } = result;
  if (route === discussionMeetup) {
    const { entry } = data;
    if (!fields(data, ['podId', 'entry']) || !memberRow(podId, entry, false) || entry.kind !== 'meetup'
      || entry.id !== expectedEntry.id || entry.revision !== expectedEntry.revision || entry.content.status !== 'scheduled') throw new TypeError();
    return result;
  }
  const represented = podToPod && [handoffMint, handoffReview, handoffApprove, handoffDestination, handoffSend, crossOpen].includes(route);
  if (represented) {
    const view = data.representation, sourceOnly = route === handoffMint;
    const namedPod = pod => fields(pod, ['id', 'name']) && friendlyPodId(pod.id) && typeof pod.name === 'string' && Boolean(pod.name.trim());
    if (!fields(view, ['direction', 'actingSourcePodId', 'source', ...(sourceOnly ? [] : ['destination'])])
      || view.direction !== 'pod-to-pod' || !namedPod(view.source) || view.actingSourcePodId !== view.source.id
      || sourceOnly && view.source.id !== podId
      || !sourceOnly && (!namedPod(view.destination) || view.source.id === view.destination.id
        || ([handoffReview, handoffApprove].includes(route) ? view.destination.id !== podId
          : route === crossOpen ? ![view.source.id, view.destination.id].includes(podId) : view.source.id !== podId))) throw new TypeError();
  }
  if (handoffRoute(route)) {
    const exactSource = data.planId === friendlyExpected.planId && data.planRevision === friendlyExpected.planRevision;
    const fieldsFor = names => fields(data, ['podId', ...names, ...(represented ? ['representation'] : [])]);
    if (route === handoffPreflight && (!fieldsFor(['planId', 'planRevision', 'eligible']) || !exactSource || data.eligible !== true)
      || route === handoffMint && (!fieldsFor(['planId', 'planRevision', 'requestCode']) || !exactSource || !(podToPod ? podToPodRequestCode : playerToPodRequestCode)(data.requestCode))
      || route === handoffDestination && (!fieldsFor(['planId', 'planRevision', 'destination']) || !exactSource
        || !fields(data.destination, ['id', 'name']) || data.destination.id !== friendlyExpected.approvalCode.split('.')[1]
        || typeof data.destination.name !== 'string' || !data.destination.name.trim())
      || route === handoffReview && (!fieldsFor(['plan', 'enabled', 'revision']) || !safeCrossPlan(data.plan)
        || typeof data.enabled !== 'boolean' || !challengeRevision(data.revision))
      || route === handoffApprove && (!fieldsFor(['enabled', 'revision', 'approvalCode']) || data.enabled !== true
        || !challengeRevision(data.revision) || !(podToPod ? podToPodApprovalCode : playerToPodApprovalCode)(data.approvalCode) || data.approvalCode.split('.')[1] !== podId)
      || route === handoffRevoke && (!fieldsFor(['enabled', 'revision']) || data.enabled !== false || !challengeRevision(data.revision))
      || route === handoffSend && (!fieldsFor(['id', 'planId', 'planRevision']) || !exactSource || !friendlyChallengeId(data.id))) throw new TypeError();
    return result;
  }
  if (route === crossContact) {
    if (!fields(data, ['podId', 'enabled', 'revision']) || typeof data.enabled !== 'boolean' || !challengeRevision(data.revision)) throw new TypeError();
    return result;
  }
  if (route === friendlyPending || route === crossPending) {
    if (podToPod) capturePodToPodCursor(data.nextCursor, podId);
    if (!fields(data, ['podId', 'items', 'nextCursor']) || !Array.isArray(data.items) || data.items.length > limit
      || data.nextCursor !== null && (typeof data.nextCursor !== 'string' || data.nextCursor === cursor
        || data.nextCursor.length > (podToPod ? 1400 : 768) || !(podToPod ? /^fc2\.[A-Za-z0-9_-]+$/ : /^fc1\.[A-Za-z0-9_-]+$/).test(data.nextCursor))
      || new Set(data.items.map(item => item?.id)).size !== data.items.length
      || !data.items.every(item => fields(item, ['id', 'role', route === friendlyPending ? 'memberId' : 'sourcePodId', 'title', 'startsAt']) && friendlyChallengeId(item.id)
        && friendlyRole(item.role) && (route === friendlyPending ? challengeMemberId(item.memberId) : friendlyPodId(item.sourcePodId))
        && typeof item.title === 'string' && friendlyTime(item.startsAt))) throw new TypeError();
    return result;
  }
  if (friendlyRoutes.includes(route) || crossRoutes.includes(route)) {
    const base = ['podId', 'id'];
    if (!friendlyChallengeId(data.id) || route !== friendlyCreate && route !== crossCreate && data.id !== id) throw new TypeError();
    if ((route === friendlyCreate || route === crossCreate) && (!fields(data, [...base, 'planId', 'planRevision'])
      || data.planId !== friendlyExpected.planId || data.planRevision !== friendlyExpected.planRevision)) throw new TypeError();
    if (route === crossOpen) {
      if (!fields(data, [...base, 'role', 'plan', 'replies', ...(represented ? ['representation'] : [])]) || !friendlyRole(data.role) || !safeCrossPlan(data.plan)) throw new TypeError();
      captureFriendlyReplies(data.replies);
    }
    if (route === friendlyOpen) {
      if (!fields(data, [...base, 'role', 'plan', 'replies']) || !friendlyRole(data.role)
        || !fields(data.plan, ['id', 'revision', 'content']) || !friendlyPlanId(data.plan.id) || !friendlyPlanRevision(data.plan.revision)
        || data.plan.content?.status !== 'scheduled') throw new TypeError();
      captureGroupIdChange({ podId, id: data.plan.id }, { requestId: 'friendly_open_receipt',
        expectedRevision: data.plan.revision, content: data.plan.content });
      captureFriendlyReplies(data.replies);
    }
    if ((route === friendlyReply || route === crossReply) && (!fields(data, [...base, 'reply']) || !captureFriendlyReply(data.reply).isMine
      || data.reply.text !== friendlyExpected.text)) throw new TypeError();
    if ((route === friendlyDecline || route === crossDecline) && (!fields(data, [...base, 'declined']) || data.declined !== true)) throw new TypeError();
    return result;
  }
  if (challengePolicies.includes(route)) {
    if (!fields(data, ['podId', 'memberId', 'enabled', 'revision'], route === contact ? ['needsConfirmation'] : []) || data.memberId !== id
      || Object.hasOwn(data, 'needsConfirmation') && (data.needsConfirmation !== true || data.enabled !== true)
      || typeof data.enabled !== 'boolean' || !challengeRevision(data.revision)) throw new TypeError();
    return result;
  }
  if ([storySources, momentSources].includes(route)) return validateStorySourcePage(result, target, podId, { limit: limit ?? 20, cursor: cursor ?? null }, route === momentSources);
  if (route === deckSources) return validateDeckNotePage(result, { targetAccountId: target, podId, limit, cursor });
  if (route === attendance || route === changeAttendance) {
    validateAttendanceResult(data, podId, id);
    return result;
  }
  if (challenge) {
    if (route === blockInvitations) {
      if (!fields(data, ['podId', 'planId', 'planRevision', 'blocked']) || data.planId !== id
        || data.planRevision !== challenge.planRevision || data.blocked !== true) throw new TypeError();
      return result;
    }
    if (!fields(data, ['podId', 'planId', 'planRevision', 'memberId', 'state', 'version'])
      || data.planId !== id || data.planRevision !== challenge.planRevision || !isMemberId(data.memberId)
      || challenge.memberId && data.memberId !== challenge.memberId || !Number.isSafeInteger(data.version) || data.version < 0
      || !['none', ...Object.values(challengeStates)].includes(data.state)
      || route === changeParticipation && (data.state !== challengeStates[challenge.operation]
        || data.version !== challenge.expectedVersion + 1)) throw new TypeError();
    return result;
  }
  const identity = parentId ? ['podId', 'parentId'] : ['podId'];
  if (data.parentId !== parentId) throw new TypeError();
  if (route.operation === 'open' || route.operation === 'history') {
    if (!fields(data, [...identity, 'entries', 'nextCursor', ...(parentId ? ['parentRemoved'] : [])], includeFollowing ? ['following'] : []) || !Array.isArray(data.entries)
      || parentId && typeof data.parentRemoved !== 'boolean'
      || data.entries.length > (limit ?? 20) || (data.nextCursor !== null && typeof data.nextCursor !== 'string')
      || !Array.from(data.entries).every(entry => validPageRow(entry, { podId, feed, parentId, discussions }))
      || new Set(data.entries.map(entry => entry.id)).size !== data.entries.length) throw new TypeError();
    capturePage(feed, podId, parentId, feed || discussions ? { cursor: data.nextCursor } : { cursor: data.nextCursor, direction }, discussions);
    if (Object.hasOwn(data, 'following')) {
      const page = data.following;
      if (!data.nextCursor || data.entries.some(entry => !entry.removed) || !fields(page, ['entries', 'nextCursor'])
        || !Array.isArray(page.entries) || page.entries.length > 3
        || !Array.from(page.entries).every(entry => validPageRow(entry, { podId, discussions }))
        || page.entries.slice(0, -1).some(entry => !entry.removed)
        || new Set([...data.entries, ...page.entries].map(entry => entry.id)).size !== data.entries.length + page.entries.length) throw new TypeError();
      assertFollowingDiscussionCursor(podId, data.nextCursor, page.nextCursor);
    }
  } else if (route.operation === 'remove') {
    if (!fields(data, [...identity, 'id', 'removed']) || data.id !== id || data.removed !== true) throw new TypeError();
  } else {
    const entry = data.entry;
    if (!fields(data, [...identity, 'entry']) || !memberRow(podId, entry, feed, parentId) || !entry.isMine
      || entry.id !== expectedEntry.id || entry.revision !== expectedEntry.revision
      || (route === cancel ? entry.content.status !== 'cancelled' : !matchesContent(entry, expectedEntry.content))) throw new TypeError();
  }
  return result;
}

function feedResult(value, target, input, includeStory) {
  const saved = structuredClone(value), paged = input.limit === 6;
  if (!fields(saved, ['targetAccountId', 'data']) || !accountId(saved.targetAccountId)
    || target !== undefined && saved.targetAccountId !== target
    || !fields(saved.data, ['entries', 'hasMore', ...(paged ? ['nextCursor'] : [])]) || typeof saved.data.hasMore !== 'boolean'
    || !Array.isArray(saved.data.entries) || saved.data.entries.length > (paged ? 6 : 12)) throw new TypeError();
  if (paged) {
    const { entries, hasMore, nextCursor } = saved.data;
    if (hasMore !== (nextCursor !== null) || new Set(entries.map(item => item.entry.id)).size !== entries.length) throw new TypeError();
    assertDiscussionPageRange(input.podId, input.cursor, nextCursor, entries.map(item => item.entry));
  }
  for (const item of saved.data.entries) {
    if (!fields(item, ['podId', 'podName', 'entry']) || !friendlyPodId(item.podId)
      || input.podId && input.podId !== item.podId
      || cleanText(item.podName, 'Pod name') !== item.podName
      || !memberRow(item.podId, item.entry, item.entry.kind === 'post')) throw new TypeError();
    item.entry = storyEntryRepresentation(item.entry, includeStory);
  }
  return saved;
}

// New rows wait for an explicit refresh. Close if an original row is no
// longer authorized, has changed or has fallen outside its visible window.
function feedCheck({ handler, verifySubject, authorization, subject, target, input, includeStory, sources, expected }) {
  const request = Object.freeze({ headers: Object.freeze({ authorization }) });
  return async () => {
    if (await verifySubject(request) !== subject) return false;
    const result = await handler.communityFeed(subject, target, { ...input }, { sources: structuredClone(sources) });
    const { data } = feedResult(result, target, input, includeStory);
    const visible = new Set(data.entries.map(item => digest(item)));
    return expected.every(key => visible.delete(key));
  };
}

// Keep only the validated read coordinates, original authority and a digest.
// The existing stream watches local changes. A remote change may only close
// the stream, never send replacement evidence or repeat a moderation action.
function reportCheck({ route, handler, verifySubject, authorization, subject, target, input, expected }) {
  const request = Object.freeze({ headers: Object.freeze({ authorization }) });
  return async () => {
    if (await verifySubject(request) !== subject) return false;
    let seat;
    const value = await handler[route.serviceMethod](subject, target, { ...input }, {
      captureSeat: proof => { seat = proof; },
    });
    const checked = publicResult(route, { target, podId: input.podId, id: input.reportId, cursor: input.cursor }, value);
    return typeof seat === 'string' && digest([seat, checked]) === expected;
  };
}

// Feed and Conversation share transport gates. Their route-specific captures
// and receipt checks keep their kinds and physical pages separate.
export async function podGroupRoute({ req, url, enabled, feedEnabled, challengeEnabled, scopedChallengeAccess, friendlyChallenges, playerToPodChallenges, podToPodChallenges,
  podToPodHandoffEnabled, playerToPodHandoffEnabled, playerToPodFactoryEnabled, gameStoriesEnabled, verifySubject, readBody, admit, service, watchAccess, onReportCheck, onFeedCheck,
  podPageCursor = defaultPodPageCursor }) {
  const path = prefix.exec(url.pathname);
  const personal = url.pathname === '/api/community/feed';
  if (!personal && !path && !prefix.test(req.url ?? '')) return null;
  const feed = path?.[2] === 'feed';
  const discussions = personal || path?.[2] === 'discussions';
  if ((feed ? feedEnabled : enabled) !== true || discussions && feedEnabled !== true) return missing();
  if ((!path && !personal) || (req.url !== undefined && req.url !== url.pathname) || url.search || url.pathname.includes('%')) return invalid();
  const podId = path?.[1], parts = personal ? [] : url.pathname.slice(path[0].length).split('/');
  const podToPod = parts[0] === 'pod-to-pod-challenges';
  if (!personal && !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)) return invalid();
  const route = personal ? communityFeed : discussions ? matchDiscussions(parts)
    : (feed ? matchFeed : match)(parts, req.method);
  if (feed && parts[2] === 'comments' && !postKey.test(parts[1]) && enabled !== true) return missing();
  if (!route || [participation, changeParticipation, blockInvitations].includes(route) && challengeEnabled !== true) return missing();
  if ([storySources, momentSources, deckSources].includes(route) && gameStoriesEnabled !== true) return missing();
  if (challengePolicies.includes(route) && !scopedChallengeAccess) return missing();
  if (friendlyRoutes.includes(route) && !friendlyChallenges) return missing();
  if (route === handoffPreflight && (!podToPod || podToPodHandoffEnabled !== true)) return missing();
  if (podToPod && (!podToPodChallenges || [crossContact, crossCreate].includes(route))) return missing();
  if (!podToPod && (crossRoutes.includes(route) && !playerToPodChallenges
    || [crossContact, crossCreate].includes(route) && !playerToPodFactoryEnabled
    || handoffRoute(route) && !playerToPodHandoffEnabled)) return missing();
  const handler = podToPod ? podToPodChallenges : crossRoutes.includes(route) || handoffRoute(route) ? playerToPodChallenges
    : friendlyRoutes.includes(route) ? friendlyChallenges : challengePolicies.includes(route) ? scopedChallengeAccess : service;
  let includeStory; try { includeStory = wantsStoryRepresentation(req.headers); } catch { return invalid(); }
  if (route.method !== req.method) return error(405, 'GROUP_HTTP_METHOD', 'Unsupported conversation method.');
  if (typeof verifySubject !== 'function' || typeof readBody !== 'function' || typeof admit !== 'function'
    || typeof handler?.[route.serviceMethod] !== 'function') return unavailable();
  if (!jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) {
    return error(415, 'GROUP_HTTP_MEDIA_TYPE', 'Send the conversation request as JSON.');
  }
  const authorization = req.headers.authorization;
  let subject;
  try { subject = await verifySubject(req); }
  catch (cause) { return failureField(cause, 'status') === 401 ? unauthenticated() : unavailable(); }
  if (typeof subject !== 'string' || !subject.trim()) return unauthenticated();
  let allowed;
  try { allowed = await admit({ req, subject, podId, operation: route.operation }); }
  catch { return unavailable(); }
  if (allowed === false) return error(429, 'GROUP_HTTP_RATE_LIMIT', 'Too many conversation requests.');
  if (allowed !== true) return unavailable();

  let body;
  const tooLarge = () => error(413, 'GROUP_HTTP_BODY_TOO_LARGE', 'Conversation request is too large.');
  if (Number(req.headers['content-length']) > bodyLimit) return tooLarge();
  try { body = await readBody(bodyLimit); }
  catch (cause) {
    const code = failureField(cause, 'code'), status = failureField(cause, 'status');
    if (code === 'BODY_TOO_LARGE' || status === 413) return tooLarge();
    return code === 'INVALID_JSON' || status === 400 ? invalid() : unavailable();
  }
  // The shared JSON reader yields {} for zero bytes. An explicit open must
  // carry a JSON object even when its only optional field is omitted.
  if (req.readableDidRead === false || req.headers['content-length'] === '0') return invalid();
  if (Object.hasOwn(body ?? {}, 'story') && gameStoriesEnabled !== true) return missing();
  let captured;
  const parentId = feed && parts[2] === 'comments' ? parts[1] : undefined;
  const point = { feed, discussions, podId, parentId, podToPod, id: parentId ? parts[3] : parts[1] };
  try { captured = capture(route, point, body, podPageCursor); }
  catch { return invalid(); }
  // Receipt expectations are private to the router across service I/O.
  const context = { ...point, target: captured.target, expectedEntry: captured.expectedEntry, challenge: captured.challenge,
    limit: captured.input.limit, cursor: captured.input.cursor, direction: captured.input.direction, friendlyExpected: captured.friendlyExpected };
  const mutation = !['open', 'history', 'reportQueue', 'reportOpen', 'scopedChallengePolicy', 'openFriendlyChallenge', 'listFriendlyChallenges'].includes(route.operation)
    && ![participation, attendance, crossOpen, crossPending, handoffReview, handoffDestination, handoffPreflight].includes(route)
    && (route !== crossContact || Object.hasOwn(captured.input, 'enabled'));
  let value, seat, sources;
  const monitorFeed = personal && watchAccess && onFeedCheck;
  const feedInput = personal && Object.freeze({ ...captured.input });
  const monitored = watchAccess && onReportCheck && (route === reportQueue || route === reportOpen);
  const reportInput = monitored && Object.freeze({ ...captured.input });
  try {
    if (personal) {
      value = await handler.communityFeed(subject, captured.target, captured.input, {
        watchAccess, ...(monitorFeed ? { captureSources: refs => { sources = refs; } } : {}),
      });
    } else if (watchAccess && (route === reportQueue || route === reportOpen)) {
      value = await handler[route.serviceMethod](subject, captured.target, captured.input, {
        watchAccess, ...(monitored ? { captureSeat: proof => { seat = proof; } } : {}),
      });
    } else if (route === discussionMeetup) {
      value = await handler.liveEntry(subject, captured.target, captured.input,
        { readOnly: true, expectedMeetupRevision: context.expectedEntry.revision });
    } else if (route === discussionOpen && captured.input.limit === 1 && req.headers['x-pod-first-readable'] === '1') {
      context.includeFollowing = true;
      value = await handler.openDiscussions(subject, captured.input, { includeFollowing: true });
    } else if (route === discussionHistory && captured.input.cursor && captured.input.limit === 3 && req.headers['x-pod-first-readable'] === '1') {
      value = await handler.discussions(subject, captured.target, captured.input, { firstReadable: true });
    } else {
      value = route.operation === 'open' ? await handler[route.serviceMethod](subject, captured.input)
        : await handler[route.serviceMethod](subject, captured.target, captured.input);
    }
  } catch (cause) {
    if (route === reportOpen && failureField(cause, 'code') === 'GROUP_CONTENT_CONFLICT') {
      return error(409, 'GROUP_CONTENT_CONFLICT', 'The source changed during review. Open the report again.');
    }
    return serviceFailure(cause, mutation);
  }
  try {
    if (personal) {
      const saved = feedResult(value, captured.target, feedInput, includeStory);
      // Keep canonical Discussion coordinates private to receipt checks and
      // rechecks, including on pages where every visible row was stripped.
      if (feedInput.limit === 6 && saved.data.nextCursor !== null) {
        const token = podPageCursor.seal(saved.targetAccountId, feedInput.podId, saved.data.nextCursor);
        if (!pageToken(token)) throw new TypeError();
        saved.data.nextCursor = token;
      }
      if (monitorFeed && saved.data.entries.length) {
        const ids = new Set(saved.data.entries.map(item => item.podId));
        if (!Array.isArray(sources) || sources.length !== ids.size
          || !sources.every(source => fields(source, ['id', 'seat']) && ids.delete(source.id)
            && typeof source.seat === 'string' && /^[a-f0-9]{64}$/.test(source.seat)) || ids.size) return unavailable();
        onFeedCheck(feedCheck({ handler, verifySubject, authorization, subject, target: saved.targetAccountId,
          input: feedInput, includeStory, sources: structuredClone(sources),
          expected: saved.data.entries.map(item => digest(item)) }));
      }
      return response(200, saved);
    }
    const saved = publicResult(route, context, value);
    if (monitored) {
      if (typeof seat !== 'string' || !/^[a-f0-9]{64}$/.test(seat)) return unavailable();
      onReportCheck(reportCheck({ route, handler, verifySubject, authorization, subject,
        target: captured.target, input: reportInput, expected: digest([seat, saved]) }));
    }
    if (saved.data.entry) saved.data.entry = storyEntryRepresentation(saved.data.entry, includeStory);
    if (saved.data.entries) saved.data.entries = saved.data.entries.map(entry => storyEntryRepresentation(entry, includeStory));
    if (context.includeFollowing && saved.data.following) {
      saved.data.following.entries = saved.data.following.entries.map(entry => storyEntryRepresentation(entry, includeStory));
    }
    const result = response(route.operation === 'create' || [friendlyCreate, friendlyReply, crossCreate, crossReply, handoffSend].includes(route) ? 201 : 200, saved);
    const audience = req.headers['x-pod-audience'] === '1' && podAudienceToken(value);
    if (audience) result.headers['x-pod-audience'] = audience;
    if (challengePolicies.includes(route) && Object.hasOwn(captured.input, 'enabled')) result.friendlyScopeChanged = true;
    return result;
  }
  catch { return serviceFailure(null, mutation); }
}
