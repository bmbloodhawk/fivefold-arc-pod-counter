import { blockListFullMessage, blockVersionFields } from './public-card-request.mjs?v=6';

const messages = { INTRODUCTION_AUTH: 'Sign in to open public introductions.', INTRODUCTION_STALE: 'Your account changed. Reopen the introduction.',
  INTRODUCTION_BUSY: 'Finish or retry the current change first.', INTRODUCTION_INPUT: 'Check the introduction fields.',
  INTRODUCTION_CONFLICT: 'The saved introduction changed. Reload it before trying again.', INTRODUCTION_UNKNOWN: 'The change may have worked. Retry the same change to check.',
  INTRODUCTION_BLOCK_FULL: blockListFullMessage,
  INTRODUCTION_UNAVAILABLE: 'This introduction is unavailable.' };
const fail = code => Object.assign(new Error(messages[code]), { code });
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Reflect.ownKeys(value).length === fields.length && fields.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable);
const id = value => typeof value === 'string' && /^introduction_[a-f0-9]{64}$/.test(value);
const podId = value => typeof value === 'string' && /^pod_intro_[a-f0-9]{64}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const desiredFields = ['published', 'displayName', 'introduction', 'locationLabel'];
const text = (value, max) => typeof value === 'string' && value.length <= max && value === value.normalize('NFC').trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
function fields(value) { return text(value.displayName, 64) && text(value.introduction, 160) && text(value.locationLabel, 64); }
function profile(value) {
  if (!exact(value, ['introductionId', 'revision', ...desiredFields]) || !id(value.introductionId) || !integer(value.revision)
    || typeof value.published !== 'boolean' || !fields(value) || value.published && !value.displayName) throw fail('INTRODUCTION_UNAVAILABLE');
}
function publicIntroduction(row, expectedId, allowPod = false) {
  if (!exact(row, ['introductionId', 'publicationRevision', 'displayName', 'introduction', 'locationLabel']) || !(id(row.introductionId) || allowPod && podId(row.introductionId) && row.locationLabel === '')
    || expectedId && row.introductionId !== expectedId || !integer(row.publicationRevision) || row.publicationRevision < 1 || !fields(row) || !row.displayName) throw fail('INTRODUCTION_UNAVAILABLE');
}
function followState(row, expectedId) {
  if (!exact(row, ['introductionId', 'revision', 'following']) || row.introductionId !== expectedId || !integer(row.revision)
    || typeof row.following !== 'boolean' || row.following && row.revision < 1) throw fail('INTRODUCTION_UNAVAILABLE');
}
export function parseIntroductionFragment(hash) {
  if (typeof hash !== 'string' || hash.length > 150) return null;
  const params = new URLSearchParams(hash.replace(/^#/, '')), value = params.get('introduction');
  return [...params.keys()].length === 1 && id(value) ? value : null;
}
export function createPublicIntroductionRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl }) {
  let active;
  const leaseFields = ['uid', 'targetAccountId', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration'];
  const close = state => { state?.controller.abort(); if (state) state.attempt = null; if (active === state) active = null; };
  const current = state => { try { return active === state && isAccountAccessCurrent(state.lease) === true && leaseFields.every(key => state.lease[key] === state.pinned[key]); } catch { return false; } };
  const check = state => { if (!current(state)) { close(state); throw fail('INTRODUCTION_STALE'); } };
  async function dispatch(state, call, retry = false) {
    check(state); if (call.mutation && (state.busy || state.attempt && !retry)) throw fail('INTRODUCTION_BUSY');
    const wasUncertain = retry && state.attempt === call; let sent = false, definitive = false;
    if (call.mutation) { state.busy = true; state.attempt = call; }
    try {
      const token = await getAccountToken(state.lease); check(state); if (typeof token !== 'string' || !token.trim()) { close(state); throw fail('INTRODUCTION_AUTH'); }
      sent = true;
      const response = await fetchImpl('/api/community/' + (call.follow ? 'follows/' : 'introductions/') + call.operation, { method: call.method, signal: state.controller.signal,
        cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error', headers: { authorization: 'Bearer ' + token,
          'x-account-target': state.pinned.targetAccountId, ...(call.operation === 'saved' ? { 'x-community-pod-follows': '1' } : {}), ...(call.body ? { 'content-type': 'application/json' } : {}) }, ...(call.body ? { body: call.body } : {}) });
      check(state); const raw = await response.text(); check(state); if (raw.length > 16384) throw fail('INTRODUCTION_UNAVAILABLE'); const value = JSON.parse(raw);
      if (!response.ok) {
        const code = exact(value, ['error']) && exact(value.error, ['code', 'message']) ? value.error.code : null;
        const known = new Set(['INTRODUCTION_INPUT', 'INTRODUCTION_FORBIDDEN', 'INTRODUCTION_CONFLICT', 'INTRODUCTION_UNAVAILABLE', 'INTRODUCTION_STORAGE', 'INTRODUCTION_SAVE_UNKNOWN', 'INTRODUCTION_RATE_LIMIT', 'ACCOUNT_AUTH_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_UNAVAILABLE', 'ACCOUNT_INPUT', 'INVALID_JSON', 'BODY_TOO_LARGE',
          'FOLLOW_INPUT', 'FOLLOW_FORBIDDEN', 'FOLLOW_CONFLICT', 'FOLLOW_UNAVAILABLE', 'FOLLOW_STORAGE', 'FOLLOW_SAVE_UNKNOWN', 'FOLLOW_RATE_LIMIT', 'GROUP_REGISTRY_INPUT', 'GROUP_REGISTRY_CLOSED', 'GROUP_REGISTRY_LIMIT', 'GROUP_REGISTRY_STORAGE', 'GROUP_CONTENT_CONFLICT', 'GROUP_CONTENT_LIMIT']);
        definitive = known.has(code) && response.status >= 400 && response.status < 500;
        if (call.operation === 'capability' && response.status === 404 && ['INTRODUCTION_UNAVAILABLE', 'FOLLOW_UNAVAILABLE'].includes(code)) return null;
        if (code === 'ACCOUNT_AUTH_REQUIRED' || ['ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED'].includes(code)) { close(state); throw fail(code === 'ACCOUNT_AUTH_REQUIRED' ? 'INTRODUCTION_AUTH' : 'INTRODUCTION_STALE'); }
        if (call.operation === 'block' && response.status === 409 && code === 'GROUP_CONTENT_LIMIT') throw fail('INTRODUCTION_BLOCK_FULL');
        throw fail(response.status === 409 ? 'INTRODUCTION_CONFLICT' : 'INTRODUCTION_UNAVAILABLE');
      }
      if (response.status !== 200) throw fail('INTRODUCTION_UNAVAILABLE');
      if (call.operation === 'capability') { if (!exact(value, ['enabled', 'syntheticOnly']) || value.enabled !== true || typeof value.syntheticOnly !== 'boolean') throw fail('INTRODUCTION_UNAVAILABLE'); return value; }
      if (!exact(value, ['targetAccountId', 'data']) || value.targetAccountId !== state.pinned.targetAccountId) throw fail('INTRODUCTION_UNAVAILABLE');
      call.validate(value.data); if (call.mutation) state.attempt = null; return structuredClone(value.data);
    } catch (error) {
      if (!current(state)) { close(state); throw fail(error?.code === 'INTRODUCTION_AUTH' ? 'INTRODUCTION_AUTH' : 'INTRODUCTION_STALE'); }
      if (call.mutation && (wasUncertain && !(call.operation === 'block' && error?.code === 'INTRODUCTION_CONFLICT') || sent && !definitive)) throw fail('INTRODUCTION_UNKNOWN');
      if (call.mutation) state.attempt = null;
      throw error?.code?.startsWith('INTRODUCTION_') ? error : fail('INTRODUCTION_UNAVAILABLE');
    } finally { if (call.mutation) state.busy = false; }
  }
  return { close() { close(active); }, open() {
    close(active); const lease = getAccountAccess();
    if (lease?.status !== 'authorized' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(lease.targetAccountId) || !lease.sessionKey
      || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(integer)) throw fail('INTRODUCTION_AUTH');
    const state = { lease, pinned: Object.fromEntries(leaseFields.map(key => [key, lease[key]])), controller: new AbortController(), attempt: null, busy: false }; active = state;
    const call = (operation, method = 'GET', body, validate, follow = false) => dispatch(state, Object.freeze({ operation, method, ...(body ? { body: JSON.stringify(structuredClone(body)) } : {}), mutation: method === 'PUT' || operation === 'block' || follow && ['follow', 'unfollow'].includes(operation), validate, follow }));
    const own = data => { if (!exact(data, ['profile'])) throw fail('INTRODUCTION_UNAVAILABLE'); profile(data.profile); };
    const changeFollow = (operation, input) => {
      const body = structuredClone(input);
      if (!exact(body, ['introductionId', 'requestId', 'expectedRevision', ...(operation === 'follow' ? ['publicationRevision'] : [])]) || !(id(body.introductionId) || operation === 'unfollow' && podId(body.introductionId))
        || !integer(body.expectedRevision) || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)
        || operation === 'follow' && (!integer(body.publicationRevision) || body.publicationRevision < 1)) return Promise.reject(fail('INTRODUCTION_INPUT'));
      return call(operation, 'POST', body, data => { if (!exact(data, ['state'])) throw fail('INTRODUCTION_UNAVAILABLE'); followState(data.state, body.introductionId); }, true);
    };
    return { opened: call('capability'), isCurrent: () => current(state), close: () => close(state), hasUncertain: () => !!state.attempt,
      profile: () => call('profile', 'GET', undefined, own),
      followCapability: () => call('capability', 'GET', undefined, undefined, true),
      followState: introductionId => { if (!id(introductionId)) return Promise.reject(fail('INTRODUCTION_INPUT')); return call('state', 'POST', { introductionId }, data => { if (!exact(data, ['state'])) throw fail('INTRODUCTION_UNAVAILABLE'); followState(data.state, introductionId); }, true); },
      follow: input => changeFollow('follow', input), unfollow: input => changeFollow('unfollow', input),
      following: (cursor = null) => {
        if (cursor !== null && (typeof cursor !== 'string' || cursor.length > 512)) return Promise.reject(fail('INTRODUCTION_INPUT'));
        return call('saved', 'POST', { limit: 12, cursor }, data => {
          if (!exact(data, ['cards', 'nextCursor']) || !Array.isArray(data.cards) || data.cards.length > 12 || data.nextCursor !== null && (typeof data.nextCursor !== 'string' || data.nextCursor.length > 512)) throw fail('INTRODUCTION_UNAVAILABLE');
          const seen = new Set();
          for (const card of data.cards) {
            if (!exact(card, ['introductionId', 'revision', 'following', 'introduction']) || !(id(card.introductionId) || podId(card.introductionId)) || seen.has(card.introductionId)
              || !integer(card.revision) || card.revision < 1 || card.following !== true) throw fail('INTRODUCTION_UNAVAILABLE');
            publicIntroduction(card.introduction, card.introductionId, true); seen.add(card.introductionId);
          }
        }, true);
      },
      save: input => { const body = structuredClone(input); if (!exact(body, ['expectedRevision', ...desiredFields]) || !integer(body.expectedRevision) || typeof body.published !== 'boolean' || !fields(body)) return Promise.reject(fail('INTRODUCTION_INPUT'));
        return call('profile', 'PUT', body, data => { own(data); if (![body.expectedRevision, body.expectedRevision + 1].includes(data.profile.revision) || desiredFields.some(key => data.profile[key] !== body[key])) throw fail('INTRODUCTION_UNAVAILABLE'); }); },
      block: input => {
        const body = structuredClone(input);
        if (!exact(body, ['introductionId', 'publicationRevision', ...blockVersionFields(body)]) || !id(body.introductionId)
          || !integer(body.publicationRevision) || body.publicationRevision < 1) return Promise.reject(fail('INTRODUCTION_INPUT'));
        return call('block', 'POST', body, data => {
          if (!exact(data, ['introductionId', 'blocked']) || data.introductionId !== body.introductionId || data.blocked !== true) throw fail('INTRODUCTION_UNAVAILABLE');
        });
      },
      read: introductionId => { if (!id(introductionId)) return Promise.reject(fail('INTRODUCTION_INPUT')); return call('open', 'POST', { introductionId }, data => {
        if (!exact(data, ['introduction', ...blockVersionFields(data)])) throw fail('INTRODUCTION_UNAVAILABLE'); publicIntroduction(data.introduction, introductionId);
      }); },
      retry: () => { check(state); if (!state.attempt) throw fail('INTRODUCTION_INPUT'); return dispatch(state, state.attempt, true); },
    };
  } };
}
