import { captureGameStory, capturePodStoryIntent, validateGameStorySources, validatePersonalMomentSources } from './pod-game-story.mjs?v=5';
import { captureDeckNotePage, validateDeckNotePage } from './deck-field-note-values.mjs?v=1';
import { attendanceFields, captureAttendanceChange, validateAttendanceResult } from './pod-attendance-values.mjs?v=2';
import { isPodReportReason, validatePodReportResult } from './pod-report-values.mjs?v=3';

const messages = {
  POD_GROUP_AUTH: 'Sign in with an existing account to open the conversation.',
  POD_GROUP_STALE: 'This conversation has closed. Open it again to continue.',
  POD_GROUP_BUSY: 'Finish or check the current conversation request first.',
  POD_GROUP_INPUT: 'Check the conversation request.',
  POD_GROUP_UNAVAILABLE: 'Conversation access is unavailable.',
  POD_GROUP_UNKNOWN: 'The change may have applied. Check the conversation before retrying the same request.',
};
class RequestError extends Error {
  constructor(code, message = messages[code]) { super(message); this.code = code; }
}
const invalid = () => new RequestError('POD_GROUP_INPUT');
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function fields(value, required, optional = []) {
  return plain(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
const podKey = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const targetKey = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const entryKey = value => typeof value === 'string' && /^(?:message|plan)_[a-f0-9]{64}$/.test(value);
const rootKey = value => typeof value === 'string' && /^(?:post|message|plan)_[a-f0-9]{64}$/.test(value);
const requestKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const revision = value => Number.isInteger(value) && value >= 1 && value <= 128;
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const bytes = new TextEncoder();
function text(value, max, multiline = false) {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0 && bytes.encode(value).length <= max
    && !(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value);
}
function content(kind, value) {
  if (kind === 'message' && fields(value, ['text']) && text(value.text, 8192, true)) return { text: value.text };
  if (kind !== 'meetup' || !fields(value, ['title', 'startsAt', 'timeZone', 'place', 'status'])
    || !text(value.title, 160) || !time(value.startsAt) || !text(value.timeZone, 100)
    || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value.timeZone) || !fields(value.place, ['kind', 'label'])
    || !['public-venue', 'private-area', 'remote'].includes(value.place.kind) || !text(value.place.label, 320)
    || !['scheduled', 'cancelled'].includes(value.status)) throw invalid();
  new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
  return { title: value.title, startsAt: value.startsAt, timeZone: value.timeZone,
    place: { kind: value.place.kind, label: value.place.label }, status: value.status };
}

function decodeCursor(value) {
  return JSON.parse(atob(value.slice(4).replace(/-/g, '+').replace(/_/g, '/')));
}
function advances(key, previous, direction) {
  if (previous == null) return true;
  const from = decodeCursor(previous).key;
  return direction === 'desc' ? key < from : key > from;
}
function validCursor(value, podId, direction, previous) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 512 || !/^pg1\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const decoded = decodeCursor(value);
    if (!fields(decoded, ['podId', 'direction', 'key']) || decoded.podId !== podId || decoded.direction !== direction
      || typeof decoded.key !== 'string' || !/^i_\d{16}_(message|plan)_[a-f0-9]{64}$/.test(decoded.key)
      || !time(Number(decoded.key.slice(2, 18))) || !advances(decoded.key, previous, direction)) return false;
    const canonical = btoa(JSON.stringify({ podId, direction, key: decoded.key })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    return value === 'pg1.' + canonical;
  } catch { return false; }
}
function pageInput(podId, value, open) {
  if (!fields(value, [], open ? ['limit', 'latest'] : ['limit', 'cursor', 'direction'])
    || Object.hasOwn(value, 'latest') && value.latest !== true) throw invalid();
  const { limit = 20, cursor = null, direction = 'asc' } = value;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !['asc', 'desc'].includes(direction)
    || !validCursor(cursor, podId, direction) || Object.values(value).includes(undefined)) throw invalid();
  return { ...value };
}
const privateStates = Object.freeze({ allow: 'available', invite: 'invited', interested: 'interested', decline: 'declined', withdraw: 'withdrawn' });
const memberId = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);
function capture(podId, target, operation, id, input) {
  if (!podKey(podId)) throw invalid();
  const base = '/api/competitions/pods/' + podId + '/conversation';
  let path, payload, method = 'POST';
  if (operation === 'open' || operation === 'history') {
    path = '/' + operation;
    payload = pageInput(podId, input, operation === 'open');
  } else if (operation === 'attendanceState' || operation === 'changeAttendance') {
    if (!entryKey(id) || !id.startsWith('plan_')) throw invalid();
    const change = operation === 'changeAttendance';
    if (!change && !attendanceFields(input, [])) throw invalid();
    payload = { ...(change ? captureAttendanceChange(input) : {}), externalAttendance: true };
    path = '/plans/' + id + '/attendance/' + (change ? 'change' : 'state');
  } else if (operation === 'blockMeetupInvitations') {
    if (!entryKey(id) || !id.startsWith('plan_') || !fields(input, ['planRevision']) || !revision(input.planRevision)) throw invalid();
    payload = input;
    path = '/plans/' + id + '/challenge/block';
  } else if (operation === 'challengeState' || operation === 'changeChallenge') {
    const change = operation === 'changeChallenge';
    if (!entryKey(id) || !id.startsWith('plan_') || !fields(input,
      change ? ['planRevision', 'operation', 'expectedVersion', 'requestId'] : ['planRevision'], ['memberId'])
      || !revision(input.planRevision) || 'memberId' in input && !memberId(input.memberId)
      || change && (typeof input.operation !== 'string' || !Object.hasOwn(privateStates, input.operation) || !Number.isSafeInteger(input.expectedVersion)
        || input.expectedVersion < 0 || !requestKey(input.requestId))) throw invalid();
    payload = input;
    path = '/plans/' + id + '/challenge/' + (change ? 'change' : 'state');
  } else if (operation === 'create') {
    if (!fields(input, ['kind', 'createRequestId', 'content']) || !requestKey(input.createRequestId)) throw invalid();
    path = '/entries';
    payload = { kind: input.kind, createRequestId: input.createRequestId, content: content(input.kind, input.content) };
  } else {
    if (!entryKey(id)) throw invalid();
    const kind = id.startsWith('plan_') ? 'meetup' : 'message';
    path = '/entries/' + id;
    if (operation === 'remove') {
      if (!fields(input, [])) throw invalid();
      method = 'DELETE'; payload = {};
    } else {
      const cancel = operation === 'cancel';
      if (!fields(input, cancel ? ['requestId', 'expectedRevision'] : ['requestId', 'expectedRevision', 'content'])
        || !requestKey(input.requestId) || !revision(input.expectedRevision) || cancel && kind !== 'meetup') throw invalid();
      payload = { requestId: input.requestId, expectedRevision: input.expectedRevision };
      if (cancel) path += '/cancel';
      else { method = 'PATCH'; payload.content = content(kind, input.content); }
    }
  }
  const body = JSON.stringify(operation === 'open' ? payload : { targetAccountId: target, ...payload });
  return { operation, id, path: base + path, method, payload, body };
}

function validatePodLabel(label) {
  if (typeof label !== 'string' || !label || [...label].length > 80 || /[\p{Cc}\p{Cf}<>]/u.test(label)
    || label !== label.normalize('NFC').trim().replace(/\s+/gu, ' ')) throw invalid();
}
function memberRow(row, feedKind, parentId) {
  if (!fields(row, ['id', 'kind', 'isMine', 'createdAt', 'updatedAt', 'revision', 'content', 'author', 'actions', ...(parentId ? ['parentId'] : [])], ['story'])
    || (feedKind ? !feedKey(row.id, feedKind) || row.kind !== feedKind : !entryKey(row.id) || row.kind !== (row.id.startsWith('plan_') ? 'meetup' : 'message'))
    || typeof row.isMine !== 'boolean' || !time(row.createdAt) || !time(row.updatedAt) || row.updatedAt < row.createdAt
    || !revision(row.revision) || !fields(row.author, ['label']) || !fields(row.actions, ['edit', 'cancel', 'remove'])
    || Object.values(row.actions).some(value => typeof value !== 'boolean')) throw invalid();
  validatePodLabel(row.author.label);
  // Canonical field order also permits semantic comparisons on mutation receipts.
  row.content = content(feedKind ? 'message' : row.kind, row.content);
  if (Object.hasOwn(row, 'story')) { if (row.kind !== 'post') throw invalid(); row.story = captureGameStory(row.story); }
  return row;
}
function receipt(state, call, status, value) {
  const { operation, payload, id } = call;
  if (status !== (operation === 'create' ? 201 : 200) || !fields(value, ['targetAccountId', 'data'])
    || value.targetAccountId !== state.target || value.data?.podId !== state.podId) throw invalid();
  const data = value.data;
  if (operation === 'attendanceState' || operation === 'changeAttendance') {
    validateAttendanceResult(data, state.podId, id);
  } else if (operation === 'blockMeetupInvitations') {
    if (!fields(data, ['podId', 'planId', 'planRevision', 'blocked']) || data.planId !== id
      || data.planRevision !== payload.planRevision || data.blocked !== true) throw invalid();
  } else if (operation === 'challengeState' || operation === 'changeChallenge') {
    if (!fields(data, ['podId', 'planId', 'planRevision', 'memberId', 'state', 'version'])
      || data.planId !== id || data.planRevision !== payload.planRevision || !memberId(data.memberId)
      || payload.memberId && data.memberId !== payload.memberId || !Number.isSafeInteger(data.version) || data.version < 0
      || !['none', ...Object.values(privateStates)].includes(data.state) || operation === 'changeChallenge'
      && (data.version !== payload.expectedVersion + 1 || data.state !== privateStates[payload.operation])) throw invalid();
  } else if (operation === 'open' || operation === 'history') {
    if (!fields(data, ['podId', 'entries', 'nextCursor']) || !Array.isArray(data.entries)
      || data.entries.length > (payload.limit ?? 20) || !validCursor(data.nextCursor, state.podId, payload.latest ? 'desc' : payload.direction ?? 'asc', payload.cursor)) throw invalid();
    for (const row of data.entries) memberRow(row);
  } else if (operation === 'remove') {
    if (!fields(data, ['podId', 'id', 'removed']) || data.id !== id || data.removed !== true) throw invalid();
  } else {
    if (!fields(data, ['podId', 'entry'])) throw invalid();
    const entry = memberRow(data.entry);
    if (!entry.isMine || (operation === 'create' ? entry.kind !== payload.kind : entry.id !== id)
      || entry.revision !== (operation === 'create' ? 1 : payload.expectedRevision + 1)
      || (operation === 'cancel' ? entry.content.status !== 'cancelled'
        : JSON.stringify(entry.content) !== JSON.stringify(payload.content))) throw invalid();
  }
  return value;
}

const feedKey = (value, kind) => typeof value === 'string' && new RegExp('^' + kind + '_[a-f0-9]{64}$').test(value);
function feedCursor(value, podId, parentId, previous) {
  if (value === null) return true;
  const prefix = parentId ? 'pc1.' : 'pf1.', direction = parentId ? 'asc' : 'desc', kind = parentId ? 'comment' : 'post';
  if (typeof value !== 'string' || value.length > 512 || !value.startsWith(prefix) || !/^[A-Za-z0-9_-]+$/.test(value.slice(4))) return false;
  try {
    const row = decodeCursor(value);
    if (!fields(row, parentId ? ['podId', 'parentId', 'direction', 'key'] : ['podId', 'direction', 'key'])
      || row.podId !== podId || row.direction !== direction || parentId && row.parentId !== parentId
      || typeof row.key !== 'string' || !new RegExp('^i_\\d{16}_' + kind + '_[a-f0-9]{64}$').test(row.key)
      || !time(Number(row.key.slice(2, 18))) || !advances(row.key, previous, direction)) return false;
    const canonical = { podId, ...(parentId ? { parentId } : {}), direction, key: row.key };
    return value === prefix + btoa(JSON.stringify(canonical)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  } catch { return false; }
}
function captureFeed(podId, target, operation, identifier, input) {
  if (!podKey(podId)) throw invalid();
  const comment = ['comments', 'createComment', 'editComment', 'removeComment'].includes(operation);
  const parentId = comment ? typeof identifier === 'string' ? identifier : identifier?.parentId : undefined;
  const id = comment ? identifier?.id : identifier;
  if (comment && !rootKey(parentId)) throw invalid();
  let path, method = 'POST', payload;
  if (operation === 'open' || operation === 'history' || operation === 'comments') {
    if (!fields(input, [], operation === 'open' ? ['limit'] : ['limit', 'cursor']) || Object.values(input).includes(undefined)
      || !Number.isInteger(input.limit ?? 20) || (input.limit ?? 20) < 1 || (input.limit ?? 20) > 20
      || !feedCursor(input.cursor ?? null, podId, parentId)) throw invalid();
    path = comment ? '/posts/' + parentId + '/comments/history' : '/' + operation; payload = { ...input };
  } else if (operation === 'create' || operation === 'createComment') {
    if (!fields(input, ['createRequestId', 'content'], comment ? [] : ['story', 'mentionMemberId']) || !requestKey(input.createRequestId)) throw invalid();
    const mention = Object.hasOwn(input, 'mentionMemberId');
    if (mention && (!memberId(input.mentionMemberId) || Object.hasOwn(input, 'story'))) throw invalid();
    path = comment ? '/posts/' + parentId + '/comments' : '/posts';
    payload = { createRequestId: input.createRequestId, content: content('message', input.content), ...(Object.hasOwn(input, 'story') ? { story: capturePodStoryIntent(input.story) } : {}),
      ...(mention ? { mentionMemberId: input.mentionMemberId } : {}) };
  } else {
    if (!feedKey(id, comment ? 'comment' : 'post')) throw invalid();
    path = comment ? '/posts/' + parentId + '/comments/' + id : '/posts/' + id;
    if (operation === 'remove' || operation === 'removeComment') {
      if (!fields(input, [])) throw invalid(); method = 'DELETE'; payload = {};
    } else {
      if (!['edit', 'editComment'].includes(operation) || !fields(input, ['requestId', 'expectedRevision', 'content'])
        || !requestKey(input.requestId) || !revision(input.expectedRevision)) throw invalid();
      method = 'PATCH'; payload = { requestId: input.requestId, expectedRevision: input.expectedRevision, content: content('message', input.content) };
    }
  }
  return { operation, id, parentId, path: '/api/competitions/pods/' + podId + '/feed' + path, method, payload,
    body: JSON.stringify(operation === 'open' ? payload : { targetAccountId: target, ...payload }) };
}
function feedRow(row, parentId, allowRemoved = false) {
  if (allowRemoved && fields(row, ['id', 'kind', 'removed']) && feedKey(row.id, 'post') && row.kind === 'post' && row.removed === true) return row;
  const kind = parentId ? 'comment' : 'post';
  if (!fields(row, ['id', 'kind', 'isMine', 'createdAt', 'updatedAt', 'revision', 'content', 'author', 'actions', ...(parentId ? ['parentId'] : [])], ['story'])
    || !feedKey(row.id, kind) || row.kind !== kind || parentId && row.parentId !== parentId) throw invalid();
  if (row.actions?.cancel !== false) throw invalid();
  return memberRow(row, kind, parentId);
}
function feedReceipt(state, call, status, value) {
  const { operation, payload, parentId, id } = call, creating = operation === 'create' || operation === 'createComment';
  if (status !== (creating ? 201 : 200) || !fields(value, ['targetAccountId', 'data'])
    || value.targetAccountId !== state.target || value.data?.podId !== state.podId) throw invalid();
  const data = value.data, extra = parentId ? ['parentId'] : [];
  if (parentId && data.parentId !== parentId) throw invalid();
  if (['open', 'history', 'comments'].includes(operation)) {
    if (!fields(data, ['podId', ...extra, ...(parentId ? ['parentRemoved'] : []), 'entries', 'nextCursor'])
      || parentId && typeof data.parentRemoved !== 'boolean' || !Array.isArray(data.entries)
      || data.entries.length > (payload.limit ?? 20) || !feedCursor(data.nextCursor, state.podId, parentId, payload.cursor)) throw invalid();
    data.entries = data.entries.map(row => feedRow(row, parentId, !parentId));
  } else if (operation === 'remove' || operation === 'removeComment') {
    if (!fields(data, ['podId', ...extra, 'id', 'removed']) || data.id !== id || data.removed !== true) throw invalid();
  } else {
    if (!fields(data, ['podId', ...extra, 'entry'])) throw invalid();
    const row = feedRow(data.entry, parentId);
    if (!row.isMine || !creating && row.id !== id || row.revision !== (creating ? 1 : payload.expectedRevision + 1)
      || JSON.stringify(row.content) !== JSON.stringify(payload.content)) throw invalid();
    if (creating && payload.story) {
      if (row.story?.kind !== (payload.story.kind ?? 'game-story')) throw invalid();
      if (payload.story.kind === 'personal-moment') {
        if (Boolean(row.story.attachment) !== Boolean(payload.story.selection)) throw invalid();
      } else {
        const selected = payload.story.fields ?? payload.story.selection?.fields ?? [];
        if (JSON.stringify(Object.keys(row.story.attachment?.facts ?? {})) !== JSON.stringify(selected)) throw invalid();
      }
    } else if (creating && row.story) throw invalid();
    data.entry = row;
  }
  return value;
}

function discussionCursor(value, podId, previous) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 512 || !/^pd1\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const row = decodeCursor(value);
    if (!fields(row, ['podId', 'direction', 'key']) || row.podId !== podId || row.direction !== 'desc'
      || typeof row.key !== 'string' || !/^i_\d{16}_(?:post|message|plan)_[a-f0-9]{64}$/.test(row.key)
      || !time(Number(row.key.slice(2, 18))) || !advances(row.key, previous, 'desc')) return false;
    return value === 'pd1.' + btoa(JSON.stringify({ podId, direction: 'desc', key: row.key })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  } catch { return false; }
}
function discussionRow(row) {
  if (row?.removed === true) {
    if (!fields(row, ['id', 'kind', 'removed']) || !rootKey(row.id)
      || row.kind !== (row.id.startsWith('plan_') ? 'meetup' : row.id.split('_')[0])) throw invalid();
    return row;
  }
  return row?.kind === 'post' ? feedRow(row) : memberRow(row);
}
const communityPodCursor = value => value === null || typeof value === 'string' && /^cp1\.[A-Za-z0-9_-]{731}$/.test(value);
export function validateCommunityPodPage(value, { targetAccountId, podId, cursor = null, previousKey = null }) {
  if (!targetKey(targetAccountId) || !podKey(podId) || !communityPodCursor(cursor)
    || previousKey !== null && (typeof previousKey !== 'string' || !/^i_\d{16}_/.test(previousKey)
      || !time(Number(previousKey.slice(2, 18))) || !rootKey(previousKey.slice(19)))
    || !fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== targetAccountId
    || !fields(value.data, ['entries', 'hasMore', 'nextCursor'])) throw invalid();
  const { entries, hasMore, nextCursor } = value.data;
  if (!Array.isArray(entries) || entries.length > 6 || hasMore !== Boolean(nextCursor)
    || !communityPodCursor(nextCursor) || nextCursor !== null && nextCursor === cursor) throw invalid();
  // The server checks the hidden physical boundary. Compare visible rows only.
  let previous = previousKey;
  const ids = new Set(previous ? [previous.slice(19)] : []);
  const rows = [];
  for (const row of entries) {
    if (!fields(row, ['podId', 'podName', 'entry']) || row.podId !== podId || row.podName !== entries[0].podName
      || row.entry?.removed === true) throw invalid();
    validatePodLabel(row.podName);
    const entry = discussionRow(structuredClone(row.entry));
    const key = 'i_' + String(entry.createdAt).padStart(16, '0') + '_' + entry.id;
    if (ids.has(entry.id) || previous && key >= previous) throw invalid();
    ids.add(entry.id);
    previous = key;
    rows.push({ podId, podName: row.podName, entry });
  }
  return { targetAccountId, data: { entries: rows, hasMore, nextCursor } };
}
const friendlyReads = new Set(['friendlyPending', 'friendlyOpen', 'friendlyContact', 'friendlyRestriction']);
const friendlyWrites = new Set(['friendlyCreate', 'friendlyReply', 'friendlyDecline', 'friendlySetContact', 'friendlySetRestriction']);
const friendlyId = value => typeof value === 'string' && /^challenge_[a-f0-9]{64}$/.test(value);
const policyRevision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requestCode = (value, represented = false) => typeof value === 'string' && (represented ? /^gc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/ : /^pc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/).test(value);
const approvalCode = (value, represented = false) => typeof value === 'string' && (represented ? /^ga1\.pod_[A-Za-z0-9_-]{1,100}\.[a-f0-9]{64}$/ : /^pa1\.pod_[A-Za-z0-9_-]{1,100}\.[a-f0-9]{64}$/).test(value);
const crossReads = new Set(['crossPreflight', 'crossReviewRequest', 'crossReviewApproval', 'crossPending', 'crossOpen']);
const crossPaths = {
  crossPreflight: 'preflight',
  crossRequest: 'request', crossReviewRequest: 'review-request', crossApprove: 'approve-request', crossRevoke: 'revoke-request',
  crossReviewApproval: 'review-approval', crossSend: 'send-approved', crossPending: 'pending', crossOpen: 'open', crossReply: 'replies', crossDecline: 'decline',
};

function friendlyCursor(value, podId, cross = false) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 768 || !/^fc1\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const decoded = decodeCursor(value);
    return fields(decoded, ['podId', 'position', ...(cross ? ['cross'] : [])]) && decoded.podId === podId && (!cross || decoded.cross === true)
      && typeof decoded.position === 'string' && /^gr1\.[A-Za-z0-9_-]+$/.test(decoded.position);
  } catch { return false; }
}

function representedCursor(value, podId) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 1400 || !/^fc2\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const row = decodeCursor(value);
    return fields(row, ['podId', 'direction', 'cursor']) && row.podId === podId && row.direction === 'pod-to-pod'
      && row.cursor !== null && friendlyCursor(row.cursor, podId, true)
      && value === 'fc2.' + btoa(JSON.stringify({ podId, direction: 'pod-to-pod', cursor: row.cursor })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  } catch { return false; }
}

function captureCross(podId, target, operation, id, input, represented = false) {
  const hasPlan = ['crossPreflight', 'crossRequest', 'crossReviewApproval', 'crossSend'].includes(operation);
  const point = ['crossOpen', 'crossReply', 'crossDecline'].includes(operation);
  const keys = {
    crossPreflight: ['planId', 'planRevision'],
    crossRequest: ['planId', 'planRevision'], crossReviewRequest: ['requestCode'], crossApprove: ['requestCode', 'expectedRevision'],
    crossRevoke: ['requestCode', 'expectedRevision'], crossReviewApproval: ['planId', 'planRevision', 'approvalCode'],
    crossSend: ['planId', 'planRevision', 'approvalCode', 'requestId'], crossPending: ['limit', 'cursor'],
    crossOpen: ['sourcePodId'], crossReply: ['sourcePodId', 'requestId', 'text'], crossDecline: ['sourcePodId', 'requestId'],
  }[operation];
  if (!fields(input, keys) || hasPlan && (!entryKey(input.planId) || !input.planId.startsWith('plan_') || !revision(input.planRevision))
    || point && (!friendlyId(id) || !podKey(input.sourcePodId))
    || operation === 'crossPreflight' && !represented
    || Object.hasOwn(input, 'requestCode') && !requestCode(input.requestCode, represented)
    || Object.hasOwn(input, 'approvalCode') && !approvalCode(input.approvalCode, represented)
    || Object.hasOwn(input, 'expectedRevision') && !policyRevision(input.expectedRevision)
    || Object.hasOwn(input, 'requestId') && !requestKey(input.requestId)
    || operation === 'crossReply' && !text(input.text, 8192, true)
    || operation === 'crossPending' && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 8 || !(represented ? representedCursor(input.cursor, podId) : friendlyCursor(input.cursor, podId, true)))) throw invalid();
  return { family: represented ? 'pod-to-pod' : 'player-to-pod', operation, id, payload: input, method: 'POST',
    path: '/api/competitions/pods/' + podId + '/conversation/' + (represented ? 'pod-to-pod' : 'player-to-pod') + '-challenges/' + (point ? id + '/' : '') + crossPaths[operation],
    body: JSON.stringify({ targetAccountId: target, ...input }) };
}

function captureFriendly(podId, target, operation, id, input) {
  let path, payload = input;
  switch (operation) {
    case 'friendlyContact':
    case 'friendlySetContact':
    case 'friendlyRestriction':
    case 'friendlySetRestriction':
      if (!memberId(id) || (friendlyReads.has(operation) ? !fields(input, [])
        : !fields(input, ['enabled', 'expectedRevision']) || typeof input.enabled !== 'boolean' || !policyRevision(input.expectedRevision))) throw invalid();
      path = '/challenge-access/' + id + (operation.endsWith('Restriction') ? '/restriction' : '/contact');
      break;
    case 'friendlyPending':
      if (!fields(input, ['limit', 'cursor']) || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 8
        || !friendlyCursor(input.cursor, podId)) throw invalid();
      path = '/friendly-challenges/pending';
      break;
    case 'friendlyCreate':
      if (!fields(input, ['planId', 'planRevision', 'memberId', 'requestId']) || !entryKey(input.planId)
        || !input.planId.startsWith('plan_') || !revision(input.planRevision) || !memberId(input.memberId) || !requestKey(input.requestId)) throw invalid();
      path = '/friendly-challenges/create';
      break;
    default:
      if (!friendlyId(id)) throw invalid();
      if (operation === 'friendlyOpen' && !fields(input, []) || operation === 'friendlyReply'
        && (!fields(input, ['requestId', 'text']) || !requestKey(input.requestId) || !text(input.text, 8192, true))
        || operation === 'friendlyDecline' && (!fields(input, ['requestId']) || !requestKey(input.requestId))) throw invalid();
      const action = { friendlyOpen: 'open', friendlyReply: 'replies', friendlyDecline: 'decline' }[operation];
      path = '/friendly-challenges/' + id + '/' + action;
  }
  return { family: 'friendly', operation, id, payload, path: '/api/competitions/pods/' + podId + '/conversation' + path,
    method: 'POST', body: JSON.stringify({ targetAccountId: target, ...payload }) };
}

function validFriendlyRole(value) { return value === 'recipient' || value === 'sender'; }
function validFriendlyReply(value) {
  return fields(value, ['id', 'text', 'createdAt', 'isMine']) && typeof value.id === 'string' && /^challenge_reply_[a-f0-9]{64}$/.test(value.id)
    && text(value.text, 8192, true) && time(value.createdAt) && typeof value.isMine === 'boolean';
}
const safeCrossPlan = plan => fields(plan, ['id', 'revision', 'content']) && entryKey(plan.id) && plan.id.startsWith('plan_') && revision(plan.revision)
  && fields(plan.content, ['title', 'startsAt', 'timeZone', 'status']) && text(plan.content.title, 160) && time(plan.content.startsAt)
  && text(plan.content.timeZone, 100) && plan.content.status === 'scheduled';
function crossReceipt(state, { operation, payload, id, family }, status, value) {
  const represented = family === 'pod-to-pod';
  const created = operation === 'crossSend' || operation === 'crossReply';
  if (status !== (created ? 201 : 200) || !fields(value, ['targetAccountId', 'data'])
    || value.targetAccountId !== state.target || value.data?.podId !== state.podId) throw invalid();
  const { data } = value, hasPlan = data.planId === payload.planId && data.planRevision === payload.planRevision;
  const hasRepresentation = represented && ['crossRequest', 'crossReviewRequest', 'crossApprove', 'crossReviewApproval', 'crossSend', 'crossOpen'].includes(operation);
  const exact = names => fields(data, ['podId', ...names, ...(hasRepresentation ? ['representation'] : [])]);
  if (hasRepresentation) {
    const view = data.representation, sourceOnly = operation === 'crossRequest';
    const namedPod = pod => fields(pod, ['id', 'name']) && podKey(pod.id) && text(pod.name, 160);
    const receiving = ['crossReviewRequest', 'crossApprove'].includes(operation);
    const sourceId = operation === 'crossOpen' ? payload.sourcePodId : receiving ? undefined : state.podId;
    const destinationId = receiving ? state.podId : payload.approvalCode?.split('.')[1];
    if (!fields(view, ['direction', 'actingSourcePodId', 'source', ...(sourceOnly ? [] : ['destination'])])
      || view.direction !== 'pod-to-pod' || !namedPod(view.source) || view.actingSourcePodId !== view.source.id
      || sourceId && view.source.id !== sourceId
      || !sourceOnly && (!namedPod(view.destination) || view.source.id === view.destination.id
        || destinationId && view.destination.id !== destinationId)
      || operation === 'crossOpen' && (data.role === 'sender' ? state.podId !== view.source.id : state.podId !== view.destination.id)
      || operation === 'crossReviewApproval' && (data.destination?.id !== view.destination.id || data.destination?.name !== view.destination.name)) throw invalid();
  }
  switch (operation) {
    case 'crossPreflight': if (!represented || !exact(['planId', 'planRevision', 'eligible']) || !hasPlan || data.eligible !== true) throw invalid(); break;
    case 'crossRequest': if (!exact(['planId', 'planRevision', 'requestCode']) || !hasPlan || !requestCode(data.requestCode, represented)) throw invalid(); break;
    case 'crossReviewRequest': if (!exact(['plan', 'enabled', 'revision']) || !safeCrossPlan(data.plan) || typeof data.enabled !== 'boolean'
      || !policyRevision(data.revision)) throw invalid(); break;
    case 'crossApprove': if (!exact(['enabled', 'revision', 'approvalCode']) || data.enabled !== true || !policyRevision(data.revision)
      || !approvalCode(data.approvalCode, represented) || data.approvalCode.split('.')[1] !== state.podId) throw invalid(); break;
    case 'crossRevoke': if (!exact(['enabled', 'revision']) || data.enabled !== false || !policyRevision(data.revision)) throw invalid(); break;
    case 'crossReviewApproval': if (!exact(['planId', 'planRevision', 'destination']) || !hasPlan || !fields(data.destination, ['id', 'name'])
      || data.destination.id !== payload.approvalCode.split('.')[1] || !text(data.destination.name, 160)) throw invalid(); break;
    case 'crossSend': if (!exact(['id', 'planId', 'planRevision']) || !hasPlan || !friendlyId(data.id)) throw invalid(); break;
    case 'crossPending': if (!exact(['items', 'nextCursor']) || !Array.isArray(data.items) || data.items.length > payload.limit
      || !(represented ? representedCursor(data.nextCursor, state.podId) : friendlyCursor(data.nextCursor, state.podId, true)) || data.nextCursor !== null && data.nextCursor === payload.cursor
      || !data.items.every(item => fields(item, ['id', 'sourcePodId', 'role', 'title', 'startsAt']) && friendlyId(item.id)
        && podKey(item.sourcePodId) && validFriendlyRole(item.role) && text(item.title, 160) && time(item.startsAt))
      || new Set(data.items.map(item => item.id)).size !== data.items.length) throw invalid(); break;
    case 'crossOpen': if (!exact(['id', 'role', 'plan', 'replies']) || data.id !== id || !validFriendlyRole(data.role) || !safeCrossPlan(data.plan)
      || !Array.isArray(data.replies) || data.replies.length > 40 || !data.replies.every(validFriendlyReply)
      || new Set(data.replies.map(item => item.id)).size !== data.replies.length) throw invalid(); break;
    case 'crossReply': if (!exact(['id', 'reply']) || data.id !== id || !validFriendlyReply(data.reply) || !data.reply.isMine || data.reply.text !== payload.text) throw invalid(); break;
    case 'crossDecline': if (!exact(['id', 'declined']) || data.id !== id || data.declined !== true) throw invalid(); break;
  }
  return value;
}
function friendlyReceipt(state, call, status, value) {
  const { operation, payload, id } = call, creating = operation === 'friendlyCreate' || operation === 'friendlyReply';
  if (status !== (creating ? 201 : 200) || !fields(value, ['targetAccountId', 'data'])
    || value.targetAccountId !== state.target || value.data?.podId !== state.podId) throw invalid();
  const { data } = value;
  const restriction = operation === 'friendlyRestriction' || operation === 'friendlySetRestriction';
  if (restriction || operation === 'friendlyContact' || operation === 'friendlySetContact') {
    if (!fields(data, ['podId', 'memberId', 'enabled', 'revision'], restriction ? [] : ['needsConfirmation']) || data.memberId !== id
      || typeof data.enabled !== 'boolean' || !policyRevision(data.revision)
      || Object.hasOwn(data, 'needsConfirmation') && (data.needsConfirmation !== true || data.enabled !== true)
      || friendlyWrites.has(operation) && data.enabled !== payload.enabled) throw invalid();
    return value;
  }
  if (operation === 'friendlyPending') {
    if (!fields(data, ['podId', 'items', 'nextCursor']) || !Array.isArray(data.items) || data.items.length > payload.limit
      || !friendlyCursor(data.nextCursor, state.podId) || data.nextCursor !== null && data.nextCursor === payload.cursor
      || !data.items.every(row => fields(row, ['id', 'role', 'memberId', 'title', 'startsAt'])
        && friendlyId(row.id) && validFriendlyRole(row.role) && memberId(row.memberId) && text(row.title, 160) && time(row.startsAt))
      || new Set(data.items.map(row => row.id)).size !== data.items.length) throw invalid();
    return value;
  }
  const base = ['podId', 'id'];
  if (!friendlyId(data.id) || operation !== 'friendlyCreate' && data.id !== id) throw invalid();
  if (operation === 'friendlyCreate' && (!fields(data, [...base, 'planId', 'planRevision'])
    || data.planId !== payload.planId || data.planRevision !== payload.planRevision)) throw invalid();
  if (operation === 'friendlyOpen') {
    if (!fields(data, [...base, 'role', 'plan', 'replies']) || !validFriendlyRole(data.role)
      || !fields(data.plan, ['id', 'revision', 'content']) || !entryKey(data.plan.id) || !data.plan.id.startsWith('plan_')
      || !revision(data.plan.revision) || data.plan.content?.status !== 'scheduled'
      || !Array.isArray(data.replies) || data.replies.length > 40 || !data.replies.every(validFriendlyReply)
      || new Set(data.replies.map(row => row.id)).size !== data.replies.length) throw invalid();
    data.plan.content = content('meetup', data.plan.content);
  }
  if (operation === 'friendlyReply' && (!fields(data, [...base, 'reply']) || !validFriendlyReply(data.reply)
    || !data.reply.isMine || data.reply.text !== payload.text)) throw invalid();
  if (operation === 'friendlyDecline' && (!fields(data, [...base, 'declined']) || data.declined !== true)) throw invalid();
  return value;
}

function captureDiscussions(podId, target, operation, identifier, input) {
  if (operation === 'open' && fields(input, ['planId', 'revision'])) {
    if (!podKey(podId) || !feedKey(input.planId, 'plan') || !revision(input.revision)) throw invalid();
    return { family: 'discussions', operation, payload: input, path: '/api/competitions/pods/' + podId + '/discussions/meetup',
      method: 'POST', body: JSON.stringify({ targetAccountId: target, ...input }) };
  }
  if (operation.startsWith('podCross')) return captureCross(podId, target, operation.replace('podCross', 'cross'), identifier, input, true);
  if (Object.hasOwn(crossPaths, operation)) return captureCross(podId, target, operation, identifier, input);
  if (friendlyReads.has(operation) || friendlyWrites.has(operation)) return captureFriendly(podId, target, operation, identifier, input);
  if (operation === 'report') {
    if (!fields(input, ['observedRevision', 'reason', 'requestId'], ['parentId'])
      || !(rootKey(identifier) && !Object.hasOwn(input, 'parentId') || feedKey(identifier, 'comment') && rootKey(input.parentId))
      || !revision(input.observedRevision) || !isPodReportReason(input.reason) || !requestKey(input.requestId)) throw invalid();
    const payload = { id: identifier, ...input };
    return { family: 'report', operation, payload, path: '/api/competitions/pods/' + podId + '/discussions/reports',
      method: 'POST', body: JSON.stringify({ targetAccountId: target, ...payload }) };
  }
  if (operation === 'open' || operation === 'history') {
    if (!podKey(podId) || !fields(input, [], operation === 'open' ? ['limit', 'firstReadable'] : ['limit', 'cursor', 'direction', 'firstReadable'])
      || Object.hasOwn(input, 'firstReadable') && (input.firstReadable !== true || (operation === 'open' ? input.limit !== 1 : !input.cursor || input.limit !== 3))
      || Object.hasOwn(input, 'direction') && input.direction !== 'desc' || Object.values(input).includes(undefined)
      || !Number.isInteger(input.limit ?? 20) || (input.limit ?? 20) < 1 || (input.limit ?? 20) > 20
      || !discussionCursor(input.cursor ?? null, podId)) throw invalid();
    const { direction, firstReadable, ...payload } = input;
    return { family: 'discussions', operation, payload, firstReadable, path: '/api/competitions/pods/' + podId + '/discussions/' + operation,
      method: 'POST', body: JSON.stringify(operation === 'open' ? payload : { targetAccountId: target, ...payload }) };
  }
  const feed = ['comments', 'createComment', 'editComment', 'removeComment'].includes(operation)
    || operation === 'create' && input.kind === 'post' || typeof identifier === 'string' && identifier.startsWith('post_');
  const body = feed && operation === 'create' ? (() => {
    if (!fields(input, ['kind', 'createRequestId', 'content'], ['story', 'mentionMemberId'])) throw invalid();
    return { createRequestId: input.createRequestId, content: input.content, ...(Object.hasOwn(input, 'story') ? { story: input.story } : {}),
      ...(Object.hasOwn(input, 'mentionMemberId') ? { mentionMemberId: input.mentionMemberId } : {}) };
  })() : input;
  return { ...(feed ? captureFeed : capture)(podId, target, operation, identifier, body), family: feed ? 'feed' : 'group' };
}
function discussionReceipt(state, call, status, value) {
  if (call.operation === 'open' && call.payload.planId) {
    if (status !== 200 || !fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== state.target
      || !fields(value.data, ['podId', 'entry']) || value.data.podId !== state.podId) throw invalid();
    const entry = memberRow(value.data.entry);
    if (entry.kind !== 'meetup' || entry.id !== call.payload.planId || entry.revision !== call.payload.revision
      || entry.content.status !== 'scheduled') throw invalid();
    return { targetAccountId: state.target, data: { podId: state.podId, entries: [entry], nextCursor: null } };
  }
  const includeFollowing = call.operation === 'open' && call.firstReadable;
  if (status !== 200 || !fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== state.target
    || !fields(value.data, ['podId', 'entries', 'nextCursor'], includeFollowing ? ['following'] : []) || value.data.podId !== state.podId
    || !Array.isArray(value.data.entries) || value.data.entries.length > (call.payload.limit ?? 20)
    || !discussionCursor(value.data.nextCursor, state.podId, call.payload.cursor)) throw invalid();
  value.data.entries = value.data.entries.map(discussionRow);
  if (new Set(value.data.entries.map(row => row.id)).size !== value.data.entries.length) throw invalid();
  if (Object.hasOwn(value.data, 'following')) {
    const { entries, nextCursor, following } = value.data;
    if (!nextCursor || entries.some(row => !row.removed) || !fields(following, ['entries', 'nextCursor'])
      || !Array.isArray(following.entries) || following.entries.length > 3
      || !discussionCursor(following.nextCursor, state.podId, nextCursor)) throw invalid();
    following.entries = following.entries.map(discussionRow);
    if (following.entries.slice(0, -1).some(row => !row.removed)
      || new Set([...entries, ...following.entries].map(row => row.id)).size !== entries.length + following.entries.length) throw invalid();
  }
  return value;
}

// Only known status/code pairs are meaningful. Dependency messages and private
// details never become client error text.
const codesByStatus = {
  400: ['GROUP_HTTP_INPUT', 'ACCOUNT_INPUT', 'GROUP_SERVICE_INPUT', 'GROUP_CONTENT_INPUT', 'GROUP_REGISTRY_INPUT', 'GAME_STORY_INPUT', 'DECK_NOTE_INPUT'],
  401: ['GROUP_AUTH_REQUIRED'], 403: ['COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'GROUP_CONTENT_ATTENDANCE_ACCESS'],
  404: ['GROUP_ROUTE_UNAVAILABLE', 'COMPETITION_NOT_FOUND', 'POD_DELETED', 'GROUP_CONTENT_UNAVAILABLE', 'GAME_STORY_UNAVAILABLE', 'DECK_NOTE_UNAVAILABLE'],
  405: ['GROUP_HTTP_METHOD'], 409: ['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'GROUP_RESPONSE_UNAVAILABLE',
    'GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_ERASED', 'GROUP_CONTENT_ABORTED', 'GROUP_CONTENT_LIMIT', 'GROUP_CONTENT_ATTENDANCE_FULL', 'GROUP_REGISTRY_CLOSED', 'GROUP_REGISTRY_LIMIT', 'GAME_STORY_CONFLICT', 'DECK_NOTE_CONFLICT'],
  413: ['GROUP_HTTP_BODY_TOO_LARGE'], 415: ['GROUP_HTTP_MEDIA_TYPE'], 429: ['GROUP_HTTP_RATE_LIMIT'],
  503: ['GROUP_HTTP_UNAVAILABLE', 'GROUP_SERVICE_UNAVAILABLE', 'ACCOUNT_UNAVAILABLE', 'GROUP_CONTENT_STORAGE', 'GROUP_REGISTRY_STORAGE', 'GAME_STORY_SOURCE_UNAVAILABLE', 'DECK_NOTE_SOURCE_UNAVAILABLE'],
};
const lostAccess = new Set(['GROUP_AUTH_REQUIRED', 'COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'POD_DELETED',
  'COMPETITION_NOT_FOUND', 'ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED', 'GROUP_REGISTRY_CLOSED']);
function responseError(status, value) {
  if (!Number.isInteger(status) || !fields(value, ['error']) || !fields(value.error, ['code', 'message'])
    || !codesByStatus[status]?.includes(value.error.code) || !text(value.error.message, 512)) return null;
  const code = value.error.code;
  const message = code === 'GROUP_CONTENT_ABORTED' ? 'That reply wasn’t saved. Send it again.'
    : lostAccess.has(code) ? 'Conversation access changed. Open the Pod again to check access.'
    : status === 429 ? 'Too many requests. Try again later.'
      : status === 409 || status === 404 ? 'Check the current conversation before making another change.'
        : status === 503 ? messages.POD_GROUP_UNAVAILABLE : messages.POD_GROUP_INPUT;
  return new RequestError(code, message);
}

// Updates hands the validated selection directly to this transport. Keep its
// server receipt separate from every DTO, bound to the exact account lease.
const selectedAudience = new WeakMap();
const validAudience = token => typeof token === 'string' && /^[A-Za-z0-9_-]{1,6144}$/.test(token);
export function attachSelectedAudience(value, lease, token) {
  if (!validAudience(token)) throw invalid();
  selectedAudience.set(value, { lease, podId: value.data.podId ?? value.data.reference?.podId, token });
}

export function validateSelectedFriendlyChallenge(value, target) {
  if (!fields(value, ['targetAccountId', 'data']) || !targetKey(target) || value.targetAccountId !== target
    || !fields(value.data, ['kind', 'podId', 'challengeId']) || value.data.kind !== 'pod-friendly-challenge'
    || !podKey(value.data.podId) || !friendlyId(value.data.challengeId)) throw invalid();
  return structuredClone(value);
}

export function validateSelectedInvitation(value, target) {
  if (!fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !fields(value.data, ['kind', 'podId', 'planId', 'planRevision', 'invitationId', 'entry', 'participation'])) throw invalid();
  const data = value.data, entry = memberRow(structuredClone(data.entry)), participation = data.participation;
  if (data.kind !== 'pod-invitation' || !podKey(data.podId) || !entryKey(data.planId) || typeof data.invitationId !== 'string'
    || !/^inv_[a-f0-9]{64}$/.test(data.invitationId) || entry.kind !== 'meetup' || entry.content.status !== 'scheduled'
    || entry.isMine || Object.values(entry.actions).some(Boolean) || entry.id !== data.planId || entry.revision !== data.planRevision
    || !fields(participation, ['memberId', 'state', 'version']) || !memberId(participation.memberId) || !Number.isSafeInteger(participation.version)
    || participation.version < 1 || !['invited', 'interested', 'declined'].includes(participation.state)) throw invalid();
  return { targetAccountId: target, data: { ...data, entry, participation: { ...participation } } };
}
export function validateSelectedMeetupAnnouncement(value, target) {
  if (!fields(value, ['targetAccountId', 'data']) || !targetKey(target) || value.targetAccountId !== target
    || !fields(value.data, ['kind', 'podId', 'planId', 'entry'])) throw invalid();
  const data = value.data, entry = memberRow(structuredClone(data.entry));
  if (data.kind !== 'pod-meetup-announcement' || !podKey(data.podId) || entry.id !== data.planId
    || entry.kind !== 'meetup' || entry.content.status !== 'scheduled' || entry.isMine) throw invalid();
  return { targetAccountId: target, data: { ...data, entry } };
}
export function validateSelectedMention(value, target) {
  if (!fields(value, ['targetAccountId', 'data']) || !targetKey(target) || value.targetAccountId !== target
    || !fields(value.data, ['kind', 'podId', 'postId', 'entry'])) throw invalid();
  const data = value.data, entry = feedRow(structuredClone(data.entry));
  if (data.kind !== 'pod-mention' || !podKey(data.podId) || entry.id !== data.postId || entry.kind !== 'post' || entry.isMine) throw invalid();
  return { targetAccountId: target, data: { ...data, entry } };
}
function validateVenueMeetup(value, target) {
  if (!fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== target || !fields(value.data, ['reference', 'entry'])) throw invalid();
  const { reference } = value.data, entry = memberRow(structuredClone(value.data.entry));
  if (!fields(reference, ['podId', 'planId', 'revision']) || !podKey(reference.podId) || entry.kind !== 'meetup'
    || entry.id !== reference.planId || entry.revision !== reference.revision || entry.content.status !== 'scheduled') throw invalid();
  return { targetAccountId: target, data: { podId: reference.podId, entry } };
}
export function validateSelectedReplyWindow(value, target) {
  if (!fields(value, ['targetAccountId', 'data']) || !targetKey(target) || value.targetAccountId !== target
    || !fields(value.data, ['podId', 'parentId', 'selectedReplyId', 'root', 'parentRemoved', 'entries', 'nextCursor'])) throw invalid();
  const data = value.data;
  if (!podKey(data.podId) || !feedKey(data.parentId, 'post') || !feedKey(data.selectedReplyId, 'comment')
    || data.root?.id !== data.parentId || typeof data.parentRemoved !== 'boolean' || !Array.isArray(data.entries)
    || data.entries.length < 1 || data.entries.length > 5 || data.entries[0]?.id !== data.selectedReplyId
    || !feedCursor(data.nextCursor, data.podId, data.parentId)) throw invalid();
  const root = discussionRow(data.root), entries = data.entries.map(row => feedRow(row, data.parentId));
  if ((root.removed === true) !== data.parentRemoved) throw invalid();
  let previous; const ids = new Set();
  for (const row of entries) {
    const key = `i_${String(row.createdAt).padStart(16, '0')}_${row.id}`;
    if (ids.has(row.id) || previous !== undefined && key <= previous) throw invalid(); ids.add(row.id); previous = key;
  }
  if (data.nextCursor !== null) {
    const progress = decodeCursor(data.nextCursor).key, selectedKey = `i_${String(entries[0].createdAt).padStart(16, '0')}_${data.selectedReplyId}`;
    if (progress < previous || progress <= selectedKey) throw invalid();
  }
  return structuredClone({ targetAccountId: target, data: { ...data, root, entries } });
}

async function readLiveFrames(reader, stillHere, receive, frameLimit) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  while (stillHere()) {
    const { value, done } = await reader.read();
    if (!stillHere() || done) return;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n\n')) !== -1) {
      if (cut > frameLimit) throw invalid();
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (frame.startsWith(':') && !frame.includes('\n')) continue;
      if (!frame.startsWith('data:') || frame.includes('\n')) throw invalid();
      const event = JSON.parse(frame.slice(5));
      if (!stillHere() || receive(event) === false) return;
    }
    if (buffer.length > frameLimit) throw invalid();
  }
}

// The host supplies its existing paired account access reader, token getter and
// exact lease guard. Each open owns one view and at most one unresolved mutation.
function createPodRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl } = {}, feed = false) {
  const discussions = feed === 'discussions';
  if ([getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl].some(fn => typeof fn !== 'function')) {
    throw new RequestError('POD_GROUP_UNAVAILABLE');
  }
  let active;
  function retire(state) {
    if (active === state) active = undefined;
    state?.audience.clear();
    if (state) { state.live?.close(); state.friendlyLive?.close(); state.ready = false; state.attempt = state.friendlyAttempt = state.crossAttempt = state.podCrossAttempt = null; state.lease = null; }
  }
  function current(state) {
    const lease = state.lease;
    if (active !== state || !lease) return false;
    try {
      return isAccountAccessCurrent(lease) === true && lease.status === 'authorized'
        && lease.uid === state.uid && lease.targetAccountId === state.target
        && lease.sessionKey === state.sessionKey && lease.hostEpoch === state.hostEpoch
        && lease.profileEpoch === state.profileEpoch && lease.viewGeneration === state.viewGeneration
        && active === state && state.lease === lease;
    } catch { return false; }
  }
  function requireCurrent(state) {
    if (!current(state)) { retire(state); throw new RequestError('POD_GROUP_STALE'); }
  }
  // Receipts cover all pages seen in this visit, including the timeline
  // behind a replies panel. Keep them out of both row DTOs and write bodies.
  // Once this visit receives a receipt, a missing one would silently leave
  // a later page or live row outside cross-worker checks.
  function rememberAudience(state, token) {
    if (state.audience.has(token)) return false;
    if (!validAudience(token)
      || state.audience.size >= 256 || JSON.stringify([...state.audience, token]).length > 30 * 1024) {
      if (state.live) state.live.denied();
      else retire(state);
      throw invalid();
    }
    state.audience.add(token);
    return true;
  }
  function trackSelection(state, selection) {
    requireCurrent(state);
    const receipt = selectedAudience.get(selection);
    if (!receipt && !state.audience.size) return;
    if (receipt && (receipt.lease !== state.lease || receipt.podId !== state.podId || selection.targetAccountId !== state.target)) throw invalid();
    if (rememberAudience(state, receipt?.token)) state.live?.rebind();
    requireCurrent(state);
  }
  const sourceReads = new Set(['gameStorySources', 'personalMomentSources', 'deckFieldNoteSources']);
  const attemptFor = call => call.family === 'pod-to-pod' ? 'podCrossAttempt' : call.family === 'player-to-pod' ? 'crossAttempt' : call.family === 'friendly' ? 'friendlyAttempt' : 'attempt';
  async function send(state, call, attempt) {
    const attemptField = attemptFor(call);
    let dispatched = false, failure, terminal = false;
    try {
      requireCurrent(state);
      let token;
      try { token = await getAccountToken(state.lease); }
      catch (cause) {
        requireCurrent(state);
        if (['ACCOUNT_RECOVERY_STALE', 'ACCOUNT_SESSION_CHANGED', 'ACCOUNT_SESSION_DISPOSED'].includes(cause?.code)) {
          failure = new RequestError('POD_GROUP_STALE'); terminal = true;
        } else if (cause?.status === 401 || cause?.code === 'ACCOUNT_RECOVERY_BLOCKED') {
          failure = new RequestError('POD_GROUP_AUTH'); terminal = true;
        }
        throw cause;
      }
      requireCurrent(state);
      if (typeof token !== 'string' || !token.trim()) {
        terminal = true; failure = new RequestError('POD_GROUP_AUTH'); throw failure;
      }
      const options = { method: call.method, cache: 'no-store', mode: 'same-origin', credentials: 'omit', redirect: 'error',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-pod-story-representation': '3' }, body: call.body };
      if (call.firstReadable) options.headers['x-pod-first-readable'] = '1';
      const contentRead = ['open', 'history', 'comments'].includes(call.operation);
      if (contentRead) options.headers['x-pod-audience'] = '1';
      requireCurrent(state);
      dispatched = true;
      const response = await fetchImpl(call.path, options);
      requireCurrent(state);
      const raw = await response.text();
      requireCurrent(state);
      // 20 maximal canonical rows, including JSON escaping, fit below this cap.
      if (typeof raw !== 'string' || raw.length > 512 * 1024) throw invalid();
      const value = JSON.parse(raw);
      requireCurrent(state);
      const status = response.status;
      if (sourceReads.has(call.operation) && status === 201) throw invalid();
      if (status !== 200 && status !== 201) {
        const known = responseError(status, value);
        if (known && !(attempt && status === 503)) {
          failure = known.code === 'GROUP_AUTH_REQUIRED' ? new RequestError('POD_GROUP_AUTH') : known;
          terminal = lostAccess.has(known.code);
        }
        throw invalid();
      }
      const context = { targetAccountId: state.target, podId: state.podId, ...call.payload };
      let data;
      if (call.family === 'deck-source') data = validateDeckNotePage(value, context);
      else if (sourceReads.has(call.operation)) {
        const validate = call.family === 'moment-source' ? validatePersonalMomentSources : validateGameStorySources;
        data = await validate(value, context, () => requireCurrent(state));
      } else if (call.family === 'report') {
        if (status !== 200) throw invalid();
        data = validatePodReportResult(value, { podId: state.podId, accountId: state.target, operation: 'report' });
      } else if (call.family === 'friendly') data = friendlyReceipt(state, call, status, value);
      else if (['player-to-pod', 'pod-to-pod'].includes(call.family)) data = crossReceipt(state, call, status, value);
      else data = (call.family === 'discussions' ? discussionReceipt : call.family === 'group' ? receipt : feed ? feedReceipt : receipt)(state, call, status, value);
      requireCurrent(state);
      if (contentRead) {
        const audience = response.headers?.get?.('x-pod-audience');
        if ((audience != null || state.audience.size) && rememberAudience(state, audience)) state.live?.rebind();
        requireCurrent(state);
      }
      if (attempt && state[attemptField] === attempt) state[attemptField] = null;
      if (call.operation === 'open') state.ready = true;
      return data;
    } catch {
      requireCurrent(state);
      const unknown = Boolean(attempt && dispatched && !failure);
      if (terminal || call.operation === 'open') retire(state);
      // A stale block replay could restore a block the owner has since removed.
      else if (call.operation === 'blockMeetupInvitations') state.attempt = null;
      else if (attempt && state[attemptField] === attempt) {
        // A token or HTTP admission denial cannot settle a previous ambiguous write.
        attempt.inFlight = false;
        if (unknown) attempt.unknown = true;
        else if (!attempt.unknown || (dispatched && !failure?.code.startsWith('GROUP_HTTP_')
          && failure?.code !== 'GROUP_ROUTE_UNAVAILABLE')) state[attemptField] = null;
      }
      throw failure ?? new RequestError(unknown ? 'POD_GROUP_UNKNOWN' : 'POD_GROUP_UNAVAILABLE');
    }
  }
  function prepare(state, operation, id, input) {
    if (operation === 'deckFieldNoteSources') {
      const payload = captureDeckNotePage(input);
      return { family: 'deck-source', operation, payload, path: '/api/competitions/pods/' + state.podId + '/feed/deck-field-note-sources',
        method: 'POST', body: JSON.stringify({ targetAccountId: state.target, ...payload }) };
    }
    if (sourceReads.has(operation)) {
      if (!fields(input, [], ['limit', 'cursor']) || !Number.isInteger(input.limit ?? 20) || (input.limit ?? 20) < 1 || (input.limit ?? 20) > 20
        || input.cursor != null && (typeof input.cursor !== 'string' || input.cursor.length > 1024 || !/^gs2\.[A-Za-z0-9_-]+$/.test(input.cursor))) throw invalid();
      const payload = { limit: input.limit ?? 20, cursor: input.cursor ?? null };
      return { family: operation === 'personalMomentSources' ? 'moment-source' : 'game-source', operation, payload, path: '/api/competitions/pods/' + state.podId + '/feed/' + (operation === 'personalMomentSources' ? 'personal-moment-sources' : 'game-story-sources'), method: 'POST', body: JSON.stringify({ targetAccountId: state.target, ...payload }) };
    }
    try { return (discussions ? captureDiscussions : feed ? captureFeed : capture)(state.podId, state.target, operation, id, structuredClone(input)); }
    catch { throw invalid(); }
  }
  async function start(state, operation, id, input) {
    requireCurrent(state);
    if (!state.ready) throw new RequestError('POD_GROUP_BUSY');
    let call;
    try { call = prepare(state, operation, id, input); } finally { requireCurrent(state); }
    if (sourceReads.has(operation) || friendlyReads.has(operation) || crossReads.has(call.operation)
      || ['history', 'comments', 'challengeState', 'attendanceState'].includes(operation)) return send(state, call);
    const attemptField = attemptFor(call);
    if (state[attemptField]) throw new RequestError('POD_GROUP_BUSY');
    const attempt = { call, inFlight: true, unknown: false };
    state[attemptField] = attempt;
    return send(state, call, attempt);
  }
  async function retry(state, attemptField = 'attempt') {
    requireCurrent(state);
    const attempt = state[attemptField];
    if (!attempt) throw new RequestError('POD_GROUP_BUSY', 'There is no saved request to retry in this conversation.');
    if (attempt.inFlight || !attempt.unknown) throw new RequestError('POD_GROUP_BUSY');
    attempt.inFlight = true;
    return send(state, attempt.call, attempt);
  }
  function subscribe(state, scope, hooks) {
    requireCurrent(state);
    if (!state.ready || !fields(scope, [], feed ? ['parentId'] : [])
      || Object.hasOwn(scope, 'parentId') && !rootKey(scope.parentId)
      || ['onEntry', 'onMissed', 'onClosed'].some(key => typeof hooks?.[key] !== 'function')) throw invalid();
    const invitation = state.selected === 'invitation';
    // Older workers may omit receipts. Wait for a receipt, including one
    // delivered by a later "Check invitation" on another worker.
    let awaitingReceipt = invitation && !state.audience.size;
    const { parentId } = scope, { onEntry, onMissed, onClosed } = hooks;
    const url = '/api/competitions/pods/' + state.podId + (discussions ? '/discussions/events' : feed ? '/feed/events' : '/conversation/events');
    state.live?.close();
    let controller, reconnect, delay = 1000, sent = false;
    const live = { denied, rebind() {
      if (awaitingReceipt && stillHere()) { awaitingReceipt = false; void connect(); return; }
      // A pending token lookup or a scheduled reconnect already takes the
      // latest snapshot. Replace only a connection that sent an older body.
      if (!sent || !stillHere()) return;
      controller.abort();
      void connect();
      onMissed();
    }, close() {
      if (state.live !== live) return;
      state.live = null;
      clearTimeout(reconnect);
      controller?.abort();
    } };
    state.live = live;
    function denied() {
      if (state.live !== live) return;
      live.close();
      try { onClosed(); } finally { retire(state); }
    }
    function stillHere() {
      if (state.live !== live) return false;
      if (current(state)) return true;
      denied();
      return false;
    }
    async function connect() {
      if (!stillHere()) return;
      const connection = controller = new AbortController();
      const connected = () => controller === connection && stillHere();
      sent = false;
      let reader;
      try {
        const token = await getAccountToken(state.lease);
        if (!connected()) return;
        if (typeof token !== 'string' || !token.trim()) { denied(); return; }
        const body = JSON.stringify({ targetAccountId: state.target, ...(parentId ? { parentId } : {}),
          ...(invitation ? { watchPlan: { id: state.planId, revision: state.planRevision } } : {}),
          ...(state.audience.size ? { audience: [...state.audience] } : {}) });
        sent = true;
        const response = await fetchImpl(url, { method: 'POST', cache: 'no-store', mode: 'same-origin',
          credentials: 'omit', redirect: 'error', signal: connection.signal, body,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'text/event-stream',
            'x-pod-story-representation': '3', 'x-pod-audience': '1' } });
        if (!connected()) return;
        if (response.status !== 200) {
          if (state.audience.size || response.status === 401 || response.status === 403) { denied(); return; }
          const raw = await response.text();
          if (!connected()) return;
          const error = raw.length <= 4096 && responseError(response.status, JSON.parse(raw));
          if (error && (lostAccess.has(error.code) || error.code === 'GROUP_CONTENT_UNAVAILABLE')) { denied(); return; }
          throw invalid();
        }
        if (response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream') {
          if (state.audience.size) { denied(); return; }
          throw invalid();
        }
        reader = response.body.getReader();
        let ready = false;
        await readLiveFrames(reader, connected, event => {
          if (plain(event) && Object.hasOwn(event, 'audience')
            && (!ready || event.type !== 'entry' || !fields(event, ['type', 'entry', 'audience']))) { denied(); return false; }
          if (fields(event, ['type']) && event.type === 'closed') { denied(); return false; }
          if (!ready && fields(event, ['type']) && event.type === 'ready') { ready = true; delay = 1000; return; }
          if (!ready) throw invalid();
          if (fields(event, ['type']) && event.type === 'missed') { onMissed(); return; }
          if (!fields(event, ['type', 'entry'], ['audience']) || event.type !== 'entry') throw invalid();
          // Updates shows a single invitation. Never deliver other rows or
          // carry their authors into a refreshed invitation subscription.
          if (invitation) {
            if (event.entry?.id !== state.planId) return;
            if (!validAudience(event.audience) || event.entry.kind !== 'meetup'
              || event.entry.revision !== state.planRevision || event.entry.content?.status !== 'scheduled') {
              denied(); return false;
            }
            return;
          }
          const row = discussions ? event.entry?.kind === 'comment' ? feedRow(event.entry, parentId) : discussionRow(event.entry)
            : feed ? feedRow(event.entry, event.entry?.kind === 'comment' ? parentId : undefined) : memberRow(event.entry);
          if (state.audience.size || Object.hasOwn(event, 'audience')) rememberAudience(state, event.audience);
          if (connected()) onEntry(row);
        }, 65536 + 6160);
      } catch (error) {
        if (!connected()) return;
        if (error?.status === 401 || ['ACCOUNT_RECOVERY_BLOCKED', 'ACCOUNT_RECOVERY_STALE',
          'ACCOUNT_SESSION_CHANGED', 'ACCOUNT_SESSION_DISPOSED'].includes(error?.code)) { denied(); return; }
      } finally {
        if (controller === connection) sent = false;
        connection.abort();
        reader?.releaseLock();
      }
      if (!connected()) return;
      if (invitation) { denied(); return; }
      onMissed();
      if (!connected()) return;
      reconnect = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    }
    if (!awaitingReceipt) void connect();
    return { close: live.close };
  }
  function subscribeFriendly(state, id, hooks) {
    requireCurrent(state);
    if (!state.ready || !friendlyId(id)
      || ['onReady', 'onRefresh', 'onClosed', 'onUnavailable'].some(key => typeof hooks?.[key] !== 'function')) throw invalid();
    state.friendlyLive?.close();
    const controller = new AbortController();
    const lease = { close() {
      if (state.friendlyLive !== lease) return;
      state.friendlyLive = null;
      controller.abort();
    } };
    state.friendlyLive = lease;
    const stillHere = () => state.friendlyLive === lease && current(state);
    function finish(callback) {
      if (!stillHere()) return;
      lease.close();
      callback();
    }
    void (async () => {
      let reader;
      try {
        const token = await getAccountToken(state.lease);
        if (!stillHere()) return;
        if (typeof token !== 'string' || !token.trim()) { finish(hooks.onUnavailable); return; }
        const path = '/api/competitions/pods/' + state.podId + '/conversation/friendly-challenges/' + id + '/events';
        const response = await fetchImpl(path, { method: 'POST', cache: 'no-store', mode: 'same-origin',
          credentials: 'omit', redirect: 'error', signal: controller.signal, body: JSON.stringify({ targetAccountId: state.target }),
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'text/event-stream' } });
        if (!stillHere()) return;
        if (response.status !== 200) {
          if (response.status === 401) { finish(hooks.onUnavailable); return; }
          if (response.status === 403) { finish(hooks.onClosed); return; }
          const raw = await response.text();
          if (!stillHere()) return;
          const error = raw.length <= 4096 && responseError(response.status, JSON.parse(raw));
          if (error && (lostAccess.has(error.code) || error.code === 'GROUP_CONTENT_UNAVAILABLE')) { finish(hooks.onClosed); return; }
          throw invalid();
        }
        if (response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream') throw invalid();
        reader = response.body.getReader();
        let ready = false;
        await readLiveFrames(reader, stillHere, event => {
          if (!fields(event, ['type'])) throw invalid();
          if (event.type === 'closed') { finish(hooks.onClosed); return false; }
          if (!ready && event.type === 'ready') { ready = true; hooks.onReady(); return; }
          if (!ready || event.type !== 'refresh') throw invalid();
          hooks.onRefresh();
        }, 512);
      } catch (error) {
        if (['ACCOUNT_RECOVERY_BLOCKED', 'ACCOUNT_RECOVERY_STALE', 'ACCOUNT_SESSION_CHANGED',
          'ACCOUNT_SESSION_DISPOSED'].includes(error?.code)) { finish(hooks.onClosed); return; }
      } finally {
        controller.abort();
        reader?.releaseLock();
      }
      finish(hooks.onUnavailable);
    })();
    return lease;
  }

  async function begin(state, options, providedLease, selection) {
    try {
      const lease = state.selected ? providedLease : getAccountAccess();
      if (active !== state) throw new RequestError('POD_GROUP_STALE');
      if (lease?.status !== 'authorized' || !targetKey(lease.targetAccountId)
        || typeof lease.uid !== 'string' || !lease.uid || !lease.sessionKey || typeof lease.sessionKey !== 'object'
        || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(Number.isSafeInteger)) throw new RequestError('POD_GROUP_AUTH');
      Object.assign(state, { lease, target: lease.targetAccountId, uid: lease.uid, sessionKey: lease.sessionKey,
        hostEpoch: lease.hostEpoch, profileEpoch: lease.profileEpoch, viewGeneration: lease.viewGeneration });
      if (state.selected) {
        requireCurrent(state);
        const validate = state.selected === 'invitation' ? validateSelectedInvitation
          : state.selected === 'meetup-announcement' ? validateSelectedMeetupAnnouncement
            : state.selected === 'venue-meetup' ? validateVenueMeetup
              : state.selected === 'friendly-challenge' ? validateSelectedFriendlyChallenge
                : state.selected === 'mention' ? validateSelectedMention : validateSelectedReplyWindow;
        const saved = validate(selection, state.target);
        requireCurrent(state); state.podId = saved.data.podId; state.ready = true;
        if (state.selected === 'invitation') {
          state.planId = saved.data.planId;
          state.planRevision = saved.data.planRevision;
        }
        trackSelection(state, selection);
        const entries = state.selected === 'friendly-challenge' ? [] : [saved.data.entry ?? saved.data.root];
        return { targetAccountId: state.target, data: { podId: state.podId, entries, nextCursor: null } };
      }
      let call;
      try { call = prepare(state, 'open', undefined, options); } finally { requireCurrent(state); }
      return send(state, call);
    } catch (cause) {
      const stale = active !== state;
      retire(state);
      throw stale ? new RequestError('POD_GROUP_STALE') : cause instanceof RequestError ? cause : new RequestError('POD_GROUP_UNAVAILABLE');
    }
  }
  function makeView(podId, options = {}, providedLease, selection, selected = false) {
    retire(active);
    const state = { podId, ready: false, attempt: null, selected, audience: new Set() };
    active = state;
    return Object.freeze({
      opened: begin(state, options, providedLease, selection),
      ...(selected ? { trackSelection: fresh => trackSelection(state, fresh) } : {}),
      subscribe: (scope, hooks) => subscribe(state, scope, hooks),
      history: (page = {}) => start(state, 'history', undefined, page),
      create: input => start(state, 'create', undefined, input),
      ...(feed ? {
        gameStorySources: (page = {}) => start(state, 'gameStorySources', undefined, page),
        personalMomentSources: (page = {}) => start(state, 'personalMomentSources', undefined, page),
        deckFieldNoteSources: (page = {}) => start(state, 'deckFieldNoteSources', undefined, page),
      } : {}),
      edit: (id, input) => start(state, 'edit', id, input),
      ...(feed ? {
        comments: (parentId, page = {}) => start(state, 'comments', parentId, page),
        createComment: (parentId, input) => start(state, 'createComment', parentId, input),
        editComment: (parentId, id, input) => start(state, 'editComment', { parentId, id }, input),
        removeComment: (parentId, id) => start(state, 'removeComment', { parentId, id }, {}),
      } : {}),
      ...(!feed || discussions ? {
        cancel: (id, input) => start(state, 'cancel', id, input),
        challengeState: (id, input) => start(state, 'challengeState', id, input),
        changeChallenge: (id, input) => start(state, 'changeChallenge', id, input),
        blockMeetupInvitations: (id, input) => start(state, 'blockMeetupInvitations', id, input),
      } : {}),
      ...(discussions ? {
        attendanceState: id => start(state, 'attendanceState', id, {}),
        changeAttendance: (id, input) => start(state, 'changeAttendance', id, input),
        report: (id, input) => start(state, 'report', id, input),
        friendly: Object.freeze({
          subscribe: (id, hooks) => subscribeFriendly(state, id, hooks),
          pending: (cursor = null, limit = 6) => start(state, 'friendlyPending', undefined, { cursor, limit }),
          contact: id => start(state, 'friendlyContact', id, {}),
          setContact: (id, input) => start(state, 'friendlySetContact', id, input),
          restriction: id => start(state, 'friendlyRestriction', id, {}),
          setRestriction: (id, input) => start(state, 'friendlySetRestriction', id, input),
          create: input => start(state, 'friendlyCreate', undefined, input),
          open: id => start(state, 'friendlyOpen', id, {}),
          reply: (id, input) => start(state, 'friendlyReply', id, input),
          decline: (id, input) => start(state, 'friendlyDecline', id, input),
          retry: () => retry(state, 'friendlyAttempt'),
          hasUncertain: () => state.friendlyAttempt?.unknown === true,
          discardClosed(id) {
            if (state.friendlyAttempt?.call.id === id) state.friendlyAttempt = null;
          },
        }),
        playerToPod: Object.freeze({
          request: input => start(state, 'crossRequest', undefined, input),
          reviewRequest: requestCode => start(state, 'crossReviewRequest', undefined, { requestCode }),
          approve: (requestCode, expectedRevision) => start(state, 'crossApprove', undefined, { requestCode, expectedRevision }),
          revoke: (requestCode, expectedRevision) => start(state, 'crossRevoke', undefined, { requestCode, expectedRevision }),
          reviewApproval: input => start(state, 'crossReviewApproval', undefined, input),
          send: input => start(state, 'crossSend', undefined, input),
          pending: (cursor = null, limit = 6) => start(state, 'crossPending', undefined, { cursor, limit }),
          open: (id, sourcePodId) => start(state, 'crossOpen', id, { sourcePodId }),
          reply: (id, sourcePodId, input) => start(state, 'crossReply', id, { sourcePodId, ...input }),
          decline: (id, sourcePodId, input) => start(state, 'crossDecline', id, { sourcePodId, ...input }),
          retry: () => retry(state, 'crossAttempt'),
          hasUncertain: () => state.crossAttempt?.unknown === true,
          discardClosed(id) { if (state.crossAttempt?.call.id === id) state.crossAttempt = null; },
        }),
        podToPod: Object.freeze({
          preflight: input => start(state, 'podCrossPreflight', undefined, input),
          request: input => start(state, 'podCrossRequest', undefined, input),
          reviewRequest: requestCode => start(state, 'podCrossReviewRequest', undefined, { requestCode }),
          approve: (requestCode, expectedRevision) => start(state, 'podCrossApprove', undefined, { requestCode, expectedRevision }),
          revoke: (requestCode, expectedRevision) => start(state, 'podCrossRevoke', undefined, { requestCode, expectedRevision }),
          reviewApproval: input => start(state, 'podCrossReviewApproval', undefined, input),
          send: input => start(state, 'podCrossSend', undefined, input),
          pending: (cursor = null, limit = 6) => start(state, 'podCrossPending', undefined, { cursor, limit }),
          open: (id, sourcePodId) => start(state, 'podCrossOpen', id, { sourcePodId }),
          reply: (id, sourcePodId, input) => start(state, 'podCrossReply', id, { sourcePodId, ...input }),
          decline: (id, sourcePodId, input) => start(state, 'podCrossDecline', id, { sourcePodId, ...input }),
          retry: () => retry(state, 'podCrossAttempt'),
          hasUncertain: () => state.podCrossAttempt?.unknown === true,
          discardClosed(id) { if (state.podCrossAttempt?.call.id === id) state.podCrossAttempt = null; },
        }),
      } : {}),
      remove: (id, input = {}) => start(state, 'remove', id, input),
      retry: () => retry(state),
      isCurrent() {
        if (current(state)) return true;
        retire(state);
        return false;
      },
      close: () => retire(state),
    });
  }
  return { open: (podId, options = {}) => makeView(podId, options),
    ...(discussions ? {
      fromSelection: (lease, selection) => makeView(undefined, {}, lease, selection, true),
      fromMeetupAnnouncement: (lease, selection) => makeView(undefined, {}, lease, selection, 'meetup-announcement'),
      fromMention: (lease, selection) => makeView(undefined, {}, lease, selection, 'mention'),
      fromVenueMeetup: (lease, selection) => makeView(undefined, {}, lease, selection, 'venue-meetup'),
      fromFriendlyChallenge: (lease, selection) => makeView(undefined, {}, lease, selection, 'friendly-challenge'),
    } : {}),
    ...(!feed ? { fromInvitation: (lease, selection) => makeView(undefined, {}, lease, selection, 'invitation') } : {}) };
}

export const createPodGroupRequest = dependencies => createPodRequest(dependencies);
export const createPodFeedRequest = dependencies => createPodRequest(dependencies, true);
export const createPodDiscussionsRequest = dependencies => createPodRequest(dependencies, 'discussions');
