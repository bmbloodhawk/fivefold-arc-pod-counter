import { createHash } from 'node:crypto';
import { captureCommunityInboxPreferences } from '../../client/account-export-contract.mjs';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { CommunityInboxStore, publicInboxPreferences, captureInboxStateOptions, inboxNoticeId } from './community-inbox-store.js';

const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fields = (value, required, optional = []) => plain(value)
  && required.every(key => Object.hasOwn(value, key)) && Reflect.ownKeys(value).every(key => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return [...required, ...optional].includes(key) && field?.enumerable && Object.hasOwn(field, 'value');
  });
const targetId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const error = (code, status, message) => Object.assign(new Error(message), { code, status });
const invalid = () => error('INBOX_EXPORT_INPUT', 400, 'Invalid owned inbox export request.');
const unavailable = () => error('INBOX_EXPORT_UNAVAILABLE', 503, 'Owned inbox export is unavailable. Try again later.');
const clientUpdate = () => error('ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED', 406, 'This export requires an updated client.');
const badReceipt = () => new TypeError('Invalid owned inbox export receipt.');
const order = item => `i_${String(item.createdAt).padStart(16, '0')}_${item.id}`;
function options(input) {
  if (!fields(input, [], ['limit', 'cursor'])) throw invalid();
  const limit = Object.hasOwn(input, 'limit') ? input.limit : 20;
  const cursor = Object.hasOwn(input, 'cursor') ? input.cursor : null;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20
    || cursor !== null && (typeof cursor !== 'string' || cursor.length > 512)) throw invalid();
  return { limit, cursor };
}
function position(target, cursor) {
  if (cursor === null) return null;
  if (typeof cursor !== 'string' || cursor.length > 512 || !/^ci1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  let value;
  try { value = JSON.parse(Buffer.from(cursor.slice(4), 'base64url').toString('utf8')); } catch { throw invalid(); }
  if (!fields(value, ['recipientKey', 'direction', 'after']) || value.recipientKey !== digest(target) || value.direction !== 'desc'
    || typeof value.after !== 'string' || !/^i_\d{16}_notice_[a-f0-9]{64}$/.test(value.after)
    || !time(Number(value.after.slice(2, 18))) || cursor !== 'ci1.' + Buffer.from(JSON.stringify({
      recipientKey: value.recipientKey, direction: value.direction, after: value.after,
    })).toString('base64url')) throw invalid();
  return value.after;
}
export function captureInboxExportRequest(input) {
  if (!fields(input, ['targetAccountId'], ['limit', 'cursor'])) throw invalid();
  const { targetAccountId, ...page } = input;
  if (!targetId(targetAccountId)) throw invalid();
  const captured = options(page); position(targetAccountId, captured.cursor);
  return { targetAccountId, ...captured };
}
const metadataFields = ['id', 'kind', 'podId', 'postId', 'replyId', 'createdAt', 'attention', 'read'];
function metadata(value, target, internal = false, includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false) {
  if (Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-mention') {
    if (!includeMentions || !fields(value, ['id', 'kind', 'podId', 'postId', 'createdAt', 'attention', 'read',
      ...(internal ? ['schemaVersion', 'state'] : [])]) || internal && (value.schemaVersion !== 1 || value.state !== 'active')
      || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
      || typeof value.postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(value.postId)
      || value.attention !== 'quiet' || !time(value.createdAt) || typeof value.read !== 'boolean' || value.id !== inboxNoticeId(digest(target), value)) throw badReceipt();
    const { schemaVersion, state, ...safe } = value;
    return safe;
  }
  if (Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-friendly-challenge') {
    if (!includeFriendlyChallenges || !fields(value, ['id', 'kind', 'podId', 'challengeId', 'createdAt', 'attention', 'read',
      ...(internal ? ['schemaVersion', 'state'] : [])]) || internal && (value.schemaVersion !== 1 || value.state !== 'active')
      || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
      || typeof value.challengeId !== 'string' || !/^challenge_[a-f0-9]{64}$/.test(value.challengeId)
      || value.attention !== 'quiet' || !time(value.createdAt) || typeof value.read !== 'boolean' || value.id !== inboxNoticeId(digest(target), value)) throw badReceipt();
    const { schemaVersion, state, ...safe } = value;
    return safe;
  }
  if (Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-meetup-announcement') {
    if (!includeAnnouncements || !fields(value, ['id', 'kind', 'podId', 'planId', 'createdAt', 'attention', 'read',
      ...(internal ? ['schemaVersion', 'state'] : [])]) || internal && (value.schemaVersion !== 1 || value.state !== 'active')
      || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
      || typeof value.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(value.planId)
      || value.attention !== 'quiet' || !time(value.createdAt) || typeof value.read !== 'boolean' || value.id !== inboxNoticeId(digest(target), value)) throw badReceipt();
    const { schemaVersion, state, ...safe } = value;
    return safe;
  }
  const invitation = Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-invitation';
  if (invitation) {
    if (!includeInvitations || !fields(value, ['id', 'kind', 'podId', 'planId', 'planRevision', 'invitationId', 'createdAt', 'attention', 'read',
      ...(internal ? ['schemaVersion', 'state'] : [])]) || internal && (value.schemaVersion !== 1 || value.state !== 'active')
      || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
      || typeof value.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(value.planId)
      || !Number.isInteger(value.planRevision) || value.planRevision < 1 || value.planRevision > 128
      || typeof value.invitationId !== 'string' || !/^inv_[a-f0-9]{64}$/.test(value.invitationId)
      || value.attention !== 'quiet' || !time(value.createdAt) || typeof value.read !== 'boolean' || value.id !== inboxNoticeId(digest(target), value)) throw badReceipt();
    const { schemaVersion, state, ...safe } = value;
    return safe;
  }
  if (!fields(value, [...metadataFields, ...(internal ? ['schemaVersion', 'state'] : [])])
    || internal && (value.schemaVersion !== 1 || value.state !== 'active')) throw badReceipt();
  const { id, kind, podId, postId, replyId, createdAt, attention, read } = value;
  if (typeof id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(id) || kind !== 'pod-reply'
    || typeof podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)
    || typeof postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(postId)
    || typeof replyId !== 'string' || !/^comment_[a-f0-9]{64}$/.test(replyId)
    || !time(createdAt) || !['quiet', 'normal'].includes(attention) || typeof read !== 'boolean'
    || id !== 'notice_' + digest(JSON.stringify({ recipientKey: digest(target), kind, podId, postId, replyId }))) throw badReceipt();
  return { id, kind, podId, postId, replyId, createdAt, attention, read };
}
function indexedItems(value, limit, project) {
  if (!Array.isArray(value)) throw badReceipt();
  const length = value.length;
  if (length > limit) throw badReceipt();
  const items = [];
  for (let index = 0; index < length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw badReceipt();
    items.push(project(field.value));
  }
  return items;
}
export function validateInboxExportReceipt(value, target, page, includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false) {
  if (!targetId(target) || !fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !fields(value.data, ['items', 'nextCursor'])) throw badReceipt();
  const start = position(target, page.cursor); let previous = start; const ids = new Set();
  const items = indexedItems(value.data.items, page.limit, item => {
    const saved = metadata(item, target, false, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions), key = order(saved);
    if (ids.has(saved.id) || previous !== null && key >= previous) throw badReceipt();
    ids.add(saved.id); previous = key; return saved;
  });
  const next = position(target, value.data.nextCursor);
  if (next !== null && (start !== null && next >= start || items.length > 0 && next > previous)) throw badReceipt();
  return { targetAccountId: target, data: { items, nextCursor: value.data.nextCursor } };
}
export function captureInboxStateRequest(input) {
  if (!fields(input, ['targetAccountId'], ['limit', 'cursor']) || !targetId(input.targetAccountId)) throw invalid();
  const { targetAccountId, ...page } = input, saved = captureInboxStateOptions(targetAccountId, page);
  return { targetAccountId, limit: saved.limit, cursor: saved.cursor };
}
export function validateInboxStateReceipt(value, target, page = {}, includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, includePodReplies = false) {
  const options = captureInboxStateOptions(target, page);
  if (!targetId(target) || !fields(value, ['targetAccountId', 'data']) || value.targetAccountId !== target
    || !fields(value.data, ['preferences', 'deliveryOperations', 'nextCursor'])
    || !fields(value.data.preferences, ['mode', 'ownPostReplies', 'globalEpoch', 'replyEpoch', 'pods'])) throw badReceipt();
  let previous = options.after; const operations = indexedItems(value.data.deliveryOperations, options.limit, operation => {
    if (!fields(operation, ['id', 'kind', 'podId', 'postId', 'replyId', 'createdAt', 'attention', 'state', 'preferenceEpochs'])
      || !['pending', 'visible', 'cancelled'].includes(operation.state) || operation.attention !== 'quiet'
      || !fields(operation.preferenceEpochs, ['global', 'ownPostReplies', 'pod']) || !Object.values(operation.preferenceEpochs).every(epoch => Number.isSafeInteger(epoch) && epoch >= 0)) throw badReceipt();
    const item = metadata(Object.fromEntries([...metadataFields.filter(name => name !== 'read').map(name => [name, operation[name]]), ['read', false]]), target);
    if (previous !== null && item.id <= previous) throw badReceipt(); previous = item.id;
    const { read, ...base } = item; return { ...base, state: operation.state, preferenceEpochs: { ...operation.preferenceEpochs } };
  });
  const next = captureInboxStateOptions(target, { limit: options.limit, cursor: value.data.nextCursor });
  if (next.after !== null && (operations.length !== options.limit || next.after !== previous)) throw badReceipt();
  return { targetAccountId: target, data: { preferences: captureCommunityInboxPreferences(value.data.preferences, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions, includePodReplies), deliveryOperations: operations, nextCursor: value.data.nextCursor } };
}
function sourceFailure(cause) {
  let code;
  try { code = cause?.code; } catch { /* Dependency errors are not public data. */ }
  if (code === 'INBOX_EXPORT_REPRESENTATION') return clientUpdate();
  const statuses = { INBOX_INPUT: 400, INBOX_CLOSED: 409, INBOX_STORAGE: 503 };
  if (typeof code !== 'string' || !Object.hasOwn(statuses, code)) return unavailable();
  const status = statuses[code];
  return error(code, status, status === 400 ? 'Invalid owned inbox export request.'
    : status === 409 ? 'Owned inbox data is closed or unavailable.' : 'Owned inbox export is unavailable. Try again later.');
}

// Caller verifies bearer subject and supplies an existing frozen target. A proof
// is source-owned control metadata, never an account or Pod permission grant.
export class CommunityInboxOwnedExportService {
  #authority;
  #inbox;
  constructor({ accountHistory, inbox } = {}) {
    this.#authority = new ExistingAccountAuthority({ accountHistory });
    if (!(inbox instanceof CommunityInboxStore)
      || ['prepareExportPage', 'finalizeExportPage'].some(method => typeof inbox[method] !== 'function')) {
      throw new TypeError('Owned inbox export requires prepared recipient storage.');
    }
    this.#inbox = inbox;
  }
  async requireCurrentRepresentation(subject, target, { includeFriendlyChallenges = false, includeMentions = false } = {}) {
    const observed = await this.#authority.run(subject, target, { capture: false }, async owner => {
      try { return !includeFriendlyChallenges && await this.#inbox.hasFriendlyChallengeExportData(owner)
        || !includeMentions && await this.#inbox.hasMentionExportData(owner); }
      catch (cause) { throw sourceFailure(cause); }
    });
    if (observed.data) throw clientUpdate();
  }
  async exportPage(subject, target, input = {}, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, requireComplete = false } = {}) {
    const page = Object.freeze(options(input));
    if (targetId(target)) position(target, page.cursor);
    let proof, failure, failed = false;
    const completed = await this.#authority.run(subject, target, { capture: false }, async owner => {
      // Keep pre-proof argument/dependency failures source-owned while the helper
      // makes its final account observations. Valid source outcomes use a proof.
      try { proof = await this.#inbox.prepareExportPage(owner, { ...page }); }
      catch (cause) { failed = true; failure = sourceFailure(cause); }
    });
    if (failed) throw failure;
    try {
      const saved = await this.#inbox.finalizeExportPage(completed.accountId, proof, {
        rejectChallengeData: requireComplete && !includeFriendlyChallenges, rejectMentionData: requireComplete && !includeMentions });
      if (!fields(saved, ['items', 'nextCursor'])) throw badReceipt();
      return validateInboxExportReceipt({ targetAccountId: completed.accountId,
        data: { items: indexedItems(saved.items, page.limit, item => {
          if (!includeInvitations && item.kind === 'pod-invitation' || !includeAnnouncements && item.kind === 'pod-meetup-announcement'
            || !includeFriendlyChallenges && item.kind === 'pod-friendly-challenge' || !includeMentions && item.kind === 'pod-mention') return null;
          return metadata(item, completed.accountId, true, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions);
        }).filter(Boolean), nextCursor: saved.nextCursor } }, completed.accountId, page, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions);
    } catch (cause) { throw sourceFailure(cause); }
  }
  async exportStatePage(subject, target, input = {}, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, includePodReplies = false, requireComplete = false } = {}) {
    const saved = captureInboxStateOptions(target, input), page = Object.freeze({ limit: saved.limit, cursor: saved.cursor }); let proof, failure, failed = false;
    const completed = await this.#authority.run(subject, target, { capture: false }, async owner => {
      try { proof = await this.#inbox.prepareExportState(owner, { ...page }); }
      catch (cause) { failed = true; failure = sourceFailure(cause); }
    });
    if (failed) throw failure;
    try {
      const state = await this.#inbox.finalizeExportState(completed.accountId, proof, {
        rejectChallengeData: requireComplete && !includeFriendlyChallenges, rejectMentionData: requireComplete && !includeMentions,
        rejectPodReplyData: requireComplete && !includePodReplies });
      const preferences = publicInboxPreferences(state.preferences, includeInvitations, undefined, includeAnnouncements, includeFriendlyChallenges, includeMentions, includePodReplies);
      return validateInboxStateReceipt({ targetAccountId: completed.accountId, data: { ...state, preferences } }, completed.accountId, page,
        includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions, includePodReplies);
    } catch (cause) { throw sourceFailure(cause); }
  }
}
