import { canReadPodRoot } from './pod-history-policy.js';
import { isDeepStrictEqual } from 'node:util';
import { allowsPodReply, podReplyEpoch } from './community-inbox-store.js';
import { groupIdForScope } from './pod-group-store.js';
import { deliveryHash, deliveryRoute, deliveryChange, deliveryFailure, replyWorkId, replyWorkPath, workRecord, closeReplyWork } from './community-reply-state.js';

const fields = ['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'];
const routeOf = value => deliveryRoute(Object.fromEntries(fields.map(key => [key, value[key]])));
const definitive = error => ['GROUP_REGISTRY_CLOSED', 'GROUP_CONTENT_ERASED', 'GROUP_CONTENT_UNAVAILABLE', 'COMPETITION_ACCESS', 'IDENTITY_CLOSED', 'COMPETITION_NOT_FOUND', 'POD_DELETED', 'INBOX_CLOSED'].includes(error?.code);
const aborted = () => Object.assign(new Error('This unpublished reply expired. Submit it again as a new reply.'), { code: 'GROUP_CONTENT_ABORTED', status: 409 });
const noticeFor = job => 'notice_' + deliveryHash(JSON.stringify({ recipientKey: job.recipientKey, kind: 'pod-reply', podId: job.podId, postId: job.postId, replyId: job.replyId }));
const epoch = member => { const value = member.membershipRevision ?? 0; if (!Number.isSafeInteger(value) || value < 0) throw deliveryFailure(); return value; };
const scanAfter = value => {
  if (value === null) return null;
  if (typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== 1) throw deliveryFailure();
  const field = Object.getOwnPropertyDescriptor(value, 'after');
  if (!field?.enumerable || !Object.hasOwn(field, 'value') || field.value !== null && (typeof field.value !== 'string' || !/^reply_[a-f0-9]{64}$/.test(field.value))) throw deliveryFailure();
  return field.value;
};

// Only canonical source creation and the bounded worker call this driver. Reads
// never repair delivery. Jobs contain routes, not content or account identities.
export class CommunityReplyDelivery {
  #inline = new Map();
  constructor({ registry, inbox, accountHistory, competitions, invitationBlocks, now = Date.now, acceptNew = true } = {}) {
    this.blocks = invitationBlocks;
    if (typeof this.blocks?.between !== 'function' || !registry?.store || typeof inbox?.reserveDelivery !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function'
      || typeof competitions?.identity !== 'function') throw new TypeError('Reply delivery requires the canonical private owners.');
    this.registry = registry; this.store = registry.store; this.inbox = inbox; this.accounts = accountHistory; this.competitions = competitions; this.now = now;
    this.acceptNew = acceptNew;
  }
  async #source(route) {
    try {
      const source = await this.registry.inspectReplyDelivery(route.podId, route.replyId, route.postId);
      if (!source) return null;
      if (source.placement.key !== route.replyKey) throw deliveryFailure();
      return source;
    } catch (error) { if (definitive(error)) return null; throw error; }
  }
  async #recipient(route, senderId, { expectedKey, admission, resolvedParent } = {}) {
    try {
      const parent = resolvedParent ?? await this.registry.resolvePublished(route.podId, route.postId);
      if (!parent) return null;
      if (parent.scope.kind !== 'post' || parent.entry.kind !== 'post' || parent.placement.key !== route.parentKey
        || parent.scope.ownerId !== parent.entry.ownerId) throw deliveryFailure();
      const accountId = parent.scope.ownerId, recipientKey = deliveryHash(accountId);
      if (expectedKey && recipientKey !== expectedKey) throw deliveryFailure();
      if (await this.accounts.isAccountAvailable(accountId) !== true) return null;
      const identityId = await this.competitions.identity(accountId), scope = await this.competitions.readScope('pod', route.podId);
      if (await this.competitions.identity(accountId) !== identityId) return null;
      const member = this.competitions.member(scope, identityId), revision = epoch(member);
      if (member.kind !== 'member' || member.status !== 'active') return null;
      if (admission && (identityId !== admission.recipientIdentityId || member.id !== admission.recipientMemberId || revision !== admission.recipientMembershipRevision)) return null;
      if (await this.accounts.isAccountAvailable(accountId) !== true) return null;
      if (!await canReadPodRoot(this.registry, member, route.podId, route.postId)) return null;
      if (await this.blocks.between(senderId, accountId)) return null;
      return { accountId, recipientKey, identityId, memberId: member.id, revision };
    } catch (error) { if (definitive(error)) return null; throw error; }
  }
  async #observe(job, slot, watchSource) {
    const source = await this.#source(job);
    if (!source || source.state !== 'published' || source.decision?.decision !== 'owed'
      || source.decision.workId !== job.workId || source.decision.recipientKey !== job.recipientKey
      || source.decision.reservationDigest !== job.reservationDigest || source.decision.noticeId !== noticeFor(job)) return null;
    watchSource?.(source.scope.ownerId, slot.admission.recipientMemberId, this.competitions.store);
    if (await this.accounts.isAccountAvailable(source.scope.ownerId) !== true) return null;
    return this.#recipient(job, source.scope.ownerId, { expectedKey: job.recipientKey, admission: slot.admission });
  }
  async #close(job, source) { await closeReplyWork(this.store, job.workId, this.inbox, source?.decision ?? undefined); }
  async #job(route, expiresAt) {
    return deliveryChange(this.store, replyWorkPath(route.workId), raw => {
      const current = workRecord(raw);
      if (current) {
        if (current.state !== 'closed' && (JSON.stringify(routeOf(current)) !== JSON.stringify(route) || current.expiresAt !== expiresAt)) throw deliveryFailure();
        return current;
      }
      return { schemaVersion: 1, state: 'preparing', ...route, expiresAt, recipientKey: null, reservationDigest: null };
    }, workRecord);
  }
  async #prepare(scope, source) {
    let parent;
    try { parent = await this.registry.resolvePublished(scope.podId, scope.parentId); }
    catch (error) { if (!definitive(error)) throw error; return undefined; }
    if (!parent || parent.scope.ownerId === scope.ownerId) return undefined;
    const route = deliveryRoute({ workId: replyWorkId({ podId: scope.podId, replyId: source.placement.id }), podId: scope.podId,
      postId: scope.parentId, replyId: source.placement.id, replyKey: source.placement.key, parentKey: parent.placement.key });
    // No await since resolving this parent. Recovery and delivery always read it afresh.
    const recipient = await this.#recipient(route, scope.ownerId, { resolvedParent: parent });
    if (!recipient) return undefined;
    const prefs = await this.inbox.preferences(recipient.accountId);
    const pod = prefs.pods[scope.podId];
    if (prefs.mode !== 'quiet' || !prefs.ownPostReplies || pod?.muted || !allowsPodReply(pod, Number(route.replyKey.slice(2, 18)))) return undefined;
    source = await this.registry.prepareReplyDelivery(scope, this.now() + 300000);
    if (source.state === 'published' || source.decision?.decision !== 'preparing') return undefined;
    return this.#reserve(route, source, recipient, prefs);
  }
  async #reserve(route, source, recipient, prefs) {
    const job = await this.#job(route, source.decision.expiresAt);
    if (job.state !== 'preparing' || this.now() >= job.expiresAt) {
      await this.registry.cancelReplyDelivery(source.scope, route.workId, true); await this.#close({ ...route, ...job }, source); throw aborted();
    }
    if (!recipient) recipient = await this.#recipient(route, source.scope.ownerId, { expectedKey: job.recipientKey });
    if (!recipient) { await this.registry.cancelReplyDelivery(source.scope, route.workId); await this.#close(job, source); return undefined; }
    prefs ??= await this.inbox.preferences(recipient.accountId);
    const pod = prefs.pods[route.podId];
    // An interrupted job may be bound before an inbox slot exists. If a
    // concurrent replay already published, its normal resume owns delivery.
    if (!allowsPodReply(pod, Number(route.replyKey.slice(2, 18)))) {
      if (await this.registry.cancelReplyDelivery(source.scope, route.workId)) await this.#close(job, source);
      return undefined;
    }
    const reservation = await this.inbox.reserveDelivery(recipient.accountId, { ...route, admission: {
      globalEpoch: prefs.globalEpoch, replyEpoch: prefs.replyEpoch, podEpoch: podReplyEpoch(pod),
      recipientIdentityId: recipient.identityId, recipientMemberId: recipient.memberId, recipientMembershipRevision: recipient.revision,
    } }, async binding => {
      await deliveryChange(this.store, replyWorkPath(route.workId), raw => {
        const current = workRecord(raw);
        if (!current || current.state !== 'preparing' || current.recipientKey && (current.recipientKey !== binding.recipientKey || current.reservationDigest !== binding.reservationDigest)) throw deliveryFailure();
        return { ...current, recipientKey: binding.recipientKey, reservationDigest: binding.reservationDigest };
      }, workRecord);
    });
    if (!reservation.accepted) { await this.registry.cancelReplyDelivery(source.scope, route.workId); await this.#close(job, source); return undefined; }
    return { v: 1, decision: 'owed', workId: route.workId, noticeId: reservation.id, recipientKey: reservation.recipientKey, reservationDigest: reservation.reservationDigest };
  }
  async publish(scope, revision) {
    try { return await this.#publish(scope, revision); }
    catch (error) {
      if (scope.kind !== 'comment' || !scope.parentId.startsWith('post_')) throw error;
      const source = await this.registry.inspectReplyDelivery(scope.podId, groupIdForScope(scope), scope.parentId);
      if (source?.state !== 'published') throw error;
      return this.registry.readPublished(scope);
    }
  }
  async #publish(scope, revision) {
    if (scope.kind !== 'comment' || !scope.parentId.startsWith('post_')) return this.registry.publish(scope, revision);
    let source = await this.registry.inspectReplyDelivery(scope.podId, groupIdForScope(scope), scope.parentId), owed;
    if (!source) throw deliveryFailure();
    if (source.state === 'published') {
      if (source.decision?.decision === 'owed') void this.#deliver(source.decision);
      return this.registry.readPublished(scope);
    }
    if (source.decision?.decision === 'aborted') throw aborted();
    if (source.decision?.decision === 'preparing') {
      const existing = workRecord(await this.store.read(replyWorkPath(source.decision.workId)));
      if (existing && existing.state !== 'closed') owed = await this.#reserve(routeOf(existing), source);
      else if (!this.acceptNew) {
        // A source marker by itself has no outbox job to recover.
        await this.registry.cancelReplyDelivery(scope, source.decision.workId);
      } else {
        let parent; try { parent = await this.registry.resolvePublished(scope.podId, scope.parentId); } catch (error) { if (!definitive(error)) throw error; }
        if (!parent) { await this.registry.cancelReplyDelivery(scope, source.decision.workId); await closeReplyWork(this.store, source.decision.workId, this.inbox); }
        else owed = await this.#reserve(deliveryRoute({ workId: source.decision.workId, podId: scope.podId, postId: scope.parentId, replyId: source.placement.id,
          replyKey: source.placement.key, parentKey: parent.placement.key }), source);
      }
    } else if (!source.decision && this.acceptNew) owed = await this.#prepare(scope, source);
    let published;
    try { published = await this.registry.publish(scope, revision, owed); }
    catch (error) {
      // Another exact replay may publish and retire the job before this caller's
      // job check. Recover the canonical publication; never recreate its job.
      source = await this.registry.inspectReplyDelivery(scope.podId, groupIdForScope(scope), scope.parentId);
      if (source?.state !== 'published') throw error;
      published = await this.registry.readPublished(scope);
    }
    // The published reply now owns the durable job. Finish the sender's
    // authorization and response independently of recipient delivery.
    if (owed) void this.#deliver(owed);
    return published;
  }
  async #deliver(owed) {
    const active = this.#inline.get(owed.workId);
    if (active && active.owed.recipientKey === owed.recipientKey && active.owed.noticeId === owed.noticeId
      && active.owed.reservationDigest === owed.reservationDigest) return;
    // A different binding must re-read the job without resetting its sweep yield.
    if (!active) this.#inline.set(owed.workId, { owed, yielded: false });
    try { await this.resume(owed.workId); }
    catch { /* The bounded worker can resume interrupted delivery. */ }
    finally { if (!active) this.#inline.delete(owed.workId); }
  }
  async #complete(job) {
    let completed;
    await deliveryChange(this.store, replyWorkPath(job.workId), raw => {
      // The provider can retry after a competing cancellation or completion.
      // Only the attempt that actually closes the bound job may request an alert.
      completed = false;
      const current = workRecord(raw);
      if (current?.state === 'closing' || current?.state === 'closed') return raw;
      if (!isDeepStrictEqual(current, job)) throw deliveryFailure();
      completed = true;
      return { schemaVersion: 1, state: 'closed' };
    }, workRecord);
    return completed;
  }
  async resume(id) {
    const job = workRecord(await this.store.read(replyWorkPath(id)));
    if (!job || job.state === 'closed') return;
    const source = await this.#source(job);
    if (job.state === 'closing' || !source || ['cancelled', 'aborted'].includes(source.decision?.decision)) { await this.#close(job, source); return; }
    if (source.state !== 'published') {
      if (source.decision?.decision !== 'preparing' || source.decision.workId !== id) { await this.#close(job, source); return; }
      if (this.now() >= job.expiresAt || !await this.#recipient(job, source.scope.ownerId, { expectedKey: job.recipientKey })) {
        await this.registry.cancelReplyDelivery(source.scope, id, true);
        const after = await this.#source(job);
        if (after?.state === 'published') return this.resume(id);
        await this.#close(job, after); return;
      }
      return;
    }
    if (source.decision?.decision !== 'owed' || !job.recipientKey) { await this.#close(job, source); return; }
    const noticeId = noticeFor(job), slot = await this.inbox.deliveryStatus(job.recipientKey, noticeId, id, job.reservationDigest);
    if (!slot) { await this.#close(job, source); return; }
    // A lost visibility ACK still owes the final source/authority observation.
    // This does not reapply future-only preferences to an already visible item.
    if (slot.phase === 'visible') {
      if (!await this.#observe(job, slot)) { await this.#close(job, source); return; }
      await this.#complete(job); return;
    }
    if (!await this.#observe(job, slot)) { await this.#close(job, source); return; }
    await this.inbox.materializeDelivery(job.recipientKey, noticeId, id, job.reservationDigest);
    if (!await this.#observe(job, slot)) { await this.#close(job, source); return; }
    if (!await this.inbox.makeDeliveryVisible(job.recipientKey, noticeId, id, job.reservationDigest)) { await this.#close(job, source); return; }
    const recipient = await this.#observe(job, slot);
    if (!recipient) { await this.#close(job, source); return; }
    if (await this.#complete(job)) this.inbox.alertReply?.(recipient.accountId, noticeId, slot, watch => this.#observe(job, slot, watch));
  }
  #sweep;
  sweep() {
    if (this.#sweep) return this.#sweep;
    this.#sweep = this.#page().finally(() => { this.#sweep = null; }); return this.#sweep;
  }
  async #page() {
    const path = 'community-reply-work-v1/scan.json', raw = await this.store.read(path);
    const after = scanAfter(raw);
    const page = await this.store.page('community-reply-work-v1/jobs.json', { limit: 20, direction: 'asc', cursor: after });
    if (!page || Object.keys(page).length !== 2 || !Array.isArray(page.items) || page.items.length > 20
      || !Object.hasOwn(page, 'nextCursor')) throw deliveryFailure();
    let previous = after;
    for (const item of page.items) {
      if (!/^reply_[a-f0-9]{64}$/.test(item.key) || previous !== null && item.key <= previous) throw deliveryFailure();
      previous = item.key;
      // Yield once to the initial delivery, including overlapping publishers.
      // The next visit can recover it even if all senders are still stalled.
      try {
        const job = workRecord(item.value);
        if (job?.state === 'closed') continue;
        const active = this.#inline.get(item.key);
        if (active && !active.yielded && job?.state === 'preparing' && job.workId === item.key
          && job.recipientKey === active.owed.recipientKey && job.reservationDigest === active.owed.reservationDigest) {
          active.yielded = true;
          continue;
        }
      } catch { /* Re-read missing or malformed work below. */ }
      try { await this.resume(item.key); } catch { /* Keep the obligation, and advance past this failing key. */ }
    }
    if (page.nextCursor !== null && (page.items.length !== 20 || page.nextCursor !== previous)) throw deliveryFailure();
    const next = page.nextCursor;
    if (next === after) return { visited: page.items.length };
    // A slower replica may finish after another sweep advanced twice. Its
    // provider-retried callback must preserve that newer shared checkpoint.
    await deliveryChange(this.store, path, current => scanAfter(current) === after ? { after: next } : current, current => ({ after: scanAfter(current) }));
    return { visited: page.items.length };
  }
}
