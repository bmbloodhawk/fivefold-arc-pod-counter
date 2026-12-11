const base = '/api/community/introduction-reports';
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code) => reply(status, { error: { code, message: 'Public introduction report is unavailable.' } });
const statuses = {
  INTRODUCTION_REPORT_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
  INTRODUCTION_REPORT_FORBIDDEN: 403, INTRODUCTION_REPORT_UNAVAILABLE: 404, INTRODUCTION_REPORT_CONFLICT: 409,
  INTRODUCTION_REPORT_TARGET_CHANGED: 409, INTRODUCTION_REPORT_LIMIT: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_TARGET_REQUIRED: 409,
  ACCOUNT_UNAVAILABLE: 503, INTRODUCTION_REPORT_STORAGE: 503, INTRODUCTION_REPORT_SAVE_UNKNOWN: 503,
};
export async function publicIntroductionReportRoute({ req, url, service, verifySubject, readBody, admit }) {
  if (!service) return error(404, 'INTRODUCTION_REPORT_DISABLED');
  const operation = url.pathname.slice(base.length + 1), capability = req.method === 'GET' && operation === 'capability';
  const action = req.method === 'POST' && ['submit', 'detail', 'decide'].includes(operation);
  if (req.url !== url.pathname || url.pathname !== base + '/' + operation || !capability && !action) return error(404, 'INTRODUCTION_REPORT_DISABLED');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return error(403, 'INTRODUCTION_REPORT_FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'INTRODUCTION_REPORT_INPUT');
  if (action && !media.test(String(req.headers['content-type'] ?? ''))) return error(415, 'INTRODUCTION_REPORT_INPUT');
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    if (!service.allowsSubject(subject)) return error(403, 'INTRODUCTION_REPORT_FORBIDDEN');
    if (!admit({ subject, operation: ['submit', 'decide'].includes(operation) ? operation : 'open' })) return error(429, 'INTRODUCTION_REPORT_RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const result = await service[operation](subject, req.headers['x-account-target'], await readBody(1024));
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED');
    return Object.hasOwn(statuses, cause?.code) ? error(statuses[cause.code], cause.code) : error(503, 'INTRODUCTION_REPORT_STORAGE');
  }
}
