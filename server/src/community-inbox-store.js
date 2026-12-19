import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';
import { deliveryRoute, replyWorkPath, workRecord, closeReplyWork, cancelSourceBinding } from './community-reply-state.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Reflect.ownKeys(value).length === fields.length
  && fields.every(key => { const field = Object.getOwnPropertyDescriptor(value, key); return field?.enumerable && Object.hasOwn(field, 'value'); });
const noticeId = value => typeof value === 'string' && /^notice_[a-f0-9]{64}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const attention = value => ['quiet', 'normal'].includes(value);
class InboxError extends Error {
  constructor(code, status) { super('Community update storage is unavailable or changed.'); this.code = 'INBOX_' + code; this.status = status; }
}
const invalid = () => new InboxError('INPUT', 400);
const corrupt = () => new InboxError('STORAGE', 503);
const closed = () => new InboxError('CLOSED', 409);
const conflict = () => new InboxError('CONFLICT', 409);
const full = () => new InboxError('LIMIT', 409);
const clientUpdate = () => new InboxError('EXPORT_REPRESENTATION', 406);
const io = async run => { try { return await run(); } catch (error) { throw error instanceof InboxError ? error : corrupt(); } };
const terminal = () => ({ schemaVersion: 1, state: 'closed' });
const base = key => `community-inbox-v1/recipient_${key}`;
const headPath = key => base(key) + '/head.json';
const orderKey = row => `i_${String(row.createdAt).padStart(16, '0')}_${row.id}`;
const rowPath = (key, id, registration) => base(key) + '/rows/' + orderKey({ id, ...registration }) + '.json';
function recipient(accountId) {
  if (typeof accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(accountId)) throw invalid();
  return hash(accountId);
}
const validPodId = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const invitationFields = ['kind', 'podId', 'planId', 'planRevision', 'invitationId', 'attention'];
const announcementFields = ['kind', 'podId', 'planId', 'attention'];
const challengeFields = ['kind', 'podId', 'challengeId', 'attention'];
const mentionFields = ['kind', 'podId', 'postId', 'attention'];
function intent(input) {
  const kindField = Object.getOwnPropertyDescriptor(input ?? {}, 'kind')?.value;
  if (kindField === 'pod-mention') {
    if (!exact(input, mentionFields) || !validPodId(input.podId) || typeof input.postId !== 'string'
      || !/^post_[a-f0-9]{64}$/.test(input.postId) || input.attention !== 'quiet') throw invalid();
    return Object.fromEntries(mentionFields.map(field => [field, input[field]]));
  }
  if (kindField === 'pod-friendly-challenge') {
    if (!exact(input, challengeFields) || !validPodId(input.podId) || typeof input.challengeId !== 'string'
      || !/^challenge_[a-f0-9]{64}$/.test(input.challengeId) || input.attention !== 'quiet') throw invalid();
    return Object.fromEntries(challengeFields.map(field => [field, input[field]]));
  }
  if (kindField === 'pod-meetup-announcement') {
    if (!exact(input, announcementFields) || !validPodId(input.podId) || typeof input.planId !== 'string'
      || !/^plan_[a-f0-9]{64}$/.test(input.planId) || input.attention !== 'quiet') throw invalid();
    return Object.fromEntries(announcementFields.map(field => [field, input[field]]));
  }
  if (kindField === 'pod-invitation') {
    if (!exact(input, invitationFields) || !validPodId(input.podId) || typeof input.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(input.planId)
      || !Number.isInteger(input.planRevision) || input.planRevision < 1 || input.planRevision > 128
      || typeof input.invitationId !== 'string' || !/^inv_[a-f0-9]{64}$/.test(input.invitationId) || input.attention !== 'quiet') throw invalid();
    return Object.fromEntries(invitationFields.map(field => [field, input[field]]));
  }
  if (!exact(input, ['kind', 'podId', 'postId', 'replyId', 'attention'])) throw invalid();
  const { kind, podId, postId, replyId, attention: mode } = input;
  if (kind !== 'pod-reply' || typeof podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)
    || typeof postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(postId)
    || typeof replyId !== 'string' || !/^comment_[a-f0-9]{64}$/.test(replyId) || !attention(mode)) throw invalid();
  return { kind, podId, postId, replyId, attention: mode };
}
export const inboxNoticeId = (key, value) => 'notice_' + hash(JSON.stringify({ recipientKey: key, kind: value.kind, podId: value.podId,
  ...(value.kind === 'pod-invitation' ? { planId: value.planId, planRevision: value.planRevision, invitationId: value.invitationId }
    : value.kind === 'pod-meetup-announcement' ? { planId: value.planId }
      : value.kind === 'pod-friendly-challenge' ? { challengeId: value.challengeId }
        : { postId: value.postId, replyId: value.replyId }) }));
const idFor = inboxNoticeId;
const podQuietFields = { 'pod-meetup-announcement': 'announcementPhase', 'pod-friendly-challenge': 'challengePhase', 'pod-mention': 'mentionPhase' };
const podQuietKind = kind => Object.hasOwn(podQuietFields, kind);
const podQuietField = slot => Object.values(podQuietFields).find(field => Object.hasOwn(slot ?? {}, field)) ?? null;
const podQuietPhase = slot => slot?.[podQuietField(slot)];
const quietPhase = slot => podQuietPhase(slot) ?? slot?.invitationPhase;
const alertSettings = { 'pod-mention': 'mentions', 'pod-friendly-challenge': 'challenges', 'pod-invitation': 'invitations', 'pod-reply': 'replies' };

// Invalidate only the affected recipient, Pod, category or notice. New items,
// retry acknowledgements and changes in a different Pod must not cancel a send.
function changedAlertKeys(path, before, after) {
  if (before?.state !== 'active') return [];
  if (after?.state !== 'active') return [path];
  if (!path.endsWith('/head.json')) return !before.read && after.read ? [path] : [];
  const previous = before.preferences, next = after.preferences, keys = [];
  if (previous?.globalEpoch !== next?.globalEpoch) return [path];
  if (previous?.replyEpoch !== next?.replyEpoch) keys.push(path + '/replies');
  const pods = new Set([...Object.keys(previous?.pods ?? {}), ...Object.keys(next?.pods ?? {})]);
  for (const id of pods) {
    const a = previous?.pods?.[id], b = next?.pods?.[id], pod = path + '/' + id;
    if ((a?.epoch ?? 0) !== (b?.epoch ?? 0)) keys.push(pod);
    for (const setting of Object.values(alertSettings)) {
      if (a?.[setting]?.epoch !== b?.[setting]?.epoch) keys.push(pod + '/' + setting);
    }
  }
  for (const [id, slot] of Object.entries(before.notices ?? {})) {
    const updated = after.notices?.[id];
    if (!updated || !slot.readAll && updated.readAll || quietPhase(updated) === 'cancelled' && quietPhase(slot) !== 'cancelled'
      || updated.phase === 'cancelled' && slot.phase !== 'cancelled') keys.push(path + '/' + id);
  }
  return keys;
}
const announcementPodCount = current => Object.keys(current?.retiredAnnouncementPods ?? {}).length
  + Object.values(current?.preferences?.pods ?? {}).filter(pod => pod.announcements || pod.challenges || pod.mentions).length;
function removeAnnouncementPreference(prefs, podId) {
  const pod = prefs.pods[podId];
  if (!pod?.announcements && !pod?.challenges && !pod?.mentions) return;
  delete pod.announcements;
  delete pod.challenges;
  delete pod.mentions;
  if (!pod.invitations && !pod.replies && !pod.muted && pod.epoch === 0) delete prefs.pods[podId];
}
function hasFriendlyChallengeExportData(current) {
  return Boolean(current && (Object.values(current.notices).some(slot => slot.challengePhase === 'visible'
    && !current.retiredAnnouncementPods?.[hash(slot.podId)]) || Object.values(current.preferences?.pods ?? {}).some(pod => pod.challenges)));
}
function hasMentionExportData(current) {
  return Boolean(current && (Object.values(current.notices).some(slot => slot.mentionPhase === 'visible'
    && !current.retiredAnnouncementPods?.[hash(slot.podId)]) || Object.values(current.preferences?.pods ?? {}).some(pod => pod.mentions)));
}
function registration(value) {
  const field = podQuietField(value);
  if (field) {
    const readAll = Object.hasOwn(value, 'readAll');
    if (!exact(value, ['createdAt', 'attention', field, 'podId', ...(readAll ? ['readAll'] : [])])
      || !time(value.createdAt) || value.attention !== 'quiet' || !validPodId(value.podId)
      || !['pending', 'visible', 'cancelled'].includes(value[field])
      || readAll && (value.readAll !== true || value[field] !== 'visible')) throw corrupt();
    return { ...value };
  }
  if (Object.hasOwn(value ?? {}, 'invitationPhase')) {
    const readAll = Object.hasOwn(value, 'readAll');
    if (!exact(value, ['createdAt', 'attention', 'invitationPhase', ...(readAll ? ['readAll'] : [])]) || !time(value.createdAt) || value.attention !== 'quiet'
      || !['pending', 'visible', 'cancelled'].includes(value.invitationPhase) || readAll && (value.readAll !== true || value.invitationPhase !== 'visible')) throw corrupt();
    return { ...value };
  }
  const readFields = Object.hasOwn(value ?? {}, 'readAll') ? ['readAll'] : [];
  if (readFields.length && value.readAll !== true) throw corrupt();
  if (Object.hasOwn(value ?? {}, 'phase')) {
    if (!exact(value, ['createdAt', 'attention', 'phase', 'workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey', 'reservationDigest', 'admission', ...readFields])
      || !time(value.createdAt) || value.attention !== 'quiet' || !['pending', 'visible', 'cancelled'].includes(value.phase)
      || typeof value.reservationDigest !== 'string' || !/^[a-f0-9]{64}$/.test(value.reservationDigest)) throw corrupt();
    const route = deliveryRoute(Object.fromEntries(['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'].map(key => [key, value[key]])));
    if (value.createdAt !== Number(value.replyKey.slice(2, 18))) throw corrupt();
    return { createdAt: value.createdAt, attention: 'quiet', phase: value.phase, ...route, reservationDigest: value.reservationDigest, admission: admission(value.admission), ...(readFields.length ? { readAll: true } : {}) };
  }
  if (!exact(value, ['createdAt', 'attention', ...readFields]) || !time(value.createdAt) || !attention(value.attention)) throw corrupt();
  return { createdAt: value.createdAt, attention: value.attention, ...(readFields.length ? { readAll: true } : {}) };
}
const registrationData = ({ readAll, ...value }) => value;
function admission(value) {
  if (!exact(value, ['globalEpoch', 'replyEpoch', 'podEpoch', 'recipientIdentityId', 'recipientMemberId', 'recipientMembershipRevision'])
    || ![value.globalEpoch, value.replyEpoch, value.podEpoch, value.recipientMembershipRevision].every(epoch)
    || typeof value.recipientIdentityId !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value.recipientIdentityId)
    || typeof value.recipientMemberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,100}$/.test(value.recipientMemberId)) throw corrupt();
  return { globalEpoch: value.globalEpoch, replyEpoch: value.replyEpoch, podEpoch: value.podEpoch, recipientIdentityId: value.recipientIdentityId,
    recipientMemberId: value.recipientMemberId, recipientMembershipRevision: value.recipientMembershipRevision };
}
const defaults = () => ({ mode: 'quiet', ownPostReplies: true, globalEpoch: 0, replyEpoch: 0, pods: {} });
const epoch = value => Number.isSafeInteger(value) && value >= 0;
function preferences(value) {
  const hasPods = Object.hasOwn(value ?? {}, 'pods');
  const hasReplyTime = Object.hasOwn(value ?? {}, 'replyChangedAt');
  const hasModeTime = Object.hasOwn(value ?? {}, 'modeChangedAt');
  if (!exact(value, ['mode', 'ownPostReplies', 'globalEpoch', 'replyEpoch', ...(hasPods ? ['pods'] : []), ...(hasModeTime ? ['modeChangedAt'] : []), ...(hasReplyTime ? ['replyChangedAt'] : [])])
    || hasReplyTime && !time(value.replyChangedAt)
    || hasModeTime && !time(value.modeChangedAt)
    || !['quiet', 'off'].includes(value.mode) || typeof value.ownPostReplies !== 'boolean' || !epoch(value.globalEpoch) || !epoch(value.replyEpoch)) throw corrupt();
  const rawPods = hasPods ? value.pods : {};
  if (!plain(rawPods) || Reflect.ownKeys(rawPods).length > 256) throw corrupt();
  const pods = {};
  for (const id of Reflect.ownKeys(rawPods)) {
    const field = Object.getOwnPropertyDescriptor(rawPods, id);
    if (!validPodId(id) || !field?.enumerable || !Object.hasOwn(field, 'value')) throw corrupt();
    const value = field.value, hasInvitations = Object.hasOwn(value ?? {}, 'invitations');
    const hasAnnouncements = Object.hasOwn(value ?? {}, 'announcements'), hasChallenges = Object.hasOwn(value ?? {}, 'challenges');
    const hasMentions = Object.hasOwn(value ?? {}, 'mentions'), hasReplies = Object.hasOwn(value ?? {}, 'replies');
    const hasMuteTime = Object.hasOwn(value ?? {}, 'muteChangedAt');
    if (!exact(value, ['muted', 'epoch', ...(hasInvitations ? ['invitations'] : []), ...(hasAnnouncements ? ['announcements'] : []),
      ...(hasChallenges ? ['challenges'] : []), ...(hasMentions ? ['mentions'] : []), ...(hasReplies ? ['replies'] : []), ...(hasMuteTime ? ['muteChangedAt'] : [])])
      || typeof value.muted !== 'boolean' || !epoch(value.epoch) || hasMuteTime && !time(value.muteChangedAt)) throw corrupt();
    const replies = value.replies;
    if (hasReplies && (!exact(replies, ['enabled', 'epoch', 'changedAt']) || typeof replies.enabled !== 'boolean'
      || !epoch(replies.epoch) || replies.epoch <= value.epoch || !time(replies.changedAt))) throw corrupt();
    for (const key of ['invitations', 'challenges', 'mentions']) {
      if (!Object.hasOwn(value, key)) continue;
      const setting = value[key];
      if (!exact(setting, ['enabled', 'epoch', 'memberId', 'membershipRevision']) || typeof setting.enabled !== 'boolean'
        || !epoch(setting.epoch) || typeof setting.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,100}$/.test(setting.memberId)
        || !epoch(setting.membershipRevision)) throw corrupt();
    }
    const setting = value.announcements;
    if (hasAnnouncements && (!exact(setting, ['enabled', 'epoch', 'memberId', 'membershipRevision', 'changedAt'])
      || typeof setting.enabled !== 'boolean' || !epoch(setting.epoch) || typeof setting.memberId !== 'string'
      || !/^member_[A-Za-z0-9_-]{1,100}$/.test(setting.memberId) || !epoch(setting.membershipRevision) || !time(setting.changedAt))) throw corrupt();
    pods[id] = { muted: value.muted, epoch: value.epoch, ...(hasInvitations ? { invitations: { ...value.invitations } } : {}),
      ...(hasAnnouncements ? { announcements: { ...setting } } : {}), ...(hasChallenges ? { challenges: { ...value.challenges } } : {}),
      ...(hasMentions ? { mentions: { ...value.mentions } } : {}), ...(hasReplies ? { replies: { ...replies } } : {}),
      ...(hasMuteTime ? { muteChangedAt: value.muteChangedAt } : {}) };
  }
  return { mode: value.mode, ownPostReplies: value.ownPostReplies, globalEpoch: value.globalEpoch, replyEpoch: value.replyEpoch, pods,
    ...(hasModeTime ? { modeChangedAt: value.modeChangedAt } : {}), ...(hasReplyTime ? { replyChangedAt: value.replyChangedAt } : {}) };
}
export function captureInboxPreferences(value, includeInvitations = true) {
  const saved = preferences(value);
  if (!includeInvitations) for (const pod of Object.values(saved.pods)) delete pod.invitations;
  return saved;
}
export function publicInboxPreferences(input, includeInvitations, isCurrent = () => true, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, includePodReplies = false) {
  const saved = preferences(input);
  delete saved.modeChangedAt;
  delete saved.replyChangedAt;
  for (const [id, pod] of Object.entries(saved.pods)) {
    const { invitations, announcements, challenges, mentions, replies } = pod;
    delete pod.invitations;
    delete pod.announcements;
    delete pod.challenges;
    delete pod.mentions;
    delete pod.muteChangedAt;
    delete pod.replies;
    if (includeInvitations && invitations) pod.privateInvitations = invitations.enabled && isCurrent(id, invitations);
    if (includeAnnouncements && announcements) pod.meetupAnnouncements = announcements.enabled && isCurrent(id, announcements);
    if (includeFriendlyChallenges && challenges) pod.friendlyChallenges = challenges.enabled && isCurrent(id, challenges);
    if (includeMentions && mentions) pod.mentions = mentions.enabled && isCurrent(id, mentions);
    if (includePodReplies && replies) pod.ownPostReplies = replies.enabled;
    if ((invitations || announcements || challenges || mentions || replies) && !pod.muted && pod.epoch === 0
      && !Object.hasOwn(pod, 'privateInvitations') && !Object.hasOwn(pod, 'meetupAnnouncements')
      && !Object.hasOwn(pod, 'friendlyChallenges') && !Object.hasOwn(pod, 'mentions')
      && !Object.hasOwn(pod, 'ownPostReplies')) delete saved.pods[id];
  }
  return saved;
}
// The existing reply reservation's Pod epoch advances on both mute and reply changes.
export const podReplyEpoch = pod => pod?.replies?.epoch ?? pod?.epoch ?? 0;
export const allowsPodReply = (pod, placedAt) => !pod?.replies || pod.replies.enabled && pod.replies.changedAt < placedAt;

export function meetupAnnouncementPreference(value, podId, memberId, membershipRevision, publishedAt) {
  const pod = value.pods[podId], setting = pod?.announcements;
  if (value.mode !== 'quiet' || pod?.muted || !setting?.enabled || setting.memberId !== memberId
    || setting.membershipRevision !== membershipRevision
    || Math.max(value.modeChangedAt ?? -1, pod.muteChangedAt ?? -1, setting.changedAt) >= publishedAt) return null;
  return { globalEpoch: value.globalEpoch, podEpoch: pod.epoch, announcementEpoch: setting.epoch };
}
export function friendlyChallengePreference(value, podId, memberId, membershipRevision) {
  const pod = value.pods[podId], setting = pod?.challenges;
  if (value.mode !== 'quiet' || pod?.muted || !setting?.enabled || setting.memberId !== memberId || setting.membershipRevision !== membershipRevision) return null;
  return { globalEpoch: value.globalEpoch, podEpoch: pod.epoch, challengeEpoch: setting.epoch };
}
export function mentionPreference(value, podId, memberId, membershipRevision) {
  const pod = value.pods[podId], setting = pod?.mentions;
  if (value.mode !== 'quiet' || pod?.muted || !setting?.enabled || setting.memberId !== memberId || setting.membershipRevision !== membershipRevision) return null;
  return { globalEpoch: value.globalEpoch, podEpoch: pod.epoch, mentionEpoch: setting.epoch };
}
export function invitationPreference(value, podId, memberId, membershipRevision) {
  const pod = value.pods[podId], setting = pod?.invitations;
  if (value.mode !== 'quiet' || pod?.muted || !setting?.enabled || setting.memberId !== memberId || setting.membershipRevision !== membershipRevision) return null;
  return { globalEpoch: value.globalEpoch, podEpoch: pod.epoch, invitationEpoch: setting.epoch };
}
function preferencePatch(input) {
  if (exact(input, ['mode']) && ['quiet', 'off'].includes(input.mode)) return { mode: input.mode };
  if (exact(input, ['ownPostReplies']) && typeof input.ownPostReplies === 'boolean') return { ownPostReplies: input.ownPostReplies };
  if (exact(input, ['podId', 'ownPostReplies']) && validPodId(input.podId) && typeof input.ownPostReplies === 'boolean')
    return { podId: input.podId, ownPostReplies: input.ownPostReplies };
  if (exact(input, ['podId', 'muted']) && typeof input.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(input.podId)
    && typeof input.muted === 'boolean') return { podId: input.podId, muted: input.muted };
  if (exact(input, ['podId', 'privateInvitations']) && validPodId(input.podId) && typeof input.privateInvitations === 'boolean')
    return { podId: input.podId, privateInvitations: input.privateInvitations };
  if (exact(input, ['podId', 'friendlyChallenges']) && validPodId(input.podId) && typeof input.friendlyChallenges === 'boolean')
    return { podId: input.podId, friendlyChallenges: input.friendlyChallenges };
  if (exact(input, ['podId', 'mentions']) && validPodId(input.podId) && typeof input.mentions === 'boolean') return { podId: input.podId, mentions: input.mentions };
  if (exact(input, ['podId', 'meetupAnnouncements']) && validPodId(input.podId) && typeof input.meetupAnnouncements === 'boolean')
    return { podId: input.podId, meetupAnnouncements: input.meetupAnnouncements };
  throw invalid();
}
export const captureInboxPreferenceChange = input => preferencePatch(input);
function head(value) {
  if (value === null) return null;
  if (exact(value, ['schemaVersion', 'state']) && [1, 2].includes(value.schemaVersion) && value.state === 'closed') return terminal();
  if (value.schemaVersion === 2) {
    const hasNotices = Object.hasOwn(value, 'notices'), rawNotices = hasNotices ? value.notices : {};
    const hasGeneration = Object.hasOwn(value, 'reservationGeneration'), hasClosedPods = Object.hasOwn(value, 'retiredAnnouncementPods');
    const hasChallengeGeneration = Object.hasOwn(value, 'challengeReservationGeneration');
    const closedPods = value.retiredAnnouncementPods;
    if (hasClosedPods && (!plain(closedPods) || Reflect.ownKeys(closedPods).length > 256 || Object.entries(closedPods).some(([key, closed]) => !/^[a-f0-9]{64}$/.test(key) || closed !== true))) throw corrupt();
    if (!exact(value, ['schemaVersion', 'state', 'preferences', ...(hasNotices ? ['notices'] : []), ...(hasGeneration ? ['reservationGeneration'] : []),
      ...(hasChallengeGeneration ? ['challengeReservationGeneration'] : []), ...(hasClosedPods ? ['retiredAnnouncementPods'] : [])])
      || !['active', 'closing'].includes(value.state) || !plain(rawNotices) || Reflect.ownKeys(rawNotices).length > 256) throw corrupt();
    if (hasGeneration && !epoch(value.reservationGeneration) || hasChallengeGeneration && !epoch(value.challengeReservationGeneration)) throw corrupt();
    const notices = {};
    for (const id of Reflect.ownKeys(rawNotices)) {
      const field = Object.getOwnPropertyDescriptor(rawNotices, id);
      if (!noticeId(id) || !field?.enumerable || !Object.hasOwn(field, 'value')) throw corrupt();
      notices[id] = registration(field.value);
    }
    return { schemaVersion: 2, state: value.state, preferences: preferences(value.preferences), notices,
      ...(hasGeneration ? { reservationGeneration: value.reservationGeneration } : {}),
      ...(hasChallengeGeneration ? { challengeReservationGeneration: value.challengeReservationGeneration } : {}),
      ...(hasClosedPods ? { retiredAnnouncementPods: { ...closedPods } } : {}) };
  }
  if (!exact(value, ['schemaVersion', 'state', 'notices']) || value.schemaVersion !== 1
    || !['active', 'closing'].includes(value.state) || !plain(value.notices)
    || Object.keys(value.notices).length < 1 || Object.keys(value.notices).length > 256
    || Reflect.ownKeys(value.notices).length !== Object.keys(value.notices).length) throw corrupt();
  const notices = Object.fromEntries(Object.keys(value.notices).sort().map(id => {
    if (!noticeId(id)) throw corrupt();
    return [id, registration(value.notices[id])];
  }));
  return { schemaVersion: 1, state: value.state, notices };
}
function row(value, key, id, registered) {
  const kind = Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value;
  const sourceFields = kind === 'pod-invitation' ? invitationFields
    : kind === 'pod-meetup-announcement' ? announcementFields : kind === 'pod-friendly-challenge' ? challengeFields
      : kind === 'pod-mention' ? mentionFields : ['kind', 'podId', 'postId', 'replyId', 'attention'];
  if (!exact(value, ['schemaVersion', 'state', 'id', 'createdAt', 'read', ...sourceFields])
    || value.schemaVersion !== 1 || value.state !== 'active' || !noticeId(value.id)
    || !time(value.createdAt) || typeof value.read !== 'boolean') throw corrupt();
  let source;
  try { source = intent(Object.fromEntries(sourceFields.map(field => [field, value[field]]))); }
  catch { throw corrupt(); }
  if (idFor(key, source) !== value.id || value.id !== id
    || registered && (registered.createdAt !== value.createdAt || registered.attention !== value.attention
      || podQuietPhase(registered) && (podQuietField(registered) !== podQuietFields[kind]
        || registered.podId !== source.podId))) throw corrupt();
  return { schemaVersion: 1, state: 'active', id, ...source, createdAt: value.createdAt, read: value.read };
}
const cursorFor = (key, direction, after) => 'ci1.' + Buffer.from(JSON.stringify({ recipientKey: key, direction, after })).toString('base64url');
function pageOptions(key, input) {
  if (!plain(input) || Reflect.ownKeys(input).some(field => !['limit', 'cursor', 'direction'].includes(field))) throw invalid();
  const { limit = 20, cursor = null, direction = 'desc' } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !['asc', 'desc'].includes(direction)) throw invalid();
  if (cursor === null) return { limit, cursor, direction };
  if (typeof cursor !== 'string' || cursor.length > 512 || !/^ci1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  let value;
  try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!exact(value, ['recipientKey', 'direction', 'after']) || value.recipientKey !== key || value.direction !== direction
    || typeof value.after !== 'string' || !/^i_\d{16}_notice_[a-f0-9]{64}$/.test(value.after) || !time(Number(value.after.slice(2, 18)))
    || cursorFor(key, direction, value.after) !== cursor) throw invalid();
  return { limit, cursor: value.after, direction };
}
export function captureInboxStateOptions(accountId, input = {}) {
  const key = recipient(accountId);
  if (!plain(input) || Reflect.ownKeys(input).some(name => !['limit', 'cursor'].includes(name))) throw invalid();
  const { limit = 20, cursor = null } = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
  if (cursor === null) return { limit, cursor, after: null };
  if (typeof cursor !== 'string' || cursor.length > 512 || !/^cio1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  let saved; try { saved = JSON.parse(Buffer.from(cursor.slice(5), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!exact(saved, ['recipientKey', 'after']) || saved.recipientKey !== key || !noticeId(saved.after)
    || cursor !== 'cio1.' + Buffer.from(JSON.stringify({ recipientKey: key, after: saved.after })).toString('base64url')) throw invalid();
  return { limit, cursor, after: saved.after };
}

// Internal recipient storage only. Callers must separately freeze account/source
// authority and recipient eligibility. Explicit attention is not a delivery default.
export class CommunityInboxStore {
  #preparedExports = new WeakMap();
  constructor({ store, now = Date.now } = {}) {
    if (['read', 'update', 'page'].some(method => typeof store?.[method] !== 'function') || typeof now !== 'function') {
      throw new TypeError('Community inbox requires conditional storage and bounded pages.');
    }
    this.store = store; this.now = now;
  }
  async #head(key) { return head(await io(() => this.store.read(headPath(key)))); }
  async #active(key, previous) {
    const current = await this.#head(key);
    if (current && current.state !== 'active') throw closed();
    if (previous && !current) throw corrupt();
    if ((current?.reservationGeneration ?? 0) < (previous?.reservationGeneration ?? 0)) throw corrupt();
    if ((current?.challengeReservationGeneration ?? 0) < (previous?.challengeReservationGeneration ?? 0)) throw corrupt();
    for (const [id, before] of Object.entries(previous?.notices ?? {})) {
      const after = current.notices[id];
      const podPhase = podQuietPhase(before);
      if (podPhase && current.retiredAnnouncementPods?.[hash(before.podId)]) continue;
      if (before.challengePhase && (!after || after.challengePhase === 'cancelled')) continue;
      if (before.mentionPhase && (!after || after.mentionPhase === 'cancelled')) continue;
      if (podPhase) {
        if (!after && podPhase !== 'visible') continue;
        if (!after || podQuietField(after) !== podQuietField(before) || before.createdAt !== after.createdAt || before.podId !== after.podId
          || before.readAll && !after.readAll || podPhase !== 'pending' && podPhase !== podQuietPhase(after)) throw corrupt();
        continue;
      }
      if (before.invitationPhase) {
        if (!after && before.invitationPhase !== 'visible') continue;
        if (!after || !after.invitationPhase || before.createdAt !== after.createdAt || before.readAll && !after.readAll
          || before.invitationPhase !== 'pending' && before.invitationPhase !== after.invitationPhase) throw corrupt();
        continue;
      }
      if (before.phase === undefined) {
        if (!after || !isDeepStrictEqual(registrationData(after), registrationData(before)) || before.readAll && !after.readAll) throw corrupt(); continue;
      }
      if (!after) continue; // Exposed rows are separately confirmed by #registered.
      const { phase: oldPhase, ...oldData } = registrationData(before), { phase: newPhase, ...newData } = registrationData(after);
      if (!isDeepStrictEqual(oldData, newData) || oldPhase === 'cancelled' && newPhase !== 'cancelled'
        || oldPhase === 'visible' && newPhase === 'pending' || before.readAll && !after.readAll) throw corrupt();
    }
    return current;
  }
  async #change(path, change, check) {
    let expected;
    const result = await io(() => updateWithInvalidation(this.store, path, (before, after) => changedAlertKeys(path, before, after), raw => {
      const value = change(raw); expected = check(value); return value;
    }));
    const saved = check(result);
    if (expected === undefined || !isDeepStrictEqual(saved, expected)) throw corrupt();
    return saved;
  }
  async #run(key, operation, finish = value => value, observeHead) {
    const before = await this.#active(key);
    observeHead?.(before);
    let result, failure, failed = false;
    try { result = await operation(before); } catch (error) { failure = error; failed = true; }
    const after = await this.#active(key, before);
    observeHead?.(after);
    if (failed) throw failure;
    return structuredClone(finish(result, after));
  }
  #registered(value, key, current, applyReadOverlay = false) {
    const registered = current?.notices[value.id];
    if (!registered) throw corrupt();
    if (quietPhase(registered) && quietPhase(registered) !== 'visible' || registered.phase !== undefined && registered.phase !== 'visible'
      || podQuietPhase(registered) && current.retiredAnnouncementPods?.[hash(registered.podId)]) throw closed();
    const saved = row(value, key, value.id, registered);
    return applyReadOverlay && registered.readAll ? { ...saved, read: true } : saved;
  }
  async hasFriendlyChallengeExportData(accountId) {
    return this.#run(recipient(accountId), async () => null, (_result, current) => hasFriendlyChallengeExportData(current));
  }
  async hasMentionExportData(accountId) {
    return this.#run(recipient(accountId), async () => null, (_result, current) => hasMentionExportData(current));
  }
  async preferences(accountId) {
    const key = recipient(accountId);
    return this.#run(key, before => before?.preferences ?? defaults());
  }
  async setPreferences(accountId, input, membership) {
    const key = recipient(accountId), patch = Object.freeze(preferencePatch(input)), now = this.now();
    if (!time(now)) throw corrupt();
    await this.#reclaimInert(key);
    return this.#run(key, () => this.#change(headPath(key), raw => {
      const current = head(raw); if (current && current.state !== 'active') throw closed();
      const saved = structuredClone(current?.preferences ?? defaults());
      const advance = value => { if (!Number.isSafeInteger(value + 1)) throw full(); return value + 1; };
      if (Object.hasOwn(patch, 'mode') && saved.mode !== patch.mode) {
        saved.mode = patch.mode; saved.globalEpoch = advance(saved.globalEpoch); saved.modeChangedAt = Math.max(saved.modeChangedAt ?? 0, now);
      }
      if (!patch.podId && Object.hasOwn(patch, 'ownPostReplies') && saved.ownPostReplies !== patch.ownPostReplies) {
        saved.ownPostReplies = patch.ownPostReplies; saved.replyEpoch = advance(saved.replyEpoch);
        saved.replyChangedAt = Math.max(saved.replyChangedAt ?? 0, now);
      }
      if (patch.podId) {
        const before = saved.pods[patch.podId] ?? { muted: false, epoch: 0 };
        let next;
        if (Object.hasOwn(patch, 'muted') && before.muted !== patch.muted) {
          next = { ...before, muted: patch.muted, epoch: advance(before.epoch), muteChangedAt: Math.max(before.muteChangedAt ?? 0, now) };
          if (before.replies) next.replies = { ...before.replies, epoch: advance(before.replies.epoch) };
        }
        if (Object.hasOwn(patch, 'ownPostReplies') && (before.replies?.enabled ?? true) !== patch.ownPostReplies) {
          next = { ...before, replies: { enabled: patch.ownPostReplies, epoch: advance(podReplyEpoch(before)),
            changedAt: Math.max(before.replies?.changedAt ?? 0, now) } };
        }
        if (Object.hasOwn(patch, 'privateInvitations')) {
          if (!membership || typeof membership.id !== 'string' || !/^member_[A-Za-z0-9_-]{1,100}$/.test(membership.id) || !epoch(membership.revision)) throw invalid();
          const current = before.invitations;
          if (current?.enabled !== patch.privateInvitations || current.memberId !== membership.id || current.membershipRevision !== membership.revision)
            next = { ...before, invitations: { enabled: patch.privateInvitations, epoch: advance(current?.epoch ?? 0),
              memberId: membership.id, membershipRevision: membership.revision } };
        }
        if (Object.hasOwn(patch, 'friendlyChallenges')) {
          if (current?.retiredAnnouncementPods?.[hash(patch.podId)]) throw closed();
          if (!membership || !/^member_[A-Za-z0-9_-]{1,100}$/.test(membership.id) || !epoch(membership.revision)) throw invalid();
          const setting = before.challenges;
          if (!setting && !before.announcements && !before.mentions && announcementPodCount(current) >= 256) throw full();
          if (setting?.enabled !== patch.friendlyChallenges || setting.memberId !== membership.id || setting.membershipRevision !== membership.revision)
            next = { ...before, challenges: { enabled: patch.friendlyChallenges, epoch: advance(setting?.epoch ?? 0),
              memberId: membership.id, membershipRevision: membership.revision } };
        }
        if (Object.hasOwn(patch, 'meetupAnnouncements')) {
          if (current?.retiredAnnouncementPods?.[hash(patch.podId)]) throw closed();
          if (!membership || typeof membership.id !== 'string' || !/^member_[A-Za-z0-9_-]{1,100}$/.test(membership.id) || !epoch(membership.revision)) throw invalid();
          const setting = before.announcements;
          if (!setting && !before.challenges && !before.mentions && announcementPodCount(current) >= 256) throw full();
          if (setting?.enabled !== patch.meetupAnnouncements || setting.memberId !== membership.id || setting.membershipRevision !== membership.revision)
            next = { ...before, announcements: { enabled: patch.meetupAnnouncements, epoch: advance(setting?.epoch ?? 0),
              memberId: membership.id, membershipRevision: membership.revision, changedAt: Math.max(setting?.changedAt ?? 0, now) } };
        }
        if (Object.hasOwn(patch, 'mentions') && (patch.mentions || before.mentions)) {
          if (current?.retiredAnnouncementPods?.[hash(patch.podId)]) throw closed();
          if (!membership || !/^member_[A-Za-z0-9_-]{1,100}$/.test(membership.id) || !epoch(membership.revision)) throw invalid();
          const setting = before.mentions;
          if (!setting && !before.announcements && !before.challenges && announcementPodCount(current) >= 256) throw full();
          if (setting?.enabled !== patch.mentions || setting.memberId !== membership.id || setting.membershipRevision !== membership.revision)
            next = { ...before, mentions: { enabled: patch.mentions, epoch: advance(setting?.epoch ?? 0),
              memberId: membership.id, membershipRevision: membership.revision } };
        }
        if (next) {
          if (!saved.pods[patch.podId] && Object.keys(saved.pods).length >= 256) throw full();
          saved.pods[patch.podId] = next;
        }
      }
      return { ...current, schemaVersion: 2, state: 'active', preferences: saved, notices: current?.notices ?? {},
        ...(current?.reservationGeneration === undefined ? {} : { reservationGeneration: current.reservationGeneration }) };
    }, head), saved => saved.preferences);
  }
  async #reclaimInert(key) {
    const current = await this.#active(key);
    for (const [id, slot] of Object.entries(current?.notices ?? {}).filter(([, slot]) => slot.phase !== undefined && slot.phase !== 'visible').slice(0, 20)) {
      const job = workRecord(await io(() => this.store.read(replyWorkPath(slot.workId))));
      if (job?.state === 'closed') await this.cancelDeliveryByKey(key, id, slot.workId);
    }
  }
  #deliverySlot(key, current, id, workId, digest) {
    const slot = current?.notices[id];
    if (!slot || slot.phase === 'cancelled') throw closed();
    if (slot.workId !== workId || slot.reservationDigest !== digest || id !== idFor(key, { kind: 'pod-reply', ...slot })) throw corrupt();
    const route = deliveryRoute(Object.fromEntries(['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'].map(name => [name, slot[name]])));
    if (slot.reservationDigest !== hash(JSON.stringify({ recipientKey: key, id, ...route, admission: slot.admission }))) throw corrupt();
    return slot;
  }
  async reserveDelivery(accountId, input, bindWork) {
    const key = recipient(accountId);
    if (bindWork !== undefined && typeof bindWork !== 'function') throw invalid();
    if (!exact(input, ['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey', 'admission'])) throw invalid();
    const route = deliveryRoute(Object.fromEntries(['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'].map(name => [name, input[name]]))), witness = admission(input.admission);
    const id = idFor(key, { kind: 'pod-reply', ...route }), createdAt = Number(route.replyKey.slice(2, 18));
    const reservationDigest = hash(JSON.stringify({ recipientKey: key, id, ...route, admission: witness }));
    await this.#reclaimInert(key);
    const saved = await this.#run(key, async before => {
      const capturedGeneration = before?.reservationGeneration ?? 0, existing = before?.notices[id];
      if (existing && (existing.workId !== route.workId || existing.replyKey !== route.replyKey || existing.parentKey !== route.parentKey)) throw corrupt();
      const digest = existing?.reservationDigest ?? reservationDigest;
      // Capture generation BEFORE checking/binding the still-open source job.
      // Unknown reservation ACKs now leave durable exact cleanup routing there.
      if (bindWork) await bindWork(Object.freeze({ id, recipientKey: key, reservationDigest: digest, createdAt }));
      return this.#change(headPath(key), raw => {
        const current = head(raw); if (current && current.state !== 'active') throw closed();
        if ((current?.reservationGeneration ?? 0) !== capturedGeneration) throw corrupt();
        if (current?.notices[id]) {
          if (current.notices[id].reservationDigest !== digest) throw corrupt(); return current;
        }
        const prefs = current?.preferences ?? defaults();
        const pod = prefs.pods[route.podId];
        if (prefs.mode !== 'quiet' || !prefs.ownPostReplies || pod?.muted || !allowsPodReply(pod, createdAt)
          || witness.globalEpoch !== prefs.globalEpoch || witness.replyEpoch !== prefs.replyEpoch || witness.podEpoch !== podReplyEpoch(pod)) return current;
        if (Object.keys(current?.notices ?? {}).length >= 256) throw full();
        return { ...current, schemaVersion: 2, state: 'active', preferences: prefs, reservationGeneration: capturedGeneration, notices: { ...current?.notices,
          [id]: { createdAt, attention: 'quiet', phase: 'pending', ...route, reservationDigest: digest, admission: witness } } };
      }, head);
    });
    const slot = saved?.notices[id];
    if (!slot?.phase || slot.phase === 'cancelled') return { accepted: false };
    if (slot.workId !== route.workId || slot.replyKey !== route.replyKey || slot.parentKey !== route.parentKey) throw corrupt();
    return { accepted: true, id, recipientKey: key, reservationDigest: slot.reservationDigest, createdAt: slot.createdAt, phase: slot.phase };
  }
  async materializeDelivery(key, id, workId, digest) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !noticeId(id)) throw invalid();
    await this.#run(key, async before => {
      const slot = this.#deliverySlot(key, before, id, workId, digest);
      await this.#change(rowPath(key, id, slot), raw => {
        if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') throw closed();
        return raw === null ? { schemaVersion: 1, state: 'active', id, kind: 'pod-reply', podId: slot.podId, postId: slot.postId, replyId: slot.replyId,
          createdAt: slot.createdAt, attention: 'quiet', read: false } : raw;
      }, raw => row(raw, key, id, slot));
    });
  }
  async deliveryStatus(key, id, workId, digest) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !noticeId(id)) throw invalid();
    const current = await this.#active(key), slot = current?.notices[id]; if (!slot || slot.phase === 'cancelled') return null;
    return structuredClone(this.#deliverySlot(key, current, id, workId, digest));
  }
  async makeDeliveryVisible(key, id, workId, digest) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !noticeId(id)) throw invalid();
    const saved = await this.#run(key, () => this.#change(headPath(key), raw => {
      const current = head(raw); if (current && current.state !== 'active') throw closed();
      const slot = this.#deliverySlot(key, current, id, workId, digest); if (slot.phase === 'visible') return raw;
      const prefs = current.preferences ?? defaults(), witness = slot.admission;
      const pod = prefs.pods[slot.podId];
      const allowed = prefs.mode === 'quiet' && prefs.ownPostReplies && !pod?.muted && allowsPodReply(pod, slot.createdAt)
        && prefs.globalEpoch === witness.globalEpoch && prefs.replyEpoch === witness.replyEpoch && podReplyEpoch(pod) === witness.podEpoch;
      return { ...current, notices: { ...current.notices, [id]: { ...slot, phase: allowed ? 'visible' : 'cancelled' } } };
    }, head));
    return saved.notices[id].phase === 'visible';
  }
  async cancelDeliveryByKey(key, id, workId, preserveSource = false) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !noticeId(id) || typeof preserveSource !== 'boolean') throw invalid();
    const saved = await this.#change(headPath(key), raw => {
      const current = head(raw), slot = current?.notices?.[id]; if (current?.state === 'closed') return current;
      if (slot && slot.workId !== workId) throw corrupt();
      const generation = (current?.reservationGeneration ?? 0) + 1; if (!epoch(generation)) throw full();
      return { ...current, schemaVersion: 2, state: current?.state ?? 'active', preferences: current?.preferences ?? defaults(), reservationGeneration: generation,
        notices: { ...current?.notices, ...(slot ? { [id]: { ...slot, phase: 'cancelled' } } : {}) } };
    }, head);
    const slot = saved?.notices?.[id]; if (!slot) return;
    // Exact source erasure already closed its locator. Keep its owed cleanup
    // route until both row closure and reference removal acknowledge; the caller
    // then replaces that source body. Other cancellation must fence publication.
    if (!preserveSource) await io(() => cancelSourceBinding(this.store, deliveryRoute(Object.fromEntries(['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'].map(name => [name, slot[name]]))), key));
    await this.#change(rowPath(key, id, slot), () => terminal(), raw => { if (!isDeepStrictEqual(raw, terminal())) throw corrupt(); return terminal(); });
    await this.#change(headPath(key), raw => {
      const current = head(raw), found = current?.notices?.[id]; if (!found || current.state === 'closed') return current;
      if (found.workId !== workId || found.phase !== 'cancelled') throw corrupt();
      const notices = { ...current.notices }; delete notices[id]; return { ...current, notices };
    }, head);
  }
  // An optional, separate device alert must never hold up the inbox or replay
  // old quiet notices. Delivery rechecks the live source and the same opt-ins.
  alert(owner, id, eligible, observe) {
    if (!this.notifyDevice) return;
    setImmediate(() => this.notifyDevice(owner, id, eligible, observe).catch(() => {}));
  }
  alertReply(owner, id, slot, observe) {
    this.alert(owner, id, prefs => {
      const pod = prefs.pods[slot.podId], witness = slot.admission;
      return prefs.mode === 'quiet' && prefs.ownPostReplies && !pod?.muted && allowsPodReply(pod, slot.createdAt)
        && Math.max(prefs.modeChangedAt ?? -1, prefs.replyChangedAt ?? -1, pod?.muteChangedAt ?? -1) < slot.createdAt
        && witness.globalEpoch === prefs.globalEpoch && witness.replyEpoch === prefs.replyEpoch && witness.podEpoch === podReplyEpoch(pod);
    }, observe);
  }
  async deliverInvitation(accountId, input, createdAt, membership, witness, observe) {
    const value = intent(input);
    if (value.kind !== 'pod-invitation') throw invalid();
    return this.#deliverQuiet(accountId, value, createdAt, 'invitationPhase',
      prefs => isDeepStrictEqual(invitationPreference(prefs, value.podId, membership.id, membership.revision), witness), observe);
  }
  async deliverMeetupAnnouncement(accountId, input, createdAt, membership, witness, observe) {
    const value = intent(input);
    if (value.kind !== 'pod-meetup-announcement') throw invalid();
    return this.#deliverQuiet(accountId, value, createdAt, 'announcementPhase',
      prefs => witness !== null && isDeepStrictEqual(meetupAnnouncementPreference(prefs, value.podId, membership.id, membership.revision, createdAt), witness), observe);
  }
  async deliverFriendlyChallenge(accountId, input, createdAt, membership, witness, observe) {
    const value = intent(input);
    if (value.kind !== 'pod-friendly-challenge') throw invalid();
    return this.#deliverQuiet(accountId, value, createdAt, 'challengePhase',
      prefs => witness !== null && isDeepStrictEqual(friendlyChallengePreference(prefs, value.podId, membership.id, membership.revision), witness), observe);
  }
  async deliverMention(accountId, input, createdAt, membership, witness, observe) {
    const value = intent(input);
    if (value.kind !== 'pod-mention') throw invalid();
    return this.#deliverQuiet(accountId, value, createdAt, 'mentionPhase',
      prefs => witness !== null && isDeepStrictEqual(mentionPreference(prefs, value.podId, membership.id, membership.revision), witness), observe);
  }
  async #deliverQuiet(accountId, value, createdAt, phase, eligible, observe) {
    const key = recipient(accountId), id = idFor(key, value), podNotice = podQuietKind(value.kind);
    if (!time(createdAt) || typeof observe !== 'function') throw invalid();
    const retired = current => podNotice && current?.retiredAnnouncementPods?.[hash(value.podId)];
    const visible = await this.#run(key, async before => {
      const generation = before?.challengeReservationGeneration ?? 0;
      const fenceSource = phase === 'challengePhase' || phase === 'mentionPhase';
      // Exact erasure advances this generation even when no slot exists.
      // Check the source after capturing it and before reserving a new slot.
      if (fenceSource && !before?.notices[id] && !await observe()) return;
      const saved = await this.#change(headPath(key), raw => {
        const current = head(raw); if (current && current.state !== 'active') throw closed();
        if (retired(current) || current?.notices[id]) return current;
        if (fenceSource && (current?.challengeReservationGeneration ?? 0) !== generation) throw conflict();
        const prefs = current?.preferences ?? defaults();
        if (!eligible(prefs)) return current;
        if (Object.keys(current?.notices ?? {}).length >= 256) throw full();
        return { ...current, schemaVersion: 2, state: 'active', preferences: prefs, notices: { ...current?.notices,
          [id]: { createdAt, attention: 'quiet', [phase]: 'pending', ...(podNotice ? { podId: value.podId } : {}) } } };
      }, head);
      const slot = saved?.notices[id]; if (!slot || retired(saved)) return;
      if (slot.createdAt !== createdAt || slot.attention !== 'quiet') throw corrupt();
      if (slot[phase] === 'visible') return; // A lost visibility acknowledgement is harmless.
      if (!slot[phase]) throw corrupt();
      const path = rowPath(key, id, slot);
      if (slot[phase] === 'pending') {
        const materialized = await this.#change(path, raw => {
          if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') return terminal();
          return raw === null ? { schemaVersion: 1, state: 'active', id, ...value, createdAt, read: false } : row(raw, key, id, slot);
        }, raw => isDeepStrictEqual(raw, terminal()) ? terminal() : row(raw, key, id, slot));
        const allowed = materialized.state === 'active' && await observe();
        const final = await this.#change(headPath(key), raw => {
          const current = head(raw); if (current?.state !== 'active') throw closed();
          if (retired(current) || current.notices[id]?.[phase] !== 'pending') return current;
          return { ...current, notices: { ...current.notices,
            [id]: { ...current.notices[id], [phase]: allowed && eligible(current.preferences) ? 'visible' : 'cancelled' } } };
        }, head);
        if (final.notices[id]?.[phase] !== 'cancelled') return final.notices[id]?.[phase] === 'visible';
      }
      await this.#removeCancelledQuiet(key, id, slot, phase);
    });
    if (visible && phase !== 'announcementPhase') this.alert(accountId, id, eligible, observe);
  }
  async #closeQuietRow(key, id, slot) {
    await this.#change(rowPath(key, id, slot), () => terminal(), raw => { if (!isDeepStrictEqual(raw, terminal())) throw corrupt(); return terminal(); });
  }
  async #removeCancelledQuiet(key, id, slot, phase) {
    await this.#closeQuietRow(key, id, slot);
    await this.#change(headPath(key), raw => {
      const current = head(raw); if (current?.state !== 'active') return current;
      if (current.notices[id]?.[phase] !== 'cancelled') return current;
      const notices = { ...current.notices }; delete notices[id]; return { ...current, notices };
    }, head);
  }
  async cancelInvitation(key, id) { return this.#cancelQuiet(key, id, 'invitationPhase'); }
  async cancelMention(key, id) { return this.#cancelQuiet(key, id, 'mentionPhase'); }
  async cancelFriendlyChallenge(key, id) { return this.#cancelQuiet(key, id, 'challengePhase'); }
  async eraseFriendlyChallenge(key, id) { return this.#cancelQuiet(key, id, 'challengePhase', true); }
  async eraseMention(key, id) { return this.#cancelQuiet(key, id, 'mentionPhase', true); }
  async #cancelQuiet(key, id, phase, erase = false) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !noticeId(id)) throw invalid();
    const saved = await this.#change(headPath(key), raw => {
      const current = head(raw), slot = current?.notices?.[id];
      if (erase) {
        if (current && current.state !== 'active') return current;
        if (slot && !slot[phase]) throw corrupt();
        const generation = (current?.challengeReservationGeneration ?? 0) + 1;
        if (!epoch(generation)) throw full();
        return { ...current, schemaVersion: 2, state: 'active', preferences: current?.preferences ?? defaults(),
          challengeReservationGeneration: generation, notices: { ...current?.notices, ...(slot ? { [id]: { ...registrationData(slot), [phase]: 'cancelled' } } : {}) } };
      }
      if (current?.state !== 'active' || slot?.[phase] !== 'pending') return current;
      return { ...current, notices: { ...current.notices, [id]: { ...registrationData(slot), [phase]: 'cancelled' } } };
    }, head);
    const slot = saved?.notices?.[id];
    if (erase && saved?.state === 'closing' && slot?.[phase]) {
      // A paused recipient deletion owns its frozen registration, but the
      // source erasure still owes physical closure before retiring the work.
      await this.#closeQuietRow(key, id, slot);
    } else if (saved?.state === 'active' && slot?.[phase] === 'cancelled') await this.#removeCancelledQuiet(key, id, slot, phase);
  }
  async append(accountId, input) {
    const key = recipient(accountId), value = intent(input), id = idFor(key, value), createdAt = this.now();
    if (!time(createdAt) || value.kind !== 'pod-reply') throw corrupt();
    return this.#run(key, async () => {
      const savedHead = await this.#change(headPath(key), raw => {
        const current = head(raw);
        if (current && current.state !== 'active') throw closed();
        const existing = current?.notices[id];
        if (existing) { if (existing.attention !== value.attention) throw conflict(); return current; }
        if (Object.keys(current?.notices ?? {}).length >= 256) throw full();
        return { ...(current ?? { schemaVersion: 1, state: 'active' }), notices: { ...current?.notices, [id]: { createdAt, attention: value.attention } } };
      }, head);
      const registered = savedHead.notices[id];
      return this.#change(rowPath(key, id, registered), raw => {
        if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') throw closed();
        return raw === null ? { schemaVersion: 1, state: 'active', id, ...value, createdAt: registered.createdAt, read: false }
          : row(raw, key, id, registered);
      }, raw => row(raw, key, id, registered));
    }, (saved, current) => this.#registered(saved, key, current, true));
  }
  async #notice(accountId, id, mark, { includeInvitations = true, includeAnnouncements = true, includeFriendlyChallenges = true, includeMentions = true } = {}) {
    const key = recipient(accountId);
    if (!noticeId(id)) throw invalid();
    const supported = (kind, slot) => {
      if (!slot) return false;
      if (kind === 'pod-reply') return !quietPhase(slot) && (!slot.phase || slot.phase === 'visible');
      if (kind === 'pod-invitation') return includeInvitations && slot.invitationPhase === 'visible';
      if (kind === 'pod-meetup-announcement') return includeAnnouncements && slot.announcementPhase === 'visible';
      if (kind === 'pod-friendly-challenge') return includeFriendlyChallenges && slot.challengePhase === 'visible';
      return kind === 'pod-mention' && includeMentions && slot.mentionPhase === 'visible';
    };
    return this.#run(key, async before => {
      const registered = before?.notices[id];
      if (!registered || registered.invitationPhase && !includeInvitations || registered.announcementPhase && !includeAnnouncements || registered.challengePhase && !includeFriendlyChallenges
        || registered.mentionPhase && !includeMentions
        || quietPhase(registered) && quietPhase(registered) !== 'visible' || registered.phase !== undefined && registered.phase !== 'visible'
        || podQuietPhase(registered) && before.retiredAnnouncementPods?.[hash(registered.podId)]) return null;
      const path = rowPath(key, id, registered);
      if (mark) {
        return this.#change(path, raw => {
          if (raw === null) return null;
          if (exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'closed') throw closed();
          const saved = row(raw, key, id, registered);
          // Legacy registrations may lack a kind. Check the actual row on
          // every conditional retry, and leave existing read markers alone.
          if (!supported(saved.kind, registered) || saved.read || registered.readAll) return raw;
          return { ...saved, read: true };
        }, raw => raw === null ? null : row(raw, key, id, registered));
      }
      const raw = await io(() => this.store.read(path));
      return raw === null ? null : row(raw, key, id, registered);
    }, (saved, current) => saved && supported(saved.kind, current?.notices[id]) ? this.#registered(saved, key, current, true) : null);
  }
  watchAlert(accountId, notice) {
    const key = recipient(accountId), path = headPath(key), pod = path + '/' + notice.podId;
    const keys = [path, pod, pod + '/' + alertSettings[notice.kind], path + '/' + notice.id, rowPath(key, notice.id, notice)];
    if (notice.kind === 'pod-reply') keys.push(path + '/replies');
    return watchPendingRead(this.store, keys);
  }
  async get(accountId, id) { return this.#notice(accountId, id, false); }
  async markRead(accountId, id, { includeInvitations = true, includeAnnouncements = true, includeFriendlyChallenges = false, includeMentions = false } = {}) {
    return this.#notice(accountId, id, true, { includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions });
  }
  async markAllRead(accountId, includeInvitations = true, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false) {
    const key = recipient(accountId);
    await this.#run(key, async before => {
      if (!before) return;
      const eligible = new Map(Object.entries(before.notices).filter(([, slot]) => !slot.readAll && (slot.phase === 'visible'
        || includeInvitations && slot.invitationPhase === 'visible'
        || (includeAnnouncements && slot.announcementPhase === 'visible' || includeFriendlyChallenges && slot.challengePhase === 'visible'
          || includeMentions && slot.mentionPhase === 'visible')
          && !before.retiredAnnouncementPods?.[hash(slot.podId)])));
      const legacy = Object.entries(before.notices).filter(([, slot]) => slot.phase === undefined && !quietPhase(slot) && !slot.readAll);
      // Existing fixture/app rows have no publication phase. Validate their
      // exact leaves in bounded batches; a bare registration is not an item.
      for (let start = 0; start < legacy.length; start += 20) {
        const batch = await io(() => Promise.all(legacy.slice(start, start + 20).map(async ([id, slot]) => {
          const raw = await this.store.read(rowPath(key, id, slot));
          if (raw === null) return null;
          return row(raw, key, id, slot).kind === 'pod-reply' ? [id, slot] : null;
        })));
        for (const value of batch) if (value) eligible.set(...value);
      }
      if (!eligible.size) return;
      await this.#change(headPath(key), raw => {
        const current = head(raw); if (!current || current.state !== 'active') throw closed();
        const notices = { ...current.notices };
        let changed = false;
        // Capture once outside this provider-retried callback. Neither a retry
        // nor an equal/older source timestamp can expand this action's set.
        for (const [id, captured] of eligible) {
          const slot = notices[id]; if (!slot || slot.phase === 'cancelled' || podQuietPhase(slot) && current.retiredAnnouncementPods?.[hash(slot.podId)]) continue;
          if (!isDeepStrictEqual(registrationData(slot), registrationData(captured))) throw corrupt();
          if (slot.readAll) continue;
          notices[id] = { ...slot, readAll: true };
          changed = true;
        }
        return changed ? { ...current, notices } : raw;
      }, head);
    });
  }
  async #page(key, options, observeHead) {
    return this.#run(key, async before => {
      if (!before) return { items: [], nextCursor: null };
      const page = await io(() => this.store.page(base(key) + '/rows.json', options));
      if (!exact(page, ['items', 'nextCursor']) || !Array.isArray(page.items) || page.items.length > options.limit
        || page.nextCursor !== null && (page.items.length !== options.limit || page.nextCursor !== page.items.at(-1)?.key)) throw corrupt();
      let previous = options.cursor;
      const items = Array.from(page.items).map(item => {
        if (!exact(item, ['key', 'value']) || typeof item.key !== 'string') throw corrupt();
        if (exact(item.value, ['schemaVersion', 'state']) && item.value.schemaVersion === 1 && item.value.state === 'closed') {
          if (!/^i_\d{16}_notice_[a-f0-9]{64}$/.test(item.key) || previous !== null && !(options.direction === 'asc' ? item.key > previous : item.key < previous)) throw corrupt();
          previous = item.key; return null;
        }
        const saved = row(item.value, key, item.value?.id);
        if (orderKey(saved) !== item.key || previous !== null && !(options.direction === 'asc' ? item.key > previous : item.key < previous)) throw corrupt();
        previous = item.key; return saved;
      });
      return { items: items.filter(saved => saved !== null), nextCursor: page.nextCursor === null ? null : cursorFor(key, options.direction, page.nextCursor) };
    }, (page, current) => ({ ...page, items: page.items.filter(saved => {
      const slot = current?.notices[saved.id];
      if (saved.kind === 'pod-invitation') return slot?.invitationPhase === 'visible';
      if (podQuietKind(saved.kind)) return slot?.[podQuietFields[saved.kind]] === 'visible'
        && !current.retiredAnnouncementPods?.[hash(saved.podId)];
      return !slot?.phase || slot.phase === 'visible';
    }).map(saved => this.#registered(saved, key, current, true)) }), observeHead);
  }
  async list(accountId, input = {}) {
    const key = recipient(accountId), options = pageOptions(key, input);
    return this.#page(key, options);
  }
  async exportPage(accountId, input = {}) { return this.list(accountId, input); }
  async prepareExportPage(accountId, input = {}) {
    const key = recipient(accountId), options = pageOptions(key, input), prepared = { key, failed: false };
    try { prepared.page = await this.#page(key, options, observed => { prepared.observed = observed; }); }
    catch (error) { prepared.failed = true; prepared.failure = error; }
    const handle = Object.freeze({});
    this.#preparedExports.set(handle, prepared);
    return handle;
  }
  async finalizeExportPage(accountId, handle, { rejectChallengeData = false, rejectMentionData = false } = {}) {
    const key = recipient(accountId), prepared = this.#preparedExports.get(handle);
    if (!prepared || prepared.key !== key || prepared.kind === 'state') throw invalid();
    // Consume before awaiting: a valid proof, including a failed finalization,
    // is one use. The caller finishes account authority BEFORE this head check.
    this.#preparedExports.delete(handle);
    const current = await this.#active(key, prepared.observed);
    if (prepared.failed) throw prepared.failure;
    if (rejectChallengeData && hasFriendlyChallengeExportData(current) || rejectMentionData && hasMentionExportData(current)) throw clientUpdate();
    // Recheck canonical metadata only. The selected payload remains a finite
    // prepared snapshot; these observations do not form a transaction.
    return structuredClone({ ...prepared.page,
      items: prepared.page.items.filter(saved => (!podQuietKind(saved.kind) || !current.retiredAnnouncementPods?.[hash(saved.podId)])
        && (!['pod-friendly-challenge', 'pod-mention'].includes(saved.kind) || current.notices[saved.id]?.[podQuietFields[saved.kind]] === 'visible'))
        .map(saved => this.#registered(saved, key, current)) });
  }
  async prepareExportState(accountId, input = {}) {
    const key = recipient(accountId), options = captureInboxStateOptions(accountId, input);
    const observed = await this.#active(key), handle = Object.freeze({});
    const available = Object.entries(observed?.notices ?? {}).filter(([id, slot]) => slot.phase !== undefined && (options.after === null || id > options.after)).sort(([a], [b]) => a.localeCompare(b));
    const selected = available.slice(0, options.limit), deliveryOperations = selected.map(([id, slot]) => ({ id, kind: 'pod-reply', podId: slot.podId,
      postId: slot.postId, replyId: slot.replyId, createdAt: slot.createdAt, attention: 'quiet', state: slot.phase,
      preferenceEpochs: { global: slot.admission.globalEpoch, ownPostReplies: slot.admission.replyEpoch, pod: slot.admission.podEpoch } }));
    this.#preparedExports.set(handle, { key, kind: 'state', observed,
      state: { preferences: observed?.preferences ?? defaults(), deliveryOperations,
        nextCursor: available.length > selected.length ? 'cio1.' + Buffer.from(JSON.stringify({ recipientKey: key, after: selected.at(-1)[0] })).toString('base64url') : null } });
    return handle;
  }
  async finalizeExportState(accountId, handle, { rejectChallengeData = false, rejectMentionData = false, rejectPodReplyData = false } = {}) {
    const key = recipient(accountId), prepared = this.#preparedExports.get(handle);
    if (!prepared || prepared.kind !== 'state' || prepared.key !== key) throw invalid();
    this.#preparedExports.delete(handle); const current = await this.#active(key, prepared.observed);
    if (prepared.state.deliveryOperations.some(operation => !current?.notices[operation.id])) throw closed();
    if (rejectChallengeData && hasFriendlyChallengeExportData(current) || rejectMentionData && hasMentionExportData(current)
      || rejectPodReplyData && Object.values(current?.preferences?.pods ?? {}).some(pod => pod.replies)) throw clientUpdate();
    const state = structuredClone(prepared.state);
    for (const podId of Object.keys(state.preferences.pods)) {
      if (current?.retiredAnnouncementPods?.[hash(podId)]) removeAnnouncementPreference(state.preferences, podId);
    }
    return state;
  }
  async eraseMeetupAnnouncements(accountId, podId, limit) {
    const key = recipient(accountId), podDigest = hash(podId);
    if (!validPodId(podId) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
    const fenced = await this.#change(headPath(key), raw => {
      const current = head(raw);
      if (current?.state === 'closed' || current?.retiredAnnouncementPods?.[podDigest]) return current;
      const prefs = current?.preferences ?? defaults(), pod = prefs.pods[podId];
      // The lifetime limit counts active and erased enrollment together.
      // A never-enrolled Pod cannot gain a late registration at that limit.
      if (!pod?.announcements && !pod?.challenges && !pod?.mentions && announcementPodCount(current) >= 256) return current;
      removeAnnouncementPreference(prefs, podId);
      return { ...current, schemaVersion: 2, state: current?.state ?? 'active', preferences: prefs, notices: current?.notices ?? {},
        retiredAnnouncementPods: { ...current?.retiredAnnouncementPods, [podDigest]: true } };
    }, head);
    const matches = slot => podQuietPhase(slot) && slot.podId === podId;
    if (fenced.state === 'closed' || !fenced.retiredAnnouncementPods?.[podDigest]) return { erased: true };
    const selected = Object.entries(fenced.notices).filter(([, slot]) => matches(slot)).slice(0, limit);
    for (const [id, slot] of selected) {
      await this.#change(rowPath(key, id, slot), () => terminal(), raw => {
        if (!isDeepStrictEqual(raw, terminal())) throw corrupt();
        return terminal();
      });
    }
    const after = await this.#change(headPath(key), raw => {
      const current = head(raw);
      if (current?.state === 'closed') return current;
      if (!current?.retiredAnnouncementPods?.[podDigest]) throw corrupt();
      const notices = { ...current.notices };
      for (const [id] of selected) delete notices[id];
      return { ...current, notices };
    }, head);
    return { erased: !Object.values(after.notices ?? {}).some(matches) };
  }
  async eraseAccount(accountId, input = {}) {
    const key = recipient(accountId);
    if (!plain(input) || Reflect.ownKeys(input).some(field => field !== 'limit')) throw invalid();
    const { limit = 20 } = input;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw invalid();
    const closing = await this.#change(headPath(key), raw => {
      const current = head(raw);
      return current === null || current.state === 'closed' ? terminal() : { ...current, state: 'closing' };
    }, head);
    if (closing.state === 'closed') return { erased: true };
    const selected = Object.entries(closing.notices).slice(0, limit);
    for (const [id, registered] of selected) {
      if (registered.workId) {
        await io(() => closeReplyWork(this.store, registered.workId, this));
        await io(() => cancelSourceBinding(this.store, deliveryRoute(Object.fromEntries(['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'].map(name => [name, registered[name]]))), key));
      }
      // Use the exact append/mark leaf as the fence, even when no row was written
      // or its payload is corrupt. Unknown ACKs leave discovery for the next call.
      await this.#change(rowPath(key, id, registered), () => terminal(), raw => {
        if (!isDeepStrictEqual(raw, terminal())) throw corrupt();
        return terminal();
      });
    }
    const saved = await this.#change(headPath(key), raw => {
      const current = head(raw);
      if (!current || current.state === 'active') throw corrupt();
      if (current.state === 'closed') return current;
      const notices = { ...current.notices };
      for (const [id, registered] of selected) {
        if (Object.hasOwn(notices, id) && !isDeepStrictEqual(notices[id], registered)) throw corrupt();
        delete notices[id];
      }
      return Object.keys(notices).length ? { ...current, notices } : terminal();
    }, head);
    return { erased: saved.state === 'closed' };
  }
}
