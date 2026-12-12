import { randomBytes } from 'node:crypto';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { scopePath } from './competitions.js';
import { competitionError, digest } from './competition-values.js';
import { podOwnership } from './pod-ownership.js';
import { challengeGeneration, challengeMembershipEpoch, challengeRestricted } from './pod-scoped-challenge-values.js';
import { friendlyChallengeRef, friendlyIdFor, friendlyMissing, friendlyReplies, friendlyReply, playerToPodHandoffKind,
  podToPodHandoffKind, friendlyRepresentation, capturePodToPodCursor, podToPodCursorFor } from './pod-friendly-challenge-values.js';

const conflict = () => competitionError('Group access or content changed. Reopen the group before continuing.', 409, 'GROUP_CONTENT_CONFLICT');
const closedCodes = ['GROUP_REGISTRY_CLOSED', 'COMPETITION_NOT_FOUND', 'COMPETITION_ACCESS', 'POD_DELETED', 'IDENTITY_CLOSED'];
const nonce = () => randomBytes(16).toString('hex');
const revision = (state, salt = nonce()) => salt + digest([salt, state]).slice(0, 32);
const memberRevision = member => [member.membership, member.restriction, member.adminOrder, member.adminSince];
const hostWitness = member => digest([member.binding, member.membership, member.restriction]);
const originalHost = (plan, host) => !plan.attendanceHost
  || plan.attendanceHost.id === host.binding.memberId && plan.attendanceHost.epoch === host.membership;
const reply = (account, podId, fields) => ({ targetAccountId: account, data: { podId, ...fields } });
const own = (object, key) => Object.hasOwn(object ?? {}, key) ? object[key] : undefined;
const publicPlan = (id, revision, { title, startsAt, timeZone, status }) => ({ id, revision, content: { title, startsAt, timeZone, status } });

function party(member, podId, directory) {
  const subjectKey = own(directory.identities, member?.identityId)?.accountKey;
  if (!member || member.kind !== 'member' || member.status !== 'active' || member.scopedChallengeErased || !subjectKey
    || own(directory.accounts, subjectKey) !== member.identityId || own(directory.closed, subjectKey)) throw friendlyMissing();
  const membership = challengeMembershipEpoch(member);
  if (!Number.isSafeInteger(membership) || membership < 0) throw friendlyMissing();
  return { binding: { podId, memberId: member.id, identityId: member.identityId, subjectKey }, membership,
    restriction: challengeGeneration(member), restricted: challengeRestricted(member), adminOrder: member.adminOrder ?? null, adminSince: member.adminSince ?? null };
}

export class PodPlayerToPodChallenges {
  constructor({ accountHistory, competitions, registry, invitationBlocks, scopedChallengeAccess, handoffEnabled, direction }) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.accounts = accountHistory;
    this.competitions = competitions;
    this.registry = registry;
    this.blocks = invitationBlocks;
    this.access = scopedChallengeAccess;
    this.handoffEnabled = handoffEnabled;
    this.direction = direction;
  }

  #representation(podId) { return this.direction === 'pod-to-pod' ? { direction: this.direction, actingSourcePodId: podId } : {}; }
  #hostWitness(member) { return this.direction ? digest([hostWitness(member), memberRevision(member)]) : hostWitness(member); }
  #preview(context, current) {
    return this.direction ? { representation: { ...this.#representation(context.sourcePodId),
      source: { id: context.sourcePodId, name: current.sourceName },
      destination: { id: context.receivingPodId, name: current.receivingName } } } : {};
  }

  async #run(subject, target, operation, confirm) {
    try {
      const result = await this.authority.run(subject, target, {}, operation);
      if (confirm) await confirm(result.accountId, result.data);
      return result;
    }
    catch (error) { if (closedCodes.includes(error?.code)) throw friendlyMissing(); throw error; }
  }

  async #receiving(podId, directory) {
    const scope = await this.competitions.readScope('pod', podId);
    const { ownerId } = podOwnership(scope, directory);
    if (!ownerId) throw friendlyMissing();
    return { ...party(own(scope.members, ownerId), podId, directory), name: scope.name };
  }

  async #plan({ sourcePodId, planId, planRevision }) {
    const plan = await this.registry.resolvePublished(sourcePodId, planId, undefined, this.handoffEnabled);
    if (plan?.scope.kind !== 'meetup' || plan.entry.content.status !== 'scheduled' || plan.entry.revision !== planRevision
      || this.direction === 'pod-to-pod' && !plan.attendanceHost) throw friendlyMissing();
    return plan;
  }

  async #parties(context, plan) {
    const { sourcePodId, sourceMemberId, receivingPodId, planId, planRevision } = context;
    if (sourcePodId === receivingPodId) throw friendlyMissing();
    const directory = await this.competitions.directory();
    if (own(directory.deletedScopes, sourcePodId) || own(directory.deletedScopes, receivingPodId)) throw friendlyMissing();
    const path = scopePath('pod', sourcePodId).slice(0, -5);
    const [member, deleted, recipient] = await Promise.all([
      this.competitions.store.read(`${path}/members/${sourceMemberId}.json`),
      this.competitions.store.read(`${path}/deleted.json`), this.#receiving(receivingPodId, directory),
    ]);
    if (deleted || member?.id !== sourceMemberId) throw friendlyMissing();
    const sender = party(member, sourcePodId, directory);
    let sourceName;
    if (this.direction) {
      const source = await this.competitions.readScope('pod', sourcePodId);
      if (podOwnership(source, directory).ownerId !== sender.binding.memberId
        || digest(party(own(source.members, sourceMemberId), sourcePodId, directory)) !== digest(sender)) throw friendlyMissing();
      sourceName = source.name;
    }
    if (sender.binding.subjectKey === recipient.binding.subjectKey || digest(plan.scope.ownerId) !== sender.binding.subjectKey
      || !originalHost(plan, sender)) throw friendlyMissing();
    const represented = this.#representation(sourcePodId);
    const id = 'challenge_' + digest([this.direction ? 'pod-to-pod-contact' : 'player-to-pod-contact', sourcePodId, receivingPodId, planId, planRevision, sender.binding, recipient.binding]);
    const authority = digest([id, memberRevision(sender), memberRevision(recipient)]);
    return { contact: { podId: receivingPodId, sender: sender.binding, recipient: recipient.binding, id, ...represented }, authority,
      eligible: !sender.restricted && !recipient.restricted, organizer: plan.scope.ownerId, receivingName: recipient.name,
      sourceWitness: this.#hostWitness(sender), ...(this.direction ? { sourceName } : {}) };
  }

  async #observe(context, account, role) {
    const plan = await this.#plan(context), current = await this.#parties(context, plan);
    if (current.contact[role].subjectKey !== digest(account)) throw friendlyMissing();
    const grant = await this.registry.readPlayerToPodContact(current.contact);
    // The grant can be unchanged even after a receiving-owner transfer.
    // Recheck both parties and the meetup after that wait, then confirm the
    // exact grant stayed current across those canonical checks.
    const latest = await this.#parties(context, plan);
    if (latest.authority !== current.authority || latest.contact[role].subjectKey !== digest(account)
      || context.sourceWitness !== undefined && context.sourceWitness !== latest.sourceWitness) throw friendlyMissing();
    const checkedPlan = await this.#plan(context);
    if (checkedPlan.scope.ownerId !== latest.organizer) throw friendlyMissing();
    await this.registry.confirmPlayerToPodContact(latest.contact, grant);
    return { ...latest, grant, plan: checkedPlan };
  }

  #contactState({ authority, grant }) {
    return [authority, grant?.generation ?? null];
  }

  async #hostMember(account, podId) {
    const identity = await this.competitions.identity(account), directory = await this.competitions.directory();
    // Read the source Pod after identity/directory work so their waits cannot
    // conceal a newer membership epoch or owner succession.
    const scope = await this.competitions.readScope('pod', podId), member = party(this.competitions.member(scope, identity), podId, directory);
    if (this.direction && podOwnership(scope, directory).ownerId !== member.binding.memberId) throw friendlyMissing();
    return { ...member, name: scope.name };
  }

  async #requestHost(account, podId, planId, planRevision) {
    const current = await this.#hostMember(account, podId);
    const plan = await this.#plan({ sourcePodId: podId, planId, planRevision });
    // Canonical plan I/O may have outlived the source member or owner tenure.
    const latest = await this.#hostMember(account, podId);
    if (plan.scope.ownerId !== account || latest.restricted || !originalHost(plan, latest)
      || this.#hostWitness(current) !== this.#hostWitness(latest)) throw friendlyMissing();
    return latest;
  }

  async preflight(subject, target, { podId, planId, planRevision }) {
    if (this.direction !== 'pod-to-pod') throw friendlyMissing();
    const { accountId, data } = await this.#run(subject, target, async account => {
      const source = await this.#requestHost(account, podId, planId, planRevision);
      if (this.#hostWitness(source) !== this.#hostWitness(await this.#requestHost(account, podId, planId, planRevision))) throw friendlyMissing();
      return { witness: this.#hostWitness(source) };
    }, async (account, captured) => {
      // Account authority performs its own final I/O after the callback.
      // Source ownership/incarnation must remain current after that wait too.
      if (captured.witness !== this.#hostWitness(await this.#requestHost(account, podId, planId, planRevision))) throw friendlyMissing();
    });
    return reply(accountId, podId, { planId, planRevision, eligible: true });
  }

  async request(subject, target, { podId, planId, planRevision }) {
    const confirm = account => this.#requestHost(account, podId, planId, planRevision);
    const { accountId, data } = await this.#run(subject, target, async account => {
      const source = await confirm(account), witness = this.#hostWitness(source);
      const stillHost = async () => { if (this.#hostWitness(await confirm(account)) !== witness) throw friendlyMissing(); };
      const requestCode = await this.registry.mintPlayerToPodHandoff({ kind: this.direction ? podToPodHandoffKind : playerToPodHandoffKind,
        ...source.binding, planId, ...this.#representation(podId) }, planRevision, nonce(), witness, stillHost);
      await stillHost();
      return { planId, planRevision, requestCode, ...(this.direction ? { representation: { ...this.#representation(podId), source: { id: podId, name: source.name } } } : {}) };
    });
    return reply(accountId, podId, data);
  }

  async #handoff(account, podId, requestCode) {
    const owner = await this.#receiving(podId, await this.competitions.directory());
    if (owner.binding.subjectKey !== digest(account)) throw friendlyMissing();
    const [, key, secret] = requestCode.split('.');
    const saved = await this.registry.readPlayerToPodHandoff(key, secret);
    if (saved.source.direction !== this.direction) throw friendlyMissing();
    return { sourcePodId: saved.source.podId, sourceMemberId: saved.source.memberId,
      receivingPodId: podId, planId: saved.source.planId, planRevision: saved.planRevision, sourceWitness: saved.witness };
  }

  async reviewRequest(subject, target, { podId, requestCode }) {
    const { accountId, data } = await this.#run(subject, target, async account => {
      const context = await this.#handoff(account, podId, requestCode);
      const current = await this.#observe(context, account, 'recipient');
      if (!current.eligible || await this.blocks.between(account, current.organizer)) throw friendlyMissing();
      return { plan: publicPlan(context.planId, context.planRevision, current.plan.entry.content),
        enabled: current.grant?.enabled === true && current.grant.authority === current.authority, revision: revision(this.#contactState(current)), ...this.#preview(context, current) };
    });
    return reply(accountId, podId, data);
  }

  async #setRequest(subject, target, { podId, requestCode, expectedRevision }, enabled) {
    const { accountId, data: context } = await this.#run(subject, target, async account => {
      const current = await this.#handoff(account, podId, requestCode);
      if (enabled && await this.blocks.between(account, (await this.#plan(current)).scope.ownerId)) throw friendlyMissing();
      return current;
    });
    const saved = await this.contact(subject, target, { podId, ...context, enabled, expectedRevision });
    if (!enabled) return saved;
    const { data } = await this.#run(subject, target, async account => {
      const current = await this.#authorize(context, account, 'recipient');
      if (saved.data.revision !== revision(this.#contactState(current), saved.data.revision.slice(0, 32))) throw friendlyMissing();
      return { ...saved.data, approvalCode: `${this.direction ? 'ga1' : 'pa1'}.${podId}.${current.grant.generation}`, revision: revision(this.#contactState(current)), ...this.#preview(context, current) };
    });
    return reply(accountId, podId, data);
  }

  approveRequest(subject, target, input) { return this.#setRequest(subject, target, input, true); }
  revokeRequest(subject, target, input) { return this.#setRequest(subject, target, input, false); }

  async reviewApproval(subject, target, { podId, planId, planRevision, approvalCode }) {
    const [, receivingPodId, generation] = approvalCode.split('.');
    const { accountId, data } = await this.#run(subject, target, async account => {
      const sender = await this.#hostMember(account, podId);
      const context = { sourcePodId: podId, sourceMemberId: sender.binding.memberId, receivingPodId, planId, planRevision };
      const current = await this.#authorize(context, account, 'sender');
      if (current.grant.generation !== generation) throw friendlyMissing();
      return { planId, planRevision, destination: { id: receivingPodId, name: current.receivingName }, ...this.#preview(context, current) };
    });
    return reply(accountId, podId, data);
  }

  sendApproved(subject, target, { approvalCode, ...input }) {
    const [, receivingPodId, generation] = approvalCode.split('.');
    return this.create(subject, target, { ...input, receivingPodId }, generation);
  }

  async contact(subject, target, input) {
    const context = { ...input, receivingPodId: input.podId };
    const { data, accountId } = await this.#run(subject, target, async account => {
      // Authorize the receiving owner before inspecting the private handoff.
      const owner = await this.#receiving(input.podId, await this.competitions.directory());
      if (owner.binding.subjectKey !== digest(account)) throw friendlyMissing();
      const before = await this.#observe(context, account, 'recipient');
      let grant = before.grant;
      if (Object.hasOwn(input, 'enabled')) {
        if (input.expectedRevision !== revision(this.#contactState(before), input.expectedRevision.slice(0, 32))) throw conflict();
        if (input.enabled && (!before.eligible || await this.blocks.between(account, before.organizer))) throw friendlyMissing();
        if (input.enabled) {
          await this.registry.registerChallengePolicy(before.contact.recipient);
          await this.registry.bindChallengeContactAccount(before.contact.recipient, account);
        }
        const current = await this.#observe(context, account, 'recipient');
        if (current.authority !== before.authority || input.enabled && await this.blocks.between(account, current.organizer)) throw friendlyMissing();
        if (before.grant?.authority !== before.authority || before.grant?.enabled !== input.enabled) {
          if (before.grant || input.enabled) {
            const generation = digest([nonce()]);
            grant = await this.registry.changePlayerToPodContact(before.contact, raw => {
              if (raw?.generation !== before.grant?.generation) throw conflict();
              return { authority: before.authority, generation, enabled: input.enabled, ...this.#representation(context.sourcePodId) };
            });
          }
        }
      }
      const after = await this.#observe(context, account, 'recipient');
      if (after.authority !== before.authority || after.grant?.generation !== grant?.generation) throw friendlyMissing();
      return { enabled: after.eligible && after.grant?.enabled === true && after.grant.authority === after.authority,
        revision: revision(this.#contactState(after)) };
    });
    return reply(accountId, input.podId, data);
  }

  async #authorize(context, account, role, expected) {
    const before = await this.#observe(context, account, role);
    const admitted = ({ eligible, authority, grant }) => eligible && grant?.enabled && grant.authority === authority;
    if (!admitted(before)) throw friendlyMissing();
    const recipient = await this.registry.challengeContactAccount(before.contact.recipient);
    if (!recipient || digest(recipient) !== before.contact.recipient.subjectKey || await this.accounts.isAccountAvailable(recipient) !== true
      || await this.accounts.isAccountAvailable(before.organizer) !== true || await this.blocks.between(recipient, before.organizer)) throw friendlyMissing();
    const after = await this.#observe(context, account, role);
    const witness = digest(this.#contactState(after));
    if (!admitted(after) || after.authority !== before.authority || after.grant.generation !== before.grant.generation
      || expected !== undefined && witness !== expected) throw friendlyMissing();
    return { ...after, witness };
  }

  async create(subject, target, input, approvedGeneration) {
    const { podId, planId, planRevision, receivingPodId, requestId } = input;
    const { accountId, data } = await this.#run(subject, target, async account => {
      const sender = await this.#hostMember(account, podId);
      const context = { sourcePodId: podId, sourceMemberId: sender.binding.memberId, receivingPodId, planId, planRevision };
      const authorized = await this.#authorize(context, account, 'sender');
      if (approvedGeneration !== undefined && approvedGeneration !== authorized.grant.generation) throw friendlyMissing();
      const { sender: author, recipient } = authorized.contact, id = friendlyIdFor(podId, author, requestId, this.direction ?? true);
      const confirm = () => this.#authorize(context, account, 'sender', authorized.witness);
      const created = await this.registry.createFriendlyChallenge({ podId, id, planId, planRevision, witness: authorized.witness,
        sender: author, recipient, requestId, ...this.#representation(podId) }, undefined, confirm);
      await confirm();
      await this.registry.confirmFriendlyChallengeState(created);
      return { id, planId, planRevision, ...this.#preview(context, authorized) };
    });
    return reply(accountId, podId, data);
  }

  #context(point) {
    return { sourcePodId: point.podId, sourceMemberId: point.sender.memberId, receivingPodId: point.recipient.podId,
      planId: point.planId, planRevision: point.planRevision };
  }

  async #admitThread(point, podId, account) {
    if (point.recipient.podId === point.podId || point.direction !== this.direction
      || digest(friendlyRepresentation(point)) !== digest(this.#representation(point.podId))) throw friendlyMissing();
    const role = ['sender', 'recipient'].find(side => point[side].podId === podId && point[side].subjectKey === digest(account));
    if (!role) throw friendlyMissing();
    await this.registry.assertFriendlyChallengeReference(point, role);
    const current = await this.#authorize(this.#context(point), account, role, point.witness);
    if (current.contact[role].identityId !== point[role].identityId) throw friendlyMissing();
    return { ...current, role };
  }

  async pending(subject, target, { podId, limit, cursor }) {
    if (this.direction) cursor = capturePodToPodCursor(cursor, podId);
    const { accountId, witness } = await this.access.requireFriendlyMember(subject, target, podId);
    const page = await this.registry.listFriendlyChallengeReferences(accountId, podId, { limit, cursor }, true);
    const items = await Promise.all(page.items.map(async ref => {
      try {
        const point = await this.registry.inspectFriendlyChallenge(ref.canonicalPodId, ref.challengeId);
        if (point.state !== 'open' || digest(friendlyChallengeRef(point, ref.role)) !== digest(ref)) throw friendlyMissing();
        const { plan, role } = await this.#admitThread(point, podId, accountId);
        await this.registry.confirmFriendlyChallengeState(point);
        return { id: point.id, sourcePodId: point.podId, role, title: plan.entry.content.title, startsAt: plan.entry.content.startsAt };
      } catch (error) {
        if ([...closedCodes, 'GROUP_CONTENT_UNAVAILABLE'].includes(error?.code)) return null;
        throw error;
      }
    }));
    await this.access.requireFriendlyMember(subject, target, podId, witness);
    return reply(accountId, podId, { items: items.filter(Boolean), nextCursor: this.direction ? podToPodCursorFor(page.nextCursor, podId) : page.nextCursor });
  }

  async #thread(subject, target, { podId, sourcePodId = podId, id, requestId, text }, operation) {
    const { accountId, data } = await this.#run(subject, target, async account => {
      const admission = await this.registry.inspectFriendlyChallenge(sourcePodId, id);
      if (operation !== 'decline' && admission.state !== 'open') throw friendlyMissing();
      const { role } = await this.#admitThread(admission, podId, account);
      const point = operation === 'open' ? await this.registry.readFriendlyChallenge(sourcePodId, id)
        : await this.registry.changeFriendlyChallenge(admission, { operation, role, requestId, text },
          () => this.#authorize(this.#context(admission), account, role, admission.witness));
      if (operation === 'open' && point.state !== 'open') throw friendlyMissing();
      const current = await this.#admitThread(point, podId, account);
      await this.registry.confirmFriendlyChallengeState(point);
      if (operation === 'reply') return { id, reply: friendlyReply(point, role, requestId) };
      if (operation === 'decline') return { id, declined: true };
      return { id, role, plan: publicPlan(point.planId, point.planRevision, current.plan.entry.content), replies: friendlyReplies(point, role), ...this.#preview(this.#context(point), current) };
    });
    return reply(accountId, podId, data);
  }

  open(subject, target, input) { return this.#thread(subject, target, input, 'open'); }
  addReply(subject, target, input) { return this.#thread(subject, target, input, 'reply'); }
  decline(subject, target, input) { return this.#thread(subject, target, input, 'decline'); }
}
