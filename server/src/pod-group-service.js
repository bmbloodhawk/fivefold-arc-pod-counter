import { podLiveSeat } from './pod-live-audience.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { digest } from './competition-values.js';
import { watchPendingRead } from './pending-read.js';
import { readExternalAttendanceInvite } from './external-attendance.js';
import { externalAttendanceInviteId } from './pod-plan-participation.js';
import { captureMemberLive } from './pod-group-registry.js';
import { closedInvitationUpdate } from './pod-plan-participation.js';
import { mentionMemberKey } from './community-mention-delivery.js';
import { canReadPodRoot } from './pod-history-policy.js';
import { meetupDeckGuard, groupIdForScope, captureGroupHistory, captureGroupStage, captureGroupChange, captureGroupIdChange, captureGroupId, captureGroupScope, captureGroupRemoval, captureGroupFeed, captureGroupComments, captureGroupDiscussions } from './pod-group-store.js';
import { captureStoryIntent, captureStorySourcePage } from './pod-game-story.js';
import { captureDeckNotePage } from '../../client/deck-field-note-values.mjs';
import { attendanceVersion, captureAttendanceChange, validateAttendanceResult } from '../../client/pod-attendance-values.mjs';
import { isPodReportId, isPodReportReason, isPodReportRevision, podReportKinds } from '../../client/pod-report-values.mjs';

const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const statusByCode = {
  ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, ACCOUNT_UNAVAILABLE: 503,
  COMPETITION_ACCESS: 403, IDENTITY_CLOSED: 403, COMPETITION_NOT_FOUND: 404, POD_DELETED: 404,
  GROUP_SERVICE_INPUT: 400, GROUP_SERVICE_UNAVAILABLE: 503, GROUP_RESPONSE_UNAVAILABLE: 409,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_CONFLICT: 409, GROUP_CONTENT_ERASED: 409, GROUP_CONTENT_ABORTED: 409,
  GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503, GROUP_CONTENT_LIMIT: 409,
  GROUP_CONTENT_ATTENDANCE_FULL: 409, GROUP_CONTENT_ATTENDANCE_ACCESS: 403,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503, GROUP_REGISTRY_LIMIT: 409,
  GAME_STORY_INPUT: 400, GAME_STORY_CONFLICT: 409, GAME_STORY_UNAVAILABLE: 404, GAME_STORY_SOURCE_UNAVAILABLE: 503,
  DECK_NOTE_INPUT: 400, DECK_NOTE_CONFLICT: 409, DECK_NOTE_UNAVAILABLE: 404, DECK_NOTE_SOURCE_UNAVAILABLE: 503,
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
export function memberGroupRow(entry, accountId, admin) {
  const isMine = entry.ownerId === accountId;
  const edit = isMine && entry.revision < 128;
  return { id: entry.id, kind: entry.kind, ...(entry.kind === 'comment' ? { parentId: entry.parentId } : {}), isMine, createdAt: entry.createdAt, updatedAt: entry.updatedAt,
    revision: entry.revision, content: structuredClone(entry.content), ...(entry.story ? { story: structuredClone(entry.story) } : {}), author: { label: entry.author.label },
    actions: { edit, cancel: edit && entry.kind === 'meetup' && entry.content.status === 'scheduled', remove: isMine || admin } };
}

const row = memberGroupRow;
// This permission is deliberately local to Pod discussions. It is never
// passed to competition, ownership, invitation or game authority checks.
const canModerate = member => member.role === 'admin'
  || member.kind === 'member' && member.role === 'member' && member.moderator === true;

// Unused internal boundary. The caller supplies a VERIFIED provider subject.
// These are finite source observations, not an atomic permission/storage commit.
export class PodGroupService {
  constructor({ accountHistory, competitions, registry, replyDelivery, invitationDelivery, meetupAnnouncementDelivery, mentionDelivery, invitationBlocks, gameStories, deckNotes,
    externalAttendanceEnabled = false, readNearbyAttendanceInvite, allowFixtureAttendanceInvites = true, authorizeExternalAttendance,
    liveAudience, publishRemoval = () => {} } = {}) {
    this.authority = new ExistingAccountAuthority({ accountHistory });
    this.accountHistory = accountHistory;
    if (['identity', 'readScope', 'member', 'participantDirectory', 'name'].some(key => typeof competitions?.[key] !== 'function')
      || ['prepareMemberHistory', 'prepareMemberMutation', 'projectMemberAuthors', 'finalizeMemberResponse', 'resolvePublished', 'stage', 'publish', 'revise', 'readPublished'].some(key => typeof registry?.[key] !== 'function')) {
      throw new TypeError('Group service requires current Pod authority and registered content.');
    }
    if (replyDelivery !== undefined && typeof replyDelivery?.publish !== 'function') throw new TypeError('Invalid reply delivery.');
    this.competitions = competitions; this.registry = registry; this.replyDelivery = replyDelivery; this.invitationDelivery = invitationDelivery; this.gameStories = gameStories; this.deckNotes = deckNotes;
    this.invitationBlocks = invitationBlocks; this.meetupAnnouncementDelivery = meetupAnnouncementDelivery;
    this.mentionDelivery = mentionDelivery;
    this.externalAttendanceEnabled = externalAttendanceEnabled;
    this.readNearbyAttendanceInvite = readNearbyAttendanceInvite;
    this.allowFixtureAttendanceInvites = allowFixtureAttendanceInvites;
    this.authorizeExternalAttendance = authorizeExternalAttendance;
    this.liveAudience = liveAudience;
    this.publishRemoval = publishRemoval;
  }

  async #member(accountId, podId, literalOwner, moderationRequired = false, { readOnly, captureDirectory, expectedIdentity } = {}) {
    const identityId = expectedIdentity ?? await this.competitions.identity(accountId);
    let scope, view;
    try {
      // Only an observation can precede the fresh identity check. readScope may repair a deleted Pod.
      scope = readOnly || expectedIdentity !== undefined
        ? await this.competitions.observeScope('pod', podId) : await this.competitions.readScope('pod', podId);
    } finally {
      // A failed repeat observation must not hide the loss of the original viewer.
      if (scope || expectedIdentity !== undefined) {
        view = captureDirectory ? await this.competitions.sharedIdentityView?.('authors') : null;
        if ((view ? view.identity(accountId) : await this.competitions.identity(accountId)) !== identityId) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      }
    }
    const member = this.competitions.member(scope, identityId);
    if ((moderationRequired || literalOwner !== undefined && literalOwner !== accountId) && !canModerate(member)) {
      throw safeFailure({ code: 'COMPETITION_ACCESS' });
    }
    return { scope, member, view };
  }

  async #authorIdentity(owner, view) {
    try { return view ? view.identity(owner) : await this.competitions.identity(owner); }
    catch (error) {
      if (error?.status === 403 && ['COMPETITION_ACCESS', 'IDENTITY_CLOSED'].includes(error.code)) return null;
      throw error;
    }
  }

  async #captureAuthors(owners, requester, { scope, member: viewer, view }) {
    const witnesses = new Map();
    const participants = [];
    const roster = Object.values(scope.members);
    for (const owner of owners) {
      const identityId = await this.#authorIdentity(owner, view);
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
      const directory = view?.directory ?? await this.competitions.participantDirectory(scope, null, participants);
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

  async #confirmAuthors(witnesses, requester, { scope, member: viewer }, denyRequester, discussionPurpose) {
    const labels = new Map();
    try {
      // Reacquire after account and membership checks. Never reuse a captured
      // directory at delivery or for the last requester observation.
      const foreign = discussionPurpose && [...witnesses].some(([owner, witness]) => owner !== requester && witness.identityId !== null);
      // One author needs just its binding and closure marker here. Keep
      // the final shared observation of viewer, author and profile below.
      const single = discussionPurpose === 'discussions' && witnesses.size === 1;
      const view = foreign && !single ? await this.competitions.sharedIdentityView?.('bindings') : null;
      for (const [owner, witness] of witnesses) {
        const member = scope.members[witness.participantId];
        let label = unavailableAuthor;
        if (witness.identityId !== null) {
          const identity = owner === requester ? viewer.identityId : await this.#authorIdentity(owner, view);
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
      const last = discussionPurpose && witnesses.size ? await this.competitions.sharedIdentityView?.('authors') : null;
      if (await this.#authorIdentity(requester, last) !== viewer.identityId) throw denyRequester();
      // The final viewer observation may also see a retired author. It may
      // suppress a captured label, never supply a new name or restore one.
      if (last) for (const [owner, witness] of witnesses) {
        if (witness.identityId !== null && labels.has(owner)
          && (await this.#authorIdentity(owner, last) !== witness.identityId || !Object.hasOwn(last.directory.identities, witness.identityId))) {
          labels.set(owner, unavailableAuthor);
        }
      }
    }
    return labels;
  }

  // Only share pair checks within this read. Personal feeds hold the same
  // watches across all sources until the final account check has completed.
  #visibility(account, guards) {
    const checks = new Map(), hiddenAuthors = new Set();
    const checkBlocks = owners => {
      const peers = [...new Set(owners)].filter(owner => owner !== account);
      const fresh = peers.filter(owner => !checks.has(owner));
      if (fresh.length) {
        for (const owner of fresh) guards.push(this.invitationBlocks.watchBetween(account, owner));
        const pending = this.invitationBlocks.blockedAmong(account, fresh).then(blocked => {
          for (const owner of blocked) hiddenAuthors.add(owner);
        });
        for (const owner of fresh) checks.set(owner, pending);
      }
      return Promise.all(new Set(peers.map(owner => checks.get(owner))));
    };
    return { checkBlocks, hiddenAuthors };
  }

  async #requireRoot(member, podId, rootId) {
    if (!await canReadPodRoot(this.registry, member, podId, rootId)) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
  }

  async #assertReplyAllowed(account, podId, parentId) {
    if (!this.invitationBlocks) return;
    const owner = await this.registry.discussionParentOwner(podId, parentId);
    if (owner && owner !== account && await this.invitationBlocks.between(account, owner)) {
      throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
    }
  }

  async #run(subject, target, podId, capture, purpose, operation, format, controls = {}) {
    const discussions = purpose === 'discussions' || controls.discussions === true;
    let viewerIdentity;
    // A viewer alone only needs the account binding and closure marker.
    // Capture the shared directory when projecting names for the whole page.
    const readMember = controls.observe ?? (async (current, captureAuthors = false) => {
      const expectedIdentity = discussions && !this.competitions.identityStore && typeof this.competitions.observeScope === 'function'
        ? viewerIdentity : undefined;
      const checked = await this.#member(current, podId, undefined, false, {
        readOnly: controls.readOnly === true, captureDirectory: discussions && purpose !== 'live-authorize' && captureAuthors, expectedIdentity,
      });
      viewerIdentity ??= checked.member.identityId;
      if (checked.member.identityId !== viewerIdentity) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      return checked;
    });
    // Do not adopt a replacement membership (or its new history boundary)
    // while an earlier seat's read or mutation is still pending.
    const writing = purpose === 'create' || purpose === 'revise';
    const readContent = ['history', 'feed', 'discussions', 'comments', 'live-entry', 'live-authorize', 'selected-reply'].includes(purpose);
    const monitorSeat = readContent && this.liveAudience?.enabled || controls.captureSeat !== undefined || controls.expectedSeat !== undefined;
    let seat, liveSeat = controls.expectedSeat, writeRevoked = false;
    const observe = async (account, ...args) => {
      const checked = await readMember(account, ...args), { member } = checked;
      const current = { id: member.id, identity: member.identityId, revision: member.membershipRevision ?? 0,
        floor: member.historyFromVersion, restricted: Object.hasOwn(member, 'historyFromVersion') };
      if (monitorSeat) {
        const observed = podLiveSeat(account, podId, member);
        if (liveSeat === undefined) liveSeat = observed;
        if (liveSeat !== observed) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      }
      seat ??= current;
      if (writeRevoked || Object.keys(current).some(key => current[key] !== seat[key])) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      return checked;
    };
    const asFailure = error => {
      const safe = safeFailure(error);
      if (purpose === 'remove' && safe.status === 503) safe.message = 'Removal may have applied. Check the same item before retrying its removal.';
      return safe;
    };
    let accountId, result, finalMembership, failure, failed = false, finishAccount, finishMember;
    const blockGuards = [];
    const finishWatches = () => {
      const accountChanged = finishAccount?.(), memberChanged = finishMember?.();
      let changed = false;
      for (const finish of blockGuards) if (finish()) changed = true;
      return accountChanged ? 'ACCOUNT_TARGET_CHANGED' : memberChanged ? 'COMPETITION_ACCESS' : changed ? 'GROUP_CONTENT_CONFLICT' : null;
    };
    try {
      const completed = await this.authority.run(subject, target, { capture }, async current => {
        accountId = current;
        const initial = await observe(current);
        controls.onMember?.(initial.member);
        // A revocation may complete while a later storage observation is
        // returning an older snapshot. Watch only this viewer and Pod seat.
        if (discussions || seat.restricted || writing || monitorSeat) {
          finishAccount = watchPendingRead(this.accountHistory.store ?? this.accountHistory, [current]);
          finishMember = watchPendingRead(this.competitions.store ?? this.competitions,
            [current, podId + '/' + initial.member.id], writing ? () => { writeRevoked = true; } : undefined);
          if (writeRevoked) throw safeFailure({ code: 'COMPETITION_ACCESS' });
        }
        let data, sourceFailure, sourceFailed = false;
        try { data = await operation(current, initial, () => observe(current)); } catch (error) { sourceFailure = error; sourceFailed = true; }
        // Access loss supersedes both stale payloads and source errors, even falsy ones.
        const membership = await observe(current, true);
        if (sourceFailed) throw sourceFailure;
        if (purpose === 'remove') return data;
        return this.registry.projectMemberAuthors(current, podId, purpose, data,
          owners => this.#captureAuthors(owners, current, membership), controls.parentId, controls.liveBinding);
      });
      result = completed.data;
    } catch (error) { failure = asFailure(error); failed = true; }
    if (accountId !== undefined) {
      try {
        // A role downgrade during the account wait may still return ordinary
        // member actions. Guard the final seat read and everything after it.
        if (seat && !finishMember) {
          finishMember = watchPendingRead(this.competitions.store ?? this.competitions, [accountId, podId + '/' + seat.id]);
        }
        finalMembership = await observe(accountId);
      } catch (error) {
        if (!failed || !failure.code.startsWith('ACCOUNT_')) { failure = asFailure(error); failed = true; }
      }
    }
    if (failed) { finishWatches(); throw failure; }
    // A later Pod retention error cannot override an observed requester denial.
    let finalAccessFailure;
    const denyRequester = () => {
      finalAccessFailure = safeFailure({ code: 'COMPETITION_ACCESS' });
      return finalAccessFailure;
    };
    const confirmReader = async () => {
      try {
        await this.authority.confirm(subject, accountId);
        finalMembership = await observe(accountId);
      } catch (error) {
        finalAccessFailure = asFailure(error);
        throw finalAccessFailure;
      }
    };
    const visibility = controls.visibility ?? (readContent && this.invitationBlocks ? this.#visibility(accountId, blockGuards) : null);
    const allowedRoots = seat.restricted ? new Set() : null;
    let revoked, parentOwner;
    // Account and trailing canonical-member observations have finished. Finalize
    // the original response using metadata only; never fetch fresh payload here.
    try { result = controls.finalize
      ? await controls.finalize(accountId, result)
      : await this.registry.finalizeMemberResponse(accountId, podId, purpose, result,
        async (witnesses, rootIds) => {
          if (allowedRoots) {
            // Collect evidence before the trailing author, membership and
            // canonical source checks. Never enrich the finalized payload.
            const roots = new Set(rootIds);
            if (controls.parentId) roots.add(controls.parentId);
            await Promise.all([...roots].map(async id => {
              if (await canReadPodRoot(this.registry, finalMembership.member, podId, id)) allowedRoots.add(id);
            }));
          }
          if (visibility) {
            if (controls.parentId) parentOwner = await this.registry.discussionParentOwner(podId, controls.parentId);
            await visibility.checkBlocks(parentOwner ? [...witnesses.keys(), parentOwner] : witnesses.keys());
          }
          return this.#confirmAuthors(witnesses, accountId, finalMembership, denyRequester, discussions ? purpose : null);
        },
        controls.parentId, controls.liveBinding, purpose === 'discussions' ? confirmReader : undefined, controls.guardPage); }
    catch (error) {
      // This handle was prepared internally from a valid public request. An
      // invalid final receipt is an unknown source outcome, not a caller error.
      const safe = finalAccessFailure ?? asFailure(error);
      throw purpose === 'remove' && safe.status === 400 ? asFailure({ code: 'GROUP_CONTENT_STORAGE' }) : safe;
    } finally { revoked = finishWatches(); }
    if (revoked) throw asFailure({ code: revoked });
    if (allowedRoots) {
      const visible = entry => allowedRoots.has(entry.parentId ?? entry.id);
      if (controls.parentId && !allowedRoots.has(controls.parentId)
        || ['live-entry', 'create', 'revise'].includes(purpose) && !visible(result)) {
        const unavailable = safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
        if (purpose === 'live-entry') unavailable.hiddenForViewer = true;
        throw unavailable;
      }
      for (const page of [result, result?.following]) {
        if (page?.entries) page.entries = page.entries.filter(visible);
      }
    }
    if (visibility?.hiddenAuthors.size) {
      const hidden = entry => visibility.hiddenAuthors.has(entry?.ownerId);
      if (visibility.hiddenAuthors.has(parentOwner) || purpose === 'live-entry' && hidden(result)
        || purpose === 'selected-reply' && (hidden(result.root) || hidden(result.entries.find(entry => entry.id === controls.selectedReplyId)))) {
        const unavailable = safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
        if (purpose === 'live-entry') unavailable.hiddenForViewer = true;
        throw unavailable;
      }
      // Filter after all canonical checks, preserving each original cursor
      // even when every row on that page was hidden.
      for (const page of [result, result.following]) {
        if (page?.entries) page.entries = page.entries.filter(entry => !hidden(entry));
      }
    }
    // No awaited enrichment after the final gates; raw author/scope data stays internal.
    const receipt = { targetAccountId: accountId, data: format(result, accountId, canModerate(finalMembership.member)) };
    if (this.liveAudience && readContent && !controls.visibility && purpose !== 'live-authorize') {
      // Only authors left after the final block and history filters. Merged
      // Community feed pages have their own exact contributor rechecks.
      const entries = purpose === 'live-entry' ? [result] : [result.root, ...(result.entries ?? []), ...(result.following?.entries ?? [])];
      this.liveAudience.capture(receipt, accountId, podId, liveSeat, entries.filter(entry => entry && !entry.removed).map(entry => entry.ownerId));
    }
    controls.captureSeat?.(liveSeat);
    return receipt;
  }

  // Merged previews stay bounded. Only an explicit single Pod can page.
  async communityFeed(subject, target, input, { watchAccess, captureSources, sources } = {}) {
    fields(input, [], ['podId', 'limit', 'cursor']);
    const paged = Object.hasOwn(input, 'limit') || Object.hasOwn(input, 'cursor');
    if (paged && input.limit !== 6) throw invalid();
    const pageOptions = paged ? captureGroupDiscussions(input.podId, { limit: input.limit, cursor: input.cursor }) : { limit: 3 };
    input = { ...input };
    if (input.podId !== undefined && (typeof input.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(input.podId))) throw invalid();
    // Only server-held Pod IDs and seat digests survive the initial read.
    // Bind the digest to the exact viewer and requested scope, never a label.
    let selected;
    if (sources !== undefined) {
      if (!Array.isArray(sources) || sources.length > 4) throw invalid();
      const seen = new Set();
      selected = Array.from(sources, source => {
        fields(source, ['id', 'seat']);
        const { id, seat } = source;
        if (typeof id !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(id)
          || input.podId !== undefined && input.podId !== id || seen.has(id)
          || typeof seat !== 'string' || !/^[a-f0-9]{64}$/.test(seat)) throw invalid();
        seen.add(id);
        return { id, seat };
      });
    }
    const seatFor = (account, id, member) => digest(['community-feed-seat-v1', account, input.podId ?? null, id,
      ...(paged ? [pageOptions.limit, pageOptions.cursor] : []),
      member.id, member.identityId, member.membershipRevision ?? 0, member.role, member.moderator === true,
      Object.hasOwn(member, 'historyFromVersion'), member.historyFromVersion ?? null]);
    const captured = [];
    const guards = [];
    const guardPage = (store, keys) => guards.push(watchPendingRead(store, keys));
    let changed = false, result;
    try {
      result = await this.authority.run(subject, target, { capture: target === undefined && !selected && !paged }, async account => {
        guardPage(this.accountHistory.store ?? this.accountHistory, [account]);
        watchAccess?.(this.accountHistory.store ?? this.accountHistory, [account]);
        watchAccess?.(this.competitions.store ?? this.competitions, [account]);
        const listing = selected ? { pods: selected, hasMore: false } : input.podId ? { pods: [{ id: input.podId }], hasMore: false }
          : await this.competitions.list(account, { previewPods: 4 });
        // Share only request-local checks across Pods. Watch both directions through the final account check.
        if (!this.invitationBlocks) throw safeFailure({ code: 'GROUP_SERVICE_UNAVAILABLE' });
        const visibility = this.#visibility(account, guards);
        // Keep the first Pod protected while slower sources and the final
        // account check settle. Wait for all workers before releasing guards.
        const pages = await Promise.allSettled(listing.pods.map(async ({ id, seat: expected }) => {
          let member, seat;
          const onMember = initial => {
            member = initial;
            if (selected || captureSources) {
              seat = seatFor(account, id, member);
              if (selected && expected !== seat) throw safeFailure({ code: 'COMPETITION_ACCESS' });
            }
            guardPage(this.competitions.store ?? this.competitions, [account, id + '/' + member.id]);
            watchAccess?.(this.competitions.store ?? this.competitions, [id + '/' + member.id]);
            watchAccess?.(this.registry.store ?? this.registry, [id]);
          };
          const page = await this.#discussions(subject, account, { podId: id, ...pageOptions }, false, undefined,
            { readOnly: true, guardPage, onMember, visibility });
          return { id, member, seat, data: page.data };
        }));
        const failed = pages.find(page => page.status === 'rejected');
        if (failed) throw failed.reason;
        const entries = [];
        let hasMore = listing.hasMore === true;
        await Promise.all(pages.map(async ({ value: { id, member, seat, data } }, index) => {
          const current = await this.#member(account, id, undefined, false, { readOnly: true });
          if (current.member.historyFromVersion !== member.historyFromVersion
            || current.member.id !== member.id || current.member.identityId !== member.identityId
            || current.member.membershipRevision !== member.membershipRevision || current.member.role !== member.role
            || canModerate(current.member) !== canModerate(member)
            || seat && seat !== seatFor(account, id, current.member)) {
            throw safeFailure({ code: 'COMPETITION_ACCESS' });
          }
          if (captureSources && data.entries.some(entry => !entry.removed)) captured[index] = Object.freeze({ id, seat });
          if (data.nextCursor) hasMore = true;
          for (const entry of data.entries) {
            if (!entry.removed) entries.push({ podId: id, podName: current.scope.name, entry });
          }
        }));
        // Preserve the exact canonical order and boundary even when an
        // entire page was filtered by blocks, removals or the history floor.
        if (paged) return { entries, hasMore, nextCursor: pages[0]?.value.data.nextCursor ?? null };
        entries.sort((a, b) => b.entry.createdAt - a.entry.createdAt || b.entry.id.localeCompare(a.entry.id));
        return { entries, hasMore };
      });
    } finally {
      for (const finish of guards) if (finish()) changed = true;
    }
    if (changed) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
    captureSources?.(Object.freeze(captured.filter(Boolean)));
    return { targetAccountId: result.accountId, data: result.data };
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

  async #challenge(subject, target, input, change, block = false) {
    fields(input, ['podId', 'planId', 'planRevision', ...(change ? ['operation', 'expectedVersion', 'requestId'] : [])], block ? [] : ['memberId']);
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
          await this.#requireRoot(initialScope.members[viewer.id], podId, planId);
          if (organizer && initialScope.members[memberId]) await this.#requireRoot(initialScope.members[memberId], podId, planId);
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
            if (block) {
              const names = await this.competitions.participantDirectory(initialScope, null, [binding.hostId]);
              const label = this.competitions.name(names, podId, initialScope.members[binding.hostId]);
              await observe(actor);
              const current = await this.registry.resolvePublished(podId, planId);
              if (!current || current.scope.ownerId !== literalScope.ownerId || current.placement.key !== placement.key
                || current.entry.revision !== planRevision || current.entry.content.status !== 'scheduled') {
                throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
              }
              await this.invitationBlocks.block(actor, literalScope.ownerId, label);
              await observe(actor);
              return { podId, planId, planRevision, blocked: true };
            }
            let saved, sourceFailure, sourceFailed = false, invitationUpdate, rejectedPreparedInvitation;
            const authorizeInvitation = organizer && operation === 'invite' && this.invitationBlocks
              ? async recipient => {
                  if (await this.competitions.identity(recipient) !== binding.memberIdentity) throw denied();
                  if (await this.invitationBlocks.between(recipient, actor)) {
                    rejectedPreparedInvitation = Boolean(invitationUpdate);
                    throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
                  }
                } : undefined;
            const prepare = organizer && operation === 'invite' && this.invitationDelivery ? async recipient => {
              const prepared = await this.invitationDelivery.prepare(context, recipient, authorizeInvitation);
              if (prepared !== closedInvitationUpdate) invitationUpdate = prepared;
              return prepared;
            } : undefined;
            try {
              if (!organizer && (operation === 'allow' || operation === 'interested')
                && await this.invitationBlocks?.between(actor, literalScope.ownerId)) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
              const recipient = !organizer && operation === 'allow' ? actor : undefined;
              if (!change) saved = await this.registry.readPlanParticipant(context, placement);
              else if (prepare || authorizeInvitation) saved = await this.registry.changePlanParticipant(context, placement, recipient, prepare, authorizeInvitation);
              else saved = await this.registry.changePlanParticipant(context, placement, recipient);
            }
            catch (error) { sourceFailure = error; sourceFailed = true; }
            if (invitationUpdate && (!sourceFailed || rejectedPreparedInvitation)) {
              try { await this.invitationDelivery.resume(invitationUpdate.id); } catch { /* The canonical send and sweep own durable work. */ }
            }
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
    if (block) return { targetAccountId: accountId, data: result };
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
  async blockMeetupInvitations(subject, target, input) {
    if (!this.invitationBlocks) throw safeFailure({ code: 'GROUP_SERVICE_UNAVAILABLE' });
    return this.#challenge(subject, target, input, false, true);
  }

  // Internal only. The caller authenticates the viewer and supplies the
  // eligible pilot cohort. Never return seat bindings or account IDs on HTTP.
  async meetupDeckEligibility(viewer, podId, planId, { track, watchAccess, accounts } = {}) {
    const { competitions, registry, accountHistory, invitationBlocks } = this;
    const cohort = new Set(accounts ?? [viewer]);
    if (!cohort.has(viewer) || !invitationBlocks) return null;
    const guards = [], live = [];
    let changed = false;
    const watch = (store, keys, owner = viewer) => {
      guards.push(watchPendingRead(store, keys, () => { changed = true; }));
      live.push({ store, keys, owner });
    };
    try {
      if (captureGroupId({ podId, id: planId }).kind !== 'meetup') return null;
      watch(registry.store, [podId, planId, meetupDeckGuard(planId)]);
      watch(competitions.store, [podId, viewer]);
      watch(accountHistory.store, [viewer]);
      const { scope, member } = await this.#member(viewer, podId, undefined, false, { readOnly: true });
      watch(competitions.store, [podId + '/' + member.id]);
      await this.#requireRoot(member, podId, planId);
      const found = await registry.resolvePublished(podId, planId);
      if (!found || found.entry.content.status !== 'scheduled') return null;
      const host = found.scope.ownerId;
      const hostIdentity = await this.#authorIdentity(host);
      const members = new Map();
      let hostId;
      for (const row of Object.values(scope.members)) {
        if (row.kind !== 'member' || row.status !== 'active') continue;
        const epoch = row.membershipRevision === undefined ? 0 : row.membershipRevision;
        if (!attendanceVersion(epoch) || epoch > scope.version) return null;
        members.set(row.id, epoch);
        if (row.identityId === hostIdentity) hostId = row.id;
      }
      if (!hostId || !hostIdentity || !members.has(member.id)) return null;
      const authority = { members, version: scope.version, hostId, viewerId: member.id };
      const observed = await registry.observeDeckAttendance(found, authority, cohort, (owner, id, authorKey) => {
        watch(registry.store, [authorKey], owner);
        watch(competitions.store, [owner, podId + '/' + id], owner);
        watch(accountHistory.store, [owner], owner);
      });
      if (!observed) return null;
      const candidates = [{ accountId: host, memberId: hostId, version: observed.configVersion }, ...observed.seats];
      const peers = candidates.map(row => row.accountId).filter(account => account !== viewer);
      // A peer blocked with the organizer cannot see the source plan, so
      // their previous choice also disappears from third-party comparisons.
      const pairs = peers.flatMap(peer => host === viewer || peer === host ? [[viewer, peer]] : [[viewer, peer], [host, peer]]);
      for (const [a, b] of pairs) watch(invitationBlocks.store, [digest(a + ':' + b), digest(b + ':' + a)], b);
      const decisions = await invitationBlocks.blockedPairs(pairs);
      const blocked = new Set(pairs.filter((pair, index) => decisions[index]).map(([, peer]) => peer));
      if (blocked.has(host)) return null;
      const seats = [], allowed = new Set();
      for (const { accountId, memberId, version } of candidates) {
        if (blocked.has(accountId)) continue;
        const seat = scope.members[memberId];
        if (await accountHistory.isAccountAvailable(accountId) !== true
          || await this.#authorIdentity(accountId) !== seat.identityId
          || !await canReadPodRoot(registry, seat, podId, planId)) {
          if (accountId === host || accountId === viewer) return null;
          continue;
        }
        allowed.add(accountId);
        if (cohort.has(accountId)) seats.push({ accountId, token: digest(['meetup-deck-v1', podId, planId,
          observed.revision, observed.termsRevision, host, hostId, members.get(hostId),
          accountId, memberId, members.get(memberId), version]) });
      }
      const own = seats.find(seat => seat.accountId === viewer);
      if (!own || !await registry.confirmPlanAttendance(found, observed, async () =>
        (await competitions.observeScope('pod', podId)).version === scope.version)) return null;
      if (changed) return null;
      if (track) for (const finish of guards.splice(0)) track(finish);
      for (const entry of live) if (allowed.has(entry.owner)) watchAccess?.(entry.store, entry.keys);
      return { token: own.token, planRevision: observed.revision, termsRevision: observed.termsRevision,
        occupied: observed.occupied, isHost: viewer === host, ...(accounts ? { seats } : {}) };
    } catch (error) {
      if ([400, 403, 404, 409].includes(error?.status)) return null;
      throw safeFailure(error);
    } finally { for (const finish of guards) finish(); }
  }

  async #attendance(subject, target, input, mutation) {
    const { podId, planId, externalAttendance, ...body } = input;
    if (captureGroupId({ podId, id: planId }).kind !== 'meetup') throw invalid();
    let action;
    try {
      if (mutation) action = captureAttendanceChange(body);
      else if (Object.keys(body).length) throw invalid();
    } catch { throw invalid(); }
    const externalEnabled = this.externalAttendanceEnabled && externalAttendance === true
      && (!this.authorizeExternalAttendance || this.authorizeExternalAttendance(subject, target, podId, planId));
    const denied = () => safeFailure({ code: 'COMPETITION_ACCESS' });
    if (action?.externalId && !externalEnabled) throw denied();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const active = member => member?.kind === 'member' && member.status === 'active';
    const epoch = member => {
      const value = member.membershipRevision ?? 0;
      if (!attendanceVersion(value)) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
      return value;
    };
    const sameMember = (member, initial) => active(member) && active(initial)
      && member.id === initial.id && member.identityId === initial.identityId && epoch(member) === epoch(initial);
    let initial, found;
    const observe = async owner => {
      const before = await this.#member(owner, podId);
      initial ??= before;
      if (!sameMember(before.member, initial.member)) throw denied();
      const hostIdentity = await this.#authorIdentity(found.scope.ownerId);
      const checked = await this.#member(owner, podId);
      if (!sameMember(checked.member, initial.member) || !attendanceVersion(checked.scope.version)) throw denied();
      const host = hostIdentity && Object.values(checked.scope.members).find(member => member.identityId === hostIdentity && active(member));
      const members = new Map(Object.values(checked.scope.members).filter(active).map(member => [member.id, epoch(member)]));
      return { version: checked.scope.version, viewerId: checked.member.id, hostId: host?.id ?? null,
        hostIdentity, members, externalEnabled, scope: checked.scope };
    };
    const sameAuthority = (before, after) => before.version === after.version
      && before.hostId === after.hostId && before.hostIdentity === after.hostIdentity;
    const inviteCurrent = async (owner, participant, inviteId, revision) => {
      const fixture = externalAttendanceInviteId(inviteId);
      if (fixture && !this.allowFixtureAttendanceInvites) return false;
      const grant = fixture ? await readExternalAttendanceInvite(this.accountHistory.store, inviteId)
        : await this.readNearbyAttendanceInvite?.(inviteId, participant);
      return grant?.active === true && grant.accountId === participant && grant.hostAccountId === owner
        && grant.podId === podId && grant.planId === planId && (fixture || grant.planRevision === revision);
    };
    try {
      const completed = await this.authority.run(subject, target, { capture: false }, async owner => {
        initial = await this.#member(owner, podId);
        await this.#requireRoot(initial.member, podId, planId);
        found = await this.registry.resolvePublished(podId, planId);
        if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
        if (found.scope.podId !== podId || found.scope.kind !== 'meetup' || found.entry.id !== planId
          || found.entry.ownerId !== found.scope.ownerId) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
        if (!action) return;
        const authority = await observe(owner);
        const host = authority.scope.members[authority.hostId];
        const selected = action.externalId ? null : authority.scope.members[action.memberId ?? authority.viewerId];
        if (!sameMember(host, initial.scope.members[host?.id]) || !action.externalId && !sameMember(selected, initial.scope.members[selected?.id])
          || ['confirm', 'configure'].includes(action.operation) !== (owner === found.scope.ownerId)) throw denied();
        await this.#challengeIdentities(selected ? [host.identityId, selected.identityId] : [host.identityId]);
        await this.registry.changePlanAttendance(found, authority, action, owner, async (participant, inviteId) => {
          if (inviteId && !await inviteCurrent(owner, participant, inviteId, found.entry.revision)) return false;
          if (action.externalId && await this.accountHistory.isAccountAvailable(participant) !== true) throw denied();
          if (!sameAuthority(authority, await observe(owner))) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
        });
        // Membership and the meetup are separate sources. A late membership
        // change must not authorize the receipt from the original CAS.
        const latest = await observe(owner);
        if (!sameMember(latest.scope.members[host.id], host) || selected && !sameMember(latest.scope.members[selected.id], selected)) {
          await this.registry.readPlanAttendance(found, latest, owner);
          throw denied();
        }
      });
      for (let attempt = 0; attempt < 2; attempt++) {
        let before;
        const read = await this.authority.run(subject, completed.accountId, { capture: false }, async owner => {
          before = await observe(owner);
          return this.registry.readPlanAttendance(found, before, owner);
        });
        if (await this.registry.confirmPlanAttendance(found, read.data, async () => {
          const checked = await this.authority.run(subject, read.accountId, { capture: false }, observe);
          if (!sameAuthority(before, checked.data)) return false;
          if (read.data.pendingNearby?.length) {
            read.data.projection.requests = await this.registry.filterNearbyAttendanceRequests(found, read.data,
              (participant, inviteId) => inviteCurrent(read.accountId, participant, inviteId, read.data.revision));
          }
          return true;
        })) {
          return { targetAccountId: read.accountId, data: validateAttendanceResult(read.data.projection, podId, planId) };
        }
      }
      throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
    } catch (error) { throw safeFailure(error); }
  }
  async attendanceState(subject, target, input) { return this.#attendance(subject, target, input, false); }
  async changeAttendance(subject, target, input) { return this.#attendance(subject, target, input, true); }

  async #history(subject, target, input, capture) {
    fields(input, ['podId'], ['limit', 'cursor', 'direction']);
    const { podId, ...page } = input;
    const options = captureGroupHistory(podId, page);
    return this.#run(subject, target, podId, capture, 'history', accountId => this.registry.prepareMemberHistory(accountId, podId, options),
      (saved, accountId, admin) => ({ podId, entries: saved.entries.map(entry => row(entry, accountId, admin)), nextCursor: saved.nextCursor }));
  }
  async open(subject, input) { return this.#history(subject, undefined, input, true); }
  async history(subject, target, input) { return this.#history(subject, target, input, false); }

  #watchSeat(watchAccess, account, podId, member) {
    watchAccess?.(this.accountHistory.store ?? this.accountHistory, [account]);
    watchAccess?.(this.competitions.store ?? this.competitions, [account, podId, podId + '/' + member.id]);
    watchAccess?.(this.registry.store ?? this.registry, [podId]);
  }

  async authorizeLive(subject, target, input, { watchAccess, captureSeat, expectedSeat, readOnly = false } = {}) {
    const value = captureMemberLive(input);
    return this.#run(subject, target, value.podId, false, 'live-authorize',
      accountId => this.registry.prepareMemberLiveAuthorization(accountId, value), () => ({ podId: value.podId }),
      { parentId: value.parentId, liveBinding: JSON.stringify(value), discussions: value.surface === 'discussions',
        captureSeat, expectedSeat, readOnly, onMember: member => this.#watchSeat(watchAccess, target, value.podId, member) });
  }
  async liveEntry(subject, target, input, { readOnly = false, verifyAccess, expectedSeat, expectedMeetupRevision } = {}) {
    const value = captureMemberLive(input, true);
    return this.#run(subject, target, value.podId, false, 'live-entry',
      async accountId => {
        const prepared = await this.registry.prepareMemberLiveEntry(accountId, value);
        if (verifyAccess && await verifyAccess() !== true) throw safeFailure({ code: 'COMPETITION_ACCESS' });
        return prepared;
      },
      (saved, accountId, admin) => {
        // Reject stale selections before tracking the author as delivered.
        if (expectedMeetupRevision !== undefined && (saved.kind !== 'meetup' || saved.removed
          || saved.revision !== expectedMeetupRevision || saved.content?.status !== 'scheduled')) {
          throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
        }
        return { podId: value.podId, ...(value.kind === 'comment' ? { parentId: value.parentId } : {}), entry: saved.removed === true
          ? { id: saved.id, kind: saved.kind, removed: true } : row(saved, accountId, admin) };
      },
      { parentId: value.parentId, liveBinding: JSON.stringify(value), readOnly, expectedSeat, discussions: value.surface === 'discussions' });
  }
  async selectedReply(subject, target, input) {
    fields(input, ['podId', 'parentId', 'replyId']);
    const value = captureMemberLive({ podId: input.podId, parentId: input.parentId, id: input.replyId, kind: 'comment', surface: 'discussions' }, true);
    return this.#run(subject, target, value.podId, false, 'selected-reply',
      accountId => this.registry.prepareMemberSelectedReply(accountId, value),
      (saved, accountId, admin) => ({ podId: value.podId, parentId: value.parentId, selectedReplyId: value.id,
        root: saved.root.removed ? saved.root : row(saved.root, accountId, admin), parentRemoved: saved.parentRemoved,
        entries: saved.entries.map(entry => row(entry, accountId, admin)), nextCursor: saved.nextCursor }),
      { parentId: value.parentId, selectedReplyId: value.id, liveBinding: JSON.stringify(value) });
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
  async #discussions(subject, target, input, capture, preference, controls) {
    fields(input, ['podId'], capture ? ['limit'] : ['limit', 'cursor']);
    const { podId, ...page } = input, options = captureGroupDiscussions(podId, page);
    return this.#run(subject, target, podId, capture, 'discussions', accountId => this.registry.prepareMemberDiscussions(accountId, podId, options, preference),
      (saved, accountId, admin) => {
        const project = page => ({ entries: page.entries.map(entry => entry.removed === true
          ? { id: entry.id, kind: entry.kind, removed: true } : row(entry, accountId, admin)), nextCursor: page.nextCursor });
        return { podId, ...project(saved), ...(saved.following ? { following: project(saved.following) } : {}) };
      }, controls);
  }
  async openDiscussions(subject, input, preference) { return this.#discussions(subject, undefined, input, true, preference); }
  async discussions(subject, target, input, preference) { return this.#discussions(subject, target, input, false, preference); }

  async #runReport(subject, target, podId, moderationRequired, operation, prepare = data => data, confirm = data => data, review) {
    let viewer, finish, seat, receipt;
    const observe = async account => {
      const { member } = await this.#member(account, podId, undefined, moderationRequired);
      finish ??= watchPendingRead(this.competitions.store ?? this.competitions, [account, podId + '/' + member.id]);
      const revision = member.membershipRevision ?? 0;
      viewer ??= { identity: member.identityId, id: member.id, revision };
      if (member.identityId !== viewer.identity || member.id !== viewer.id || revision !== viewer.revision) {
        throw safeFailure({ code: 'COMPETITION_ACCESS' });
      }
      if (review) {
        const current = digest(['pod-report-review-seat-v1', podId, account, member.id, member.identityId,
          revision, member.role, member.moderator === true]);
        seat ??= current;
        if (seat !== current) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      }
      return member;
    };
    try {
      const result = await this.authority.run(subject, target, { capture: false }, async account => {
        const member = await observe(account);
        if (moderationRequired) this.#watchSeat(review?.watchAccess, account, podId, member);
        try { return await prepare(await operation(account, () => observe(account), member)); }
        finally { await observe(account); }
      });
      await observe(result.accountId);
      // Report reads finish before the trailing account and membership gates.
      // Only an exact, payload-free source revision proof may follow them.
      const data = await confirm(result.data);
      receipt = { targetAccountId: result.accountId, data: { podId, ...data } };
    } catch (error) { throw safeFailure(error); }
    finally { if (finish?.()) throw safeFailure({ code: 'COMPETITION_ACCESS' }); }
    // Publish the witness only after the final pending-read guard succeeds.
    review?.captureSeat?.(seat);
    return receipt;
  }

  async submitReport(subject, account, input) {
    fields(input, ['podId', 'id', 'observedRevision', 'reason', 'requestId'], ['parentId']);
    const { podId, id, parentId, observedRevision, reason, requestId } = input;
    const point = captureGroupId({ podId, id, ...(parentId === undefined ? {} : { parentId }) });
    if (!Object.hasOwn(podReportKinds, point.kind) || !isPodReportRevision(observedRevision) || !isPodReportReason(reason)
      || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw invalid();
    const target = { id, observedRevision, ...(point.kind === 'comment' ? { parentId } : {}) };
    return this.#runReport(subject, account, podId, false, async (current, observe, member) => {
      await this.#requireRoot(member, podId, parentId ?? id);
      const known = await this.registry.reportByRequest(podId, current, requestId);
      if (!known) {
        const found = await this.registry.reportSource(podId, target);
        if (!found) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
        if (found.entry.revision < observedRevision) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
      }
      await observe();
      const { key, row: saved } = await this.registry.createReport(podId, current, requestId, target, reason);
      return { report: { id: key, state: saved.state === 'removing' ? 'open' : saved.state } };
    });
  }

  #reportSummary(id, saved) {
    const { id: sourceId, parentId, observedRevision } = saved.target;
    const { kind } = captureGroupId({ podId: saved.scope.podId, id: sourceId, ...(parentId ? { parentId } : {}) });
    return { id, kind, reason: saved.reason, state: saved.state, createdAt: saved.createdAt, observedRevision };
  }

  async reviewReports(subject, account, input, { watchAccess, captureSeat } = {}) {
    fields(input, ['podId'], ['cursor']);
    const { podId, cursor = null } = input;
    if (cursor !== null && !isPodReportId(cursor)) throw invalid();
    return this.#runReport(subject, account, podId, true, () => this.registry.reportPage(podId, cursor),
      async ({ keys, nextCursor }) => {
        const rows = await this.registry.finalizeReportPage(podId, keys);
        return { reports: rows.map(({ key, row }) => this.#reportSummary(key, row)), nextCursor };
      }, undefined, { watchAccess, captureSeat });
  }

  async #prepareReportDetail(podId, { reportId, found }) {
    const saved = await this.registry.readReport(podId, reportId);
    return { summary: this.#reportSummary(reportId, saved), found, removeRevision: saved.removeRevision };
  }

  async #confirmReportDetail({ summary, found, removeRevision }) {
    const entry = found?.entry;
    const revision = entry && summary.state !== 'removed' ? await this.registry.reportSourceRevision(found) : null;
    if (revision === null) return { report: { ...summary, source: { state: 'removed' },
      ...(summary.state === 'removing' ? { pendingRevision: removeRevision } : {}) } };
    if (revision !== entry.revision) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
    return { report: { ...summary, source: { state: entry.revision === summary.observedRevision ? 'current' : 'changed',
      revision: entry.revision, text: entry.kind === 'meetup' ? entry.content.title : entry.content.text } } };
  }

  async openReport(subject, account, input, { watchAccess, captureSeat } = {}) {
    fields(input, ['podId', 'reportId']);
    const { podId, reportId } = input;
    if (!isPodReportId(reportId)) throw invalid();
    return this.#runReport(subject, account, podId, true, async () => {
      const saved = await this.registry.readReport(podId, reportId);
      return { reportId, found: await this.registry.reportSource(podId, saved.target) };
    }, detail => this.#prepareReportDetail(podId, detail), detail => this.#confirmReportDetail(detail), { watchAccess, captureSeat });
  }

  async decideReport(subject, account, input) {
    fields(input, ['podId', 'reportId', 'decision'], ['expectedRevision']);
    const { podId, reportId, decision, expectedRevision } = input;
    if (!isPodReportId(reportId) || !['dismiss', 'remove'].includes(decision)
      || (decision === 'remove' ? !isPodReportRevision(expectedRevision) : Object.hasOwn(input, 'expectedRevision'))) throw invalid();
    return this.#runReport(subject, account, podId, true, async (_current, observe) => {
      if (decision === 'dismiss') {
        await observe();
        const saved = await this.registry.transitionReport(podId, reportId, 'open', 'dismissed');
        return { reportId, found: await this.registry.reportSource(podId, saved.target) };
      }
      const current = await this.registry.readReport(podId, reportId);
      if (current.state === 'removed') return { reportId };
      const found = await this.registry.reportSource(podId, current.target);
      if (found && found.entry.revision !== expectedRevision) throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
      await observe();
      const saved = await this.registry.transitionReport(podId, reportId, 'open', 'removing', expectedRevision);
      if (saved.state === 'removed') return { reportId };
      const { id, parentId } = saved.target;
      try {
        const source = { podId, id, ...(parentId ? { parentId } : {}) };
        const { kind } = captureGroupId(source);
        await this.#remove(subject, account, source, kind === 'post' || kind === 'comment', true, expectedRevision);
        this.publishRemoval({ podId, id, kind, ...(parentId ? { parentId } : {}) });
      } catch (error) {
        if (error?.code === 'GROUP_CONTENT_CONFLICT') {
          await observe();
          try { await this.registry.transitionReport(podId, reportId, 'removing', 'open', expectedRevision); }
          catch (failure) { if (failure?.code !== 'GROUP_REGISTRY_CLOSED') throw failure; }
          throw error;
        }
        if (!['GROUP_CONTENT_UNAVAILABLE', 'GROUP_REGISTRY_CLOSED'].includes(error?.code)
          || await this.registry.reportSource(podId, saved.target)) throw error;
      }
      await observe();
      await this.registry.transitionReport(podId, reportId, 'removing', 'removed', expectedRevision);
      return { reportId };
    }, detail => this.#prepareReportDetail(podId, detail), detail => this.#confirmReportDetail(detail));
  }

  #storyObserver(podId) {
    let witness;
    return async account => {
      const checked = await this.#member(account, podId), member = checked.member;
      const current = { identity: member.identityId, id: member.id, revision: member.membershipRevision ?? 0 };
      if (!Number.isSafeInteger(current.revision) || current.revision < 0) throw safeFailure({ code: 'GROUP_CONTENT_STORAGE' });
      if (witness && Object.keys(current).some(key => witness[key] !== current[key])) throw safeFailure({ code: 'COMPETITION_ACCESS' });
      witness ??= current; return checked;
    };
  }
  async gameStorySources(subject, target, input) { return this.#storySources(subject, target, input, this.gameStories, 'list', captureStorySourcePage); }
  async personalMomentSources(subject, target, input) { return this.#storySources(subject, target, input, this.gameStories, 'listMoments', captureStorySourcePage); }
  async deckFieldNoteSources(subject, target, input) { return this.#storySources(subject, target, input, this.deckNotes, 'list', captureDeckNotePage); }
  async #storySources(subject, target, input, sources, method, capturePage) {
    fields(input, ['podId'], ['limit', 'cursor']); if (!sources) throw safeFailure({ code: 'GROUP_SERVICE_UNAVAILABLE' });
    const { podId, ...options } = input, page = capturePage(options), value = { podId, surface: 'discussions' }; let source;
    return this.#run(subject, target, podId, false, 'live-authorize', async owner => {
      source = await sources[method](subject, owner, page); return this.registry.prepareMemberLiveAuthorization(owner, value);
    }, () => ({ podId, ...source.data }), { observe: this.#storyObserver(podId), liveBinding: JSON.stringify(value) });
  }

  async #create(subject, target, input, feed, publicPost) {
    fields(input, ['podId', 'kind', 'createRequestId', 'content'], feed ? ['parentId', 'story', 'mentionMemberId'] : []);
    if (!(feed ? ['post', 'comment'] : ['message', 'meetup']).includes(input.kind)) throw invalid();
    if (feed && Object.hasOwn(input, 'parentId') !== (input.kind === 'comment')) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, kind, createRequestId, content, parentId, mentionMemberId } = input;
    const story = Object.hasOwn(input, 'story') ? captureStoryIntent(input.story) : undefined;
    const sources = story?.kind === 'deck-field-note' ? this.deckNotes : this.gameStories;
    const resolver = story?.kind === 'personal-moment' ? 'resolveMoment' : 'resolve';
    if (story && (kind !== 'post' || !sources)) throw invalid();
    const hasMention = Object.hasOwn(input, 'mentionMemberId');
    if (hasMention && (!this.mentionDelivery || kind !== 'post' || story)) throw invalid();
    const memberKey = hasMention ? mentionMemberKey(mentionMemberId) : undefined;
    const observeOwner = story || kind === 'meetup' ? this.#storyObserver(podId) : undefined;
    const captured = captureGroupStage({ podId, kind, createRequestId, ownerId: target, ...(parentId === undefined ? {} : { parentId }) }, content);
    return this.#run(subject, target, podId, false, 'create', async (accountId, initial, confirmSeat) => {
      const scope = { ...captured.scope, ownerId: accountId };
      // Rollback readers require exact locator keys. Keep evidence for Pods
      // that already restrict a seat, even after the policy editor is paused.
      const policyWrites = this.competitions.podPolicyWritesEnabled !== false;
      const rootVersion = kind !== 'comment' && (policyWrites || initial.scope.historyPolicy === 'since-joining'
        || Object.values(initial.scope.members).some(member => Object.hasOwn(member, 'historyFromVersion')))
        ? initial.scope.version : undefined;
      if (publicPost && (!policyWrites || initial.scope.visibility !== 'public' || initial.scope.publicFromVersion !== publicPost.audience.publicFromVersion)) {
        throw safeFailure({ code: 'GROUP_CONTENT_CONFLICT' });
      }
      if (kind === 'comment') {
        await this.#requireRoot(initial.member, podId, parentId);
        await this.#assertReplyAllowed(accountId, podId, parentId);
        if (this.invitationBlocks || Object.hasOwn(initial.member, 'historyFromVersion')) await confirmSeat();
      }
      const organizer = kind === 'meetup' ? (await confirmSeat()).member : undefined;
      const staged = story ? await this.registry.stageStory(scope, captured.content, story, selected => sources[resolver](subject, accountId, selected), rootVersion)
        : await this.registry.stage(scope, captured.content, organizer ? { id: organizer.id, epoch: organizer.membershipRevision ?? 0 } : undefined,
          memberKey ? { memberKey, prepare: () => this.mentionDelivery.prepare(podId, accountId, mentionMemberId) } : undefined, rootVersion, publicPost?.audience);
      // An exact create retry may point at a root reserved before this seat joined.
      if (kind !== 'comment') await this.#requireRoot(initial.member, podId, staged.id);
      let published;
      if (story) {
        const completed = await this.authority.run(subject, accountId, { capture: false }, async current => {
          await confirmSeat(); return this.registry.publish(scope, staged.revision);
        }); published = completed.data;
      } else {
        if (kind === 'comment') await this.#assertReplyAllowed(accountId, podId, parentId);
        await confirmSeat();
        if (publicPost) await publicPost.confirm();
        if (kind === 'meetup' && this.meetupAnnouncementDelivery) {
          published = await this.registry.publish(scope, staged.revision, undefined, true);
          void this.meetupAnnouncementDelivery.deliver(podId, published.id).catch(() => {});
        } else published = await (this.replyDelivery ?? this.registry).publish(scope, staged.revision);
      }
      if (memberKey) await this.mentionDelivery.resume(published.id);
      return this.registry.prepareMemberMutation(accountId, 'create', scope, published);
    }, (saved, accountId, admin) => ({ podId, ...(kind === 'comment' ? { parentId } : {}), entry: row(saved, accountId, admin) }), observeOwner ? { observe: observeOwner } : {});
  }
  async create(subject, target, input, publicPost) {
    if (publicPost === undefined) return this.#create(subject, target, input, false);
    // Only the Nearby publisher supplies these controls, never a request body.
    fields(input, ['podId', 'kind', 'createRequestId', 'content']);
    fields(input.content, ['text']);
    if (input.kind !== 'post' || typeof publicPost?.confirm !== 'function') throw invalid();
    return this.#create(subject, target, input, true, publicPost);
  }
  async createFeed(subject, target, input) { return this.#create(subject, target, input, true); }

  async #reviseById(subject, target, input, cancel, feed = false) {
    fields(input, ['podId', 'id', 'requestId', 'expectedRevision'], [...(cancel ? [] : ['content']), ...(feed ? ['parentId'] : [])]);
    if (!cancel && !Object.hasOwn(input, 'content')) throw invalid();
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const { podId, id, requestId, expectedRevision, parentId } = input;
    const captured = captureGroupIdChange({ podId, id, ...(parentId === undefined ? {} : { parentId }) }, { requestId, expectedRevision, ...(cancel ? {} : { content: input.content }) }, cancel);
    if (!(feed ? ['post', 'comment'] : ['message', 'meetup']).includes(captured.kind)) throw invalid();
    if (feed && Object.hasOwn(input, 'parentId') !== (captured.kind === 'comment')) throw invalid();
    return this.#run(subject, target, captured.podId, false, 'revise', async (accountId, initial, confirmSeat) => {
      await this.#requireRoot(initial.member, captured.podId, captured.parentId ?? captured.id);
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
      await confirmSeat();
      const revised = await this.registry.revise(operation.scope, operation.change, operation.placement);
      return this.registry.prepareMemberMutation(accountId, 'revise', operation.scope, revised);
    }, (saved, accountId, admin) => ({ podId: captured.podId, ...(captured.kind === 'comment' ? { parentId: captured.parentId } : {}), entry: row(saved, accountId, admin) }));
  }
  async reviseOwnById(subject, target, input) { return this.#reviseById(subject, target, input, false); }
  async cancelOwnById(subject, target, input) { return this.#reviseById(subject, target, input, true); }
  async editFeed(subject, target, input) { return this.#reviseById(subject, target, input, false, true); }
  async #remove(subject, target, input, feed, moderationRequired = false, expectedRevision) {
    fields(input, ['podId', 'id'], feed ? ['parentId'] : []);
    if (target === undefined) throw safeFailure({ code: 'ACCOUNT_TARGET_REQUIRED' });
    const captured = captureGroupId(input);
    if (!(feed ? ['post', 'comment'] : ['message', 'meetup']).includes(captured.kind)) throw invalid();
    let literalScope;
    const observe = current => this.#member(current, captured.podId, literalScope?.ownerId, moderationRequired);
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
        try { receipt = await this.registry.removePublished(operation.scope, operation.placement, expectedRevision); }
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
    return this.#run(subject, target, podId, false, 'revise', async (accountId, initial, confirmSeat) => {
      const scope = { ...captured.scope, ownerId: accountId };
      await this.#requireRoot(initial.member, podId, groupIdForScope(scope));
      // An uncertain create can leave a staged record. Keep its exact retry viable.
      if (!await this.registry.readPublished(scope)) throw safeFailure({ code: 'GROUP_CONTENT_UNAVAILABLE' });
      await confirmSeat();
      const revised = await this.registry.revise(scope, captured.change);
      return this.registry.prepareMemberMutation(accountId, 'revise', scope, revised);
    }, (saved, accountId, admin) => ({ podId, entry: row(saved, accountId, admin) }));
  }
}
