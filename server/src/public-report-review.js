import { ExistingAccountAuthority } from './existing-account-authority.js';
import { introductionShape as exact } from './public-introductions.js';

const base = '/api/community/report-review/';
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const denied = (status, code) => reply(status, { error: { code, message: 'Public report review is unavailable.' } });
const forbidden = () => denied(403, 'REPORT_REVIEW_FORBIDDEN');
const disabled = () => denied(404, 'REPORT_REVIEW_DISABLED');

export function createPublicReportReview({ appEnv, publicScope, accountHistory, services }) {
  if (appEnv !== 'staging' || !publicScope || !publicScope.accounts.length || publicScope.accounts.length > 8) return null;
  const roster = new Map(publicScope.accounts.map(row => [row.providerSubject, row.accountId]));
  const authors = [...roster.values()];
  const authority = new ExistingAccountAuthority({ accountHistory });
  const enabled = Object.entries(services).filter(([, service]) => service?.reports);

  return async function review({ req, url, verifySubject, admit, readBody }) {
    const capability = req.method === 'GET' && url.pathname === base + 'capability';
    if (req.url !== url.pathname || !capability && !(req.method === 'POST' && url.pathname === base + 'list')) return disabled();
    if (req.headers['x-event-token'] !== undefined || req.headers['x-event-viewer-token'] !== undefined) return forbidden();
    if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) {
      return denied(400, 'REPORT_REVIEW_INPUT');
    }
    if (!capability && !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers['content-type'] ?? '')) {
      return denied(415, 'REPORT_REVIEW_INPUT');
    }
    try {
      const subject = await verifySubject(req);
      if (!subject) return denied(401, 'ACCOUNT_AUTH_REQUIRED');
      if (!roster.has(subject)) return forbidden();
      if (!admit({ subject, operation: 'open' })) return denied(429, 'REPORT_REVIEW_RATE_LIMIT');
      const target = req.headers['x-account-target'];
      const input = capability ? null : await readBody(512);
      if (!capability && (!exact(input, ['scope', 'offset']) || typeof input.scope !== 'string'
        || !Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset >= 192 || input.offset % 6 !== 0)) {
        return denied(400, 'REPORT_REVIEW_INPUT');
      }
      const result = await authority.run(subject, target, {}, async account => {
        if (roster.get(subject) !== account) return null;
        const candidates = enabled.filter(([scope, service]) => (capability || input.scope === scope) && service.allowsSubject(subject));
        const grants = (await Promise.all(candidates.map(async ([scope, service]) => {
          const revision = await service.reports.grant(account);
          return revision === null ? null : { scope, service, revision };
        }))).filter(Boolean);
        if (!grants.length) return null;
        if (capability) return { grants };
        const [{ service }] = grants;
        const page = await service.reports.reviewPage(authors, input.offset,
          reportId => service.detail(subject, account, { reportId }), (id, point) => service.confirmReview(id, point));
        return { grants, page };
      });
      if (!result.data) return forbidden();
      const { grants, page } = result.data;
      const current = await Promise.all(grants.map(async ({ service, revision }) =>
        await service.reports.grant(result.accountId) === revision));
      if (!current.every(Boolean)) return forbidden();
      return capability ? reply(200, { enabled: true, syntheticOnly: false, scopes: grants.map(row => row.scope) })
        : reply(200, { targetAccountId: result.accountId, data: { scope: input.scope, offset: input.offset, ...page } });
    } catch (cause) {
      if (cause?.status === 401) return denied(401, 'ACCOUNT_AUTH_REQUIRED');
      if (cause?.status === 403) return forbidden();
      if (['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED'].includes(cause?.code)) return denied(409, cause.code);
      if (['INVALID_JSON', 'BODY_TOO_LARGE', 'ACCOUNT_INPUT'].includes(cause?.code)) return denied(cause.status, cause.code);
      return denied(503, 'REPORT_REVIEW_STORAGE');
    }
  };
}

export function publicReportReviewRoute(options) {
  return options.review ? options.review(options) : disabled();
}
