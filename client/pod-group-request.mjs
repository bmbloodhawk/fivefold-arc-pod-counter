const messages = {
  POD_GROUP_AUTH: 'Sign in with an existing account to open the conversation.',
  POD_GROUP_STALE: 'This conversation has closed. Open it again to continue.',
  POD_GROUP_BUSY: 'Finish or check the current conversation request first.',
  POD_GROUP_INPUT: 'Check the conversation request.',
  POD_GROUP_UNAVAILABLE: 'Conversation access is unavailable.',
  POD_GROUP_UNKNOWN: 'The change may have applied. Check the conversation before retrying the same request.',
};
class RequestError extends Error {
  constructor(code, message = messages[code]) { super(message); this.code = code; }
}
const invalid = () => new RequestError('POD_GROUP_INPUT');
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function fields(value, required, optional = []) {
  return plain(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}
const podKey = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const targetKey = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const entryKey = value => typeof value === 'string' && /^(?:message|plan)_[a-f0-9]{64}$/.test(value);
const rootKey = value => typeof value === 'string' && /^(?:post|message|plan)_[a-f0-9]{64}$/.test(value);
const requestKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const revision = value => Number.isInteger(value) && value >= 1 && value <= 128;
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const bytes = new TextEncoder();
function text(value, max, multiline = false) {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0 && bytes.encode(value).length <= max
    && !(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value);
}
function content(kind, value) {
  if (kind === 'message' && fields(value, ['text']) && text(value.text, 8192, true)) return { text: value.text };
  if (kind !== 'meetup' || !fields(value, ['title', 'startsAt', 'timeZone', 'place', 'status'])
    || !text(value.title, 160) || !time(value.startsAt) || !text(value.timeZone, 100)
    || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(value.timeZone) || !fields(value.place, ['kind', 'label'])
    || !['public-venue', 'private-area', 'remote'].includes(value.place.kind) || !text(value.place.label, 320)
    || !['scheduled', 'cancelled'].includes(value.status)) throw invalid();
  new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
  return { title: value.title, startsAt: value.startsAt, timeZone: value.timeZone,
    place: { kind: value.place.kind, label: value.place.label }, status: value.status };
}

function decodeCursor(value) {
  return JSON.parse(atob(value.slice(4).replace(/-/g, '+').replace(/_/g, '/')));
}
function advances(key, previous, direction) {
  if (previous == null) return true;
  const from = decodeCursor(previous).key;
  return direction === 'desc' ? key < from : key > from;
}
function validCursor(value, podId, direction, previous) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 512 || !/^pg1\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const decoded = decodeCursor(value);
    if (!fields(decoded, ['podId', 'direction', 'key']) || decoded.podId !== podId || decoded.direction !== direction
      || typeof decoded.key !== 'string' || !/^i_\d{16}_(message|plan)_[a-f0-9]{64}$/.test(decoded.key)
      || !time(Number(decoded.key.slice(2, 18))) || !advances(decoded.key, previous, direction)) return false;
    const canonical = btoa(JSON.stringify({ podId, direction, key: decoded.key })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    return value === 'pg1.' + canonical;
  } catch { return false; }
}
function pageInput(podId, value, open) {
  if (!fields(value, [], open ? ['limit', 'latest'] : ['limit', 'cursor', 'direction'])
    || Object.hasOwn(value, 'latest') && value.latest !== true) throw invalid();
  const { limit = 20, cursor = null, direction = 'asc' } = value;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !['asc', 'desc'].includes(direction)
    || !validCursor(cursor, podId, direction) || Object.values(value).includes(undefined)) throw invalid();
  return { ...value };
}
const privateStates = Object.freeze({ allow: 'available', invite: 'invited', interested: 'interested', decline: 'declined', withdraw: 'withdrawn' });
const memberId = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);
function capture(podId, target, operation, id, input) {
  if (!podKey(podId)) throw invalid();
  const base = '/api/competitions/pods/' + podId + '/conversation';
  let path, payload, method = 'POST';
  if (operation === 'open' || operation === 'history') {
    path = '/' + operation;
    payload = pageInput(podId, input, operation === 'open');
  } else if (operation === 'challengeState' || operation === 'changeChallenge') {
    const change = operation === 'changeChallenge';
    if (!entryKey(id) || !id.startsWith('plan_') || !fields(input,
      change ? ['planRevision', 'operation', 'expectedVersion', 'requestId'] : ['planRevision'], ['memberId'])
      || !revision(input.planRevision) || 'memberId' in input && !memberId(input.memberId)
      || change && (typeof input.operation !== 'string' || !Object.hasOwn(privateStates, input.operation) || !Number.isSafeInteger(input.expectedVersion)
        || input.expectedVersion < 0 || !requestKey(input.requestId))) throw invalid();
    payload = input;
    path = '/plans/' + id + '/challenge/' + (change ? 'change' : 'state');
  } else if (operation === 'create') {
    if (!fields(input, ['kind', 'createRequestId', 'content']) || !requestKey(input.createRequestId)) throw invalid();
    path = '/entries';
    payload = { kind: input.kind, createRequestId: input.createRequestId, content: content(input.kind, input.content) };
  } else {
    if (!entryKey(id)) throw invalid();
    const kind = id.startsWith('plan_') ? 'meetup' : 'message';
    path = '/entries/' + id;
    if (operation === 'remove') {
      if (!fields(input, [])) throw invalid();
      method = 'DELETE'; payload = {};
    } else {
      const cancel = operation === 'cancel';
      if (!fields(input, cancel ? ['requestId', 'expectedRevision'] : ['requestId', 'expectedRevision', 'content'])
        || !requestKey(input.requestId) || !revision(input.expectedRevision) || cancel && kind !== 'meetup') throw invalid();
      payload = { requestId: input.requestId, expectedRevision: input.expectedRevision };
      if (cancel) path += '/cancel';
      else { method = 'PATCH'; payload.content = content(kind, input.content); }
    }
  }
  const body = JSON.stringify(operation === 'open' ? payload : { targetAccountId: target, ...payload });
  return { operation, id, path: base + path, method, payload, body };
}

function memberRow(row, feedKind, parentId) {
  if (!fields(row, ['id', 'kind', 'isMine', 'createdAt', 'updatedAt', 'revision', 'content', 'author', 'actions', ...(parentId ? ['parentId'] : [])])
    || (feedKind ? !feedKey(row.id, feedKind) || row.kind !== feedKind : !entryKey(row.id) || row.kind !== (row.id.startsWith('plan_') ? 'meetup' : 'message'))
    || typeof row.isMine !== 'boolean' || !time(row.createdAt) || !time(row.updatedAt) || row.updatedAt < row.createdAt
    || !revision(row.revision) || !fields(row.author, ['label']) || !fields(row.actions, ['edit', 'cancel', 'remove'])
    || Object.values(row.actions).some(value => typeof value !== 'boolean')) throw invalid();
  const label = row.author.label;
  if (typeof label !== 'string' || !label || [...label].length > 80 || /[\p{Cc}\p{Cf}<>]/u.test(label)
    || label !== label.normalize('NFC').trim().replace(/\s+/gu, ' ')) throw invalid();
  // Canonical field order also permits semantic comparisons on mutation receipts.
  row.content = content(feedKind ? 'message' : row.kind, row.content);
  return row;
}
function receipt(state, call, status, value) {
  const { operation, payload, id } = call;
  if (status !== (operation === 'create' ? 201 : 200) || !fields(value, ['targetAccountId', 'data'])
    || value.targetAccountId !== state.target || value.data?.podId !== state.podId) throw invalid();
  const data = value.data;
  if (operation === 'challengeState' || operation === 'changeChallenge') {
    if (!fields(data, ['podId', 'planId', 'planRevision', 'memberId', 'state', 'version'])
      || data.planId !== id || data.planRevision !== payload.planRevision || !memberId(data.memberId)
      || payload.memberId && data.memberId !== payload.memberId || !Number.isSafeInteger(data.version) || data.version < 0
      || !['none', ...Object.values(privateStates)].includes(data.state) || operation === 'changeChallenge'
      && (data.version !== payload.expectedVersion + 1 || data.state !== privateStates[payload.operation])) throw invalid();
  } else if (operation === 'open' || operation === 'history') {
    if (!fields(data, ['podId', 'entries', 'nextCursor']) || !Array.isArray(data.entries)
      || data.entries.length > (payload.limit ?? 20) || !validCursor(data.nextCursor, state.podId, payload.latest ? 'desc' : payload.direction ?? 'asc', payload.cursor)) throw invalid();
    for (const row of data.entries) memberRow(row);
  } else if (operation === 'remove') {
    if (!fields(data, ['podId', 'id', 'removed']) || data.id !== id || data.removed !== true) throw invalid();
  } else {
    if (!fields(data, ['podId', 'entry'])) throw invalid();
    const entry = memberRow(data.entry);
    if (!entry.isMine || (operation === 'create' ? entry.kind !== payload.kind : entry.id !== id)
      || entry.revision !== (operation === 'create' ? 1 : payload.expectedRevision + 1)
      || (operation === 'cancel' ? entry.content.status !== 'cancelled'
        : JSON.stringify(entry.content) !== JSON.stringify(payload.content))) throw invalid();
  }
  return value;
}

const feedKey = (value, kind) => typeof value === 'string' && new RegExp('^' + kind + '_[a-f0-9]{64}$').test(value);
function feedCursor(value, podId, parentId, previous) {
  if (value === null) return true;
  const prefix = parentId ? 'pc1.' : 'pf1.', direction = parentId ? 'asc' : 'desc', kind = parentId ? 'comment' : 'post';
  if (typeof value !== 'string' || value.length > 512 || !value.startsWith(prefix) || !/^[A-Za-z0-9_-]+$/.test(value.slice(4))) return false;
  try {
    const row = decodeCursor(value);
    if (!fields(row, parentId ? ['podId', 'parentId', 'direction', 'key'] : ['podId', 'direction', 'key'])
      || row.podId !== podId || row.direction !== direction || parentId && row.parentId !== parentId
      || typeof row.key !== 'string' || !new RegExp('^i_\\d{16}_' + kind + '_[a-f0-9]{64}$').test(row.key)
      || !time(Number(row.key.slice(2, 18))) || !advances(row.key, previous, direction)) return false;
    const canonical = { podId, ...(parentId ? { parentId } : {}), direction, key: row.key };
    return value === prefix + btoa(JSON.stringify(canonical)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  } catch { return false; }
}
function captureFeed(podId, target, operation, identifier, input) {
  if (!podKey(podId)) throw invalid();
  const comment = ['comments', 'createComment', 'editComment', 'removeComment'].includes(operation);
  const parentId = comment ? typeof identifier === 'string' ? identifier : identifier?.parentId : undefined;
  const id = comment ? identifier?.id : identifier;
  if (comment && !rootKey(parentId)) throw invalid();
  let path, method = 'POST', payload;
  if (operation === 'open' || operation === 'history' || operation === 'comments') {
    if (!fields(input, [], operation === 'open' ? ['limit'] : ['limit', 'cursor']) || Object.values(input).includes(undefined)
      || !Number.isInteger(input.limit ?? 20) || (input.limit ?? 20) < 1 || (input.limit ?? 20) > 20
      || !feedCursor(input.cursor ?? null, podId, parentId)) throw invalid();
    path = comment ? '/posts/' + parentId + '/comments/history' : '/' + operation; payload = { ...input };
  } else if (operation === 'create' || operation === 'createComment') {
    if (!fields(input, ['createRequestId', 'content']) || !requestKey(input.createRequestId)) throw invalid();
    path = comment ? '/posts/' + parentId + '/comments' : '/posts';
    payload = { createRequestId: input.createRequestId, content: content('message', input.content) };
  } else {
    if (!feedKey(id, comment ? 'comment' : 'post')) throw invalid();
    path = comment ? '/posts/' + parentId + '/comments/' + id : '/posts/' + id;
    if (operation === 'remove' || operation === 'removeComment') {
      if (!fields(input, [])) throw invalid(); method = 'DELETE'; payload = {};
    } else {
      if (!['edit', 'editComment'].includes(operation) || !fields(input, ['requestId', 'expectedRevision', 'content'])
        || !requestKey(input.requestId) || !revision(input.expectedRevision)) throw invalid();
      method = 'PATCH'; payload = { requestId: input.requestId, expectedRevision: input.expectedRevision, content: content('message', input.content) };
    }
  }
  return { operation, id, parentId, path: '/api/competitions/pods/' + podId + '/feed' + path, method, payload,
    body: JSON.stringify(operation === 'open' ? payload : { targetAccountId: target, ...payload }) };
}
function feedRow(row, parentId, allowRemoved = false) {
  if (allowRemoved && fields(row, ['id', 'kind', 'removed']) && feedKey(row.id, 'post') && row.kind === 'post' && row.removed === true) return row;
  const kind = parentId ? 'comment' : 'post';
  if (!fields(row, ['id', 'kind', 'isMine', 'createdAt', 'updatedAt', 'revision', 'content', 'author', 'actions', ...(parentId ? ['parentId'] : [])])
    || !feedKey(row.id, kind) || row.kind !== kind || parentId && row.parentId !== parentId) throw invalid();
  if (row.actions?.cancel !== false) throw invalid();
  return memberRow(row, kind, parentId);
}
function feedReceipt(state, call, status, value) {
  const { operation, payload, parentId, id } = call, creating = operation === 'create' || operation === 'createComment';
  if (status !== (creating ? 201 : 200) || !fields(value, ['targetAccountId', 'data'])
    || value.targetAccountId !== state.target || value.data?.podId !== state.podId) throw invalid();
  const data = value.data, extra = parentId ? ['parentId'] : [];
  if (parentId && data.parentId !== parentId) throw invalid();
  if (['open', 'history', 'comments'].includes(operation)) {
    if (!fields(data, ['podId', ...extra, ...(parentId ? ['parentRemoved'] : []), 'entries', 'nextCursor'])
      || parentId && typeof data.parentRemoved !== 'boolean' || !Array.isArray(data.entries)
      || data.entries.length > (payload.limit ?? 20) || !feedCursor(data.nextCursor, state.podId, parentId, payload.cursor)) throw invalid();
    data.entries = data.entries.map(row => feedRow(row, parentId, !parentId));
  } else if (operation === 'remove' || operation === 'removeComment') {
    if (!fields(data, ['podId', ...extra, 'id', 'removed']) || data.id !== id || data.removed !== true) throw invalid();
  } else {
    if (!fields(data, ['podId', ...extra, 'entry'])) throw invalid();
    const row = feedRow(data.entry, parentId);
    if (!row.isMine || !creating && row.id !== id || row.revision !== (creating ? 1 : payload.expectedRevision + 1)
      || JSON.stringify(row.content) !== JSON.stringify(payload.content)) throw invalid();
    data.entry = row;
  }
  return value;
}

function discussionCursor(value, podId, previous) {
  if (value === null) return true;
  if (typeof value !== 'string' || value.length > 512 || !/^pd1\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const row = decodeCursor(value);
    if (!fields(row, ['podId', 'direction', 'key']) || row.podId !== podId || row.direction !== 'desc'
      || typeof row.key !== 'string' || !/^i_\d{16}_(?:post|message|plan)_[a-f0-9]{64}$/.test(row.key)
      || !time(Number(row.key.slice(2, 18))) || !advances(row.key, previous, 'desc')) return false;
    return value === 'pd1.' + btoa(JSON.stringify({ podId, direction: 'desc', key: row.key })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  } catch { return false; }
}
function discussionRow(row) {
  if (row?.removed === true) {
    if (!fields(row, ['id', 'kind', 'removed']) || !rootKey(row.id)
      || row.kind !== (row.id.startsWith('plan_') ? 'meetup' : row.id.split('_')[0])) throw invalid();
    return row;
  }
  return row?.kind === 'post' ? feedRow(row) : memberRow(row);
}
function captureDiscussions(podId, target, operation, identifier, input) {
  if (operation === 'open' || operation === 'history') {
    if (!podKey(podId) || !fields(input, [], operation === 'open' ? ['limit'] : ['limit', 'cursor', 'direction'])
      || Object.hasOwn(input, 'direction') && input.direction !== 'desc' || Object.values(input).includes(undefined)
      || !Number.isInteger(input.limit ?? 20) || (input.limit ?? 20) < 1 || (input.limit ?? 20) > 20
      || !discussionCursor(input.cursor ?? null, podId)) throw invalid();
    const { direction, ...payload } = input;
    return { family: 'discussions', operation, payload, path: '/api/competitions/pods/' + podId + '/discussions/' + operation,
      method: 'POST', body: JSON.stringify(operation === 'open' ? payload : { targetAccountId: target, ...payload }) };
  }
  const feed = ['comments', 'createComment', 'editComment', 'removeComment'].includes(operation)
    || operation === 'create' && input.kind === 'post' || typeof identifier === 'string' && identifier.startsWith('post_');
  const body = feed && operation === 'create' ? (() => {
    if (!fields(input, ['kind', 'createRequestId', 'content'])) throw invalid();
    return { createRequestId: input.createRequestId, content: input.content };
  })() : input;
  return { ...(feed ? captureFeed : capture)(podId, target, operation, identifier, body), family: feed ? 'feed' : 'group' };
}
function discussionReceipt(state, call, status, value) {
  if (status !== 200 || !fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== state.target
    || !fields(value.data, ['podId', 'entries', 'nextCursor']) || value.data.podId !== state.podId
    || !Array.isArray(value.data.entries) || value.data.entries.length > (call.payload.limit ?? 20)
    || !discussionCursor(value.data.nextCursor, state.podId, call.payload.cursor)) throw invalid();
  value.data.entries = value.data.entries.map(discussionRow);
  if (new Set(value.data.entries.map(row => row.id)).size !== value.data.entries.length) throw invalid();
  return value;
}

// Only known status/code pairs are meaningful. Dependency messages and private
// details never become client error text.
const codesByStatus = {
  400: ['GROUP_HTTP_INPUT', 'ACCOUNT_INPUT', 'GROUP_SERVICE_INPUT', 'GROUP_CONTENT_INPUT', 'GROUP_REGISTRY_INPUT'],
  401: ['GROUP_AUTH_REQUIRED'], 403: ['COMPETITION_ACCESS', 'IDENTITY_CLOSED'],
  404: ['GROUP_ROUTE_UNAVAILABLE', 'COMPETITION_NOT_FOUND', 'POD_DELETED', 'GROUP_CONTENT_UNAVAILABLE'],
  405: ['GROUP_HTTP_METHOD'], 409: ['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'GROUP_RESPONSE_UNAVAILABLE',
    'GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_ERASED', 'GROUP_CONTENT_LIMIT', 'GROUP_REGISTRY_CLOSED', 'GROUP_REGISTRY_LIMIT'],
  413: ['GROUP_HTTP_BODY_TOO_LARGE'], 415: ['GROUP_HTTP_MEDIA_TYPE'], 429: ['GROUP_HTTP_RATE_LIMIT'],
  503: ['GROUP_HTTP_UNAVAILABLE', 'GROUP_SERVICE_UNAVAILABLE', 'ACCOUNT_UNAVAILABLE', 'GROUP_CONTENT_STORAGE', 'GROUP_REGISTRY_STORAGE'],
};
const lostAccess = new Set(['GROUP_AUTH_REQUIRED', 'COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'POD_DELETED',
  'COMPETITION_NOT_FOUND', 'ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED', 'GROUP_REGISTRY_CLOSED']);
function responseError(status, value) {
  if (!Number.isInteger(status) || !fields(value, ['error']) || !fields(value.error, ['code', 'message'])
    || !codesByStatus[status]?.includes(value.error.code) || !text(value.error.message, 512)) return null;
  const code = value.error.code;
  const message = lostAccess.has(code) ? 'Conversation access changed. Open the Pod again to check access.'
    : status === 429 ? 'Too many requests. Try again later.'
      : status === 409 || status === 404 ? 'Check the current conversation before making another change.'
        : status === 503 ? messages.POD_GROUP_UNAVAILABLE : messages.POD_GROUP_INPUT;
  return new RequestError(code, message);
}

// The host supplies its existing paired account access reader, token getter and
// exact lease guard. Each open owns one view and at most one unresolved mutation.
function createPodRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl } = {}, feed = false) {
  const discussions = feed === 'discussions';
  if ([getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl].some(fn => typeof fn !== 'function')) {
    throw new RequestError('POD_GROUP_UNAVAILABLE');
  }
  let active;
  function retire(state) {
    if (active === state) active = undefined;
    if (state) { state.live?.close(); state.ready = false; state.attempt = null; state.lease = null; }
  }
  function current(state) {
    const lease = state.lease;
    if (active !== state || !lease) return false;
    try {
      return isAccountAccessCurrent(lease) === true && lease.status === 'authorized'
        && lease.uid === state.uid && lease.targetAccountId === state.target
        && lease.sessionKey === state.sessionKey && lease.hostEpoch === state.hostEpoch
        && lease.profileEpoch === state.profileEpoch && lease.viewGeneration === state.viewGeneration
        && active === state && state.lease === lease;
    } catch { return false; }
  }
  function requireCurrent(state) {
    if (!current(state)) { retire(state); throw new RequestError('POD_GROUP_STALE'); }
  }
  async function send(state, call, attempt) {
    let dispatched = false, failure, terminal = false;
    try {
      requireCurrent(state);
      let token;
      try { token = await getAccountToken(state.lease); }
      catch (cause) {
        requireCurrent(state);
        if (['ACCOUNT_RECOVERY_STALE', 'ACCOUNT_SESSION_CHANGED', 'ACCOUNT_SESSION_DISPOSED'].includes(cause?.code)) {
          failure = new RequestError('POD_GROUP_STALE'); terminal = true;
        } else if (cause?.status === 401 || cause?.code === 'ACCOUNT_RECOVERY_BLOCKED') {
          failure = new RequestError('POD_GROUP_AUTH'); terminal = true;
        }
        throw cause;
      }
      requireCurrent(state);
      if (typeof token !== 'string' || !token.trim()) {
        terminal = true; failure = new RequestError('POD_GROUP_AUTH'); throw failure;
      }
      const options = { method: call.method, cache: 'no-store', mode: 'same-origin', credentials: 'omit', redirect: 'error',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: call.body };
      requireCurrent(state);
      dispatched = true;
      const response = await fetchImpl(call.path, options);
      requireCurrent(state);
      const raw = await response.text();
      requireCurrent(state);
      // 20 maximal canonical rows, including JSON escaping, fit below this cap.
      if (typeof raw !== 'string' || raw.length > 512 * 1024) throw invalid();
      const value = JSON.parse(raw);
      requireCurrent(state);
      const status = response.status;
      if (status !== 200 && status !== 201) {
        const known = responseError(status, value);
        if (known && !(attempt && status === 503)) {
          failure = known.code === 'GROUP_AUTH_REQUIRED' ? new RequestError('POD_GROUP_AUTH') : known;
          terminal = lostAccess.has(known.code);
        }
        throw invalid();
      }
      const data = (call.family === 'discussions' ? discussionReceipt : call.family === 'group' ? receipt : feed ? feedReceipt : receipt)(state, call, status, value);
      requireCurrent(state);
      if (attempt) state.attempt = null;
      if (call.operation === 'open') state.ready = true;
      return data;
    } catch {
      requireCurrent(state);
      const unknown = Boolean(attempt && dispatched && !failure);
      if (terminal || call.operation === 'open') retire(state);
      else if (attempt) {
        // A token or HTTP admission denial cannot settle a previous ambiguous write.
        attempt.inFlight = false;
        if (unknown) attempt.unknown = true;
        else if (!attempt.unknown || (dispatched && !failure?.code.startsWith('GROUP_HTTP_')
          && failure?.code !== 'GROUP_ROUTE_UNAVAILABLE')) state.attempt = null;
      }
      throw failure ?? new RequestError(unknown ? 'POD_GROUP_UNKNOWN' : 'POD_GROUP_UNAVAILABLE');
    }
  }
  function prepare(state, operation, id, input) {
    try { return (discussions ? captureDiscussions : feed ? captureFeed : capture)(state.podId, state.target, operation, id, structuredClone(input)); }
    catch { throw invalid(); }
  }
  async function start(state, operation, id, input) {
    requireCurrent(state);
    if (!state.ready) throw new RequestError('POD_GROUP_BUSY');
    let call;
    try { call = prepare(state, operation, id, input); } finally { requireCurrent(state); }
    if (operation === 'history' || operation === 'comments' || operation === 'challengeState') return send(state, call);
    if (state.attempt) throw new RequestError('POD_GROUP_BUSY');
    const attempt = { call, inFlight: true, unknown: false };
    state.attempt = attempt;
    return send(state, call, attempt);
  }
  async function retry(state) {
    requireCurrent(state);
    const attempt = state.attempt;
    if (!attempt) throw new RequestError('POD_GROUP_BUSY', 'There is no saved request to retry in this conversation.');
    if (attempt.inFlight || !attempt.unknown) throw new RequestError('POD_GROUP_BUSY');
    attempt.inFlight = true;
    return send(state, attempt.call, attempt);
  }
  function subscribe(state, scope, hooks) {
    requireCurrent(state);
    if (!state.ready || !fields(scope, [], feed ? ['parentId'] : [])
      || Object.hasOwn(scope, 'parentId') && !rootKey(scope.parentId)
      || ['onEntry', 'onMissed', 'onClosed'].some(key => typeof hooks?.[key] !== 'function')) throw invalid();
    const { parentId } = scope, { onEntry, onMissed, onClosed } = hooks;
    const url = '/api/competitions/pods/' + state.podId + (discussions ? '/discussions/events' : feed ? '/feed/events' : '/conversation/events');
    const body = JSON.stringify({ targetAccountId: state.target, ...(parentId ? { parentId } : {}) });
    state.live?.close();
    let controller, reconnect, delay = 1000;
    const live = { close() {
      if (state.live !== live) return;
      state.live = null;
      clearTimeout(reconnect);
      controller?.abort();
    } };
    state.live = live;
    function denied() {
      if (state.live !== live) return;
      live.close();
      try { onClosed(); } finally { retire(state); }
    }
    function stillHere() {
      if (state.live !== live) return false;
      if (current(state)) return true;
      denied();
      return false;
    }
    async function connect() {
      if (!stillHere()) return;
      controller = new AbortController();
      let reader;
      try {
        const token = await getAccountToken(state.lease);
        if (!stillHere()) return;
        if (typeof token !== 'string' || !token.trim()) { denied(); return; }
        const response = await fetchImpl(url, { method: 'POST', cache: 'no-store', mode: 'same-origin',
          credentials: 'omit', redirect: 'error', signal: controller.signal, body,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'text/event-stream' } });
        if (!stillHere()) return;
        if (response.status !== 200) {
          if (response.status === 401 || response.status === 403) { denied(); return; }
          const raw = await response.text();
          if (!stillHere()) return;
          const error = raw.length <= 4096 && responseError(response.status, JSON.parse(raw));
          if (error && lostAccess.has(error.code)) { denied(); return; }
          throw invalid();
        }
        if (response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream') throw invalid();
        reader = response.body.getReader();
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let buffer = '', ready = false;
        while (stillHere()) {
          const { value, done } = await reader.read();
          if (!stillHere()) return;
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = buffer.indexOf('\n\n')) !== -1) {
            if (cut > 65536) throw invalid();
            const frame = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            if (frame.startsWith(':') && !frame.includes('\n')) continue;
            if (!frame.startsWith('data:') || frame.includes('\n')) throw invalid();
            const event = JSON.parse(frame.slice(5));
            if (!stillHere()) return;
            if (fields(event, ['type']) && event.type === 'closed') { denied(); return; }
            if (!ready && fields(event, ['type']) && event.type === 'ready') { ready = true; delay = 1000; continue; }
            if (!ready) throw invalid();
            if (fields(event, ['type']) && event.type === 'missed') { onMissed(); continue; }
            if (!fields(event, ['type', 'entry']) || event.type !== 'entry') throw invalid();
            const row = discussions ? event.entry?.kind === 'comment' ? feedRow(event.entry, parentId) : discussionRow(event.entry)
              : feed ? feedRow(event.entry, event.entry?.kind === 'comment' ? parentId : undefined) : memberRow(event.entry);
            if (stillHere()) onEntry(row);
          }
          if (buffer.length > 65536) throw invalid();
        }
      } catch (error) {
        if (!stillHere()) return;
        if (error?.status === 401 || ['ACCOUNT_RECOVERY_BLOCKED', 'ACCOUNT_RECOVERY_STALE',
          'ACCOUNT_SESSION_CHANGED', 'ACCOUNT_SESSION_DISPOSED'].includes(error?.code)) { denied(); return; }
      } finally {
        controller?.abort();
        reader?.releaseLock();
      }
      if (!stillHere()) return;
      onMissed();
      if (!stillHere()) return;
      reconnect = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    }
    void connect();
    return live;
  }
  async function begin(state, options) {
    try {
      const lease = getAccountAccess();
      if (active !== state) throw new RequestError('POD_GROUP_STALE');
      if (lease?.status !== 'authorized' || !targetKey(lease.targetAccountId)
        || typeof lease.uid !== 'string' || !lease.uid || !lease.sessionKey || typeof lease.sessionKey !== 'object'
        || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(Number.isSafeInteger)) throw new RequestError('POD_GROUP_AUTH');
      Object.assign(state, { lease, target: lease.targetAccountId, uid: lease.uid, sessionKey: lease.sessionKey,
        hostEpoch: lease.hostEpoch, profileEpoch: lease.profileEpoch, viewGeneration: lease.viewGeneration });
      let call;
      try { call = prepare(state, 'open', undefined, options); } finally { requireCurrent(state); }
      return send(state, call);
    } catch (cause) {
      const stale = active !== state;
      retire(state);
      throw stale ? new RequestError('POD_GROUP_STALE') : cause instanceof RequestError ? cause : new RequestError('POD_GROUP_UNAVAILABLE');
    }
  }
  return { open(podId, options = {}) {
    retire(active);
    const state = { podId, ready: false, attempt: null };
    active = state;
    return Object.freeze({
      opened: begin(state, options),
      subscribe: (scope, hooks) => subscribe(state, scope, hooks),
      history: (page = {}) => start(state, 'history', undefined, page),
      create: input => start(state, 'create', undefined, input),
      edit: (id, input) => start(state, 'edit', id, input),
      ...(feed ? {
        comments: (parentId, page = {}) => start(state, 'comments', parentId, page),
        createComment: (parentId, input) => start(state, 'createComment', parentId, input),
        editComment: (parentId, id, input) => start(state, 'editComment', { parentId, id }, input),
        removeComment: (parentId, id) => start(state, 'removeComment', { parentId, id }, {}),
      } : {}),
      ...(!feed || discussions ? {
        cancel: (id, input) => start(state, 'cancel', id, input),
        challengeState: (id, input) => start(state, 'challengeState', id, input),
        changeChallenge: (id, input) => start(state, 'changeChallenge', id, input),
      } : {}),
      remove: (id, input = {}) => start(state, 'remove', id, input),
      retry: () => retry(state),
      isCurrent() {
        if (current(state)) return true;
        retire(state);
        return false;
      },
      close: () => retire(state),
    });
  } };
}

export const createPodGroupRequest = dependencies => createPodRequest(dependencies);
export const createPodFeedRequest = dependencies => createPodRequest(dependencies, true);
export const createPodDiscussionsRequest = dependencies => createPodRequest(dependencies, 'discussions');
