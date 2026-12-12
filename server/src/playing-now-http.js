const base = '/api/community/playing-now';
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data, headers) => ({ status, data, headers: { 'cache-control': 'no-store', ...headers } });
const error = (status, code) => reply(status, { error: { code, message: 'Playing Now is unavailable.' } });
const statusByCode = {
  GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_LIMIT: 409, PLAYING_NOW_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
  ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  PLAYING_NOW_FORBIDDEN: 403, PLAYING_NOW_CONFLICT: 409, PLAYING_NOW_UNAVAILABLE: 404,
  PLAYING_NOW_STORAGE: 503, PLAYING_NOW_SAVE_UNKNOWN: 503,
};
export async function playingNowRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  if (!service) return error(404, 'PLAYING_NOW_DISABLED');
  const operation = url.pathname.slice(base.length + 1);
  const query = req.method === 'GET' && ['capability', 'state'].includes(operation);
  const action = req.method === 'POST' && ['declare', 'withdraw', 'open', 'block'].includes(operation);
  if (req.url !== url.pathname || url.pathname !== base + '/' + operation || !query && !action) return error(404, 'PLAYING_NOW_DISABLED');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return error(403, 'PLAYING_NOW_FORBIDDEN');
  if (query && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'PLAYING_NOW_INPUT');
  if (action && !jsonType.test(String(req.headers['content-type'] ?? ''))) return error(415, 'PLAYING_NOW_INPUT');
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'PLAYING_NOW_FORBIDDEN');
    if (!admit({ subject, operation: ['declare', 'withdraw', 'block'].includes(operation) ? 'saveNearbyProfile' : 'open' })) {
      return error(429, 'PLAYING_NOW_RATE_LIMIT');
    }
    if (operation === 'capability') return reply(200, { enabled: true, syntheticOnly: true });
    const target = req.headers['x-account-target'];
    let result;
    if (operation === 'state') result = await service.state(subject, target);
    else {
      const input = await readBody(4096);
      result = operation === 'open' || operation === 'block'
        ? await service[operation](subject, target, input) : await service.change(subject, target, operation, input);
    }
    return reply(200, { targetAccountId: result.accountId, data: result.data }, result.observedAt === undefined ? {} : { 'x-playing-now-observed-at': String(result.observedAt) });
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    return Object.hasOwn(statusByCode, cause?.code) ? error(statusByCode[cause.code], cause.code) : error(503, 'PLAYING_NOW_STORAGE');
  }
}
