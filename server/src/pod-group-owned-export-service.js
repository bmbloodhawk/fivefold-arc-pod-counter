import { captureOwnedFriendlyChallenge, captureOwnedPodToPlayerChallenge, friendlyChallengeKind, captureOwnedPlayerToPodContact, playerToPodContactKind,
  captureOwnedPlayerToPodHandoff, playerToPodHandoffKind, podToPodContactKind, podToPodHandoffKind } from './pod-friendly-challenge-values.js';
import { podToPlayerChallengeKind } from './pod-to-player-challenge-values.js';
import { podToPlayerHandoffKind, captureOwnedPodToPlayerHandoff, podToPlayerContactKind, captureOwnedPodToPlayerConsent } from './pod-to-player-contact-values.js';
import { captureOwnedChallengePolicy, challengePolicyKind } from './pod-scoped-challenge-values.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { captureOwnedPodReport } from '../../client/pod-report-values.mjs';
import { captureOwnedPodListing, podListingKind } from './community-nearby-pod-listings.js';
import { captureOwnedNearbyRequest, nearbyRequestKind } from './community-nearby-request-values.js';
import { captureOwnedPrivateFollow, privateFollowKind } from './private-follows.js';
import { captureOwnedComePlay, publicComePlayKind } from './public-come-play.js';

const plain = value => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const sourceStatus = {
  GROUP_EXPORT_INPUT: 400, GROUP_EXPORT_UNAVAILABLE: 503,
  GROUP_REGISTRY_INPUT: 400, GROUP_REGISTRY_CLOSED: 409, GROUP_REGISTRY_STORAGE: 503,
  GROUP_CONTENT_INPUT: 400, GROUP_CONTENT_ERASED: 409, GROUP_CONTENT_UNAVAILABLE: 404, GROUP_CONTENT_STORAGE: 503,
};
const messages = {
  400: 'Invalid owned group export request.', 404: 'Owned group content is unavailable.',
  409: 'Owned group content is closed or unavailable.', 503: 'Owned group export is unavailable. Try again later.',
};
function safeSourceFailure(error) {
  let code;
  try { code = error?.code; } catch { /* Source error details are never response data. */ }
  if (typeof code !== 'string' || !Object.hasOwn(sourceStatus, code)) code = 'GROUP_EXPORT_UNAVAILABLE';
  return Object.assign(new Error(messages[sourceStatus[code]]), { status: sourceStatus[code], code });
}
function captureOptions(input) {
  try {
    if (!plain(input) || Object.keys(input).some(key => !['limit', 'cursor', 'includeReports'].includes(key))) throw null;
    const { limit = 20, cursor = null, includeReports = false } = input;
    if (!Number.isInteger(limit) || limit < 1 || limit > 20
      || typeof includeReports !== 'boolean'
      || cursor !== null && (typeof cursor !== 'string' || cursor.length > 1024)) throw null;
    return { limit, cursor, ...(includeReports ? { includeReports } : {}) };
  } catch { throw safeSourceFailure({ code: 'GROUP_EXPORT_INPUT' }); }
}
const row = entry => {
  if (entry.kind === publicComePlayKind) return captureOwnedComePlay(entry);
  if (entry.kind === privateFollowKind) return captureOwnedPrivateFollow(entry);
  if (entry.kind === nearbyRequestKind) return captureOwnedNearbyRequest(entry);
  if (entry.kind === podListingKind) return captureOwnedPodListing(entry);
  if (entry.kind === podToPlayerContactKind) return captureOwnedPodToPlayerConsent(entry);
  if (entry.kind === podToPlayerHandoffKind) return captureOwnedPodToPlayerHandoff(entry);
  if (entry.kind === podToPlayerChallengeKind) return captureOwnedPodToPlayerChallenge(entry);
  if (entry.kind === challengePolicyKind) return captureOwnedChallengePolicy(entry);
  if (entry.kind === friendlyChallengeKind) return captureOwnedFriendlyChallenge(entry);
  if ([playerToPodContactKind, podToPodContactKind].includes(entry.kind)) return captureOwnedPlayerToPodContact(entry);
  if ([playerToPodHandoffKind, podToPodHandoffKind].includes(entry.kind)) return captureOwnedPlayerToPodHandoff(entry);
  if (entry.kind === 'pod-report') return captureOwnedPodReport(entry);
  if (entry.kind === 'plan-participation') return { kind: entry.kind, podId: entry.podId, planId: entry.planId,
    ...(entry.externalId ? { externalId: entry.externalId } : { memberId: entry.memberId }),
    ...(Object.hasOwn(entry, 'state') ? { state: entry.state, version: entry.version, planRevision: entry.planRevision } : {}),
    ...(entry.attendance ? { attendance: { ...entry.attendance } } : {}) };
  const parent = entry.kind === 'comment' ? { parentId: entry.parentId } : {};
  if (entry.state === 'body-unobserved') return { id: entry.id, podId: entry.podId, kind: entry.kind, ...parent, state: 'body-unobserved' };
  if (entry.state !== undefined && entry.state !== 'staged') throw safeSourceFailure({ code: 'GROUP_EXPORT_UNAVAILABLE' });
  return { id: entry.id, podId: entry.podId, kind: entry.kind, ...parent, createdAt: entry.createdAt,
    updatedAt: entry.updatedAt, revision: entry.revision, content: structuredClone(entry.content),
    ...(entry.story ? { story: structuredClone(entry.story) } : {}),
    ...(entry.kind === 'meetup' && entry.attendance ? { attendance: { ...entry.attendance } } : {}),
    ...(entry.state === 'staged' ? { state: 'staged' } : {}),
    ...(entry.kind === 'meetup' && Object.hasOwn(entry, 'invitations') ? { invitations: structuredClone(entry.invitations) } : {}) };
};

// Unused owned-content reader. A trusted caller verifies the provider subject
// and supplies an already captured existing target on EVERY call, including page 1.
export class PodGroupOwnedExportService {
  #authority;
  #registry;
  constructor({ accountHistory, registry } = {}) {
    this.#authority = new ExistingAccountAuthority({ accountHistory });
    if (['prepareOwnedExport', 'finalizeOwnedExport', 'assertAuthorAvailable'].some(key => typeof registry?.[key] !== 'function')) {
      throw new TypeError('Owned export requires registered content and final retention observations.');
    }
    this.#registry = registry;
  }
  async exportPage(verifiedSubject, frozenTarget, input = {}) {
    const options = captureOptions(input);
    let batch, failure, failed = false;
    const completed = await this.#authority.run(verifiedSubject, frozenTarget, {}, async owner => {
      // Catch ALL source outcomes here so only the canonical helper can supply
      // an account error. Its final observations supersede source success/failure.
      try { batch = await this.#registry.prepareOwnedExport(owner, options); }
      catch (error) { failure = safeSourceFailure(error); failed = true; }
    });
    if (failed) {
      try { await this.#registry.assertAuthorAvailable(completed.accountId); }
      catch (error) { throw safeSourceFailure(error); }
      throw failure;
    }
    try {
      // Payload was read inside the account helper. Only metadata may be read now.
      const page = await this.#registry.finalizeOwnedExport(completed.accountId, batch);
      return { targetAccountId: completed.accountId,
        data: { entries: page.entries.map(row), nextCursor: page.nextCursor } };
    } catch (error) { throw safeSourceFailure(error); }
  }
}
