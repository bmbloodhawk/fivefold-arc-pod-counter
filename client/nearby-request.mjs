import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { validMatching } from './nearby-matching.mjs?v=7';
import { availabilityIds } from './nearby-preferences.mjs?v=2';
import { blockListFullMessage } from './public-card-request.mjs?v=6';
const messages = { NEARBY_AUTH: 'Sign in with your saved profile to open Nearby.', NEARBY_STALE: 'Your account changed. Reopen Nearby.',
  NEARBY_INPUT: 'Check the request details.', NEARBY_BUSY: 'Finish or retry the current request first.',
  NEARBY_CONFLICT: 'The details changed. Go Back and review them again.', NEARBY_FULL: 'This request has reached its reply limit.',
  NEARBY_BLOCK_FULL: blockListFullMessage,
  NEARBY_REPLY_CONFLICT: 'This discussion changed. Refresh the request before replying.',
  NEARBY_UNKNOWN: 'The change may have worked. Retry the same request to check.', NEARBY_UNAVAILABLE: 'Nearby is unavailable. Try again.' };
const failure = code => Object.assign(new Error(messages[code]), { code });
const fail = () => { throw failure('NEARBY_UNAVAILABLE'); };
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable);
const integer = value => Number.isSafeInteger(value) && value >= 0;
import { validNearbyAreaId as area, validNearbyAreas } from './nearby-areas.mjs?v=3';
const listing = value => typeof value === 'string' && /^nl_[A-Za-z0-9_-]{1,64}$/.test(value);
const pod = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const id = value => typeof value === 'string' && /^nearby_request_[a-f0-9]{64}$/.test(value);
const text = (value, max, empty = false) => typeof value === 'string' && (empty || !!value.trim()) && value.length <= max;
const tags = (value, allowed) => Array.isArray(value) && value.length <= allowed.length && new Set(value).size === value.length && value.every(tag => allowed.includes(tag));
const decks = ['precon', 'upgraded', 'high-power'];
function capabilityData(value, response, discovery) {
  const configured = discovery && Object.hasOwn(value ?? {}, 'areas');
  const keys = configured ? ['enabled', 'syntheticOnly', 'areas'] : ['enabled', 'syntheticOnly'];
  if (!exact(value, keys) || value.enabled !== true || typeof value.syntheticOnly !== 'boolean') fail();
  if (configured ? !validNearbyAreas(value.areas, value.syntheticOnly) : discovery && !value.syntheticOnly) fail();
  return discovery && response.headers.get('x-nearby-native-location') === '1' ? { ...value, nativeLocation: true } : value;
}
function visitData(data, response) {
  if (exact(data, ['profile'])) { profile(data.profile); return data; } // Older server.
  if (!exact(data, ['profile', 'discovery', 'controls'])) fail();
  profile(data.profile);
  const { controls } = data;
  const keys = ['requests', 'pods', 'playerReports', 'podReports', 'podFollows'];
  if (!exact(controls, keys) || !keys.every(key => typeof controls[key] === 'boolean')
    || !controls.pods && (controls.podReports || controls.podFollows)) fail();
  return { ...data, discovery: capabilityData(data.discovery, response, true) };
}
function profile(value) {
  const optional = Object.hasOwn(value ?? {}, 'matching') ? ['matching'] : [];
  if (optional.length && !validMatching(value.matching, true, true, true, true, 'traits')) fail();
  if (!exact(value, [...optional, 'revision', 'listingId', 'discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'])
    || !integer(value.revision) || value.listingId !== null && !listing(value.listingId) || typeof value.discoverable !== 'boolean' || typeof value.acceptChallenges !== 'boolean'
    || value.areaId !== null && !area(value.areaId) || !text(value.displayName, 64, true) || !text(value.introduction, 160, true)
    || !tags(value.deckExpectations, decks) || !tags(value.availability, availabilityIds)) fail();
  return value;
}
// Stored objects may return in a different key order. The order of the
// selected decks (and of each deck's disruption choices) is intentional.
function sameMatching(saved, sent) {
  return exact(saved, Object.keys(sent)) && Object.keys(sent).every(key => key === 'roster'
    ? saved.roster.length === sent.roster.length && sent.roster.every((deck, index) => sameMatching(saved.roster[index], deck))
    : JSON.stringify(saved[key]) === JSON.stringify(sent[key]));
}
function publicRows(value, limit, friendships, player, availability) {
  if (!Array.isArray(value) || value.length > limit) fail();
  const seen = new Set();
  for (const row of value) {
    const optional = [];
    if (Object.hasOwn(row ?? {}, 'availabilityMode')) {
      if (!player || !availability || !['ready', 'planning', 'connections', 'unavailable'].includes(row.availabilityMode)) fail();
      optional.push('availabilityMode');
    }
    if (Object.hasOwn(row ?? {}, 'matching')) {
      if (!player || !validMatching(row.matching, true, true, true, true, 'traits') || typeof row.direct !== 'boolean') fail();
      optional.push('matching', 'direct');
      if (Object.hasOwn(row, 'choice')) {
        const choice = row.choice;
        if (!exact(choice, ['revision', 'choiceVersion', 'state']) || !integer(choice.revision) || !choice.revision
          || typeof choice.choiceVersion !== 'string' || !/^[a-f0-9]{64}$/.test(choice.choiceVersion) || !['available', 'interested', 'matched'].includes(choice.state)) fail();
        optional.push('choice');
        if (Object.hasOwn(row, 'friendship')) {
          if (!friendships || choice.state !== 'matched' || !['incoming', 'outgoing', 'friends'].includes(row.friendship)) fail();
          optional.push('friendship');
        }
      }
    }
    if (!exact(row, [...optional, 'listingId', 'publicationRevision', 'displayName', 'introduction', 'reasons']) || !listing(row.listingId) || seen.has(row.listingId)
      || !integer(row.publicationRevision) || row.publicationRevision < 1 || !text(row.displayName, 64) || !text(row.introduction, 160, true)
      || !Array.isArray(row.reasons) || row.reasons.length > 2 || !row.reasons.every(reason => text(reason, 320))) fail();
    seen.add(row.listingId);
  }
  return value;
}
function message(value) {
  if (!exact(value, ['id', 'text', 'createdAt', 'isMine']) || !text(value.id, 100) || !text(value.text, 8192)
    || new TextEncoder().encode(value.text).length > 8192 || !integer(value.createdAt) || typeof value.isMine !== 'boolean') fail();
}
function plan(value) {
  if (value !== null && (!exact(value, ['planId', 'planRevision', 'title', 'startsAt', 'timeZone', 'status'])
    || !/^plan_[a-f0-9]{64}$/.test(value.planId) || !integer(value.planRevision) || value.planRevision < 1
    || !text(value.title, 160) || !integer(value.startsAt) || !text(value.timeZone, 100) || value.status !== 'scheduled')) fail();
}
function request(value, summary = false) {
  const keys = ['id', 'revision', 'role', 'status', 'mode', 'senderLabel', 'recipientLabel'];
  const seatCheck = !summary && Object.hasOwn(value ?? {}, 'canCheckGameSeats');
  if (!exact(value, [...keys, ...(summary ? ['createdAt'] : ['initial', 'replies', 'plan', 'canAccept', 'canDecline', 'canReply', 'canBlock', 'replyLimitReached']),
    ...(seatCheck ? ['canCheckGameSeats'] : [])])
    || !id(value.id) || !integer(value.revision) || value.revision < 1 || !['sender', 'recipient'].includes(value.role)
    || !['pending', 'accepted', 'declined', 'unavailable'].includes(value.status) || !['arrange', 'planned'].includes(value.mode)
    || ![value.senderLabel, value.recipientLabel].every(label => label === null || text(label, 64))) fail();
  if (summary) { if (!integer(value.createdAt)) fail(); return value; }
  if (seatCheck && (value.canCheckGameSeats !== true || value.role !== 'recipient' || value.mode !== 'planned' || value.status === 'pending')) fail();
  if (value.initial !== null) message(value.initial);
  if (!Array.isArray(value.replies) || value.replies.length > 40) fail(); value.replies.forEach(message);
  if (!['canAccept', 'canDecline', 'canReply', 'canBlock', 'replyLimitReached'].every(key => typeof value[key] === 'boolean')) fail();
  plan(value.plan);
  return value;
}
const known = new Map(Object.entries({
  400: ['FOLLOW_INPUT', 'NEARBY_REQUEST_INPUT', 'NEARBY_INPUT', 'INVALID_JSON', 'ACCOUNT_INPUT', 'GROUP_CONTENT_INPUT'],
  401: ['ACCOUNT_AUTH_REQUIRED'], 403: ['FOLLOW_FORBIDDEN', 'NEARBY_REQUEST_FORBIDDEN', 'NEARBY_FORBIDDEN', 'POD_OWNER_REQUIRED', 'COMPETITION_ACCESS', 'IDENTITY_CLOSED'],
  404: ['FOLLOW_UNAVAILABLE', 'NEARBY_REQUEST_UNAVAILABLE', 'NEARBY_REQUEST_DISABLED', 'NEARBY_UNAVAILABLE', 'COMPETITION_NOT_FOUND', 'POD_DELETED'],
  409: ['FOLLOW_CONFLICT', 'ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED', 'NEARBY_REQUEST_CONFLICT', 'NEARBY_REQUEST_LIMIT', 'NEARBY_CONFLICT', 'GROUP_REGISTRY_CLOSED', 'GROUP_REGISTRY_LIMIT', 'GROUP_CONTENT_LIMIT', 'POD_OWNERSHIP_REVIEW_REQUIRED'],
  413: ['BODY_TOO_LARGE'], 415: ['NEARBY_REQUEST_INPUT', 'NEARBY_INPUT'], 429: ['FOLLOW_RATE_LIMIT', 'NEARBY_REQUEST_RATE_LIMIT', 'NEARBY_RATE_LIMIT'],
  503: ['NEARBY_REQUEST_STORAGE', 'NEARBY_REQUEST_SAVE_UNKNOWN', 'NEARBY_REQUEST_UNAVAILABLE', 'NEARBY_STORAGE', 'NEARBY_SAVE_UNKNOWN', 'NEARBY_UNAVAILABLE', 'ACCOUNT_UNAVAILABLE', 'GROUP_REGISTRY_STORAGE', 'GROUP_CONTENT_STORAGE'],
}).map(([status, codes]) => [Number(status), new Set(codes)]));

// A Nearby visit owns its actual account lease and one frozen uncertain write.
// Discovery, request and optional membership reads share no global account state.
export function createNearbyRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl } = {}) {
  let active;
  const fields = ['uid', 'targetAccountId', 'sessionKey', 'hostEpoch', 'profileEpoch', 'viewGeneration'];
  const retire = state => { if (!state) return; state.controller.abort(); state.attempt = null; if (active === state) active = null; };
  const current = state => { try { return active === state && isAccountAccessCurrent(state.lease) === true && fields.every(key => state.lease[key] === state.pinned[key]); } catch { return false; } };
  const check = state => { if (!current(state)) { retire(state); throw failure('NEARBY_STALE'); } };
  async function dispatch(state, call, retry = false) {
    check(state);
    if (call.mutation && (state.busy || state.attempt && !retry && !call.reduce)) throw failure('NEARBY_BUSY');
    const previousAttempt = state.attempt;
    const wasUncertain = retry && previousAttempt === call;
    if (call.mutation) { state.busy = true; state.attempt = call; }
    let sent = false, definitive = false, replyConflict = false;
    try {
      const token = await getAccountToken(state.lease); check(state);
      if (typeof token !== 'string' || !token.trim()) { retire(state); throw failure('NEARBY_AUTH'); }
      sent = true;
      const response = await fetchImpl(call.path, { method: call.method, cache: 'no-store', credentials: 'omit', mode: 'same-origin', redirect: 'error', signal: call.watch ? AbortSignal.any([state.controller.signal, call.watch.signal]) : state.controller.signal,
        headers: { ...(call.watch ? { accept: 'text/event-stream' } : {}), authorization: 'Bearer ' + token, 'x-account-target': state.pinned.targetAccountId, ...(call.body ? { 'content-type': 'application/json' } : {}),
          ...(state.matchingEnabled && ['/api/community/nearby/profile', '/api/community/nearby/browse', '/api/community/nearby/interest'].includes(call.path)
            ? { 'x-nearby-matching': '1' } : {}),
          ...(state.matchingEnabled && ['/api/community/nearby/profile', '/api/community/nearby/browse'].includes(call.path)
            ? { 'x-community-deck-details': '1', 'x-community-deck-roster': '1', 'x-community-player-skill': '1', 'x-community-play-mode': '1', 'x-community-disruption-level': '1', 'x-community-deck-traits': '1' } : {}),
          ...(call.availability ? { 'x-community-availability': '1' } : {}),
          ...(call.friendships ? { 'x-community-friendships': '1', 'x-nearby-owner-revision': '1' } : {}),
          ...(call.postReports ? { 'x-nearby-post-reports': '1' } : {}),
          ...(call.visit ? { 'x-nearby-visit': '1' } : {}),
          ...(call.browseLimit ? { 'x-nearby-browse-limit': String(call.browseLimit) } : {}) }, ...(call.body ? { body: call.body } : {}) });
      check(state);
      let result;
      if (call.watch && response.ok) {
        if (response.headers.get('content-type') !== 'text/event-stream') fail();
        result = await readPrivateSnapshot(response, call.watch);
      } else {
        const raw = await response.text();
        if (raw.length > 1024 * 1024) fail();
        result = JSON.parse(raw);
      }
      check(state);
      if (!response.ok) {
        const code = exact(result, ['error']) && exact(result.error, ['code', 'message']) && known.get(response.status)?.has(result.error.code) ? result.error.code : null;
        definitive = !!code && response.status >= 400 && response.status < 500;
        if (call.capability && response.status === 404 && code) return null;
        if (code === 'ACCOUNT_AUTH_REQUIRED' || ['ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED'].includes(code)) { retire(state); throw failure(code === 'ACCOUNT_AUTH_REQUIRED' ? 'NEARBY_AUTH' : 'NEARBY_STALE'); }
        if (call.path === '/api/community/nearby/requests/block' && code === 'GROUP_CONTENT_LIMIT') throw failure('NEARBY_BLOCK_FULL');
        // The reply route checks its exact receipt before reporting a revision conflict.
        replyConflict = call.path === '/api/community/nearby/requests/reply'
          && code === 'NEARBY_REQUEST_CONFLICT' && typeof result.error.message === 'string';
        throw failure(response.status === 409 ? code === 'NEARBY_REQUEST_LIMIT' ? 'NEARBY_FULL' : 'NEARBY_CONFLICT' : 'NEARBY_UNAVAILABLE');
      }
      if (response.status !== 200) fail();
      let data = result;
      if (call.capability) data = capabilityData(result, response, call.path === '/api/community/nearby/capability');
      else if (call.envelope !== false) {
        if (!exact(result, ['targetAccountId', 'data']) || result.targetAccountId !== state.pinned.targetAccountId) fail();
        data = call.visit ? visitData(result.data, response) : result.data;
        if (!state.matchingEnabled && data?.profile?.matching) fail();
      }
      call.validate?.(data);
      if (call.mutation) state.attempt = null;
      return structuredClone(data);
    } catch (cause) {
      if (!current(state)) { retire(state); throw failure(cause?.code === 'NEARBY_AUTH' ? 'NEARBY_AUTH' : 'NEARBY_STALE'); }
      if (replyConflict) { state.attempt = null; throw failure('NEARBY_REPLY_CONFLICT'); }
      if (call.mutation && (wasUncertain || sent && !definitive)) throw failure('NEARBY_UNKNOWN');
      if (call.mutation) state.attempt = previousAttempt && previousAttempt !== call ? previousAttempt : null;
      throw cause?.code?.startsWith('NEARBY_') ? cause : failure('NEARBY_UNAVAILABLE');
    } finally { if (call.mutation) state.busy = false; }
  }
  return { close() { retire(active); }, open({ visit = false, matchingEnabled = false } = {}) {
    retire(active); const lease = getAccountAccess();
    if (lease?.status !== 'authorized' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(lease.targetAccountId) || !lease.sessionKey
      || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(integer)) throw failure('NEARBY_AUTH');
    const state = { lease, matchingEnabled: matchingEnabled === true, pinned: Object.fromEntries(fields.map(key => [key, lease[key]])), controller: new AbortController(), attempt: null, busy: false }; active = state;
    const call = (path, body, options = {}) => {
      const fixed = body === undefined ? undefined : JSON.stringify(structuredClone(body));
      if (fixed && new TextEncoder().encode(fixed).length > 32 * 1024) return Promise.reject(failure('NEARBY_INPUT'));
      return dispatch(state, Object.freeze({ path, method: body === undefined ? 'GET' : 'POST', body: fixed, ...options }));
    };
    const requestCall = (operation, input, mutation = false) => { const body = structuredClone(input); return call('/api/community/nearby/requests/' + operation, body, { mutation, reduce: ['decline', 'block'].includes(operation), validate: data => {
      if (operation === 'block') { if (!exact(data, ['blocked', 'id']) || data.blocked !== true || data.id !== (body.target?.listingId ?? body.id)) fail(); }
      else if (operation === 'preview') {
        if (!plain(data) || !plain(data.preview) || typeof data.preview.alreadySent !== 'boolean') fail();
        if (data.preview.alreadySent) { if (!exact(data, ['preview', 'request']) || !exact(data.preview, ['mode', 'alreadySent'])) fail(); request(data.request); }
        else {
          if (!exact(data, ['preview']) || !exact(data.preview, ['id', 'mode', 'privateLabel', 'representationLabel', 'recipientLabel', 'text', 'plan', 'alreadySent'])
            || !id(data.preview.id) || data.preview.mode !== body.mode || data.preview.privateLabel !== body.privateLabel || data.preview.text !== body.text
            || data.preview.representationLabel !== (body.representationLabel ?? null) || !text(data.preview.recipientLabel, 64)) fail();
          plan(data.preview.plan);
          if (body.mode === 'planned' ? !data.preview.plan || data.preview.plan.planId !== body.plan.planId || data.preview.plan.planRevision !== body.plan.planRevision : data.preview.plan !== null) fail();
        }
      } else if (operation === 'pending') {
        if (!exact(data, ['requests', 'nextCursor']) || !Array.isArray(data.requests) || data.requests.length > body.limit
          || data.nextCursor !== null && !text(data.nextCursor, 1600)) fail(); data.requests.forEach(row => request(row, true));
      } else { if (!exact(data, ['request'])) fail(); request(data.request); if (body.id && data.request.id !== body.id) fail(); }
    } }); };
    function podFollow(target, change) {
      if (!exact(target, ['kind', 'listingId', 'areaId', 'publicationRevision']) || target.kind !== 'pod'
        || !listing(target.listingId) || !area(target.areaId) || !integer(target.publicationRevision) || target.publicationRevision < 1
        || change && (!exact(change, ['expectedRevision', 'requestId']) || !integer(change.expectedRevision)
          || typeof change.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(change.requestId))) throw failure('NEARBY_INPUT');
      return call('/api/community/follows/' + (change ? 'pod-follow' : 'pod-state'), { target, ...change }, {
        mutation: !!change, validate: data => {
          const row = data?.state;
          if (!exact(data, ['state']) || !exact(row, ['introductionId', 'revision', 'following'])
            || typeof row.introductionId !== 'string' || !/^pod_intro_[a-f0-9]{64}$/.test(row.introductionId)
            || !integer(row.revision) || typeof row.following !== 'boolean' || row.following && !row.revision) fail();
        },
      });
    }
    const saveProfile = async (input, podId) => {
      const body = structuredClone(input), fields = ['discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'];
      if (state.matchingEnabled && !podId && Object.hasOwn(body ?? {}, 'matching')) fields.push('matching');
      if (!exact(body, ['expectedRevision', ...fields]) || !integer(body.expectedRevision) || podId !== undefined && !pod(podId)) throw failure('NEARBY_INPUT');
      try { profile({ revision: body.expectedRevision, listingId: null, ...Object.fromEntries(fields.map(key => [key, body[key]])) }); } catch { throw failure('NEARBY_INPUT'); }
      return call('/api/community/nearby/' + (podId ? 'pods/' : '') + 'profile', { ...(podId ? { podId } : {}), ...body }, { method: 'PUT', mutation: true, reduce: body.discoverable === false, validate: data => {
        if (!exact(data, ['profile'])) fail(); const value = profile(data.profile);
        if (!value.listingId || ![body.expectedRevision, body.expectedRevision + 1].includes(value.revision)
          || Object.hasOwn(value, 'matching') !== Object.hasOwn(body, 'matching')
          || fields.some(key => key === 'matching'
            ? !sameMatching(value.matching, body.matching)
            : JSON.stringify(value[key]) !== JSON.stringify(body[key]))) fail();
      } });
    };
    const capability = () => call('/api/community/nearby/capability', undefined, { capability: true });
    const openVisit = async () => {
      const { discovery, ...initial } = await call('/api/community/nearby/profile', undefined, { visit: true });
      check(state);
      const settings = discovery ?? await capability();
      check(state);
      return settings && { ...settings, initial };
    };
    return { matchingEnabled: state.matchingEnabled, opened: visit ? openVisit() : capability(), isCurrent: () => current(state), close: () => retire(state),
      hasUncertain: () => current(state) && !!state.attempt, retry: () => { check(state); if (!state.attempt) throw failure('NEARBY_INPUT'); return dispatch(state, state.attempt, true); },
      requestCapability: () => call('/api/community/nearby/requests/capability', undefined, { capability: true }),
      profile: () => call('/api/community/nearby/profile', undefined, { validate: data => { if (!exact(data, ['profile'])) fail(); profile(data.profile); } }),
      saveProfile: input => saveProfile(input), savePodProfile: (podId, input) => saveProfile(input, podId),
      podFollowCapability: () => call('/api/community/follows/pod-capability', undefined, { capability: true }),
      podFollow,
      publicPodPosts(target, watch, postReports = false) {
        if (!exact(target, ['kind', 'areaId', 'listingId', 'publicationRevision']) || target.kind !== 'pod'
          || !area(target.areaId) || !listing(target.listingId) || !integer(target.publicationRevision) || target.publicationRevision < 1)
          throw failure('NEARBY_INPUT');
        return call('/api/community/nearby/pods/posts', target, { watch, postReports, validate(data) {
          if (!exact(data, ['posts']) || !Array.isArray(data.posts) || data.posts.length > 3) fail();
          const refs = new Set();
          for (const row of data.posts) {
            if (!exact(row, ['text', 'createdAt'])) {
              if (!postReports || !exact(row, ['text', 'createdAt', 'postRef'])
                || typeof row.postRef !== 'string' || !/^[a-f0-9]{64}$/.test(row.postRef) || refs.has(row.postRef)) fail();
              refs.add(row.postRef);
            }
            if (!text(row.text, 500) || !integer(row.createdAt) || row.createdAt > 8_640_000_000_000_000) fail();
          }
        } });
      },
      createPublicPodPost(input) {
        if (!exact(input, ['podId', 'publicationRevision', 'publicFromVersion', 'createRequestId', 'text'])
          || !pod(input.podId) || !integer(input.publicationRevision) || input.publicationRevision < 1
          || !integer(input.publicFromVersion) || input.publicFromVersion < 1 || !text(input.text, 500)
          || typeof input.createRequestId !== 'string' || !/^[a-f0-9-]{36}$/.test(input.createRequestId)) throw failure('NEARBY_INPUT');
        return call('/api/community/nearby/pods/post', input, { mutation: true, validate(data) {
          if (!exact(data, ['published']) || data.published !== true) fail();
        } });
      },
      podCapability: () => call('/api/community/nearby/pods/capability', undefined, { capability: true }),
      ownPod: podId => { if (!pod(podId)) throw failure('NEARBY_INPUT'); return call('/api/community/nearby/pods/own', { podId }, { validate: data => { if (!exact(data, ['profile']) || profile(data.profile).matching) fail(); } }); },
      interest: !state.matchingEnabled ? undefined : input => call('/api/community/nearby/interest', input, {
        mutation: true, reduce: input.interested === false,
        validate: data => { if (!exact(data, ['saved']) || data.saved !== true) fail(); }
      }),
      browse(kind, areaId, preferences, limit = 12, includeFriends = false, includeAvailability = false) {
        const availability = state.matchingEnabled && includeAvailability && kind === 'player';
        const friendships = state.matchingEnabled && includeFriends && kind === 'player';
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw failure('NEARBY_INPUT');
        const key = kind === 'pod' ? 'pods' : 'players';
        return call('/api/community/nearby/' + (kind === 'pod' ? 'pods/' : '') + 'browse', { areaId, preferences }, {
          browseLimit: limit, friendships, availability,
          validate: data => {
            if (exact(data, [key])) { publicRows(data[key], 12, friendships, state.matchingEnabled && kind === 'player', availability); return; }
            const versioned = friendships && Object.hasOwn(data ?? {}, 'ownRevision');
            const fields = versioned ? [key, 'hasMore', 'ownRevision'] : [key, 'hasMore'];
            if (!exact(data, fields) || typeof data.hasMore !== 'boolean' || versioned && !integer(data.ownRevision)) fail();
            publicRows(data[key], limit, friendships, state.matchingEnabled && kind === 'player', availability);
            if (data.hasMore && (data[key].length !== limit || limit === 50)) fail();
          },
        });
      },
      preview: body => requestCall('preview', body), send: body => requestCall('send', body, true),
      pending: (cursor = null) => requestCall('pending', { limit: 8, cursor }), openRequest: id => requestCall('open', { id }),
      accept: body => requestCall('accept', body, true), decline: body => requestCall('decline', body, true), reply: body => requestCall('reply', body, true), block: id => requestCall('block', { id }, true),
      async blockPlayer(target) {
        if (!exact(target, ['kind', 'areaId', 'listingId', 'publicationRevision']) || target.kind !== 'player'
          || !area(target.areaId) || !listing(target.listingId) || !integer(target.publicationRevision) || target.publicationRevision < 1) throw failure('NEARBY_INPUT');
        return requestCall('block', { target }, true);
      },
      memberships: () => call('/api/competitions/mine', undefined, { envelope: false, validate: data => {
        if (!exact(data, ['pods', 'tournaments']) || !Array.isArray(data.pods) || data.pods.length > 100 || !data.pods.every(row => pod(row.id) && text(row.name, 80))) fail(); } }),
      pod: podId => { if (!pod(podId)) throw failure('NEARBY_INPUT'); return call('/api/competitions/pod/' + podId, undefined, { envelope: false, validate: data => {
        if (!plain(data) || data.id !== podId || !text(data.me, 110) || !Array.isArray(data.members) || !text(data.name, 80)) fail(); } }); },
    };
  } };
}
