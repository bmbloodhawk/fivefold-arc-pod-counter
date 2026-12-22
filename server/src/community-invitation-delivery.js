import { canReadPodRoot } from './pod-history-policy.js';
import { isDeepStrictEqual } from 'node:util';
import { inboxNoticeId, invitationPreference } from './community-inbox-store.js';
import { deliveryChange, deliveryHash } from './community-reply-state.js';
import { closedInvitationUpdate } from './pod-plan-participation.js';

const base = 'community-invitation-work-v1';
const pathFor = id => base + '/jobs/' + id + '.json';
const idPattern = /^inv_[a-f0-9]{64}$/;
const closed = Object.freeze({ state: 'closed' });
const unavailable = () => Object.assign(new Error('That invitation is unavailable.'), { code: 'INBOX_NOTICE_UNAVAILABLE', status: 404 });
const storage = () => Object.assign(new Error('Invitation Updates are unavailable.'), { code: 'INBOX_STORAGE', status: 503 });
const denied = cause => ['GROUP_CONTENT_UNAVAILABLE', 'GROUP_CONTENT_ERASED', 'GROUP_REGISTRY_CLOSED', 'COMPETITION_ACCESS',
  'IDENTITY_CLOSED', 'COMPETITION_NOT_FOUND', 'POD_DELETED', 'INBOX_CLOSED'].includes(cause?.code);
const keyFor = id => 'p_' + deliveryHash(JSON.stringify(id));
const epoch = value => Number.isSafeInteger(value) && value >= 0;
const time = value => epoch(value) && value <= 8_640_000_000_000_000;
const locator = ({ podId, planId, planRevision, id }) => ({ kind: 'pod-invitation', podId, planId, planRevision, invitationId: id, attention: 'quiet' });

function capturedJob(input, id) {
  if (input === null || isDeepStrictEqual(input, closed)) return input;
  const { state, podId, planId, planRevision, memberKey, sentVersion, hostEpoch, memberEpoch, attemptKey, recipientKey, createdAt, witness } = input;
  if (Reflect.ownKeys(input).length !== 12 || state !== 'pending' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)
    || !/^plan_[a-f0-9]{64}$/.test(planId) || !Number.isInteger(planRevision) || planRevision < 1 || planRevision > 128
    || !/^p_[a-f0-9]{64}$/.test(memberKey) || !/^[a-f0-9]{64}$/.test(recipientKey) || !/^[a-f0-9]{64}$/.test(attemptKey) || !time(createdAt)
    || ![sentVersion, hostEpoch, memberEpoch].every(epoch) || sentVersion < 1 || !witness
    || Object.keys(witness).length !== 3 || ![witness.globalEpoch, witness.podEpoch, witness.invitationEpoch].every(epoch)
    || id !== workId({ podId, planId, planRevision, memberKey, sentVersion, hostEpoch, memberEpoch, attemptKey, witness })) throw storage();
  return { state, podId, planId, planRevision, memberKey, sentVersion, hostEpoch, memberEpoch, attemptKey, recipientKey, createdAt, witness };
}
const workId = ({ podId, planId, planRevision, memberKey, sentVersion, hostEpoch, memberEpoch, attemptKey, witness }) =>
  'inv_' + deliveryHash(JSON.stringify({ podId, planId, planRevision, memberKey, sentVersion, hostEpoch, memberEpoch, attemptKey,
    globalEpoch: witness.globalEpoch, podEpoch: witness.podEpoch, invitationEpoch: witness.invitationEpoch }));

// The outbox stores locators and consent epochs, with no meetup content or raw
// account IDs. Only the canonical available-to-invited transition can bind work.
export class CommunityInvitationDelivery {
  #sweep;
  constructor({ registry, inbox, accountHistory, competitions, invitationBlocks, now = Date.now }) {
    this.registry = registry; this.store = registry.store; this.inbox = inbox;
    this.accounts = accountHistory; this.competitions = competitions; this.now = now;
    this.invitationBlocks = invitationBlocks;
  }
  async prepare(input, recipientAccountId, authorize) {
    const { podId, planId, planRevision, memberId, expectedVersion, hostEpoch, memberEpoch, requestId } = input;
    if (await this.accounts.isAccountAvailable(recipientAccountId) !== true) return undefined;
    let prefs;
    try { prefs = await this.inbox.preferences(recipientAccountId); }
    catch (cause) { if (denied(cause)) return undefined; throw storage(); }
    const witness = invitationPreference(prefs, podId, memberId, memberEpoch);
    if (!witness) return undefined;
    if (authorize) await authorize(recipientAccountId);
    // Several attempts can prepare against the same available slot. The source
    // CAS binds only its winner. Consent epochs also distinguish a retry of an
    // uncommitted request after a preference change.
    const route = { podId, planId, planRevision, memberKey: keyFor(memberId), sentVersion: expectedVersion + 1,
      hostEpoch, memberEpoch, attemptKey: deliveryHash(requestId), witness };
    const id = workId(route), recipientKey = deliveryHash(recipientAccountId), createdAt = this.now();
    const saved = await deliveryChange(this.store, pathFor(id), raw => raw ?? {
      state: 'pending', ...route, recipientKey, createdAt,
    }, value => capturedJob(value, id));
    if (saved.state === 'closed') return closedInvitationUpdate;
    if (saved.recipientKey !== recipientKey || !isDeepStrictEqual(saved.witness, witness)) return undefined;
    return { id, sentVersion: saved.sentVersion, createdAt: saved.createdAt };
  }
  async #source(route) {
    try { return await this.registry.inspectPlanInvitation(route); }
    catch (cause) { if (denied(cause)) return null; throw cause; }
  }
  async #authorized({ podId, planId }, source, recipientAccountId) {
    const { slot, found } = source, organizer = found.scope.ownerId;
    try {
      if (recipientAccountId === organizer || await this.accounts.isAccountAvailable(organizer) !== true
        || await this.accounts.isAccountAvailable(recipientAccountId) !== true) return false;
      const hostIdentity = await this.competitions.identity(organizer), recipientIdentity = await this.competitions.identity(recipientAccountId);
      const scope = await this.competitions.readScope('pod', podId);
      if (await this.competitions.identity(organizer) !== hostIdentity || await this.competitions.identity(recipientAccountId) !== recipientIdentity) return false;
      const host = this.competitions.member(scope, hostIdentity), member = this.competitions.member(scope, recipientIdentity);
      if (hostIdentity === recipientIdentity || host.kind !== 'member' || host.status !== 'active' || (host.membershipRevision ?? 0) !== slot.hostEpoch
        || member.kind !== 'member' || member.status !== 'active' || member.id !== slot.memberId || (member.membershipRevision ?? 0) !== slot.memberEpoch) return null;
      if (!await canReadPodRoot(this.registry, member, podId, planId)) return null;
      return { scope, host, member };
    } catch (cause) { if (denied(cause)) return false; throw cause; }
  }
  async prepareOpen(recipientAccountId, notice, includeAuthor = false) {
    const { podId, planId, planRevision, invitationId } = notice;
    let member;
    try {
      const identity = await this.competitions.identity(recipientAccountId), scope = await this.competitions.readScope('pod', podId);
      member = this.competitions.member(scope, identity);
    } catch (cause) { if (denied(cause)) throw unavailable(); throw cause; }
    const route = { podId, planId, planRevision, memberKey: keyFor(member.id) };
    const source = await this.#source(route);
    if (source?.slot?.inviteUpdate?.id !== invitationId || source.recipientAccountId !== recipientAccountId) throw unavailable();
    const membership = await this.#authorized(route, source, recipientAccountId);
    if (!membership) throw unavailable();
    let author;
    if (includeAuthor) {
      const { scope, host } = membership;
      const directory = await this.competitions.participantDirectory(scope, null, [host.id]);
      author = { label: this.competitions.name(directory, scope.id, host) };
    }
    return { route, source, invitationId, author };
  }
  async finalizeOpen(recipientAccountId, { route, source, invitationId, author }) {
    if (!await this.#authorized(route, source, recipientAccountId)) throw unavailable();
    const current = await this.#source(route);
    if (current?.slot?.inviteUpdate?.id !== invitationId || current.recipientAccountId !== recipientAccountId
      || !isDeepStrictEqual(current.slot, source.slot)) throw unavailable();
    // The meetup and the live Pod roster have separate storage roots. Matching
    // membership epochs on both sides of this source read bound the receipt to
    // an active host and recipient during the canonical lookup.
    const membership = await this.#authorized(route, current, recipientAccountId);
    if (!membership) throw unavailable();
    // Observe the same scheduled revision and exact send marker again after
    // the live-authorization waits. The metadata check is the last source read.
    const organizer = current.found.scope.ownerId;
    const finish = this.invitationBlocks.watchBetween(recipientAccountId, organizer);
    let invalidated;
    try {
      if (await this.invitationBlocks.between(recipientAccountId, organizer)) throw unavailable();
      if (await this.registry.confirmPlanInvitation(current) !== true) throw storage();
    } catch (cause) {
      if (denied(cause) || cause?.code === 'GROUP_CONTENT_CONFLICT') throw unavailable();
      throw cause;
    } finally { invalidated = finish(); }
    if (invalidated) throw unavailable();
    return { ...current, author, member: membership.member };
  }
  async #awaitingCommit(job, source) {
    const slot = source?.slot;
    if (slot?.state !== 'available' || slot.version !== job.sentVersion - 1 || slot.memberEpoch !== job.memberEpoch || slot.hostEpoch !== job.hostEpoch) return false;
    const owner = source.recipientAccountId;
    if (deliveryHash(owner) !== job.recipientKey) throw storage();
    if (!await this.#authorized(job, source, owner)) return false;
    if (await this.invitationBlocks.between(owner, source.found.scope.ownerId)) return false;
    try {
      const prefs = await this.inbox.preferences(owner);
      return isDeepStrictEqual(invitationPreference(prefs, job.podId, slot.memberId, slot.memberEpoch), job.witness);
    } catch (cause) { if (denied(cause)) return false; throw cause; }
  }
  async resume(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw storage();
    const job = capturedJob(await this.store.read(pathFor(id)), id);
    if (!job || job.state === 'closed') return;
    const source = await this.#source(job), slot = source?.slot;
    const update = locator({ ...job, id }), noticeId = inboxNoticeId(job.recipientKey, update);
    if (slot?.inviteUpdate?.id !== id) {
      // Wait while the exact transition, membership and consent can still win.
      if (await this.#awaitingCommit(job, source)) return;
      await this.inbox.cancelInvitation(job.recipientKey, noticeId);
    } else {
      const owner = source.recipientAccountId;
      if (deliveryHash(owner) !== job.recipientKey || slot.inviteUpdate.sentVersion !== job.sentVersion || slot.inviteUpdate.createdAt !== job.createdAt) throw storage();
      const observe = async watchSource => {
        watchSource?.(source.found.scope.ownerId, slot.memberId, this.competitions.store);
        try {
          const prepared = await this.prepareOpen(owner, update);
          await this.finalizeOpen(owner, prepared);
          // Keep earlier invitations readable, but stop new inbox and device delivery.
          return !await this.invitationBlocks.between(owner, source.found.scope.ownerId);
        }
        catch (cause) { if (denied(cause) || cause?.code === 'INBOX_NOTICE_UNAVAILABLE') return false; throw cause; }
      };
      if (await observe()) await this.inbox.deliverInvitation(owner, update, job.createdAt, { id: slot.memberId, revision: slot.memberEpoch }, job.witness, observe);
      else await this.inbox.cancelInvitation(job.recipientKey, noticeId);
    }
    await deliveryChange(this.store, pathFor(id), () => closed, value => capturedJob(value, id));
  }
  sweep() {
    if (this.#sweep) return this.#sweep;
    this.#sweep = this.#page().finally(() => { this.#sweep = null; });
    return this.#sweep;
  }
  async #page() {
    const path = base + '/scan.json';
    const point = value => {
      if (value === null) return null;
      if (Object.keys(value).length !== 1 || value.after !== null && !idPattern.test(value.after)) throw storage();
      return value.after;
    };
    const after = point(await this.store.read(path));
    const page = await this.store.page(base + '/jobs.json', { limit: 20, cursor: after, direction: 'asc' });
    if (!Array.isArray(page?.items) || page.items.length > 20) throw storage();
    let previous = after;
    for (const { key, value } of page.items) {
      if (!idPattern.test(key) || previous !== null && key <= previous) throw storage();
      previous = key;
      if (capturedJob(value, key)?.state !== 'closed') {
        try { await this.resume(key); } catch { /* Keep this obligation for the next bounded pass. */ }
      }
    }
    if (page.nextCursor !== null && (page.items.length !== 20 || page.nextCursor !== previous)) throw storage();
    if (page.nextCursor === after) return;
    await deliveryChange(this.store, path, current => point(current) === after ? { after: page.nextCursor } : current, point);
  }
}
