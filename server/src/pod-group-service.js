import { ExistingAccountAuthority } from './existing-account-authority.js';
import { captureMemberLive } from './pod-group-registry.js';
import { captureGroupHistory, captureGroupStage, captureGroupChange, captureGroupIdChange, captureGroupId, captureGroupScope, captureGroupRemoval, captureGroupFeed, captureGroupComments, captureGroupDiscussions } from './pod-group-store.js';

const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const statusByCode = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_SERVICE_INPUT: 400, GROUP_SERVICE_UNAVAILABLE: 503, GROUP_RESPONSE_UNAVAILABLE: 409,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_ERASED: 409,
  GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503, GROUP_CONTENT_LIMIT: 409,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
};
const messages = {
  400: 'Invalid group request.', 403: 'You do not have access to this Pod.',
  404: 'That Pod or group content is unavailable.',
  409: 'Group access or content changed. Reopen the group before continuing.',
  503: 'Group access is unavailable. Try again later.',
};
function safeFailure(error) {
  let code;
  try { code = error?.code; } catch { /* Dependency errors are not response data. */ }
  if (typeof code !== 'string' || !Object.hasOwn(statusByCode, code)) code = 'GROUP_SERVICE_UNAVAILABLE';
  const status = statusByCode[code];
  return Object.assign(new Error(code === 'GROUP_RESPONSE_UNAVAILABLE'
    ? 'The change may have been saved, but its content is no longer available. Check its status before retrying the original request.' : messages[status]), { status, code });
}
const invalid = () => safeFailure({ code: 'GROUP_SERVICE_INPUT' });
function fields(input, required, optional = []) {
  if (!plain(input) || required.some(key => !Object.hasOwn(input, key))
    || Object.keys(input).some(key => !required.includes(key) && !optional.includes(key))) throw invalid();
  return input;
}
const unavailableAuthor = 'Pod member unavailable';
const formerAuthor = 'Former Pod member';
const isFormer = member => member.status === 'left' || member.status === 'removed';
function row(entry, accountId, admin) {
  const isMine = entry.ownerId === accountId;
  const edit = isMine && entry.revision < 128;
  return { id: entry.id, kind: entry.kind, ...(entry.kind === 'comment' ? { parentId: entry.parentId } : {}), isMine, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    revision: entry.revision, content: structuredClone(entry.content), author: { label: entry.author.label },
    actions: { edit, cancel: edit && entry.kind === 'meetup' && entry.content.status === 'scheduled', remove: isMine || admin } };
}

// Unused internal boundary. The caller supplies a VERIFIED provider subject.
// These are finite source observations, not an atomic permission/storage commit.
export class PodGroupService {
  constructor({ accountHistory, competitions, registry } = {}) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    if (['identity', 'readScope', 'member', 'participantDirectory', 'name'].some(key => typeof competitions?.[key] !== 'function')
      || ['prepareMemberHistory', 'prepareMemberMutation', 'projectMemberAuthors', 'finalizeMemberResponse', 'resolvePublished', 'stage', 'publish', 'revise', 'readPublished'].some(key => typeof registry?.[key] !== 'function')) {
      throw new TypeError('Group service requires current Pod authority and registered content.');
    }
    this.competitions = competitions; this.registry = registry;
  }

  async #member(accountId, podId, literalOwner) {
    const identityId = await this.competitions.identity(accountId);
    // Canonical readScope can complete existing deleted-Pod directory repair.
    const scope = await this.competitions.readScope('pod', podId);
    // Scope I/O can outlive closure or replacement of the canonical identity.
    if (await this.competitions.identity(accountId) !== identityId) throw safeFailure({ code: 'COMPETITION_ACCESS' });
    const member = this.competitions.member(scope, identityId, { admin: literalOwner !== undefined && literalOwner !== accountId });
    return { scope, member };
  }

  async #authorIdentity(owner) {
    try { return await this.competitions.identity(owner); }
    catch (error) {
      if (error?.status === 403 && ['COMPETITION_ACCESS', 'IDENTITY_CLOSED'].includes(error.code)) return null;
      throw error;
    }
  }

  async #captureAuthors(owners, requester, { scope, member: viewer }) {
    const witnesses = new Map();
    const participants = [];
    const roster = Object.values(scope.members);
    for (const owner of owners) {
      const identityId = await this.#authorIdentity(owner);
      if (owner === requester && identityId !== viewer.identityId) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      const member = identityId && roster.find(row => row.kind === 'member' && row.identityId === identityId);
      const witness = { identityId: null, participantId: null, label: null };
      if (member && (member.status === 'active' || isFormer(member))) {
        witness.identityId = identityId;
        witness.participantId = member.id;
        participants.push(member.id);
      }
      witnesses.set(owner, witness);
    }
    if (participants.length) {
      const directory = await this.competitions.participantDirectory(scope, null, participants);
      for (const witness of witnesses.values()) {
        if (!witness.participantId) continue;
        if (!Object.hasOwn(directory.identities, witness.identityId)) {
          witness.identityId = null;
          witness.participantId = null;
          continue;
        }
        const member = scope.members[witness.participantId];
        const alias = directory.aliases[`${scope.id}_${member.id}`];
        if (alias?.identityId === witness.identityId && typeof alias.name === 'string' && alias.name.length) {
          witness.label = this.competitions.name(directory, scope.id, member);
        }
      }
    }
    return witnesses;
  }

  async #confirmAuthors(witnesses, requester, { scope, member: viewer }, denyRequester) {
    const labels = new Map();
    try {
      for (const [owner, witness] of witnesses) {
        const member = scope.members[witness.participantId];
        let label = unavailableAuthor;
        if (witness.identityId !== null) {
          const identity = owner === requester ? viewer.identityId : await this.#authorIdentity(owner);
          if (identity === witness.identityId && member?.kind === 'member'
            && member.identityId === identity && (member.status === 'active' || isFormer(member))) {
            label = witness.label ?? (isFormer(member) ? formerAuthor : unavailableAuthor);
          }
        }
        labels.set(owner, label);
      }
    } finally {
      // A foreign lookup can outlast the viewer's membership observation. Check
      // the fixed viewer last, including on an empty page or a failed lookup.
      if (await this.#authorIdentity(requester) !== viewer.identityId) throw denyRequester();
    }
    return labels;
  }

  async #run(subject, target, podId, capture, purpose, operation, format, controls = {}) {
    let viewerIdentity;
    const observe = controls.observe ?? (async current => {
      const checked = await this.#member(current, podId);
      viewerIdentity ??= checked.member.identityId;
      if (checked.member.identityId !== viewerIdentity) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      return checked;
    });
    const asFailure = error => {
      const safe = safeFailure(error);
      if (purpose === 'remove' && safe.status === 503) safe.message = 'Removal may have applied. Check the same item before retrying its removal.';
      return safe;
    };
    let accountId, result, finalMembership, failure, failed = false;
    try {
      const completed = await this.authority.run(subject, target, { capture }, async current => {
        accountId = current;
        await observe(current);
        let data, sourceFailure, sourceFailed = false;
        try { data = await operation(current); } catch (error) { sourceFailure = error; sourceFailed = true; }
        // Access loss supersedes both stale payloads and source errors, even falsy ones.
        const membership = await observe(current);
        if (sourceFailed) throw sourceFailure;
        if (purpose === 'remove') return data;
        return this.registry.projectMemberAuthors(current, podId, purpose, data,
          owners => this.#captureAuthors(owners, current, membership), controls.parentId, controls.liveBinding);
      });
      result = completed.data;
    } catch (error) { failure = asFailure(error); failed = true; }
    if (accountId !== undefined) {
      try {
        // AccountHistory final observations also await. Recheck membership after them.
        finalMembership = await observe(accountId);
      } catch (error) {
        if (!failed || !failure.code.startsWith('ACCOUNT_')) { failure = asFailure(error); failed = true; }
      }
    }
    if (failed) throw failure;
    // A later Pod retention error cannot override an observed requester denial.
    let finalAccessFailure;
    const denyRequester = () => {
      finalAccessFailure = safeFailure({ code: 'COMPETITION_ACCESS' });
      return finalAccessFailure;
    };
    // Account and trailing canonical-member observations have finished. Finalize
    // the original response using metadata only; never fetch fresh payload here.
    try { result = controls.finalize
      ? await controls.finalize(accountId, result)
      : await this.registry.finalizeMemberResponse(accountId, podId, purpose, result,
        witnesses => this.#confirmAuthors(witnesses, accountId, finalMembership, denyRequester), controls.parentId, controls.liveBinding); }
    catch (error) {
      // This handle was prepared internally from a valid public request. An
      // invalid final receipt is an unknown source outcome, not a caller error.
      const safe = finalAccessFailure ?? asFailure(error);
      throw purpose === 'remove' && safe.status === 400 ? asFailure({ code: 'GROUP_CONTENT_STORAGE' }) : safe;
    }
    // No awaited enrichment after the final gates; raw author/scope data stays internal.
    return { targetAccountId: accountId, data: format(result, accountId, finalMembership.member.role === 'admin') };
  }

  async #challengeIdentities(ids) {
    if (this.competitions.identityStore) {
      for (const id of new Set(ids)) if (!await this.competitions.identityStore.profile(id)) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      return;
    }
    // Known identities point directly to their hashed account binding. Never
    // search accounts backwards or acquire aliases to authorize a recipient.
    const directory = await this.competitions.directory();
    for (const id of new Set(ids)) {
      const profile = directory.identities[id];
      if (!profile) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      const key = profile.accountKey;
      if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
      if (directory.closed[key] || directory.accounts[key] !== id) throw safeFailure({ code: 'COMPETITION_ACCESS' });
    }
  }

  async #challenge(subject, target, input, change) {
    fields(input, ['podId', 'planId', 'planRevision', ...(change ? ['operation', 'expectedVersion', 'requestId'] : [])], ['memberId']);
    const { podId, planId, planRevision, memberId, operation, expectedVersion, requestId } = input;
    const organizer = Object.hasOwn(input, 'memberId');
    const id = captureGroupId({ podId, id: planId });
    if (id.kind !== 'meetup' || !Number.isInteger(planRevision) || planRevision < 1 || planRevision > 128
      || organizer && (typeof memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(memberId))
      || change && (!['allow', 'invite', 'interested', 'decline', 'withdraw'].includes(operation)
        || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId))) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    if (change && (organizer ? operation !== 'invite' : operation === 'invite')) throw safeFailure({ code: 'COMPETITION_ACCESS' });
    const denied = () => safeFailure({ code: 'COMPETITION_ACCESS' });
    const epoch = member => {
      const value = member?.membershipRevision === undefined ? 0 : member.membershipRevision;
      if (!Number.isSafeInteger(value) || value < 0) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
      return value;
    };
    const active = member => member?.kind === 'member' && member.status === 'active';
    let viewer, initialScope, literalScope, placement, binding, context;
    const checkViewer = checked => {
      const value = { identity: checked.member.identityId, id: checked.member.id, epoch: epoch(checked.member) };
      if (!viewer) { viewer = value; initialScope = checked.scope; }
      else if (viewer.identity !== value.identity || viewer.id !== value.id || viewer.epoch !== value.epoch) throw denied();
    };
    const checkMembers = scope => {
      const host = scope.members[binding.hostId], recipient = scope.members[binding.memberId];
      if (!active(host) || host.identityId !== binding.hostIdentity || epoch(host) !== binding.hostEpoch
        || !active(recipient) || recipient.identityId !== binding.memberIdentity || epoch(recipient) !== binding.memberEpoch) throw denied();
    };
    const observe = async current => {
      const checked = await this.#member(current, podId); checkViewer(checked);
      if (!literalScope) return;
      try {
        const hostIdentity = await this.competitions.identity(literalScope.ownerId);
        const host = Object.values(checked.scope.members).find(row => row.identityId === hostIdentity);
        const recipient = checked.scope.members[organizer ? memberId : viewer.id];
        if (!active(host) || !active(recipient) || host.id === recipient.id || hostIdentity === recipient.identityId
          || organizer && (literalScope.ownerId !== current || viewer.identity !== hostIdentity)
          || !organizer && (literalScope.ownerId === current || recipient.identityId !== viewer.identity)) throw denied();
        const next = { hostId: host.id, hostIdentity, hostEpoch: epoch(host), memberId: recipient.id,
          memberIdentity: recipient.identityId, memberEpoch: epoch(recipient) };
        if (!binding) {
          binding = next;
          // A held plan lookup cannot adopt a membership that rejoined while it waited.
          checkMembers(initialScope);
          context = Object.freeze({ podId, planId, planRevision, memberId: binding.memberId, hostEpoch: binding.hostEpoch, memberEpoch: binding.memberEpoch,
            ...(change ? { operation, expectedVersion, requestId } : {}) });
        } else if (Object.keys(binding).some(key => binding[key] !== next[key])) throw denied();
        await this.#challengeIdentities([hostIdentity, recipient.identityId]);
        if (await this.competitions.identity(literalScope.ownerId) !== hostIdentity) throw denied();
        const final = await this.#member(current, podId); checkViewer(final); checkMembers(final.scope);
      } finally {
        // Requester closure outranks an interrupted foreign identity observation.
        if (await this.competitions.identity(current) !== viewer.identity) throw denied();
      }
    };
    let accountId, result, failure, failed = false;
    const purpose = change ? 'change' : 'read';
    try {
      const completed = await this.authority.run(subject, target, { capture: false }, async current => {
        accountId = current; await observe(current);
        try {
          const found = await this.registry.resolvePublished(podId, planId);
          if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
          if (found.scope.podId !== podId || found.scope.kind !== 'meetup' || found.entry.id !== planId || found.entry.kind !== 'meetup'
            || found.entry.ownerId !== found.scope.ownerId || found.placement?.id !== planId || typeof found.placement.key !== 'string') throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
          literalScope = captureGroupScope(found.scope); placement = Object.freeze({ ...found.placement });
          await observe(current);
          if (found.entry.revision !== planRevision) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
          if (found.entry.content.status !== 'scheduled') throw safeFailure({ code: 'GROUP_CONTENT_ERASED' });
          // Lookup waits cannot authorize a write to a replaced frozen account.
          const executed = await this.authority.run(subject, target, { capture: false }, async actor => {
            await observe(actor);
            let saved, sourceFailure, sourceFailed = false;
            try { saved = change ? await this.registry.changePlanParticipant(context, placement, !organizer && operation === 'allow' ? actor : undefined)
              : await this.registry.readPlanParticipant(context, placement); }
            catch (error) { sourceFailure = error; sourceFailed = true; }
            await observe(actor);
            if (sourceFailed) throw sourceFailure;
            return this.registry.prepareMemberPlanParticipant(actor, purpose, context, placement, saved);
          });
          return executed.data;
        } catch (error) { await observe(current); throw error; }
      });
      result = completed.data;
    } catch (error) { failure = safeFailure(error); failed = true; }
    if (accountId !== undefined) {
      try { await observe(accountId); }
      catch (error) { if (!failed || !failure.code.startsWith('ACCOUNT_')) { failure = safeFailure(error); failed = true; } }
    }
    if (failed) throw failure;
    try { result = await this.registry.finalizeMemberPlanParticipant(accountId, purpose, context, result); }
    catch (error) { const safe = safeFailure(error); throw safe.status === 400 ? safeFailure({ code: 'GROUP_CONTENT_STORAGE' }) : safe; }
    if (!plain(result) || Object.keys(result).length !== 2 || !['none', 'available', 'invited', 'interested', 'declined', 'withdrawn'].includes(result.state)
      || !Number.isSafeInteger(result.version) || result.version < 0) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
    const concealed = organizer && ['none', 'declined', 'withdrawn'].includes(result.state);
    return { targetAccountId: accountId, data: { podId, planId, planRevision, memberId: binding.memberId,
      state: concealed ? 'none' : result.state, version: concealed ? 0 : result.version } };
  }
  async challengeState(subject, target, input) { return this.#challenge(subject, target, input, false); }
  async changeChallenge(subject, target, input) { return this.#challenge(subject, target, input, true); }

  async #history(subject, target, input, capture) {
    fields(input, ['podId'], ['limit', 'cursor', 'direction']);
    const { podId, ...page } = input;
    const options = captureGroupHistory(podId, page);
    return this.#run(subject, target, podId, capture, 'history', accountId => this.registry.prepareMemberHistory(accountId, podId, options),
      (saved, accountId, admin) => ({ podId, entries: saved.entries.map(entry => row(entry, accountId, admin)), nextCursor: saved.nextCursor }));
  }
  async open(subject, input) { return this.#history(subject, undefined, input, true); }
  async history(subject, target, input) { return this.#history(subject, target, input, false); }

  async authorizeLive(subject, target, input) {
    const value = captureMemberLive(input);
    return this.#run(subject, target, value.podId, false, 'live-authorize',
      accountId => this.registry.prepareMemberLiveAuthorization(accountId, value), () => ({ podId: value.podId }),
      { parentId: value.parentId, liveBinding: JSON.stringify(value) });
  }
  async liveEntry(subject, target, input) {
    const value = captureMemberLive(input, true);
    return this.#run(subject, target, value.podId, false, 'live-entry',
      accountId => this.registry.prepareMemberLiveEntry(accountId, value),
      (saved, accountId, admin) => ({ podId: value.podId, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), entry: saved.removed === true
        ? { id: saved.id, kind: saved.kind, removed: true } : row(saved, accountId, admin) }),
      { parentId: value.parentId, liveBinding: JSON.stringify(value) });
  }

  async #feed(subject, target, input, capture, comments = false) {
    fields(input, comments ? ['podId', 'parentId'] : ['podId'], capture ? ['limit'] : ['limit', 'cursor']);
    const { podId, parentId, ...page } = input;
    const options = comments ? captureGroupComments(podId, parentId, page) : captureGroupFeed(podId, page);
    const purpose = comments ? 'comments' : 'feed';
    return this.#run(subject, target, podId, capture, purpose,
      accountId => comments ? this.registry.prepareMemberComments(accountId, podId, parentId, options)
        : this.registry.prepareMemberFeed(accountId, podId, options),
      (saved, accountId, admin) => ({ podId, ...(comments ? { parentId, parentRemoved: saved.parentRemoved } : {}),
        entries: saved.entries.map(entry => entry.removed === true ? { id: entry.id, kind: 'post', removed: true } : row(entry, accountId, admin)),
        nextCursor: saved.nextCursor }), comments ? { parentId } : {});
  }
  async openFeed(subject, input) { return this.#feed(subject, undefined, input, true); }
  async feed(subject, target, input) { return this.#feed(subject, target, input, false); }
  async comments(subject, target, input) { return this.#feed(subject, target, input, false, true); }
  async #discussions(subject, target, input, capture) {
    fields(input, ['podId'], capture ? ['limit'] : ['limit', 'cursor']);
    const { podId, ...page } = input, options = captureGroupDiscussions(podId, page);
    return this.#run(subject, target, podId, capture, 'discussions', accountId => this.registry.prepareMemberDiscussions(accountId, podId, options),
      (saved, accountId, admin) => ({ podId, entries: saved.entries.map(entry => entry.removed === true
        ? { id: entry.id, kind: entry.kind, removed: true } : row(entry, accountId, admin)), nextCursor: saved.nextCursor }));
  }
  async openDiscussions(subject, input) { return this.#discussions(subject, undefined, input, true); }
  async discussions(subject, target, input) { return this.#discussions(subject, target, input, false); }

  async #create(subject, target, input, feed) {
    fields(input, ['podId', 'kind', 'createRequestId', 'content'], feed ? ['parentId'] : []);
    if (!(feed ? ['post', 'comment'] : ['message', 'meetup']).includes(input.kind)) throw invalid();
    if (feed && Object.hasOwn(input, 'parentId') !== (input.kind === 'comment')) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, kind, createRequestId, content, parentId } = input;
    const captured = captureGroupStage({ podId, kind, createRequestId, ownerId: target, ...(parentId === undefined ? {} : { parentId }) }, content);
    return this.#run(subject, target, podId, false, 'create', async accountId => {
      const scope = { ...captured.scope, ownerId: accountId };
      const staged = await this.registry.stage(scope, captured.content);
      await this.#member(accountId, podId);
      const published = await this.registry.publish(scope, staged.revision);
      return this.registry.prepareMemberMutation(accountId, 'create', scope, published);
    }, (saved, accountId, admin) => ({ podId, ...(kind === 'comment' ? { parentId } : {}), entry: row(saved, accountId, admin) }));
  }
  async create(subject, target, input) { return this.#create(subject, target, input, false); }
  async createFeed(subject, target, input) { return this.#create(subject, target, input, true); }

  async #reviseById(subject, target, input, cancel, feed = false) {
    fields(input, ['podId', 'id', 'requestId', 'expectedRevision'], [...(cancel ? [] : ['content']), ...(feed ? ['parentId'] : [])]);
    if (!cancel && !Object.hasOwn(input, 'content')) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, id, requestId, expectedRevision, parentId } = input;
    const captured = captureGroupIdChange({ podId, id, ...(parentId === undefined ? {} : { parentId }) }, { requestId, expectedRevision, ...(cancel ? {} : { content: input.content }) }, cancel);
    if (!(feed ? ['post', 'comment'] : ['message', 'meetup']).includes(captured.kind)) throw invalid();
    if (feed && Object.hasOwn(input, 'parentId') !== (captured.kind === 'comment')) throw invalid();
    return this.#run(subject, target, captured.podId, false, 'revise', async accountId => {
      const found = await this.registry.resolvePublished(captured.podId, captured.id, captured.parentId);
      if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      if (found.scope.podId !== captured.podId || found.entry.id !== captured.id
        || found.scope.kind !== captured.kind || found.entry.kind !== captured.kind || found.scope.parentId !== captured.parentId
        || found.entry.parentId !== captured.parentId) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
      if (found.scope.ownerId !== accountId || found.entry.ownerId !== accountId) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      // Cancellation derives fields from this exact revision. Never apply an older
      // snapshot to a caller's future revision; +1 only permits an exact retry,
      // whose request/revision/content proof remains owned by the point store.
      if (cancel && found.entry.revision !== captured.change.expectedRevision
        && found.entry.revision !== captured.change.expectedRevision + 1) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
      const change = { ...captured.change, ...(cancel ? { content: { ...found.entry.content, status: 'cancelled' } } : {}) };
      let operation;
      try {
        operation = captureGroupChange(found.scope, change, found.placement);
        // ID controls must not opt into the compatible raw-scope fallback.
        if (!operation.placement) throw new TypeError('ID revision requires placement evidence.');
      }
      catch { throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' }); }
      await this.#member(accountId, captured.podId);
      const revised = await this.registry.revise(operation.scope, operation.change, operation.placement);
      return this.registry.prepareMemberMutation(accountId, 'revise', operation.scope, revised);
    }, (saved, accountId, admin) => ({ podId: captured.podId, ...(captured.kind === 'comment' ? { parentId: captured.parentId } : {}), entry: row(saved, accountId, admin) }));
  }
  async reviseOwnById(subject, target, input) { return this.#reviseById(subject, target, input, false); }
  async cancelOwnById(subject, target, input) { return this.#reviseById(subject, target, input, true); }
  async editFeed(subject, target, input) { return this.#reviseById(subject, target, input, false, true); }
  async #remove(subject, target, input, feed) {
    fields(input, ['podId', 'id'], feed ? ['parentId'] : []);
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const captured = captureGroupId(input);
    if (!(feed ? ['post', 'comment'] : ['message', 'meetup']).includes(captured.kind)) throw invalid();
    let literalScope;
    const observe = current => this.#member(current, captured.podId, literalScope?.ownerId);
    return this.#run(subject, target, captured.podId, false, 'remove', async accountId => {
      const found = await this.registry.resolveRemoval(captured.podId, captured.id, async value => {
        try {
          literalScope = captureGroupScope(value);
          if (literalScope.podId !== captured.podId || literalScope.kind !== captured.kind || literalScope.parentId !== captured.parentId) throw new TypeError();
        } catch { throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' }); }
        await observe(accountId);
      }, captured.parentId);
      if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      let operation;
      try {
        operation = captureGroupRemoval(found.scope, found.placement);
        if (operation.scope.podId !== captured.podId || operation.scope.kind !== captured.kind || operation.scope.parentId !== captured.parentId || operation.placement.id !== captured.id
          || literalScope && JSON.stringify(operation.scope) !== JSON.stringify(literalScope)) throw new TypeError();
        literalScope = operation.scope;
      } catch { throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' }); }
      // Lookup can outlive account replacement. Observe the same frozen target
      // again before the final fresh author/admin gate and source dispatch.
      const completed = await this.authority.run(subject, target, { capture: false }, async current => {
        await observe(current);
        let receipt, failure, failed = false;
        try { receipt = await this.registry.removePublished(operation.scope, operation.placement); }
        catch (error) { failure = error; failed = true; }
        await observe(current);
        if (failed) throw failure;
        return this.registry.prepareMemberRemoval(current, operation.scope, operation.placement, receipt);
      });
      return completed.data;
    }, saved => ({ podId: saved.podId, id: saved.id, ...(captured.kind === 'comment' ? { parentId: captured.parentId } : {}), removed: saved.removed }), {
      observe,
      finalize: (current, handle) => this.registry.finalizeMemberRemoval(current, captured.podId, 'remove', handle),
    });
  }
  async remove(subject, target, input) { return this.#remove(subject, target, input, false); }
  async removeFeed(subject, target, input) { return this.#remove(subject, target, input, true); }
  async reviseOwn(subject, target, input) {
    fields(input, ['podId', 'kind', 'createRequestId', 'requestId', 'expectedRevision', 'content']);
    if (!['message', 'meetup'].includes(input.kind)) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, kind, createRequestId, requestId, expectedRevision, content } = input;
    const captured = captureGroupChange({ podId, kind, createRequestId, ownerId: target }, { requestId, expectedRevision, content });
    return this.#run(subject, target, podId, false, 'revise', async accountId => {
      const scope = { ...captured.scope, ownerId: accountId };
      // An uncertain create can leave a staged record. Keep its exact retry viable.
      if (!await this.registry.readPublished(scope)) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      await this.#member(accountId, podId);
      const revised = await this.registry.revise(scope, captured.change);
      return this.registry.prepareMemberMutation(accountId, 'revise', scope, revised);
    }, (saved, accountId, admin) => ({ podId, entry: row(saved, accountId, admin) }));
  }
}
