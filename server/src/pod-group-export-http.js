import { captureOwnedFriendlyChallenge, captureOwnedPodToPlayerChallenge, friendlyChallengeKind, captureOwnedPlayerToPodContact, playerToPodContactKind,
  captureOwnedPlayerToPodHandoff, playerToPodHandoffKind, podToPodContactKind, podToPodHandoffKind } from './pod-friendly-challenge-values.js';
import { podToPlayerChallengeKind } from './pod-to-player-challenge-values.js';
import { podToPlayerHandoffKind, captureOwnedPodToPlayerHandoff, podToPlayerContactKind, captureOwnedPodToPlayerConsent } from './pod-to-player-contact-values.js';
import { captureOwnedChallengePolicy, challengePolicyKind } from './pod-scoped-challenge-values.js';
import { captureGroupId, captureGroupIdChange } from './pod-group-store.js';
import { capturePublicStory, wantsStoryRepresentation } from './pod-game-story.js';
import { attendanceCapacity, attendancePositive, attendanceLogistics, attendanceStates } from '../../client/pod-attendance-values.mjs';
import { captureOwnedPodReport } from '../../client/pod-report-values.mjs';
import { captureOwnedPodListing, podListingKind } from './community-nearby-pod-listings.js';
import { captureOwnedNearbyRequest, nearbyRequestKind } from './community-nearby-request-values.js';
import { captureOwnedPrivateFollow, privateFollowKind } from './private-follows.js';
import { captureOwnedComePlay, publicComePlayKind } from './public-come-play.js';

const path = '/api/account/export/pod-content';
const bodyLimit = 32 * 1024;
const pageLimit = 20;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const validTarget = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const fields = (value, required, optional = []) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const response = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message) => response(status, { error: { code, message } });
const invalid = () => error(400, 'GROUP_EXPORT_HTTP_INPUT', 'Invalid owned Pod content export request.');
const unavailable = () => error(503, 'GROUP_EXPORT_UNAVAILABLE', 'Owned Pod content export is unavailable. Try again later.');
const unauthenticated = () => error(401, 'GROUP_EXPORT_AUTH_REQUIRED', 'Sign in to export your Pod content.');
const tooLarge = () => error(413, 'GROUP_EXPORT_HTTP_BODY_TOO_LARGE', 'The export request is too large.');

const serviceStatus = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  GROUP_EXPORT_INPUT: 400, GROUP_EXPORT_UNAVAILABLE: 503,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_ERASED: 409, GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503,
};
const serviceMessages = {
  400: 'Invalid owned Pod content export request.', 404: 'Owned Pod content is unavailable.',
  409: 'Account access or owned Pod content changed. Reopen the export.',
  503: 'Owned Pod content export is unavailable. Try again later.',
};
function failureField(cause, key) {
  try { return cause?.[key]; } catch { return undefined; }
}
function serviceFailure(cause) {
  const code = failureField(cause, 'code');
  if (typeof code !== 'string' || !Object.hasOwn(serviceStatus, code)) return unavailable();
  const status = serviceStatus[code];
  return error(status, code, serviceMessages[status]);
}

// Check the public position without exposing or accepting an internal registry cursor.
function cursorPosition(cursor, target) {
  if (cursor === null) return null;
  if (typeof cursor !== 'string' || cursor.length > 1024 || !/^oe1\.[A-Za-z0-9_-]+$/.test(cursor)) throw new TypeError();
  const position = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8'));
  if (!fields(position, ['version', 'targetAccountId', 'bucket', 'after'], ['phase'])) throw new TypeError();
  const { version, targetAccountId, bucket, after, phase } = position;
  if (version !== 1 || Object.hasOwn(position, 'phase') && !['policy', 'nearby', 'follows'].includes(phase) || targetAccountId !== target || typeof bucket !== 'string' || !/^b_[a-f0-9]{2}$/.test(bucket)
    || after !== null && (typeof after !== 'string' || !/^ref_[a-f0-9]{64}$/.test(after)
      || after.slice(4, 6) !== bucket.slice(2))
    || cursor !== 'oe1.' + Buffer.from(JSON.stringify({ version, targetAccountId, bucket, after, ...(phase ? { phase } : {}) })).toString('base64url')) throw new TypeError();
  return { bucket, after, phase };
}

function validEntry(entry) {
  if (entry?.kind === publicComePlayKind) return Boolean(captureOwnedComePlay(entry));
  if (entry?.kind === privateFollowKind) return Boolean(captureOwnedPrivateFollow(entry));
  if (entry?.kind === nearbyRequestKind) return Boolean(captureOwnedNearbyRequest(entry));
  if (entry?.kind === podListingKind) return Boolean(captureOwnedPodListing(entry));
  if (entry?.kind === podToPlayerHandoffKind) return Boolean(captureOwnedPodToPlayerHandoff(entry));
  if (entry?.kind === podToPlayerContactKind) return Boolean(captureOwnedPodToPlayerConsent(entry));
  if (entry?.kind === podToPlayerChallengeKind) return Boolean(captureOwnedPodToPlayerChallenge(entry));
  if (entry?.kind === challengePolicyKind) return Boolean(captureOwnedChallengePolicy(entry));
  if (entry?.kind === friendlyChallengeKind) return Boolean(captureOwnedFriendlyChallenge(entry));
  if ([playerToPodContactKind, podToPodContactKind].includes(entry?.kind)) return Boolean(captureOwnedPlayerToPodContact(entry));
  if ([playerToPodHandoffKind, podToPodHandoffKind].includes(entry?.kind)) return Boolean(captureOwnedPlayerToPodHandoff(entry));
  if (entry?.kind === 'pod-report') return Boolean(captureOwnedPodReport(entry));
  if (entry?.kind === 'plan-participation') {
    const invite = Object.hasOwn(entry, 'state'), seat = Object.hasOwn(entry, 'attendance');
    const external = Object.hasOwn(entry, 'externalId'), actor = external ? 'externalId' : 'memberId';
    if (!invite && !seat || !fields(entry, ['kind', 'podId', 'planId', actor, ...(invite ? ['state', 'version', 'planRevision'] : []),
      ...(seat ? ['attendance'] : [])]) || !(external ? !invite && /^external_[a-f0-9]{64}$/.test(entry.externalId) : /^member_[A-Za-z0-9_-]{1,93}$/.test(entry.memberId))
      || invite && (!['available', 'interested', 'declined', 'withdrawn'].includes(entry.state) || !attendancePositive(entry.version)
        || !Number.isInteger(entry.planRevision) || entry.planRevision < 1 || entry.planRevision > 128)
      || seat && (!fields(entry.attendance, ['state', 'version', 'termsRevision']) || !attendanceStates.includes(entry.attendance.state)
        || !attendancePositive(entry.attendance.version) || !attendancePositive(entry.attendance.termsRevision))) return false;
    return captureGroupId({ podId: entry.podId, id: entry.planId }).kind === 'meetup';
  }
  const identity = entry?.kind === 'comment' ? ['id', 'podId', 'kind', 'parentId'] : ['id', 'podId', 'kind'];
  const optional = [...(entry?.kind === 'meetup' ? ['invitations', 'attendance'] : []), ...(entry?.kind === 'post' ? ['story'] : [])];
  if (!fields(entry, identity, ['state', 'createdAt', 'updatedAt', 'revision', 'content', ...optional])) return false;
  const { id, podId, kind, createdAt, updatedAt, revision, content, state } = entry;
  const point = kind === 'comment' ? { podId, id, parentId: entry.parentId } : { podId, id };
  if (captureGroupId(point).kind !== kind) return false;
  if (state === 'body-unobserved') return fields(entry, [...identity, 'state']);
  if (Object.hasOwn(entry, 'state') && state !== 'staged') return false;
  if (!fields(entry, [...identity, 'createdAt', 'updatedAt', 'revision', 'content'], ['state', ...optional])
    || !time(createdAt) || !time(updatedAt) || updatedAt < createdAt) return false;
  if (Object.hasOwn(entry, 'story')) capturePublicStory(entry.story);
  if (Object.hasOwn(entry, 'attendance') && (!fields(entry.attendance, ['capacity', 'logistics', 'termsRevision', 'closed'])
    || !attendanceCapacity(entry.attendance.capacity) || !attendanceLogistics(entry.attendance.logistics)
    || !attendancePositive(entry.attendance.termsRevision) || typeof entry.attendance.closed !== 'boolean')) return false;
  if (Object.hasOwn(entry, 'invitations') && (!Array.isArray(entry.invitations) || !entry.invitations.length || entry.invitations.length > 32
    || entry.invitations.some(item => !fields(item, ['memberId', 'planRevision']) || !/^member_[A-Za-z0-9_-]{1,93}$/.test(item.memberId)
      || !Number.isInteger(item.planRevision) || item.planRevision < 1 || item.planRevision > 128)
    || new Set(entry.invitations.map(item => item.memberId)).size !== entry.invitations.length)) return false;
  // Reuse the point schema for content and revision bounds without dispatching a change.
  captureGroupIdChange(point, { requestId: 'export_receipt', expectedRevision: revision, content });
  return true;
}

function publicReceipt(value, target, limit, previous) {
  if (!Array.isArray(value?.data?.entries) || value.data.entries.length > limit) throw new TypeError();
  const result = structuredClone(value);
  if (!fields(result, ['targetAccountId', 'data']) || result.targetAccountId !== target
    || !fields(result.data, ['entries', 'nextCursor'])) throw new TypeError();
  const { entries, nextCursor } = result.data;
  if (!Array.isArray(entries) || entries.length > limit
    || !Array.from(entries).every(validEntry) || new Set(entries.map(entry => entry.kind === privateFollowKind
      ? JSON.stringify([entry.kind, entry.introductionId]) : entry.kind === nearbyRequestKind
      ? JSON.stringify([entry.kind, entry.id, entry.role]) : entry.kind === podListingKind
      ? JSON.stringify([entry.kind, entry.podId]) : entry.kind === 'plan-participation'
        ? JSON.stringify([entry.kind, entry.podId, entry.planId, entry.externalId ?? entry.memberId]) : entry.id)).size !== entries.length) throw new TypeError();
  const next = cursorPosition(nextCursor, target);
  const phaseRank = phase => phase === 'follows' ? 3 : phase === 'nearby' ? 2 : phase === 'policy' ? 1 : 0;
  if (next && previous && (phaseRank(previous.phase) > phaseRank(next.phase) || previous.phase === next.phase
    && (next.bucket < previous.bucket || next.bucket === previous.bucket
      && (next.after === null || previous.after !== null && next.after <= previous.after)))) throw new TypeError();
  return result;
}

// Unmounted. The caller supplies a fresh verified subject and the normal bounded JSON reader.
export async function podGroupExportRoute({ req, url, verifySubject, readBody, service }) {
  if (url.pathname !== path) return null;
  if (url.search || req.url !== undefined && req.url !== path) return invalid();
  let representation; try { representation = wantsStoryRepresentation(req.headers); } catch { return invalid(); }
  const reports = req.headers?.['x-pod-report-representation'];
  if (reports !== undefined && reports !== '1') return invalid();
  if (req.method !== 'POST') return error(405, 'GROUP_EXPORT_HTTP_METHOD', 'Use POST to request a page of Pod content.');
  if (typeof verifySubject !== 'function' || typeof readBody !== 'function'
    || typeof service?.exportPage !== 'function') return unavailable();
  if (!jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) {
    return error(415, 'GROUP_EXPORT_HTTP_MEDIA_TYPE', 'Send the export request as JSON.');
  }
  let subject;
  try { subject = await verifySubject(req); }
  catch (cause) { return failureField(cause, 'status') === 401 ? unauthenticated() : unavailable(); }
  if (typeof subject !== 'string' || !subject.trim()) return unauthenticated();
  if (Number(req.headers['content-length']) > bodyLimit) return tooLarge();
  let body;
  try { body = await readBody(bodyLimit); }
  catch (cause) {
    const status = failureField(cause, 'status'), code = failureField(cause, 'code');
    if (status === 413 || code === 'BODY_TOO_LARGE') return tooLarge();
    return status === 400 || code === 'INVALID_JSON' ? invalid() : unavailable();
  }
  let target, limit, cursor, previous;
  try {
    if (!fields(body, ['targetAccountId'], ['limit', 'cursor'])) return invalid();
    ({ targetAccountId: target, limit = pageLimit, cursor = null } = body);
    if (!validTarget(target) || !Number.isInteger(limit) || limit < 1 || limit > pageLimit) return invalid();
    previous = cursorPosition(cursor, target);
  } catch { return invalid(); }

  let value;
  try { value = await service.exportPage(subject, target, { limit, cursor, ...(reports === '1' ? { includeReports: true } : {}) }); }
  catch (cause) { return serviceFailure(cause); }
  try {
    const saved = publicReceipt(value, target, limit, previous);
    saved.data.entries = saved.data.entries.filter(entry => reports === '1' || entry.kind !== 'pod-report').map(entry => {
      if (entry.story?.kind === 'deck-field-note' && representation < 3) {
        const { story, ...legacy } = entry; return { ...legacy, deckFieldNoteStory: story };
      }
      if (entry.story?.kind === 'personal-moment' && representation < 2) {
        const { story, ...legacy } = entry; return { ...legacy, personalMomentStory: story };
      }
      return entry;
    });
    return response(200, saved);
  }
  catch { return unavailable(); }
}
