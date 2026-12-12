const base = '/api/community/come-play';
const actions = ['preview', 'publish', 'open', 'withdraw', 'block'];
const jsonType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const invalid = (status, code) => reply(status, { error: { code, message: 'The public meetup card is unavailable.' } });
const statusByCode = {
  GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_LIMIT: 409, COME_PLAY_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
  ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  COME_PLAY_FORBIDDEN: 403, COME_PLAY_UNAVAILABLE: 404, COME_PLAY_CONFLICT: 409,
  COME_PLAY_STORAGE: 503, COME_PLAY_SAVE_UNKNOWN: 503, GROUP_REGISTRY_LIMIT: 409, GROUP_REGISTRY_STORAGE: 503,
};
export async function publicComePlayRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  const browsing = url.pathname.startsWith(base + '/browse') || req.url.startsWith(base + '/browse');
  if (!service || browsing && service.allowsBrowse() !== true) return invalid(404, 'COME_PLAY_DISABLED');
  const prefix = browsing ? base + '/browse' : base, operation = url.pathname.slice(prefix.length + 1);
  const capability = req.method === 'GET' && url.pathname === prefix + '/capability';
  if (req.url !== url.pathname || !capability && (req.method !== 'POST' || url.pathname !== prefix + '/' + operation
    || !(browsing ? operation === 'list' : actions.includes(operation)))) {
    return invalid(404, 'COME_PLAY_DISABLED');
  }
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return invalid(403, 'COME_PLAY_FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) {
    return invalid(400, 'COME_PLAY_INPUT');
  }
  if (!capability && !jsonType.test(String(req.headers['content-type'] ?? ''))) return invalid(415, 'COME_PLAY_INPUT');
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return invalid(401, 'ACCOUNT_AUTH_REQUIRED');
    const guest = !service.allowsSubject(subject);
    if (guest && (!service.guests || !['open', 'list', 'capability', 'block'].includes(operation)
      || browsing && !service.guests.enabled)) return invalid(403, 'COME_PLAY_FORBIDDEN');
    if (!admit({ subject, operation: ['publish', 'withdraw', 'block'].includes(operation) ? 'saveNearbyProfile' : 'open' })) {
      return invalid(429, 'COME_PLAY_RATE_LIMIT');
    }
    if (guest && capability && !await service.guests.verify(subject, req.headers['x-account-target'])) return invalid(403, 'COME_PLAY_FORBIDDEN');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true, ...(guest && !browsing ? { canPublish: false } : {}) });
    // In recovery mode, the saved link can still offer the withdrawal form.
    if (guest && !service.guests.enabled) return invalid(404, 'COME_PLAY_UNAVAILABLE');
    const result = await service[operation](subject, req.headers['x-account-target'], await readBody(4096));
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (cause) {
    if (cause?.status === 401) return invalid(401, 'ACCOUNT_AUTH_REQUIRED');
    return Object.hasOwn(statusByCode, cause?.code) ? invalid(statusByCode[cause.code], cause.code) : invalid(503, 'COME_PLAY_STORAGE');
  }
}
