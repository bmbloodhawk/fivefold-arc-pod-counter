import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { isDeepStrictEqual } from 'node:util';
import { AccountHistory } from './account-history.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { PodGroupRegistry } from './pod-group-registry.js';
import { PublicIntroductions, introductionShape as exact, introductionId, introductionAccount } from './public-introductions.js';
import { captureNearbyTarget } from './community-nearby-request-values.js';
import { followFailure as fail, captureFollowIntent, privateFollowReplay, podIntroductionId, podIntroductionIdFor } from './private-follows.js';

function manifestOf(value) {
  if (!exact(value, ['accounts']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50) return null;
  const subjects = new Map(), accounts = new Set();
  for (const pair of value.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !introductionAccount(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  return { subjects, accounts };
}
const publicRow = point => ({ introductionId: point.introductionId, publicationRevision: point.revision,
  displayName: point.displayName, introduction: point.introduction, locationLabel: point.locationLabel });
const conflict = () => fail('FOLLOW_CONFLICT', 409);
const missing = () => fail('FOLLOW_UNAVAILABLE', 404);
const target = value => { if (!exact(value, ['introductionId']) || !introductionId(value.introductionId)) throw fail('FOLLOW_INPUT', 400); return value.introductionId; };

class PrivateFollowService {
  constructor(history, registry, manifest, pods) {
    this.pods = pods;
    this.history = history; this.blocks = new MeetupInvitationBlocks(history.store); this.registry = registry; this.manifest = manifest;
    this.authority = new ExistingAccountAuthority({ accountHistory: history }); this.introductions = new PublicIntroductions({ store: history.store });
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  allowsPodFollows(subject) {
    return this.allowsSubject(subject) && this.pods?.allowsPair(subject, this.manifest.subjects.get(subject)) === true;
  }
  async #assertFollower(owner) {
    if (await this.history.isAccountAvailable(owner) !== true) throw fail('ACCOUNT_TARGET_CHANGED', 409);
  }
  async #run(subject, frozenTarget, action) {
    if (!this.allowsSubject(subject)) throw fail('FOLLOW_FORBIDDEN', 403);
    const checks = [], result = await this.authority.run(subject, frozenTarget, {}, account => {
      if (account !== this.manifest.subjects.get(subject)) throw fail('ACCOUNT_TARGET_CHANGED', 409);
      return action(account, checks);
    });
    for (const check of checks) await check(); return result;
  }
  async #current(point) {
    if (point?.state !== 'active' || !point.following || !this.manifest.accounts.has(point.publisherId)) return null;
    try { await this.registry.assertPrivateFollowPair(point); }
    catch (cause) { if (cause?.code === 'GROUP_REGISTRY_CLOSED') return null; throw cause; }
    await this.#assertFollower(point.followerId);
    if (await this.history.isAccountAvailable(point.publisherId) !== true || await this.blocks.between(point.followerId, point.publisherId)) return null;
    if (point.podId) {
      const candidate = await this.pods?.followedPod(point.followerId, point.podId);
      if (!candidate || candidate.accountId !== point.publisherId
        || (candidate.point.publicationLifetime ?? candidate.point.revision) !== point.publicationLifetime) return null;
      return { introductionId: point.introductionId, revision: candidate.point.revision,
        displayName: candidate.point.displayName, introduction: candidate.point.introduction, locationLabel: '' };
    }
    const publication = await this.introductions.read(point.introductionId);
    if (!publication || publication.state !== 'active' || !publication.published || publication.ownerId !== point.publisherId
      || publication.publicationLifetime !== point.publicationLifetime) return null;
    return { ...publication, introductionId: point.introductionId };
  }
  async #state(owner, id, point, checks) {
    if (point?.state !== 'active') {
      checks.push(async () => {
        if (!isDeepStrictEqual(await this.registry.readPrivateFollow(owner, id), point)) throw conflict();
        await this.#assertFollower(owner);
      });
      return { introductionId: id, revision: 0, following: false };
    }
    const publication = await this.#current(point), state = { introductionId: id, revision: point.revision, following: Boolean(publication) };
    checks.push(async () => {
      if (!await this.registry.privateFollowRetained(point)) throw conflict();
      if (publication && !isDeepStrictEqual(await this.#current(point), publication)) throw conflict();
      if (!publication) await this.#assertFollower(owner);
    });
    return state;
  }
  pod(subject, frozenTarget, value, follow) {
    if (!this.allowsPodFollows(subject)) throw missing();
    if (!exact(value, ['target', ...(follow ? ['requestId', 'expectedRevision'] : [])])) throw fail('FOLLOW_INPUT', 400);
    let source;
    try { source = captureNearbyTarget(value.target); } catch { throw fail('FOLLOW_INPUT', 400); }
    if (source.kind !== 'pod') throw fail('FOLLOW_INPUT', 400);
    const intent = follow && captureFollowIntent({ operation: 'follow', requestId: value.requestId,
      expectedRevision: value.expectedRevision, publicationRevision: source.publicationRevision });
    return this.#run(subject, frozenTarget, async (owner, checks) => {
      let witness;
      try { witness = await this.pods.resolveForRequest(owner, source); }
      catch (cause) { if ([403, 404, 409].includes(cause?.status)) throw missing(); throw cause; }
      const { accountId: publisherId, id: podId, point: listing } = witness;
      if (!this.manifest.accounts.has(publisherId)) throw missing();
      const id = podIntroductionIdFor(publisherId, podId);
      const pair = { followerId: owner, publisherId, podId, introductionId: id };
      const point = follow ? await this.registry.changePrivateFollow(pair, intent, listing.publicationLifetime ?? listing.revision)
        : await this.registry.readPrivateFollow(owner, id);
      const state = await this.#state(owner, id, point, checks);
      checks.push(async () => {
        if (!isDeepStrictEqual(await this.pods.followedPod(owner, podId), witness)) throw conflict();
      });
      return { state };
    });
  }
  state(subject, frozenTarget, value) {
    const id = target(value);
    return this.#run(subject, frozenTarget, async (owner, checks) => ({ state: await this.#state(owner, id, await this.registry.readPrivateFollow(owner, id), checks) }));
  }
  change(subject, frozenTarget, value, operation) {
    const follow = operation === 'follow';
    if (!exact(value, ['introductionId', 'requestId', 'expectedRevision', ...(follow ? ['publicationRevision'] : [])]) || !(introductionId(value.introductionId) || !follow && podIntroductionId(value.introductionId))) throw fail('FOLLOW_INPUT', 400);
    const id = value.introductionId, intent = captureFollowIntent({ operation, requestId: value.requestId, expectedRevision: value.expectedRevision,
      ...(follow ? { publicationRevision: value.publicationRevision } : {}) });
    return this.#run(subject, frozenTarget, async (owner, checks) => {
      const previous = await this.registry.readPrivateFollow(owner, id);
      if (!follow && previous?.state !== 'active') return { state: await this.#state(owner, id, previous, checks) };
      const replay = privateFollowReplay(previous, intent);
      let publisher = previous?.publisherId, lifetime = previous?.publicationLifetime, publication;
      if (follow && !replay) {
        publication = await this.introductions.read(id);
        if (!publication || publication.state !== 'active' || !publication.published || !this.manifest.accounts.has(publication.ownerId)) throw missing();
        if (publication.ownerId === owner) throw fail('FOLLOW_FORBIDDEN', 403);
        if (publication.revision !== intent.publicationRevision) throw conflict();
        publisher = publication.ownerId; lifetime = publication.publicationLifetime;
      }
      if (!publisher || !this.manifest.accounts.has(publisher) || await this.history.isAccountAvailable(publisher) !== true) throw missing();
      if (follow && await this.blocks.between(owner, publisher)) throw missing();
      const pair = { followerId: owner, publisherId: publisher, introductionId: id, ...(previous?.podId ? { podId: previous.podId } : {}) };
      const point = await this.registry.changePrivateFollow(pair, intent, lifetime);
      const state = await this.#state(owner, id, point, checks);
      if (publication) checks.push(async () => {
        if (await this.history.isAccountAvailable(publisher) !== true || await this.blocks.between(owner, publisher) || !isDeepStrictEqual(await this.introductions.read(id), publication)) throw conflict();
      });
      return { state };
    });
  }
  saved(subject, frozenTarget, value, includePods = false) {
    if (!exact(value, ['limit', 'cursor']) || !Number.isInteger(value.limit) || value.limit < 1 || value.limit > 12
      || value.cursor !== null && (typeof value.cursor !== 'string' || value.cursor.length > 512)) throw fail('FOLLOW_INPUT', 400);
    const options = { limit: value.limit, cursor: value.cursor };
    return this.#run(subject, frozenTarget, async (owner, checks) => {
      const page = await this.registry.listPrivateFollows(owner, options), candidates = [], result = { cards: [], nextCursor: page.nextCursor };
      for (const ref of page.items) {
        if (ref.podId && (!includePods || !this.allowsPodFollows(subject))) continue;
        const point = await this.registry.readPrivateFollow(owner, ref.introductionId), publication = await this.#current(point);
        if (publication) candidates.push({ point, publication, card: { introductionId: point.introductionId, revision: point.revision, following: true, introduction: publicRow(publication) } });
      }
      checks.push(async () => {
        await this.registry.assertPrivateFollowOwner(owner);
        await this.#assertFollower(owner);
        // A fast Pod check can finish before a slower sibling. Keep the
        // visibility guard until every candidate has finished.
        const guards = candidates.map(({ point }) => point.podId && this.pods.watchVisibility(point.podId));
        const completed = await Promise.allSettled(candidates.map(async captured => await this.registry.privateFollowRetained(captured.point)
          && isDeepStrictEqual(await this.#current(captured.point), captured.publication) ? captured.card : null));
        const hidden = guards.map(finish => finish && finish());
        const failed = completed.find(item => item.status === 'rejected'); if (failed) throw failed.reason;
        result.cards = completed.filter((item, i) => item.value && !hidden[i]).map(item => item.value);
      });
      return result;
    });
  }
}
export function createPrivateFollowService({ appEnv, cohortOnly = false, manifest, podPrivacyReady, accountHistory, registry, publicIntroductions, nearbyPodDiscovery } = {}) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !manifest) return null;
  const fixed = manifestOf(manifest); if (!fixed) return null;
  if (podPrivacyReady !== true || !(accountHistory instanceof AccountHistory) || !(registry instanceof PodGroupRegistry)
    || typeof accountHistory.store?.read !== 'function' || typeof accountHistory.store?.update !== 'function'
    || typeof publicIntroductions?.allowsPair !== 'function'
    || [...fixed.subjects].some(([subject, account]) => publicIntroductions.allowsPair(subject, account) !== true)) return null;
  return new PrivateFollowService(accountHistory, registry, fixed, nearbyPodDiscovery);
}
