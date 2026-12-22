import { canReadPodRoot } from './pod-history-policy.js';
import { randomBytes } from 'node:crypto';
import { digest, competitionError } from './competition-values.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { podOwnership } from './pod-ownership.js';
import {
  challengeContactAllowed, challengeGeneration, challengeGrant, challengeGrantKey, challengeMemberId,
  challengeMembershipEpoch as epoch, challengeRestricted, challengeRevision,
} from './pod-scoped-challenge-values.js';

const missing = () => competitionError('That Pod or group content is unavailable.', 404, 'GROUP_CONTENT_UNAVAILABLE');
const stale = () => competitionError('Group access or content changed. Reopen the group before continuing.', 409, 'GROUP_CONTENT_CONFLICT');
const invalid = () => competitionError('Invalid group request.', 400, 'GROUP_CONTENT_INPUT');
const nonce = () => randomBytes(16).toString('hex');
const active = member => member?.kind === 'member' && member.status === 'active'
  && member.scopedChallengeErased !== true && Number.isSafeInteger(epoch(member)) && epoch(member) >= 0;
const memberAt = (scope, id) => Object.hasOwn(scope.members, id) ? scope.members[id] : null;
const memberStamp = member => [member.id, member.identityId, epoch(member)];
const generationStamp = member => [memberStamp(member), challengeGeneration(member)];
const pairStamp = (recipient, sender, grant) => [generationStamp(recipient), generationStamp(sender), grant?.generation ?? null];
// Randomize public receipts so polling contact settings cannot correlate
// identical or changed private authority. They remain valid across processes.
const versionReceipt = (state, salt = nonce()) => salt + digest([salt, state]).slice(0, 32);
const matchesReceipt = (receipt, state) => receipt === versionReceipt(state, receipt.slice(0, 32));

function pair(scope, identityId, memberId, directory, restriction) {
  const viewer = Object.values(scope.members).find(row => row.identityId === identityId), peer = memberAt(scope, memberId);
  if (!active(viewer) || !active(peer) || viewer.identityId === peer.identityId) throw missing();
  const binding = member => {
    const key = directory.identities[member.identityId]?.accountKey;
    if (!challengeRevision(key) || directory.accounts[key] !== member.identityId || directory.closed[key]) throw missing();
    return { podId: scope.id, memberId: member.id, identityId: member.identityId, subjectKey: key };
  };
  const ownerId = restriction ? podOwnership(scope, directory).ownerId : null;
  if (restriction && (viewer.role !== 'admin' || peer.id === ownerId || peer.id === scope.ownerId
    || peer.role === 'admin' && viewer.id !== ownerId)) throw missing();
  return { viewer, peer, ownerId, bindings: [binding(viewer), binding(peer)] };
}

function retainedGrants(scope) {
  // A grant that lost its membership or restriction binding will never reopen.
  return Object.fromEntries(Object.entries(scope.scopedChallengeGrants ?? {}).filter(([, grant]) => {
    const recipient = memberAt(scope, grant.recipient), sender = memberAt(scope, grant.sender);
    return active(recipient) && active(sender) && challengeContactAllowed(recipient, sender, grant);
  }));
}

function confirmContactWrite(grants, { viewer, peer }, enabled) {
  if (!enabled) return;
  if (challengeRestricted(viewer) || challengeRestricted(peer)) throw missing();
  if (!Object.hasOwn(grants, challengeGrantKey(viewer.id, peer.id)) && (Object.keys(grants).length >= 1024
    || Object.values(grants).filter(grant => grant.recipient === viewer.id).length >= 32)) {
    throw competitionError('Group access or content changed. Reopen the group before continuing.', 409, 'GROUP_CONTENT_LIMIT');
  }
}

function policy(scope, { viewer, peer, ownerId }, restriction) {
  if (restriction) return { enabled: challengeRestricted(peer),
    revision: digest(['restriction', scope.id, memberStamp(viewer), viewer.role, ownerId, peer.role, generationStamp(peer)]) };
  const grant = challengeGrant(scope, viewer.id, peer.id);
  return { enabled: challengeContactAllowed(viewer, peer, grant),
    revision: digest(['contact', scope.id, viewer.scopedChallengeConsentGeneration ?? null, pairStamp(viewer, peer, grant)]) };
}

export class PodScopedChallengeAccess {
  constructor({ accountHistory, competitions, registry }) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.accounts = accountHistory;
    this.competitions = competitions;
    this.registry = registry;
  }

  async #current(account, podId) {
    try {
      const identity = await this.competitions.identity(account);
      // Use the canonical owner policy and exact roster identities. No client
      // request can supply another account identifier or search the directory.
      const directory = await this.competitions.directory();
      const key = digest(account);
      if (directory.accounts[key] !== identity || directory.closed[key]) throw missing();
      return { identity, scope: await this.competitions.readScope('pod', podId), directory };
    } catch (error) {
      if (error?.status === 403 || error?.status === 404) throw missing();
      throw error;
    }
  }

  async #manage(subject, target, input, restriction) {
    const { podId, memberId, enabled, expectedRevision } = input;
    const change = Object.hasOwn(input, 'enabled');
    if (!challengeMemberId(memberId) || (change
      ? typeof enabled !== 'boolean' || !challengeRevision(expectedRevision)
      : Object.hasOwn(input, 'expectedRevision'))) throw invalid();
    const result = await this.authority.run(subject, target, {}, async account => {
      const current = await this.#current(account, podId);
      const selected = pair(current.scope, current.identity, memberId, current.directory, restriction);
      const before = policy(current.scope, selected, restriction);
      try { await this.registry.assertChallengeSubjectsAvailable(selected.bindings); }
      catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') throw missing(); throw error; }
      if (change && !restriction) confirmContactWrite(retainedGrants(current.scope), selected, enabled);
      if (change && !matchesReceipt(expectedRevision, before.revision)) throw stale();
      if (!change || before.enabled === enabled) {
        if (change && enabled && !restriction) await this.#bindRecipient(selected.bindings[0], account);
        const latest = await this.#current(account, podId);
        const observed = policy(latest.scope, pair(latest.scope, latest.identity, memberId, latest.directory, restriction), restriction);
        if (observed.revision !== before.revision) throw stale();
        if (!change && !restriction && observed.enabled) {
          try {
            if (await this.registry.challengeContactAccount(selected.bindings[0]) === null) {
              return { ...observed, needsConfirmation: true };
            }
          } catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') throw missing(); throw error; }
        }
        return observed;
      }
      try {
        // Enroll before touching canonical state, even if the scoped CAS races
        // account or Pod erasure. Only the affected participant owns a record.
        for (const binding of selected.bindings) {
          await this.registry.registerChallengePolicy(binding);
        }
      } catch (error) {
        if (error?.code === 'GROUP_REGISTRY_CLOSED') throw missing();
        throw error;
      }
      if (!restriction && enabled) await this.#bindRecipient(selected.bindings[0], account);
      const fresh = await this.#current(account, podId);
      const generation = nonce();
      const saved = await this.competitions.changePodChallengeAccess(podId, scope => {
        const actors = pair(scope, fresh.identity, memberId, fresh.directory, restriction);
        if (!matchesReceipt(expectedRevision, policy(scope, actors, restriction).revision)) throw stale();
        if (restriction) actors.peer.scopedChallenge = { generation, restricted: enabled };
        else {
          const { viewer, peer, bindings } = actors;
          const grants = retainedGrants(scope), key = challengeGrantKey(viewer.id, peer.id);
          confirmContactWrite(grants, actors, enabled);
          viewer.scopedChallengeConsentGeneration = generation;
          if (enabled) {
            grants[key] = { generation, enabled, recipient: viewer.id, sender: peer.id, senderSubjectKey: bindings[1].subjectKey,
              recipientEpoch: epoch(viewer), senderEpoch: epoch(peer),
              ...(challengeGeneration(viewer) ? { recipientGeneration: challengeGeneration(viewer) } : {}),
              ...(challengeGeneration(peer) ? { senderGeneration: challengeGeneration(peer) } : {}) };
          } else delete grants[key];
          if (Object.keys(grants).length) scope.scopedChallengeGrants = grants;
          else delete scope.scopedChallengeGrants;
        }
      });
      const after = policy(saved, pair(saved, fresh.identity, memberId, fresh.directory, restriction), restriction);
      const latest = await this.#current(account, podId);
      if (policy(latest.scope, pair(latest.scope, latest.identity, memberId, latest.directory, restriction), restriction).revision !== after.revision) throw stale();
      return after;
    });
    return { targetAccountId: result.accountId, data: { podId, memberId, enabled: result.data.enabled,
      revision: versionReceipt(result.data.revision), ...(result.data.needsConfirmation ? { needsConfirmation: true } : {}) } };
  }

  async #bindRecipient(binding, account) {
    try { await this.registry.bindChallengeContactAccount(binding, account); }
    catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') throw missing(); throw error; }
  }

  restriction(subject, target, input) { return this.#manage(subject, target, input, true); }
  contact(subject, target, input) { return this.#manage(subject, target, input, false); }

  async requireFriendlyMember(subject, target, podId, expected) {
    const result = await this.authority.run(subject, target, {}, async account => {
      const { identity, scope } = await this.#current(account, podId);
      const member = Object.values(scope.members).find(row => row.identityId === identity);
      if (!active(member)) throw missing();
      const witness = digest(['pending', podId, memberStamp(member)]);
      if (expected !== undefined && witness !== expected) throw missing();
      return witness;
    });
    return { accountId: result.accountId, witness: result.data };
  }

  async authorize(subject, target, input) {
    return (await this.#authorize(subject, target, input)).witness;
  }

  authorizeFriendly(subject, target, input, invitationBlocks) {
    if (typeof invitationBlocks?.between !== 'function') throw new TypeError('Friendly challenges require organizer block authority.');
    return this.#authorize(subject, target, input, invitationBlocks);
  }

  authorizeTrustedRecipient(target, input, invitationBlocks, watchSource) {
    if (typeof invitationBlocks?.between !== 'function') throw new TypeError('Friendly challenge Updates require organizer block authority.');
    return this.#authorize(undefined, target, input, invitationBlocks, true, watchSource);
  }

  async #authorize(subject, target, { podId, planId, planRevision, senderMemberId, recipientMemberId, witness }, invitationBlocks, trusted = false, watchSource) {
    const implicitSender = Boolean(invitationBlocks && senderMemberId === undefined && witness === undefined);
    if (typeof podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(podId)
      || !implicitSender && !challengeMemberId(senderMemberId) || !challengeMemberId(recipientMemberId)
      || senderMemberId === recipientMemberId || typeof planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(planId)
      || !Number.isInteger(planRevision) || planRevision < 1 || planRevision > 128
      || witness !== undefined && !challengeRevision(witness)) throw missing();
    const admitted = async account => {
      const observe = async () => {
        const { scope, identity, directory } = await this.#current(account, podId);
        senderMemberId ??= Object.values(scope.members).find(row => row.identityId === identity)?.id;
        const sender = memberAt(scope, senderMemberId), recipient = memberAt(scope, recipientMemberId);
        if (!active(sender) || !active(recipient) || sender.id === recipient.id || (identity !== sender.identityId
          && (witness === undefined || identity !== recipient.identityId))) throw missing();
        const role = identity === sender.identityId ? 'sender' : 'recipient';
        const { bindings } = pair(scope, identity, role === 'sender' ? recipient.id : sender.id, directory, false);
        const grant = challengeGrant(scope, recipient.id, sender.id);
        if (!challengeContactAllowed(recipient, sender, grant)) throw missing();
        if (!await canReadPodRoot(this.registry, sender, podId, planId)
          || !await canReadPodRoot(this.registry, recipient, podId, planId)) throw missing();
        const stamp = digest(['scoped-challenge', podId, planId, planRevision, pairStamp(recipient, sender, grant)]);
        if (witness !== undefined && stamp !== witness) throw missing();
        const [senderBinding, recipientBinding] = role === 'sender' ? bindings : [...bindings].reverse();
        return { witness: stamp, sender: senderBinding, recipient: recipientBinding, role, recipientRevision: epoch(recipient) };
      };
      const before = await observe();
      const confirmPlan = async () => {
        const plan = await this.registry.resolvePublished(podId, planId);
        if (plan?.scope.kind !== 'meetup' || plan.entry.content.status !== 'scheduled'
          || plan.entry.revision !== planRevision || digest(plan.scope.ownerId) !== before.sender.subjectKey) throw missing();
        return plan;
      };
      const plan = await confirmPlan();
      try { await this.registry.confirmChallengePolicy([before.sender, before.recipient]); }
      catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') throw missing(); throw error; }
      const checkBlock = async () => {
        if (!invitationBlocks) return;
        let accountId;
        try { accountId = await this.registry.challengeContactAccount(before.recipient); }
        catch (error) { if (error?.code === 'GROUP_REGISTRY_CLOSED') throw missing(); throw error; }
        const organizer = plan.scope.ownerId;
        watchSource?.(organizer, recipientMemberId, this.competitions.store);
        if (!accountId || digest(accountId) !== before.recipient.subjectKey
          || await this.accounts.isAccountAvailable(accountId) !== true || await this.accounts.isAccountAvailable(organizer) !== true
          || await invitationBlocks.between(accountId, organizer)) throw missing();
      };
      await checkBlock();
      const latest = await observe();
      if (latest.witness !== before.witness || latest.sender.subjectKey !== before.sender.subjectKey
        || latest.recipient.subjectKey !== before.recipient.subjectKey || latest.role !== before.role) throw missing();
      const final = await confirmPlan();
      return { ...latest, plan: { id: planId, revision: planRevision, content: structuredClone(final.entry.content) } };
    };
    if (trusted) {
      if (await this.accounts.isAccountAvailable(target) !== true) throw missing();
      const result = await admitted(target);
      if (result.role !== 'recipient' || await this.accounts.isAccountAvailable(target) !== true) throw missing();
      return { accountId: target, ...result };
    }
    const result = await this.authority.run(subject, target, {}, admitted);
    return { accountId: result.accountId, ...result.data };
  }
}
