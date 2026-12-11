import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { inboxNoticeId, mentionPreference } from './community-inbox-store.js';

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

export async function erasePostMention(inbox, podId, postId, recipientKey) {
  if (!digest(recipientKey)) throw failure('GROUP_CONTENT_STORAGE');
  await inbox.eraseMention(recipientKey, inboxNoticeId(recipientKey, input(podId, postId)));
}

export class CommunityMentionDelivery {
  constructor({ accountHistory, competitions, registry, inbox }) {
    this.accounts = accountHistory; this.competitions = competitions; this.registry = registry; this.inbox = inbox;
  }
  enroll(accountId, podId, memberId) { return this.registry.enrollMentionRecipient(accountId, podId, memberId); }
  async #member(podId, accountId, memberKey) {
    try {
      if (await this.accounts.isAccountAvailable(accountId) !== true) return null;
      const identity = await this.competitions.identity(accountId);
      const scope = await this.competitions.observeScope('pod', podId);
      const member = this.competitions.member(scope, identity);
      if (member.kind !== 'member' || member.status !== 'active' || mentionMemberKey(member.id) !== memberKey
        || await this.competitions.identity(accountId) !== identity || await this.accounts.isAccountAvailable(accountId) !== true) return null;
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
    const witness = member && accountId !== senderId ? mentionPreference(await this.inbox.preferences(accountId), podId, member.id, member.revision) : null;
    return capturePostMention({ memberKey, ...(witness ? { eligible: { recipientKey: accountKey(accountId), membershipRevision: member.revision, witness } } : {}) });
  }
  async deliver(scope) {
    try {
      const saved = await this.registry.readPostMention(scope);
      if (!saved?.mention?.eligible) return;
      const { mention: marker, postId, createdAt } = saved, { podId } = scope;
      const { recipientKey, membershipRevision, witness } = marker.eligible;
      const enrolled = await this.registry.readMentionRecipient(podId, marker.memberKey), accountId = enrolled?.accountId;
      if (!accountId || accountKey(accountId) !== recipientKey || accountId === scope.ownerId) return;
      const member = await this.#member(podId, accountId, marker.memberKey);
      if (member?.revision !== membershipRevision) return;
      await this.inbox.deliverMention(accountId, input(podId, postId), createdAt, member, witness, async () => {
        const current = await this.registry.readPostMention(scope);
        return isDeepStrictEqual(current, saved) && isDeepStrictEqual(member, await this.#member(podId, accountId, marker.memberKey));
      });
    } catch (cause) {
      if (!unavailable.has(cause?.code)) throw cause;
    }
  }
}
