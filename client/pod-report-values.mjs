export const podReportReasons = Object.freeze({
  harassment: 'Harassment or abuse',
  spam: 'Spam',
  privacy: 'Private information',
  other: 'Something else',
});

export const podReportKinds = Object.freeze({ post: 'post', message: 'message', comment: 'reply', meetup: 'meetup' });
export const isPodReportId = value => typeof value === 'string' && /^report_[a-f0-9]{64}$/.test(value);
export const isPodReportReason = value => typeof value === 'string' && Object.hasOwn(podReportReasons, value);
export const isPodReportRevision = value => Number.isInteger(value) && value >= 1 && value <= 128;

const exact = (value, keys) => value !== null && typeof value === 'object'
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const states = ['open', 'dismissed', 'removing', 'removed'];
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;

export function captureOwnedPodReport(row) {
  const reply = typeof row?.sourceId === 'string' && row.sourceId.startsWith('comment_');
  const keys = ['kind', 'id', 'podId', 'sourceId', 'observedRevision', 'reason', 'state', 'createdAt', 'updatedAt', ...(reply ? ['parentId'] : [])];
  if (!exact(row, keys) || row.kind !== 'pod-report' || !isPodReportId(row.id)
    || typeof row.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(row.podId)
    || typeof row.sourceId !== 'string' || !/^(?:post|message|plan|comment)_[a-f0-9]{64}$/.test(row.sourceId)
    || reply && (typeof row.parentId !== 'string' || !/^(?:post|message|plan)_[a-f0-9]{64}$/.test(row.parentId))
    || !isPodReportRevision(row.observedRevision) || !isPodReportReason(row.reason) || !['open', 'dismissed', 'removed'].includes(row.state)
    || !time(row.createdAt) || !time(row.updatedAt) || row.updatedAt < row.createdAt) throw new TypeError('Invalid owned Pod report.');
  return Object.fromEntries(keys.map(key => [key, row[key]]));
}

export function validatePodReportResult(value, { podId, accountId, operation, reportId, cursor = null }) {
  const data = value?.data;
  const invalid = () => { throw new TypeError('Invalid report response.'); };
  if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== accountId || data?.podId !== podId) invalid();
  const summary = (report, detail) => exact(report, ['id', 'kind', 'reason', 'state', 'createdAt', 'observedRevision', ...(detail ? ['source'] : []),
    ...(detail && report?.state === 'removing' && report.source?.state === 'removed' ? ['pendingRevision'] : [])])
    && isPodReportId(report.id) && Object.hasOwn(podReportKinds, report.kind) && isPodReportReason(report.reason)
    && states.includes(report.state) && time(report.createdAt)
    && isPodReportRevision(report.observedRevision);
  if (operation === 'reportQueue') {
    if (!exact(data, ['podId', 'reports', 'nextCursor']) || !Array.isArray(data.reports) || data.reports.length > 15
      || data.nextCursor !== null && (!isPodReportId(data.nextCursor) || cursor !== null && data.nextCursor <= cursor)) invalid();
    let last = cursor;
    for (const report of data.reports) {
      if (!summary(report, false) || last !== null && report.id <= last || data.nextCursor !== null && report.id > data.nextCursor) invalid();
      last = report.id;
    }
  } else if (operation === 'report') {
    if (!exact(data, ['podId', 'report']) || !exact(data.report, ['id', 'state']) || !isPodReportId(data.report.id)
      || !['open', 'dismissed', 'removed'].includes(data.report.state)) invalid();
  } else {
    if (!exact(data, ['podId', 'report']) || !summary(data.report, true) || data.report.id !== reportId) invalid();
    const { source, state, observedRevision } = data.report;
    if (source?.state === 'removed') {
      if (!exact(source, ['state']) || state === 'removing' && !isPodReportRevision(data.report.pendingRevision)) invalid();
    }
    else if (!exact(source, ['state', 'revision', 'text']) || state === 'removed' || !isPodReportRevision(source.revision)
      || source.state !== (source.revision === observedRevision ? 'current' : 'changed')
      || typeof source.text !== 'string' || source.text.length < 1 || source.text.length > (data.report.kind === 'meetup' ? 160 : 8192)) invalid();
  }
  return value;
}
