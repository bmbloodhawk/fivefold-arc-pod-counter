import { validNearbyBrowseLimitHeader } from './community-nearby-ranking.js';

const base = '/api/community/nearby/pods';
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code) => reply(status, { error: { code, message: 'Nearby Pods are unavailable. Reopen them and try again.' } });

// Synthetic TEST-only owner/default read, complete desired state save and bounded
// area browse. The owner/account binding is never supplied by a client.
export async function nearbyPodRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  if (!service) return error(404, 'NEARBY_UNAVAILABLE');
  const capability = req.method === 'GET' && url.pathname === base + '/capability';
  const own = req.method === 'POST' && url.pathname === base + '/own';
  const save = req.method === 'PUT' && url.pathname === base + '/profile';
  const browse = req.method === 'POST' && url.pathname === base + '/browse';
  if (req.url !== url.pathname || ![capability, own, save, browse].some(Boolean)) return error(404, 'NEARBY_UNAVAILABLE');
  const browseLimit = req.headers['x-nearby-browse-limit'];
  if (browse && browseLimit !== undefined && !validNearbyBrowseLimitHeader(browseLimit)) return error(400, 'NEARBY_INPUT');
  if (!capability && !media.test(String(req.headers['content-type'] ?? ''))) return error(415, 'NEARBY_INPUT');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'NEARBY_INPUT');
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'NEARBY_FORBIDDEN');
    if (!admit({ subject, operation: save ? 'saveNearbyPodProfile' : 'open' })) return error(429, 'NEARBY_RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const input = await readBody(8192);
    const result = own ? await service.get(subject, target, input) : save ? await service.save(subject, target, input)
      : await service.browse(subject, target, input, browseLimit === undefined ? undefined : Number(browseLimit));
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (cause) {
    const statuses = { NEARBY_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
      ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, NEARBY_CONFLICT: 409, NEARBY_FORBIDDEN: 403,
      NEARBY_STORAGE: 503, ACCOUNT_UNAVAILABLE: 503, NEARBY_SAVE_UNKNOWN: 503,
      GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
      POD_OWNERSHIP_REVIEW_REQUIRED: 409, POD_OWNER_REQUIRED: 403, COMPETITION_ACCESS: 403,
      COMPETITION_NOT_FOUND: 404, POD_DELETED: 404, IDENTITY_CLOSED: 403 };
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    return Object.hasOwn(statuses, cause?.code) ? error(statuses[cause.code], cause.code) : error(503, 'NEARBY_UNAVAILABLE');
  }
}
