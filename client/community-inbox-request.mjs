import { COMMUNITY_POD_REPLIES_HEADER, COMMUNITY_UPDATES_REPRESENTATION, validateCommunityInboxExportPage, captureCommunityInboxPreferences, captureCommunityInboxPreferenceChange } from './account-export-contract.mjs?v=7';
import { attachSelectedAudience, validateSelectedReplyWindow, validateSelectedInvitation, validateSelectedMeetupAnnouncement, validateSelectedFriendlyChallenge, validateSelectedMention } from './pod-group-request.mjs?v=33';

const messages = { UPDATES_AUTH: 'Sign in with an existing profile to open Updates.', UPDATES_STALE: 'Updates closed. Open them again to continue.', UPDATES_TARGET_UNAVAILABLE: 'That update is unavailable.',
  UPDATES_INPUT: 'Check the updates request.', UPDATES_SETTING_LIMIT: 'You have reached the limit for this Update setting.',
  UPDATES_PUSH_CHANGED: 'Device alerts changed. Review the current setting.',
  UPDATES_UNAVAILABLE: 'Updates are unavailable. Try again.' };
class UpdatesError extends Error { constructor(code) { super(messages[code]); this.code = code; } }
const invalid = () => new UpdatesError('UPDATES_INPUT');
const targetId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
function validHours(hours) {
  const clock = value => typeof value === 'string' && /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
  if (!hours || Object.keys(hours).length !== 3 || !clock(hours.start) || !clock(hours.end) || hours.start === hours.end
    || typeof hours.timeZone !== 'string' || hours.timeZone.length > 100 || !/^(?:UTC|GMT|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(hours.timeZone)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: hours.timeZone }); return true; } catch { return false; }
}
function pageInput(input) {
  if (input === null || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw invalid();
  const saved = {};
  for (const key of Reflect.ownKeys(input)) {
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!['limit', 'cursor'].includes(key) || !field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    saved[key] = field.value;
  }
  const limit = Object.hasOwn(saved, 'limit') ? saved.limit : 20, cursor = Object.hasOwn(saved, 'cursor') ? saved.cursor : null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || cursor !== null && (typeof cursor !== 'string' || cursor.length > 512 || !/^ci1\.[A-Za-z0-9_-]+$/.test(cursor))) throw invalid();
  return Object.freeze({ limit, cursor });
}

// A view pins the host's existing account lease. Continuations never recapture B.
export function createCommunityInboxRequest({ getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl } = {}) {
  if ([getAccountAccess, isAccountAccessCurrent, getAccountToken, fetchImpl].some(fn => typeof fn !== 'function')) throw new UpdatesError('UPDATES_UNAVAILABLE');
  let active;
  function retire(state) { if (!state) return; if (active === state) active = undefined; state.controller.abort(); state.lease = null; state.notices.clear(); }
  function current(state) {
    const lease = state.lease;
    try { return active === state && lease?.status === 'authorized' && isAccountAccessCurrent(lease) === true
      && lease.uid === state.uid && lease.targetAccountId === state.target && lease.sessionKey === state.sessionKey
      && lease.hostEpoch === state.hostEpoch && lease.profileEpoch === state.profileEpoch && lease.viewGeneration === state.viewGeneration; }
    catch { return false; }
  }
  function check(state) { if (!current(state)) { retire(state); throw new UpdatesError('UPDATES_STALE'); } }
  async function send(state, operation, input) {
    try {
      check(state); const token = await getAccountToken(state.lease); check(state);
      if (typeof token !== 'string' || !token.trim()) { retire(state); throw new UpdatesError('UPDATES_AUTH'); }
      const response = await fetchImpl('/api/community/updates/' + operation, { method: 'POST', cache: 'no-store', credentials: 'omit',
        mode: 'same-origin', redirect: 'error', signal: state.controller.signal,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-pod-story-representation': '3',
          'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION,
          ...(operation === 'open' ? { 'x-pod-audience': '1' } : {}),
          ...(operation === 'preferences' || operation === 'preferences/set' ? { [COMMUNITY_POD_REPLIES_HEADER]: '1' } : {}) },
        body: JSON.stringify({ targetAccountId: state.target, ...input }) });
      check(state); const raw = await response.text(); check(state);
      if (typeof raw !== 'string' || raw.length > 256 * 1024) throw invalid();
      if (!response.ok) {
        let code; try { code = JSON.parse(raw)?.error?.code; } catch { /* Public fallback only. */ }
        if (response.status === 401) { retire(state); throw new UpdatesError('UPDATES_AUTH'); }
        if (['ACCOUNT_TARGET_CHANGED', 'ACCOUNT_TARGET_REQUIRED', 'INBOX_CLOSED', 'INBOX_PUSH_CLOSED'].includes(code)) { retire(state); throw new UpdatesError('UPDATES_STALE'); }
        if (operation === 'push/state' && ['INBOX_PUSH_DISABLED', 'INBOX_PUSH_FORBIDDEN', 'INBOX_HTTP_NOT_FOUND'].includes(code)) return null;
        if (operation === 'push/categories' && response.status === 409 && code === 'INBOX_PUSH_DIFFERENT_DEVICE') return null;
        if (operation.startsWith('push/') && code === 'INBOX_PUSH_CONFLICT') throw new UpdatesError('UPDATES_PUSH_CHANGED');
        if (operation === 'preferences/set' && code === 'INBOX_LIMIT') throw new UpdatesError('UPDATES_SETTING_LIMIT');
        if (operation === 'open' && [403, 404].includes(response.status)) throw new UpdatesError('UPDATES_TARGET_UNAVAILABLE');
        throw new UpdatesError('UPDATES_UNAVAILABLE');
      }
      if (operation === 'read' || operation === 'read-all' || operation === 'preferences/set') {
        if (response.status !== 204 || raw !== '') throw invalid();
        return undefined;
      }
      if (response.status !== 200) throw invalid();
      const receipt = JSON.parse(raw); check(state);
      if (operation.startsWith('push/')) {
        const device = receipt?.data;
        const web = typeof device?.publicKey === 'string' && /^B[\w-]{86}$/.test(device.publicKey);
        const hours = device?.quietHours !== undefined;
        if (receipt?.targetAccountId !== state.target || Object.keys(receipt).length !== 2 || Object.keys(device ?? {}).length !== (web ? 4 : 2) + Number(hours)
          || hours && (!web || !device.enabled || !validHours(device.quietHours))
          || web && (!Array.isArray(device.categories) || new Set(device.categories).size !== device.categories.length
            || Boolean(device.categories.length) !== device.enabled || !device.categories.every(k =>
              ['pod-friendly-challenge', 'pod-invitation', 'pod-mention', 'pod-reply'].includes(k)))
          || typeof device.enabled !== 'boolean' || !Number.isSafeInteger(device.generation) || device.generation < 0) throw invalid();
        return { enabled: device.enabled, generation: device.generation, ...(web ? { publicKey: device.publicKey, categories: device.categories } : {}),
          ...(hours ? { quietHours: device.quietHours } : {}) };
      }
      if (operation === 'preferences') {
        const available = receipt?.data?.privateInvitationsAvailable === true;
        const announcementsAvailable = receipt?.data?.meetupAnnouncementsAvailable === true;
        const challengesAvailable = receipt?.data?.friendlyChallengesAvailable === true;
        const mentionsAvailable = receipt?.data?.mentionsAvailable === true;
        const podRepliesAvailable = receipt?.data?.podRepliesAvailable === true;
        if (receipt?.targetAccountId !== state.target || Object.keys(receipt).length !== 2
          || Object.keys(receipt.data ?? {}).length !== 1 + Number(available) + Number(announcementsAvailable) + Number(challengesAvailable) + Number(mentionsAvailable) + Number(podRepliesAvailable)
          || !Object.hasOwn(receipt.data, 'preferences')) throw invalid();
        const preferences = captureCommunityInboxPreferences(receipt.data.preferences, available, announcementsAvailable, challengesAvailable, mentionsAvailable, podRepliesAvailable); check(state);
        return { targetAccountId: state.target, data: { preferences, ...(available ? { privateInvitationsAvailable: true } : {}),
          ...(announcementsAvailable ? { meetupAnnouncementsAvailable: true } : {}),
          ...(challengesAvailable ? { friendlyChallengesAvailable: true } : {}), ...(mentionsAvailable ? { mentionsAvailable: true } : {}),
          ...(podRepliesAvailable ? { podRepliesAvailable: true } : {}) } };
      }
      if (operation === 'open') {
        const notice = state.notices.get(input.noticeId);
        const invitation = notice?.kind === 'pod-invitation';
        const announcement = notice?.kind === 'pod-meetup-announcement', challenge = notice?.kind === 'pod-friendly-challenge';
        const mention = notice?.kind === 'pod-mention';
        const validate = invitation ? validateSelectedInvitation : announcement ? validateSelectedMeetupAnnouncement
          : challenge ? validateSelectedFriendlyChallenge : mention ? validateSelectedMention : validateSelectedReplyWindow;
        const value = validate(receipt, state.target);
        if (!notice || value.data.podId !== notice.podId || (challenge ? value.data.challengeId !== notice.challengeId : invitation || announcement
          ? value.data.planId !== notice.planId || invitation && (value.data.planRevision !== notice.planRevision || value.data.invitationId !== notice.invitationId)
          : mention ? value.data.postId !== notice.postId : value.data.parentId !== notice.postId || value.data.selectedReplyId !== notice.replyId)) throw invalid();
        check(state);
        const audience = response.headers?.get?.('x-pod-audience');
        if (audience != null) {
          try { attachSelectedAudience(value, state.lease, audience); }
          catch { throw new UpdatesError('UPDATES_TARGET_UNAVAILABLE'); }
        }
        return value;
      }
      const page = await validateCommunityInboxExportPage(receipt, { targetAccountId: state.target, ...input }, {
        assertCurrent: () => check(state), includeInvitations: true, includeAnnouncements: true, includeFriendlyChallenges: true, includeMentions: true });
      check(state); state.notices = new Map(page.data.items.map(item => [item.id, item])); return page;
    } catch (cause) {
      if (cause instanceof UpdatesError && ['UPDATES_AUTH', 'UPDATES_STALE', 'UPDATES_TARGET_UNAVAILABLE', 'UPDATES_SETTING_LIMIT', 'UPDATES_PUSH_CHANGED'].includes(cause.code)) throw cause;
      check(state); throw new UpdatesError('UPDATES_UNAVAILABLE');
    }
  }
  return {
    open(input = {}) { return start(input, false); },
    openDevice() { return start({}, true); },
  };
  function start(input, deviceOnly) {
    retire(active); const state = { controller: new AbortController(), lease: null, notices: new Map() }; active = state;
    const opened = (async () => {
      try {
        const page = pageInput(input), lease = getAccountAccess();
        if (lease?.status !== 'authorized' || !targetId(lease.targetAccountId) || typeof lease.uid !== 'string' || !lease.uid
          || !lease.sessionKey || typeof lease.sessionKey !== 'object'
          || ![lease.hostEpoch, lease.profileEpoch, lease.viewGeneration].every(Number.isSafeInteger)) throw new UpdatesError('UPDATES_AUTH');
        Object.assign(state, { lease, target: lease.targetAccountId, uid: lease.uid, sessionKey: lease.sessionKey,
          hostEpoch: lease.hostEpoch, profileEpoch: lease.profileEpoch, viewGeneration: lease.viewGeneration });
        return deviceOnly ? await send(state, 'push/state', {}) : await send(state, 'list', page);
      } catch (cause) { if (cause instanceof UpdatesError) throw cause; retire(state); throw new UpdatesError('UPDATES_UNAVAILABLE'); }
    })();
    if (deviceOnly) return { opened, close: () => retire(state),
      quiet: (expectedGeneration, pause) => send(state, 'push/quiet', { expectedGeneration, pause }) };
    return { opened, isCurrent: () => current(state), close: () => retire(state),
      pinnedLease() { check(state); return state.lease; },
      async preferences() { check(state); return send(state, 'preferences', {}); },
      async pushState() { return send(state, 'push/state', {}); },
      async setPushCategories(expectedGeneration, subscription, categories) {
        if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1 || typeof subscription !== 'string'
          || !/^[a-f0-9]{64}$/.test(subscription) || !Array.isArray(categories) || !categories.length) throw invalid();
        return send(state, 'push/categories', { expectedGeneration, change: { subscription, categories: [...categories] } });
      },
      async setQuietHours(expectedGeneration, quietHours) {
        if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1 || quietHours !== null && !validHours(quietHours)) throw invalid();
        return send(state, 'push/hours', { expectedGeneration, quietHours: quietHours && { ...quietHours } });
      },
      async setPush(enabled, expectedGeneration, registration) {
        if (typeof enabled !== 'boolean' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0) throw invalid();
        return send(state, enabled ? 'push/enable' : 'push/disable', { expectedGeneration, ...(enabled && registration ? { registration } : {}) });
      },
      async markAllRead() { check(state); return send(state, 'read-all', {}); },
      async setPreferences(input) { const change = captureCommunityInboxPreferenceChange(input); check(state); return send(state, 'preferences/set', { change }); },
      async openNotice(id) {
        check(state); if (!state.notices.has(id)) throw invalid(); return send(state, 'open', { noticeId: id });
      },
      async history(input = {}) { const page = pageInput(input); check(state); return send(state, 'list', page); },
      async markRead(id) {
        if (typeof id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(id)) throw invalid();
        check(state); return send(state, 'read', { noticeId: id });
      } };
  }
}
