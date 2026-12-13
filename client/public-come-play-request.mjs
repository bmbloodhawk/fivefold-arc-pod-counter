import { blockVersionFields, createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=6';
import { nearbyFixtureAreas, validNearbyAreaId } from './nearby-areas.mjs?v=2';

const messages = { AUTH: 'Sign in to open this come-play card.', STALE: 'Your account changed. Reopen the card.',
  BUSY: 'Finish or retry the current change first.', INPUT: 'Refresh the meetup before continuing.',
  CONFLICT: 'The meetup or public card changed. Refresh before continuing.', UNKNOWN: 'The change may have worked. Retry the same change to check.',
  UNAVAILABLE: 'This come-play card is unavailable.' };
const fail = name => Object.assign(new Error(messages[name]), { code: 'COME_PLAY_' + name });
const id = value => typeof value === 'string' && /^come_play_[a-f0-9]{64}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const encoder = new TextEncoder();
const planText = (value, bytes) => typeof value === 'string' && value.trim().length > 0 && encoder.encode(value).length <= bytes && !/[\u0000-\u001f\u007f]/.test(value);
const caption = value => typeof value === 'string' && value.length > 0 && Array.from(value).length <= 80
  && value === value.normalize('NFC').trim().replace(/\s+/gu, ' ') && !/[\p{Cc}\p{Cf}<>]/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function source(value) { return typeof value.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
  && typeof value.planId === 'string' && /^plan_[a-f0-9]{64}$/.test(value.planId) && Number.isInteger(value.planRevision) && value.planRevision >= 1 && value.planRevision <= 128; }
export function validateComePlayCard(value, expectedId) {
  const tournament = Object.hasOwn(value ?? {}, 'kind');
  if (!exact(value, ['id', 'title', 'startsAt', 'timeZone', ...(Object.hasOwn(value ?? {}, 'venueCaption') ? ['venueCaption'] : []),
    ...(tournament ? ['kind'] : [])])
    || !id(value.id) || expectedId && value.id !== expectedId
    || (tournament ? value.kind !== 'tournament' || !caption(value.title) : !planText(value.title, 160))
    || !Number.isSafeInteger(value.startsAt) || value.startsAt < 0 || value.startsAt > 8_640_000_000_000_000
    || !planText(value.timeZone, 100) || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value.timeZone)
    || Object.hasOwn(value, 'venueCaption') && !caption(value.venueCaption)) throw fail('UNAVAILABLE');
  new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
}
export function parseComePlayFragment(hash) {
  if (typeof hash !== 'string' || hash.length > 140) return null;
  const params = new URLSearchParams(hash.replace(/^#/, '')), value = params.get('come-play');
  return [...params.keys()].length === 1 && id(value) ? value : null;
}
export function createPublicComePlayRequest(options) {
  const request = createPublicCardRequest(options, { route: '/api/community/come-play', prefix: 'COME_PLAY', messages, otherDefinitive: ['GROUP_REGISTRY_LIMIT', 'GROUP_CONTENT_LIMIT'],
    validateCapability(value) {
      if (value.enabled !== true || !(exact(value, ['enabled', 'syntheticOnly'])
        || exact(value, ['enabled', 'syntheticOnly', 'canPublish']) && value.canPublish === false)) throw fail('UNAVAILABLE');
      return value;
    } });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    const planCall = (operation, input) => {
      const body = structuredClone(input), publish = operation === 'publish';
      if (!exact(body, ['podId', 'planId', 'planRevision', ...(publish ? ['expectedRevision', 'previewDigest'] : [])]) || !source(body)
        || publish && (!revision(body.expectedRevision) || !digest(body.previewDigest))) return Promise.reject(fail('INPUT'));
      return call(operation, body, data => {
        if (!exact(data, publish ? ['card', 'revision'] : ['card', 'expectedRevision', 'previewDigest'])
          || publish && data.revision !== body.expectedRevision + 1 || !publish && (!revision(data.expectedRevision) || !digest(data.previewDigest))) throw fail('UNAVAILABLE');
        validateComePlayCard(data.card);
      }, publish);
    };
    return { ...handle,
      preview: input => planCall('preview', input), publish: input => planCall('publish', input),
      read: identifier => {
        if (!id(identifier)) return Promise.reject(fail('INPUT'));
        return call('open', { id: identifier }, data => {
          const fields = ['card', ...blockVersionFields(data)];
          if (!exact(data, fields) && !(exact(data, [...fields, 'canRequestSeat']) && data.canRequestSeat === false)) throw fail('UNAVAILABLE');
          validateComePlayCard(data.card, identifier);
        });
      },
      block: input => {
        const body = structuredClone(input);
        if (!exact(body, ['id', ...blockVersionFields(body)]) || !id(body.id)) return Promise.reject(fail('INPUT'));
        return call('block', body, data => {
          if (!exact(data, ['id', 'blocked']) || data.id !== body.id || data.blocked !== true) throw fail('UNAVAILABLE');
        }, true);
      },
      withdraw: input => {
        const body = structuredClone(input); if (!exact(body, ['id', 'expectedRevision']) || !id(body.id) || !revision(body.expectedRevision) || body.expectedRevision < 1) return Promise.reject(fail('INPUT'));
        return call('withdraw', body, data => { if (!exact(data, ['id', 'revision']) || data.id !== body.id || data.revision !== body.expectedRevision + 1) throw fail('UNAVAILABLE'); }, true);
      },
    };
  } };
}

export function createComePlayBrowseRequest(options) {
  const request = createPublicCardRequest(options, { route: '/api/community/come-play/browse', prefix: 'COME_PLAY', messages,
    validateCapability(value) {
      if (!exact(value, ['enabled', 'syntheticOnly', 'areas']) || value.enabled !== true || !Array.isArray(value.areas)
        || !value.areas.length || value.areas.length > 8 || !value.areas.every(a => exact(a, ['id', 'label']) && validNearbyAreaId(a.id)
          && typeof a.label === 'string' && a.label.length > 0 && a.label.length <= 80)) throw fail('UNAVAILABLE');
      return value;
    } });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    let areas = nearbyFixtureAreas;
    const opened = handle.opened.then(capability => { areas = capability?.areas ?? nearbyFixtureAreas; return capability; });
    return { ...handle, opened, list(areaId) {
      if (!areas.some(row => row.id === areaId)) throw fail('INPUT');
      return call('list', { areaId }, data => {
        if (!exact(data, ['areaId', 'cards']) || data.areaId !== areaId || !Array.isArray(data.cards) || data.cards.length > 8) throw fail('UNAVAILABLE');
        data.cards.forEach(item => validateComePlayCard(item));
        if (new Set(data.cards.map(item => item.id)).size !== data.cards.length) throw fail('UNAVAILABLE');
      });
    } };
  } };
}
