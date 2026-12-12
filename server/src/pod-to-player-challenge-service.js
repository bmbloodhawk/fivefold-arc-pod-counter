import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { cleanText, competitionError, digest, podRepresentationRevision } from './competition-values.js';
import { podOwnership } from './pod-ownership.js';
import { challengeGeneration, challengeMembershipEpoch, challengeRestricted } from './pod-scoped-challenge-values.js';
import { capturePodToPlayerHandoff, capturePodToPlayerHandoffAttempt, capturePodToPlayerConsentIdentity,
  capturePodToPlayerConsentAttempt, podToPlayerContactId, podToPlayerHandoffId, handoffHash } from './pod-to-player-contact-values.js';
import { captureFriendlyChallengeIdentity, capturePodToPlayerChallengeIdentity, friendlyIdFor, friendlyRequestId,
  friendlyPodId, friendlyChallengeId, friendlyChallengeRef, friendlyReplies, friendlyReply, friendlyReplyIdFor } from './pod-friendly-challenge-values.js';
import { captureGroupText } from './pod-group-store.js';

const missing = () => competitionError('That Pod or group content is unavailable.', 404, 'GROUP_CONTENT_UNAVAILABLE');
const invalid = () => competitionError('Invalid group request.', 400, 'GROUP_CONTENT_INPUT');
const conflict = () => competitionError('Group access or content changed. Reopen the group before continuing.', 409, 'GROUP_CONTENT_CONFLICT');
const corrupt = () => competitionError('Group content is unavailable. Try again later.', 503, 'GROUP_CONTENT_STORAGE');
const replyLimit = () => competitionError('This challenge reached its reply limit.', 409, 'GROUP_CONTENT_LIMIT');
const plain = value => value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, fields) => plain(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const own = (value, key) => Object.hasOwn(value ?? {}, key) ? value[key] : undefined;
const nonce = bytes => randomBytes(bytes).toString('hex');
function admission(options) {
  if (!plain(options) || Object.keys(options).some(key => key !== 'allowNew')
    || Object.hasOwn(options, 'allowNew') && typeof options.allowNew !== 'boolean') throw invalid();
  return options.allowNew !== false;
}
const same = (a, b) => { if (!isDeepStrictEqual(a, b)) throw missing(); };
const receipt = (targetAccountId, data, action) => ({ targetAccountId, data, ...(action ? { action } : {}) });
function context(input) {
  if (!exact(input, ['sourcePodId', 'planId', 'planRevision'])
    || typeof input.sourcePodId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(input.sourcePodId)
    || typeof input.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(input.planId)
    || !Number.isInteger(input.planRevision) || input.planRevision < 1 || input.planRevision > 128) throw invalid();
  return { sourcePodId: input.sourcePodId, planId: input.planId, planRevision: input.planRevision };
}
function code(value, approval = false) {
  if (typeof value !== 'string' || !(approval ? /^ta1\.[a-f0-9]{64}\.[a-f0-9]{64}$/ : /^tc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/).test(value)) throw missing();
  return value.split('.').slice(1);
}
function reference(input) {
  if (!exact(input, ['sourcePodId', 'contactId']) || typeof input.sourcePodId !== 'string'
    || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(input.sourcePodId) || typeof input.contactId !== 'string' || !/^[a-f0-9]{64}$/.test(input.contactId)) throw invalid();
  return { sourcePodId: input.sourcePodId, contactId: input.contactId };
}
function threadReference(input, fields) {
  if (!exact(input, fields) || !friendlyPodId(input.sourcePodId) || !friendlyChallengeId(input.id)) throw invalid();
  return { sourcePodId: input.sourcePodId, id: input.id };
}
const rowUnavailable = error => error?.code === 'GROUP_REGISTRY_CLOSED' || [403, 404].includes(error?.status)
  && ['GROUP_CONTENT_UNAVAILABLE', 'POD_DELETED', 'COMPETITION_NOT_FOUND', 'COMPETITION_ACCESS', 'IDENTITY_CLOSED'].includes(error?.code);
const sourceContext = source => ({ sourcePodId: source.podId, planId: source.planId, planRevision: source.planRevision });
const threadWitness = (authority, contactId, generation, label) => digest(['pod-to-player-thread-authority-v1', authority, contactId, generation, label]);
function sanitized(error) {
  if (error?.code === 'GROUP_CONTENT_CONFLICT') return conflict();
  if (error?.status === 403 || error?.status === 404 || error?.code === 'GROUP_REGISTRY_CLOSED' || error?.code === 'IDENTITY_CLOSED') return missing();
  return corrupt();
}
// The checksum detects accidental changes to a trusted prepared action. It is
// not authentication and these internal records must never become public bearer
// capabilities. A later transport must own deliberate intent and integrity.
function prepared(kind, actorTarget, fields) {
  const body = { kind, actorTarget, ...fields };
  return { ...body, fingerprint: digest(body) };
}
function captureAction(input, kind) {
  if (!['request', 'approval', 'disable', 'send'].includes(kind)) throw invalid();
  const fields = kind === 'request' ? ['source', 'attempt'] : kind === 'approval' ? ['requestCode', 'identity', 'attempt']
    : kind === 'send' ? ['source', 'approvalCode', 'authority', 'identity'] : ['identity', 'attempt'];
  if (!exact(input, ['kind', 'actorTarget', ...fields, 'fingerprint']) || input.kind !== kind || !account(input.actorTarget)) throw invalid();
  const body = { kind, actorTarget: input.actorTarget };
  if (kind === 'request') {
    body.source = capturePodToPlayerHandoff(input.source);
    body.attempt = capturePodToPlayerHandoffAttempt(input.attempt);
  } else if (kind === 'send') {
    body.source = capturePodToPlayerHandoff(input.source);
    code(input.approvalCode, true); body.approvalCode = input.approvalCode;
    if (!handoffHash(input.authority)) throw invalid();
    body.authority = input.authority;
    body.identity = capturePodToPlayerChallengeIdentity(input.identity);
    const { source, identity, authority, approvalCode } = body;
    const recipient = { kind: 'account', accountId: identity.recipient.accountId, subjectKey: identity.recipient.subjectKey };
    const [contactId, generation] = code(approvalCode, true);
    if (source.subjectKey !== digest(body.actorTarget) || source.podId !== identity.podId || source.memberId !== identity.sender.memberId
      || source.identityId !== identity.sender.identityId || source.subjectKey !== identity.sender.subjectKey
      || source.planId !== identity.planId || source.planRevision !== identity.planRevision
      || contactId !== podToPlayerContactId({ source, recipient })
      || identity.witness !== threadWitness(authority, contactId, generation, identity.recipient.privateLabel)) throw invalid();
  } else {
    if (kind === 'approval') { code(input.requestCode); body.requestCode = input.requestCode; }
    body.identity = capturePodToPlayerConsentIdentity(input.identity);
    body.attempt = capturePodToPlayerConsentAttempt(input.attempt);
    if (body.attempt.enabled !== (kind === 'approval') || kind === 'disable' && body.attempt.expectedVersion < 1) throw invalid();
  }
  if (digest(body) !== input.fingerprint) throw conflict();
  return { ...body, fingerprint: input.fingerprint };
}
// Shared only with the feature's opaque preparation adapter. This remains an
// internal schema, never an HTTP receipt or an authorization capability.
export { captureAction as capturePodToPlayerPreparedAction };
const completedConsent = (row, identity, attempt) => row?.version === attempt.expectedVersion + 1
  && isDeepStrictEqual(row.identity, identity) && ['privateLabel', 'enabled', 'authority', 'generation'].every(key => row[key] === attempt[key]);
function consentPredecessor(row, identity, attempt) {
  if (completedConsent(row, identity, attempt)) return;
  if ((row?.version ?? 0) !== attempt.expectedVersion || (row?.generation ?? null) !== attempt.expectedGeneration) throw conflict();
}
const sourceStamp = current => [current.source, current.authority, current.scopeVersion, current.preview, current.organizer];
const stamp = current => [sourceStamp(current), current.handoff.current, current.consent?.current ?? null];

// Feature core; public preparation records travel through its opaque adapter.
// Prepared approval and explicit Send are separate. Neither grants a seat,
// membership, Update, discovery or store capability.
export class PodToPlayerChallenges {
  constructor({ accountHistory, competitions, registry, invitationBlocks }) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.accounts = accountHistory; this.competitions = competitions;
    this.registry = registry; this.blocks = invitationBlocks;
  }
  async #run(subject, target, operation) {
    // Capture source failures separately so the canonical helper's final actor
    // failure wins, including when the source threw a falsy reason.
    const result = await this.authority.run(subject, target, {}, async actual => {
      try { return { outcome: await operation(actual) }; }
      catch (failure) { return { failed: true, failure }; }
    });
    if (result.data.failed) throw sanitized(result.data.failure);
    try {
      await result.data.outcome.verify();
      if (result.data.outcome.failed === true) throw result.data.outcome.failure;
      if (result.data.outcome.replyLimit !== true) return receipt(result.accountId, result.data.outcome.data, result.data.outcome.action);
    } catch (error) { throw sanitized(error); }
    // Only an actual reply-limit outcome that passed the final source/thread
    // fence may expose this semantic denial. Raw source errors stay sanitized.
    throw replyLimit();
  }
  async #source(input) {
    const { sourcePodId, planId, planRevision } = input;
    const plan = await this.registry.resolvePublished(sourcePodId, planId, undefined, true);
    if (!plan || plan.scope.kind !== 'meetup' || !account(plan.scope.ownerId)
      || plan.entry.revision !== planRevision || plan.entry.content.status !== 'scheduled'
      || !exact(plan.attendanceHost, ['id', 'epoch'])) throw missing();
    const organizer = plan.scope.ownerId;
    const identityId = await this.competitions.identity(organizer);
    const first = await this.competitions.observeScope('pod', sourcePodId);
    const directory = await this.competitions.directory(first, organizer);
    const scope = await this.competitions.observeScope('pod', sourcePodId);
    if (scope.version !== first.version) throw missing();
    const memberId = plan.attendanceHost.id, member = own(scope.members, memberId), subjectKey = digest(organizer);
    if (!member || member.id !== memberId || member.kind !== 'member' || member.status !== 'active'
      || member.identityId !== identityId || !own(directory.identities, identityId)
      || (!this.competitions.identityStore || Object.hasOwn(own(directory.identities, identityId), 'accountKey'))
        && own(directory.identities, identityId).accountKey !== subjectKey
      || own(directory.accounts, subjectKey) !== identityId || own(directory.closed, subjectKey)
      || own(directory.deletedScopes, sourcePodId) || member.scopedChallengeErased || challengeRestricted(member)) throw missing();
    if (member.scopedChallenge !== undefined && member.scopedChallenge !== null
      && (!exact(member.scopedChallenge, ['generation', 'restricted']) || typeof member.scopedChallenge.restricted !== 'boolean')) throw corrupt();
    const membershipEpoch = challengeMembershipEpoch(member), restriction = challengeGeneration(member);
    if (!Number.isSafeInteger(membershipEpoch) || membershipEpoch < 0 || plan.attendanceHost.epoch !== membershipEpoch
      || restriction !== null && (typeof restriction !== 'string' || !/^[a-f0-9]{32}$/.test(restriction))) throw missing();
    const policy = podOwnership(scope, directory), tenure = policy.tenures.get(memberId);
    if (policy.needsReview || policy.ownerId !== memberId || !Number.isSafeInteger(tenure?.order) || tenure.order < 0 || !Number.isFinite(tenure.since)) throw missing();
    const name = cleanText(scope.name, 'Pod name');
    if (name !== scope.name) throw corrupt();
    const representation = podRepresentationRevision(scope);
    const binding = [sourcePodId, memberId, identityId, subjectKey];
    const hostIncarnation = digest(['pod-to-player-host-incarnation-v1', binding, membershipEpoch]);
    const source = capturePodToPlayerHandoff({ kind: 'pod-to-player-handoff', podId: sourcePodId, memberId, identityId,
      subjectKey, direction: 'pod-to-player', hostIncarnation, planId, planRevision });
    const authority = digest(['pod-to-player-source-authority-v1',
      ['pod-to-player-handoff', ...binding, 'pod-to-player', hostIncarnation, planId, planRevision],
      [memberId, tenure.order, tenure.since], name, representation, restriction,
      [planId, planRevision, 'scheduled', memberId, membershipEpoch]]);
    const latestPlan = await this.registry.resolvePublished(sourcePodId, planId, undefined, true);
    if (!latestPlan) throw missing();
    same([plan.scope.ownerId, plan.entry.revision, plan.entry.content, plan.attendanceHost],
      [latestPlan.scope.ownerId, latestPlan.entry.revision, latestPlan.entry.content, latestPlan.attendanceHost]);
    if ((await this.competitions.observeScope('pod', sourcePodId)).version !== scope.version) throw missing();
    const { title, startsAt, timeZone, status } = plan.entry.content;
    return { source, authority, organizer, scopeVersion: scope.version,
      preview: { source: { name }, meetup: { title, startsAt, timeZone, status } } };
  }
  async #audience(input, options) {
    const current = await this.#source(input);
    if (options.sourceActor !== undefined && current.organizer !== options.sourceActor) throw missing();
    const handoff = await this.registry.preparePodToPlayerHandoff(current.source);
    if (options.requestCode !== undefined) {
      const saved = await this.registry.readPodToPlayerHandoff(...code(options.requestCode));
      same(saved.source, current.source); same(saved, handoff.current);
      if (saved.authority !== current.authority) throw missing();
    }
    let recipient = options.recipient;
    if (options.approvalCode !== undefined || options.thread !== undefined) {
      if (!handoff.current || handoff.current.authority !== current.authority) throw missing();
    }
    if (options.approvalCode !== undefined) {
      const saved = await this.registry.readPodToPlayerConsent(input.sourcePodId, ...code(options.approvalCode, true));
      same(saved.identity.source, current.source);
      if (saved.authority !== current.authority) throw missing();
      recipient = saved.identity.recipient.accountId;
      current.approval = saved;
    }
    if (options.thread !== undefined) {
      const point = options.thread, source = current.source;
      same([source.podId, source.memberId, source.identityId, source.subjectKey, source.planId, source.planRevision],
        [point.podId, point.sender.memberId, point.sender.identityId, point.sender.subjectKey, point.planId, point.planRevision]);
      recipient = point.recipient.accountId;
    }
    if (recipient !== undefined && (!account(recipient) || recipient === current.organizer)) throw missing();
    return { ...current, handoff, recipient };
  }
  async #bundle(input, options) {
    const current = await this.#audience(input, options), { recipient } = current;
    if (recipient !== undefined) {
      const identity = capturePodToPlayerConsentIdentity({ source: current.source,
        recipient: { kind: 'account', accountId: recipient, subjectKey: digest(recipient) } });
      current.consent = await this.registry.preparePodToPlayerConsent(identity);
      if (current.approval) same(current.approval, current.consent.current);
    }
    if (options.thread !== undefined) {
      const saved = current.consent.current, point = options.thread;
      if (!saved?.enabled || saved.authority !== current.authority || saved.privateLabel !== point.recipient.privateLabel
        || point.witness !== threadWitness(current.authority, podToPlayerContactId(saved.identity), saved.generation, saved.privateLabel)) throw missing();
    }
    return current;
  }
  async #participants(current) {
    const { organizer, recipient } = current;
    for (const actual of recipient === undefined ? [organizer] : [organizer, recipient]) {
      if (await this.accounts.isAccountAvailable(actual) !== true) throw missing();
      if (await this.registry.assertAccountLifetimesAvailable(actual) !== true) throw corrupt();
    }
    // Self was rejected before this helper (its self key is invalid).
    if (recipient !== undefined && await this.blocks.between(recipient, organizer) !== false) throw missing();
  }
  async #active(input, options = {}) {
    const thread = options.thread !== undefined;
    const first = thread ? await this.#audience(input, options) : await this.#bundle(input, options);
    await this.#participants(first);
    const last = await this.#bundle(input, options);
    // The frozen thread witness pins consent; validate it after participant I/O.
    // Source/handoff snapshots and the caller's full final guard still apply.
    if (thread) { same(sourceStamp(first), sourceStamp(last)); same(first.handoff.current, last.handoff.current); }
    else same(stamp(first), stamp(last));
    return last;
  }
  #guard(current, read) { return async () => same(stamp(current), stamp(await read())); }
  async #requestContext(requestCode) {
    const saved = await this.registry.readPodToPlayerHandoff(...code(requestCode));
    return sourceContext(saved.source);
  }
  async preflight(subject, target, input) {
    const captured = context(input);
    return this.#run(subject, target, async actual => {
      const read = () => this.#active(captured, { sourceActor: actual }), current = await read();
      return { data: { preview: current.preview }, verify: this.#guard(current, read) };
    });
  }
  async prepareRequest(subject, target, input) {
    const captured = context(input);
    return this.#run(subject, target, async actual => {
      const read = () => this.#active(captured, { sourceActor: actual }), current = await read();
      const action = prepared('request', actual, { source: current.source,
        attempt: { authority: current.authority, secret: nonce(16), expectedVersion: current.handoff.expectedVersion } });
      return { data: { preview: current.preview }, action, verify: this.#guard(current, read) };
    });
  }
  async commitRequest(subject, target, input, options = {}) {
    const action = captureAction(input, 'request'), allowNew = admission(options);
    return this.#run(subject, target, async actual => {
      if (actual !== action.actorTarget) throw missing();
      const read = () => this.#active(sourceContext(action.source), { sourceActor: actual }), before = await read();
      same(before.source, action.source);
      if (before.authority !== action.attempt.authority) throw missing();
      const row = before.handoff.current, attempt = action.attempt;
      if ((row?.version ?? 0) !== attempt.expectedVersion
        && !(row?.version === attempt.expectedVersion + 1 && row.authority === attempt.authority && row.secret === attempt.secret)) throw conflict();
      if (!allowNew) {
        if (!row || row.authority !== attempt.authority) throw missing();
        const requestCode = `tc1.${podToPlayerHandoffId(action.source)}.${row.secret}`;
        return { data: { requestCode, preview: before.preview }, verify: this.#guard(before, read) };
      }
      const confirm = async () => { await this.#guard(before, read)(); return true; };
      const requestCode = await this.registry.mintPodToPlayerHandoff(action.source, attempt, confirm);
      const after = await this.#active(sourceContext(action.source), { sourceActor: actual, requestCode });
      same(sourceStamp(before), sourceStamp(after));
      return { data: { requestCode, preview: after.preview }, verify: this.#guard(after,
        () => this.#active(sourceContext(action.source), { sourceActor: actual, requestCode })) };
    });
  }
  async reviewRequest(subject, target, input) {
    if (!exact(input, ['requestCode'])) throw invalid();
    code(input.requestCode); const requestCode = input.requestCode;
    return this.#run(subject, target, async actual => {
      const captured = await this.#requestContext(requestCode), read = () => this.#active(captured, { requestCode, recipient: actual });
      const current = await read();
      return { data: { preview: current.preview }, verify: this.#guard(current, read) };
    });
  }
  async prepareApproval(subject, target, input) {
    if (!exact(input, ['requestCode', 'privateLabel', 'enabled']) || input.enabled !== true) throw invalid();
    code(input.requestCode);
    const requestCode = input.requestCode, privateLabel = input.privateLabel;
    if (cleanText(privateLabel, 'Private label', 24) !== privateLabel) throw invalid();
    return this.#run(subject, target, async actual => {
      const captured = await this.#requestContext(requestCode), read = () => this.#active(captured, { requestCode, recipient: actual });
      const current = await read(), { identity, expectedVersion, expectedGeneration } = current.consent;
      const attempt = capturePodToPlayerConsentAttempt({ privateLabel, enabled: true, authority: current.authority,
        generation: nonce(32), expectedVersion, expectedGeneration });
      return { data: { preview: current.preview }, action: prepared('approval', actual, { requestCode, identity, attempt }), verify: this.#guard(current, read) };
    });
  }
  async commitApproval(subject, target, input, options = {}) {
    const action = captureAction(input, 'approval'), allowNew = admission(options);
    return this.#run(subject, target, async actual => {
      if (actual !== action.actorTarget || action.identity.recipient.accountId !== actual) throw missing();
      const captured = sourceContext(action.identity.source), read = () => this.#active(captured, { requestCode: action.requestCode, recipient: actual });
      const before = await read(); same(before.source, action.identity.source);
      if (before.authority !== action.attempt.authority) throw missing();
      consentPredecessor(before.consent.current, action.identity, action.attempt);
      if (!allowNew) {
        const saved = before.consent.current;
        if (!completedConsent(saved, action.identity, action.attempt)) throw missing();
        const contactId = podToPlayerContactId(action.identity);
        return { data: { approvalCode: `ta1.${contactId}.${saved.generation}`, ownReference: { sourcePodId: captured.sourcePodId, contactId }, preview: before.preview },
          verify: this.#guard(before, read) };
      }
      const saved = await this.registry.savePodToPlayerConsent(action.identity, action.attempt, async () => {
        await this.#guard(before, read)(); return true;
      });
      if (!completedConsent(saved, action.identity, action.attempt)) throw corrupt();
      const after = await read(); same(sourceStamp(before), sourceStamp(after));
      if (!completedConsent(after.consent.current, action.identity, action.attempt)) throw missing();
      const contactId = podToPlayerContactId(action.identity);
      return { data: { approvalCode: `ta1.${contactId}.${saved.generation}`, ownReference: { sourcePodId: captured.sourcePodId, contactId }, preview: after.preview },
        verify: this.#guard(after, read) };
    });
  }
  async reviewApproval(subject, target, input) {
    if (!exact(input, ['sourcePodId', 'planId', 'planRevision', 'approvalCode'])) throw invalid();
    const captured = context({ sourcePodId: input.sourcePodId, planId: input.planId, planRevision: input.planRevision });
    code(input.approvalCode, true); const approvalCode = input.approvalCode;
    return this.#run(subject, target, async actual => {
      const read = () => this.#active(captured, { sourceActor: actual, approvalCode }), current = await read();
      return { data: { preview: current.preview, privateLabel: current.approval.privateLabel }, verify: this.#guard(current, read) };
    });
  }
  #sendIdentity(current, requestId) {
    const { podId, memberId, identityId, subjectKey, planId, planRevision } = current.source;
    const sender = { podId, memberId, identityId, subjectKey }, approved = current.approval;
    const contactId = podToPlayerContactId(approved.identity);
    return capturePodToPlayerChallengeIdentity({ podId, id: friendlyIdFor(podId, sender, requestId, 'pod-to-player'), planId, planRevision,
      witness: threadWitness(current.authority, contactId, approved.generation, approved.privateLabel), sender,
      recipient: { ...approved.identity.recipient, privateLabel: approved.privateLabel }, requestId, direction: 'pod-to-player', actingSourcePodId: podId });
  }
  async prepareSend(subject, target, input) {
    if (!exact(input, ['sourcePodId', 'planId', 'planRevision', 'approvalCode', 'requestId']) || !friendlyRequestId(input.requestId)) throw invalid();
    const captured = context({ sourcePodId: input.sourcePodId, planId: input.planId, planRevision: input.planRevision });
    code(input.approvalCode, true); const approvalCode = input.approvalCode, requestId = input.requestId;
    return this.#run(subject, target, async actual => {
      const read = () => this.#active(captured, { sourceActor: actual, approvalCode }), current = await read();
      const identity = this.#sendIdentity(current, requestId);
      return { data: { preview: current.preview, privateLabel: current.approval.privateLabel },
        action: prepared('send', actual, { source: current.source, approvalCode, authority: current.authority, identity }), verify: this.#guard(current, read) };
    });
  }
  async commitSend(subject, target, input, options = {}) {
    const action = captureAction(input, 'send'), allowNew = admission(options);
    return this.#run(subject, target, async actual => {
      if (actual !== action.actorTarget) throw missing();
      const read = () => this.#active(sourceContext(action.source), { sourceActor: actual, approvalCode: action.approvalCode }), current = await read();
      same(current.source, action.source);
      if (current.authority !== action.authority) throw missing();
      same(this.#sendIdentity(current, action.identity.requestId), action.identity);
      let point;
      if (allowNew) point = await this.registry.createApprovedPodToPlayerChallenge(action.identity, async () => {
        await this.#guard(current, read)(); return true;
      });
      else {
        const admitted = await this.registry.inspectFriendlyChallenge(action.identity.podId, action.identity.id);
        if (admitted.state !== 'open') throw missing();
        same(captureFriendlyChallengeIdentity(admitted), action.identity);
        point = await this.registry.readFriendlyChallenge(action.identity.podId, action.identity.id);
      }
      if (point.state !== 'open') throw missing();
      same(captureFriendlyChallengeIdentity(point), action.identity);
      const verify = async () => {
        await this.#guard(current, read)();
        await this.#threadFence(action.identity, 'open');
      };
      await verify();
      return { data: { sourcePodId: point.podId, id: point.id }, verify };
    });
  }
  async #threadFence(identity, state) {
    const observed = await this.registry.inspectFriendlyChallenge(identity.podId, identity.id);
    if (observed.state !== state) throw missing();
    same(captureFriendlyChallengeIdentity(observed), identity);
    await this.registry.assertFriendlyChallengeReference(identity, 'sender');
    await this.registry.assertFriendlyChallengeReference(identity, 'recipient');
    await this.registry.confirmFriendlyChallengeState({ ...identity, state });
  }
  async #threadAdmission(actual, ref, allowDeclined = false, expectedRef) {
    const observed = await this.registry.inspectFriendlyChallenge(ref.sourcePodId, ref.id);
    if (observed.direction !== 'pod-to-player' || observed.state !== 'open' && !(allowDeclined && observed.state === 'declined')) throw missing();
    const identity = capturePodToPlayerChallengeIdentity(captureFriendlyChallengeIdentity(observed));
    const role = actual === identity.recipient.accountId && digest(actual) === identity.recipient.subjectKey ? 'recipient'
      : digest(actual) === identity.sender.subjectKey ? 'sender' : null;
    if (!role) throw missing();
    if (expectedRef !== undefined) same(friendlyChallengeRef(identity, role), expectedRef);
    const read = () => this.#active(sourceContext(identity), { thread: identity, ...(role === 'sender' ? { sourceActor: actual } : {}) });
    const current = await read();
    await this.#threadFence(identity, observed.state);
    return { identity, role, current, read, state: observed.state };
  }
  async #verifyThread(admitted, state = admitted.state) {
    await this.#guard(admitted.current, admitted.read)();
    await this.#threadFence(admitted.identity, state);
  }
  #threadPreview(admitted) {
    return { sourcePodId: admitted.identity.podId, id: admitted.identity.id, role: admitted.role, preview: admitted.current.preview,
      ...(admitted.role === 'sender' ? { privateLabel: admitted.identity.recipient.privateLabel } : {}) };
  }
  async #thread(subject, target, input, operation, allowNew = true) {
    const ref = threadReference(input, ['sourcePodId', 'id', ...(operation === 'open' ? [] : ['requestId']), ...(operation === 'reply' ? ['text'] : [])]);
    const requestId = input.requestId, text = operation === 'reply' ? captureGroupText(input.text) : undefined;
    if (operation !== 'open' && !friendlyRequestId(requestId) || operation === 'reply' && text !== input.text) throw invalid();
    return this.#run(subject, target, async actual => {
      const admitted = await this.#threadAdmission(actual, ref, operation === 'decline');
      if (operation === 'decline' && admitted.role !== 'recipient') throw missing();
      const reading = operation === 'open' || operation === 'reply' && !allowNew;
      try {
        let point;
        try {
          point = reading ? await this.registry.readAdmittedPodToPlayerChallenge(admitted.identity)
            : await this.registry.changeApprovedPodToPlayerChallenge({ ...admitted.identity, state: admitted.state },
              { operation, role: admitted.role, requestId, ...(operation === 'reply' ? { text } : {}) }, async () => {
                await this.#verifyThread(admitted); return true;
              });
        } catch (error) {
          if (operation === 'reply' && allowNew && error?.status === 409 && error?.code === 'GROUP_CONTENT_LIMIT') {
            return { replyLimit: true, verify: () => this.#verifyThread(admitted) };
          }
          throw error;
        }
        same(captureFriendlyChallengeIdentity(point), admitted.identity);
        if (operation !== 'decline' && point.state !== 'open') throw missing();
        if (operation === 'reply' && !allowNew) {
          const saved = point.replies?.[friendlyReplyIdFor(point.id, admitted.role, requestId)];
          if (!saved) throw missing();
          if (saved.text !== text) throw conflict();
        }
        // Reads/replies use #run's final fence after its canonical actor waits.
        if (operation === 'decline') await this.#verifyThread(admitted, point.state);
        const data = operation === 'open' ? { ...this.#threadPreview(admitted), replies: friendlyReplies(point, admitted.role) }
          : operation === 'reply' ? { ...ref, reply: friendlyReply(point, admitted.role, requestId) } : { ...ref, declined: true };
        return { data, verify: () => this.#verifyThread(admitted, point.state) };
      } catch (error) {
        // Definitive unavailability already denies disclosure. Other read
        // failures still need the terminal proof before exposing their error.
        if (!reading || sanitized(error).code === 'GROUP_CONTENT_UNAVAILABLE') throw error;
        return { failed: true, failure: error, verify: () => this.#verifyThread(admitted) };
      }
    });
  }
  open(subject, target, input) { return this.#thread(subject, target, input, 'open'); }
  async addReply(subject, target, input, options = {}) { return this.#thread(subject, target, input, 'reply', admission(options)); }
  decline(subject, target, input) { return this.#thread(subject, target, input, 'decline'); }
  async #pendingActor(actual) {
    if (await this.accounts.isAccountAvailable(actual) !== true) throw missing();
    if (await this.registry.assertAccountLifetimesAvailable(actual) !== true) throw corrupt();
  }
  async pending(subject, target, input) {
    if (!exact(input, ['limit', 'cursor']) || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 8
      || input.cursor !== null && (typeof input.cursor !== 'string' || input.cursor.length > 1400)) throw invalid();
    const captured = { limit: input.limit, cursor: input.cursor };
    return this.#run(subject, target, async actual => {
      const page = await this.registry.listPodToPlayerChallengeReferences(actual, captured), candidates = [];
      for (const ref of page.items) {
        const input = { sourcePodId: ref.role === 'recipient' ? ref.sourcePodId : ref.podId, id: ref.challengeId };
        try { candidates.push({ ref, input, admitted: await this.#threadAdmission(actual, input, false, ref) }); }
        catch (error) {
          if (!rowUnavailable(error)) throw error;
          // A peer/source can retire one row. Observed own retirement must
          // escape the row omission and deny the entire page.
          await this.#pendingActor(actual);
        }
      }
      // Populate safe rows only AFTER the canonical actor helper's final waits.
      // Finalize this original bounded candidate set; never refill or rescan it.
      const data = { items: [], nextCursor: page.nextCursor };
      return { data, verify: async () => {
        const items = [];
        for (const candidate of candidates) {
          await this.#pendingActor(actual);
          try {
            const latest = await this.#threadAdmission(actual, candidate.input, false, candidate.ref);
            same(stamp(candidate.admitted.current), stamp(latest.current));
            same(candidate.admitted.identity, latest.identity);
            await this.#verifyThread(latest);
            items.push(this.#threadPreview(latest));
          } catch (error) {
            if (!rowUnavailable(error)) throw error;
            await this.#pendingActor(actual);
          }
        }
        data.items = items;
      } };
    });
  }
  async #owned(ref, actual) {
    // Exact own-reference resolution intentionally has one unavailable outcome
    // for absent, corrupt, closed and non-owned data. Actor-helper failures are
    // outside this boundary and retain their canonical account outcomes.
    const resolve = async () => {
      try { return await this.registry.readOwnPodToPlayerConsent(ref, actual); }
      catch { throw missing(); }
    };
    const first = await resolve();
    if (await this.accounts.isAccountAvailable(actual) !== true) throw missing();
    if (await this.registry.assertAccountLifetimesAvailable(actual) !== true) throw corrupt();
    const last = await resolve();
    same(first, last); return last;
  }
  async prepareDisable(subject, target, input) {
    const ref = reference(input);
    return this.#run(subject, target, async actual => {
      const read = () => this.#owned(ref, actual), row = await read();
      const attempt = capturePodToPlayerConsentAttempt({ privateLabel: row.privateLabel, enabled: false, authority: row.authority,
        generation: nonce(32), expectedVersion: row.version, expectedGeneration: row.generation });
      return { data: {}, action: prepared('disable', actual, { identity: row.identity, attempt }), verify: async () => same(row, await read()) };
    });
  }
  async commitDisable(subject, target, input) {
    const action = captureAction(input, 'disable');
    return this.#run(subject, target, async actual => {
      if (actual !== action.actorTarget || action.identity.recipient.accountId !== actual) throw missing();
      const ref = { sourcePodId: action.identity.source.podId, contactId: podToPlayerContactId(action.identity) };
      const read = () => this.#owned(ref, actual), before = await read();
      same(before.identity, action.identity);
      if (before.privateLabel !== action.attempt.privateLabel || before.authority !== action.attempt.authority) throw conflict();
      consentPredecessor(before, action.identity, action.attempt);
      const saved = await this.registry.disableOwnPodToPlayerConsent(action.identity, action.attempt, async () => {
        same(before, await read()); return true;
      });
      if (!completedConsent(saved, action.identity, action.attempt)) throw corrupt();
      const after = await read(); same(after, saved);
      return { data: { disabled: true }, verify: async () => same(after, await read()) };
    });
  }
}
