import { captureInboxExportRequest, captureInboxStateRequest, validateInboxExportReceipt, validateInboxStateReceipt } from './community-inbox-owned-export-service.js';

import { COMMUNITY_POD_REPLIES_HEADER, communityUpdatesOptions } from '../../client/account-export-contract.mjs';

const path = '/api/account/export/community-inbox';
const bodyLimit = 32 * 1024;
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const response = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message) => response(status, { error: { code, message } });
const invalid = () => error(400, 'INBOX_EXPORT_HTTP_INPUT', 'Invalid owned inbox export request.');
const unavailable = () => error(503, 'INBOX_EXPORT_UNAVAILABLE', 'Owned inbox export is unavailable. Try again later.');
const unauthenticated = () => error(401, 'INBOX_EXPORT_AUTH_REQUIRED', 'Sign in to export your updates.');
const tooLarge = () => error(413, 'INBOX_EXPORT_HTTP_BODY_TOO_LARGE', 'The export request is too large.');
function field(cause, key) {
  try { return cause?.[key]; } catch { return undefined; }
}
const statuses = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  INBOX_EXPORT_INPUT: 400, INBOX_EXPORT_UNAVAILABLE: 503, INBOX_INPUT: 400, INBOX_CLOSED: 409, INBOX_STORAGE: 503,
};
function serviceFailure(cause) {
  const code = field(cause, 'code');
  if (code === 'ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED') return error(406, code, 'This export requires an updated client.');
  if (typeof code !== 'string' || !Object.hasOwn(statuses, code)) return unavailable();
  const status = statuses[code];
  return error(status, code, status === 400 ? 'Invalid owned inbox export request.'
    : status === 409 ? 'Account access or owned inbox data changed. Reopen the export.' : 'Owned inbox export is unavailable. Try again later.');
}

// Owned privacy export is independent of member delivery/posting flags. The app
// supplies the same canonical privacy inbox used by account cleanup.
export async function communityInboxExportRoute({ req, url, verifySubject, readBody, service }) {
  if (url.pathname !== path) return null;
  if (url.search || req.url !== undefined && req.url !== path) return invalid();
  if (req.method !== 'POST') return error(405, 'INBOX_EXPORT_HTTP_METHOD', 'Use POST to request an updates export page.');
  if (typeof verifySubject !== 'function' || typeof readBody !== 'function' || typeof service?.exportPage !== 'function') return unavailable();
  if (!jsonType.test(String(req.headers?.['content-type'] ?? '').trim())) {
    return error(415, 'INBOX_EXPORT_HTTP_MEDIA_TYPE', 'Send the export request as JSON.');
  }
  let subject;
  try { subject = await verifySubject(req); }
  catch (cause) { return field(cause, 'status') === 401 ? unauthenticated() : unavailable(); }
  if (typeof subject !== 'string' || !subject.trim()) return unauthenticated();
  if (Number(req.headers?.['content-length']) > bodyLimit) return tooLarge();
  let body;
  try { body = await readBody(bodyLimit); }
  catch (cause) {
    const code = field(cause, 'code'), status = field(cause, 'status');
    return code === 'BODY_TOO_LARGE' || status === 413 ? tooLarge()
      : code === 'INVALID_JSON' || status === 400 ? invalid() : unavailable();
  }
  let target, page, state = false;
  try {
    let input = body;
    if (body !== null && typeof body === 'object' && Object.hasOwn(body, 'section')) {
      input = {};
      for (const key of Reflect.ownKeys(body)) {
        const field = Object.getOwnPropertyDescriptor(body, key);
        if (!['targetAccountId', 'section', 'limit', 'cursor'].includes(key) || !field?.enumerable || !Object.hasOwn(field, 'value')) throw new TypeError();
        if (key === 'section') { if (field.value !== 'state') throw new TypeError(); state = true; } else input[key] = field.value;
      }
    }
    const captured = (state ? captureInboxStateRequest : captureInboxExportRequest)(input);
    target = captured.targetAccountId;
    page = Object.freeze({ limit: captured.limit, cursor: captured.cursor });
  } catch { return invalid(); }
  let saved;
  const representation = communityUpdatesOptions(req.headers?.['x-community-updates-representation']);
  const { includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions } = representation;
  const includePodReplies = state && req.headers?.[COMMUNITY_POD_REPLIES_HEADER] === '1';
  try {
    saved = await service[state ? 'exportStatePage' : 'exportPage'](subject, target, { ...page }, { ...representation, requireComplete: true, ...(includePodReplies ? { includePodReplies } : {}) });
  } catch (cause) { return serviceFailure(cause); }
  try { return response(200, state ? validateInboxStateReceipt(saved, target, page, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions, includePodReplies)
    : validateInboxExportReceipt(saved, target, page, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions)); }
  catch { return unavailable(); }
}
