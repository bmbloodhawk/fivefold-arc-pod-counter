const messages = {
  PRIVATE_CHALLENGE_AUTH: 'Sign in with your saved profile to open private challenges.',
  PRIVATE_CHALLENGE_STALE: 'Your account session changed. Reopen private challenges.',
  PRIVATE_CHALLENGE_INPUT: 'Check the private challenge details.',
  PRIVATE_CHALLENGE_BUSY: 'Finish or retry the current request first.',
  PRIVATE_CHALLENGE_NOT_FOUND: 'This private challenge is unavailable.',
  PRIVATE_CHALLENGE_CONFLICT: 'The details changed. Review them again.',
  PRIVATE_CHALLENGE_FULL: 'This challenge has reached its 40-reply limit.',
  PRIVATE_CHALLENGE_UNAVAILABLE: 'Private challenges are unavailable. Try again.',
  PRIVATE_CHALLENGE_UNKNOWN: 'The change may have worked. Retry the same request to check.',
};
class PrivateChallengeError extends Error { constructor(code) { super(messages[code]); this.code = code; } }
const invalid = () => new PrivateChallengeError('PRIVATE_CHALLENGE_INPUT');
const requireShape = valid => { if (!valid) throw invalid(); };
function copy(value, names) {
  requireShape(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
  const keys = Reflect.ownKeys(value); requireShape(keys.length === names.length);
  const output = {};
  for (const name of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    requireShape(names.includes(name) && descriptor?.enumerable && Object.hasOwn(descriptor, 'value'));
    output[name] = descriptor.value;
  }
  return output;
}
const targetId = v => typeof v === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(v);
const podId = v => typeof v === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(v);
const planId = v => typeof v === 'string' && /^plan_[a-f0-9]{64}$/.test(v);
const threadId = v => typeof v === 'string' && /^challenge_[a-f0-9]{64}$/.test(v);
const requestId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(v);
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const time = v => Number.isSafeInteger(v) && v >= 0 && v <= 8_640_000_000_000_000;
const bytes = new TextEncoder();
const text = (v, max, multiline = false) => typeof v === 'string' && !!v.trim() && bytes.encode(v).length <= max
  && !(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(v);
const label = (v, max = 24) => typeof v === 'string' && !!v && [...v].length <= max && !/[\p{Cc}\p{Cf}<>]/u.test(v)
  && v === v.normalize('NFC').trim().replace(/\s+/gu, ' ');
const requestCode = v => typeof v === 'string' && /^tc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/.test(v);
const approvalCode = v => typeof v === 'string' && /^ta1\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(v);
function canonicalBase64(value, size) {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return false;
  try { const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
    return (size === undefined || raw.length === size) && btoa(raw).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_') === value;
  } catch { return false; }
}
function opaque(value) {
  if (typeof value !== 'string' || value.length > 8192) return false;
  const parts = value.split('.');
  return parts.length === 5 && parts[0] === 'p2a1' && /^[A-Za-z0-9_-]{1,24}$/.test(parts[1]) && canonicalBase64(parts[2], 12)
    && parts[3].length <= 5462 && canonicalBase64(parts[3]) && canonicalBase64(parts[4], 16);
}
const cursor = v => v === null || typeof v === 'string' && v.length <= 1400 && /^pfc1\.[A-Za-z0-9_-]+$/.test(v) && canonicalBase64(v.slice(5));
const contextFields = ['sourcePodId', 'planId', 'planRevision'];
const routes = {
  preflight: ['request/preflight', contextFields], prepareRequest: ['request/prepare', contextFields],
  commitRequest: ['request/commit', ['preparedAction'], true], reviewRequest: ['request/review', ['requestCode']],
  prepareApproval: ['approval/prepare', ['requestCode', 'privateLabel', 'enabled']], commitApproval: ['approval/commit', ['preparedAction'], true],
  reviewApproval: ['approval/review', [...contextFields, 'approvalCode']], prepareDisable: ['disable/prepare', ['sourcePodId', 'contactId']],
  commitDisable: ['disable/commit', ['preparedAction'], true], prepareSend: ['send/prepare', [...contextFields, 'approvalCode', 'requestId']],
  commitSend: ['send/commit', ['preparedAction'], true], pending: ['pending', ['limit', 'cursor']],
  openThread: ['thread/open', ['sourcePodId', 'id']], reply: ['thread/reply', ['sourcePodId', 'id', 'requestId', 'text'], true],
  decline: ['thread/decline', ['sourcePodId', 'id', 'requestId'], true],
};
function capture(operation, input) {
  const route = routes[operation], payload = copy(input, route[1]);
  for (const [key, value] of Object.entries(payload)) {
    requireShape(key === 'sourcePodId' ? podId(value) : key === 'planId' ? planId(value)
      : key === 'planRevision' ? Number.isInteger(value) && value >= 1 && value <= 128
        : key === 'id' ? threadId(value) : key === 'requestId' ? requestId(value) : key === 'privateLabel' ? label(value)
          : key === 'contactId' ? hash(value) : key === 'enabled' ? value === true : key === 'requestCode' ? requestCode(value)
            : key === 'approvalCode' ? approvalCode(value) : key === 'preparedAction' ? opaque(value)
              : key === 'limit' ? Number.isInteger(value) && value >= 1 && value <= 8 : key === 'cursor' ? cursor(value)
                : key === 'text' && text(value, 8192, true));
  }
  return { operation, payload: Object.freeze(payload), path: route[0], mutation: route[2] === true };
}
function preview(value) {
  const v = copy(value, ['source', 'meetup']), source = copy(v.source, ['name']), meetup = copy(v.meetup, ['title', 'startsAt', 'timeZone', 'status']);
  requireShape(label(source.name, 80) && text(meetup.title, 160) && time(meetup.startsAt) && text(meetup.timeZone, 100) && meetup.status === 'scheduled');
  new Intl.DateTimeFormat('en', { timeZone: meetup.timeZone }); return { source, meetup };
}
function ownReference(value) {
  const v = copy(value, ['sourcePodId', 'contactId']); requireShape(podId(v.sourcePodId) && hash(v.contactId)); return v;
}
function pointer(value, input) {
  requireShape(podId(value.sourcePodId) && threadId(value.id) && (!input || value.sourcePodId === input.sourcePodId && value.id === input.id));
  return { sourcePodId: value.sourcePodId, id: value.id };
}
function item(value, input, replies = false) {
  requireShape(value?.role === 'sender' || value?.role === 'recipient');
  const v = copy(value, ['sourcePodId', 'id', 'role', 'preview', ...(value.role === 'sender' ? ['privateLabel'] : []), ...(replies ? ['replies'] : [])]);
  const output = { ...pointer(v, input), role: v.role, preview: preview(v.preview) };
  if (v.role === 'sender') { requireShape(label(v.privateLabel)); output.privateLabel = v.privateLabel; }
  if (replies) {
    requireShape(Array.isArray(v.replies) && v.replies.length <= 40); output.replies = v.replies.map(reply);
    requireShape(new Set(output.replies.map(row => row.id)).size === output.replies.length);
  }
  return output;
}
function reply(value) {
  const v = copy(value, ['id', 'text', 'createdAt', 'isMine']);
  requireShape(typeof v.id === 'string' && /^challenge_reply_[a-f0-9]{64}$/.test(v.id) && text(v.text, 8192, true) && time(v.createdAt) && typeof v.isMine === 'boolean'); return v;
}
function receipt(call, value, target) {
  const v = copy(value, ['targetAccountId', 'data']); requireShape(v.targetAccountId === target);
  const { operation, payload } = call; let data;
  if (operation.startsWith('prepare')) {
    const approval = operation === 'prepareApproval', send = operation === 'prepareSend', disable = operation === 'prepareDisable';
    const raw = copy(v.data, ['preparedAction', ...(disable ? [] : ['preview']), ...(approval ? ['ownReference'] : []), ...(send ? ['privateLabel'] : [])]);
    requireShape(opaque(raw.preparedAction)); data = { preparedAction: raw.preparedAction, ...(disable ? {} : { preview: preview(raw.preview) }) };
    if (approval) data.ownReference = ownReference(raw.ownReference);
    if (send) { requireShape(label(raw.privateLabel)); data.privateLabel = raw.privateLabel; }
  } else if (['preflight', 'reviewRequest', 'reviewApproval', 'commitRequest', 'commitApproval'].includes(operation)) {
    const approval = operation === 'commitApproval', request = operation === 'commitRequest', review = operation === 'reviewApproval';
    const raw = copy(v.data, ['preview', ...(approval ? ['approvalCode', 'ownReference'] : []), ...(request ? ['requestCode'] : []), ...(review ? ['privateLabel'] : [])]);
    data = { preview: preview(raw.preview) };
    if (approval) { requireShape(approvalCode(raw.approvalCode)); data.approvalCode = raw.approvalCode; data.ownReference = ownReference(raw.ownReference); }
    if (request) { requireShape(requestCode(raw.requestCode)); data.requestCode = raw.requestCode; }
    if (review) { requireShape(label(raw.privateLabel)); data.privateLabel = raw.privateLabel; }
  } else if (operation === 'commitDisable') { data = copy(v.data, ['disabled']); requireShape(data.disabled === true); }
  else if (operation === 'pending') {
    const raw = copy(v.data, ['items', 'nextCursor']);
    requireShape(Array.isArray(raw.items) && raw.items.length <= payload.limit && cursor(raw.nextCursor) && (raw.nextCursor === null || raw.nextCursor !== payload.cursor));
    data = { items: raw.items.map(row => item(row)), nextCursor: raw.nextCursor };
    requireShape(new Set(data.items.map(row => row.sourcePodId + ':' + row.id)).size === data.items.length);
  } else if (operation === 'openThread') data = item(v.data, payload, true);
  else if (operation === 'commitSend') { data = copy(v.data, ['sourcePodId', 'id']); pointer(data); }
  else {
    const decline = operation === 'decline', raw = copy(v.data, ['sourcePodId', 'id', decline ? 'declined' : 'reply']);
    data = pointer(raw, payload);
    if (decline) { requireShape(raw.declined === true); data.declined = true; }
    else { data.reply = reply(raw.reply); requireShape(data.reply.isMine && data.reply.text === payload.text); }
  }
  return { targetAccountId: target, data };
}
const errorCodes = {
  400: ['POD_TO_PLAYER_HTTP_INPUT', 'ACCOUNT_INPUT', 'GROUP_CONTENT_INPUT'],
  401: ['GROUP_AUTH_REQUIRED'], 404: ['GROUP_CONTENT_UNAVAILABLE'], 405: ['POD_TO_PLAYER_HTTP_METHOD'],
  409: ['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_LIMIT'],
  413: ['POD_TO_PLAYER_HTTP_BODY_LIMIT'], 415: ['POD_TO_PLAYER_HTTP_MEDIA_TYPE'], 429: ['POD_TO_PLAYER_HTTP_RATE_LIMIT'],
  503: ['POD_TO_PLAYER_HTTP_UNAVAILABLE', 'ACCOUNT_UNAVAILABLE', 'GROUP_CONTENT_STORAGE'],
};
function errorCode(raw, status, operation) {
  try {
    const value = copy(JSON.parse(raw), ['error']), error = copy(value.error, ['code', 'message']);
    if (error.code === 'GROUP_CONTENT_LIMIT' && operation !== 'reply') return null;
    return typeof error.message === 'string' && error.message.length <= 512 && errorCodes[status]?.includes(error.code) ? error.code : null;
  } catch { return null; }
}
const sameReference = (a, b) => !!a && !!b && a.sourcePodId === b.sourcePodId && a.contactId === b.contactId;

// One view owns one actual account lease and at most one uncertain mutation.
// Attempts stay in memory only; reopening/reloading never creates a replacement.
export function createPrivateChallengeRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl } = {}) {
  if ([getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl].some(fn => typeof fn !== 'function')) throw new PrivateChallengeError('PRIVATE_CHALLENGE_UNAVAILABLE');
  let active;
  function retire(state) {
    if (!state) return; if (active === state) active = undefined;
    state.controller.abort(); state.lease = state.attempt = state.approval = state.disable = state.reductionReference = null;
  }
  function current(state) {
    const lease = state.lease;
    try { return active === state && !!lease && isAccountAccessCurrent(lease) === true && lease.status === 'authorized'
      && ['uid', 'targetAccountId', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration'].every(key => lease[key] === state.pinned[key]); }
    catch { return false; }
  }
  function check(state) { if (!current(state)) { retire(state); throw new PrivateChallengeError('PRIVATE_CHALLENGE_STALE'); } }
  async function send(state, call, retry = false) {
    check(state);
    const approvalReduction = state.attempt?.operation === 'commitApproval' && state.attempt.payload.preparedAction === state.approval?.preparedAction;
    const reductionReference = approvalReduction ? state.approval.ownReference : state.attempt?.operation === 'commitDisable' ? state.reductionReference : null;
    const reducing = !!state.attempt && (call.operation === 'prepareDisable' && sameReference(call.payload, reductionReference)
      || call.operation === 'commitDisable' && call.payload.preparedAction === state.disable?.preparedAction && state.disable.inheritedFrom === state.attempt);
    if (state.busy || state.attempt && !retry && !reducing) throw new PrivateChallengeError('PRIVATE_CHALLENGE_BUSY');
    const wasUncertain = retry && state.attempt === call || reducing && call.mutation;
    const inheritedFrom = reducing ? state.attempt : null;
    if (reducing && call.mutation) state.reductionReference = { ...state.disable.ownReference };
    state.busy = true; let dispatched = false, definitive = false, observedUnavailable = false, fullReply = false;
    if (call.mutation) state.attempt = call;
    try {
      const token = await getAccountToken(state.lease); check(state);
      if (typeof token !== 'string' || !token.trim()) { retire(state); throw new PrivateChallengeError('PRIVATE_CHALLENGE_AUTH'); }
      const init = { method: call.operation === 'capability' ? 'GET' : 'POST', cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error',
        signal: state.controller.signal, headers: { authorization: 'Bearer ' + token, ...(call.body ? { 'content-type': 'application/json' } : {}) }, ...(call.body ? { body: call.body } : {}) };
      dispatched = true; const response = await fetchImpl('/api/community/private-challenges/' + call.path, init); check(state);
      const raw = await response.text(); check(state);
      // Forty 8192-byte replies can double in JSON escaping, plus safe metadata.
      requireShape(typeof raw === 'string' && raw.length <= 768 * 1024);
      if (!response.ok) {
        const code = errorCode(raw, response.status, call.operation);
        observedUnavailable = code === 'GROUP_CONTENT_UNAVAILABLE' && response.status === 404;
        fullReply = code === 'GROUP_CONTENT_LIMIT' && response.status === 409 && call.operation === 'reply';
        definitive = !!code && response.status >= 400 && response.status < 500;
        if (code && (response.status === 401 || response.status === 409 && ['ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED'].includes(code))) {
          retire(state); throw new PrivateChallengeError(response.status === 401 ? 'PRIVATE_CHALLENGE_AUTH' : 'PRIVATE_CHALLENGE_STALE');
        }
        if (call.operation === 'capability' && response.status === 404) return null;
        if (fullReply) throw new PrivateChallengeError('PRIVATE_CHALLENGE_FULL');
        throw new PrivateChallengeError(response.status === 404 ? 'PRIVATE_CHALLENGE_NOT_FOUND' : response.status === 409 ? 'PRIVATE_CHALLENGE_CONFLICT' : 'PRIVATE_CHALLENGE_UNAVAILABLE');
      }
      requireShape(response.status === 200); const value = JSON.parse(raw); check(state);
      let result;
      if (call.operation === 'capability') { result = copy(value, ['enabled', 'newInvitesEnabled']); requireShape(result.enabled === true && typeof result.newInvitesEnabled === 'boolean'); }
      else result = receipt(call, value, state.pinned.targetAccountId);
      if (call.operation === 'prepareApproval') state.approval = { preparedAction: result.data.preparedAction, ownReference: { ...result.data.ownReference } };
      if (call.operation === 'prepareDisable') state.disable = { preparedAction: result.data.preparedAction, ownReference: { ...call.payload }, inheritedFrom };
      if (call.operation === 'commitDisable') state.reductionReference = null;
      if (call.mutation) state.attempt = null;
      return result;
    } catch (cause) {
      if (!current(state)) { retire(state); throw new PrivateChallengeError(cause?.code === 'PRIVATE_CHALLENGE_AUTH' ? cause.code : 'PRIVATE_CHALLENGE_STALE'); }
      // The server checks an already-admitted exact reply BEFORE its limit.
      // A validated reply-limit denial therefore settles this nonadmitted body.
      if (call.mutation && !fullReply && (wasUncertain || dispatched && !definitive)) {
        const error = new PrivateChallengeError('PRIVATE_CHALLENGE_UNKNOWN');
        if (observedUnavailable) error.observedUnavailable = true;
        throw error;
      }
      if (call.mutation) state.attempt = null;
      if (cause instanceof PrivateChallengeError && cause.code !== 'PRIVATE_CHALLENGE_INPUT') throw cause;
      throw new PrivateChallengeError('PRIVATE_CHALLENGE_UNAVAILABLE');
    } finally { state.busy = false; }
  }
  return {
    close() { retire(active); },
    open() {
      retire(active);
      const state = { controller: new AbortController(), lease: null, attempt: null, busy: false }; active = state;
      const opened = (async () => {
        const lease = getAccountAccess();
        if (lease?.status !== 'authorized' || !targetId(lease.targetAccountId) || typeof lease.uid !== 'string' || !lease.uid
          || !lease.sessionKey || typeof lease.sessionKey !== 'object' || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(Number.isSafeInteger)) {
          retire(state); throw new PrivateChallengeError('PRIVATE_CHALLENGE_AUTH');
        }
        state.lease = lease; state.pinned = Object.fromEntries(['uid', 'targetAccountId', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration'].map(key => [key, lease[key]]));
        return send(state, { operation: 'capability', path: 'capability', mutation: false });
      })();
      const handle = { opened, isCurrent: () => current(state), close: () => retire(state), pinnedLease() { check(state); return state.lease; },
        hasUncertain: () => !!state.attempt && current(state),
        async retry() { check(state); if (!state.attempt) throw invalid(); return send(state, state.attempt, true); } };
      for (const operation of Object.keys(routes)) handle[operation] = async input => {
        const call = capture(operation, input); check(state);
        call.body = JSON.stringify({ targetAccountId: state.pinned.targetAccountId, ...call.payload });
        return send(state, Object.freeze(call));
      };
      return handle;
    },
  };
}
