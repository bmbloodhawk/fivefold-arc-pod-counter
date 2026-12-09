import { cleanText, digest } from './competition-values.js';
import { captureGroupText } from './pod-group-store.js';
import { capturePodToPlayerChallengePage } from './pod-group-registry.js';
import { capturePodToPlayerPreparedAction } from './pod-to-player-challenge-service.js';
import { handoffHash, podToPlayerContactId, podToPlayerHandoffId } from './pod-to-player-contact-values.js';
import { friendlyPodId, friendlyPlanId, friendlyPlanRevision, friendlyChallengeId, friendlyRequestId,
  friendlyTime, friendlyRole, friendlyReplyIdFor, captureFriendlyReply, captureFriendlyReplies } from './pod-friendly-challenge-values.js';

const prefix = '/api/community/private-challenges', bodyLimit = 32 * 1024;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const requestCode = value => typeof value === 'string' && /^tc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/.test(value);
const approvalCode = value => typeof value === 'string' && /^ta1\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value);
const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const requireShape = valid => { if (!valid) throw new TypeError('Invalid private challenge shape'); };
const response = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message) => response(status, { error: { code, message } });
const invalid = () => error(400, 'POD_TO_PLAYER_HTTP_INPUT', 'Invalid private challenge request.');
const missing = () => error(404, 'GROUP_CONTENT_UNAVAILABLE', 'That private challenge is unavailable.');
const unavailable = () => error(503, 'POD_TO_PLAYER_HTTP_UNAVAILABLE', 'Private challenges are unavailable. Try again later.');
const field = (value, key) => { try { return value?.[key]; } catch { return undefined; } };
const statuses = { ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_LIMIT: 409, GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503 };
function failure(cause) {
  const code = field(cause, 'code'), status = statuses[code];
  if (!status || field(cause, 'status') !== status) return unavailable();
  const message = code === 'ACCOUNT_TARGET_CHANGED' ? 'Your profile changed. Reopen this feature.'
    : code === 'ACCOUNT_TARGET_REQUIRED' ? 'Reopen this feature before continuing.'
    : code === 'GROUP_CONTENT_LIMIT' ? 'This challenge reached its reply limit.'
    : status === 400 ? 'Invalid private challenge request.' : status === 404 ? 'That private challenge is unavailable.'
    : status === 409 ? 'Account access or private challenge content changed.' : 'Private challenges are unavailable. Try again later.';
  return error(status, code, message);
}
const contextFields = ['sourcePodId', 'planId', 'planRevision'];
const routes = {
  '/request/preflight': { method: 'preflight', fields: contextFields, result: 'preview', operation: 'privateChallengePreflight' },
  '/request/prepare': { method: 'prepareRequest', fields: contextFields, prepare: 'request' },
  '/request/commit': { method: 'commitRequest', fields: ['preparedAction'], commit: 'request' },
  '/request/review': { method: 'reviewRequest', fields: ['requestCode'], result: 'preview', operation: 'privateChallengeRequestReview' },
  '/approval/prepare': { method: 'prepareApproval', fields: ['requestCode', 'privateLabel', 'enabled'], prepare: 'approval' },
  '/approval/commit': { method: 'commitApproval', fields: ['preparedAction'], commit: 'approval' },
  '/approval/review': { method: 'reviewApproval', fields: [...contextFields, 'approvalCode'], result: 'approval', operation: 'privateChallengeApprovalReview' },
  '/disable/prepare': { method: 'prepareDisable', fields: ['sourcePodId', 'contactId'], prepare: 'disable' },
  '/disable/commit': { method: 'commitDisable', fields: ['preparedAction'], commit: 'disable' },
  '/send/prepare': { method: 'prepareSend', fields: [...contextFields, 'approvalCode', 'requestId'], prepare: 'send' },
  '/send/commit': { method: 'commitSend', fields: ['preparedAction'], commit: 'send' },
  '/pending': { method: 'pending', fields: ['limit', 'cursor'], result: 'pending', operation: 'privateChallengePending' },
  '/thread/open': { method: 'open', fields: ['sourcePodId', 'id'], result: 'open', operation: 'privateChallengeOpen' },
  '/thread/reply': { method: 'addReply', fields: ['sourcePodId', 'id', 'requestId', 'text'], result: 'reply' },
  '/thread/decline': { method: 'decline', fields: ['sourcePodId', 'id', 'requestId'], result: 'decline' },
};
function captureBody(body, route) {
  requireShape(exact(body, ['targetAccountId', ...route.fields]) && account(body.targetAccountId));
  const target = body.targetAccountId, input = {};
  for (const key of route.fields) input[key] = body[key];
  for (const key of route.fields) {
    const value = input[key];
    if (key === 'sourcePodId') requireShape(friendlyPodId(value));
    else if (key === 'planId') requireShape(friendlyPlanId(value));
    else if (key === 'planRevision') requireShape(friendlyPlanRevision(value));
    else if (key === 'id') requireShape(friendlyChallengeId(value));
    else if (key === 'contactId') requireShape(handoffHash(value));
    else if (key === 'requestId') requireShape(friendlyRequestId(value));
    else if (key === 'privateLabel') requireShape(cleanText(value, 'Private label', 24) === value);
    else if (key === 'text') requireShape(captureGroupText(value) === value);
    else if (key === 'enabled') requireShape(value === true);
    else if (key === 'requestCode' || key === 'approvalCode') requireShape(typeof value === 'string' && value.length <= 160);
    else if (key === 'preparedAction') requireShape(typeof value === 'string' && value.length > 0 && value.length <= 8192);
  }
  if (route.result === 'pending') {
    requireShape(Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 8 && input.cursor !== undefined);
    capturePodToPlayerChallengePage(target, input);
  }
  return { target, input };
}
function label(value) { requireShape(cleanText(value, 'Private label', 24) === value); return value; }
function preview(value) {
  requireShape(exact(value, ['source', 'meetup']) && exact(value.source, ['name']) && cleanText(value.source.name, 'Pod name') === value.source.name);
  const plan = value.meetup;
  const text = (s, max) => typeof s === 'string' && s.trim().length > 0 && Buffer.byteLength(s, 'utf8') <= max && !/[\u0000-\u001f\u007f]/.test(s);
  requireShape(exact(plan, ['title', 'startsAt', 'timeZone', 'status']) && text(plan.title, 160) && friendlyTime(plan.startsAt)
    && text(plan.timeZone, 100) && plan.status === 'scheduled');
  new Intl.DateTimeFormat('en', { timeZone: plan.timeZone });
  return { source: { name: value.source.name }, meetup: { title: plan.title, startsAt: plan.startsAt, timeZone: plan.timeZone, status: 'scheduled' } };
}
function ownReference(value, sourcePodId, contactId) {
  requireShape(exact(value, ['sourcePodId', 'contactId']) && friendlyPodId(value.sourcePodId) && handoffHash(value.contactId)
    && value.sourcePodId === sourcePodId && value.contactId === contactId);
  return { sourcePodId, contactId };
}
function threadPointer(value, input) {
  requireShape(friendlyPodId(value.sourcePodId) && friendlyChallengeId(value.id)
    && (!input || value.sourcePodId === input.sourcePodId && value.id === input.id));
  return { sourcePodId: value.sourcePodId, id: value.id };
}
function item(value, input) {
  requireShape(friendlyRole(value?.role) && exact(value, ['sourcePodId', 'id', 'role', 'preview', ...(value.role === 'sender' ? ['privateLabel'] : [])]));
  return { ...threadPointer(value, input), role: value.role, preview: preview(value.preview), ...(value.role === 'sender' ? { privateLabel: label(value.privateLabel) } : {}) };
}
function actorAction(value, kind, target) {
  const action = capturePodToPlayerPreparedAction(value, kind);
  requireShape(action.actorTarget === target && (['request', 'send'].includes(kind)
    ? action.source.subjectKey === digest(target) : action.identity.recipient.accountId === target));
  return action;
}
function project(route, result, target, input, envelope, committedAction) {
  requireShape(exact(result, ['targetAccountId', 'data', ...(route.prepare ? ['action'] : [])]) && result.targetAccountId === target);
  const data = result.data;
  let output;
  if (route.prepare) {
    const kind = route.prepare, action = actorAction(result.action, kind, target);
    const fields = kind === 'disable' ? [] : kind === 'send' ? ['preview', 'privateLabel'] : ['preview'];
    requireShape(exact(data, fields));
    if (kind === 'request' || kind === 'send') requireShape(action.source.podId === input.sourcePodId
      && action.source.planId === input.planId && action.source.planRevision === input.planRevision);
    if (kind === 'approval') requireShape(action.requestCode === input.requestCode && action.attempt.privateLabel === input.privateLabel);
    if (kind === 'disable') requireShape(action.identity.source.podId === input.sourcePodId && podToPlayerContactId(action.identity) === input.contactId);
    if (kind === 'send') requireShape(action.approvalCode === input.approvalCode && action.identity.requestId === input.requestId
      && data.privateLabel === action.identity.recipient.privateLabel);
    output = { ...(kind === 'disable' ? {} : { preview: preview(data.preview) }),
      ...(kind === 'send' ? { privateLabel: label(data.privateLabel) } : {}), preparedAction: envelope.seal(action, kind, target),
      ...(kind === 'approval' ? { ownReference: { sourcePodId: action.identity.source.podId, contactId: podToPlayerContactId(action.identity) } } : {}) };
  } else if (route.commit === 'request') {
    requireShape(exact(data, ['requestCode', 'preview']) && requestCode(data.requestCode)
      && data.requestCode.split('.')[1] === podToPlayerHandoffId(committedAction.source));
    output = { requestCode: data.requestCode, preview: preview(data.preview) };
  } else if (route.commit === 'approval') {
    const contactId = podToPlayerContactId(committedAction.identity);
    requireShape(exact(data, ['approvalCode', 'ownReference', 'preview']) && approvalCode(data.approvalCode)
      && data.approvalCode === `ta1.${contactId}.${committedAction.attempt.generation}`);
    output = { approvalCode: data.approvalCode, ownReference: ownReference(data.ownReference, committedAction.identity.source.podId, contactId), preview: preview(data.preview) };
  } else if (route.commit === 'disable') {
    requireShape(exact(data, ['disabled']) && data.disabled === true); output = { disabled: true };
  } else if (route.commit === 'send') {
    requireShape(exact(data, ['sourcePodId', 'id'])); output = threadPointer(data, { sourcePodId: committedAction.source.podId, id: committedAction.identity.id });
  } else if (route.result === 'preview' || route.result === 'approval') {
    requireShape(exact(data, route.result === 'approval' ? ['preview', 'privateLabel'] : ['preview']));
    output = { preview: preview(data.preview), ...(route.result === 'approval' ? { privateLabel: label(data.privateLabel) } : {}) };
  } else if (route.result === 'pending') {
    requireShape(exact(data, ['items', 'nextCursor']) && Array.isArray(data.items) && data.items.length <= input.limit && data.nextCursor !== undefined);
    capturePodToPlayerChallengePage(target, { limit: input.limit, cursor: data.nextCursor });
    const items = data.items.map(value => item(value));
    requireShape(new Set(items.map(value => value.sourcePodId + ':' + value.id)).size === items.length);
    output = { items, nextCursor: data.nextCursor };
  } else if (route.result === 'open') {
    requireShape(exact(data, ['sourcePodId', 'id', 'role', 'preview', 'replies', ...(data.role === 'sender' ? ['privateLabel'] : [])]));
    const { replies, ...base } = data;
    output = { ...item(base, input), replies: captureFriendlyReplies(replies) };
  } else if (route.result === 'reply') {
    requireShape(exact(data, ['sourcePodId', 'id', 'reply']));
    const reply = captureFriendlyReply(data.reply);
    requireShape(reply.isMine === true && reply.text === input.text && ['sender', 'recipient'].some(role => reply.id === friendlyReplyIdFor(input.id, role, input.requestId)));
    output = { ...threadPointer(data, input), reply };
  } else {
    requireShape(exact(data, ['sourcePodId', 'id', 'declined']) && data.declined === true);
    output = { ...threadPointer(data, input), declined: true };
  }
  return { targetAccountId: target, data: output };
}

export async function podToPlayerRoute({ req, url, mode, service, envelope, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(prefix) && !String(req.url ?? '').startsWith(prefix)) return null;
  if (!['on', 'read'].includes(mode) || envelope?.enabled !== true || !service) return missing();
  if (url.search || url.pathname.includes('%') || req.url !== undefined && req.url !== url.pathname) return invalid();
  const suffix = url.pathname.slice(prefix.length), capability = suffix === '/capability', route = routes[suffix];
  if (!capability && !route) return missing();
  if (req.method !== (capability ? 'GET' : 'POST')) return error(405, 'POD_TO_PLAYER_HTTP_METHOD', 'Unsupported private challenge method.');
  if (mode === 'read' && route?.prepare && route.prepare !== 'disable') return missing();
  if (typeof verifySubject !== 'function' || typeof admit !== 'function' || !capability && typeof readBody !== 'function') return unavailable();
  if (!capability && !jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) return error(415, 'POD_TO_PLAYER_HTTP_MEDIA_TYPE', 'Send the private challenge request as JSON.');
  let subject;
  try { subject = await verifySubject(req); }
  catch (cause) { return field(cause, 'status') === 401 ? error(401, 'GROUP_AUTH_REQUIRED', 'Sign in to open private challenges.') : unavailable(); }
  if (typeof subject !== 'string' || !subject.trim()) return error(401, 'GROUP_AUTH_REQUIRED', 'Sign in to open private challenges.');
  let allowed;
  try { allowed = await admit({ req, subject, operation: capability ? 'privateChallengeCapability' : route.operation ?? 'privateChallengeIntent' }); }
  catch { return unavailable(); }
  if (allowed === false) return error(429, 'POD_TO_PLAYER_HTTP_RATE_LIMIT', 'Too many private challenge requests.');
  if (allowed !== true) return unavailable();
  if (capability) return response(200, { enabled: true, newInvitesEnabled: mode === 'on' });
  let body;
  try { body = await readBody(bodyLimit); }
  catch (cause) { return field(cause, 'status') === 413 ? error(413, 'POD_TO_PLAYER_HTTP_BODY_LIMIT', 'Private challenge request is too large.') : invalid(); }
  let target, input;
  try { ({ target, input } = captureBody(body, route)); } catch { return invalid(); }
  if (typeof service[route.method] !== 'function') return unavailable();
  let result, action;
  try {
    if (route.commit) {
      action = actorAction(envelope.open(input.preparedAction, route.commit, target), route.commit, target);
      result = route.commit === 'disable' ? await service[route.method](subject, target, action)
        : await service[route.method](subject, target, action, { allowNew: mode === 'on' });
    } else result = route.result === 'reply' ? await service[route.method](subject, target, input, { allowNew: mode === 'on' })
      : await service[route.method](subject, target, input);
  } catch (cause) { return failure(cause); }
  // Core owns final actor/source checks. Projection and sealing are synchronous.
  try { return response(200, project(route, result, target, input, envelope, action)); }
  catch { return unavailable(); }
}
