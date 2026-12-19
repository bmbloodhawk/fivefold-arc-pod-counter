import { isDeepStrictEqual } from 'node:util';
import { friendlyChallengePreference, inboxNoticeId } from './community-inbox-store.js';
import { digest } from './competition-values.js';
import { deliveryChange } from './community-reply-state.js';
import { friendlyChallengeId, friendlyPodId } from './pod-friendly-challenge-values.js';

const root = 'community-friendly-challenge-work-v1';
const workPath = id => root + '/jobs/' + id + '.json';
const closed = Object.freeze({ state: 'closed' });
const storage = () => Object.assign(new Error('Friendly challenge Updates are unavailable.'), { code: 'INBOX_STORAGE', status: 503 });
const unavailable = error => [
  'GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_ERASED', 'GROUP_REGISTRY_CLOSED', 'INBOX_CLOSED',
  'COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'COMPETITION_NOT_FOUND', 'POD_DELETED', 'ACCOUNT_TARGET_CHANGED',
].includes(error?.code);
const source = (podId, challengeId) => ({ kind: 'pod-friendly-challenge', podId, challengeId, attention: 'quiet' });

function job(value) {
  if (value === null || isDeepStrictEqual(value, closed)) return value;
  const complete = value?.state === 'complete';
  if (!value || Object.keys(value).length !== (complete ? 3 : 2) || !friendlyPodId(value.podId)
    || typeof value.recipientKey !== 'string' || !/^[a-f0-9]{64}$/.test(value.recipientKey)) throw storage();
  return { podId: value.podId, recipientKey: value.recipientKey, ...(complete ? { state: 'complete' } : {}) };
}
export async function retireFriendlyChallengeWork(store, inbox, podId, challengeId) {
  const saved = job(await store.read(workPath(challengeId)));
  if (saved && saved.state !== 'closed') {
    if (saved.podId !== podId) throw storage();
    await inbox.eraseFriendlyChallenge(saved.recipientKey, inboxNoticeId(saved.recipientKey, source(saved.podId, challengeId)));
  }
  await deliveryChange(store, workPath(challengeId), () => closed, job);
}

export class CommunityFriendlyChallengeDelivery {
  #work;
  constructor({ registry, inbox, access, invitationBlocks, acceptNew }) {
    this.registry = registry;
    this.store = registry.store;
    this.inbox = inbox;
    this.access = access;
    this.invitationBlocks = invitationBlocks;
    this.acceptNew = acceptNew;
  }
  enroll(accountId, podId) {
    return this.registry.enrollFriendlyChallengeRecipient(accountId, podId);
  }
  async prepare(point, admission) {
    if (!this.acceptNew) return undefined;
    const { id, podId, recipient } = point;
    const owner = await this.registry.challengeContactAccount(recipient);
    if (!owner || digest(owner) !== recipient.subjectKey) return undefined;
    const prefs = await this.inbox.preferences(owner);
    const witness = friendlyChallengePreference(prefs, podId, recipient.memberId, admission.recipientRevision);
    if (!witness) return undefined;
    const proposed = { podId, recipientKey: recipient.subjectKey };
    const saved = await deliveryChange(this.store, workPath(id), raw => raw ?? proposed, job);
    if (saved.state === 'closed') return undefined;
    if (saved.podId !== proposed.podId || saved.recipientKey !== proposed.recipientKey) throw storage();
    return saved.state === 'complete' ? undefined : witness;
  }
  async #read(podId, id) {
    try { return await this.registry.readFriendlyChallengeUpdate(podId, id); }
    catch (error) { if (unavailable(error)) return null; throw error; }
  }
  async #authorize(owner, point, watchSource) {
    try {
      return await this.access.authorizeTrustedRecipient(owner, {
        podId: point.podId, planId: point.planId, planRevision: point.planRevision,
        witness: point.witness, senderMemberId: point.sender.memberId, recipientMemberId: point.recipient.memberId,
      }, this.invitationBlocks, watchSource);
    } catch (error) { if (unavailable(error)) return null; throw error; }
  }
  async resume(id) {
    if (!friendlyChallengeId(id)) throw storage();
    const loc = job(await this.store.read(workPath(id)));
    if (!loc || loc.state) return;
    const point = await this.#read(loc.podId, id);
    if (point?.state === 'reserved') return;
    try {
      if (point?.friendlyUpdate) {
        if (point.recipient.subjectKey !== loc.recipientKey) throw storage();
        const owner = await this.registry.challengeContactAccount(point.recipient);
        const bound = owner && digest(owner) === loc.recipientKey && await this.#authorize(owner, point);
        if (bound) {
          await this.inbox.deliverFriendlyChallenge(owner, source(loc.podId, id), point.createdAt,
            { id: point.recipient.memberId, revision: bound.recipientRevision }, point.friendlyUpdate, async watchSource => {
              const current = await this.#read(loc.podId, id);
              return Boolean(current?.friendlyUpdate && current.createdAt === point.createdAt
                && isDeepStrictEqual(current.friendlyUpdate, point.friendlyUpdate)
                && await this.#authorize(owner, current, watchSource));
            });
        }
      }
    } catch (error) { if (!unavailable(error) && error?.code !== 'INBOX_LIMIT') throw error; }
    await this.inbox.cancelFriendlyChallenge(loc.recipientKey, inboxNoticeId(loc.recipientKey, source(loc.podId, id)));
    // Keep the exact recipient locator until source erasure. Later cleanup
    // must be able to retire the visible notice without storing an account ID.
    await deliveryChange(this.store, workPath(id), raw => job(raw)?.state === 'closed' ? raw : { ...loc, state: 'complete' }, job);
  }
  sweep() {
    this.#work ??= this.#page().finally(() => { this.#work = undefined; });
    return this.#work;
  }
  async #page() {
    const path = root + '/scan.json';
    const cursor = value => {
      if (value === null) return null;
      // Firebase omits a null leaf when the physical cursor wraps.
      if (!value || Object.keys(value).some(key => key !== 'after') || value.after != null && !friendlyChallengeId(value.after)) throw storage();
      return value.after ?? null;
    };
    const after = cursor(await this.store.read(path));
    const page = await this.store.page(root + '/jobs.json', { limit: 16, cursor: after, direction: 'asc' });
    if (!Array.isArray(page?.items) || page.items.length > 16) throw storage();
    let previous = after;
    for (const { key, value } of page.items) {
      if (!friendlyChallengeId(key) || previous !== null && key <= previous) throw storage();
      previous = key;
      if (!job(value)?.state) {
        try { await this.resume(key); } catch { /* The bound locator remains for recovery. */ }
      }
    }
    if (page.nextCursor !== null && (page.items.length !== 16 || page.nextCursor !== previous)) throw storage();
    if (page.nextCursor === after) return;
    await deliveryChange(this.store, path, raw => cursor(raw) === after
      ? page.nextCursor === null ? null : { after: page.nextCursor } : raw, cursor);
  }
}
