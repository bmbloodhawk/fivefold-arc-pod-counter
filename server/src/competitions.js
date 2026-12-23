import { randomBytes } from 'node:crypto';
import { beginReadInvalidation, invalidatePendingRead, watchPendingRead } from './pending-read.js';
import { coordinateCompetitionWrites } from './competition-write-coordinator.js';
import { cleanText, competitionError, competitionId as requiredId, digest, podRepresentationRevision } from './competition-values.js';
import { CompetitionDirectoryView } from './competition-directory-view.js';
import { CompetitionTableClaims } from './competition-table-claims.js';
import { podOwnership, applyPodOwnership, requirePodOwner } from './pod-ownership.js';
export { cleanText, competitionError, digest } from './competition-values.js';
const blankDirectory = () => ({ schemaVersion: 1, accounts: {}, identities: {}, closed: {}, deletedScopes: {}, aliases: {}, scopes: {}, tables: {} });
const normalizeDirectory = input => ({ ...blankDirectory(), ...(input || {}) });
const array = value => Array.isArray(value) ? value.filter(item => item != null) : Object.values(value || {});
function normalizeScope(input) {
  const scope = structuredClone(input);
  for (const key of ['members', 'invites', 'tables', 'games', 'standings', 'joinRequests']) scope[key] ||= {};
  scope.audit = array(scope.audit); scope.rounds = array(scope.rounds);
  for (const table of Object.values(scope.tables)) {
    table.seats = Object.fromEntries(Object.entries(table.seats || {}).filter(([, seat]) => seat));
    table.captures ||= {};
    for (const command of Object.values(table.captures)) {
      command.seats = array(command.seats); command.eligibleIds = array(command.eligibleIds);
    }
  }
  for (const game of Object.values(scope.games)) {
    game.revisions = array(game.revisions); game.ratingChanges = array(game.ratingChanges);
    game.eligibleIds = array(game.eligibleIds); game.seats = array(game.seats);
    game.original = { winnerId: null, inferredOrder: null, ...game.original };
  }
  for (const round of scope.rounds) round.assignments = array(round.assignments);
  return scope;
}
export const scopePath = (kind, id) => `competitions/${kind === 'pod' ? 'pods' : 'tournaments'}/${id}.json`;
const directoryPath = 'competitions/directory.json';
function directoryIdentity(identity, closed) {
  if (closed || !identity) throw competitionError('You do not have access to this group.', 403, 'COMPETITION_ACCESS');
  return identity;
}
const active = member => member?.status === 'active';
// Removed members need an admin invite issued after this cutoff. No valid
// invite can exceed this value, so earlier writers also enforce the ban.
const banCutoff = Number.MAX_SAFE_INTEGER;
const banned = member => member?.status === 'removed' && member.removedVersion === banCutoff;
const podVisibilities = ['private', 'hidden', 'public'];
const visibilityUnavailable = () => competitionError('Pod visibility settings are unavailable.', 503, 'POD_VISIBILITY_UNAVAILABLE');

// Absence on a legacy scope is private. A public scope must prove when its
// current opening began. A hidden interval permanently retires older listings.
export function podVisibility(scope) {
  const { visibility = 'private', publicFromVersion, hiddenSinceVersion, version } = scope;
  const validBoundary = value => Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(version) && value <= version;
  if (!podVisibilities.includes(visibility)
    || (visibility === 'public' ? !validBoundary(publicFromVersion) : publicFromVersion !== undefined)
    || visibility === 'hidden' && hiddenSinceVersion === undefined
    || hiddenSinceVersion !== undefined && (!validBoundary(hiddenSinceVersion) || scope.visibility === undefined
      || visibility === 'public' && hiddenSinceVersion >= publicFromVersion)) throw visibilityUnavailable();
  return visibility;
}
// Each actual change replaces the unread set in the same scope write. Only
// the latest version is needed because its value is the current visibility.
function visibilityNotice(scope, member) {
  const version = scope.visibilityNotices?.[member.id];
  if (version === undefined) return {};
  if (!Number.isSafeInteger(version) || version < 1 || version > scope.version) throw visibilityUnavailable();
  return { visibilityNotice: { visibility: podVisibility(scope), version } };
}
function clearVisibilityNotice(scope, member) {
  if (!scope.visibilityNotices) return;
  delete scope.visibilityNotices[member.id];
  if (!Object.keys(scope.visibilityNotices).length) delete scope.visibilityNotices;
}
function podHistoryPolicy(scope) {
  if (scope.historyPolicy === undefined || scope.historyPolicy === 'full') return 'full';
  if (scope.historyPolicy === 'since-joining') return scope.historyPolicy;
  throw competitionError('Pod history settings are unavailable.', 503, 'POD_HISTORY_UNAVAILABLE');
}
const POD_CONTENT_ERASE_LIMIT = 20;
const podDeletionUnavailable = () => competitionError('Pod deletion could not be confirmed. Try again.', 503, 'POD_DELETION_UNAVAILABLE');
const exactFields = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));

// Numerical scope records never contain account IDs, names, or correction free
// text. The optional identity store selects scoped storage during integration;
// deployment keeps the legacy default until the compatible-writer rollout gate.
export class Competitions {
  constructor({ store, now = () => Date.now(), createId = () => randomBytes(18).toString('base64url'), identityStore = null,
    scopeStore = null, createPartitionedGroups = Boolean(scopeStore), podOwnershipEnabled = false,
    podPolicyWritesEnabled = true, podContentEraser = null } = {}) {
    if (!store?.read || !store?.update) throw new TypeError('Competition storage requires conditional updates.');
    this.store = coordinateCompetitionWrites(store); this.now = now; this.createId = createId;
    if (podContentEraser !== null && typeof podContentEraser?.erasePod !== 'function') throw new TypeError('Pod content cleanup requires an erasePod method.');
    this.podContentEraser = podContentEraser;
    this.identityStore = identityStore;
    if (scopeStore && !identityStore) throw new TypeError('Partitioned group control requires scoped identities.');
    this.scopeStore = scopeStore;
    this.podOwnershipEnabled = Boolean(podOwnershipEnabled && !identityStore && !scopeStore);
    this.podPolicyWritesEnabled = podPolicyWritesEnabled === true;
    this.createPartitionedGroups = createPartitionedGroups;
    this.directoryView = identityStore ? new CompetitionDirectoryView({ store: this.store, identities: identityStore }) : null;
    this.tableClaims = identityStore ? new CompetitionTableClaims({ store: this.store }) : null;
    this.directoryContexts = new WeakMap();
  }

  async directory(scope, auth, options) {
    if (!this.directoryView) return normalizeDirectory(await this.store.read(directoryPath));
    const directory = await this.directoryView.read(scope, auth, options);
    this.directoryContexts.set(directory, { scopeId: scope.id, auth, options, complete: true,
      identities: new Set(Object.values(scope.members || {}).map(member => member.identityId).filter(Boolean)) });
    return directory;
  }
  async scopeDirectory(kind, id, auth, options) { return this.directory(await this.readScope(kind, id), auth, options); }
  async participantDirectory(scope, auth, participantIds) {
    const members = Object.fromEntries(participantIds.filter(id => scope.members[id]).map(id => [id, scope.members[id]]));
    const directory = await this.directory({ ...scope, members }, auth, { participantIds });
    if (this.directoryView) this.directoryContexts.get(directory).complete = false;
    return directory;
  }
  assertDirectory(scope, directory) {
    const context = this.directoryContexts.get(directory);
    if (!context?.complete) return;
    if (context.scopeId !== scope.id) throw new TypeError('A scoped identity view belongs to a different group.');
    if (Object.values(scope.members).some(member => member.identityId && !context.identities.has(member.identityId))) {
      throw Object.assign(new Error('The group roster changed during setup.'), { staleDirectory: { directory, scope } });
    }
  }
  async changeDirectory(change) {
    if (this.identityStore) throw new TypeError('Scoped storage does not allow global directory mutations.');
    return normalizeDirectory(await this.store.update(directoryPath, current => change(structuredClone(normalizeDirectory(current)))));
  }
  async identity(accountId, createName) {
    if (!accountId) throw competitionError('Sign in to join a Pod.', 401, 'SIGN_IN_REQUIRED');
    if (this.identityStore) {
      if (createName !== undefined) return this.identityStore.identity(accountId, createName);
      const id = await this.identityStore.lookup(accountId);
      if (!id) throw competitionError('You do not have access to this group.', 403, 'COMPETITION_ACCESS');
      return id;
    }
    const key = digest(accountId);
    if (createName !== undefined) {
      cleanText(createName, 'Your name');
      const id = `identity_${this.createId()}`;
      const dir = await this.changeDirectory(directory => {
        if (directory.closed[key]) throw competitionError('This account’s group data was removed. Sign out and sign in again.', 403, 'IDENTITY_CLOSED');
        if (!directory.accounts[key]) {
          directory.accounts[key] = id;
          directory.identities[id] = { accountKey: key };
        }
        return directory;
      });
      return dir.accounts[key];
    }
    // A binding is assigned once. Erasure permanently closes the key and
    // removes the binding in one write. Either observation can deny access.
    const [identity, closed] = await Promise.all([
      this.store.read(`competitions/directory/accounts/${key}.json`),
      this.store.read(`competitions/directory/closed/${key}.json`),
    ]);
    return directoryIdentity(identity, closed);
  }
  // One observation of the shared directory. Scoped identities must continue
  // through their own lookup and participant-directory paths.
  async sharedIdentityView(projection) {
    if (this.identityStore) return null;
    const directory = projection && this.store.readIdentityDirectory
      ? normalizeDirectory(await this.store.readIdentityDirectory(directoryPath, projection))
      : await this.directory();
    return { directory, identity: accountId => {
      const key = digest(accountId);
      return directoryIdentity(directory.accounts[key], directory.closed[key]);
    } };
  }

  async setAlias(identityId, scopeId, participantId, name) {
    if (this.identityStore) return this.identityStore.setAlias(identityId, scopeId, participantId, name);
    const text = cleanText(name, 'Your name');
    await this.changeDirectory(directory => {
      if (directory.deletedScopes[scopeId]) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
      if (!directory.identities[identityId]) throw competitionError('Account data was removed.', 403, 'IDENTITY_CLOSED');
      directory.aliases[`${scopeId}_${participantId}`] = { identityId, name: text };
      (directory.scopes[identityId] ??= {})[scopeId] = true;
      return directory;
    });
  }
  async setGuestAlias(scopeId, participantId, name, { identityId = null, ...options } = {}) {
    return this.setGuestAliases(scopeId, [{ participantId, identityId, name }], options);
  }
  async setGuestAliases(scopeId, entries, { actorIdentityId = null, preserveExisting = false } = {}) {
    const names = entries.map(entry => ({ ...entry, name: cleanText(entry.name, 'Guest name'), identityId: entry.identityId || null }));
    if (this.directoryView) {
      if (actorIdentityId && !await this.identityStore.profile(actorIdentityId)) throw competitionError('Account data was removed.', 403, 'IDENTITY_CLOSED');
      return Promise.all(names.map(({ participantId, identityId, name }) => this.directoryView.setGuestAlias(scopeId, participantId, name, { identityId, preserveExisting })));
    }
    return this.changeDirectory(directory => {
      if (directory.deletedScopes[scopeId]) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
      if (actorIdentityId && !directory.identities[actorIdentityId]) throw competitionError('Account data was removed.', 403, 'IDENTITY_CLOSED');
      for (const { participantId, identityId, name } of names) {
        const key = `${scopeId}_${participantId}`;
        if (!preserveExisting || !directory.aliases[key]) directory.aliases[key] = {
          identityId, name: identityId && !directory.identities[identityId] ? 'Deleted member' : name,
        };
      }
      return directory;
    });
  }
  async tableBinding(key, directory) {
    return this.tableClaims ? this.tableClaims.read(key) : (directory || await this.directory()).tables[key] || null;
  }
  async claimTable(key, binding, { guard, actorIdentityId, intent } = {}) {
    if (this.tableClaims) {
      if (!actorIdentityId) return this.tableClaims.claim(key, binding, { guard });
      const ticket = await this.identityStore.beginTableClaim(actorIdentityId, key, binding, { intent, guard });
      await this.tableClaims.reserve(key, binding, { ...ticket, guard });
      const decision = await this.identityStore.commitTableClaim(ticket, { guard });
      const result = await this.tableClaims.publish(key, binding, decision);
      await this.identityStore.finishTableClaim(decision);
      return result;
    }
    await this.changeDirectory(directory => {
      guard?.();
      if (directory.deletedScopes[binding.id]) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
      const current = directory.tables[key];
      if (current && (current.kind !== binding.kind || current.id !== binding.id)) throw competitionError('This Table already belongs to another competition.', 409, 'TABLE_ALREADY_LINKED');
      if (actorIdentityId && !directory.identities[actorIdentityId]) throw competitionError('Account data was removed.', 403);
      directory.tables[key] = binding; return directory;
    });
    return binding;
  }
  name(directory, scopeId, member) {
    return directory.aliases[`${scopeId}_${member.id}`]?.name || (member.kind === 'guest' ? 'Guest' : 'Deleted member');
  }
  async readScope(kind, id) {
    if (!['pod', 'tournament'].includes(kind)) throw competitionError('Unknown competition kind.');
    const scope = await this.store.read(scopePath(kind, requiredId(id)));
    if (kind === 'pod' && scope?.deleted) {
      if (!this.identityStore && !this.scopeStore) await this.#finishPodDeletion(id);
      throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
    }
    if (!scope && this.scopeStore) return normalizeScope(await this.scopeStore.read(kind, id));
    if (!scope) throw competitionError('That private group or event is unavailable.', 404, 'COMPETITION_NOT_FOUND');
    return normalizeScope(scope);
  }
  async observeScope(kind, id) {
    if (!['pod', 'tournament'].includes(kind)) throw competitionError('Unknown competition kind.');
    const scope = await this.store.read(scopePath(kind, requiredId(id)));
    if (kind === 'pod' && scope?.deleted) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
    const value = scope === null && this.scopeStore ? await this.scopeStore.observe(kind, id) : scope;
    if (value === null) throw competitionError('That private group or event is unavailable.', 404, 'COMPETITION_NOT_FOUND');
    if (!value || value.id !== id || value.kind !== kind || !Number.isSafeInteger(value.version) || value.version < 1
      || !value.members || typeof value.members !== 'object' || Array.isArray(value.members))
      throw competitionError('Stored competition control is inconsistent.', 503, 'COMPETITION_STORAGE_CONFLICT');
    if (kind === 'pod' && value.deleted) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
    return normalizeScope(value);
  }
  async changeScope(kind, id, change, options = {}) {
    const path = scopePath(kind, requiredId(id));
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        if (this.scopeStore && !await this.store.read(path)) {
          const accountId = typeof options.auth === 'string' ? options.auth : options.auth?.accountId;
          const actorIdentityId = options.actorIdentityId || (accountId ? await this.identity(accountId) : undefined);
          return normalizeScope(await this.scopeStore.change(kind, id, change, { ...options, actorIdentityId }));
        }
        return normalizeScope(await this.store.update(path, current => {
          if (!current) throw competitionError('That private group or event is unavailable.', 404, 'COMPETITION_NOT_FOUND');
          if (current.deleted) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
          const next = normalizeScope(current);
          if (change(next) === false) return current;
          next.version++;
          return next;
        }));
      } catch (error) {
        const stale = error.staleDirectory, context = stale && this.directoryContexts.get(stale.directory);
        if (!context || context.scopeId !== id) throw error;
        const fresh = await this.directory(stale.scope, context.auth, context.options);
        Object.assign(stale.directory, fresh);
        this.directoryContexts.set(stale.directory, this.directoryContexts.get(fresh));
      }
    }
    throw competitionError('The group roster is changing. Review it and try again.', 409, 'ROSTER_CHANGED');
  }
  async changePodChallengeAccess(id, change) {
    // The same CAS arbitrates membership, roles and challenge authority.
    // Keep ordinary Pod and gameplay revision numbers independent.
    return this.store.update(scopePath('pod', requiredId(id)), current => {
      if (!current || current.deleted) throw competitionError('That Pod or group content is unavailable.', 404, 'GROUP_CONTENT_UNAVAILABLE');
      const next = structuredClone(current);
      change(next);
      next.scopedChallengeVersion = (current.scopedChallengeVersion ?? 0) + 1;
      return next;
    });
  }
  async createScope(kind, id, create, options = {}) {
    const path = scopePath(kind, requiredId(id));
    if (this.scopeStore && this.createPartitionedGroups) {
      const existing = await this.store.read(path);
      if (existing) { create(existing); throw competitionError('That private group or event already exists.', 409); }
      return this.scopeStore.create(kind, id, create(null), options);
    }
    return this.store.update(path, create);
  }
  member(scope, identityId, { admin = false } = {}) {
    const member = Object.values(scope.members).find(item => item.identityId === identityId);
    const canAdminEvent = scope.kind === 'tournament' && member?.status === 'left' && member.role === 'admin';
    if ((!active(member) && !canAdminEvent) || (admin && member.role !== 'admin')) {
      throw competitionError(admin ? 'An active admin is required.' : 'You are not an active member.', 403, 'COMPETITION_ACCESS');
    }
    return member;
  }
  audit(scope, action, actorId, targetId = null) {
    scope.audit.push({ action, actorId, targetId, at: this.now() });
  }
  podDto(scope, directory, identityId) {
    const me = this.member(scope, identityId);
    const ownership = this.podOwnershipEnabled ? podOwnership(scope, directory) : null;
    // A paused writer must still validate and enforce the stored settings.
    const visibility = podVisibility(scope), historyPolicy = podHistoryPolicy(scope);
    const moderation = member => member.role === 'member' && member.moderator === true && active(member)
      && directory.identities[member.identityId] ? { moderator: true } : {};
    const canReviewBan = member => me.role === 'admin' && member?.kind === 'member' && directory.identities[member.identityId];
    const members = Object.values(scope.members).filter(member => member.kind !== 'guest').map(member => ({
      ...(banned(member) && canReviewBan(member) ? { banned: true } : {}),
      id: member.id, name: this.name(directory, scope.id, member), role: member.role, ...moderation(member),
      status: directory.identities[member.identityId] ? member.status : 'deleted',
      ...(scope.standings?.[member.id] || { rating: 1000, gamesPlayed: 0, ratedGames: 0, wins: 0, provisional: true }),
    })).sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
    return {
      id: scope.id, kind: 'pod', name: scope.name, createdAt: scope.createdAt, version: scope.version,
      me: me.id, role: me.role, ...moderation(me), members,
      ...(this.podPolicyWritesEnabled ? { visibility, historyPolicy,
        ...(ownership?.ownerId === me.id && visibility === 'public' ? { publicFromVersion: scope.publicFromVersion } : {}),
      } : { podPolicyWritesEnabled: false }),
      ...visibilityNotice(scope, me), historyRestricted: me.historyFromVersion !== undefined,
      ...(ownership ? { ownerId:ownership.ownerId, nextOwnerId:ownership.nextOwnerId,
        ownershipNeedsReview:ownership.needsReview, canManageAdmins:ownership.ownerId===me.id, canDelete:ownership.ownerId===me.id } : {}),
      audit: scope.audit.slice(-30).filter(item => !['member_banned', 'member_unbanned'].includes(item.action)
        || canReviewBan(scope.members[item.targetId])).map(item => ({ ...item,
        actor: this.name(directory, scope.id, scope.members[item.actorId] || { id: item.actorId }),
      })),
      pendingGames: scope.storageFormat ? scope.pendingGames : Object.values(scope.games).filter(game => !game.revisions.length).length,
    };
  }

  async createPod(accountId, { name, displayName, requestId } = {}) {
    const title = cleanText(name, 'Pod name'); const memberName = cleanText(displayName, 'Your name');
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\w-]{8,100}$/.test(requestId))) {
      throw competitionError('Use a valid Pod creation request identifier.');
    }
    const identityId = await this.identity(accountId, memberName);
    let id = `pod_${this.createId()}`; let memberId = `member_${this.createId()}`;
    let receipt;
    // The deployed legacy store reserves retries with aliases in one conditional
    // directory write. Native creation keeps its existing path; keyed recovery
    // must be implemented or explicitly rejected before enabling that rollout.
    if (requestId !== undefined && !this.identityStore && !this.scopeStore) {
      const key = digest(requestId), requestHash = digest({ name: title, displayName: memberName });
      const candidate = { id, memberId, requestHash, createdAt: this.now(), creationId: digest([identityId, requestId]) };
      const directory = await this.changeDirectory(current => {
        const identity = current.identities[identityId];
        if (!identity || current.closed[digest(accountId)] || current.accounts[digest(accountId)] !== identityId) {
          throw competitionError('Account data was removed.', 403, 'IDENTITY_CLOSED');
        }
        const existing = identity.podCreations?.[key];
        if (existing && existing.requestHash !== requestHash) {
          throw competitionError('That creation request was already used with different Pod details.', 409, 'POD_CREATE_RETRY_CONFLICT');
        }
        if (existing) {
          if (current.deletedScopes[existing.id]) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
          return current;
        }
        (identity.podCreations ??= {})[key] = candidate;
        current.aliases[`${id}_${memberId}`] = { identityId, name: memberName };
        (current.scopes[identityId] ??= {})[id] = true;
        return current;
      });
      receipt = directory.identities[identityId].podCreations[key];
      ({ id, memberId } = receipt);
    } else {
      await this.setAlias(identityId, id, memberId, memberName);
    }
    await this.createScope('pod', id, current => {
      if (current?.deleted) throw competitionError('That Pod was deleted.', 404, 'POD_DELETED');
      if (current && receipt && current.creationId === receipt.creationId) return current;
      if (current) throw competitionError('Please try creating that Pod again.', 409);
      return {
        schemaVersion: 1, id, kind: 'pod', name: title, visibility: 'private', representationRevision: 0, createdAt: receipt?.createdAt ?? this.now(), version: 1,
        ...(receipt ? { creationId: receipt.creationId } : {}),
        ...(this.podOwnershipEnabled ? { ownerId:memberId } : {}),
        members: { [memberId]: { id: memberId, identityId, kind: 'member', role: 'admin', status: 'active', joinedAt: receipt?.createdAt ?? this.now(),
          ...(this.podOwnershipEnabled ? { adminOrder:0, adminSince:receipt?.createdAt ?? this.now() } : {}) } },
        invites: {}, tables: {}, games: {}, standings: {}, audit: [],
      };
    }, { actorIdentityId: identityId });
    return this.getPod(accountId, id);
  }
  async getPod(accountId, id) {
    const identityId = await this.identity(accountId);
    // The directory read can outlast the viewer’s role or membership. Pin the
    // identity before reading the scope, when we do not yet know its member ID.
    const finish = watchPendingRead(this.store, [accountId, id, id + '/' + identityId, id + '/visibility', id + '/notice/' + identityId]);
    try {
      const scope = await this.readScope('pod', id); const directory = await this.directory(scope, accountId);
      if (!directory.identities[identityId]) throw competitionError('Account data was removed.', 403);
      return this.podDto(scope, directory, identityId);
    } finally {
      if (finish()) throw competitionError('Pod access changed. Open the Pod again.', 403, 'COMPETITION_ACCESS');
    }
  }
  async deletePod(accountId, id, input = {}) {
    if (this.identityStore || this.scopeStore) throw competitionError('Pod deletion is not available with this storage format.', 501);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'confirmationName')) {
      throw competitionError('Confirm deletion with the current Pod name.');
    }
    const confirmationName = cleanText(input.confirmationName, 'Pod name');
    const identityId = await this.identity(accountId);
    const directory = this.podOwnershipEnabled ? await this.directory() : null;
    await this.store.update(scopePath('pod', requiredId(id)), current => {
      if (!current) throw competitionError('That private group or event is unavailable.', 404, 'COMPETITION_NOT_FOUND');
      if (current.deleted) return current;
      const scope = normalizeScope(current);
      const me = this.member(scope, identityId, { admin: true });
      if (this.podOwnershipEnabled) requirePodOwner(podOwnership(scope, directory), me.id);
      if (confirmationName !== scope.name) throw competitionError('Type the current Pod name to confirm deletion.');
      if (Object.values(scope.tables).some(table => Object.values(table.captures).some(command => command.status === 'accepted'))) {
        throw competitionError('Finish active Pod games before deleting. If a game just finished, open its history and try again.', 409, 'POD_GAME_ACTIVE');
      }
      // Keep only a nonpersonal marker so stale writers cannot restore the Pod.
      return { schemaVersion: 1, id, kind: 'pod', deleted: true, deletedAt: this.now() };
    });
    invalidatePendingRead(this.store, id);
    await this.#finishPodDeletion(id);
    return { deleted: true };
  }
  async #erasePodContent(id) {
    let erased;
    try {
      const marker = await this.store.read(scopePath('pod', id));
      if (!exactFields(marker, ['schemaVersion', 'id', 'kind', 'deleted', 'deletedAt'])
        || marker.schemaVersion !== 1 || marker.id !== id || marker.kind !== 'pod' || marker.deleted !== true
        || !Number.isSafeInteger(marker.deletedAt) || marker.deletedAt < 0) throw podDeletionUnavailable();
      // One registry batch per repair call; its permanent fences/progress own resumption.
      const result = await this.podContentEraser.erasePod(id, { limit: POD_CONTENT_ERASE_LIMIT });
      if (!exactFields(result, ['erased']) || typeof result.erased !== 'boolean') throw podDeletionUnavailable();
      erased = result.erased;
    } catch { throw podDeletionUnavailable(); }
    if (!erased) throw competitionError('Pod deletion is still removing its content. Try again.', 409, 'POD_DELETION_PENDING');
  }
  async #finishPodDeletion(id) {
    // Supply cleanup on every deletion/repair instance before social exposure,
    // independently of navigation/write flags. No seam preserves legacy behavior.
    if (this.podContentEraser) await this.#erasePodContent(id);
    try {
      await this.store.update(directoryPath, current => {
        if (current?.deletedScopes?.[id]) return current;
        const directory = structuredClone(normalizeDirectory(current));
        directory.deletedScopes[id] = true;
        for (const key of Object.keys(directory.aliases)) if (key.startsWith(id + '_')) delete directory.aliases[key];
        for (const memberships of Object.values(directory.scopes)) delete memberships[id];
        for (const [key, binding] of Object.entries(directory.tables)) {
          if (binding.kind === 'pod' && binding.id === id) delete directory.tables[key];
        }
        return directory;
      });
    } catch (error) {
      if (this.podContentEraser) throw podDeletionUnavailable();
      throw error;
    }
  }
  async list(accountId, { previewPods } = {}) {
    // First-time account users have no memberships; reads never create an identity.
    if (!accountId) return { pods: [], tournaments: [] };
    const result = { pods: [], tournaments: [] };
    // Account erasure retires directory access but leaves anonymous seats.
    // Watch from the first lookup through the last scope without extra reads.
    const notices = this.podPolicyWritesEnabled && !previewPods;
    const finishAccount = notices ? watchPendingRead(this.store, [accountId]) : null;
    const pending = [];
    try {
      const directory = this.identityStore ? null : await this.directory();
      const identityId = this.identityStore ? await this.identityStore.lookup(accountId) : directory.accounts[digest(accountId)];
      if (!identityId || (directory && !directory.identities[identityId])) return { pods: [], tournaments: [] };
      const scopes = this.identityStore ? await this.identityStore.memberships(identityId) : Object.keys(directory.scopes[identityId] || {});
      const candidates = previewPods ? scopes.filter(id => id.startsWith('pod_')) : scopes;
      if (previewPods) result.hasMore = candidates.length > previewPods;
      for (const id of previewPods ? candidates.slice(0, previewPods) : candidates) {
        const kind = id.startsWith('pod_') ? 'pod' : 'tournament';
        let scope, row;
        if (kind === 'pod' && notices) {
          const finish = watchPendingRead(this.store, [id, id + '/' + identityId, id + '/visibility', id + '/notice/' + identityId]);
          pending.push(() => { if (finish() && row) delete row.visibilityNotice; });
        }
        try { scope = previewPods ? await this.observeScope(kind, id) : await this.readScope(kind, id); }
        catch (error) { if (error.status === 404) continue; throw error; }
        const me = Object.values(scope.members).find(item => item.identityId === identityId
          && (kind === 'pod' ? active(item) : ['active', 'pending', 'left'].includes(item.status)));
        if (!me) continue;
        row = { id, kind, name: scope.name, role: me.role, status: scope.status || 'active',
          ...(kind === 'pod' && notices ? visibilityNotice(scope, me) : {}) };
        result[kind === 'pod' ? 'pods' : 'tournaments'].push(row);
      }
    } finally {
      for (const finish of pending) finish();
      if (finishAccount?.()) for (const row of result.pods) delete row.visibilityNotice;
    }
    return result;
  }

  parseInvite(token) {
    if (typeof token !== 'string' || token.length > 240) throw competitionError('That invite is unavailable.', 404);
    const [kind, id, secret, extra] = token.split('.');
    if (extra || !['pod', 'tournament'].includes(kind) || !id || !secret || !/^[\w-]+$/.test(secret)) {
      throw competitionError('That invite is unavailable.', 404);
    }
    return { kind, id: requiredId(id), secretHash: digest(secret) };
  }
  validInvite(scope, secretHash) {
    const invite = Object.values(scope.invites).find(item => item.secretHash === secretHash);
    const inviter = scope.members[invite?.by];
    const hostWhoStoppedPlaying = scope.kind === 'tournament' && inviter?.role === 'admin' && inviter.status === 'left';
    if (!invite || invite.revoked || invite.expiresAt <= this.now() || (!active(inviter) && !hostWhoStoppedPlaying)) {
      throw competitionError('That invite has expired or was revoked.', 404, 'INVITE_UNAVAILABLE');
    }
    return invite;
  }
  async invite(accountId, kind, id) {
    const identityId = await this.identity(accountId);
    const inviteId = `invite_${this.createId()}`;
    const secret = randomBytes(24).toString('base64url');
    const expiresAt = this.now() + 7 * 86_400_000;
    await this.changeScope(kind, id, scope => {
      const me = this.member(scope, identityId, { admin: kind === 'tournament' });
      scope.invites[inviteId] = { id: inviteId, secretHash: digest(secret), by: me.id,
        adminIssued: me.role === 'admin', issuedVersion: scope.version, createdAt: this.now(), expiresAt };
    }, { actorIdentityId: identityId });
    return { id: inviteId, token: `${kind}.${id}.${secret}`, expiresAt };
  }
  async listInvites(accountId, kind, id) {
    const identityId = await this.identity(accountId); const scope = await this.readScope(kind, id);
    const directory = await this.directory(scope, accountId);
    if (!directory.identities[identityId]) throw competitionError('Account data was removed.', 403, 'COMPETITION_ACCESS');
    const me = this.member(scope, identityId, { admin: kind === 'tournament' });
    const invites = Object.values(scope.invites).filter(row => me.role === 'admin' || row.by === me.id).map(row => {
      const issuer = scope.members[row.by];
      const available = issuer && directory.identities[issuer.identityId]
        && (active(issuer) || (kind === 'tournament' && issuer.role === 'admin' && issuer.status === 'left'));
      return { id: row.id, issuer: this.name(directory, id, issuer || { id: row.by }),
        createdAt: row.createdAt || row.expiresAt - 7 * 86_400_000, expiresAt: row.expiresAt,
        status: row.revoked ? 'revoked' : row.expiresAt <= this.now() ? 'expired' : available ? 'active' : 'unavailable' };
    }).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return { invites };
  }
  async revokeInvite(accountId, kind, id, inviteId) {
    const identityId = await this.identity(accountId);
    await this.changeScope(kind, id, scope => {
      const me = this.member(scope, identityId);
      const invite = scope.invites[requiredId(inviteId)];
      if (!invite || (invite.by !== me.id && me.role !== 'admin')) throw competitionError('You cannot revoke that invite.', 403);
      invite.revoked = true;
    }, { actorIdentityId: identityId });
    return { revoked: true };
  }
  async preview(token) {
    const { kind, id, secretHash } = this.parseInvite(token);
    const scope = await this.readScope(kind, id); const invite = this.validInvite(scope, secretHash);
    const inviter = scope.members[invite.by];
    const directory = await this.directory({ ...scope, members: { [inviter.id]: inviter } });
    if (!directory.identities[scope.members[invite.by].identityId]) throw competitionError('That invite is unavailable.', 404);
    return { kind, id, name: scope.name, inviter: this.name(directory, id, scope.members[invite.by]), expiresAt: invite.expiresAt };
  }
  async joinPod(accountId, token, { displayName } = {}) {
    const name = cleanText(displayName, 'Your name');
    const { kind, id, secretHash } = this.parseInvite(token);
    if (kind !== 'pod') throw competitionError('Use this invite’s tournament entry screen.');
    const identityId = await this.identity(accountId, name);
    const directory = await this.scopeDirectory('pod', id, accountId);
    const candidateId = `member_${this.createId()}`;
    const scope = await this.changeScope('pod', id, state => {
      this.assertDirectory(state, directory);
      const invite = this.validInvite(state, secretHash);
      if (!directory.identities[state.members[invite.by].identityId]) throw competitionError('That invite is unavailable.', 404);
      if (this.podOwnershipEnabled) applyPodOwnership(state, podOwnership(state, directory));
      const existing = Object.values(state.members).find(member => member.identityId === identityId);
      if (banned(existing)) throw competitionError('You cannot join this Pod.', 403, 'COMPETITION_ACCESS');
      if (existing?.status === 'removed' && (!invite.adminIssued || state.members[invite.by].role !== 'admin'
        || !Number.isSafeInteger(invite.issuedVersion) || invite.issuedVersion <= existing.removedVersion)) {
        throw competitionError('An admin must send you a new invite to return.', 403, 'ADMIN_READMISSION_REQUIRED');
      }
      // Capture the policy at admission, even for invitations issued before the change.
      if (active(existing)) return;
      const admitted = existing || { id: candidateId, identityId, kind: 'member', joinedAt: this.now() };
      clearVisibilityNotice(state, admitted);
      admitted.status = 'active'; admitted.role = 'member'; delete admitted.moderator;
      if (existing) admitted.membershipRevision = state.version + 1;
      if (podHistoryPolicy(state) === 'since-joining') admitted.historyFromVersion = state.version + 1;
      else delete admitted.historyFromVersion;
      state.members[admitted.id] = admitted;
    }, { actorIdentityId: identityId });
    const member = Object.values(scope.members).find(item => item.identityId === identityId);
    await this.setAlias(identityId, id, member.id, name);
    return this.getPod(accountId, id);
  }
  async podMemberAction(accountId, id, input = {}) {
    const { action, targetId, enabled, name, historyPolicy, visibility, version } = input ?? {};
    if (!this.podPolicyWritesEnabled && ['visibility', 'history', 'ackVisibility', 'ban', 'unban', 'moderator'].includes(action)) {
      throw competitionError('Pod policy changes are unavailable.', 403, 'POD_POLICY_DISABLED');
    }
    if (action === 'ackVisibility' && (!exactFields(input, ['action', 'version']) || !Number.isSafeInteger(version) || version < 1)) {
      throw competitionError('Choose a valid Pod visibility notice.');
    }
    const identityId = await this.identity(accountId);
    const directory = await this.scopeDirectory('pod', id, accountId);
    let revoked, finishVisibility;
    await this.changeScope('pod', id, scope => {
      this.assertDirectory(scope, directory);
      const me = this.member(scope, identityId);
      if (action === 'ackVisibility') {
        const unread = visibilityNotice(scope, me).visibilityNotice;
        if (!unread && version <= scope.version) return false;
        if (unread?.version !== version) {
          throw competitionError('Visibility changed again. Open this Pod to review it.', 409, 'POD_VISIBILITY_NOTICE_CHANGED');
        }
        if (!Number.isSafeInteger(scope.version) || scope.version === Number.MAX_SAFE_INTEGER) throw visibilityUnavailable();
        finishVisibility ??= beginReadInvalidation(this.store, id + '/notice/' + identityId);
        clearVisibilityNotice(scope, me);
        return;
      }
      const ownership = this.podOwnershipEnabled ? podOwnership(scope, directory) : null;
      const ownershipChanged = ownership ? applyPodOwnership(scope, ownership) : false;
      if (action === 'leave') {
        if (ownership && (ownership.ownerId === me.id || (ownership.needsReview && me.role === 'admin'))) {
          requirePodOwner(ownership, me.id);
          if (!ownership.nextOwnerId) throw competitionError('Appoint another admin before leaving, or delete the Pod if it is no longer needed.', 409, 'POD_SUCCESSOR_REQUIRED');
          scope.ownerId = ownership.nextOwnerId;
          this.audit(scope, 'ownership_transferred', me.id, ownership.nextOwnerId);
        }
        clearVisibilityNotice(scope, me);
        delete me.adminOrder; delete me.adminSince; delete me.moderator;
        revoked = me;
        me.status = 'left'; me.role = 'member'; this.audit(scope, 'member_left', me.id); return;
      }
      if (action === 'takeover') {
        if (ownership) throw competitionError('Only the Pod owner can appoint admins. A vacant Pod needs an ownership review.', 403, 'POD_OWNER_REQUIRED');
        if (Object.values(scope.members).some(member => active(member) && member.role === 'admin' && directory.identities[member.identityId])) {
          throw competitionError('This Pod already has an active admin.', 409, 'ADMIN_PRESENT');
        }
        delete me.moderator; me.role = 'admin'; this.audit(scope, 'admin_takeover', me.id); return;
      }
      this.member(scope, identityId, { admin: true });
      if (action === 'visibility') {
        if (!ownership) throw competitionError('Only the Pod owner can do that.', 403, 'POD_OWNER_REQUIRED');
        requirePodOwner(ownership, me.id);
        if (!podVisibilities.includes(visibility)) throw competitionError('Choose a valid Pod visibility.');
        if (podVisibility(scope) === visibility) return ownershipChanged ? undefined : false;
        if (!Number.isSafeInteger(scope.version) || scope.version < 1 || scope.version === Number.MAX_SAFE_INTEGER) throw visibilityUnavailable();
        finishVisibility ??= beginReadInvalidation(this.store, id + '/visibility');
        scope.visibility = visibility;
        const recipients = Object.values(scope.members).filter(member => member.id !== me.id && member.kind === 'member'
          && active(member) && directory.identities[member.identityId]);
        if (recipients.length) scope.visibilityNotices = Object.fromEntries(recipients.map(member => [member.id, scope.version + 1]));
        else delete scope.visibilityNotices;
        if (visibility === 'public') scope.publicFromVersion = scope.version + 1;
        else delete scope.publicFromVersion;
        if (visibility === 'hidden') scope.hiddenSinceVersion = scope.version + 1;
        this.audit(scope, 'visibility_' + visibility, me.id); return;
      }
      if (action === 'history') {
        if (!ownership) throw competitionError('Only the Pod owner can do that.', 403, 'POD_OWNER_REQUIRED');
        requirePodOwner(ownership, me.id);
        if (!['full', 'since-joining'].includes(historyPolicy)) throw competitionError('Choose a valid Pod history setting.');
        if (podHistoryPolicy(scope) === historyPolicy) return ownershipChanged ? undefined : false;
        scope.historyPolicy = historyPolicy;
        this.audit(scope, 'history_policy_changed', me.id); return;
      }
      if (action === 'rename') {
        const title = cleanText(name, 'Pod name'), revision = podRepresentationRevision(scope);
        if (title !== scope.name) {
          if (revision === Number.MAX_SAFE_INTEGER) throw competitionError('The Pod representation could not be confirmed.', 503, 'POD_REPRESENTATION_UNAVAILABLE');
          scope.representationRevision = revision + 1;
        }
        scope.name = title; this.audit(scope, 'pod_renamed', me.id); return;
      }
      const target = scope.members[requiredId(targetId)];
      if (action === 'unban') {
        if (target?.kind !== 'member' || !banned(target) || !directory.identities[target.identityId]) {
          throw competitionError('Choose a banned member.');
        }
        // Lifting the ban restores only eligibility for a fresh admin invitation.
        target.removedVersion = scope.version;
        this.audit(scope, 'member_unbanned', me.id, target.id);
        return;
      }
      if (!active(target)) throw competitionError('Choose an active member.');
      if (action === 'remove' || action === 'ban') {
        if (target.id === me.id) throw competitionError('Use Leave Pod for your own membership.');
        if (ownership && (target.role === 'admin' || target.id === ownership.ownerId)) requirePodOwner(ownership, me.id);
        if (action === 'ban') {
          if (target.kind !== 'member' || !directory.identities[target.identityId]) throw competitionError('Choose an active member.');
          if (!ownership && target.role === 'admin') throw competitionError('Only the Pod owner can do that.', 403, 'POD_OWNER_REQUIRED');
          // A later readmission must not revive invitations issued by this member.
          for (const invite of Object.values(scope.invites)) if (invite.by === target.id) invite.revoked = true;
        }
        clearVisibilityNotice(scope, target);
        delete target.adminOrder; delete target.adminSince; delete target.moderator;
        revoked = target;
        target.status = 'removed'; target.role = 'member'; target.removedVersion = action === 'ban' ? banCutoff : scope.version;
        this.audit(scope, action === 'ban' ? 'member_banned' : 'member_removed', me.id, target.id);
      } else if (action === 'moderator' && typeof enabled === 'boolean') {
        if (ownership) requirePodOwner(ownership, me.id);
        if (target.kind !== 'member' || target.role !== 'member' || !directory.identities[target.identityId]) {
          throw competitionError('Choose an active non-admin Pod member.');
        }
        if ((target.moderator === true) === enabled) return ownershipChanged ? undefined : false;
        if (enabled) target.moderator = true;
        else { delete target.moderator; revoked = target; }
        this.audit(scope, enabled ? 'moderator_appointed' : 'moderator_removed', me.id, target.id);
      } else if (action === 'admin' && typeof enabled === 'boolean') {
        if (ownership) {
          requirePodOwner(ownership, me.id);
          if (target.id === ownership.ownerId && !enabled) throw competitionError('Leave the Pod to transfer ownership to the longest-serving admin.', 409, 'POD_OWNER_TRANSFER_REQUIRED');
          if ((target.role === 'admin') === enabled) return ownershipChanged ? undefined : false;
          if (enabled) { target.adminOrder = scope.version + 1; target.adminSince = this.now(); }
          else { delete target.adminOrder; delete target.adminSince; }
        }
        if (enabled) delete target.moderator;
        else if (target.role === 'admin') revoked = target;
        target.role = enabled ? 'admin' : 'member'; this.audit(scope, enabled ? 'admin_appointed' : 'admin_removed', me.id, target.id);
      } else throw competitionError('Choose a valid member action.');
    }, { actorIdentityId: identityId }).finally(() => {
      finishVisibility?.();
      if (revoked) {
        invalidatePendingRead(this.store, id + '/' + revoked.id);
        invalidatePendingRead(this.store, id + '/' + revoked.identityId);
      }
    });
    return action === 'leave' ? { left: true } : this.getPod(accountId, id);
  }

  async eraseAccount(accountId) {
    if (this.identityStore) {
      try { return await this.identityStore.eraseAccount(accountId); }
      finally { invalidatePendingRead(this.store, accountId); }
    }
    const key = digest(accountId);
    await this.changeDirectory(directory => {
      const identityId = directory.accounts[key];
      directory.closed[key] = true;
      delete directory.accounts[key];
      if (identityId) {
        if (this.podOwnershipEnabled) (directory.erasedIdentities ??= {})[identityId] = true;
        delete directory.identities[identityId]; delete directory.scopes[identityId];
        for (const [aliasKey, alias] of Object.entries(directory.aliases)) {
          if (alias.identityId === identityId) delete directory.aliases[aliasKey];
        }
      }
      return directory;
    }).finally(() => invalidatePendingRead(this.store, accountId));
    return { erased: true };
  }
}

// Use a distinct adapter/instance from room recovery and private history. The
// production wiring is opt-in; disabled competitions leave ordinary play alone.
export function competitionStoreForEnvironment(store, environment) {
  const prefix = environment === 'production' ? '' : `${requiredId(environment)}/`;
  return {
    read: path => store.read(prefix + path),
    ...(typeof store.readIdentityDirectory === 'function' ? {
      readIdentityDirectory: (path, projection) => store.readIdentityDirectory(prefix + path, projection),
    } : {}),
    update: (path, change, options) => store.update(prefix + path, change, options),
    ...(typeof store.page === 'function' ? { page: (path, options) => store.page(prefix + path, options) } : {}),
  };
}
