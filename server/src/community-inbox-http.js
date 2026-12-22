import { podAudienceToken } from './pod-live-audience.js';
import { captureInboxExportRequest, validateInboxExportReceipt } from './community-inbox-owned-export-service.js';
import { createHash } from 'node:crypto';
import { memberRow } from './pod-group-http.js';
import { captureGroupComments } from './pod-group-store.js';
import { inboxNoticeId, captureInboxPreferenceChange } from './community-inbox-store.js';
import { COMMUNITY_POD_REPLIES_HEADER, captureCommunityInboxPreferences, communityUpdatesOptions } from '../../client/account-export-contract.mjs';
import { wantsStoryRepresentation, storyEntryRepresentation } from './pod-game-story.js';

const prefix = '/api/community/updates', bodyLimit = 32 * 1024;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const response = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message) => response(status, { error: { code, message } });
const invalid = () => error(400, 'INBOX_HTTP_INPUT', 'Invalid updates request.');
const unavailable = () => error(503, 'INBOX_SERVICE_UNAVAILABLE', 'Updates are unavailable. Try again later.');
const missing = () => error(404, 'INBOX_HTTP_NOT_FOUND', 'Updates are unavailable.');
function field(cause, key) { try { return cause?.[key]; } catch { return undefined; } }
const statuses = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  INBOX_SERVICE_INPUT: 400, INBOX_SERVICE_UNAVAILABLE: 503, INBOX_EXPORT_INPUT: 400, INBOX_EXPORT_UNAVAILABLE: 503,
  INBOX_INPUT: 400, INBOX_CLOSED: 409, INBOX_STORAGE: 503, INBOX_LIMIT: 409,
  INBOX_NOTICE_UNAVAILABLE: 404, COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_CONTENT_UNAVAILABLE: 404, GROUP_SERVICE_UNAVAILABLE: 503, GROUP_CONTENT_STORAGE: 503, GROUP_REGISTRY_STORAGE: 503,
};
function serviceFailure(cause, includeInvitations) {
  const code = field(cause, 'code');
  if (typeof code !== 'string' || !Object.hasOwn(statuses, code)) return unavailable();
  if (code === 'INBOX_LIMIT') return error(409, code, 'You have reached the limit for this Update setting.');
  const status = statuses[code];
  return error(status, code, status === 400 ? 'Invalid updates request.'
    : status === 409 ? 'Your account or updates changed. Reopen Updates.' : status === 403 || status === 404 ? includeInvitations ? 'That update is unavailable.' : 'That reply is unavailable.' : 'Updates are unavailable. Try again later.');
}
const exact = (value, keys) => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => { const field = Object.getOwnPropertyDescriptor(value, key); return field?.enumerable && Object.hasOwn(field, 'value'); });
function selectedReceipt(value, target, noticeId) {
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !exact(value.data, ['podId', 'parentId', 'selectedReplyId', 'root', 'parentRemoved', 'entries', 'nextCursor'])) throw new TypeError();
  const data = value.data;
  if (typeof data.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(data.podId)
    || typeof data.parentId !== 'string' || !/^post_[a-f0-9]{64}$/.test(data.parentId)
    || typeof data.selectedReplyId !== 'string' || !/^comment_[a-f0-9]{64}$/.test(data.selectedReplyId)
    || data.root?.id !== data.parentId || typeof data.parentRemoved !== 'boolean' || !Array.isArray(data.entries) || data.entries.length < 1 || data.entries.length > 5) throw new TypeError();
  if (data.parentRemoved ? !exact(data.root, ['id', 'kind', 'removed']) || data.root.kind !== 'post' || data.root.removed !== true
    : !memberRow(data.podId, data.root, true)) throw new TypeError();
  let previous; const ids = new Set();
  for (let index = 0; index < data.entries.length; index++) {
    const own = Object.getOwnPropertyDescriptor(data.entries, String(index));
    if (!own?.enumerable || !Object.hasOwn(own, 'value') || !memberRow(data.podId, own.value, true, data.parentId)) throw new TypeError();
    const row = own.value, key = `i_${String(row.createdAt).padStart(16, '0')}_${row.id}`;
    if (ids.has(row.id) || previous !== undefined && key <= previous) throw new TypeError(); ids.add(row.id); previous = key;
  }
  if (data.entries[0].id !== data.selectedReplyId) throw new TypeError();
  captureGroupComments(data.podId, data.parentId, { cursor: data.nextCursor });
  if (data.nextCursor !== null) {
    const progress = JSON.parse(Buffer.from(data.nextCursor.slice(4), 'base64url').toString('utf8')).key;
    const selectedKey = `i_${String(data.entries[0].createdAt).padStart(16, '0')}_${data.selectedReplyId}`;
    if (progress < previous || progress <= selectedKey) throw new TypeError();
  }
  const digest = text => createHash('sha256').update(text).digest('hex');
  if (noticeId !== 'notice_' + digest(JSON.stringify({ recipientKey: digest(target), kind: 'pod-reply', podId: data.podId, postId: data.parentId, replyId: data.selectedReplyId }))) throw new TypeError();
  return structuredClone(value);
}
function invitationReceipt(value, target, noticeId) {
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !exact(value.data, ['kind', 'podId', 'planId', 'planRevision', 'invitationId', 'entry', 'participation'])) throw invalid();
  const data = value.data, { entry, participation } = data;
  if (data.kind !== 'pod-invitation' || typeof data.invitationId !== 'string' || !/^inv_[a-f0-9]{64}$/.test(data.invitationId)
    || typeof data.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(data.podId)
    || !memberRow(data.podId, entry, false) || entry.kind !== 'meetup' || entry.content.status !== 'scheduled'
    || entry.isMine || entry.actions.remove || entry.id !== data.planId || entry.revision !== data.planRevision
    || !exact(participation, ['memberId', 'state', 'version']) || typeof participation.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(participation.memberId)
    || !['invited', 'interested', 'declined'].includes(participation.state) || !Number.isSafeInteger(participation.version) || participation.version < 1
    || noticeId !== inboxNoticeId(createHash('sha256').update(target).digest('hex'), data)) throw invalid();
  return structuredClone(value);
}
function friendlyChallengeReceipt(value, target, noticeId) {
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !exact(value.data, ['kind', 'podId', 'challengeId'])) throw invalid();
  const { data } = value;
  if (data.kind !== 'pod-friendly-challenge' || typeof data.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(data.podId)
    || typeof data.challengeId !== 'string' || !/^challenge_[a-f0-9]{64}$/.test(data.challengeId)
    || noticeId !== inboxNoticeId(createHash('sha256').update(target).digest('hex'), data)) throw invalid();
  return structuredClone(value);
}
function meetupAnnouncementReceipt(value, target, noticeId) {
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !exact(value.data, ['kind', 'podId', 'planId', 'entry'])) throw invalid();
  const data = value.data;
  if (data.kind !== 'pod-meetup-announcement' || typeof data.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(data.podId)
    || !memberRow(data.podId, data.entry, false) || data.entry.kind !== 'meetup' || data.entry.content.status !== 'scheduled'
    || data.entry.id !== data.planId || data.entry.isMine
    || noticeId !== inboxNoticeId(createHash('sha256').update(target).digest('hex'), data)) throw invalid();
  return structuredClone(value);
}
function mentionReceipt(value, target, noticeId, includeStory) {
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !exact(value.data, ['kind', 'podId', 'postId', 'entry'])) throw invalid();
  const { data } = value;
  if (data.kind !== 'pod-mention' || typeof data.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(data.podId)
    || !memberRow(data.podId, data.entry, true) || data.entry.kind !== 'post' || data.entry.id !== data.postId || data.entry.isMine
    || noticeId !== inboxNoticeId(createHash('sha256').update(target).digest('hex'), data)) throw invalid();
  return { targetAccountId: target, data: { ...structuredClone(data), entry: storyEntryRepresentation(data.entry, includeStory) } };
}
function readInput(body) {
  if (body === null || typeof body !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(body))) throw invalid();
  const keys = Reflect.ownKeys(body), target = Object.getOwnPropertyDescriptor(body, 'targetAccountId'), notice = Object.getOwnPropertyDescriptor(body, 'noticeId');
  if (keys.length !== 2 || keys.some(key => !['targetAccountId', 'noticeId'].includes(key))
    || !target?.enumerable || !Object.hasOwn(target, 'value') || !notice?.enumerable || !Object.hasOwn(notice, 'value')
    || typeof target.value !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(target.value)
    || typeof notice.value !== 'string' || !/^notice_[a-f0-9]{64}$/.test(notice.value)) throw invalid();
  return { target: target.value, input: { noticeId: notice.value } };
}

// Member capability denial precedes authentication, admission, body and storage.
// Privacy export/erasure use their independent routes and canonical inbox.
export async function communityInboxRoute({ req, url, enabled, verifySubject, admit, readBody, service }) {
  if (!url.pathname.startsWith(prefix + '/') && url.pathname !== prefix && !String(req.url ?? '').startsWith(prefix + '/')) return null;
  if (enabled !== true) return missing();
  const era = communityUpdatesOptions(req.headers?.['x-community-updates-representation']);
  const { includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions } = era;
  let includeStory; try { includeStory = wantsStoryRepresentation(req.headers); } catch { return invalid(); }
  if (url.search || req.url !== undefined && req.url !== url.pathname) return invalid();
  const method = url.pathname === prefix + '/list' ? 'list' : url.pathname === prefix + '/read' ? 'markRead' : url.pathname === prefix + '/open' ? 'openNotice'
    : url.pathname === prefix + '/preferences' ? 'preferences' : url.pathname === prefix + '/preferences/set' ? 'setPreferences' : url.pathname === prefix + '/read-all' ? 'markAllRead' : null;
  if (!method) return missing();
  const includePodReplies = ['preferences', 'setPreferences'].includes(method) && req.headers?.[COMMUNITY_POD_REPLIES_HEADER] === '1';
  if (req.method !== 'POST') return error(405, 'INBOX_HTTP_METHOD', 'Use POST for updates requests.');
  if ([verifySubject, admit, readBody, service?.[method]].some(value => typeof value !== 'function')) return unavailable();
  if (!jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) return error(415, 'INBOX_HTTP_MEDIA_TYPE', 'Send the updates request as JSON.');
  let subject;
  try { subject = await verifySubject(req); }
  catch (cause) { return field(cause, 'status') === 401 ? error(401, 'INBOX_HTTP_AUTH_REQUIRED', 'Sign in to view Updates.') : unavailable(); }
  if (typeof subject !== 'string' || !subject.trim()) return error(401, 'INBOX_HTTP_AUTH_REQUIRED', 'Sign in to view Updates.');
  let allowed;
  try { allowed = await admit({ req, subject, operation: ['list', 'preferences'].includes(method) ? 'history' : 'markRead' }); }
  catch { return unavailable(); }
  if (allowed === false) return error(429, 'INBOX_HTTP_RATE_LIMIT', 'Too many updates requests. Try again shortly.');
  if (allowed !== true) return unavailable();
  const tooLarge = () => error(413, 'INBOX_HTTP_BODY_TOO_LARGE', 'The updates request is too large.');
  if (Number(req.headers?.['content-length']) > bodyLimit) return tooLarge();
  let body;
  try { body = await readBody(bodyLimit); }
  catch (cause) { return field(cause, 'code') === 'BODY_TOO_LARGE' || field(cause, 'status') === 413 ? tooLarge()
    : field(cause, 'code') === 'INVALID_JSON' || field(cause, 'status') === 400 ? invalid() : unavailable(); }
  let target, input;
  try {
    if (method === 'list') {
      const captured = captureInboxExportRequest(body); target = captured.targetAccountId;
      input = Object.freeze({ limit: captured.limit, cursor: captured.cursor });
    } else if (['preferences', 'setPreferences', 'markAllRead'].includes(method)) {
      if (!exact(body, method !== 'setPreferences' ? ['targetAccountId'] : ['targetAccountId', 'change'])
        || typeof body.targetAccountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(body.targetAccountId)) throw invalid();
      target = body.targetAccountId; input = Object.freeze(method !== 'setPreferences' ? {} : captureInboxPreferenceChange(body.change));
    } else { const captured = readInput(body); target = captured.target; input = Object.freeze(captured.input); }
    if (!includeInvitations && Object.hasOwn(input, 'privateInvitations')
      || !includeAnnouncements && Object.hasOwn(input, 'meetupAnnouncements')
      || !includeFriendlyChallenges && Object.hasOwn(input, 'friendlyChallenges') || !includeMentions && Object.hasOwn(input, 'mentions')
      || !includePodReplies && input.podId && Object.hasOwn(input, 'ownPostReplies')) throw invalid();
  } catch { return invalid(); }
  let saved;
  const representation = includePodReplies ? [{ ...era, includePodReplies }] : includeInvitations ? [era] : [];
  try { saved = await service[method](subject, target, { ...input }, ...representation); }
  catch (cause) { return serviceFailure(cause, includeInvitations); }
  try {
    if (method === 'list') return response(200, validateInboxExportReceipt(saved, target, input, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions));
    if (method === 'openNotice') {
      const selected = data => {
        const result = response(200, data);
        const audience = req.headers?.['x-pod-audience'] === '1' && podAudienceToken(saved);
        if (audience) result.headers['x-pod-audience'] = audience;
        return result;
      };
      if (includeInvitations && Object.getOwnPropertyDescriptor(saved?.data ?? {}, 'kind')?.value === 'pod-invitation')
        return response(200, invitationReceipt(saved, target, input.noticeId));
      if (includeFriendlyChallenges && Object.getOwnPropertyDescriptor(saved?.data ?? {}, 'kind')?.value === 'pod-friendly-challenge')
        return response(200, friendlyChallengeReceipt(saved, target, input.noticeId));
      if (includeAnnouncements && Object.getOwnPropertyDescriptor(saved?.data ?? {}, 'kind')?.value === 'pod-meetup-announcement')
        return selected(meetupAnnouncementReceipt(saved, target, input.noticeId));
      if (includeMentions && Object.getOwnPropertyDescriptor(saved?.data ?? {}, 'kind')?.value === 'pod-mention')
        return selected(mentionReceipt(saved, target, input.noticeId, includeStory));
      const value = selectedReceipt(saved, target, input.noticeId); value.data.root = storyEntryRepresentation(value.data.root, includeStory); return selected(value); }
    if (method === 'preferences') {
      if (!exact(saved, ['targetAccountId', 'data']) || saved.targetAccountId !== target) throw invalid();
      const available = includeInvitations && Object.getOwnPropertyDescriptor(saved.data ?? {}, 'privateInvitationsAvailable')?.value === true;
      const announcementsAvailable = includeAnnouncements && Object.getOwnPropertyDescriptor(saved.data ?? {}, 'meetupAnnouncementsAvailable')?.value === true;
      const challengesAvailable = includeFriendlyChallenges && Object.getOwnPropertyDescriptor(saved.data ?? {}, 'friendlyChallengesAvailable')?.value === true;
      const mentionsAvailable = includeMentions && Object.getOwnPropertyDescriptor(saved.data ?? {}, 'mentionsAvailable')?.value === true;
      const podRepliesAvailable = includePodReplies && Object.getOwnPropertyDescriptor(saved.data ?? {}, 'podRepliesAvailable')?.value === true;
      if (!exact(saved.data, ['preferences', ...(available ? ['privateInvitationsAvailable'] : []),
        ...(announcementsAvailable ? ['meetupAnnouncementsAvailable'] : []), ...(challengesAvailable ? ['friendlyChallengesAvailable'] : []),
        ...(mentionsAvailable ? ['mentionsAvailable'] : []), ...(podRepliesAvailable ? ['podRepliesAvailable'] : [])])) throw invalid();
      return response(200, { targetAccountId: target, data: {
        preferences: captureCommunityInboxPreferences(saved.data.preferences, available, announcementsAvailable, challengesAvailable, mentionsAvailable, podRepliesAvailable),
        ...(available ? { privateInvitationsAvailable: true } : {}), ...(announcementsAvailable ? { meetupAnnouncementsAvailable: true } : {}),
        ...(challengesAvailable ? { friendlyChallengesAvailable: true } : {}), ...(mentionsAvailable ? { mentionsAvailable: true } : {}),
        ...(podRepliesAvailable ? { podRepliesAvailable: true } : {}) } });
    }
    return saved === undefined ? response(204, undefined) : unavailable();
  } catch { return unavailable(); }
}
