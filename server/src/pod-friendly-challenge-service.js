import { captureGroupText } from './pod-group-store.js';
import {
  captureFriendlyChallengeIdentity, friendlyChallengeId, friendlyIdFor, friendlyMissing, friendlyPlanId, friendlyPlanRevision,
  friendlyPodId, friendlyReply, friendlyReplies, friendlyRequestId,
} from './pod-friendly-challenge-values.js';
import { challengeMemberId } from './pod-scoped-challenge-values.js';
import { competitionError } from './competition-values.js';

const invalid = () => competitionError('Invalid group request.', 400, 'GROUP_CONTENT_INPUT');
const receipt = (accountId, podId, id, data) => ({ targetAccountId: accountId, data: { podId, id, ...data } });
const exact = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

export class PodFriendlyChallenges {
  constructor({ access, registry, invitationBlocks, challengeDelivery }) {
    this.access = access;
    this.registry = registry;
    this.invitationBlocks = invitationBlocks;
    this.challengeDelivery = challengeDelivery;
  }

  async #use(operation) {
    try { return await operation(); }
    catch (error) {
      if (error?.code === 'GROUP_REGISTRY_CLOSED') throw friendlyMissing();
      throw error;
    }
  }

  async #authorize(subject, target, point) {
    if (point.recipient.podId !== point.podId) throw friendlyMissing();
    const admitted = await this.access.authorizeFriendly(subject, target, {
      podId: point.podId, planId: point.planId, planRevision: point.planRevision, witness: point.witness,
      recipientMemberId: point.recipient.memberId, senderMemberId: point.sender.memberId,
    }, this.invitationBlocks);
    if (admitted.sender.subjectKey !== point.sender.subjectKey || admitted.recipient.subjectKey !== point.recipient.subjectKey) throw friendlyMissing();
    return admitted;
  }

  async create(subject, target, input) {
    if (!exact(input, ['podId', 'planId', 'planRevision', 'memberId', 'requestId'])) throw invalid();
    const { podId, planId, planRevision, memberId, requestId } = input;
    if (!friendlyPodId(podId) || !friendlyPlanId(planId) || !friendlyPlanRevision(planRevision)
      || !challengeMemberId(memberId) || !friendlyRequestId(requestId)) throw invalid();
    return this.#use(async () => {
      const admitted = await this.access.authorizeFriendly(subject, target, { podId, planId, planRevision, recipientMemberId: memberId }, this.invitationBlocks);
      const id = friendlyIdFor(podId, admitted.sender, requestId);
      const point = await this.registry.createFriendlyChallenge(captureFriendlyChallengeIdentity({
        podId, id, planId, planRevision, witness: admitted.witness, sender: admitted.sender, recipient: admitted.recipient, requestId,
      }), this.challengeDelivery && (source => this.challengeDelivery.prepare(source, admitted)));
      const current = await this.#authorize(subject, target, point);
      await this.registry.confirmFriendlyChallengeState(point);
      if (point.friendlyUpdate) void this.challengeDelivery?.resume(id).catch(() => { /* Durable recovery owns this attempt. */ });
      return receipt(current.accountId, podId, id, { planId, planRevision });
    });
  }

  async pending(subject, target, input) {
    if (!exact(input, ['podId', 'limit', 'cursor']) || !friendlyPodId(input.podId)
      || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 8
      || input.cursor !== null && (typeof input.cursor !== 'string' || input.cursor.length > 768)) throw invalid();
    return this.#use(async () => {
      const { podId, limit, cursor } = input;
      const { accountId, witness } = await this.access.requireFriendlyMember(subject, target, podId);
      const page = await this.registry.listFriendlyChallengeReferences(accountId, podId, { limit, cursor });
      const items = await Promise.all(page.items.map(async reference => {
        try {
          const point = await this.registry.inspectFriendlyChallenge(podId, reference.challengeId);
          if (point.state !== 'open') return null;
          const current = await this.#authorize(subject, target, point);
          if (current.role !== reference.role) throw friendlyMissing();
          await this.registry.confirmFriendlyChallengeState(point);
          const { title, startsAt } = current.plan.content;
          return { id: point.id, role: current.role,
            memberId: (current.role === 'sender' ? current.recipient : current.sender).memberId, title, startsAt };
        } catch (error) {
          if (['GROUP_CONTENT_UNAVAILABLE', 'GROUP_REGISTRY_CLOSED'].includes(error?.code)) return null;
          throw error;
        }
      }));
      await this.access.requireFriendlyMember(subject, target, podId, witness);
      return { targetAccountId: accountId, data: { podId, items: items.filter(Boolean), nextCursor: page.nextCursor } };
    });
  }

  async authorizeUpdate(subject, target, { podId, id }) {
    return this.#use(async () => {
      const point = await this.registry.readFriendlyChallengeUpdate(podId, id);
      if (!point?.friendlyUpdate) throw friendlyMissing();
      const current = await this.#authorize(subject, target, point);
      if (current.role !== 'recipient') throw friendlyMissing();
      await this.registry.confirmFriendlyChallengeState(point);
      return current.accountId;
    });
  }

  async authorizeLive(subject, target, input) {
    if (!exact(input, ['podId', 'id']) || !friendlyPodId(input.podId) || !friendlyChallengeId(input.id)) throw invalid();
    return this.#use(async () => {
      const { podId, id } = input;
      const point = await this.registry.inspectFriendlyChallenge(podId, id);
      if (point.state !== 'open') throw friendlyMissing();
      const version = await this.registry.confirmFriendlyChallengeStreamVersion(point);
      await this.#authorize(subject, target, point);
      await this.registry.confirmFriendlyChallengeState(point);
      return { planId: point.planId, version };
    });
  }

  async open(subject, target, input) {
    if (!exact(input, ['podId', 'id']) || !friendlyPodId(input.podId) || !friendlyChallengeId(input.id)) throw invalid();
    const { podId, id } = input;
    return this.#use(async () => {
      const admission = await this.registry.inspectFriendlyChallenge(podId, id);
      if (admission.state !== 'open') throw friendlyMissing();
      await this.#authorize(subject, target, admission);
      const point = await this.registry.readFriendlyChallenge(podId, id);
      if (point.state !== 'open') throw friendlyMissing();
      const current = await this.#authorize(subject, target, point);
      await this.registry.confirmFriendlyChallengeState(point);
      return receipt(current.accountId, podId, id, {
        role: current.role, plan: current.plan, replies: friendlyReplies(point, current.role),
      });
    });
  }

  async #change(subject, target, input, operation) {
    if (!exact(input, ['podId', 'id', 'requestId', ...(operation === 'reply' ? ['text'] : [])])
      || !friendlyPodId(input.podId) || !friendlyChallengeId(input.id) || !friendlyRequestId(input.requestId)) throw invalid();
    const { podId, id, requestId } = input;
    const text = operation === 'reply' ? captureGroupText(input.text) : undefined;
    return this.#use(async () => {
      const point = await this.registry.inspectFriendlyChallenge(podId, id);
      if (operation === 'reply' && point.state !== 'open') throw friendlyMissing();
      const admission = await this.#authorize(subject, target, point);
      const saved = await this.registry.changeFriendlyChallenge(point, { operation, role: admission.role, requestId, text });
      const current = await this.#authorize(subject, target, saved);
      await this.registry.confirmFriendlyChallengeState(saved);
      return receipt(current.accountId, podId, id,
        operation === 'decline' ? { declined: true } : { reply: friendlyReply(saved, current.role, requestId) });
    });
  }

  addReply(subject, target, input) { return this.#change(subject, target, input, 'reply'); }
  decline(subject, target, input) { return this.#change(subject, target, input, 'decline'); }
}
