import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { cleanText, digest } from './competition-values.js';
import { scopePath } from './competitions.js';
import { challengeGeneration, challengeMembershipEpoch, challengeRestricted } from './pod-scoped-challenge-values.js';
import { createNearbyDiscovery } from './community-nearby-service.js';
import { createNearbyPodDiscovery, nearbyPodIdentity } from './community-nearby-pod-service.js';
import { nearbyAccountId, nearbyAreaId } from './database-nearby-query.js';
import { nearbyStagingCohortLimit } from './community-nearby-staging.js';
import { exactPodListingShape as exact, podListingId } from './community-nearby-pod-listings.js';
import { NearbyRequests } from './community-nearby-request-store.js';
import { captureNearbySend, captureNearbyTarget, createNearbyRequestPoint, captureNearbyRequestActor, captureNearbyHost, captureNearbyPlan, nearbyRequestId, nearbyRequestIdFor,
  nearbyRequestReferences, nearbyRequestOperation, nearbyRequestSummary, nearbyRequestView, classifyNearbyRequestReference,
  requestInput, requestConflict, requestMissing, nearbyRequestFailure } from './community-nearby-request-values.js';

function manifestOf(value) {
  if (!exact(value, ['accounts', 'pods', 'plans', 'areas']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50
    || !Array.isArray(value.pods) || value.pods.length > 50 || !Array.isArray(value.plans) || value.plans.length > 50
    || !Array.isArray(value.areas) || value.areas.length < 1 || value.areas.length > 8) return null;
  const subjects = new Map(), accounts = new Set(), pods = new Set(), plans = new Set(), areas = new Set();
  for (const pair of value.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !nearbyAccountId(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  for (const id of value.pods) { if (!podListingId(id) || pods.has(id)) return null; pods.add(id); }
  for (const plan of value.plans) {
    if (!exact(plan, ['podId', 'planId']) || !pods.has(plan.podId) || typeof plan.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(plan.planId)) return null;
    const key = plan.podId + '/' + plan.planId; if (plans.has(key)) return null; plans.add(key);
  }
  for (const id of value.areas) { if (!nearbyAreaId(id) || areas.has(id)) return null; areas.add(id); }
  return { subjects, accounts, pods, plans, areas };
}
const denied = cause => [403, 404, 409].includes(cause?.status);
const eligibleHost = member => member?.kind === 'member' && member.status === 'active' && !member.scopedChallengeErased
  && (member.scopedChallenge == null || exact(member.scopedChallenge, ['generation', 'restricted'])
    && typeof member.scopedChallenge.restricted === 'boolean' && !challengeRestricted(member));
const sameHost = (member, binding) => eligibleHost(member) && member.id === binding.memberId && member.identityId === binding.identityId
  && challengeMembershipEpoch(member) === binding.membershipEpoch && challengeGeneration(member) === binding.restrictionGeneration;
class NearbyRequestService {
  constructor({ appEnv, manifest, accountHistory, competitions, registry, now, cohortOnly }) {
    this.manifest = manifest; this.history = accountHistory; this.competitions = competitions; this.registry = registry; this.now = now;
    this.cohortOnly = cohortOnly;
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.requests = new NearbyRequests({ store: registry.store }); this.blocks = new MeetupInvitationBlocks(accountHistory.store);
    const accounts = [...manifest.subjects].map(([providerSubject, accountId]) => ({ providerSubject, accountId })), areas = [...manifest.areas];
    this.players = createNearbyDiscovery({ appEnv, manifest: { accounts, areas }, accountHistory, now, cohortOnly });
    this.pods = manifest.pods.size ? createNearbyPodDiscovery({ appEnv, manifest: { accounts, areas, pods: [...manifest.pods] },
      podPrivacyReady: true, accountHistory, competitions, registry, now, cohortOnly }) : null;
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  enablePlannedAttendance(allowsAccount) { this.plannedAttendanceAccount = allowsAccount; }
  #acceptedIndividualPlan(point) {
    const { plan } = point, sender = point.actors?.sender;
    return point.state === 'active' && point.mode === 'planned' && !point.planRetired && plan && point.decisions.accept
      && (sender?.kind === 'self' || sender?.kind === 'pod' && sender.podId === plan.podId)
      && point.actors.recipient?.kind === 'self' && point.target.kind === 'player'
      && sender.accountId === plan.hostBinding.accountId
      && (!this.cohortOnly || this.manifest.accounts.has(sender.accountId)
        && this.manifest.plans.has(plan.podId + '/' + plan.planId));
  }
  async readPlannedAttendanceInvite(id, accountId) {
    if (!this.plannedAttendanceAccount?.(accountId) || !this.manifest.accounts.has(accountId)) return null;
    try {
      const { point, role } = await this.#owned(accountId, id);
      if (role !== 'recipient' || !this.#acceptedIndividualPlan(point)) return null;
      const active = point.status === 'accepted' && await this.#current(point);
      if (!await this.registry.nearbyRequestRetained(point, role, active)) return null;
      const { podId, planId, planRevision, hostBinding } = point.plan;
      return { accountId, hostAccountId: hostBinding.accountId, podId, planId, planRevision, active: active && await this.#hostCurrent(point.plan) };
    } catch (cause) { if (denied(cause)) return null; throw cause; }
  }
  async #run(subject, target, operation) {
    if (!this.allowsSubject(subject)) throw nearbyRequestFailure('NEARBY_REQUEST_FORBIDDEN', 403);
    const checks = [];
    const completed = await this.authority.run(subject, target, {}, account => {
      if (account !== this.manifest.subjects.get(subject)) throw requestConflict();
      return operation(account, checks);
    });
    for (const check of checks) await check();
    return completed;
  }
  async #sender(account, input) {
    if (input.kind === 'self') return { kind: 'self', accountId: account };
    if (!this.pods || !this.manifest.pods.has(input.podId)) throw requestMissing();
    return captureNearbyRequestActor({ kind: 'pod', accountId: account, podId: input.podId, ownerBinding: await this.pods.ownerBinding(account, input.podId) });
  }
  async #hostCurrent({ podId, hostBinding }) {
    // Scoped restrictions change independently of the Pod's gameplay version.
    // Only the original host's current membership and permission belong here.
    const path = scopePath('pod', podId).slice(0, -5);
    return sameHost(await this.competitions.store.read(path + '/members/' + hostBinding.memberId + '.json'), hostBinding);
  }
  async #readPlan(account, input) {
    if (!this.manifest.plans.has(input.podId + '/' + input.planId)) throw requestMissing();
    const { identity, directory } = await nearbyPodIdentity(this.competitions, account), key = digest(account);
    if (directory.closed[key] || directory.deletedScopes[input.podId] || directory.accounts[key] !== identity || directory.identities[identity]?.accountKey !== key) throw requestMissing();
    const source = await this.competitions.observeScope('pod', input.podId);
    const host = Object.values(source.members).find(member => member.identityId === identity && member.status === 'active' && member.kind === 'member');
    if (!eligibleHost(host)) throw requestMissing();
    const hostBinding = captureNearbyHost({ accountId: account, memberId: host.id, identityId: identity,
      membershipEpoch: challengeMembershipEpoch(host), restrictionGeneration: challengeGeneration(host) });
    const observed = await this.registry.resolvePublished(input.podId, input.planId, undefined, true);
    if (!observed || observed.scope.kind !== 'meetup' || observed.scope.ownerId !== account || observed.entry.revision !== input.planRevision
      || observed.entry.content.status !== 'scheduled' || !observed.attendanceHost || observed.attendanceHost.id !== host.id || observed.attendanceHost.epoch !== hostBinding.membershipEpoch) throw requestMissing();
    const { title, startsAt, timeZone, status } = observed.entry.content;
    const plan = captureNearbyPlan({ ...input, hostBinding, summary: { title, startsAt, timeZone, status } });
    return { plan, witness: { scope: observed.scope, placement: observed.placement, revision: input.planRevision } };
  }
  async #confirmHostIdentity({ podId, hostBinding }) {
    const { identity, directory } = await nearbyPodIdentity(this.competitions, hostBinding.accountId), key = digest(hostBinding.accountId);
    if (identity !== hostBinding.identityId || directory.closed[key] || directory.deletedScopes[podId]
      || directory.accounts[key] !== identity || directory.identities[identity]?.accountKey !== key) throw requestMissing();
  }
  // The original host is fixed at creation. Edits and cancellation advance the
  // revision. Reuse only the summary and address within this action, never access.
  async #confirmPlan({ plan, witness }, evidence) {
    const { podId, hostBinding } = plan;
    await this.#confirmHostIdentity(plan);
    const source = await this.competitions.observeScope('pod', podId);
    if (!sameHost(source.members[hostBinding.memberId], hostBinding) || !await this.registry.confirmNearbyPlan(witness)
      || await this.competitions.store.read(scopePath('pod', podId).slice(0, -5) + '/version.json') !== source.version) throw requestMissing();
    if (evidence) this.#recordPlan(evidence, witness, source.version);
    return source.version;
  }
  #recordPlan(evidence, witness, version) {
    // Check an identical version at its last occurrence, after the other Pod.
    // Different versions must both be retained so a change denies access.
    const { podId } = witness.scope;
    const duplicate = evidence.findIndex(item => item.podId === podId && item.version === version);
    if (duplicate >= 0) evidence.splice(duplicate, 1);
    evidence.push({ podId, version }, { plan: witness });
  }
  async #available(sender, recipient) {
    if (!this.players.availability) return;
    const individuals = [sender, recipient].filter(actor => actor.kind === 'self').map(actor => actor.accountId);
    if (!await this.players.availability.permits(individuals)) throw requestConflict();
  }
  async #build(account, input) {
    if (!this.manifest.areas.has(input.target.areaId)) throw requestInput();
    const sender = await this.#sender(account, input.sender), resolver = input.target.kind === 'player' ? this.players : this.pods;
    if (!resolver) throw requestMissing();
    const witness = await resolver.resolveForRequest(account, input.target);
    if (input.target.kind === 'player' && witness.point.matching) await resolver.authorizeContact(account, witness, sender.kind);
    const recipient = input.target.kind === 'player' ? { kind: 'self', accountId: witness.accountId }
      : { kind: 'pod', accountId: witness.accountId, podId: witness.id, ownerBinding: witness.point.ownerBinding };
    await this.#available(sender, recipient);
    const source = input.mode === 'planned' ? await this.#readPlan(account, input.plan) : null;
    if (source) await this.#confirmPlan(source);
    const point = createNearbyRequestPoint({ input, sender, recipient, recipientLabel: witness.point.displayName, plan: source?.plan, now: this.now() });
    return { point, witness, resolver, source };
  }
  async #confirmFirst(account, input, fixed) {
    const sender = await this.#sender(account, input.sender);
    if (!isDeepStrictEqual(sender, fixed.point.actors.sender)) throw requestConflict();
    // Both resolvers check recipient availability. Only a plan read needs
    // a separate check ahead of it.
    if (fixed.source && await this.history.isAccountAvailable(fixed.point.actors.recipient.accountId) !== true) throw requestConflict();
    const version = fixed.source && await this.#confirmPlan(fixed.source);
    const current = await fixed.resolver.confirmForRequest(account, fixed.witness);
    if (input.target.kind === 'player' && current.point.matching) await fixed.resolver.authorizeContact(account, current, sender.kind);
    if (!isDeepStrictEqual(current.point, fixed.witness.point)) throw requestConflict();
    if (fixed.point.plan && !await this.#hostCurrent(fixed.point.plan)) throw requestMissing();
    await this.#available(sender, fixed.point.actors.recipient);
    return version;
  }
  async #prepareAccess(point, operation, evidence) {
    if (point.state !== 'active' || !point.actors.sender || !point.actors.recipient || point.planRetired) return false;
    for (const actor of Object.values(point.actors)) {
      if (!this.manifest.accounts.has(actor.accountId) || await this.history.isAccountAvailable(actor.accountId) !== true) return false;
      if (actor.kind === 'pod') {
        if (!this.pods || !this.manifest.pods.has(actor.podId)) return false;
        try {
          const witness = await this.pods.ownerWitness(actor.accountId, actor.podId);
          if (!isDeepStrictEqual(witness.binding, actor.ownerBinding)) return false;
          if (evidence) evidence.push({ podId: actor.podId, version: witness.version });
        }
        catch (cause) { if (denied(cause)) return false; throw cause; }
      }
    }
    if (await this.blocks.between(point.actors.sender.accountId, point.actors.recipient.accountId)) return false;
    if (point.plan) {
      try {
        const { podId, planId, planRevision, hostBinding } = point.plan;
        const source = operation.source ?? await this.#readPlan(hostBinding.accountId, { podId, planId, planRevision });
        if (!isDeepStrictEqual(source.plan, point.plan)) return false;
        operation.source = source;
      } catch (cause) { if (denied(cause)) return false; throw cause; }
    }
    return true;
  }
  async #current(point, operation = {}, evidence) {
    if (!await this.#prepareAccess(point, operation, evidence)) return false;
    try {
      if (point.plan) operation.planVersion = await this.#confirmPlan(operation.source, evidence);
      await this.registry.confirmNearbyRequest(nearbyRequestReferences(point));
    } catch (cause) { if (denied(cause)) return false; throw cause; }
    return !point.plan || this.#hostCurrent(point.plan);
  }
  async #confirmParties(point) {
    for (const actor of Object.values(point.actors)) if (await this.history.isAccountAvailable(actor.accountId) !== true) throw requestMissing();
    if (await this.blocks.between(point.actors.sender.accountId, point.actors.recipient.accountId)) throw requestMissing();
  }
  async #confirmEvidence(evidence) {
    for (const witness of evidence) {
      if (witness.plan) { if (!await this.registry.confirmNearbyPlan(witness.plan)) throw requestMissing(); }
      else {
        const path = scopePath('pod', witness.podId).slice(0, -5);
        const [id, kind, deleted, version] = await Promise.all(['id', 'kind', 'deleted', 'version'].map(field => this.competitions.store.read(path + '/' + field + '.json')));
        if (id !== witness.podId || kind !== 'pod' || deleted === true || version !== witness.version) throw requestMissing();
      }
    }
  }
  async #view(point, role, checks, operation) {
    const evidence = [], current = await this.#current(point, operation, evidence);
    return this.#response(point, role, checks, current, evidence);
  }
  async #savedView(point, role, checks, context) {
    // The registry just verified this exact result and its registrations.
    // Reacquire the parties and host identity, which can close independently
    // of the Pod version. Retention still runs after the final account check.
    const evidence = [];
    let current = await this.#prepareAccess(point, context, evidence);
    if (current && point.plan) {
      try { await this.#confirmHostIdentity(point.plan); }
      catch (cause) { if (!denied(cause)) throw cause; current = false; }
      this.#recordPlan(evidence, context.source.witness, context.planVersion);
    }
    return this.#response(point, role, checks, current, evidence);
  }
  #response(point, role, checks, current, evidence) {
    checks.push(async () => {
      if (current) {
        await this.#confirmParties(point);
        await this.#confirmEvidence(evidence);
      }
      if (!await this.registry.nearbyRequestRetained(point, role, current)) throw requestMissing();
      if (current && point.plan && !await this.#hostCurrent(point.plan)) throw requestMissing();
    });
    return { ...nearbyRequestView(point, role, { ownOnly: !current, planVisible: current }),
      ...(role === 'recipient' && this.plannedAttendanceAccount?.(point.actors.recipient.accountId)
        && this.#acceptedIndividualPlan(point) ? { canCheckGameSeats: true } : {}),
      canAccept: current && role === 'recipient' && point.status === 'pending',
      canDecline: point.state === 'active' && role === 'recipient' && ['pending', 'accepted'].includes(point.status),
      canReply: current && point.status === 'accepted' && point.replies.length < 40,
      canBlock: Boolean(point.actors[role === 'sender' ? 'recipient' : 'sender']), replyLimitReached: point.replies.length >= 40 };
  }
  async #owned(account, id) {
    if (!nearbyRequestId(id)) throw requestInput();
    const point = await this.requests.read(id);
    const role = ['sender', 'recipient'].find(role => point?.actors?.[role]?.accountId === account);
    if (!role) throw requestMissing();
    const ref = nearbyRequestReferences(point).find(ref => ref.purpose === 'actor' && ref.role === role);
    await this.registry.assertNearbyRequestOwn(ref); return { point, role };
  }
  preview(subject, target, body) {
    const input = captureNearbySend(body);
    return this.#run(subject, target, async (account, checks) => {
      const id = nearbyRequestIdFor(account, input.requestId), existing = await this.requests.read(id);
      if (existing) {
        if (existing.state === 'closed' || existing.sendDigest !== digest(input)) throw requestConflict();
        const own = await this.#owned(account, id); return { preview: { mode: existing.mode, alreadySent: true }, request: await this.#view(own.point, own.role, checks) };
      }
      const fixed = await this.#build(account, input);
      checks.push(() => this.#confirmFirst(account, input, fixed));
      return { preview: { id: fixed.point.id, mode: fixed.point.mode, privateLabel: input.privateLabel, representationLabel: input.representationLabel ?? null,
        recipientLabel: fixed.point.labels.recipient.publicLabel, text: input.text, plan: nearbyRequestView(fixed.point, 'sender').plan, alreadySent: false } };
    });
  }
  send(subject, target, body) {
    const input = captureNearbySend(body);
    return this.#run(subject, target, async (account, checks) => {
      const id = nearbyRequestIdFor(account, input.requestId), existing = await this.requests.read(id);
      if (existing) {
        if (existing.state === 'closed' || existing.sendDigest !== digest(input)) throw requestConflict();
        const own = await this.#owned(account, id); return { request: await this.#view(own.point, own.role, checks) };
      }
      const fixed = await this.#build(account, input), attempt = await this.requests.prepareSend(fixed.point);
      if (attempt.baseRevision !== 0) { const own = await this.#owned(account, id); return { request: await this.#view(own.point, own.role, checks) }; }
      const context = { source: fixed.source };
      const saved = await this.registry.saveNearbyRequest(nearbyRequestReferences(fixed.point), attempt, async () => {
        context.planVersion = await this.#confirmFirst(account, input, fixed);
      });
      if (!isDeepStrictEqual(saved, fixed.point)) return { request: await this.#view(saved, 'sender', checks, context) };
      return { request: await this.#savedView(saved, 'sender', checks, context) };
    });
  }
  open(subject, target, input) {
    if (!exact(input, ['id'])) throw requestInput();
    const id = input.id;
    return this.#run(subject, target, async (account, checks) => { const own = await this.#owned(account, id); return { request: await this.#view(own.point, own.role, checks) }; });
  }
  async #confirmSummaryPods({ point, source, evidence, eligible }) {
    if (!eligible) return false;
    // The plan check observes the complete host Pod after the other Pod.
    // Compare that version with the earlier owner instead of four leaf reads.
    const host = evidence.find(item => item.podId === point.plan?.podId);
    await this.#confirmEvidence(evidence.filter(item => item !== host));
    if (!point.plan) return true;
    try {
      const version = await this.#confirmPlan(source);
      return !host || host.version === version;
    } catch (cause) { if (denied(cause)) return false; throw cause; }
  }
  async #summary({ point, role, source, shared }) {
    // Retention verifies every registration and the current request revision.
    // A closed peer may leave the viewer's own history available.
    let retained;
    if (shared) {
      await this.#confirmParties(point);
      try { retained = await this.registry.nearbyRequestRetained(point, role, true, source?.witness); }
      catch (cause) {
        if (cause?.code !== 'GROUP_REGISTRY_CLOSED') throw cause;
        shared = false;
      }
    }
    if (!shared) retained = await this.registry.nearbyRequestRetained(point, role, false);
    if (!retained || shared && point.plan && !await this.#hostCurrent(point.plan)) throw requestMissing();
    return { ...nearbyRequestSummary(point, role, !shared), createdAt: point.createdAt };
  }
  pending(subject, target, input) {
    const fixed = structuredClone(input);
    return this.#run(subject, target, async (account, checks) => {
      const page = await this.registry.listNearbyRequests(account, fixed), requests = [], seen = new Set();
      // Only this page may share a fully matched plan. Each request still
      // verifies both parties and the current host, revision and publication.
      const plans = new Map(), cards = [];
      for (const ref of page.items) {
        if (ref.purpose !== 'actor') continue;
        const point = await this.requests.read(ref.id);
        if (classifyNearbyRequestReference(point, ref) !== 'matching' || !point.actors[ref.role] || seen.has(ref.id)) continue;
        await this.registry.assertNearbyRequestOwn(ref);
        const context = { source: plans.get(point.planFingerprint) }, evidence = [];
        const eligible = await this.#prepareAccess(point, context, evidence);
        if (eligible && context.source) plans.set(point.planFingerprint, context.source);
        cards.push({ point, role: ref.role, source: context.source, evidence, eligible });
        seen.add(ref.id);
      }
      checks.push(async () => {
        // A block can arrive while another card's plan is being checked.
        for (const card of cards) card.shared = await this.#confirmSummaryPods(card);
        for (const card of cards) requests.push(await this.#summary(card));
      });
      return { requests, nextCursor: page.nextCursor };
    });
  }
  #change(subject, target, operation, input) {
    if (!exact(input, ['id', 'expectedRevision', 'operationId', ...(operation === 'reply' ? ['text'] : [])])) throw requestInput();
    const fixed = structuredClone(input);
    return this.#run(subject, target, async (account, checks) => {
      const { point, role } = await this.#owned(account, fixed.id), { id, ...fields } = fixed;
      const change = { operation, ...fields }, checked = nearbyRequestOperation(point, role, change);
      if (checked.prior) return { request: await this.#view(point, role, checks) };
      const reduce = operation === 'decline', context = {};
      if (!reduce && !await this.#current(point, context)) throw requestMissing();
      const attempt = this.requests.prepareChange(point, role, change, this.now());
      // The registry already checks the declining recipient's own reference
      // before and after the write. Only acceptance and reply require sharing.
      const confirm = async () => { if (!reduce && !await this.#current(point, context)) throw requestMissing(); };
      const saved = await this.registry.changeNearbyRequest(nearbyRequestReferences(point), attempt, confirm);
      // The registry calls confirm again after committing and verifies the
      // exact references. Only the submitted accept or reply can use that
      // observation. A retry returning later history needs its own view.
      if (!reduce && isDeepStrictEqual(saved, attempt.next)) {
        return { request: await this.#savedView(saved, role, checks, context) };
      }
      return { request: await this.#view(saved, role, checks, context) };
    });
  }
  accept(subject, target, input) { return this.#change(subject, target, 'accept', input); }
  decline(subject, target, input) { return this.#change(subject, target, 'decline', input); }
  reply(subject, target, input) { return this.#change(subject, target, 'reply', input); }
  block(subject, target, input) {
    if (exact(input, ['target'])) {
      const card = captureNearbyTarget(input.target);
      if (card.kind !== 'player') throw requestInput();
      return this.#run(subject, target, async account => {
        const player = await this.players.resolveForPlayerBlock(account, card);
        await this.blocks.block(account, player.accountId, player.point.displayName);
        return { blocked: true, id: card.listingId };
      });
    }
    if (!exact(input, ['id'])) throw requestInput();
    const id = input.id;
    return this.#run(subject, target, async account => {
      const { point, role } = await this.#owned(account, id), peer = role === 'sender' ? 'recipient' : 'sender';
      if (!point.actors[peer]) throw requestMissing();
      let alias = point.labels[peer].publicLabel ?? point.labels[peer].representationLabel ?? point.labels[peer].privateLabel;
      try { alias = cleanText(alias, 'Organizer name'); } catch { alias = 'Nearby request'; }
      await this.blocks.block(account, point.actors[peer].accountId, alias); return { blocked: true, id: point.id };
    });
  }
}
export function createNearbyRequestService({ appEnv, manifest, podPrivacyReady = false, accountHistory, competitions, registry, now = Date.now, cohortOnly = false } = {}) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !manifest || !podPrivacyReady) return null;
  const cohort = appEnv === 'staging';
  const fixed = manifestOf(manifest);
  if (!fixed || cohort && [fixed.accounts, fixed.pods, fixed.plans].some(values => values.size > nearbyStagingCohortLimit)
    || typeof now !== 'function' || typeof accountHistory?.existingAccount !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function'
    || !cohort && typeof accountHistory?.store?.queryNearbyArea !== 'function' || typeof registry?.saveNearbyRequest !== 'function'
    || typeof competitions?.observeScope !== 'function' || typeof competitions?.identity !== 'function' || typeof competitions?.directory !== 'function') return null;
  return new NearbyRequestService({ appEnv, manifest: fixed, accountHistory, competitions, registry, now, cohortOnly: cohort });
}
