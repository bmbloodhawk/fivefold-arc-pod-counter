const base = '/api/community/nearby/requests';
const actions = ['preview', 'send', 'pending', 'open', 'accept', 'decline', 'reply', 'block'];
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code) => reply(status, { error: { code, message: 'Nearby requests are unavailable. Reopen them and try again.' } });

export async function nearbyRequestRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  if (!service) return error(404, 'NEARBY_REQUEST_DISABLED');
  const capability = req.method === 'GET' && url.pathname === base + '/capability';
  const operation = url.pathname.slice(base.length + 1), action = req.method === 'POST' && actions.includes(operation);
  if (req.url !== url.pathname || url.pathname !== base + '/' + operation || !capability && !action) return error(404, 'NEARBY_REQUEST_DISABLED');
  if (action && !media.test(String(req.headers['content-type'] ?? ''))) return error(415, 'NEARBY_REQUEST_INPUT');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'NEARBY_REQUEST_INPUT');
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'NEARBY_REQUEST_FORBIDDEN');
    if (!admit({ subject, operation: capability || ['preview', 'pending', 'open'].includes(operation) ? 'open' : 'sendNearbyRequest' })) return error(429, 'NEARBY_REQUEST_RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const input = await readBody(32 * 1024), saved = await service[operation](subject, target, input);
    return reply(200, { targetAccountId: saved.accountId, data: saved.data });
  } catch (cause) {
    const statuses = { NEARBY_REQUEST_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
      ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503, NEARBY_REQUEST_FORBIDDEN: 403,
      NEARBY_REQUEST_CONFLICT: 409, NEARBY_REQUEST_UNAVAILABLE: 404, NEARBY_REQUEST_LIMIT: 409, NEARBY_REQUEST_STORAGE: 503, NEARBY_REQUEST_SAVE_UNKNOWN: 503,
      NEARBY_INPUT: 400, NEARBY_CONFLICT: 409, NEARBY_STORAGE: 503, NEARBY_FORBIDDEN: 403,
      GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
      GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_LIMIT: 409, GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503,
      POD_OWNERSHIP_REVIEW_REQUIRED: 409, POD_OWNER_REQUIRED: 403, COMPETITION_ACCESS: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404, IDENTITY_CLOSED: 403 };
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    return Object.hasOwn(statuses, cause?.code) ? error(statuses[cause.code], cause.code) : error(503, 'NEARBY_REQUEST_UNAVAILABLE');
  }
}
