import { monitorNearbyPod } from './community-nearby-pod-snapshot.js';
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const statuses = {
  INTRODUCTION_REPORT_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
  INTRODUCTION_REPORT_FORBIDDEN: 403, INTRODUCTION_REPORT_UNAVAILABLE: 404, INTRODUCTION_REPORT_CONFLICT: 409,
  INTRODUCTION_REPORT_TARGET_CHANGED: 409, INTRODUCTION_REPORT_LIMIT: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_TARGET_REQUIRED: 409,
  ACCOUNT_UNAVAILABLE: 503, INTRODUCTION_REPORT_STORAGE: 503, INTRODUCTION_REPORT_SAVE_UNKNOWN: 503,
};
async function reportRoute({ req, url, service, verifySubject, readBody, admit, watchAccess, onRecheck }, { base, prefix, message, recoveryHeader, pendingRepresentation, context = false }) {
  const error = (status, code) => reply(status, { error: { code, message } });
  if (!service) return error(404, prefix + '_DISABLED');
  const operation = url.pathname.slice(base.length + 1), capability = req.method === 'GET' && operation === 'capability';
  const action = req.method === 'POST' && (['submit', 'detail', 'decide'].includes(operation) || context && operation === 'context');
  if (req.url !== url.pathname || url.pathname !== base + '/' + operation || !capability && !action) return error(404, prefix + '_DISABLED');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return error(403, prefix + '_FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, prefix + '_INPUT');
  if (action && !media.test(String(req.headers['content-type'] ?? ''))) return error(415, prefix + '_INPUT');
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const guest = !service.allowsSubject(subject);
    if (guest && !(service.guests?.enabled && ['capability', 'context', 'submit'].includes(operation))) return error(403, prefix + '_FORBIDDEN');
    if (!admit({ subject, operation: ['submit', 'decide'].includes(operation) ? operation : 'open' })) return error(429, prefix + '_RATE_LIMIT');
    if (guest && capability && !await service.guests.verify(subject, req.headers['x-account-target'])) return error(403, prefix + '_FORBIDDEN');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const body = await readBody(1024);
    const target = req.headers['x-account-target'];
    const podContext = operation === 'context' && prefix === 'NEARBY_POD_REPORT' && watchAccess;
    const monitor = podContext && onRecheck;
    const captured = monitor && structuredClone(body);
    let proof;
    const result = podContext
      ? await service.context(subject, target, body, { watchAccess,
          ...(monitor ? { captureGrant: value => { proof = value; } } : {}) })
      : await service[operation](subject, target, body);
    if (monitor) monitorNearbyPod(onRecheck, { authorization: req.headers.authorization, verifySubject,
      subject, target, service, input: captured }, result, proof);
    if (pendingRepresentation && operation === 'detail' && result.data.report?.hidePending === true
      && req.headers[pendingRepresentation] !== '2') return error(409, prefix + '_CONFLICT');
    const response = reply(200, { targetAccountId: result.accountId, data: result.data });
    if (recoveryHeader && operation === 'detail' && result.canFinishHide === true) response.headers[recoveryHeader] = 'true';
    return response;
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    const code = cause?.code;
    const family = typeof code === 'string' && code.startsWith(prefix + '_');
    const mapped = family ? 'INTRODUCTION_REPORT_' + code.slice(prefix.length + 1) : code;
    if (!family && typeof code === 'string' && code.startsWith('INTRODUCTION_REPORT_')) return error(503, prefix + '_STORAGE');
    return Object.hasOwn(statuses, mapped) ? error(statuses[mapped], code) : error(503, prefix + '_STORAGE');
  }
}
export const publicIntroductionReportRoute = args => reportRoute(args, {
  base: '/api/community/introduction-reports', prefix: 'INTRODUCTION_REPORT', message: 'Public introduction report is unavailable.',
  recoveryHeader: 'x-introduction-report-can-finish-hide',
});
export const publicComePlayReportRoute = args => reportRoute(args, {
  base: '/api/community/come-play-reports', prefix: 'COME_PLAY_REPORT', message: 'Public announcement report is unavailable.', context: true,
});
export const nearbyPlayerReportRoute = args => reportRoute(args, {
  base: '/api/community/nearby/player-reports', prefix: 'NEARBY_PLAYER_REPORT', message: 'Nearby player report is unavailable.', context: true,
  pendingRepresentation: 'x-nearby-player-report-representation',
});
export const nearbyPodReportRoute = args => reportRoute(args, {
  base: '/api/community/nearby/pod-reports', prefix: 'NEARBY_POD_REPORT', message: 'Nearby Pod report is unavailable.', context: true,
  pendingRepresentation: 'x-nearby-pod-report-representation',
});
