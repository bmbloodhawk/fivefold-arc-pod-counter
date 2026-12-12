const base = '/api/community/follows';
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code) => reply(status, { error: { code, message: 'Saved introductions are unavailable. Reopen them and try again.' } });
export async function privateFollowRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  if (!service) return error(404, 'FOLLOW_UNAVAILABLE');
  const podRoute = url.pathname.startsWith(base + '/pod-');
  const capability = req.method === 'GET' && req.url === base + (podRoute ? '/pod-capability' : '/capability');
  const operation = url.pathname.slice(base.length + 1);
  if (req.url !== url.pathname || !(capability || req.method === 'POST' && ['state', 'follow', 'unfollow', 'saved', 'pod-state', 'pod-follow'].includes(operation) && req.url === base + '/' + operation)) return error(404, 'FOLLOW_UNAVAILABLE');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return error(403, 'FOLLOW_FORBIDDEN');
  if (!capability && !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(String(req.headers['content-type'] ?? ''))) return error(415, 'FOLLOW_INPUT');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'FOLLOW_INPUT');
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'FOLLOW_FORBIDDEN');
    if (podRoute && !service.allowsPodFollows(subject)) return error(404, 'FOLLOW_UNAVAILABLE');
    if (!admit({ subject, operation: ['follow', 'pod-follow', 'unfollow'].includes(operation) ? 'saveNearbyProfile' : 'open' })) return error(429, 'FOLLOW_RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const input = await readBody(4096);
    const result = podRoute ? await service.pod(subject, target, input, operation === 'pod-follow')
      : operation === 'state' ? await service.state(subject, target, input) : operation === 'saved' ? await service.saved(subject, target, input, req.headers['x-community-pod-follows'] === '1')
      : await service.change(subject, target, input, operation);
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const statuses = { FOLLOW_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, FOLLOW_FORBIDDEN: 403, FOLLOW_UNAVAILABLE: 404,
      FOLLOW_CONFLICT: 409, FOLLOW_STORAGE: 503, FOLLOW_SAVE_UNKNOWN: 503, ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409,
      ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503, GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_LIMIT: 409, GROUP_REGISTRY_STORAGE: 503 };
    return Object.hasOwn(statuses, cause?.code) ? error(statuses[cause.code], cause.code) : error(503, 'FOLLOW_STORAGE');
  }
}
