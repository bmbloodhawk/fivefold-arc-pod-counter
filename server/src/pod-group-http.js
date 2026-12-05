import { captureGroupComments, captureGroupFeed, captureGroupDiscussions, captureGroupHistory, captureGroupId, captureGroupIdChange, captureGroupStage, groupIdForScope } from './pod-group-store.js';
import { cleanText } from './competition-values.js';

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
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_ERASED: 409,
  GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503, GROUP_CONTENT_LIMIT: 409,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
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
const challengeStates = Object.freeze({ allow: 'available', invite: 'invited', interested: 'interested', decline: 'declined', withdraw: 'withdrawn' });
const isMemberId = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);

function match(parts, method) {
  if (parts.length === 4 && parts[0] === 'plans' && /^plan_[a-f0-9]{64}$/.test(parts[1]) && parts[2] === 'challenge') {
    if (parts[3] === 'state') return participation;
    if (parts[3] === 'change') return changeParticipation;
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
const feedCreate = { ...create, serviceMethod: 'createFeed', required: ['targetAccountId', 'createRequestId', 'content'] };
const feedEdit = { ...edit, serviceMethod: 'editFeed' };
const feedRemove = { ...remove, serviceMethod: 'removeFeed' };
const discussionOpen = { ...feedOpen, serviceMethod: 'openDiscussions' };
const discussionHistory = { ...feedPage, serviceMethod: 'discussions' };

function matchFeed(parts, method) {
  const [collection, parent, comments, child] = parts;
  if (parts.length === 1) {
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

function capture(route, { podId, id, parentId, feed, discussions }, body) {
  if (!fields(body, route.required, route.optional)) throw new TypeError();
  const { targetAccountId: target, ...input } = body;
  const context = parentId ? { podId, parentId } : { podId };
  if (route.operation !== 'open' && !accountId(target)) throw new TypeError();
  if (route === participation || route === changeParticipation) {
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
    return { target, input: { ...context, kind: scope.kind, createRequestId: scope.createRequestId, content },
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
  if (!fields(entry, ['id', 'kind', 'isMine', 'createdAt', 'updatedAt', 'revision', 'content', 'author', 'actions', ...(parentId ? ['parentId'] : [])])
    || (feed ? entry.kind !== (parentId ? 'comment' : 'post') : !['message', 'meetup'].includes(entry.kind))
    || entry.parentId !== parentId || captureGroupId(scope).kind !== entry.kind || typeof entry.isMine !== 'boolean'
    || !Number.isSafeInteger(entry.createdAt) || entry.createdAt < 0 || !Number.isSafeInteger(entry.updatedAt)
    || entry.updatedAt < entry.createdAt || !Number.isInteger(entry.revision) || entry.revision < 1 || entry.revision > 128
    || !fields(entry.author, ['label']) || cleanText(entry.author.label, 'Author label') !== entry.author.label
    || !fields(entry.actions, ['edit', 'cancel', 'remove']) || Object.values(entry.actions).some(v => typeof v !== 'boolean')) return false;
  const body = entry.content;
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

function publicResult(route, { target, podId, id, expectedEntry, challenge, limit, direction, feed, parentId, discussions }, value) {
  // Detach the JSON result before inspecting it. A later change to a source
  // object cannot add fields between validation and HTTP serialization.
  const result = structuredClone(value);
  if (!fields(result, ['targetAccountId', 'data']) || !accountId(result.targetAccountId)
    || route.operation !== 'open' && result.targetAccountId !== target || result.data?.podId !== podId) throw new TypeError();
  const { data } = result;
  if (challenge) {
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
    if (!fields(data, [...identity, 'entries', 'nextCursor', ...(parentId ? ['parentRemoved'] : [])]) || !Array.isArray(data.entries)
      || parentId && typeof data.parentRemoved !== 'boolean'
      || data.entries.length > (limit ?? 20) || (data.nextCursor !== null && typeof data.nextCursor !== 'string')
      || !Array.from(data.entries).every(entry => validPageRow(entry, { podId, feed, parentId, discussions }))
      || new Set(data.entries.map(entry => entry.id)).size !== data.entries.length) throw new TypeError();
    capturePage(feed, podId, parentId, feed || discussions ? { cursor: data.nextCursor } : { cursor: data.nextCursor, direction }, discussions);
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

// Feed and Conversation share transport gates. Their route-specific captures
// and receipt checks keep their kinds and physical pages separate.
export async function podGroupRoute({ req, url, enabled, feedEnabled, challengeEnabled, verifySubject, readBody, admit, service }) {
  const path = prefix.exec(url.pathname);
  if (!path && !prefix.test(req.url ?? '')) return null;
  const feed = path?.[2] === 'feed';
  const discussions = path?.[2] === 'discussions';
  if ((feed ? feedEnabled : enabled) !== true || discussions && feedEnabled !== true) return missing();
  if (!path || (req.url !== undefined && req.url !== url.pathname) || url.search || url.pathname.includes('%')) return invalid();
  const podId = path[1], parts = url.pathname.slice(path[0].length).split('/');
  if (!/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)) return invalid();
  const route = discussions ? parts.length === 1 ? parts[0] === 'open' ? discussionOpen : parts[0] === 'history' ? discussionHistory : null : null
    : (feed ? matchFeed : match)(parts, req.method);
  if (feed && parts[2] === 'comments' && !postKey.test(parts[1]) && enabled !== true) return missing();
  if (!route || (route === participation || route === changeParticipation) && challengeEnabled !== true) return missing();
  if (route.method !== req.method) return error(405, 'GROUP_HTTP_METHOD', 'Unsupported conversation method.');
  if (typeof verifySubject !== 'function' || typeof readBody !== 'function' || typeof admit !== 'function'
    || typeof service?.[route.serviceMethod] !== 'function') return unavailable();
  if (!jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) {
    return error(415, 'GROUP_HTTP_MEDIA_TYPE', 'Send the conversation request as JSON.');
  }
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
  let captured;
  const parentId = feed && parts[2] === 'comments' ? parts[1] : undefined;
  const point = { feed, discussions, podId, parentId, id: parentId ? parts[3] : parts[1] };
  try { captured = capture(route, point, body); }
  catch { return invalid(); }
  // Receipt expectations are private to the router across service I/O.
  const context = { ...point, target: captured.target, expectedEntry: captured.expectedEntry, challenge: captured.challenge,
    limit: captured.input.limit, direction: captured.input.direction };
  const mutation = route.operation !== 'open' && route.operation !== 'history' && route !== participation;
  let value;
  try {
    value = route.operation === 'open' ? await service[route.serviceMethod](subject, captured.input)
      : await service[route.serviceMethod](subject, captured.target, captured.input);
  } catch (cause) { return serviceFailure(cause, mutation); }
  try { return response(route.operation === 'create' ? 201 : 200, publicResult(route, context, value)); }
  catch { return serviceFailure(null, mutation); }
}
