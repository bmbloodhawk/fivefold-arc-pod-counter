import { podAudienceToken } from './pod-live-audience.js';
const path = '/api/community/store-references';
const meetupEntryRepresentation = 'meetup-entry-v1';
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code) => reply(status, { error: { code, message: 'That store reference is unavailable.' } });

export async function storeReferenceRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(path) && !req.url.startsWith(path)) return null;
  if (!service || req.method !== 'POST' || url.pathname !== path || req.url !== path) return error(404, 'STORE_REFERENCE_UNAVAILABLE');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return error(403, 'STORE_REFERENCE_DENIED');
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(String(req.headers['content-type'] ?? ''))) return error(415, 'STORE_REFERENCE_INPUT');
  const representation = req.headers['x-store-reference-representation'];
  if (representation !== undefined && representation !== meetupEntryRepresentation) return error(400, 'STORE_REFERENCE_INPUT');
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'STORE_REFERENCE_DENIED');
    if (!admit({ subject, operation: 'open' })) return error(429, 'STORE_REFERENCE_RATE_LIMIT');
    const result = await service.resolve(subject, target, await readBody(4096), representation === meetupEntryRepresentation);
    const response = reply(200, { targetAccountId: result.accountId, data: result.data });
    const token = representation === meetupEntryRepresentation && req.headers['x-pod-audience'] === '1' && podAudienceToken(result);
    if (token) response.headers['x-pod-audience'] = token;
    return response;
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const statuses = { STORE_REFERENCE_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, STORE_REFERENCE_DENIED: 403,
      ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503, STORE_REFERENCE_UNAVAILABLE: 503 };
    return Object.hasOwn(statuses, cause?.code) ? error(statuses[cause.code], cause.code) : error(503, 'STORE_REFERENCE_UNAVAILABLE');
  }
}
