const messages = { COME_PLAY_AUTH: 'Sign in to open this come-play card.', COME_PLAY_STALE: 'Your account changed. Reopen the card.',
  COME_PLAY_BUSY: 'Finish or retry the current change first.', COME_PLAY_INPUT: 'Refresh the meetup before continuing.',
  COME_PLAY_CONFLICT: 'The meetup or public card changed. Refresh before continuing.', COME_PLAY_UNKNOWN: 'The change may have worked. Retry the same change to check.',
  COME_PLAY_UNAVAILABLE: 'This come-play card is unavailable.' };
const fail = (code, status) => Object.assign(new Error(messages[code]), { code }, status ? { status } : {});
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable);
const id = value => typeof value === 'string' && /^come_play_[a-f0-9]{64}$/.test(value);
const revision = value => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const encoder = new TextEncoder();
const planText = (value, bytes) => typeof value === 'string' && value.trim().length > 0 && encoder.encode(value).length <= bytes && !/[\u0000-\u001f\u007f]/.test(value);
const caption = value => typeof value === 'string' && value.length > 0 && Array.from(value).length <= 80
  && value === value.normalize('NFC').trim().replace(/\s+/gu, ' ') && !/[\p{Cc}\p{Cf}<>]/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function source(value) { return typeof value.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
  && typeof value.planId === 'string' && /^plan_[a-f0-9]{64}$/.test(value.planId) && Number.isInteger(value.planRevision) && value.planRevision >= 1 && value.planRevision <= 128; }
function card(value, expectedId) {
  if (!exact(value, ['id', 'title', 'startsAt', 'timeZone', ...(Object.hasOwn(value ?? {}, 'venueCaption') ? ['venueCaption'] : [])])
    || !id(value.id) || expectedId && value.id !== expectedId || !planText(value.title, 160)
    || !Number.isSafeInteger(value.startsAt) || value.startsAt < 0 || value.startsAt > 8_640_000_000_000_000
    || !planText(value.timeZone, 100) || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value.timeZone)
    || Object.hasOwn(value, 'venueCaption') && !caption(value.venueCaption)) throw fail('COME_PLAY_UNAVAILABLE');
  new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
}
export function parseComePlayFragment(hash) {
  if (typeof hash !== 'string' || hash.length > 140) return null;
  const params = new URLSearchParams(hash.replace(/^#/, '')), value = params.get('come-play');
  return [...params.keys()].length === 1 && id(value) ? value : null;
}
export function createPublicComePlayRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl }) {
  let active; const leaseFields = ['uid', 'targetAccountId', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration'];
  const close = state => { state?.controller.abort(); if (state) state.attempt = null; if (active === state) active = null; };
  const current = state => { try { return active === state && isAccountAccessCurrent(state.lease) === true && leaseFields.every(key => state.lease[key] === state.pinned[key]); } catch { return false; } };
  const check = state => { if (!current(state)) { close(state); throw fail('COME_PLAY_STALE'); } };
  async function dispatch(state, call, retry = false) {
    check(state); if (call.mutation && (state.busy || state.attempt && !retry)) throw fail('COME_PLAY_BUSY');
    const wasUncertain = retry && state.attempt === call; let sent = false, definitive = false;
    if (call.mutation) { state.busy = true; state.attempt = call; }
    try {
      const token = await getAccountToken(state.lease); check(state); if (typeof token !== 'string' || !token.trim()) { close(state); throw fail('COME_PLAY_AUTH'); }
      sent = true;
      const response = await fetchImpl('/api/community/come-play/' + call.operation, { method: call.body ? 'POST' : 'GET', signal: state.controller.signal,
        cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error', headers: { authorization: 'Bearer ' + token,
          'x-account-target': state.pinned.targetAccountId, ...(call.body ? { 'content-type': 'application/json' } : {}) }, ...(call.body ? { body: call.body } : {}) });
      check(state); const raw = await response.text(); check(state); if (raw.length > 8192) throw fail('COME_PLAY_UNAVAILABLE'); const value = JSON.parse(raw);
      if (!response.ok) {
        const code = exact(value, ['error']) && exact(value.error, ['code', 'message']) ? value.error.code : null;
        definitive = ['COME_PLAY_DISABLED', 'COME_PLAY_INPUT', 'COME_PLAY_FORBIDDEN', 'COME_PLAY_UNAVAILABLE', 'COME_PLAY_CONFLICT', 'COME_PLAY_RATE_LIMIT',
          'ACCOUNT_AUTH_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_INPUT', 'INVALID_JSON', 'BODY_TOO_LARGE', 'GROUP_REGISTRY_LIMIT'].includes(code) && response.status >= 400 && response.status < 500;
        if (call.operation === 'capability' && response.status === 404 && code === 'COME_PLAY_DISABLED') return null;
        if (code === 'ACCOUNT_AUTH_REQUIRED' || ['ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED'].includes(code)) { close(state); throw fail(code === 'ACCOUNT_AUTH_REQUIRED' ? 'COME_PLAY_AUTH' : 'COME_PLAY_STALE'); }
        throw fail(response.status === 409 ? 'COME_PLAY_CONFLICT' : 'COME_PLAY_UNAVAILABLE', response.status);
      }
      if (response.status !== 200) throw fail('COME_PLAY_UNAVAILABLE');
      if (call.operation === 'capability') { if (!exact(value, ['enabled', 'syntheticOnly']) || value.enabled !== true || value.syntheticOnly !== true) throw fail('COME_PLAY_UNAVAILABLE'); return value; }
      if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== state.pinned.targetAccountId) throw fail('COME_PLAY_UNAVAILABLE');
      call.validate(value.data); if (call.mutation) state.attempt = null; return structuredClone(value.data);
    } catch (error) {
      if (!current(state)) { close(state); throw fail(error?.code === 'COME_PLAY_AUTH' ? 'COME_PLAY_AUTH' : 'COME_PLAY_STALE'); }
      if (call.mutation && (wasUncertain || sent && !definitive)) throw fail('COME_PLAY_UNKNOWN');
      if (call.mutation) state.attempt = null;
      throw error?.code?.startsWith('COME_PLAY_') ? error : fail('COME_PLAY_UNAVAILABLE');
    } finally { if (call.mutation) state.busy = false; }
  }
  return { close() { close(active); }, open() {
    close(active); const lease = getAccountAccess();
    if (lease?.status !== 'authorized' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(lease.targetAccountId) || !lease.sessionKey
      || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(revision)) throw fail('COME_PLAY_AUTH');
    const state = { lease, pinned: Object.fromEntries(leaseFields.map(key => [key, lease[key]])), controller: new AbortController(), attempt: null, busy: false }; active = state;
    const call = async (operation, body, validate) => {
      const fixed = Object.freeze({ operation, ...(body ? { body: JSON.stringify(structuredClone(body)) } : {}), mutation: ['publish', 'withdraw'].includes(operation), validate });
      if (!await state.opened) throw fail('COME_PLAY_UNAVAILABLE'); check(state); return dispatch(state, fixed);
    };
    state.opened = dispatch(state, { operation: 'capability' });
    const planCall = (operation, input) => {
      const body = structuredClone(input), publish = operation === 'publish';
      if (!exact(body, ['podId', 'planId', 'planRevision', ...(publish ? ['expectedRevision', 'previewDigest'] : [])]) || !source(body)
        || publish && (!revision(body.expectedRevision) || !digest(body.previewDigest))) return Promise.reject(fail('COME_PLAY_INPUT'));
      return call(operation, body, data => {
        if (!exact(data, publish ? ['card', 'revision'] : ['card', 'expectedRevision', 'previewDigest'])
          || publish && data.revision !== body.expectedRevision + 1 || !publish && (!revision(data.expectedRevision) || !digest(data.previewDigest))) throw fail('COME_PLAY_UNAVAILABLE');
        card(data.card);
      });
    };
    return { opened: state.opened, isCurrent: () => current(state), close: () => close(state), hasUncertain: () => !!state.attempt,
      preview: input => planCall('preview', input), publish: input => planCall('publish', input),
      read: identifier => { if (!id(identifier)) return Promise.reject(fail('COME_PLAY_INPUT')); return call('open', { id: identifier }, data => { if (!exact(data, ['card'])) throw fail('COME_PLAY_UNAVAILABLE'); card(data.card, identifier); }); },
      withdraw: input => {
        const body = structuredClone(input); if (!exact(body, ['id', 'expectedRevision']) || !id(body.id) || !revision(body.expectedRevision) || body.expectedRevision < 1) return Promise.reject(fail('COME_PLAY_INPUT'));
        return call('withdraw', body, data => { if (!exact(data, ['id', 'revision']) || data.id !== body.id || data.revision !== body.expectedRevision + 1) throw fail('COME_PLAY_UNAVAILABLE'); });
      },
      retry: () => { check(state); if (!state.attempt) throw fail('COME_PLAY_INPUT'); return dispatch(state, state.attempt, true); },
    };
  } };
}
