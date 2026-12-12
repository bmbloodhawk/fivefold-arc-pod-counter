const base = '/api/community/introductions';
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code) => reply(status, { error: { code, message: 'Public introduction is unavailable. Reopen it and try again.' } });
export async function publicIntroductionRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  if (!service) return error(404, 'INTRODUCTION_UNAVAILABLE');
  const capability = req.method === 'GET' && url.pathname === base + '/capability';
  const get = req.method === 'GET' && url.pathname === base + '/profile';
  const save = req.method === 'PUT' && url.pathname === base + '/profile';
  const block = req.method === 'POST' && url.pathname === base + '/block';
  const open = req.method === 'POST' && url.pathname === base + '/open';
  if (req.url !== url.pathname || ![capability, get, save, open, block].some(Boolean)) return error(404, 'INTRODUCTION_UNAVAILABLE');
  if ((save || open || block) && !media.test(String(req.headers['content-type'] ?? ''))) return error(415, 'INTRODUCTION_INPUT');
  if ((capability || get) && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'INTRODUCTION_INPUT');
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'INTRODUCTION_FORBIDDEN');
    if (!admit({ subject, operation: save || block ? 'saveNearbyProfile' : 'open' })) return error(429, 'INTRODUCTION_RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const saved = get ? await service.get(subject, target)
      : await service[save ? 'save' : block ? 'block' : 'open'](subject, target, await readBody(block ? 512 : 8192));
    return reply(200, { targetAccountId: saved.accountId, data: saved.data });
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const statuses = { GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_LIMIT: 409, INTRODUCTION_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400, INTRODUCTION_FORBIDDEN: 403,
      ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, INTRODUCTION_CONFLICT: 409, INTRODUCTION_UNAVAILABLE: 404,
      INTRODUCTION_STORAGE: 503, INTRODUCTION_SAVE_UNKNOWN: 503, ACCOUNT_UNAVAILABLE: 503 };
    return Object.hasOwn(statuses, cause?.code) ? error(statuses[cause.code], cause.code) : error(503, 'INTRODUCTION_STORAGE');
  }
}
