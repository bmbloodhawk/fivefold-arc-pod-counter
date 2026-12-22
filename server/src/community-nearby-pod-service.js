import { isDeepStrictEqual } from 'node:util';
import { resolveNearbyPodPost } from './community-nearby-pod-posts.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { podVisibility } from './competitions.js';
import { digest } from './competition-values.js';
import { podOwnership, requirePodOwner } from './pod-ownership.js';
import { challengeGeneration, challengeMembershipEpoch, challengeRestricted } from './pod-scoped-challenge-values.js';
import { rankNearbyPlayers } from './community-nearby-ranking.js';
import { captureNearbyTarget, requestConflict } from './community-nearby-request-values.js';
import { nearbyAccountId, nearbyAreaId } from './database-nearby-query.js';
import { nearbyStagingCohortLimit, readNearbyStagingArea } from './community-nearby-staging.js';
import { currentListings, watchPublication } from './pending-publication.js';
import { watchPendingRead } from './pending-read.js';
import { PodPublicListings, capturePodPublisherBinding, exactPodListingShape as shape, ownedPodListing, podListingPath,
  podListingFailure as failure, podListingId, podListingKind } from './community-nearby-pod-listings.js';

function manifestOf(value) {
  if (!shape(value, ['accounts', 'pods', 'areas']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50
    || !Array.isArray(value.pods) || value.pods.length < 1 || value.pods.length > 50
    || !Array.isArray(value.areas) || value.areas.length < 1 || value.areas.length > 8) return null;
  const subjects = new Map(), accounts = new Set(), pods = new Set(), areas = new Set();
  for (const pair of value.accounts) {
    if (!shape(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !nearbyAccountId(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  for (const id of value.pods) { if (!podListingId(id) || pods.has(id)) return null; pods.add(id); }
  for (const id of value.areas) { if (!nearbyAreaId(id) || areas.has(id)) return null; areas.add(id); }
  return { subjects, accounts, pods, areas };
}
// Only the identity and directory within this observation may share a read.
// The next owner or host check must observe the directory again.
export async function nearbyPodIdentity(competitions, account) {
  const view = account && await competitions.sharedIdentityView?.();
  if (view) return { identity: view.identity(account), directory: view.directory };
  return { identity: await competitions.identity(account), directory: await competitions.directory() };
}

class NearbyPodDiscovery {
  constructor(history, competitions, registry, manifest, now, cohortOnly) {
    this.history = history; this.competitions = competitions; this.registry = registry; this.manifest = manifest; this.now = now;
    this.cohortOnly = cohortOnly;
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
    this.listings = new PodPublicListings({ store: registry.store }); this.blocks = new MeetupInvitationBlocks(history.store);
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  allowsPair(subject, account) { return this.allowsSubject(subject) && this.manifest.subjects.get(subject) === account; }
  #run(subject, target, operation) {
    if (!this.allowsSubject(subject)) throw failure('NEARBY_FORBIDDEN', 403);
    return this.authority.run(subject, target, {}, account => {
      if (account !== this.manifest.subjects.get(subject)) throw failure('ACCOUNT_TARGET_CHANGED', 409);
      return operation(account);
    });
  }
  runForPosts(subject, target, operation) { return this.#run(subject, target, operation); }
  async ownerWitness(account, id) {
    const { identity, directory } = await nearbyPodIdentity(this.competitions, account), key = digest(account);
    if (directory.closed[key] || directory.deletedScopes[id] || directory.accounts[key] !== identity || directory.identities[identity]?.accountKey !== key) throw failure('NEARBY_FORBIDDEN', 403);
    const source = await this.competitions.observeScope('pod', id), policy = podOwnership(source, directory);
    const member = Object.values(source.members).find(row => row.identityId === identity && row.status === 'active' && row.kind === 'member');
    requirePodOwner(policy, member?.id);
    const visibility = podVisibility(source);
    if (visibility === 'hidden') throw failure('NEARBY_FORBIDDEN', 403);
    if (member?.scopedChallenge != null && (!shape(member.scopedChallenge, ['generation', 'restricted'])
      || typeof member.scopedChallenge.restricted !== 'boolean')) throw failure();
    if (!member || member.scopedChallengeErased || challengeRestricted(member)) throw failure('NEARBY_FORBIDDEN', 403);
    const tenure = policy.tenures.get(member.id);
    const binding = capturePodPublisherBinding({ accountId: account, memberId: member.id, identityId: identity,
      membershipEpoch: challengeMembershipEpoch(member), adminOrder: tenure?.order, adminSince: tenure?.since,
      restrictionGeneration: challengeGeneration(member),
      ...(source.hiddenSinceVersion ? { hiddenSinceVersion: source.hiddenSinceVersion } : {}) });
    return { binding, podId: id, version: source.version,
      ...(visibility === 'public' ? { publicFromVersion: source.publicFromVersion } : {}) };
  }
  async ownerBinding(account, id) { return (await this.ownerWitness(account, id)).binding; }
  #pod(input, fields) {
    if (!shape(input, fields) || !this.manifest.pods.has(input.podId)) throw failure('NEARBY_INPUT', 400);
    return input.podId;
  }
  get(subject, target, input) {
    const id = this.#pod(input, ['podId']);
    return this.#run(subject, target, async account => {
      const binding = await this.ownerBinding(account, id);
      await this.registry.assertPublicPodListingAvailable({ kind: podListingKind, podId: id, ownerId: account, ownerBinding: binding });
      const point = await this.listings.read(id);
      if (point?.state === 'closed') throw failure('NEARBY_CONFLICT', 409);
      if (!isDeepStrictEqual(await this.ownerBinding(account, id), binding)) throw failure('NEARBY_CONFLICT', 409);
      await this.registry.assertPublicPodListingAvailable({ kind: podListingKind, podId: id, ownerId: account, ownerBinding: binding });
      return { profile: ownedPodListing(point, binding) };
    });
  }
  async save(subject, target, input) {
    let fixed; try { fixed = structuredClone(input); } catch { throw failure('NEARBY_INPUT', 400); }
    const id = this.#pod(fixed, ['podId', 'expectedRevision', 'discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability']);
    if (fixed.areaId !== null && !this.manifest.areas.has(fixed.areaId)) throw failure('NEARBY_INPUT', 400);
    const { podId, ...change } = fixed;
    return this.#run(subject, target, async account => {
      const binding = await this.ownerBinding(account, id);
      const value = { kind: podListingKind, podId: id, ownerId: account, ownerBinding: binding };
      const attempt = await this.listings.prepare(id, change, binding);
      const confirm = async () => {
        if (await this.history.isAccountAvailable(account) !== true || !isDeepStrictEqual(await this.ownerBinding(account, id), binding)) throw failure('NEARBY_CONFLICT', 409);
      };
      return { profile: await this.registry.savePublicPodListing(value, attempt, confirm) };
    });
  }
  watchVisibility(id) {
    return watchPendingRead(this.competitions.store, [id + '/visibility']);
  }
  async #candidate(viewer, row) {
    const finish = this.watchVisibility(row.id);
    let result, changed;
    try { result = await this.#readCandidate(viewer, row); }
    finally { changed = finish(); }
    return changed ? null : result;
  }
  async #readCandidate(viewer, { id, point }) {
    const account = point.ownerBinding.accountId;
    if (!this.manifest.pods.has(id) || !this.manifest.accounts.has(account) || viewer === account || await this.history.isAccountAvailable(account) !== true) return null;
    const value = { kind: podListingKind, podId: id, ownerId: account, ownerBinding: point.ownerBinding };
    try {
      if (!isDeepStrictEqual(await this.ownerBinding(account, id), point.ownerBinding)) return null;
      if (await this.blocks.blocks(viewer, account) || await this.blocks.blocks(account, viewer)) return null;
      await this.registry.confirmPublicPodListing(value);
    } catch (cause) { if ([403, 404, 409].includes(cause?.status)) return null; throw cause; }
    const current = await this.listings.read(id);
    if (!isDeepStrictEqual(current, point)) return null;
    return { id, accountId: account, point, projection: { listingId: current.listingId, displayName: current.displayName, introduction: current.introduction,
      deckExpectations: current.deckExpectations, availability: current.availability } };
  }
  async #area(areaId) {
    if (!this.cohortOnly) return this.listings.area(areaId);
    try {
      const points = await readNearbyStagingArea(this.manifest.pods, areaId, id => this.listings.read(id));
      return points.map(([id, point]) => ({ id, point }));
    } catch { throw failure(); }
  }
  async followedPod(viewer, id) {
    if (!this.manifest.accounts.has(viewer) || !this.manifest.pods.has(id)) return null;
    const point = await this.listings.read(id);
    if (!point?.browseAreaId || !this.manifest.areas.has(point.browseAreaId)) return null;
    return this.#candidate(viewer, { id, point });
  }
  async #selectedListing(input) {
    const target = captureNearbyTarget(input);
    if (target.kind !== 'pod' || !this.manifest.areas.has(target.areaId)) throw requestConflict();
    const rows = (await this.#area(target.areaId)).filter(row => row.point.listingId === target.listingId);
    if (rows.length !== 1 || rows[0].point.revision !== target.publicationRevision) throw requestConflict();
    return rows[0];
  }
  async resolveForRequest(viewer, input) {
    const result = await this.#candidate(viewer, await this.#selectedListing(input));
    if (!result) throw requestConflict(); return result;
  }
  async resolveForPostReport(viewer, input, postRef) {
    const { id, point } = await this.#selectedListing(input);
    // The exact post resolver checks current listing, owner, account, bilateral
    // blocks and registry. No separate candidate read is needed in this phase.
    let postId;
    const post = await resolveNearbyPodPost(this, id, point, postRef, undefined, undefined,
      { viewer, onResolved: current => { postId = current; } });
    if (!post || !postId) throw requestConflict();
    return { id, point, accountId: point.ownerBinding.accountId, postId };
  }
  async confirmForRequest(viewer, witness) {
    const result = await this.#candidate(viewer, witness);
    if (!result) throw requestConflict(); return result;
  }
  async browse(subject, target, input, limit) {
    if (!shape(input, ['areaId', 'preferences']) || !this.manifest.areas.has(input.areaId)) throw failure('NEARBY_INPUT', 400);
    const area = input.areaId; let preferences;
    try { preferences = structuredClone(input.preferences); rankNearbyPlayers({ viewer: preferences, candidates: [], rotationDay: 0, limit }); }
    catch { throw failure('NEARBY_INPUT', 400); }
    const { accountId, data: eligible } = await currentListings(track => this.#run(subject, target, async viewer => {
      const rows = await this.#area(area), eligible = [];
      for (const { id, point } of rows) {
        const { accountId: owner, memberId } = point.ownerBinding;
        const publication = watchPublication(this.registry.store, podListingPath(id), point.revision, this.blocks, viewer, owner);
        const registry = this.registry.watchPublicPodListing(id, owner);
        const membership = watchPendingRead(this.competitions.store, [owner, id + '/' + memberId, id + '/visibility']);
        track(point, () => [publication(), registry(), membership()].some(Boolean));
      }
      for (let offset = 0; offset < rows.length; offset += 8) {
        const completed = await Promise.allSettled(rows.slice(offset, offset + 8).map(row => this.#readCandidate(viewer, row)));
        if (completed.some(result => result.status === 'rejected')) throw failure();
        for (const result of completed) if (result.value) eligible.push(result.value);
      }
      return eligible;
    }));
    const revisions = new Map(eligible.map(row => [row.point.listingId, row.point.revision]));
    const pods = rankNearbyPlayers({ viewer: preferences, candidates: eligible.map(row => row.projection), rotationDay: Math.floor(this.now() / 86_400_000), limit })
      .map(row => ({ ...row, publicationRevision: revisions.get(row.listingId) }));
    return { accountId, data: limit === undefined ? { pods } : { pods, hasMore: eligible.length > limit } };
  }
}
export function createNearbyPodDiscovery({ appEnv, manifest, podPrivacyReady = false, accountHistory, competitions, registry, now = Date.now, cohortOnly = false } = {}) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !manifest) return null;
  const cohort = appEnv === 'staging';
  const fixed = manifestOf(manifest);
  if (!fixed || cohort && (fixed.accounts.size > nearbyStagingCohortLimit || fixed.pods.size > nearbyStagingCohortLimit)
    || !podPrivacyReady || !competitions?.podOwnershipEnabled || typeof now !== 'function'
    || typeof accountHistory?.existingAccount !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function') return null;
  return new NearbyPodDiscovery(accountHistory, competitions, registry, fixed, now, cohort);
}
