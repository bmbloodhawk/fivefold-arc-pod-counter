import { blockVersionFields, createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=4';

const messages = { AUTH: 'Sign in to use Playing Now.', STALE: 'Your account changed. Reopen Playing Now.',
  BUSY: 'Finish or retry the current change first.', INPUT: 'Refresh Playing Now before continuing.',
  CONFLICT: 'The status changed. Refresh before continuing.', UNKNOWN: 'The change may have worked. Retry the same change to check.',
  UNAVAILABLE: 'This Playing Now status is unavailable.' };
const fail = name => Object.assign(new Error(messages[name]), { code: 'PLAYING_NOW_' + name });
const id = value => typeof value === 'string' && /^playing_now_[a-f0-9]{64}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const reference = value => exact(value, ['id', 'revision']) && id(value.id) && revision(value.revision) && value.revision > 0;

export function parsePlayingNowFragment(hash) {
  if (typeof hash !== 'string' || hash.length > 140) return null;
  const params = new URLSearchParams(hash.replace(/^#/, '')), raw = params.get('revision');
  if ([...params.keys()].length !== 2 || !/^[1-9][0-9]{0,15}$/.test(raw ?? '')) return null;
  const link = { id: params.get('playing-now'), revision: Number(raw) };
  return reference(link) ? Object.freeze(link) : null;
}

function ownerState(data, expectedId) {
  const point = exact(data, ['declaration']) ? data.declaration : null;
  if (!exact(point, ['id', 'revision', 'active', 'declaredAt', 'expiresAt']) || !id(point.id) || expectedId && point.id !== expectedId
    || !revision(point.revision) || typeof point.active !== 'boolean') throw fail('UNAVAILABLE');
  if (point.revision ? !time(point.declaredAt) || !time(point.expiresAt) || point.expiresAt <= point.declaredAt
    : point.active || point.declaredAt !== null || point.expiresAt !== null) throw fail('UNAVAILABLE');
  return point;
}

function projectTiming(data, response, requestStartedAt) {
  if (data.blocked) return data;
  const point = data.declaration, header = response.headers.get('x-playing-now-observed-at') ?? '';
  const observedAt = /^(?:0|[1-9][0-9]{0,15})$/.test(header) ? Number(header) : NaN;
  const active = point.active !== false && time(point.expiresAt) && time(observedAt)
    && point.expiresAt > observedAt && (point.declaredAt === undefined || observedAt >= point.declaredAt);
  // Starting at the send time spends the entire response wait, even when the
  // server sampled later. A delayed response cannot extend the local display.
  return { ...data, deadline: active ? requestStartedAt + (point.expiresAt - observedAt) : null };
}

export function createPlayingNowRequest(options) {
  const request = createPublicCardRequest(options, { route: '/api/community/playing-now', prefix: 'PLAYING_NOW', messages,
    resolveRetryConflict: true, otherDefinitive: ['GROUP_CONTENT_LIMIT'], projectResponse: projectTiming });
  return { close: request.close, open() {
    const { call, ...handle } = request.open();
    const change = (operation, input, expectedId) => {
      const body = structuredClone(input);
      if (!id(expectedId) || !exact(body, ['expectedRevision', 'requestId'])
        || !revision(body.expectedRevision) || body.expectedRevision === Number.MAX_SAFE_INTEGER
        || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)) return Promise.reject(fail('INPUT'));
      return call(operation, body, data => {
        const point = ownerState(data, expectedId), increased = point.revision === body.expectedRevision + 1;
        if (operation === 'declare' ? !increased : point.active || !increased && point.revision !== body.expectedRevision) throw fail('UNAVAILABLE');
      }, true);
    };
    return { ...handle, state: () => call('state', undefined, ownerState),
      declare: (input, expectedId) => change('declare', input, expectedId), withdraw: (input, expectedId) => change('withdraw', input, expectedId),
      block(input) {
        const body = structuredClone(input);
        if (!exact(body, ['id', 'revision', ...blockVersionFields(body)]) || !id(body.id)
          || !revision(body.revision) || body.revision < 1) return Promise.reject(fail('INPUT'));
        return call('block', body, data => {
          if (!exact(data, ['id', 'blocked']) || data.id !== body.id || data.blocked !== true) throw fail('UNAVAILABLE');
        }, true);
      },
      read(input) {
        const fixed = structuredClone(input);
        if (!reference(fixed)) return Promise.reject(fail('INPUT'));
        return call('open', fixed, data => {
          const fields = ['declaration', ...blockVersionFields(data)];
          if (!exact(data, fields) && !(exact(data, [...fields, 'canBlock']) && data.canBlock === false)) throw fail('UNAVAILABLE');
          const point = data.declaration;
          if (!exact(point, ['id', 'revision', 'expiresAt']) || point.id !== fixed.id || point.revision !== fixed.revision || !time(point.expiresAt)) throw fail('UNAVAILABLE');
        });
      },
    };
  } };
}
