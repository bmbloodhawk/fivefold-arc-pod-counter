import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=2';

export const introductionReportReasons = Object.freeze({ spam: 'Spam', harassment: 'Harassment', other: 'Something else' });
const introductionId = value => typeof value === 'string' && /^introduction_[a-f0-9]{64}$/.test(value);
const reportId = value => typeof value === 'string' && /^introduction_report_[a-f0-9]{64}$/.test(value);
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const reason = value => typeof value === 'string' && Object.hasOwn(introductionReportReasons, value);
const prefix = 'INTRODUCTION_REPORT';
const messages = { AUTH: 'Sign in to use introduction reports.', STALE: 'Your account changed. Reopen the report.',
  BUSY: 'Finish or retry the current action first.', INPUT: 'Check the report and try again.',
  CONFLICT: 'The introduction or report changed. Refresh before retrying.',
  UNKNOWN: 'The action may have worked. Retry the same action to check.',
  UNAVAILABLE: 'This introduction report is unavailable.' };
const fail = name => Object.assign(new Error(messages[name]), { code: prefix + '_' + name });

export function parseIntroductionReportFragment(hash) {
  if (typeof hash !== 'string') return null;
  const match = /^#introduction-report=(introduction_report_[a-f0-9]{64})$/.exec(hash);
  return match ? Object.freeze({ reportId: match[1] }) : null;
}

export function createIntroductionReportRequest(options) {
  const request = createPublicCardRequest(options, { route: '/api/community/introduction-reports', prefix, messages, resolveRetryConflict: true,
    otherDefinitive: ['INTRODUCTION_REPORT_LIMIT', 'INTRODUCTION_REPORT_TARGET_CHANGED'] });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    function read(data, fields, expectedId) {
      const report = data?.report;
      if (!exact(data, ['report']) || !exact(report, fields) || !reportId(report.reportId)
        || expectedId && report.reportId !== expectedId) throw fail('UNAVAILABLE');
      return report;
    }
    return { ...handle,
      submit(body) {
        if (!exact(body, ['introductionId', 'publicationRevision', 'reason', 'requestId']) || !introductionId(body.introductionId)
          || !revision(body.publicationRevision) || !reason(body.reason) || !requestId(body.requestId)) throw fail('INPUT');
        return call('submit', body, data => read(data, ['reportId']), true);
      },
      detail(id) {
        if (!reportId(id)) throw fail('INPUT');
        return call('detail', { reportId: id }, data => {
          const report = read(data, ['reportId', 'introductionId', 'publicationRevision', 'reason', 'submittedAt', 'state'], id);
          if (!introductionId(report.introductionId) || !revision(report.publicationRevision) || !reason(report.reason)
            || !timestamp(report.submittedAt) || !['open', 'hidden', 'declined'].includes(report.state)) throw fail('UNAVAILABLE');
        });
      },
      decide(body) {
        if (!exact(body, ['reportId', 'action', 'requestId']) || !reportId(body.reportId)
          || !['hide', 'decline'].includes(body.action) || !requestId(body.requestId)) throw fail('INPUT');
        return call('decide', body, data => {
          const report = read(data, ['reportId', 'state'], body.reportId);
          if (report.state !== (body.action === 'hide' ? 'hidden' : 'declined')) throw fail('UNAVAILABLE');
        }, true);
      },
    };
  } };
}
