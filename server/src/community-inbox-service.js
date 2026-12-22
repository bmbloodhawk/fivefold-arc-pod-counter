import { forwardPodAudience, podLiveSeat } from './pod-live-audience.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { CommunityInboxOwnedExportService } from './community-inbox-owned-export-service.js';
import { publicInboxPreferences, captureInboxPreferenceChange } from './community-inbox-store.js';

import { memberGroupRow } from './pod-group-service.js';

const error = (code, status, message) => Object.assign(new Error(message), { code, status });
const invalid = () => error('INBOX_SERVICE_INPUT', 400, 'Invalid updates request.');
const unavailable = () => error('INBOX_SERVICE_UNAVAILABLE', 503, 'Updates are unavailable. Try again later.');
function captureNotice(input) {
  if (input === null || typeof input !== 'object'
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw invalid();
  const keys = Reflect.ownKeys(input), field = Object.getOwnPropertyDescriptor(input, 'noticeId');
  if (keys.length !== 1 || keys[0] !== 'noticeId' || !field?.enumerable || !Object.hasOwn(field, 'value')
    || typeof field.value !== 'string' || !/^notice_[a-f0-9]{64}$/.test(field.value)) throw invalid();
  return field.value;
}
function sourceFailure(cause) {
  let code;
  try { code = cause?.code; } catch { /* Dependency errors are not public data. */ }
  const statuses = { INBOX_INPUT: 400, INBOX_CLOSED: 409, INBOX_STORAGE: 503, INBOX_LIMIT: 409 };
  if (typeof code !== 'string' || !Object.hasOwn(statuses, code)) return unavailable();
  const status = statuses[code];
  return error(code, status, status === 400 ? 'Invalid updates request.'
    : status === 409 ? 'Updates data is closed or unavailable.' : 'Updates are unavailable. Try again later.');
}

// Caller verifies provider identity and supplies the existing captured account A.
// Notice metadata does not grant access to its source Pod or reply.
export class CommunityInboxService {
  #authority;
  #pages;
  #inbox;
  #groups;
  #competitions;
  #invitations;
  #announcements;
  #challengeDelivery;
  #friendlyChallenges;
  #mentions;
  constructor({ accountHistory, inbox, groups, competitions, invitationDelivery, meetupAnnouncementDelivery, challengeDelivery, friendlyChallenges, mentionDelivery } = {}) {
    this.#authority = new ExistingAccountAuthority({ accountHistory });
    this.#pages = new CommunityInboxOwnedExportService({ accountHistory, inbox });
    if (typeof inbox.markRead !== 'function') throw new TypeError('Updates require recipient mark storage.');
    this.#inbox = inbox;
    if (groups !== undefined && typeof groups?.selectedReply !== 'function') throw new TypeError('Updates require canonical reply access.');
    this.#groups = groups;
    this.#competitions = competitions;
    this.#invitations = invitationDelivery;
    this.#announcements = meetupAnnouncementDelivery;
    this.#challengeDelivery = challengeDelivery;
    this.#friendlyChallenges = friendlyChallenges;
    this.#mentions = mentionDelivery;
  }
  list(subject, target, input = {}, representation) {
    // The existing service finalizes its source proof after account authority.
    // Do not add outer account awaits after that private page is finalized.
    return this.#pages.exportPage(subject, target, input, representation);
  }
  async preferences(subject, target, input, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, includePodReplies = false } = {}) {
    const enabled = includeInvitations && Boolean(this.#invitations), announcementsEnabled = includeAnnouncements && Boolean(this.#announcements);
    const challengesEnabled = includeFriendlyChallenges && Boolean(this.#challengeDelivery && this.#friendlyChallenges);
    const mentionsEnabled = includeMentions && Boolean(this.#mentions);
    const current = new Map(), confirmedAnnouncements = new Map();
    const completed = await this.#authority.run(subject, target, { capture: false }, async owner => {
      try {
        if (enabled || announcementsEnabled || challengesEnabled || mentionsEnabled) {
          const prefs = await this.#inbox.preferences(owner);
          for (const [podId, pod] of Object.entries(prefs.pods)) {
            if (!(enabled && pod.invitations?.enabled) && !(announcementsEnabled && pod.announcements?.enabled)
              && !(challengesEnabled && pod.challenges?.enabled) && !(mentionsEnabled && pod.mentions?.enabled)) continue;
            try { current.set(podId, await this.#podAuthority(owner, podId)); }
            catch (cause) { if (cause?.code !== 'COMPETITION_ACCESS') throw cause; }
            if (announcementsEnabled && current.has(podId) && pod.announcements?.enabled
              && await this.#announcements.isConfirmed(owner, podId, pod.announcements.epoch)) {
              confirmedAnnouncements.set(podId, pod.announcements.epoch);
            }
          }
        }
        return await this.#inbox.prepareExportState(owner, { limit: 1 });
      } catch (cause) { throw sourceFailure(cause); }
    });
    try {
      const saved = await this.#inbox.finalizeExportState(completed.accountId, completed.data);
      const preferences = publicInboxPreferences(saved.preferences, enabled, (podId, invitation) => {
        const member = current.get(podId);
        return member?.id === invitation.memberId && member.revision === invitation.membershipRevision
          && (!Object.hasOwn(invitation, 'changedAt') || confirmedAnnouncements.get(podId) === invitation.epoch);
      }, announcementsEnabled, challengesEnabled, mentionsEnabled, includePodReplies);
      return { targetAccountId: completed.accountId, data: { preferences, ...(enabled ? { privateInvitationsAvailable: true } : {}),
        ...(announcementsEnabled ? { meetupAnnouncementsAvailable: true } : {}),
        ...(challengesEnabled ? { friendlyChallengesAvailable: true } : {}), ...(mentionsEnabled ? { mentionsAvailable: true } : {}),
        ...(includePodReplies ? { podRepliesAvailable: true } : {}) } };
    } catch (cause) { throw sourceFailure(cause); }
  }
  async setPreferences(subject, target, input, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, includePodReplies = false } = {}) {
    let patch; try { patch = captureInboxPreferenceChange(input); } catch { throw invalid(); }
    const announcement = Object.hasOwn(patch, 'meetupAnnouncements'), challenge = Object.hasOwn(patch, 'friendlyChallenges');
    if (Object.hasOwn(patch, 'privateInvitations') && (!includeInvitations || !this.#invitations)
      || announcement && (!includeAnnouncements || !this.#announcements)
      || challenge && (!includeFriendlyChallenges || !this.#challengeDelivery)
      || Object.hasOwn(patch, 'mentions') && (!includeMentions || !this.#mentions)
      || patch.podId && Object.hasOwn(patch, 'ownPostReplies') && !includePodReplies) throw invalid();
    let owner, witness, failure, failed = false;
    try {
      await this.#authority.run(subject, target, { capture: false }, async current => {
        owner = current; if (patch.podId) witness = await this.#podAuthority(current, patch.podId);
        let sourceError, sourceFailed = false;
        try {
          if (announcement) await this.#announcements.enroll(current, patch.podId);
          if (challenge) await this.#challengeDelivery.enroll(current, patch.podId);
          if (patch.mentions === true) await this.#mentions.enroll(current, patch.podId, witness.id);
          const saved = await this.#inbox.setPreferences(current, patch, witness);
          if (announcement && patch.meetupAnnouncements) await this.#announcements.confirm(current, patch.podId, saved.pods[patch.podId].announcements.epoch);
        } catch (cause) { sourceError = sourceFailure(cause); sourceFailed = true; }
        if (patch.podId) await this.#podAuthority(current, patch.podId, witness);
        if (sourceFailed) throw sourceError;
      });
    } catch (cause) { failure = cause; failed = true; }
    // Canonical account observations also await. Confirm the same membership
    // afterwards; an observed account retirement still wins a later Pod error.
    if (owner && patch.podId) {
      try { await this.#podAuthority(owner, patch.podId, witness); }
      catch (cause) { if (!failed || !failure?.code?.startsWith('ACCOUNT_')) { failure = cause; failed = true; } }
    }
    if (failed) throw failure;
  }
  async #podAuthority(owner, podId, expected) {
    const denied = () => error('COMPETITION_ACCESS', 403, 'You do not have access to this Pod.');
    try {
      const identity = await this.#competitions.identity(owner), scope = await this.#competitions.readScope('pod', podId);
      if (await this.#competitions.identity(owner) !== identity) throw denied();
      const member = this.#competitions.member(scope, identity), revision = member.membershipRevision ?? 0;
      if (!Number.isSafeInteger(revision) || revision < 0) throw unavailable();
      if (member.kind !== 'member' || member.status !== 'active') throw denied();
      const witness = { identity, id: member.id, revision };
      if (expected && Object.keys(witness).some(key => witness[key] !== expected[key])) throw denied();
      return witness;
    } catch (cause) {
      let code; try { code = cause?.code; } catch { /* Foreign errors are not response data. */ }
      if (['COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'COMPETITION_NOT_FOUND', 'POD_DELETED'].includes(code)) throw denied();
      throw unavailable();
    }
  }
  async markRead(subject, target, input, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false } = {}) {
    const id = captureNotice(input);
    await this.#authority.run(subject, target, { capture: false }, async owner => {
      try { await this.#inbox.markRead(owner, id, { includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions }); }
      catch (cause) { throw sourceFailure(cause); }
    });
    // A confirmed mark or missing owned item has the same no-content ACK.
    // It says nothing about current notice existence after these observations.
  }
  async markAllRead(subject, target, input = {}, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false } = {}) {
    if (input === null || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) || Reflect.ownKeys(input).length) throw invalid();
    await this.#authority.run(subject, target, { capture: false }, async owner => {
      try { await this.#inbox.markAllRead(owner, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions); } catch (cause) { throw sourceFailure(cause); }
    });
  }
  async openNotice(subject, target, input, { includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false } = {}) {
    const id = captureNotice(input);
    if (!this.#groups) throw unavailable();
    const completed = await this.#authority.run(subject, target, { capture: false }, async owner => {
      try {
        // Use only the row confirmed by the final recipient check. A notice
        // withdrawn during the read must not supply a stale target.
        return await this.#inbox.markRead(owner, id, {
          includeInvitations: includeInvitations && Boolean(this.#invitations), includeAnnouncements,
          includeFriendlyChallenges: includeFriendlyChallenges && Boolean(this.#friendlyChallenges), includeMentions,
        });
      } catch (cause) { throw sourceFailure(cause); }
    });
    if (completed.data === null) throw error('INBOX_NOTICE_UNAVAILABLE', 404, 'That reply is unavailable.');
    const { kind, podId, postId, replyId, planId, planRevision, invitationId, challengeId } = completed.data;
    if (kind === 'pod-mention') {
      const saved = await this.#groups.liveEntry(subject, completed.accountId, { podId, id: postId, kind: 'post', surface: 'discussions' });
      if (saved.data.entry.removed) throw error('INBOX_NOTICE_UNAVAILABLE', 404, 'That post is unavailable.');
      return forwardPodAudience(saved, { targetAccountId: saved.targetAccountId, data: { kind, podId, postId, entry: saved.data.entry } });
    }
    if (kind === 'pod-friendly-challenge') {
      const targetAccountId = await this.#friendlyChallenges.authorizeUpdate(subject, completed.accountId, { podId, id: challengeId });
      return { targetAccountId, data: { kind, podId, challengeId } };
    }
    if (kind === 'pod-meetup-announcement') {
      const saved = await this.#groups.liveEntry(subject, completed.accountId, { podId, id: planId, kind: 'meetup', surface: 'discussions' });
      if (saved.data.entry.content?.status !== 'scheduled') throw error('INBOX_NOTICE_UNAVAILABLE', 404, 'That meetup is unavailable.');
      return forwardPodAudience(saved, { targetAccountId: saved.targetAccountId, data: { kind, podId, planId, entry: saved.data.entry } });
    }
    if (kind === 'pod-invitation') {
      const selected = await this.#authority.run(subject, completed.accountId, { capture: false },
        owner => this.#invitations.prepareOpen(owner, completed.data, true));
      // Account authority finishes before the final membership and source proof.
      const { found, slot, author, member } = await this.#invitations.finalizeOpen(selected.accountId, selected.data);
      const entry = memberGroupRow({ ...found.entry, author }, completed.accountId, false);
      const receipt = { targetAccountId: completed.accountId, data: { kind, podId, planId, planRevision, invitationId, entry,
        participation: { memberId: slot.memberId, state: slot.state, version: slot.version } } };
      this.#groups.liveAudience?.capture(receipt, completed.accountId, podId,
        podLiveSeat(completed.accountId, podId, member), [found.scope.ownerId]);
      return receipt;
    }
    // A notice supplies a locator only. Source authority finalizes the private
    // window last; do not wrap its result in another account/source await.
    return this.#groups.selectedReply(subject, completed.accountId, { podId, parentId: postId, replyId });
  }
}
