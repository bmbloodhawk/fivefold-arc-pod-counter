import { canReadPodRoot } from './pod-history-policy.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { inboxNoticeId, mentionPreference } from './community-inbox-store.js';
import { deliveryChange } from './community-reply-state.js';

export const mentionMemberId = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,100}$/.test(value);
const accountKey = value => createHash('sha256').update(value).digest('hex');
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const epoch = value => Number.isSafeInteger(value) && value >= 0;
const exact = (value, keys) => value && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => Object.getOwnPropertyDescriptor(value, key)?.enumerable && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
const failure = code => Object.assign(new Error('The mention source is unavailable.'), { code });
const unavailable = new Set(['COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'COMPETITION_NOT_FOUND', 'POD_DELETED',
  'GROUP_REGISTRY_CLOSED', 'GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_ERASED', 'INBOX_CLOSED', 'INBOX_LIMIT']);
const input = (podId, postId) => ({ kind: 'pod-mention', podId, postId, attention: 'quiet' });
const workRoot = 'community-mention-work-v1';
const jobPath = postId => `${workRoot}/jobs/${postId}.json`;
const postKey = value => typeof value === 'string' && /^post_[a-f0-9]{64}$/.test(value);
const podKey = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const workClosed = Object.freeze({ state: 'closed' });
const storage = () => failure('INBOX_STORAGE');
const batchSize = 16;

function job(raw) {
  if (raw === null || isDeepStrictEqual(raw, workClosed)) return raw;
  if (!exact(raw, ['podId']) || !podKey(raw.podId)) throw storage();
  return { podId: raw.podId };
}
function scanCursor(raw) {
  if (raw === null) return null;
  if (!exact(raw, ['after']) || !postKey(raw.after)) throw storage();
  return raw.after;
}
function assertJob(raw, expected) {
  const saved = job(raw);
  if (saved && saved.state !== 'closed' && !isDeepStrictEqual(saved, expected)) throw storage();
  return saved;
}
function closeWork(store, postId, expected) {
  return deliveryChange(store, jobPath(postId), raw => {
    assertJob(raw, expected);
    return workClosed;
  }, job);
}

// Reserve the one exact locator from the already sealed marker, before the
// source can publish. No audience, content, or account ID is copied here.
export async function registerPostMentionWork(store, podId, postId) {
  if (!podKey(podId) || !postKey(postId)) throw storage();
  const expected = { podId };
  await deliveryChange(store, jobPath(postId), raw => assertJob(raw, expected) ?? expected, job);
}

// This marker is sealed with the post. Only the enrolled membership key and
// frozen preference witness can retry; the public post contains neither.
export function capturePostMention(value) {
  const eligiblePresent = Object.hasOwn(value ?? {}, 'eligible');
  if (!exact(value, ['memberKey', ...(eligiblePresent ? ['eligible'] : [])]) || !digest(value.memberKey)) throw failure('GROUP_CONTENT_INPUT');
  const { memberKey, eligible } = value;
  if (!eligiblePresent) return { memberKey };
  if (!exact(eligible, ['recipientKey', 'membershipRevision', 'witness']) || !digest(eligible.recipientKey)
    || !epoch(eligible.membershipRevision) || !exact(eligible.witness, ['globalEpoch', 'podEpoch', 'mentionEpoch'])
    || !Object.values(eligible.witness).every(epoch)) throw failure('GROUP_CONTENT_INPUT');
  const { globalEpoch, podEpoch, mentionEpoch } = eligible.witness;
  return { memberKey, eligible: { recipientKey: eligible.recipientKey, membershipRevision: eligible.membershipRevision,
    witness: { globalEpoch, podEpoch, mentionEpoch } } };
}

export const mentionMemberKey = memberId => {
  if (!mentionMemberId(memberId)) throw failure('GROUP_CONTENT_INPUT');
  return accountKey(memberId);
};
export const mentionEnrollmentPath = (podId, memberKey) => `community-mentions-v1/${podId}/${memberKey}.json`;
export function readMentionEnrollment(raw) {
  if (raw === null || exact(raw, ['state']) && raw.state === 'closed') return null;
  if (!exact(raw, ['accountId']) || typeof raw.accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(raw.accountId))
    throw failure('GROUP_REGISTRY_STORAGE');
  return { accountId: raw.accountId };
}

export async function erasePostMention(store, inbox, podId, postId, recipientKey) {
  if (!podKey(podId) || !postKey(postId) || !digest(recipientKey)) throw failure('GROUP_CONTENT_STORAGE');
  await inbox.eraseMention(recipientKey, inboxNoticeId(recipientKey, input(podId, postId)));
  await closeWork(store, postId, { podId });
}

export class CommunityMentionDelivery {
  #work;
  constructor({ accountHistory, competitions, registry, inbox, invitationBlocks }) {
    this.blocks = invitationBlocks;
    this.accounts = accountHistory; this.competitions = competitions; this.registry = registry; this.store = registry.store; this.inbox = inbox;
  }
  enroll(accountId, podId, memberId) { return this.registry.enrollMentionRecipient(accountId, podId, memberId); }
  async #member(podId, accountId, memberKey, postId) {
    try {
      if (await this.accounts.isAccountAvailable(accountId) !== true) return null;
      const identity = await this.competitions.identity(accountId);
      const scope = await this.competitions.observeScope('pod', podId);
      const member = this.competitions.member(scope, identity);
      if (member.kind !== 'member' || member.status !== 'active' || mentionMemberKey(member.id) !== memberKey
        || await this.competitions.identity(accountId) !== identity || await this.accounts.isAccountAvailable(accountId) !== true) return null;
      if (postId && !await canReadPodRoot(this.registry, member, podId, postId)) return null;
      return { id: member.id, revision: member.membershipRevision ?? 0 };
    } catch (cause) {
      if (unavailable.has(cause?.code)) return null;
      throw cause;
    }
  }
  async prepare(podId, senderId, memberId) {
    const memberKey = mentionMemberKey(memberId), sender = await this.competitions.identity(senderId);
    const scope = await this.competitions.observeScope('pod', podId), selected = scope.members[memberId];
    if (selected?.kind !== 'member' || selected.status !== 'active' || selected.identityId === sender) throw failure('COMPETITION_ACCESS');
    const enrolled = await this.registry.readMentionRecipient(podId, memberKey);
    const accountId = enrolled?.accountId, member = accountId && await this.#member(podId, accountId, memberKey);
    const witness = member && accountId !== senderId && !await this.blocks.between(senderId, accountId)
      ? mentionPreference(await this.inbox.preferences(accountId), podId, member.id, member.revision) : null;
    return capturePostMention({ memberKey, ...(witness ? { eligible: { recipientKey: accountKey(accountId), membershipRevision: member.revision, witness } } : {}) });
  }
  async #read(podId, postId) {
    try { return await this.registry.readPostMention(podId, postId); }
    catch (cause) { if (unavailable.has(cause?.code)) return null; throw cause; }
  }
  async resume(postId) {
    if (!postKey(postId)) throw storage();
    const loc = job(await this.store.read(jobPath(postId)));
    if (!loc || loc.state === 'closed') return;
    const { podId } = loc;
    const saved = await this.#read(podId, postId);
    if (saved?.pending) return;
    const notice = input(podId, postId);
    const eligible = saved?.mention?.eligible;
    try {
      if (eligible && saved.revision === 1) {
        const { mention: marker, createdAt, scope } = saved;
        const { recipientKey, membershipRevision, witness } = eligible;
        const enrolled = await this.registry.readMentionRecipient(podId, marker.memberKey), accountId = enrolled?.accountId;
        if (accountId && accountKey(accountId) === recipientKey && accountId !== scope.ownerId) {
          const member = await this.#member(podId, accountId, marker.memberKey, postId);
          if (member?.revision === membershipRevision) {
            await this.inbox.deliverMention(accountId, notice, createdAt, member, witness, async watchSource => {
              watchSource?.(scope.ownerId, member.id, this.competitions.store);
              const current = await this.#read(podId, postId);
              return isDeepStrictEqual(current, saved) && isDeepStrictEqual(member, await this.#member(podId, accountId, marker.memberKey, postId))
                && !await this.blocks.between(scope.ownerId, accountId);
            });
          }
        }
      }
    } catch (cause) {
      if (!unavailable.has(cause?.code)) throw cause;
    }
    if (eligible) await this.inbox.cancelMention(eligible.recipientKey, inboxNoticeId(eligible.recipientKey, notice));
    await closeWork(this.store, postId, loc);
  }
  sweep() {
    this.#work ??= this.#page().finally(() => { this.#work = undefined; });
    return this.#work;
  }
  async #page() {
    const path = workRoot + '/scan.json', after = scanCursor(await this.store.read(path));
    const page = await this.store.page(workRoot + '/jobs.json', { limit: batchSize, cursor: after, direction: 'asc' });
    if (!Array.isArray(page?.items) || page.items.length > batchSize) throw storage();
    let previous = after;
    for (const { key, value } of page.items) {
      if (!postKey(key) || previous !== null && key <= previous) throw storage();
      previous = key;
      try {
        if (job(value)?.podId) await this.resume(key);
      } catch { /* A failed point must not stop the rest of this page. */ }
    }
    if (page.nextCursor !== null && (page.items.length !== batchSize || page.nextCursor !== previous)) throw storage();
    if (page.nextCursor === after) return;
    await deliveryChange(this.store, path, raw => scanCursor(raw) !== after ? raw
      : page.nextCursor === null ? null : { after: page.nextCursor }, scanCursor);
  }
}
