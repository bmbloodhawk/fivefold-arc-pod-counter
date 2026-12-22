import { canReadPodRoot } from './pod-history-policy.js';
import { isDeepStrictEqual } from 'node:util';
import { meetupAnnouncementPreference } from './community-inbox-store.js';
import { advanceMeetupAnnouncementPod, advanceMeetupAnnouncementScan, meetupAnnouncementPods,
  meetupAnnouncementRecipients, readMeetupAnnouncementScan } from './community-meetup-announcement-index.js';

const unavailable = new Set(['ACCOUNT_TARGET_CHANGED', 'IDENTITY_CLOSED', 'COMPETITION_ACCESS', 'COMPETITION_NOT_FOUND',
  'POD_DELETED', 'GROUP_REGISTRY_CLOSED', 'GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_ERASED', 'INBOX_CLOSED']);
const audienceBatch = 8;
const planBatch = 16;
const podBatch = 4;

// The outbox and its audience checkpoint live on the canonical published meetup.
// These private indexes only route work to that source and existing accounts.
export class CommunityMeetupAnnouncementDelivery {
  #running = new Map();
  #sweep = null;
  constructor({ registry, inbox, accountHistory, competitions, invitationBlocks } = {}) {
    this.invitationBlocks = invitationBlocks;
    this.registry = registry;
    this.inbox = inbox;
    this.accounts = accountHistory;
    this.competitions = competitions;
  }
  enroll(accountId, podId) {
    return this.registry.enrollMeetupAnnouncementRecipient(accountId, podId);
  }
  confirm(accountId, podId, epoch) {
    return this.registry.confirmMeetupAnnouncementRecipient(accountId, podId, epoch);
  }
  isConfirmed(accountId, podId, epoch) {
    return this.registry.meetupAnnouncementPreferenceConfirmed(accountId, podId, epoch);
  }
  async #member(accountId, podId, planId) {
    if (await this.accounts.isAccountAvailable(accountId) !== true) return null;
    try {
      const identity = await this.competitions.identity(accountId);
      const scope = await this.competitions.readScope('pod', podId);
      const member = this.competitions.member(scope, identity), revision = member.membershipRevision ?? 0;
      if (member.kind !== 'member' || member.status !== 'active' || !Number.isSafeInteger(revision) || revision < 0
        || await this.competitions.identity(accountId) !== identity || await this.accounts.isAccountAvailable(accountId) !== true) return null;
      if (!await canReadPodRoot(this.registry, member, podId, planId)) return null;
      return { identity, id: member.id, revision };
    } catch (error) {
      if (unavailable.has(error?.code)) return null;
      throw error;
    }
  }
  async #read(podId, planId) {
    try { return await this.registry.readMeetupAnnouncement(podId, planId); }
    catch (error) {
      if (unavailable.has(error?.code)) return null;
      throw error;
    }
  }
  async #deliver(podId, planId) {
    const saved = await this.#read(podId, planId);
    if (!saved || saved.work.complete) return true;
    const { publishedAt, after = null } = saved.work;
    const input = { kind: 'pod-meetup-announcement', podId, planId, attention: 'quiet' };
    const page = await meetupAnnouncementRecipients(this.registry.store, podId, after, audienceBatch);
    for (const { accountId, requestEpoch, confirmedAt } of page.accounts) {
      if (accountId === saved.scope.ownerId) continue;
      try {
        const member = await this.#member(accountId, podId, planId);
        const current = saved.status === 'scheduled' && member && confirmedAt < publishedAt
          ? meetupAnnouncementPreference(await this.inbox.preferences(accountId), podId, member.id, member.revision, publishedAt) : null;
        const preference = current?.announcementEpoch === requestEpoch ? current : null;
        await this.inbox.deliverMeetupAnnouncement(accountId, input, publishedAt, member, preference, async () => {
          if (!preference || !isDeepStrictEqual(member, await this.#member(accountId, podId, planId))) return false;
          const current = await this.#read(podId, planId);
          return current?.status === 'scheduled' && current.scope.ownerId === saved.scope.ownerId
            && current.placement.key === saved.placement.key && current.work.publishedAt === publishedAt
            && isDeepStrictEqual(member, await this.#member(accountId, podId, planId))
            && !await this.invitationBlocks.between(accountId, saved.scope.ownerId);
        });
      } catch (error) {
        // A closed account or one at its inbox limit does not block the Pod.
        if (!unavailable.has(error?.code) && error?.code !== 'INBOX_LIMIT') throw error;
      }
    }
    try { await this.registry.advanceMeetupAnnouncement(saved, page.nextCursor); }
    catch (error) { if (!unavailable.has(error?.code)) throw error; }
    return page.nextCursor === null;
  }
  deliver(podId, planId) {
    const key = podId + '/' + planId;
    if (!this.#running.has(key)) {
      this.#running.set(key, this.#deliver(podId, planId).finally(() => this.#running.delete(key)));
    }
    return this.#running.get(key);
  }
  sweep() {
    if (!this.#sweep) this.#sweep = this.#scan().finally(() => { this.#sweep = null; });
    return this.#sweep;
  }
  async #scan() {
    const store = this.registry.store, cursor = await readMeetupAnnouncementScan(store);
    const page = await meetupAnnouncementPods(store, cursor, podBatch);
    await Promise.allSettled(page.items.map(async ({ key: podId, value }) => {
      const after = value.after ?? null;
      const plans = await this.registry.pageMeetupAnnouncements(podId, after, planBatch);
      for (const planId of plans.planIds) {
        try { await this.deliver(podId, planId); }
        catch { /* The canonical cursor leaves unfinished work for the next scan cycle. */ }
      }
      if (plans.nextCursor !== after) await advanceMeetupAnnouncementPod(store, podId, after, plans.nextCursor);
    }));
    if (page.nextCursor !== cursor) await advanceMeetupAnnouncementScan(store, cursor, page.nextCursor);
  }
}
