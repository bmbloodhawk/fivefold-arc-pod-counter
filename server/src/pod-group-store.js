import { createHash } from 'node:crypto';
import { watchPendingRead, invalidatePendingRead, beginReadInvalidation } from './pending-read.js';
import { isDeepStrictEqual } from 'node:util';
import { createPlanParticipation } from './pod-plan-participation.js';
import { createPlanAttendance } from './pod-plan-attendance.js';
import { replyDecision, replyWorkId, workRecord, replyWorkPath, closeReplyWork } from './community-reply-state.js';
import { CommunityInboxStore } from './community-inbox-store.js';
import { capturePostMention, erasePostMention, registerPostMentionWork } from './community-mention-delivery.js';
import { captureStoryIntent, storedStoryIntent, captureStoredStory, publicStory, selectedStorySource, storeStory } from './pod-game-story.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const requestKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const podKey = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const text = (value, bytes, multiline = false) => typeof value === 'string' && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= bytes && !(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value);
class GroupError extends Error {
  constructor(code, status, message) { super(message); this.code = `GROUP_CONTENT_${code}`; this.status = status; }
}
const invalid = () => new GroupError('INPUT', 400, 'Invalid group content input.');
const conflict = () => new GroupError('CONFLICT', 409, 'That group content operation conflicts with the saved revision.');
const erased = () => new GroupError('ERASED', 409, 'That group content was removed.');
const unavailable = () => new GroupError('UNAVAILABLE', 404, 'That group content is unavailable.');
const corrupt = () => new GroupError('STORAGE', 503, 'Group content could not be saved or read safely.');
const full = () => new GroupError('LIMIT', 409, 'That group content reached its revision storage limit.');
const attendanceDenied = () => new GroupError('ATTENDANCE_ACCESS', 403, 'You cannot make that attendance change.');
const io = async operation => { try { return await operation(); } catch (error) { throw error instanceof GroupError ? error : corrupt(); } };
const tombstone = () => ({ schemaVersion: 1, state: 'erased' });
const participants = createPlanParticipation({ hash, invalid, conflict, erased, corrupt, full });
const attendance = createPlanAttendance({ hash, participants, corrupt, conflict, erased, full,
  capacityFull: () => new GroupError('ATTENDANCE_FULL', 409, 'There are no seats available at that capacity.'),
  denied: attendanceDenied });
const rootId = value => typeof value === 'string' && /^(?:post|message|plan)_[a-f0-9]{64}$/.test(value);

function checkedScope(input) {
  if (!exact(input, ['podId', 'ownerId', 'createRequestId', 'kind', ...(input?.kind === 'comment' ? ['parentId'] : [])])) throw invalid();
  const { podId, ownerId, createRequestId, kind } = input;
  if (!podKey(podId) || typeof ownerId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(ownerId)
    || !requestKey(createRequestId) || !['message', 'meetup', 'post', 'comment'].includes(kind)) throw invalid();
  if (kind === 'comment' && !rootId(input.parentId)) throw invalid();
  return { podId, ownerId, createRequestId, kind, ...(kind === 'comment' ? { parentId: input.parentId } : {}) };
}
const idFor = scope => `${scope.kind === 'meetup' ? 'plan' : scope.kind}_${hash(scope)}`;
const root = podId => `pod-group-v1/${podId}`;
const locatorPath = scope => `${root(scope.podId)}/locators/${idFor(scope)}.json`;
const feedRoot = podId => `pod-feed-v1/${podId}`;
export const meetupDeckGuard = planId => 'meetup-decks/' + planId;
const bodyPath = (podId, key) => /_(?:post|comment)_/.test(key) ? `${feedRoot(podId)}/bodies/${key}.json` : `${root(podId)}/entries/${key}.json`;
const postLocatorPath = (podId, id) => `${root(podId)}/locators/${id}.json`;
const intentPath = (podId, id) => `${feedRoot(podId)}/admissions/${id}.json`;
const certificatePath = (podId, id) => `${feedRoot(podId)}/threads/${id}/parent.json`;
const indexRoot = (podId, parentId) => parentId ? `${feedRoot(podId)}/threads/${parentId}/comments` : `${feedRoot(podId)}/posts`;
function parsedKey(key) {
  const match = typeof key === 'string' && /^i_(\d{16})_((?:message|plan|post|comment)_[a-f0-9]{64})$/.exec(key);
  return match && time(Number(match[1])) ? { createdAt: Number(match[1]), id: match[2] } : null;
}
// The first locator reservation is immutable across edits, retries, and
// removal. No version on pre-policy roots means no evidence of later creation.
const validRootVersion = version => Number.isSafeInteger(version) && version > 0;
export function captureRootVersion(kind, version) {
  if (version === undefined) return {};
  if (kind === 'comment' || !validRootVersion(version)) throw invalid();
  return { rootVersion: version };
}
const validPublicAudience = value => exact(value, ['publicFromVersion', 'listingLifetime'])
  && validRootVersion(value.publicFromVersion) && validRootVersion(value.listingLifetime);
export function capturePublicAudience(value) {
  if (!validPublicAudience(value)) throw invalid();
  return { publicFromVersion: value.publicFromVersion, listingLifetime: value.listingLifetime };
}
const sameAudience = (a, b) => a?.publicFromVersion === b?.publicFromVersion && a?.listingLifetime === b?.listingLifetime;
function checkHideTarget(podId, id, receipt) {
  if (captureGroupId({ podId, id }).kind !== 'post' || typeof receipt !== 'string' || !/^[a-f0-9]{64}$/.test(receipt)) throw invalid();
}
function placement(value, expectedId) {
  const post = expectedId.startsWith('post_');
  const versioned = Object.hasOwn(value ?? {}, 'rootVersion');
  const shared = Object.hasOwn(value ?? {}, 'publicAudience');
  const hidden = Object.hasOwn(value ?? {}, 'publicHideReceipt');
  const fenced = Object.hasOwn(value ?? {}, 'publicHideFence');
  if (fenced && (!shared || !value.published || !validRootVersion(value.publicHideFence))) throw corrupt();
  if (hidden && (!shared || !value.published || typeof value.publicHideReceipt !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.publicHideReceipt))) throw corrupt();
  if (shared && (!post || !versioned || !validPublicAudience(value.publicAudience)
    || value.publicAudience.publicFromVersion > value.rootVersion)) throw corrupt();
  if (versioned && (!validRootVersion(value.rootVersion) || expectedId.startsWith('comment_') || !value.key)) throw corrupt();
  if (!exact(value, ['schemaVersion', 'state', 'key', ...(post ? ['published', 'admission'] : []), ...(versioned ? ['rootVersion'] : []), ...(shared ? ['publicAudience'] : []),
    ...(hidden ? ['publicHideReceipt'] : []), ...(fenced ? ['publicHideFence'] : [])])
    || value.schemaVersion !== (post ? 2 : 1) || !['open', 'erased'].includes(value.state)) throw corrupt();
  if (post && (typeof value.published !== 'boolean' || value.admission !== false && !value.published || value.admission !== false
    && (!exact(value.admission, ['id', 'key']) || !/^comment_[a-f0-9]{64}$/.test(value.admission.id)
      || parsedKey(value.admission.key)?.id !== value.admission.id))) throw corrupt();
  if (value.state === 'erased' && value.key === '') {
    if (post && (value.published || value.admission !== false)) throw corrupt();
  } else if (parsedKey(value.key)?.id !== expectedId) throw corrupt();
  return { schemaVersion: post ? 2 : 1, state: value.state, key: value.key, ...(versioned ? { rootVersion: value.rootVersion } : {}),
    ...(shared ? { publicAudience: capturePublicAudience(value.publicAudience) } : {}),
    ...(hidden ? { publicHideReceipt: value.publicHideReceipt } : {}),
    ...(fenced ? { publicHideFence: value.publicHideFence } : {}),
    ...(post ? { published: value.published, admission: value.admission && { ...value.admission } } : {}) };
}
function admission(value, parentId, parentKey, id, key) {
  if (!exact(value, ['schemaVersion', 'state', 'parentId', 'parentKey', 'id', 'key']) || value.schemaVersion !== 1
    || !['pending', 'admitted'].includes(value.state) || value.parentId !== parentId || value.parentKey !== parentKey
    || value.id !== id || value.key !== key || parsedKey(parentKey)?.id !== parentId || parsedKey(key)?.id !== id) throw corrupt();
  return { schemaVersion: 1, state: value.state, parentId, parentKey, id, key };
}
function parentCertificate(raw, parentId, expectedKey) {
  const removal = raw?.published === true;
  if (!exact(raw, ['schemaVersion', 'id', 'key', removal ? 'published' : 'admittedChildId']) || raw.schemaVersion !== 1 || raw.id !== parentId
    || parsedKey(raw.key)?.id !== parentId || expectedKey !== undefined && raw.key !== expectedKey
    || !removal && !/^comment_[a-f0-9]{64}$/.test(raw.admittedChildId)) throw corrupt();
  return { ...raw };
}
function content(kind, input) {
  if (['message', 'post', 'comment'].includes(kind)) {
    if (!exact(input, ['text'])) throw invalid();
    const { text: body } = input;
    if (!text(body, 8192, true)) throw invalid();
    return { text: body };
  }
  if (!exact(input, ['title', 'startsAt', 'timeZone', 'place', 'status'])) throw invalid();
  const { title, startsAt, timeZone, place, status } = input;
  if (!text(title, 160) || !time(startsAt) || !text(timeZone, 100) || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(timeZone) || !exact(place, ['kind', 'label'])
    || !['public-venue', 'private-area', 'remote'].includes(place.kind) || !text(place.label, 320)
    || !['scheduled', 'cancelled'].includes(status)) throw invalid();
  try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw invalid(); }
  return { title, startsAt, timeZone, place: { kind: place.kind, label: place.label }, status };
}
function announcementWork(value) {
  if (!exact(value, ['publishedAt', 'complete', ...(Object.hasOwn(value ?? {}, 'after') ? ['after'] : [])])
    || !time(value.publishedAt) || typeof value.complete !== 'boolean'
    || Object.hasOwn(value, 'after') && (value.complete || typeof value.after !== 'string' || !/^[a-f0-9]{64}$/.test(value.after))) throw corrupt();
  return { ...value };
}
function record(raw, podId, key) {
  if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'erased') return tombstone();
  if (exact(raw, ['schemaVersion', 'state', 'mentionCleanup']) && raw.schemaVersion === 1 && raw.state === 'erased'
    && parsedKey(key)?.id.startsWith('post_') && typeof raw.mentionCleanup === 'string' && /^[a-f0-9]{64}$/.test(raw.mentionCleanup)) {
    return { ...tombstone(), mentionCleanup: raw.mentionCleanup };
  }
  const meetupFields = raw?.kind === 'meetup' ? ['participation', 'attendance', 'attendanceHost', 'meetupAnnouncement'].filter(field => Object.hasOwn(raw, field)) : [];
  const hasMention = Object.hasOwn(raw ?? {}, 'mention');
  const fields = ['schemaVersion', 'state', 'id', 'ownerId', 'createRequestId', 'kind', 'createdAt', 'updatedAt', 'revision', 'lastRequestId', 'requests', 'content', 'bodyDigest', ...(raw?.kind === 'comment' ? ['parentId'] : []), ...meetupFields, ...(Object.hasOwn(raw ?? {}, 'replyDelivery') ? ['replyDelivery'] : []), ...(Object.hasOwn(raw ?? {}, 'story') ? ['story'] : []), ...(hasMention ? ['mention'] : [])];
  if (!exact(raw, fields) || raw.schemaVersion !== 1 || !['staged', 'published'].includes(raw.state)) throw corrupt();
  try {
    const scope = checkedScope({ podId, ownerId: raw.ownerId, createRequestId: raw.createRequestId, kind: raw.kind, ...(raw.kind === 'comment' ? { parentId: raw.parentId } : {}) });
    const ordered = parsedKey(key);
    if (!ordered || raw.id !== idFor(scope) || ordered.id !== raw.id || ordered.createdAt !== raw.createdAt
      || !time(raw.updatedAt) || raw.updatedAt < raw.createdAt || !Number.isInteger(raw.revision) || raw.revision < 1 || raw.revision > 128
      || !requestKey(raw.lastRequestId) || !plain(raw.requests) || Object.keys(raw.requests).length !== raw.revision
      || Object.entries(raw.requests).some(([request, present]) => !request.startsWith('r_') || !requestKey(request.slice(2)) || present !== true)
      || raw.requests[`r_${scope.createRequestId}`] !== true || raw.requests[`r_${raw.lastRequestId}`] !== true) throw corrupt();
    const canonical = { schemaVersion: 1, state: raw.state, id: raw.id, ownerId: scope.ownerId,
      createRequestId: scope.createRequestId, kind: scope.kind, ...(scope.kind === 'comment' ? { parentId: scope.parentId } : {}), createdAt: raw.createdAt, updatedAt: raw.updatedAt,
      revision: raw.revision, lastRequestId: raw.lastRequestId,
      requests: Object.fromEntries(Object.keys(raw.requests).sort().map(request => [request, true])), content: content(scope.kind, raw.content),
      ...(Object.hasOwn(raw, 'story') ? { story: captureStoredStory(raw.story) } : {}),
      ...(Object.hasOwn(raw, 'attendanceHost') ? { attendanceHost: attendance.captureHost(raw.attendanceHost) } : {}),
      ...(hasMention ? { mention: capturePostMention(raw.mention) } : {}) };
    if (canonical.story && scope.kind !== 'post') throw corrupt();
    if (hasMention && (scope.kind !== 'post' || canonical.story)) throw corrupt();
    if (raw.bodyDigest !== bodyDigest(canonical, podId)) throw corrupt();
    if ((Object.hasOwn(raw, 'participation') || Object.hasOwn(raw, 'attendance')) && raw.state !== 'published') throw corrupt();
    const delivery = replyDecision(raw.replyDelivery);
    if (delivery !== undefined && (scope.kind !== 'comment' || !scope.parentId.startsWith('post_') || delivery.workId && delivery.workId !== replyWorkId({ podId, replyId: raw.id })
      || delivery.decision === 'preparing' && raw.state !== 'staged' || delivery.decision === 'owed' && raw.state !== 'published')) throw corrupt();
    const hasAnnouncement = Object.hasOwn(raw, 'meetupAnnouncement');
    if (hasAnnouncement && (raw.state !== 'published' || raw.meetupAnnouncement.publishedAt < raw.createdAt)) throw corrupt();
    return { ...canonical, bodyDigest: raw.bodyDigest,
      ...(hasAnnouncement ? { meetupAnnouncement: announcementWork(raw.meetupAnnouncement) } : {}),
      ...(Object.hasOwn(raw, 'participation') ? { participation: participants.map(raw.participation) } : {}),
      ...(Object.hasOwn(raw, 'attendance') ? { attendance: attendance.read(raw.attendance) } : {}),
      ...(delivery === undefined ? {} : { replyDelivery: delivery }) };
  } catch { throw corrupt(); }
}
function bodyDigest(value, podId) {
  const { state, bodyDigest: ignored, participation: privateMetadata, attendance: attendanceMetadata, replyDelivery: deliveryMetadata, meetupAnnouncement: announcementMetadata, ...body } = value;
  return hash({ podId, ...body, requests: Object.fromEntries(Object.keys(body.requests).sort().map(key => [key, true])) });
}
const sealed = (value, podId) => ({ ...value, bodyDigest: bodyDigest(value, podId) });
const view = value => ({ id: value.id, kind: value.kind, ownerId: value.ownerId, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), createdAt: value.createdAt,
  updatedAt: value.updatedAt, revision: value.revision, content: structuredClone(value.content), ...(value.story ? { story: publicStory(value.story) } : {}) });
const sameContent = (left, right) => JSON.stringify(left) === JSON.stringify(right);
export const captureGroupText = value => content('message', { text: value }).text;
export const captureGroupScope = input => checkedScope(input);
export const groupIdForScope = input => idFor(checkedScope(input));
export function captureGroupStage(input, body) {
  const scope = checkedScope(input);
  return { scope, content: content(scope.kind, body) };
}
export function captureGroupPublication(input, revision) {
  const scope = checkedScope(input);
  if (!Number.isInteger(revision) || revision < 1 || revision > 128) throw invalid();
  return { scope, revision };
}
export function captureGroupId(input) {
  if (!exact(input, ['podId', 'id', ...(input?.id?.startsWith?.('comment_') ? ['parentId'] : [])])) throw invalid();
  const { podId, id } = input;
  if (!podKey(podId) || typeof id !== 'string' || !/^(?:message|plan|post|comment)_[a-f0-9]{64}$/.test(id)) throw invalid();
  const prefix = id.slice(0, id.indexOf('_')), kind = prefix === 'plan' ? 'meetup' : prefix;
  if (kind === 'comment' && !rootId(input.parentId)) throw invalid();
  return { podId, id, kind, ...(kind === 'comment' ? { parentId: input.parentId } : {}) };
}
export function captureGroupIdChange(input, change, cancel = false) {
  const value = captureGroupId(input);
  if (typeof cancel !== 'boolean' || cancel && value.kind !== 'meetup'
    || !exact(change, cancel ? ['requestId', 'expectedRevision'] : ['requestId', 'expectedRevision', 'content'])) throw invalid();
  const { requestId, expectedRevision } = change;
  if (!requestKey(requestId) || !Number.isInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 128) throw invalid();
  return { ...value, change: { requestId, expectedRevision, ...(cancel ? {} : { content: content(value.kind, change.content) }) } };
}
export function captureGroupChange(input, change, original) {
  const scope = checkedScope(input);
  if (!exact(change, ['requestId', 'expectedRevision', 'content'])) throw invalid();
  const { requestId: id, expectedRevision, content: body } = change;
  if (!requestKey(id) || !Number.isInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 128) throw invalid();
  const captured = { scope, change: { requestId: id, expectedRevision, content: content(scope.kind, body) } };
  if (original !== undefined) {
    if (!exact(original, ['id', 'key']) || original.id !== idFor(scope) || parsedKey(original.key)?.id !== original.id) throw invalid();
    captured.placement = { id: original.id, key: original.key };
  }
  return captured;
}
// Individual controls always carry their original placement; unlike raw
// revision compatibility, omitted evidence must never select another path.
export function captureGroupRemoval(input, original) {
  const scope = checkedScope(input);
  if (!exact(original, ['id', 'key']) || original.id !== idFor(scope)
    || parsedKey(original.key)?.id !== original.id) throw invalid();
  return { scope, placement: { id: original.id, key: original.key } };
}
function pageOptions(podId, input) {
  if (!podKey(podId) || !plain(input) || Object.keys(input).some(key => !['limit', 'cursor', 'direction'].includes(key))) throw invalid();
  const { limit = 20, cursor = null, direction = 'asc' } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !['asc', 'desc'].includes(direction)) throw invalid();
  let key = null;
  if (cursor !== null) {
    if (typeof cursor !== 'string' || cursor.length > 512 || !/^pg1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
    let value;
    try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
    if (!exact(value, ['podId', 'direction', 'key']) || value.podId !== podId || value.direction !== direction
      || !parsedKey(value.key) || !/^(?:message|plan)_/.test(parsedKey(value.key).id) || encodeCursor(podId, direction, value.key) !== cursor) throw invalid();
    key = value.key;
  }
  return { limit, cursor: key, direction };
}
const encodeCursor = (podId, direction, key) => 'pg1.' + Buffer.from(JSON.stringify({ podId, direction, key })).toString('base64url');
export function captureGroupHistory(podId, input = {}) {
  if (!plain(input)) throw invalid();
  const captured = { ...input }, options = pageOptions(podId, captured);
  return { limit: options.limit, cursor: captured.cursor ?? null, direction: options.direction };
}

function feedPage(podId, parentId, input = {}) {
  if (!podKey(podId) || parentId !== null && !rootId(parentId)
    || !plain(input) || Object.keys(input).some(key => !['limit', 'cursor'].includes(key))) throw invalid();
  const { limit = 20, cursor = null } = input, direction = parentId ? 'asc' : 'desc', prefix = parentId ? 'pc1.' : 'pf1.';
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
  let key = null;
  if (cursor !== null) {
    if (typeof cursor !== 'string' || cursor.length > 512 || !cursor.startsWith(prefix) || !/^[A-Za-z0-9_-]+$/.test(cursor.slice(4))) throw invalid();
    let value; try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
    if (!exact(value, ['podId', ...(parentId ? ['parentId'] : []), 'direction', 'key']) || value.podId !== podId
      || parentId && value.parentId !== parentId || value.direction !== direction || !parsedKey(value.key)
      || !parsedKey(value.key).id.startsWith(parentId ? 'comment_' : 'post_')
      || feedCursor(podId, parentId, value.key) !== cursor) throw invalid();
    key = value.key;
  }
  return { limit, cursor: key, direction };
}
const feedCursor = (podId, parentId, key) => (parentId ? 'pc1.' : 'pf1.') + Buffer.from(JSON.stringify({ podId,
  ...(parentId ? { parentId } : {}), direction: parentId ? 'asc' : 'desc', key })).toString('base64url');
export function captureGroupFeed(podId, input = {}) { const value = feedPage(podId, null, input); return { limit: value.limit, cursor: input.cursor ?? null }; }
export function captureGroupComments(podId, parentId, input = {}) { const value = feedPage(podId, parentId, input); return { limit: value.limit, cursor: input.cursor ?? null }; }

function discussionPage(podId, input = {}) {
  if (!podKey(podId) || !plain(input) || Object.keys(input).some(key => !['limit', 'cursor'].includes(key))) throw invalid();
  const { limit = 20, cursor = null } = input; let key = null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
  if (cursor !== null) {
    if (typeof cursor !== 'string' || cursor.length > 512 || !/^pd1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
    let value; try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
    if (!exact(value, ['podId', 'direction', 'key']) || value.podId !== podId || value.direction !== 'desc'
      || !parsedKey(value.key) || !rootId(parsedKey(value.key).id) || discussionCursor(podId, value.key) !== cursor) throw invalid();
    key = value.key;
  }
  return { limit, cursor: key, direction: 'desc' };
}
const discussionCursor = (podId, key) => 'pd1.' + Buffer.from(JSON.stringify({ podId, direction: 'desc', key })).toString('base64url');
export function captureGroupDiscussions(podId, input = {}) { const value = discussionPage(podId, input); return { limit: value.limit, cursor: input.cursor ?? null }; }
export function assertFollowingDiscussionCursor(podId, previous, next) {
  const before = discussionPage(podId, { cursor: previous }).cursor;
  const after = discussionPage(podId, { cursor: next }).cursor;
  if (!before || next === undefined || after !== null && after >= before) throw invalid();
}

// A stripped page can end after its last visible row. Its canonical
// boundary must still advance and contain every returned root in order.
export function assertDiscussionPageRange(podId, previous, next, entries) {
  let upper = discussionPage(podId, { cursor: previous }).cursor;
  const lower = discussionPage(podId, { cursor: next }).cursor;
  if (next === undefined || upper && lower && lower >= upper) throw invalid();
  for (const { createdAt, id } of entries) {
    const key = `i_${String(createdAt).padStart(16, '0')}_${id}`;
    if (!parsedKey(key) || upper && key >= upper || lower && key < lower) throw invalid();
    upper = key;
  }
}

// Trusted internal persistence only. Account/membership admission, whole-scope
// closure/discovery, lifecycle/export and caller response filtering are separate.
export class PodGroupStore {
  async checkDiscussionPage(keys, check) {
    // A second concurrent removal fails closed instead of making an
    // unbounded number of storage requests. Always release the watch.
    for (let attempt = 0; attempt < 2; attempt++) {
      const finish = watchPendingRead(this.store, keys);
      let page, changed;
      try { page = await check(attempt); }
      finally { changed = finish(); }
      if (!changed || page.every(row => row.removed)) return page;
    }
    throw corrupt();
  }
  #removalReceipts = new WeakMap();
  constructor({ store, now = Date.now } = {}) {
    if (typeof store?.read !== 'function' || typeof store?.update !== 'function' || typeof store?.page !== 'function' || typeof now !== 'function') {
      throw new TypeError('Group content requires conditional read/update, bounded key pages and a clock.');
    }
    this.store = store; this.now = now;
  }
  async #change(path, change, check, beforeWrite) {
    let expected;
    const raw = await io(() => this.store.update(path, current => {
      const next = change(current);
      // Freeze the exact final CAS candidate, including no-op retries. A shaped
      // but different ACK must not redirect creation or discard an erase witness.
      expected = JSON.stringify(check(next));
      return next;
    }, beforeWrite ? { beforeWrite } : undefined));
    const saved = check(raw);
    if (expected === undefined || JSON.stringify(saved) !== expected) throw corrupt();
    return saved;
  }
  // Never signal a private request or a pending request withdrawal. Only
  // changes to the plan, settings or already reserved seats affect the table.
  async #changePlan(planId, path, change, check, beforeWrite) {
    if (!planId) return this.#change(path, change, check, beforeWrite);
    const reserved = row => Object.fromEntries(Object.entries(row?.attendance?.slots ?? {})
      .filter(([, slot]) => ['confirmed', 'held'].includes(slot.state)));
    let finish;
    try {
      return await this.#change(path, current => {
        const next = change(current);
        if (next !== current && (next.revision !== current.revision
          || !isDeepStrictEqual(next.attendance?.settings, current.attendance?.settings)
          || !isDeepStrictEqual(reserved(next), reserved(current)))) finish ??= beginReadInvalidation(this.store, meetupDeckGuard(planId));
        return next;
      }, check, beforeWrite);
    } finally { finish?.(); }
  }
  async #open(scope) {
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) throw unavailable();
    const found = placement(raw, idFor(scope));
    if (found.state === 'erased') throw erased();
    return found;
  }
  async #stillOpen(scope, key) {
    const current = await this.#open(scope);
    if (current.key !== key) throw corrupt();
    return current;
  }
  async #index(scope, key) {
    const id = idFor(scope), path = `${indexRoot(scope.podId, scope.parentId)}/${key}.json`;
    await this.#change(path, current => current ?? { schemaVersion: 1, id }, value => {
      if (!exact(value, ['schemaVersion', 'id']) || value.schemaVersion !== 1 || value.id !== id) throw corrupt();
      return { schemaVersion: 1, id };
    });
  }
  async #settleAdmission(podId, parentId, parent) {
    const slot = parent.admission;
    if (!slot) return;
    // The winning parent CAS is durable admission evidence. Persist its exact
    // per-child receipt before releasing this one bounded slot, even if erased.
    await this.#change(intentPath(podId, slot.id), current => {
      const row = admission(current, parentId, parent.key, slot.id, slot.key);
      return row.state === 'admitted' ? current : { ...row, state: 'admitted' };
    }, value => admission(value, parentId, parent.key, slot.id, slot.key));
    await this.#change(postLocatorPath(podId, parentId), current => {
      const row = placement(current, parentId);
      if (row.key !== parent.key) throw corrupt();
      if (row.admission?.id === slot.id) {
        if (row.admission.key !== slot.key) throw corrupt();
        return { ...row, admission: false };
      }
      return current;
    }, value => placement(value, parentId));
  }
  async assertCommentStage(input, authorizeParent) {
    const scope = checkedScope(input);
    if (scope.kind !== 'comment' || authorizeParent !== undefined && typeof authorizeParent !== 'function') throw invalid();
    if (!scope.parentId.startsWith('post_')) return this.#assertLegacyCommentStage(scope, authorizeParent);
    const id = idFor(scope), rawReceipt = await io(() => this.store.read(intentPath(scope.podId, id)));
    const receipt = rawReceipt === null ? null : admission(rawReceipt, scope.parentId, rawReceipt?.parentKey, id, rawReceipt?.key);
    const rawParent = await io(() => this.store.read(postLocatorPath(scope.podId, scope.parentId)));
    const parent = rawParent === null ? null : placement(rawParent, scope.parentId);
    if (receipt && (receipt.state === 'admitted' || parent?.admission?.id === id)) {
      if (parent?.admission?.id === id && (parent.key !== receipt.parentKey || parent.admission.key !== receipt.key)) throw corrupt();
      const rawChild = await io(() => this.store.read(locatorPath(scope)));
      if (rawChild === null) throw corrupt();
      const child = placement(rawChild, id);
      if (child.state === 'erased') throw erased();
      if (child.key !== receipt.key) throw corrupt();
      return { admitted: true };
    }
    if (!parent || !parent.published) throw unavailable();
    if (parent.state !== 'open') throw erased();
    if (authorizeParent) await authorizeParent();
    const afterRaw = await io(() => this.store.read(postLocatorPath(scope.podId, scope.parentId)));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, scope.parentId);
    if (after.key !== parent.key) throw corrupt();
    if (after.state !== 'open') throw erased();
    if (!after.published) throw corrupt();
    return { admitted: false };
  }
  async #assertCommentAdmission(scope, key) {
    const id = idFor(scope), raw = await io(() => this.store.read(intentPath(scope.podId, id)));
    const row = admission(raw, scope.parentId, raw?.parentKey, id, key);
    if (row.state !== 'admitted') throw corrupt();
  }
  async #admitComment(scope, key, revision, authorizeParent) {
    if (!scope.parentId.startsWith('post_')) return this.#admitLegacyComment(scope, key, revision, authorizeParent);
    const id = idFor(scope), path = postLocatorPath(scope.podId, scope.parentId), receiptPath = intentPath(scope.podId, id);
    const rawReceipt = await io(() => this.store.read(receiptPath));
    let receipt = rawReceipt === null ? null : admission(rawReceipt, scope.parentId, rawReceipt?.parentKey, id, key);
    if (receipt?.state === 'admitted') return;
    const body = await io(() => this.store.read(bodyPath(scope.podId, key)));
    if (body === null) throw unavailable();
    const child = record(body, scope.podId, key);
    if (child.state === 'erased') throw erased();
    if (child.revision !== revision || child.id !== id || child.parentId !== scope.parentId) throw conflict();
    for (let attempt = 0; attempt < 4; attempt++) {
      const raw = await io(() => this.store.read(path));
      if (raw === null) throw unavailable();
      let parent = placement(raw, scope.parentId);
      if (receipt && receipt.parentKey !== parent.key) throw corrupt();
      if (parent.admission?.id === id) {
        if (parent.admission.key !== key || !receipt) throw corrupt();
        await this.#settleAdmission(scope.podId, scope.parentId, parent); return;
      }
      if (parent.admission) { await this.#settleAdmission(scope.podId, scope.parentId, parent); continue; }
      if (parent.state !== 'open' || !parent.published) {
        // Another helper may have committed and cleared our admission while
        // these observations awaited. Recheck its durable receipt before denial.
        if (receipt) {
          const latest = await io(() => this.store.read(receiptPath));
          if (admission(latest, scope.parentId, receipt.parentKey, id, key).state === 'admitted') return;
        }
        throw parent.state === 'erased' && parent.published ? erased() : unavailable();
      }
      if (!receipt) receipt = await this.#change(receiptPath, current => current ?? {
        schemaVersion: 1, state: 'pending', parentId: scope.parentId, parentKey: parent.key, id, key,
      }, value => admission(value, scope.parentId, parent.key, id, key));
      if (receipt.state === 'admitted') return;
      if (authorizeParent) await authorizeParent();
      parent = await this.#change(path, current => {
        const row = placement(current, scope.parentId);
        if (row.key !== receipt.parentKey) throw corrupt();
        if (row.admission) return current;
        if (row.state !== 'open' || !row.published) throw row.state === 'erased' && row.published ? erased() : unavailable();
        return { ...row, admission: { id, key } };
      }, value => placement(value, scope.parentId));
      if (parent.admission?.id === id) { await this.#settleAdmission(scope.podId, scope.parentId, parent); return; }
      if (parent.admission) await this.#settleAdmission(scope.podId, scope.parentId, parent);
    }
    throw conflict();
  }
  async #legacyCertificate(podId, parentId, expectedKey) {
    const raw = await io(() => this.store.read(certificatePath(podId, parentId)));
    if (raw === null) return null;
    parentCertificate(raw, parentId, expectedKey);
    if (raw.published === true) return raw;
    const proof = await io(() => this.store.read(intentPath(podId, raw.admittedChildId)));
    if (admission(proof, parentId, raw.key, raw.admittedChildId, proof?.key).state !== 'admitted') throw corrupt();
    return raw;
  }
  async #certifyLegacyParent(scope, receipt) {
    const id = idFor(scope);
    await this.#change(certificatePath(scope.podId, scope.parentId), current => current ?? {
      schemaVersion: 1, id: scope.parentId, key: receipt.parentKey, admittedChildId: id,
    }, raw => parentCertificate(raw, scope.parentId, receipt.parentKey));
    await this.#legacyCertificate(scope.podId, scope.parentId, receipt.parentKey);
  }
  async #assertLegacyCommentStage(scope, authorizeParent) {
    const id = idFor(scope), raw = await io(() => this.store.read(intentPath(scope.podId, id)));
    if (raw !== null) {
      const receipt = admission(raw, scope.parentId, raw?.parentKey, id, raw?.key);
      if (receipt.state === 'admitted') {
        const child = await this.#open(scope); if (child.key !== receipt.key) throw corrupt();
        await this.#certifyLegacyParent(scope, receipt); return { admitted: true };
      }
    }
    const parent = await this.#resolvePublished(scope.podId, scope.parentId);
    if (!parent) throw unavailable();
    if (authorizeParent) await authorizeParent();
    await this.#stillOpen(parent.scope, parent.placement.key);
    return { admitted: false };
  }
  async #admitLegacyComment(scope, key, revision, authorizeParent) {
    const id = idFor(scope), path = intentPath(scope.podId, id), raw = await io(() => this.store.read(path));
    let receipt = raw === null ? null : admission(raw, scope.parentId, raw?.parentKey, id, key);
    if (receipt?.state === 'admitted') { await this.#certifyLegacyParent(scope, receipt); return; }
    const body = await io(() => this.store.read(bodyPath(scope.podId, key)));
    if (body === null) throw unavailable();
    const child = record(body, scope.podId, key);
    if (child.state === 'erased') throw erased();
    if (child.revision !== revision || child.id !== id || child.parentId !== scope.parentId) throw conflict();
    const parent = await this.#resolvePublished(scope.podId, scope.parentId);
    if (!parent) throw unavailable();
    if (receipt && receipt.parentKey !== parent.placement.key) throw corrupt();
    receipt = await this.#change(path, current => current ?? {
      schemaVersion: 1, state: 'pending', parentId: scope.parentId, parentKey: parent.placement.key, id, key,
    }, value => admission(value, scope.parentId, parent.placement.key, id, key));
    if (receipt.state !== 'admitted') {
      if (authorizeParent) await authorizeParent();
      // A fresh object forces the native adapter's If-Match PUT even though
      // these exact legacy locator bytes are unchanged. Erasure shares this CAS.
      await this.#change(postLocatorPath(scope.podId, scope.parentId), current => {
        if (current === null) throw unavailable();
        const found = placement(current, scope.parentId);
        if (found.key !== receipt.parentKey) throw corrupt();
        if (found.state !== 'open') throw erased();
        return structuredClone(current);
      }, value => placement(value, scope.parentId));
      receipt = await this.#change(path, current => {
        const found = admission(current, scope.parentId, receipt.parentKey, id, key);
        return found.state === 'admitted' ? current : { ...found, state: 'admitted' };
      }, value => admission(value, scope.parentId, receipt.parentKey, id, key));
    }
    await this.#certifyLegacyParent(scope, receipt);
  }
  async observePost(podId, id, expectedKey) {
    return this.#observePost(podId, id, expectedKey);
  }
  // The preliminary result cannot release content. The registry always
  // confirms a surviving row after its registration checks.
  async observeDiscussionCandidate(podId, id, expectedKey, phase) {
    if (phase !== 'preliminary' && phase !== 'final') throw invalid();
    return this.#observePost(podId, id, expectedKey, phase);
  }
  async #observePost(podId, id, expectedKey, discussionPhase) {
    const captured = captureGroupId({ podId, id });
    if (!['post', 'message', 'meetup'].includes(captured.kind)) throw invalid();
    // A captured Discussion key already pins the publication check. Settle
    // both reads before interpreting the locator, including on failure.
    const locating = io(() => this.store.read(postLocatorPath(podId, id)));
    const earlyProof = discussionPhase === 'final' && captured.kind !== 'post' && parsedKey(expectedKey)?.id === id
      ? this.#legacyCertificate(podId, id, expectedKey) : null;
    if (earlyProof) await Promise.allSettled([locating, earlyProof]);
    const raw = await locating;
    if (raw === null) return null;
    const row = placement(raw, id);
    if (expectedKey !== undefined && row.key && row.key !== expectedKey) throw corrupt();
    if (captured.kind !== 'post') {
      const readState = () => io(() => this.store.read(bodyPath(podId, row.key).slice(0, -5) + '/state.json'));
      const publication = earlyProof ?? this.#legacyCertificate(podId, id, row.key || expectedKey);
      // Moderation can remove the body before closing the locator. On the
      // final observation read its state only after publication is settled.
      let status;
      if (row.state === 'open') status = discussionPhase === 'preliminary' ? readState() : publication.then(readState);
      const [proof, stateRead] = await Promise.allSettled([publication, status]);
      if (proof.status === 'rejected') throw proof.reason;
      const certificate = proof.value;
      if (certificate && (!row.key || row.key !== certificate.key)) throw corrupt();
      const removed = async () => {
        // The first reply or an explicit removal can certify the thread
        // while the locator is in flight. Erasure alone proves nothing.
        if (certificate) return { removed: true };
        if (!earlyProof || !await this.#legacyCertificate(podId, id, expectedKey)) return null;
        if (!row.key) throw corrupt();
        return { removed: true };
      };
      if (row.state === 'erased') return removed();
      if (stateRead.status === 'rejected') throw stateRead.reason;
      const state = stateRead.value;
      if (!['published', 'staged', 'erased'].includes(state) && state !== null) throw corrupt();
      const afterRaw = await io(() => this.store.read(postLocatorPath(podId, id)));
      if (afterRaw === null) throw corrupt();
      const after = placement(afterRaw, id); if (after.key !== row.key) throw corrupt();
      if (discussionPhase === 'final' && state === 'erased' && after.state === 'open') throw unavailable();
      return after.state === 'erased' ? removed() : state === 'published' ? { removed: false } : null;
    }
    return row.published ? { removed: row.state === 'erased' } : null;
  }
  static readMemberFeedPage(point, podId, input) {
    return point.#feedCandidates(podId, null, input, true);
  }
  async publicPodTextHidden(podId, id, receipt) {
    checkHideTarget(podId, id, receipt);
    const raw = await io(() => this.store.read(postLocatorPath(podId, id)));
    return raw !== null && placement(raw, id).publicHideReceipt === receipt;
  }
  async publicPodTextRetired(podId, id, receipt, currentAudience) {
    checkHideTarget(podId, id, receipt);
    const audience = capturePublicAudience(currentAudience);
    const raw = await io(() => this.store.read(postLocatorPath(podId, id)));
    if (raw === null) return true;
    const found = placement(raw, id);
    if (found.publicHideReceipt) return found.publicHideReceipt !== receipt;
    if (found.state === 'erased' || !sameAudience(found.publicAudience, audience)) return true;
    // Do not interpret temporary loss of access or an incomplete write
    // as retirement. Only a tombstone or later revision is conclusive.
    const body = await io(() => this.store.read(bodyPath(podId, found.key)));
    const saved = record(body, podId, found.key);
    return saved.state === 'erased' || saved.revision > 1;
  }
  // Change the locator version before declining a stale reservation. Any
  // pending conditional write must then recheck the report and its source.
  async fencePublicPodText(podId, id, receipt) {
    checkHideTarget(podId, id, receipt);
    await this.#change(postLocatorPath(podId, id), raw => {
      if (raw === null) return raw;
      const found = placement(raw, id);
      if (found.publicHideReceipt === receipt) throw conflict();
      if (found.publicHideReceipt || found.state === 'erased' || !found.publicAudience || !found.published) return raw;
      return { ...found, publicHideFence: (found.publicHideFence ?? 0) + 1 };
    }, raw => raw === null ? null : placement(raw, id));
    return true;
  }
  async hidePublicPodText(podId, id, audience, receipt, confirm) {
    checkHideTarget(podId, id, receipt);
    audience = capturePublicAudience(audience);
    if (typeof confirm !== 'function') throw invalid();
    // Keep the opaque receipt on erasure for lost-ack recovery. Never copy
    // the report ID, moderator, or a second copy of the text into this row.
    let rejected;
    try {
      await this.#change(postLocatorPath(podId, id), raw => {
        if (!raw) throw unavailable();
        const found = placement(raw, id);
        if (!sameAudience(found.publicAudience, audience)) throw unavailable();
        if (found.publicHideReceipt === receipt) return raw;
        if (found.state !== 'open' || !found.published || found.publicHideReceipt) throw unavailable();
        return { ...found, publicHideReceipt: receipt };
      }, raw => placement(raw, id), async () => {
        try { if (await confirm() === false) throw unavailable(); }
        catch (error) { rejected = error; throw error; }
      });
      return true;
    } catch (error) {
      throw rejected ?? error;
    }
  }
  async publicPostCandidates(podId, publicAudience) {
    return this.#feedCandidates(podId, null, { limit: 8 }, false, capturePublicAudience(publicAudience));
  }
  async #feedCandidates(podId, parentId, input, memberFeed = false, audience) {
    const options = feedPage(podId, parentId, input);
    if (parentId && !await this.observePost(podId, parentId)) throw unavailable();
    const page = await io(() => this.store.page(`${indexRoot(podId, parentId)}.json`, options));
    if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > options.limit
      || page.nextCursor !== null && (!parsedKey(page.nextCursor) || !parsedKey(page.nextCursor).id.startsWith(parentId ? 'comment_' : 'post_')
        || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
    const nextCursor = page.nextCursor === null ? null : feedCursor(podId, parentId, page.nextCursor);
    const rows = memberFeed ? structuredClone(page.items) : page.items;
    const observe = (id, key) => memberFeed ? this.#observePost(podId, id, key) : this.observePost(podId, id);
    let previous = options.cursor;
    const candidates = [];
    for (const item of rows) {
      const ordered = parsedKey(item?.key);
      if (!exact(item, ['key', 'value']) || !ordered || !ordered.id.startsWith(parentId ? 'comment_' : 'post_')
        || !exact(item.value, ['schemaVersion', 'id']) || item.value.schemaVersion !== 1 || item.value.id !== ordered.id
        || previous !== null && (options.direction === 'asc' ? item.key <= previous : item.key >= previous)) throw corrupt();
      previous = item.key;
      if (audience) {
        const found = await this.#resolvePublished(podId, ordered.id, undefined, { audience });
        if (found && found.placement.key !== item.key) throw corrupt();
        if (found) candidates.push(found);
        continue;
      }
      const status = parentId ? null : await observe(ordered.id, item.key);
      if (!parentId && !status) continue;
      if (status?.removed) { candidates.push({ id: ordered.id, kind: 'post', removed: true }); continue; }
      const found = memberFeed ? await this.#resolvePublished(podId, ordered.id)
        : await this.resolvePublished(podId, ordered.id, parentId ?? undefined);
      if (found && found.placement.key !== item.key) throw corrupt();
      const after = parentId ? null : await observe(ordered.id, item.key);
      if (after?.removed) candidates.push({ id: ordered.id, kind: 'post', removed: true });
      else if (found && memberFeed) candidates.push({ scope: Object.freeze(found.scope), entry: found.entry, placement: Object.freeze(found.placement) });
      else if (found) candidates.push({ scope: found.scope, entry: found.entry });
    }
    const parent = parentId ? await this.observePost(podId, parentId) : null;
    if (parentId && !parent) throw corrupt();
    return { ...(parentId ? { parentRemoved: parent.removed } : {}), candidates, nextCursor };
  }
  async feedCandidates(podId, input = {}) { return this.#feedCandidates(podId, null, input); }
  async commentCandidates(podId, parentId, input = {}) { return this.#feedCandidates(podId, parentId, input); }
  async selectedCommentCandidates(podId, parentId, id) {
    const selected = await this.#resolvePublished(podId, id, parentId);
    if (!selected || selected.entry.kind !== 'comment') throw unavailable();
    const after = await this.#feedCandidates(podId, parentId, { limit: 4, cursor: feedCursor(podId, parentId, selected.placement.key) });
    return { candidates: [{ scope: selected.scope, entry: selected.entry }, ...after.candidates], nextCursor: after.nextCursor };
  }
  static readMemberDiscussionPage(point, podId, input, preference) { return point.#discussionCandidates(podId, input, preference); }
  async discussionCandidates(podId, input = {}) { return this.#discussionCandidates(podId, input); }
  async #discussionCandidates(podId, input, { firstReadable = false } = {}) {
    const options = discussionPage(podId, input), sources = [`${root(podId)}/entries.json`, `${indexRoot(podId)}.json`];
    const pages = await io(() => Promise.all(sources.map(async path => structuredClone(await this.store.page(path, options)))));
    const rows = [];
    for (let source = 0; source < pages.length; source++) {
      const page = structuredClone(pages[source]);
      if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > options.limit
        || page.nextCursor !== null && page.nextCursor !== page.items.at(-1)?.key) throw corrupt();
      let previous = options.cursor;
      for (const item of page.items) {
        const ordered = parsedKey(item?.key);
        if (!exact(item, ['key', 'value']) || !ordered || !(source ? ordered.id.startsWith('post_') : /^(?:message|plan)_/.test(ordered.id))
          || previous !== null && item.key >= previous) throw corrupt();
        previous = item.key; rows.push({ ...item, source, ordered });
      }
    }
    rows.sort((left, right) => left.key < right.key ? 1 : left.key > right.key ? -1 : 0);
    const selected = rows.slice(0, options.limit), more = rows.length > options.limit || pages.some(page => page.nextCursor !== null);
    const capture = async item => {
      const { id } = item.ordered, kind = id.startsWith('plan_') ? 'meetup' : id.slice(0, id.indexOf('_'));
      if (item.source && (!exact(item.value, ['schemaVersion', 'id']) || item.value.schemaVersion !== 1 || item.value.id !== id)) throw corrupt();
      if (!item.source) {
        const saved = record(item.value, podId, item.key);
        if (saved.state !== 'published') {
          if (saved.state === 'erased' && (await this.#observePost(podId, id, item.key))?.removed) return { id, kind, removed: true };
          return;
        }
        if (saved.id !== id || saved.kind !== kind) throw corrupt();
        const value = checkedScope({ podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind });
        const raw = await io(() => this.store.read(locatorPath(value)));
        if (raw === null) throw corrupt();
        const original = placement(raw, id); if (original.key !== item.key) throw corrupt();
        if (original.state === 'erased') {
          if ((await this.#observePost(podId, id, item.key))?.removed) return { id, kind, removed: true };
          return;
        }
        return { scope: Object.freeze(value), entry: view(saved), placement: Object.freeze({ id, key: item.key }) };
      }
      // Resolution already checks the post locator on both sides of the body.
      // Keep published removals as anonymous reply roots.
      const found = await this.#resolvePublished(podId, id, undefined, { discussionKey: item.key });
      if (found?.removed) return { id, kind, removed: true };
      if (found) return { scope: Object.freeze(found.scope), entry: found.entry, placement: Object.freeze(found.placement) };
    };
    // Capture at most one normal client batch together. The first-readable
    // search must stop before touching the next body. Admit rows in page order.
    const candidates = [], width = firstReadable ? 1 : 3;
    for (let index = 0; index < selected.length; index += width) {
      if (firstReadable && candidates.at(-1)?.entry) {
        return { candidates, nextCursor: discussionCursor(podId, selected[index - 1].key) };
      }
      const results = await Promise.allSettled(selected.slice(index, index + width).map(capture));
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        if (result.value) candidates.push(result.value);
      }
    }
    return { candidates, nextCursor: more ? discussionCursor(podId, selected.at(-1).key) : null };
  }
  async discussionRootVersion(podId, id) {
    if (!podKey(podId) || !rootId(id)) throw invalid();
    const raw = await io(() => this.store.read(postLocatorPath(podId, id)));
    return raw === null ? null : placement(raw, id).rootVersion ?? null;
  }
  async stage(input, body, attendanceHost, selectedMention, rootVersion, publicAudience) {
    const { scope, content: savedContent } = captureGroupStage(input, body), id = idFor(scope), createdAt = this.now();
    const evidence = captureRootVersion(scope.kind, rootVersion);
    if (publicAudience !== undefined) {
      const audience = capturePublicAudience(publicAudience);
      if (scope.kind !== 'post' || selectedMention !== undefined || !rootVersion || audience.publicFromVersion > rootVersion) throw invalid();
      evidence.publicAudience = audience;
    }
    if (attendanceHost !== undefined) {
      if (scope.kind !== 'meetup') throw invalid();
      attendanceHost = attendance.captureHost(attendanceHost);
    }
    if (selectedMention !== undefined && (scope.kind !== 'post' || typeof selectedMention.prepare !== 'function')) throw invalid();
    if (!time(createdAt)) throw corrupt();
    const reserved = await this.#change(locatorPath(scope), current => {
      if (current !== null) return current;
      return { ...evidence, schemaVersion: scope.kind === 'post' ? 2 : 1, state: 'open', key: `i_${String(createdAt).padStart(16, '0')}_${id}`,
        ...(scope.kind === 'post' ? { published: false, admission: false } : {}) };
    }, value => placement(value, id));
    if (reserved.state === 'erased') throw erased();
    if (!sameAudience(reserved.publicAudience, evidence.publicAudience)) throw conflict();
    const firstTime = parsedKey(reserved.key).createdAt;
    const path = bodyPath(scope.podId, reserved.key);
    const matching = current => {
      const existing = record(current, scope.podId, reserved.key);
      if (existing.state === 'erased') throw erased();
      if (existing.story || existing.revision !== 1 || !sameContent(existing.content, savedContent)
        || existing.mention?.memberKey !== selectedMention?.memberKey) throw conflict();
      return existing;
    };
    let mention;
    if (selectedMention) {
      const existing = await io(() => this.store.read(path));
      if (existing !== null) return this.#finishStage(scope, reserved.key, matching(existing));
      mention = capturePostMention(await selectedMention.prepare());
      if (mention.memberKey !== selectedMention.memberKey) throw corrupt();
    }
    const raw = await this.#change(path, current => {
      if (current !== null) {
        matching(current);
        return current;
      }
      return sealed({ schemaVersion: 1, state: 'staged', id, ownerId: scope.ownerId, createRequestId: scope.createRequestId,
        kind: scope.kind, ...(scope.kind === 'comment' ? { parentId: scope.parentId } : {}), createdAt: firstTime, updatedAt: firstTime, revision: 1, lastRequestId: scope.createRequestId,
        requests: { [`r_${scope.createRequestId}`]: true }, content: savedContent,
        ...(attendanceHost ? { attendanceHost } : {}), ...(mention ? { mention } : {}) }, scope.podId);
    }, value => record(value, scope.podId, reserved.key));
    const saved = record(raw, scope.podId, reserved.key);
    if (saved.state === 'erased' || saved.revision !== 1 || !sameContent(saved.content, savedContent)) throw corrupt();
    return this.#finishStage(scope, reserved.key, saved);
  }
  async #finishStage(scope, key, saved) {
    await this.#stillOpen(scope, key);
    if (saved.mention?.eligible) {
      await io(() => registerPostMentionWork(this.store, scope.podId, saved.id));
    }
    return view(saved);
  }
  async stageStory(input, body, selected, resolve, rootVersion) {
    const { scope, content: savedContent } = captureGroupStage(input, body), selection = captureStoryIntent(selected), id = idFor(scope), createdAt = this.now();
    const source = selectedStorySource(selection);
    if (scope.kind !== 'post' || source && typeof resolve !== 'function') throw invalid(); if (!time(createdAt)) throw corrupt();
    const evidence = captureRootVersion(scope.kind, rootVersion);
    const reserved = await this.#change(locatorPath(scope), current => current ?? { ...evidence, schemaVersion: 2, state: 'open', key: `i_${String(createdAt).padStart(16, '0')}_${id}`, published: false, admission: false }, value => placement(value, id));
    if (reserved.state === 'erased') throw erased();
    if (reserved.publicAudience) throw conflict();
    const matches = raw => {
      const existing = record(raw, scope.podId, reserved.key);
      if (existing.state === 'erased') throw erased();
      if (existing.revision !== 1 || !existing.story || !sameContent(existing.content, savedContent)
        || !sameContent(storedStoryIntent(existing.story), selection)) throw conflict();
      return existing;
    };
    const path = bodyPath(scope.podId, reserved.key), before = await io(() => this.store.read(path));
    if (before !== null) { const saved = matches(before); await this.#stillOpen(scope, reserved.key); return view(saved); }
    const snapshot = source ? await resolve(structuredClone(source)) : undefined;
    let story;
    try { story = storeStory(selection, snapshot); } catch { throw corrupt(); }
    const firstTime = parsedKey(reserved.key).createdAt;
    const saved = await this.#change(path, current => {
      if (current !== null) { matches(current); return current; }
      return sealed({ schemaVersion: 1, state: 'staged', id, ownerId: scope.ownerId, createRequestId: scope.createRequestId, kind: 'post', createdAt: firstTime, updatedAt: firstTime,
        revision: 1, lastRequestId: scope.createRequestId, requests: { [`r_${scope.createRequestId}`]: true }, content: savedContent, story }, scope.podId);
    }, value => record(value, scope.podId, reserved.key));
    await this.#stillOpen(scope, reserved.key); return view(saved);
  }
  async prepareReplyDelivery(input, expiresAt) {
    const scope = checkedScope(input);
    if (scope.kind !== 'comment' || !scope.parentId.startsWith('post_') || !time(expiresAt)) throw invalid();
    const found = await this.#open(scope), workId = replyWorkId({ podId: scope.podId, replyId: idFor(scope) });
    const saved = await this.#change(bodyPath(scope.podId, found.key), raw => {
      const current = record(raw, scope.podId, found.key);
      if (current.state === 'erased') throw erased();
      if (current.state === 'published' || current.replyDelivery !== undefined) return current;
      return { ...current, replyDelivery: { v: 1, decision: 'preparing', workId, expiresAt } };
    }, value => record(value, scope.podId, found.key));
    await this.#stillOpen(scope, found.key);
    return { state: saved.state, decision: saved.replyDelivery ?? null, scope, placement: { id: idFor(scope), key: found.key } };
  }
  async inspectReplyDelivery(podId, id, parentId) {
    const captured = captureGroupId({ podId, id, parentId });
    const raw = await io(() => this.store.read(`${root(podId)}/locators/${id}.json`));
    if (raw === null) return null; const found = placement(raw, id); if (found.state === 'erased') return null;
    const body = await io(() => this.store.read(bodyPath(podId, found.key))); if (body === null) throw corrupt();
    const saved = record(body, podId, found.key); if (saved.state === 'erased') return null;
    const scope = checkedScope({ podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind: 'comment', parentId });
    if (captured.kind !== 'comment' || saved.id !== id || saved.parentId !== parentId || idFor(scope) !== id) throw corrupt();
    await this.#stillOpen(scope, found.key);
    return { state: saved.state, decision: saved.replyDelivery ?? null, scope, placement: { id, key: found.key } };
  }
  async cancelReplyDelivery(input, workId, abort = false) {
    const scope = checkedScope(input), found = await this.#open(scope);
    if (scope.kind !== 'comment' || workId !== replyWorkId({ podId: scope.podId, replyId: idFor(scope) }) || typeof abort !== 'boolean') throw invalid();
    const saved = await this.#change(bodyPath(scope.podId, found.key), raw => {
      const current = record(raw, scope.podId, found.key), decision = current.replyDelivery;
      if (current.state === 'erased') throw erased();
      if (current.state === 'published' || !decision || decision.workId !== workId || decision.decision !== 'preparing') return current;
      return { ...current, replyDelivery: { v: 1, decision: abort ? 'aborted' : 'cancelled', workId } };
    }, value => record(value, scope.podId, found.key));
    await this.#stillOpen(scope, found.key);
    return saved.state !== 'published' && saved.replyDelivery?.workId === workId
      && saved.replyDelivery.decision === (abort ? 'aborted' : 'cancelled');
  }
  async publish(input, expectedRevision, authorizeParent, delivery, announceMeetup = false) {
    if (typeof announceMeetup !== 'boolean') throw invalid();
    const { scope } = captureGroupPublication(input, expectedRevision);
    if (authorizeParent !== undefined && typeof authorizeParent !== 'function') throw invalid();
    const found = await this.#open(scope);
    const publishedAt = announceMeetup ? this.now() : undefined;
    const owed = delivery === undefined ? undefined : replyDecision(delivery);
    if (owed && owed.decision !== 'owed') throw invalid();
    if (owed) {
      const job = workRecord(await io(() => this.store.read(replyWorkPath(owed.workId))));
      if (!job || job.state !== 'preparing' || job.replyId !== idFor(scope) || job.podId !== scope.podId || job.postId !== scope.parentId
        || job.replyKey !== found.key || job.recipientKey !== owed.recipientKey || job.reservationDigest !== owed.reservationDigest) throw conflict();
    }
    if (scope.kind === 'comment') await this.#admitComment(scope, found.key, expectedRevision, authorizeParent);
    if (['post', 'comment'].includes(scope.kind)) await this.#index(scope, found.key);
    const raw = await this.#change(bodyPath(scope.podId, found.key), current => {
      if (current === null) throw unavailable();
      const saved = record(current, scope.podId, found.key);
      if (saved.state === 'erased') throw erased();
      if (saved.revision !== expectedRevision) throw conflict();
      if (saved.state === 'published') return current;
      if (saved.replyDelivery?.decision === 'aborted') throw new GroupError('ABORTED', 409, 'This unpublished reply expired. Submit it again as a new reply.');
      if (saved.replyDelivery?.decision === 'cancelled') {
        if (owed) throw conflict();
        return { ...saved, state: 'published' };
      }
      if (saved.replyDelivery && saved.replyDelivery.decision !== 'none') {
        if (saved.replyDelivery.decision !== 'preparing' || !owed || saved.replyDelivery.workId !== owed.workId) throw conflict();
        return { ...saved, state: 'published', replyDelivery: owed };
      }
      if (owed) throw conflict();
      return { ...saved, state: 'published', ...(scope.kind === 'meetup' && saved.content.status === 'scheduled'
        && time(publishedAt) ? { meetupAnnouncement: { publishedAt: Math.max(saved.createdAt, publishedAt), complete: false } } : {}) };
    }, value => record(value, scope.podId, found.key));
    const saved = record(raw, scope.podId, found.key);
    if (saved.state !== 'published' || saved.revision !== expectedRevision) throw corrupt();
    if (scope.kind === 'post' && !found.published) await this.#change(locatorPath(scope), current => {
      const row = placement(current, idFor(scope));
      if (row.state !== 'open') throw erased();
      if (row.key !== found.key) throw corrupt();
      return row.published ? current : { ...row, published: true };
    }, value => placement(value, idFor(scope)));
    const latest = await this.#stillOpen(scope, found.key);
    if (scope.kind === 'post' && !latest.published) throw corrupt();
    return view(saved);
  }
  async readMeetupAnnouncement(podId, planId) {
    const found = await this.#resolvePublished(podId, planId);
    if (!found || found.scope.kind !== 'meetup') return null;
    const path = bodyPath(podId, found.placement.key), raw = await io(() => this.store.read(path));
    const saved = record(raw, podId, found.placement.key);
    if (saved.state !== 'published' || !saved.meetupAnnouncement) return null;
    await this.#stillOpen(found.scope, found.placement.key);
    return { scope: found.scope, placement: found.placement, status: saved.content.status, work: saved.meetupAnnouncement };
  }
  async advanceMeetupAnnouncement(input, placement, expected, nextCursor) {
    const { scope, placement: held } = captureGroupRemoval(input, placement);
    const before = announcementWork(expected), after = announcementWork({
      publishedAt: before.publishedAt, complete: nextCursor === null, ...(nextCursor === null ? {} : { after: nextCursor }),
    });
    if (scope.kind !== 'meetup' || before.complete || after.after && before.after && after.after <= before.after) throw invalid();
    const found = await this.#open(scope);
    if (found.key !== held.key) throw corrupt();
    await this.#change(bodyPath(scope.podId, found.key), raw => {
      const current = record(raw, scope.podId, found.key);
      if (current.state === 'erased') throw erased();
      if (!isDeepStrictEqual(current.meetupAnnouncement, before)) return raw;
      return { ...current, meetupAnnouncement: after };
    }, value => record(value, scope.podId, found.key));
  }
  async pageMeetupAnnouncements(podId, cursor, limit) {
    if (!podKey(podId) || cursor !== null && !parsedKey(cursor) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
    const page = await io(() => this.store.page(root(podId) + '/entries.json', { limit, cursor, direction: 'desc' }));
    if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > limit
      || page.nextCursor !== null && (page.items.length !== limit || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
    let previous = cursor;
    const planIds = [];
    for (const { key, value } of page.items) {
      if (!parsedKey(key) || previous !== null && key >= previous) throw corrupt();
      previous = key;
      const saved = record(value, podId, key);
      if (saved.meetupAnnouncement && !saved.meetupAnnouncement.complete) planIds.push(saved.id);
    }
    return { planIds, nextCursor: page.nextCursor };
  }
  async revise(input, change, original) {
    const { scope, change: { requestId, expectedRevision, content: savedContent }, placement: originalPlacement } = captureGroupChange(input, change, original), updatedAt = this.now();
    if (!time(updatedAt)) throw corrupt();
    const found = await this.#open(scope);
    if (originalPlacement && found.key !== originalPlacement.key) throw corrupt();
    const raw = await this.#changePlan(scope.kind === 'meetup' ? idFor(scope) : null, bodyPath(scope.podId, found.key), current => {
      if (current === null) throw unavailable();
      const saved = record(current, scope.podId, found.key);
      if (saved.state === 'erased') throw erased();
      if (originalPlacement && saved.state !== 'published') throw unavailable();
      if (saved.requests[`r_${requestId}`]) {
        if (saved.lastRequestId !== requestId || saved.revision !== expectedRevision + 1 || !sameContent(saved.content, savedContent)) throw conflict();
        return current;
      }
      if (saved.revision !== expectedRevision) throw conflict();
      if (saved.revision === 128) throw full();
      const seating = attendance.revise(saved.attendance, saved.content, savedContent);
      return sealed({ ...saved, ...(seating ? { attendance: seating } : {}), content: savedContent, revision: saved.revision + 1, lastRequestId: requestId,
        requests: { ...saved.requests, [`r_${requestId}`]: true }, updatedAt: Math.max(saved.updatedAt, updatedAt) }, scope.podId);
    }, value => record(value, scope.podId, found.key)).finally(() => {
      if (found.publicAudience) invalidatePendingRead(this.store, idFor(scope));
    });
    const saved = record(raw, scope.podId, found.key);
    if (saved.state === 'erased' || saved.lastRequestId !== requestId || saved.revision !== expectedRevision + 1 || !sameContent(saved.content, savedContent)) throw corrupt();
    await this.#stillOpen(scope, found.key); return view(saved);
  }
  #planPlacement(input, original) {
    if (!exact(original, ['id', 'key']) || original.id !== input.planId || parsedKey(original.key)?.id !== input.planId) throw invalid();
    return { id: original.id, key: original.key };
  }
  async #planLocator(input, original) {
    const raw = await io(() => this.store.read(postLocatorPath(input.podId, input.planId)));
    if (raw === null) throw unavailable();
    const found = placement(raw, input.planId);
    if (found.state === 'erased') throw erased();
    if (original && found.key !== original.key) throw corrupt();
    return found;
  }
  #publishedPlan(raw, input, key) {
    if (raw === null) throw unavailable();
    const saved = record(raw, input.podId, key);
    if (saved.state === 'erased') throw erased();
    if (saved.kind !== 'meetup' || saved.id !== input.planId) throw corrupt();
    if (saved.state !== 'published') throw unavailable();
    return saved;
  }
  #scheduledPlan(raw, input, key) {
    const saved = this.#publishedPlan(raw, input, key);
    if (saved.revision !== input.planRevision || saved.content.status !== 'scheduled') throw conflict();
    return saved;
  }
  async inspectPlanAttendance(input, original) {
    const fixed = this.#planPlacement(input, original);
    await this.#planLocator(input, fixed);
    const saved = this.#publishedPlan(await io(() => this.store.read(bodyPath(input.podId, fixed.key))), input, fixed.key);
    await this.#planLocator(input, fixed);
    return saved;
  }
  async changePlanAttendance(input, original, authority, change, binding, beforeWrite) {
    const fixed = this.#planPlacement(input, original);
    await this.#planLocator(input, fixed);
    const saved = await this.#changePlan(input.planId, bodyPath(input.podId, fixed.key), current => {
      const plan = this.#publishedPlan(current, input, fixed.key);
      const stored = plan.attendance ?? attendance.empty(), reconciled = attendance.reconcile(stored, authority);
      if (change && (plan.content.status !== 'scheduled' || input.planRevision !== undefined && plan.revision !== input.planRevision)) throw conflict();
      if (change) attendance.checkHost(plan, authority);
      const next = change ? attendance.apply(reconciled, authority, change, binding) : reconciled;
      return next === stored ? current : { ...plan, attendance: next };
    }, raw => this.#publishedPlan(raw, input, fixed.key), beforeWrite && (async () => {
      if (await beforeWrite() === false) throw attendanceDenied();
    }));
    await this.#planLocator(input, fixed);
    return saved;
  }
  projectPlanAttendance(plan, podId, authority) {
    return attendance.project(plan.attendance, authority, { ...plan, podId });
  }
  ownAttendanceSlot(plan, authority) {
    return attendance.ownSeat(plan.attendance?.slots ?? {}, authority);
  }
  needsPlanAttendanceReconciliation(plan, authority) {
    return Boolean(plan.attendance && attendance.reconcile(plan.attendance, authority) !== plan.attendance);
  }
  async inspectPlanParticipant(input, original) {
    const value = participants.capture(input), fixed = this.#planPlacement(value, original);
    await this.#planLocator(value, fixed);
    const saved = this.#scheduledPlan(await io(() => this.store.read(bodyPath(value.podId, fixed.key))), value, fixed.key);
    await this.#planLocator(value, fixed);
    const selected = saved.participation?.[participants.key(value.memberId)];
    return { ...participants.observe(selected, value), binding: selected?.state !== 'erased' ? selected?.binding ?? null : null };
  }
  async readPlanParticipant(input, original) {
    const { state, version } = await this.inspectPlanParticipant(input, original); return { state, version };
  }
  async changePlanParticipant(input, original, binding, inviteUpdate) {
    const value = participants.capture(input, true), fixed = this.#planPlacement(value, original);
    await this.#planLocator(value, fixed);
    const saved = await this.#change(bodyPath(value.podId, fixed.key), current => {
      const plan = this.#scheduledPlan(current, value, fixed.key);
      return { ...plan, participation: participants.change(plan.participation ?? {}, value, binding, inviteUpdate) };
    }, raw => record(raw, value.podId, fixed.key));
    await this.#planLocator(value, fixed);
    return participants.observe(saved.participation[participants.key(value.memberId)], value);
  }
  async inspectPlanInvitation({ podId, planId, planRevision, memberKey }) {
    const input = { podId, planId, planRevision };
    const fixed = await this.#planLocator(input);
    const path = bodyPath(podId, fixed.key);
    const selected = await io(() => this.store.read(path.slice(0, -5) + '/participation/' + memberKey + '.json'));
    const slot = selected === null ? null : participants.slot(selected, memberKey);
    // Read the current plan after the slot, so a cancelled or revised meetup
    // cannot authorize an older invitation observation.
    const plan = this.#scheduledPlan(await io(() => this.store.read(path)), input, fixed.key);
    await this.#planLocator(input, fixed);
    const current = plan.participation?.[memberKey];
    if (!isDeepStrictEqual(slot, current ?? null)) throw conflict();
    return slot;
  }
  async confirmPlanParticipant(input, original, expected, binding, inviteUpdate) {
    const value = participants.capture(input), fixed = this.#planPlacement(value, original);
    if (!exact(expected, ['state', 'version']) || !Number.isSafeInteger(expected.version) || expected.version < 0
      || !['none', 'available', 'invited', 'interested', 'declined', 'withdrawn'].includes(expected.state)) throw invalid();
    if (binding !== undefined && binding !== null) binding = participants.binding(binding);
    await this.#planLocator(value, fixed);
    const path = bodyPath(value.podId, fixed.key).slice(0, -5);
    const state = await io(() => this.store.read(path + '/state.json'));
    const revision = await io(() => this.store.read(path + '/revision.json'));
    const status = await io(() => this.store.read(path + '/content/status.json'));
    const raw = await io(() => this.store.read(path + '/participation/' + participants.key(value.memberId) + '.json'));
    const slot = raw === null ? null : participants.slot(raw, participants.key(value.memberId));
    const finalRevision = await io(() => this.store.read(path + '/revision.json'));
    await this.#planLocator(value, fixed);
    if (state === 'erased' || slot?.state === 'erased') throw erased();
    if (!['published', 'staged'].includes(state) || !Number.isInteger(revision) || revision < 1 || revision > 128
      || !Number.isInteger(finalRevision) || finalRevision < 1 || finalRevision > 128 || !['scheduled', 'cancelled'].includes(status)) throw corrupt();
    if (state !== 'published' || revision !== value.planRevision || finalRevision !== value.planRevision || status !== 'scheduled') throw conflict();
    const observed = participants.observe(slot, value);
    if (observed.state !== expected.state || observed.version !== expected.version || binding && !participants.sameBinding(slot?.binding, binding)
      || inviteUpdate !== undefined && !isDeepStrictEqual(slot?.inviteUpdate, inviteUpdate)) throw conflict();
    return true;
  }
  async readOwnedPlanParticipant(input) {
    const value = participants.owned(input), token = participants.ownerBinding(value);
    let found; try { found = await this.#planLocator(value); } catch (error) { if (['GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_ERASED'].includes(error.code)) return null; throw error; }
    const raw = await io(() => this.store.read(bodyPath(value.podId, found.key)));
    if (raw === null) return null;
    const saved = record(raw, value.podId, found.key);
    if (saved.state === 'erased') return null;
    const id = participants.key(value.externalId ?? value.memberId), selected = value.externalId ? undefined : saved.participation?.[id], seat = saved.attendance?.slots[id];
    const included = item => item && item.state !== 'erased' && participants.sameBinding(item.binding, token);
    if (!included(selected) && !included(seat)) return null;
    try { await this.#planLocator(value, found); } catch (error) { if (error.code === 'GROUP_CONTENT_ERASED') return null; throw error; }
    return { entry: { ...(included(selected) ? selected.self : {}), ...(included(seat) ? { attendance: {
      state: seat.state, version: seat.version, termsRevision: seat.termsRevision } } : {}) }, binding: token,
      planScope: checkedScope({ podId: value.podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind: 'meetup' }), placement: { id: value.planId, key: found.key } };
  }
  async isPlanParticipantRetained(input, original, binding, field = 'participation') {
    const value = participants.owned(input), fixed = this.#planPlacement(value, original), token = participants.ownerBinding(value);
    if (!participants.sameBinding(participants.binding(binding), token)) throw invalid();
    try { await this.#planLocator(value, fixed); } catch (error) { if (error.code === 'GROUP_CONTENT_ERASED') return false; throw error; }
    const id = participants.key(value.externalId ?? value.memberId), path = bodyPath(value.podId, fixed.key).slice(0, -5);
    if (!['participation', 'attendance'].includes(field) || value.externalId && field !== 'attendance') throw invalid();
    const raw = await io(() => this.store.read(path + (field === 'attendance' ? '/attendance/slots/' : '/participation/') + id + '.json'));
    const selected = raw === null ? null : field === 'attendance'
      ? attendance.slot(raw, id, { hostId: '', termsRevision: raw.termsRevision }) : participants.slot(raw, id);
    try { await this.#planLocator(value, fixed); } catch (error) { if (error.code === 'GROUP_CONTENT_ERASED') return false; throw error; }
    return Boolean(selected && selected.state !== 'erased' && participants.sameBinding(selected.binding, token));
  }
  async erasePlanParticipant(input) {
    const value = participants.owned(input), token = participants.ownerBinding(value);
    let found; try { found = await this.#planLocator(value); } catch (error) { if (['GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_ERASED'].includes(error.code)) return { erased: true }; throw error; }
    if (await io(() => this.store.read(bodyPath(value.podId, found.key))) === null) return { erased: true };
    await this.#changePlan(value.planId, bodyPath(value.podId, found.key), current => {
      if (current === null) return null;
      const saved = record(current, value.podId, found.key); if (saved.state === 'erased') return current;
      const person = value.externalId ?? value.memberId, slots = saved.participation ?? {}, id = participants.key(person), selected = slots[id];
      // Slots, including erased fences, never shrink. A full canonical map
      // permanently excludes this absent member; the exact no-op CAS/ACK proves
      // the same bound that a delayed Allow must recheck after its 412 retry.
      const invites = value.externalId ? slots : selected ? selected.state === 'erased' || !participants.sameBinding(selected.binding, token) ? slots
        : { ...slots, [id]: { state: 'erased', version: selected.version } }
        : Object.keys(slots).length === 32 ? slots : { ...slots, [id]: { state: 'erased', version: 0 } };
      const seating = saved.attendance ? attendance.erase(saved.attendance, person, token) : undefined;
      if (invites === slots && seating === saved.attendance) return current;
      return { ...saved, ...(invites !== slots ? { participation: invites } : {}), ...(seating ? { attendance: seating } : {}) };
    }, raw => raw === null ? null : record(raw, value.podId, found.key));
    try { await this.#planLocator(value, found); }
    catch (error) { if (error.code !== 'GROUP_CONTENT_ERASED') throw error; }
    return { erased: true };
  }
  async readPublished(input) {
    const scope = checkedScope(input), raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) return null;
    const found = placement(raw, idFor(scope)); if (found.state === 'erased' || scope.kind === 'post' && !found.published) return null;
    const body = await io(() => this.store.read(bodyPath(scope.podId, found.key)));
    const saved = body === null ? null : record(body, scope.podId, found.key);
    if (saved?.state === 'published' && scope.kind === 'comment') await this.#assertCommentAdmission(scope, found.key);
    try { await this.#stillOpen(scope, found.key); } catch (error) { if (error.code === 'GROUP_CONTENT_ERASED') return null; throw error; }
    return saved?.state === 'published' ? view(saved) : null;
  }
  // Owned export may retain a saved staged body. Missing body material is an
  // observation, never proof that this registered target was never saved.
  async readOwned(input) {
    const scope = checkedScope(input), id = idFor(scope);
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) return { state: 'body-unobserved', id, placement: { id, key: null } };
    const found = placement(raw, id);
    if (found.state === 'erased') return null;
    const body = await io(() => this.store.read(bodyPath(scope.podId, found.key)));
    const saved = body === null ? null : record(body, scope.podId, found.key);
    if (saved?.state === 'published' && scope.kind === 'comment') await this.#assertCommentAdmission(scope, found.key);
    const afterRaw = await io(() => this.store.read(locatorPath(scope)));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, id);
    if (after.state === 'erased') return null;
    if (after.key !== found.key) throw corrupt();
    const observed = { id, key: found.key };
    if (saved === null) return { state: 'body-unobserved', id, placement: observed };
    if (saved.state === 'erased') return null;
    if (saved.id !== id || saved.ownerId !== scope.ownerId || saved.createRequestId !== scope.createRequestId
      || saved.kind !== scope.kind) throw corrupt();
    const entry = view(saved);
    if (saved.attendance?.settings) {
      const { capacity, logistics, termsRevision, closed } = saved.attendance.settings;
      entry.attendance = { capacity, logistics, termsRevision, closed };
    }
    const invited = saved.kind === 'meetup' ? Object.values(saved.participation ?? {}).filter(slot => slot.state !== 'erased' && slot.invitation) : [];
    if (invited.length) entry.invitations = invited.map(slot => ({ ...slot.invitation }));
    return { state: saved.state, entry, placement: observed, ...(invited.length ? {
      invitationWitnesses: invited.map(slot => ({ ...slot.invitation, binding: { ...slot.binding } })),
    } : {}) };
  }
  async isOwnedRetained(input, original) {
    const scope = checkedScope(input);
    if (!exact(original, ['id', 'key']) || original.id !== idFor(scope)) throw invalid();
    if (original.key !== null) return this.isRetained(scope, original);
    // With no original locator, a later open placement still permits only the
    // fixed no-body observation. Do not fetch or infer any newly saved payload.
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) return true;
    return placement(raw, original.id).state !== 'erased';
  }
  // Known-ID resolution is trusted internal composition, not a user DTO.
  async resolvePublished(podId, id, parentId, includeAttendanceHost = false, publicAudience) {
    const audience = publicAudience === undefined ? undefined : capturePublicAudience(publicAudience);
    return this.#resolvePublished(podId, id, parentId, { includeAttendanceHost, audience });
  }
  async #resolvePublished(podId, id, parentId, { includeAttendanceHost = false, includeMention = false, discussionKey, audience } = {}) {
    const value = captureGroupId({ podId, id, ...(id?.startsWith?.('comment_') ? { parentId } : {}) }), path = `${root(value.podId)}/locators/${value.id}.json`;
    const raw = await io(() => this.store.read(path));
    if (raw === null) return null;
    const found = placement(raw, value.id);
    if (audience && (found.publicHideReceipt || !sameAudience(found.publicAudience, audience))) return null;
    if (discussionKey && found.key && found.key !== discussionKey) throw corrupt();
    if (value.kind === 'post' && !found.published) return null;
    if (found.state === 'erased') return discussionKey ? { removed: true } : null;
    const body = await io(() => this.store.read(bodyPath(value.podId, found.key)));
    const saved = body === null ? null : record(body, value.podId, found.key);
    let resolved;
    if (saved?.state === 'published') {
      resolved = checkedScope({ podId: value.podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind: saved.kind, ...(saved.kind === 'comment' ? { parentId: saved.parentId } : {}) });
      if (saved.id !== value.id || saved.kind !== value.kind || value.kind === 'comment' && saved.parentId !== value.parentId) throw corrupt();
      if (resolved.kind === 'comment') await this.#assertCommentAdmission(resolved, found.key);
    }
    const afterRaw = await io(() => this.store.read(path));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, value.id);
    if (discussionKey && (after.key !== discussionKey || !after.published)) throw corrupt();
    if (after.state === 'erased') return discussionKey ? { removed: true } : null;
    if (after.key !== found.key) throw corrupt();
    if (audience && (after.publicHideReceipt || !sameAudience(after.publicAudience, audience) || saved?.revision !== 1 || saved.story || saved.mention)) return null;
    if (saved?.state !== 'published') return null;
    return { scope: resolved, entry: view(saved), placement: { id: value.id, key: found.key },
      ...(includeAttendanceHost && saved.attendanceHost ? { attendanceHost: saved.attendanceHost } : {}),
      ...(includeMention && saved.mention ? { mention: saved.mention } : {}) };
  }
  async readPostMention(podId, postId) {
    const selected = captureGroupId({ podId, id: postId });
    if (selected.kind !== 'post') throw invalid();
    const raw = await io(() => this.store.read(postLocatorPath(selected.podId, selected.id)));
    if (raw === null) return null;
    const locator = placement(raw, selected.id);
    if (locator.state === 'erased') return null;
    if (!locator.published) return { pending: true };
    const saved = await this.#resolvePublished(selected.podId, selected.id, undefined, { includeMention: true });
    if (!saved || !saved.mention) return null;
    return { scope: saved.scope, createdAt: saved.entry.createdAt, revision: saved.entry.revision, mention: saved.mention };
  }
  // Revalidate a previously observed published placement without fetching body data.
  async isRetained(input, original) {
    return this.#retainedPlacement(input, original, false);
  }
  async reportSourceRevision(input, original) {
    const { scope, placement } = captureGroupRemoval(input, original);
    if (!await this.isRetained(scope, placement)) return null;
    const body = bodyPath(scope.podId, placement.key).slice(0, -5);
    const state = await io(() => this.store.read(body + '/state.json'));
    if (state !== 'published') return null;
    const revision = await io(() => this.store.read(body + '/revision.json'));
    if (revision !== null && (!Number.isInteger(revision) || revision < 1 || revision > 128)) throw corrupt();
    return revision;
  }
  // Admission can omit a missing locator. The post publication bit is part of
  // its original admission. Final delivery uses the strict retention check.
  async isMemberHistoryRetained(input, original) {
    return this.#retainedPlacement(input, original, true);
  }
  async #retainedPlacement(input, original, missingIsAbsent) {
    const scope = checkedScope(input);
    if (!exact(original, ['id', 'key'])) throw invalid();
    const { id, key } = original;
    if (id !== idFor(scope) || parsedKey(key)?.id !== id) throw invalid();
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) {
      if (missingIsAbsent) return false;
      throw corrupt();
    }
    const found = placement(raw, id);
    if (missingIsAbsent && scope.kind === 'post') {
      if (found.key && found.key !== key) throw corrupt();
      return found.state === 'open' && found.published;
    }
    if (found.state === 'erased') return false;
    if (found.key !== key) throw corrupt();
    return true;
  }
  // A raw retained enrollment supplies the literal scope. An open point also
  // needs current published evidence; a closed point supplies only an exact
  // retained-key drain route, never a claim of prior publication.
  async resolveRemoval(input, id) { return this.#resolveRemoval(input, id); }
  async #resolveRemoval(input, id, expectedKey, publicationEvidence = false) {
    const scope = checkedScope(input), requested = captureGroupId({ podId: scope.podId, id, ...(scope.kind === 'comment' ? { parentId: scope.parentId } : {}) });
    if (requested.id !== idFor(scope) || requested.kind !== scope.kind) throw invalid();
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) { if (expectedKey !== undefined) throw corrupt(); return null; }
    const found = placement(raw, requested.id);
    // A required original placement cannot follow a later locator to any
    // replacement body, even when that new key is otherwise well shaped.
    if (expectedKey !== undefined && found.key !== expectedKey) throw corrupt();
    if (found.state === 'erased') return found.key ? { id: requested.id, key: found.key, ...(publicationEvidence ? { wasPublished: false } : {}) } : null;
    if (scope.kind === 'post' && !found.published) return null;
    const body = await io(() => this.store.read(bodyPath(scope.podId, found.key)));
    const saved = body === null ? null : record(body, scope.podId, found.key);
    // A conditional moderation removal drains the pinned body before closing the
    // locator. A retry can finish that closure without reviving the source.
    if (saved?.state === 'erased') return { id: requested.id, key: found.key, ...(publicationEvidence ? { wasPublished: false } : {}) };
    if (saved?.state !== 'published') return null;
    if (saved.id !== requested.id || saved.ownerId !== scope.ownerId
      || saved.createRequestId !== scope.createRequestId || saved.kind !== scope.kind) throw corrupt();
    const afterRaw = await io(() => this.store.read(locatorPath(scope)));
    if (afterRaw === null) throw corrupt();
    const after = placement(afterRaw, requested.id);
    if (after.key !== found.key) throw corrupt();
    if (scope.kind === 'comment') await this.#assertCommentAdmission(scope, found.key);
    return { id: requested.id, key: found.key, ...(publicationEvidence ? { wasPublished: true } : {}) };
  }
  async removePublished(input, original, expectedRevision) {
    const { scope, placement: retained } = captureGroupRemoval(input, original);
    if (expectedRevision !== undefined && (!Number.isInteger(expectedRevision) || expectedRevision < 1 || expectedRevision > 128)) throw invalid();
    // Re-admit immediately before dispatch, still pinned to the supplied key.
    const admitted = await this.#resolveRemoval(scope, retained.id, retained.key, true);
    if (!admitted) throw unavailable();
    if (admitted.key !== retained.key) throw corrupt();
    if (['message', 'meetup'].includes(scope.kind) && admitted.wasPublished) {
      // This invocation observed the literal published body. Persist that
      // payload-free fact before closure/drain so interrupted exact removal
      // can recover it; an erased locator alone never mints publication proof.
      await this.#change(certificatePath(scope.podId, retained.id), current => current ?? {
        schemaVersion: 1, id: retained.id, key: retained.key, published: true,
      }, raw => parentCertificate(raw, retained.id, retained.key));
      await this.#legacyCertificate(scope.podId, retained.id, retained.key);
    }
    const path = bodyPath(scope.podId, retained.key);
    const erasedRecord = raw => {
      const erasedBody = record(raw, scope.podId, retained.key);
      if (erasedBody.state !== 'erased') throw corrupt();
      return erasedBody;
    };
    const drain = async () => {
      const removed = await this.#change(path, current => {
        if (current === null) throw corrupt();
        const saved = record(current, scope.podId, retained.key);
        if (saved.state === 'erased') return saved;
        if (saved.state !== 'published') throw unavailable();
        if (saved.id !== retained.id || saved.ownerId !== scope.ownerId
          || saved.createRequestId !== scope.createRequestId || saved.kind !== scope.kind) throw corrupt();
        if (expectedRevision !== undefined && saved.revision !== expectedRevision) throw conflict();
        const recipientKey = saved.mention?.eligible?.recipientKey;
        return recipientKey ? { ...tombstone(), mentionCleanup: recipientKey } : tombstone();
      }, erasedRecord).finally(() => invalidatePendingRead(this.store, retained.id));
      if (removed.mentionCleanup) {
        // Keep one private cleanup key through the atomic text removal. A
        // repeated Remove or account erasure can settle the same notice.
        await this.#eraseMentionNotice(scope.podId, retained.id, removed.mentionCleanup);
        await this.#change(path, current => {
          const saved = erasedRecord(current);
          if (saved.mentionCleanup && saved.mentionCleanup !== removed.mentionCleanup) throw corrupt();
          return tombstone();
        }, value => {
          const saved = erasedRecord(value);
          if (saved.mentionCleanup) throw corrupt();
          return saved;
        });
      }
    };
    // Check the reviewed revision in the same CAS that drains its payload.
    if (expectedRevision !== undefined) await drain();
    const closed = await this.#change(locatorPath(scope), current => {
      if (current === null) throw corrupt();
      const found = placement(current, retained.id);
      if (found.key !== retained.key) throw corrupt();
      return { ...found, state: 'erased' };
    }, value => placement(value, retained.id)).finally(() => invalidatePendingRead(this.store, retained.id));
    if (closed.state !== 'erased' || closed.key !== retained.key) throw corrupt();
    if (scope.kind === 'post' && closed.admission) await this.#settleAdmission(scope.podId, retained.id, closed);
    if (expectedRevision === undefined) await drain();
    // Only a strict drain ACK mints this payload-free, point-instance proof.
    const receipt = Object.freeze(Object.create(null));
    this.#removalReceipts.set(receipt, { scope, placement: retained });
    return receipt;
  }
  async finalizeRemoval(input, original, receipt) {
    const witnessed = this.#removalReceipts.get(receipt);
    if (!witnessed) throw invalid();
    // Consume before validating bindings, I/O, failures or synchronous reentry.
    this.#removalReceipts.delete(receipt);
    const { scope, placement: retained } = captureGroupRemoval(input, original);
    if (JSON.stringify(scope) !== JSON.stringify(witnessed.scope)
      || retained.id !== witnessed.placement.id || retained.key !== witnessed.placement.key) throw invalid();
    const raw = await io(() => this.store.read(locatorPath(scope)));
    if (raw === null) throw corrupt();
    const found = placement(raw, retained.id);
    if (found.state !== 'erased' || found.key !== retained.key) throw corrupt();
    // The strict tombstone ACK above proves the drain. All canonical body
    // writers reject that absorbing state; the same terminal fence preserves
    // it through late authority waits without fetching body data again.
    return { removed: true };
  }
  async #eraseMentionNotice(podId, postId, recipientKey) {
    return io(() => erasePostMention(this.store, new CommunityInboxStore({ store: this.store, now: this.now }), podId, postId, recipientKey));
  }
  async erase(input) {
    const scope = checkedScope(input), id = idFor(scope);
    // Close the locator before deleting body fields. The retained key is a
    // non-content cleanup witness, including after interruption or corruption.
    const closed = await this.#change(locatorPath(scope), current => {
      const found = current === null ? { schemaVersion: scope.kind === 'post' ? 2 : 1, key: '',
        ...(scope.kind === 'post' ? { published: false, admission: false } : {}) } : placement(current, id);
      return { ...found, state: 'erased' };
    }, value => placement(value, id)).finally(() => invalidatePendingRead(this.store, id));
    if (closed.state !== 'erased') throw corrupt();
    if (scope.kind === 'post' && closed.admission) await this.#settleAdmission(scope.podId, id, closed);
    if (closed.key) {
      if (scope.kind === 'comment' && scope.parentId.startsWith('post_')) {
        const raw = await io(() => this.store.read(bodyPath(scope.podId, closed.key)));
        const decision = replyDecision(raw?.replyDelivery);
        if (decision?.workId) await io(() => closeReplyWork(this.store, decision.workId, new CommunityInboxStore({ store: this.store, now: this.now }), decision, true));
      }
      if (scope.kind === 'post') {
        const raw = await io(() => this.store.read(bodyPath(scope.podId, closed.key)));
        if (Object.hasOwn(raw ?? {}, 'mention') || Object.hasOwn(raw ?? {}, 'mentionCleanup')) {
          const saved = record(raw, scope.podId, closed.key), recipientKey = saved.mentionCleanup ?? saved.mention?.eligible?.recipientKey;
          if (recipientKey) await this.#eraseMentionNotice(scope.podId, id, recipientKey);
        }
      }
      const saved = await this.#change(bodyPath(scope.podId, closed.key), () => tombstone(), value => {
        if (!exact(value, ['schemaVersion', 'state']) || value.schemaVersion !== 1 || value.state !== 'erased') throw corrupt();
        return tombstone();
      });
      if (!exact(saved, ['schemaVersion', 'state']) || saved.schemaVersion !== 1 || saved.state !== 'erased') throw corrupt();
    }
    return { erased: true };
  }
  // Exact scopes stay inside trusted composition; member DTOs use history().
  async historyCandidates(podId, input = {}) {
    return readHistoryPage(this.store, podId, input, false);
  }
  async history(podId, input = {}) {
    const { candidates, nextCursor } = await this.historyCandidates(podId, input);
    return { entries: candidates.map(candidate => candidate.entry), nextCursor };
  }
}

async function readHistoryPage(store, podId, input, includePlacement) {
  const options = pageOptions(podId, input);
  const page = await io(() => store.page(`${root(podId)}/entries.json`, options));
  if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > options.limit
    || page.nextCursor !== null && (!parsedKey(page.nextCursor) || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
  const nextCursor = page.nextCursor === null ? null : encodeCursor(podId, options.direction, page.nextCursor);
  // Detach this bounded member page before reading any row's locator. A source
  // retaining its response cannot change a waiting sibling's body or placement.
  const rows = includePlacement ? structuredClone(page.items) : page.items;
  const candidates = []; let previous = options.cursor;
  for (const row of rows) {
    if (!exact(row, ['key', 'value'])) throw corrupt();
    const key = row.key;
    if (!parsedKey(key) || previous !== null && (options.direction === 'asc' ? key <= previous : key >= previous)) throw corrupt();
    previous = key;
    const saved = record(row.value, podId, key);
    if (saved.state !== 'published') continue;
    if (!['message', 'meetup'].includes(saved.kind)) throw corrupt();
    const scope = checkedScope({ podId, ownerId: saved.ownerId, createRequestId: saved.createRequestId, kind: saved.kind });
    const raw = await io(() => store.read(locatorPath(scope)));
    if (raw === null) throw corrupt();
    const found = placement(raw, saved.id);
    if (found.state === 'erased') continue;
    if (found.key !== key) throw corrupt();
    const candidate = { scope, entry: view(saved) };
    if (includePlacement) {
      Object.freeze(scope);
      candidate.placement = Object.freeze({ id: saved.id, key });
    }
    candidates.push(candidate);
  }
  return { candidates, nextCursor };
}

// Member preparation obtains its own validated physical capture through this
// module binding. It never accepts a caller's projected candidate as evidence.
export function readMemberHistoryPage(store, podId, input) {
  return readHistoryPage(store, podId, input, true);
}

// Keep the member reader bound to the private resolver on the registry's point.
export const readMemberFeedPage = PodGroupStore.readMemberFeedPage;
export const readMemberDiscussionPage = PodGroupStore.readMemberDiscussionPage;
