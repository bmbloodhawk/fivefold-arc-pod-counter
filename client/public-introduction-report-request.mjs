import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { validateComePlayCard } from './public-come-play-request.mjs?v=13';

export const introductionReportReasons = Object.freeze({ spam: 'Spam', harassment: 'Harassment', other: 'Something else' });
const introductionId = value => typeof value === 'string' && /^introduction_[a-f0-9]{64}$/.test(value);
const introductionReportId = value => typeof value === 'string' && /^introduction_report_[a-f0-9]{64}$/.test(value);
const comePlayId = value => typeof value === 'string' && /^come_play_[a-f0-9]{64}$/.test(value);
const comePlayReportId = value => typeof value === 'string' && /^come_play_report_[a-f0-9]{64}$/.test(value);
const nearbyListingId = value => typeof value === 'string' && /^nl_[A-Za-z0-9_-]{1,64}$/.test(value);
const nearbyReportId = value => typeof value === 'string' && /^nearby_player_report_[a-f0-9]{64}$/.test(value);
const postRef = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nearbyPodReportId = value => typeof value === 'string' && /^nearby_pod_report_[a-f0-9]{64}$/.test(value);
import { validNearbyAreaId as areaId } from './nearby-areas.mjs?v=3';
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value > 0;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const reason = value => typeof value === 'string' && Object.hasOwn(introductionReportReasons, value);

export function parseIntroductionReportFragment(hash) {
  if (typeof hash !== 'string') return null;
  const match = /^#introduction-report=(introduction_report_[a-f0-9]{64})$/.exec(hash);
  return match ? Object.freeze({ reportId: match[1] }) : null;
}

export function parseComePlayReportFragment(hash) {
  const match = typeof hash === 'string' && /^#come-play-report=(come_play_report_[a-f0-9]{64})$/.exec(hash);
  return match ? Object.freeze({ reportId: match[1], kind: 'come-play-report' }) : null;
}

export function parseNearbyPlayerReportFragment(hash) {
  const match = typeof hash === 'string' && /^#nearby-player-report=(nearby_player_report_[a-f0-9]{64})$/.exec(hash);
  return match ? Object.freeze({ reportId: match[1], kind: 'nearby-player-report' }) : null;
}

export function parseNearbyPodReportFragment(hash) {
  const match = typeof hash === 'string' && /^#nearby-pod-report=(nearby_pod_report_[a-f0-9]{64})$/.exec(hash);
  return match ? Object.freeze({ reportId: match[1], kind: 'nearby-pod-report' }) : null;
}

function projectIntroductionRecovery(data, response) {
  // The JSON stays compatible with clients using the earlier exact decoder.
  if (data.report?.introductionId && response.headers.get('x-introduction-report-can-finish-hide') === 'true') data.report.canFinishHide = true;
  return data;
}

function createReportRequest(options, kind) {
  const comePlay = kind === 'come-play', nearbyPod = kind === 'nearby-pod', nearby = nearbyPod || kind === 'nearby-player';
  const [prefix, content, route, sourceField, sourceId, reportId] = nearby
    ? [nearbyPod ? 'NEARBY_POD_REPORT' : 'NEARBY_PLAYER_REPORT', 'Nearby listing', nearbyPod ? 'nearby/pod-reports' : 'nearby/player-reports',
      'listingId', nearbyListingId, nearbyPod ? nearbyPodReportId : nearbyReportId]
    : comePlay ? ['COME_PLAY_REPORT', 'announcement', 'come-play-reports', 'comePlayId', comePlayId, comePlayReportId]
      : ['INTRODUCTION_REPORT', 'introduction', 'introduction-reports', 'introductionId', introductionId, introductionReportId];
  const messages = { AUTH: 'Sign in to use ' + content + ' reports.', STALE: 'Your account changed. Reopen the report.',
    BUSY: 'Finish or retry the current action first.', INPUT: 'Check the report and try again.',
    LIMIT: 'Report limit reached. This report was not submitted.',
    CONFLICT: 'The ' + content + ' or report changed. Refresh before retrying.',
    UNKNOWN: 'The action may have worked. Retry the same action to check.',
    UNAVAILABLE: 'This ' + content + ' report is unavailable.' };
  const fail = name => Object.assign(new Error(messages[name]), { code: prefix + '_' + name });
  const base = '/api/community/' + route;
  const { fetchImpl } = options;
  const transport = nearby ? { ...options, fetchImpl(path, init) {
    if (path !== base + '/detail') return fetchImpl(path, init);
    const representation = nearbyPod ? 'x-nearby-pod-report-representation' : 'x-nearby-player-report-representation';
    return fetchImpl(path, { ...init, headers: { ...init.headers, [representation]: '2' } });
  } } : options;
  const request = createPublicCardRequest(transport, { route: base, prefix, messages,
    resolveRetryConflict: true, otherDefinitive: [prefix + '_LIMIT', prefix + '_TARGET_CHANGED'],
    projectResponse: kind === 'introduction' ? projectIntroductionRecovery : undefined });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    function read(data, fields, expectedId) {
      const report = data?.report;
      if (!exact(data, ['report']) || !exact(report, fields) || !reportId(report.reportId)
        || expectedId && report.reportId !== expectedId) throw fail('UNAVAILABLE');
      return report;
    }
    return { ...handle,
      ...(nearby ? { context(id, watch) {
        if (!reportId(id) || watch && (!nearbyPod || typeof watch.retire !== 'function' || !watch.signal)) throw fail('INPUT');
        return call('context', { reportId: id }, data => {
          const post = nearbyPod && Object.hasOwn(data ?? {}, 'post');
          if (!exact(data, ['card', 'publicationRevision', ...(post ? ['post'] : [])]) || !revision(data.publicationRevision)
            || post && (!exact(data.post, ['text', 'createdAt', 'postRef']) || !postRef(data.post.postRef)
              || !timestamp(data.post.createdAt) || typeof data.post.text !== 'string' || !data.post.text.trim() || data.post.text.length > 500)
            || !exact(data.card, ['displayName', 'introduction'])
            || typeof data.card.displayName !== 'string' || !data.card.displayName || data.card.displayName.length > 64
            || typeof data.card.introduction !== 'string' || data.card.introduction.length > 160) throw fail('UNAVAILABLE');
        }, false, watch && { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      } } : comePlay ? { context(id) {
        if (!comePlayId(id)) throw fail('INPUT');
        return call('context', { comePlayId: id }, data => {
          if (!exact(data, ['card', 'publicationRevision', 'canReport']) || !revision(data.publicationRevision)
            || typeof data.canReport !== 'boolean') throw fail('UNAVAILABLE');
          validateComePlayCard(data.card, id);
        });
      } } : {}),
      submit(body) {
        const post = nearbyPod && Object.hasOwn(body ?? {}, 'postRef');
        if (!exact(body, [sourceField, 'publicationRevision', 'reason', 'requestId', ...(nearby ? ['areaId'] : []), ...(post ? ['postRef'] : [])])
          || !sourceId(body[sourceField]) || post && !postRef(body.postRef)
          || nearby && !areaId(body.areaId)
          || !revision(body.publicationRevision) || !reason(body.reason) || !requestId(body.requestId)) throw fail('INPUT');
        return call('submit', body, data => read(data, ['reportId']), true);
      },
      detail(id) {
        if (!reportId(id)) throw fail('INPUT');
        return call('detail', { reportId: id }, data => {
          const recovery = (comePlay || nearby) && Object.hasOwn(data?.report ?? {}, 'canFinishHide');
          const hide = nearby && Object.hasOwn(data?.report ?? {}, 'canHide');
          const pending = nearby && Object.hasOwn(data?.report ?? {}, 'hidePending');
          const post = nearbyPod && Object.hasOwn(data?.report ?? {}, 'postRef');
          const hidePost = post && Object.hasOwn(data.report, 'canHidePost');
          const postTarget = post && Object.hasOwn(data.report, 'hideTarget');
          const report = read(data, ['reportId', sourceField, 'publicationRevision', 'reason', 'submittedAt', 'state', ...(post ? ['postRef'] : []),
            ...(hidePost ? ['canHidePost'] : []), ...(postTarget ? ['hideTarget'] : []),
            ...(recovery ? ['canFinishHide'] : []), ...(hide ? ['canHide'] : []), ...(pending ? ['hidePending'] : [])], id);
          if (!sourceId(report[sourceField]) || post && !postRef(report.postRef) || !revision(report.publicationRevision) || !reason(report.reason)
            || !timestamp(report.submittedAt) || !['open', 'hidden', 'declined'].includes(report.state)
            || recovery && (report.canFinishHide !== true || report.state === 'declined')
            || hide && (recovery || report.canHide !== true || report.state !== 'open')
            || hidePost && (!hide || report.canHidePost !== true)
            || postTarget && (report.hideTarget !== 'post' || hide || report.state === 'declined')
            || pending && (recovery || hide || report.hidePending !== true || report.state !== 'open')) throw fail('UNAVAILABLE');
        });
      },
      decide(body) {
        const finishing = body?.action === 'finish-hide';
        const decisions = nearbyPod ? ['hide', 'decline', 'hide-post', 'hide-listing'] : ['hide', 'decline'];
        if (!exact(body, ['reportId', 'action', ...(finishing ? [] : ['requestId'])]) || !reportId(body.reportId)
          || !finishing && (!decisions.includes(body.action) || !requestId(body.requestId))) throw fail('INPUT');
        return call('decide', body, data => {
          const report = read(data, ['reportId', 'state'], body.reportId);
          if (report.state !== (body.action === 'decline' ? 'declined' : 'hidden')) throw fail('UNAVAILABLE');
        }, true);
      },
    };
  } };
}
export const createIntroductionReportRequest = options => createReportRequest(options, 'introduction');
export const createComePlayReportRequest = options => createReportRequest(options, 'come-play');
export const createNearbyPlayerReportRequest = options => createReportRequest(options, 'nearby-player');
export const createNearbyPodReportRequest = options => createReportRequest(options, 'nearby-pod');

const reviewValidators = { introduction: introductionReportId, 'come-play': comePlayReportId,
  'nearby-player': nearbyReportId, 'nearby-pod': nearbyPodReportId };
const validOffset = value => Number.isSafeInteger(value) && value >= 0 && value < 192 && value % 6 === 0;
const reviewUnavailable = () => Object.assign(new Error('Report review is unavailable.'), { code: 'REPORT_REVIEW_UNAVAILABLE' });

export function createPublicReviewRequest(options) {
  const request = createPublicCardRequest(options, {
    route: '/api/community/report-review', prefix: 'REPORT_REVIEW',
    messages: { AUTH: 'Sign in to review reports.', STALE: 'Reopen report review.', UNAVAILABLE: 'Report review is unavailable.' },
    validateCapability(value) {
      if (!exact(value, ['enabled', 'syntheticOnly', 'scopes']) || value.enabled !== true
        || !Array.isArray(value.scopes) || !value.scopes.length || value.scopes.length > 4
        || value.scopes.some(key => typeof key !== 'string' || !Object.hasOwn(reviewValidators, key))
        || new Set(value.scopes).size !== value.scopes.length) throw reviewUnavailable();
      return value;
    },
  });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    return { ...handle, async list(scope, offset = 0) {
      const allowed = await handle.opened;
      if (!allowed?.scopes?.includes(scope) || !validOffset(offset)) throw reviewUnavailable();
      return call('list', { scope, offset }, data => {
        if (!exact(data, ['scope', 'offset', 'items', 'more']) || data.scope !== scope || data.offset !== offset
          || typeof data.more !== 'boolean' || data.more && !validOffset(offset + 6)
          || !Array.isArray(data.items) || data.items.length > 6) throw reviewUnavailable();
        const seen = new Set();
        for (const item of data.items) {
          if (!exact(item, ['reportId', 'submittedAt', 'reason', 'pendingHide']) || !reviewValidators[scope](item.reportId)
            || !timestamp(item.submittedAt) || typeof item.reason !== 'string' || !Object.hasOwn(introductionReportReasons, item.reason)
            || typeof item.pendingHide !== 'boolean' || seen.has(item.reportId)) throw reviewUnavailable();
          seen.add(item.reportId);
        }
      });
    } };
  } };
}
