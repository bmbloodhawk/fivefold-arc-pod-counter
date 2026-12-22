export const exactPublicObject = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable);

export const blockVersionFields = data => Number.isSafeInteger(data?.blockVersion) && data.blockVersion >= 0 ? ['blockVersion'] : [];
export const blockListFullMessage = 'Your block list is full. This person wasn’t blocked. Review your list in My profile → Settings → Blocked players and game hosts.';

const leaseFields = ['uid', 'targetAccountId', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration'];
const generation = value => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;
const definitiveCodes = ['DISABLED', 'INPUT', 'FORBIDDEN', 'UNAVAILABLE', 'CONFLICT', 'RATE_LIMIT'];
const accountCodes = ['ACCOUNT_AUTH_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_INPUT', 'INVALID_JSON', 'BODY_TOO_LARGE'];

export function createPublicCardRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl }, {
  route, prefix, messages, otherDefinitive = [], resolveRetryConflict = false, projectResponse, validateCapability,
}) {
  let active;
  const code = name => prefix + '_' + name;
  const fail = (name, status) => Object.assign(new Error(name === 'BLOCK_FULL' ? blockListFullMessage : messages[name]),
    { code: code(name) }, status ? { status } : {});
  const known = new Set([...definitiveCodes.map(code), ...accountCodes, ...otherDefinitive]);
  const close = state => { state?.controller.abort(); if (state) state.attempt = null; if (active === state) active = null; };
  const current = state => {
    try { return active === state && isAccountAccessCurrent(state.lease) === true && leaseFields.every(key => state.lease[key] === state.pinned[key]); }
    catch { return false; }
  };
  const check = state => { if (!current(state)) { close(state); throw fail('STALE'); } };
  async function dispatch(state, call, retry = false) {
    check(state);
    if (call.mutation && (state.busy || state.attempt && !retry)) throw fail('BUSY');
    const wasUncertain = retry && state.attempt === call;
    let sent = false, definitive = false, settledConflict = false;
    if (call.mutation) { state.busy = true; state.attempt = call; }
    try {
      const token = await getAccountToken(state.lease);
      check(state);
      if (typeof token !== 'string' || !token.trim()) { close(state); throw fail('AUTH'); }
      const requestStartedAt = projectResponse && call.operation !== 'capability' ? performance.now() : undefined;
      sent = true;
      const response = await fetchImpl(route + '/' + call.operation, {
        method: call.body ? 'POST' : 'GET', signal: call.watch ? AbortSignal.any([state.controller.signal, call.watch.signal]) : state.controller.signal, cache: 'no-store', credentials: 'omit',
        mode: 'same-origin', redirect: 'error', headers: { ...(call.watch ? { accept: 'text/event-stream' } : {}), authorization: 'Bearer ' + token,
          'x-account-target': state.pinned.targetAccountId, ...(call.body ? { 'content-type': 'application/json' } : {}) },
        ...(call.body ? { body: call.body } : {}),
      });
      check(state);
      let value;
      if (call.watch && response.ok) {
        if (response.headers.get('content-type') !== 'text/event-stream') throw fail('UNAVAILABLE');
        value = await call.watch.read(response);
        check(state);
        if (call.watch.signal.aborted) throw fail('UNAVAILABLE');
      } else {
        const raw = await response.text();
        check(state);
        // Twenty owner replies may each include 500 escaped quotes plus metadata.
        const limit = prefix === 'COMMUNITY_SOCIAL' && call.operation === 'my-responses' ? 24576 : 8192;
        if (raw.length > limit) throw fail('UNAVAILABLE');
        value = JSON.parse(raw);
      }
      if (!response.ok) {
        const errorCode = exactPublicObject(value, ['error']) && exactPublicObject(value.error, ['code', 'message']) ? value.error.code : null;
        definitive = known.has(errorCode) && response.status >= 400 && response.status < 500;
        const changedBlock = call.operation === 'block' && response.status === 409 && errorCode === 'GROUP_CONTENT_CONFLICT';
        if (changedBlock) definitive = true;
        settledConflict = changedBlock || resolveRetryConflict && response.status === 409 && errorCode === code('CONFLICT');
        if (call.operation === 'capability' && response.status === 404 && errorCode === code('DISABLED')) return null;
        if (['ACCOUNT_AUTH_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED'].includes(errorCode)) {
          close(state);
          throw fail(errorCode === 'ACCOUNT_AUTH_REQUIRED' ? 'AUTH' : 'STALE');
        }
        if (['block', 'message-request', 'message-permission'].includes(call.operation)
          && response.status === 409 && errorCode === 'GROUP_CONTENT_LIMIT') throw fail('BLOCK_FULL', response.status);
        if (['submit', 'make-private', 'publish'].includes(call.operation) && response.status === 409 && errorCode === code('LIMIT') && messages.LIMIT) throw fail('LIMIT', response.status);
        throw fail(response.status === 409 ? 'CONFLICT' : 'UNAVAILABLE', response.status);
      }
      if (response.status !== 200) throw fail('UNAVAILABLE');
      if (call.operation === 'capability') {
        if (validateCapability && value?.syntheticOnly === false) return validateCapability(value);
        if (!exactPublicObject(value, ['enabled', 'syntheticOnly']) || value.enabled !== true
          || (value.syntheticOnly !== true && !(value.syntheticOnly === false && ['COME_PLAY', 'PLAYING_NOW', 'INTRODUCTION_REPORT', 'NEARBY_PLAYER_REPORT', 'NEARBY_POD_REPORT', 'COME_PLAY_REPORT'].includes(prefix)))) throw fail('UNAVAILABLE');
        return value;
      }
      if (!exactPublicObject(value, ['targetAccountId', 'data']) || value.targetAccountId !== state.pinned.targetAccountId) throw fail('UNAVAILABLE');
      call.validate(value.data);
      if (call.mutation) state.attempt = null;
      const data = structuredClone(value.data);
      return projectResponse ? projectResponse(data, response, requestStartedAt) : data;
    } catch (error) {
      if (!current(state)) { close(state); throw fail(error?.code === code('AUTH') ? 'AUTH' : 'STALE'); }
      if (call.mutation && (wasUncertain && !settledConflict || sent && !definitive)) throw fail('UNKNOWN');
      if (call.mutation) state.attempt = null;
      throw error?.code?.startsWith(prefix + '_') ? error : fail('UNAVAILABLE');
    } finally {
      if (call.mutation) state.busy = false;
    }
  }
  return { close() { close(active); }, open() {
    close(active);
    const lease = getAccountAccess();
    if (lease?.status !== 'authorized' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(lease.targetAccountId) || !lease.sessionKey
      || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(generation)) throw fail('AUTH');
    const state = { lease, pinned: Object.fromEntries(leaseFields.map(key => [key, lease[key]])), controller: new AbortController(), attempt: null, busy: false };
    active = state;
    state.opened = dispatch(state, { operation: 'capability' });
    const call = async (operation, body, validate, mutation = false, watch) => {
      const fixed = Object.freeze({ operation, ...(body ? { body: JSON.stringify(structuredClone(body)) } : {}), mutation, validate, watch });
      if (!await state.opened) throw fail('UNAVAILABLE');
      check(state);
      return dispatch(state, fixed);
    };
    return { call, opened: state.opened, isCurrent: () => current(state), close: () => close(state),
      hasUncertain: () => !!state.attempt,
      retry() { check(state); if (!state.attempt) throw fail('INPUT'); return dispatch(state, state.attempt, true); },
    };
  } };
}
