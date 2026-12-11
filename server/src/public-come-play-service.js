import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { challengeMembershipEpoch } from './pod-scoped-challenge-values.js';
import { nearbyFixtureAreas } from '../../client/nearby-areas.mjs';
import {
  captureComePlayReference, comePlayAccount, comePlayCaption, comePlayDigest, comePlayError, comePlayId, comePlayIdFor,
  comePlayPlan, comePlayPod, comePlayRevision, comePlayShape, comePlaySourceRevision, publicComePlayKind,
} from './public-come-play.js';

const planFields = ['podId', 'planId', 'planRevision'];
const planKey = ({ podId, planId }) => podId + '/' + planId;
const inputError = () => comePlayError('INPUT', 400);
const missing = () => comePlayError('UNAVAILABLE', 404);
const conflict = () => comePlayError('CONFLICT', 409);
const concealed = new Set(['GROUP_REGISTRY_CLOSED', 'GROUP_CONTENT_UNAVAILABLE', 'COMPETITION_ACCESS',
  'COMPETITION_NOT_FOUND', 'POD_DELETED', 'IDENTITY_CLOSED']);
const listingUnavailable = cause => concealed.has(cause?.code) || ['COME_PLAY_UNAVAILABLE', 'GROUP_CONTENT_ERASED'].includes(cause?.code);

function captureManifest(input) {
  if (!comePlayShape(input, ['accounts', 'plans']) || !Array.isArray(input.accounts) || input.accounts.length < 1 || input.accounts.length > 50
    || !Array.isArray(input.plans) || input.plans.length < 1 || input.plans.length > 50) return null;
  const subjects = new Map(), accounts = new Set(), plans = new Map();
  for (const row of input.accounts) {
    if (!comePlayShape(row, ['providerSubject', 'accountId']) || typeof row.providerSubject !== 'string' || !row.providerSubject.trim()
      || row.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(row.providerSubject) || !comePlayAccount(row.accountId)
      || subjects.has(row.providerSubject) || accounts.has(row.accountId)) return null;
    subjects.set(row.providerSubject, row.accountId);
    accounts.add(row.accountId);
  }
  for (const row of input.plans) {
    const labelled = Object.hasOwn(row ?? {}, 'venueCaption');
    if (!comePlayShape(row, ['podId', 'planId', ...(labelled ? ['venueCaption'] : [])]) || !comePlayPod(row.podId)
      || !comePlayPlan(row.planId) || labelled && !comePlayCaption(row.venueCaption) || plans.has(planKey(row))) return null;
    plans.set(planKey(row), row.venueCaption ?? null);
  }
  return { subjects, accounts, plans };
}
function captureBrowseManifest(input, publishingPlans) {
  if (!comePlayShape(input, ['areas']) || !Array.isArray(input.areas) || input.areas.length !== nearbyFixtureAreas.length) return null;
  const areas = new Map(), mapped = new Set();
  for (const area of input.areas) {
    if (!comePlayShape(area, ['areaId', 'plans']) || !nearbyFixtureAreas.some(row => row.id === area.areaId) || areas.has(area.areaId)
      || !Array.isArray(area.plans) || area.plans.length > 8) return null;
    const plans = [];
    for (const plan of area.plans) {
      if (!comePlayShape(plan, ['podId', 'planId']) || !comePlayPod(plan.podId) || !comePlayPlan(plan.planId)
        || !publishingPlans.has(planKey(plan)) || mapped.has(planKey(plan))) return null;
      mapped.add(planKey(plan)); plans.push({ ...plan });
    }
    areas.set(area.areaId, plans);
  }
  return areas;
}
function capturePlan(input, publish = false) {
  if (!comePlayShape(input, [...planFields, ...(publish ? ['expectedRevision', 'previewDigest'] : [])]) || !comePlayPod(input.podId)
    || !comePlayPlan(input.planId) || !comePlaySourceRevision(input.planRevision)
    || publish && (!comePlayRevision(input.expectedRevision) || input.expectedRevision === Number.MAX_SAFE_INTEGER
      || !comePlayDigest(input.previewDigest))) throw inputError();
  return { ...input };
}

class PublicComePlayService {
  #previewKey = randomBytes(32);
  constructor({ manifest, browseAreas, accountHistory, competitions, registry, now }) {
    this.manifest = manifest;
    this.history = accountHistory;
    this.competitions = competitions;
    this.registry = registry;
    this.browseAreas = browseAreas;
    this.now = now;
    this.authority = new ExistingAccountAuthority({ accountHistory });
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  allowsBrowse() { return this.browseAreas !== null; }
  async #run(subject, target, action) {
    if (!this.allowsSubject(subject)) throw comePlayError('FORBIDDEN', 403);
    const checks = [];
    try {
      const result = await this.authority.run(subject, target, {}, account => {
        if (account !== this.manifest.subjects.get(subject)) throw conflict();
        return action(account, checks);
      });
      for (const check of checks) await check();
      return result;
    } catch (cause) {
      if (concealed.has(cause?.code)) throw missing();
      throw cause;
    }
  }
  async #host(reference) {
    const identityId = await this.competitions.identity(reference.ownerId);
    const first = await this.competitions.observeScope('pod', reference.podId);
    const directory = await this.competitions.directory(first, reference.ownerId);
    const pod = await this.competitions.observeScope('pod', reference.podId);
    const member = pod.members[reference.memberId], key = digest(reference.ownerId);
    if (pod.version !== first.version || !member || member.id !== reference.memberId || member.kind !== 'member'
      || member.status !== 'active' || member.identityId !== identityId || identityId !== reference.identityId
      || challengeMembershipEpoch(member) !== reference.membershipEpoch || directory.closed[key] || directory.deletedScopes[reference.podId]
      || directory.accounts[key] !== identityId || directory.identities[identityId]?.accountKey !== key) throw missing();
    return pod.version;
  }
  async #source(owner, input, observed) {
    const key = planKey(input);
    if (!this.manifest.accounts.has(owner) || !this.manifest.plans.has(key)) throw missing();
    const plan = observed ?? await this.registry.resolvePublished(input.podId, input.planId, undefined, true);
    if (!plan || plan.scope.kind !== 'meetup' || plan.scope.ownerId !== owner || plan.entry.revision !== input.planRevision
      || plan.entry.content.status !== 'scheduled' || !plan.attendanceHost) throw missing();
    const reference = captureComePlayReference({
      kind: publicComePlayKind, podId: input.podId, ownerId: owner, planId: input.planId, planRevision: input.planRevision,
      memberId: plan.attendanceHost.id, identityId: await this.competitions.identity(owner), membershipEpoch: plan.attendanceHost.epoch,
    });
    const { title, startsAt, timeZone } = plan.entry.content, venueCaption = this.manifest.plans.get(key);
    const card = { id: comePlayIdFor(reference), title, startsAt, timeZone, ...(venueCaption ? { venueCaption } : {}) };
    return { reference, plan, card };
  }
  async #confirmSource(source) {
    const { reference } = source;
    if (await this.history.isAccountAvailable(reference.ownerId) !== true) throw missing();
    const version = await this.#host(reference);
    await this.#confirmPlan(source);
    await this.#confirmPodVersion(source, version);
    return version;
  }
  async #confirmPlan({ reference, plan }) {
    if (!await this.registry.confirmNearbyPlan({ scope: plan.scope, placement: plan.placement, revision: reference.planRevision })) throw missing();
  }
  async #confirmPodVersion({ reference }, version) {
    if ((await this.competitions.observeScope('pod', reference.podId)).version !== version) throw missing();
  }
  #previewDigest(source, expectedRevision) {
    return createHmac('sha256', this.#previewKey).update(JSON.stringify([source.reference, source.card, expectedRevision])).digest('hex');
  }
  preview(subject, target, input) {
    const fixed = capturePlan(input);
    return this.#run(subject, target, async (owner, checks) => {
      const source = await this.#source(owner, fixed);
      const point = await this.registry.readPublicComePlay(source.card.id);
      if (point?.state === 'closed') throw missing();
      const expectedRevision = point?.revision ?? 0;
      checks.push(async () => {
        if (!isDeepStrictEqual(await this.registry.readPublicComePlay(source.card.id), point)) throw conflict();
        await this.#confirmSource(source);
      });
      return { card: source.card, expectedRevision, previewDigest: this.#previewDigest(source, expectedRevision) };
    });
  }
  publish(subject, target, input) {
    const fixed = capturePlan(input, true);
    return this.#run(subject, target, async (owner, checks) => {
      const source = await this.#source(owner, fixed);
      const { reference, card } = source, { expectedRevision, previewDigest } = fixed;
      const lastIntent = digest(['publish', previewDigest]), projectionDigest = digest(card);
      const previous = await this.registry.readPublicComePlay(card.id);
      const replay = previous?.revision === expectedRevision + 1 && previous.lastIntent === lastIntent
        && previous.published && previous.projectionDigest === projectionDigest;
      if (previous?.state === 'closed' || !replay && (previous?.revision ?? 0) !== expectedRevision) throw conflict();
      if (!replay && !timingSafeEqual(Buffer.from(previewDigest, 'hex'), Buffer.from(this.#previewDigest(source, expectedRevision), 'hex'))) {
        throw conflict();
      }
      await this.#confirmSource(source);
      const point = replay ? previous : await this.registry.commitPublicComePlay(reference, expectedRevision, {
        published: true, lastIntent, projectionDigest, ...(card.venueCaption ? { venueCaption: card.venueCaption } : {}),
      }, () => this.#confirmSource(source));
      checks.push(() => this.#confirmPublic(owner, source, point));
      return { card, revision: point.revision };
    });
  }
  async #confirmPublic(viewer, source, point) {
    if (await this.history.isAccountAvailable(viewer) !== true || !await this.registry.confirmPublicComePlay(point)) throw missing();
    const version = await this.#confirmSource(source);
    if (!await this.registry.confirmPublicComePlay(point)) throw missing();
    // Finish the authority waits before the final source and point reads.
    // Recheck the plan after the Pod observation, and the card after both.
    if (await this.history.isAccountAvailable(viewer) !== true
      || viewer !== source.reference.ownerId && await this.history.isAccountAvailable(source.reference.ownerId) !== true) throw missing();
    await this.#confirmPodVersion(source, version);
    await this.#confirmPlan(source);
    if (!isDeepStrictEqual(await this.registry.readPublicComePlay(source.card.id), point)) throw missing();
  }
  #isPublished(source, point) {
    return point?.state === 'active' && point.published && isDeepStrictEqual(point.reference, source.reference)
      && digest(source.card) === point.projectionDigest;
  }
  list(subject, target, input) {
    if (!comePlayShape(input, ['areaId']) || !this.browseAreas?.has(input.areaId)) throw inputError();
    const { areaId } = input;
    return this.#run(subject, target, async (viewer, checks) => {
      const cutoff = this.now();
      const candidates = await Promise.all(this.browseAreas.get(areaId).map(async plan => {
        try {
          const observed = await this.registry.resolvePublished(plan.podId, plan.planId, undefined, true);
          if (!observed || observed.entry.content.status !== 'scheduled' || observed.entry.content.startsAt <= cutoff) return null;
          const source = await this.#source(observed.scope.ownerId, { ...plan, planRevision: observed.entry.revision }, observed);
          const point = await this.registry.readPublicComePlay(source.card.id);
          return this.#isPublished(source, point) ? { source, point } : null;
        } catch (cause) { if (listingUnavailable(cause)) return null; throw cause; }
      }));
      const result = { areaId, cards: [] };
      checks.push(async () => {
        const current = await Promise.all(candidates.filter(Boolean).map(async ({ source, point }) => {
          try { await this.#confirmPublic(viewer, source, point); return source.card; }
          catch (cause) { if (listingUnavailable(cause)) return null; throw cause; }
        }));
        const now = this.now();
        result.cards = current.filter(card => card && card.startsAt > now)
          .sort((a, b) => a.startsAt - b.startsAt || a.id.localeCompare(b.id));
      });
      return result;
    });
  }
  open(subject, target, input) {
    if (!comePlayShape(input, ['id']) || !comePlayId(input.id)) throw inputError();
    const { id } = input;
    return this.#run(subject, target, async (viewer, checks) => {
      const point = await this.registry.readPublicComePlay(id);
      if (point?.state !== 'active' || !point.published) throw missing();
      const source = await this.#source(point.reference.ownerId, point.reference);
      if (!this.#isPublished(source, point)) throw missing();
      checks.push(() => this.#confirmPublic(viewer, source, point));
      return { card: source.card };
    });
  }
  withdraw(subject, target, input) {
    if (!comePlayShape(input, ['id', 'expectedRevision']) || !comePlayId(input.id)
      || !comePlayRevision(input.expectedRevision) || input.expectedRevision < 1 || input.expectedRevision === Number.MAX_SAFE_INTEGER) throw inputError();
    const { id, expectedRevision } = input;
    return this.#run(subject, target, async (owner, checks) => {
      const previous = await this.registry.readPublicComePlay(id);
      if (previous?.state !== 'active' || previous.reference.ownerId !== owner) throw missing();
      const { reference, projectionDigest, venueCaption } = previous;
      const lastIntent = digest(['withdraw', id, expectedRevision]);
      const replay = previous.revision === expectedRevision + 1 && !previous.published && previous.lastIntent === lastIntent;
      if (!replay && (previous.revision !== expectedRevision || !previous.published)) throw conflict();
      const next = replay ? previous : await this.registry.commitPublicComePlay(reference, expectedRevision, {
        published: false, lastIntent, projectionDigest, ...(venueCaption ? { venueCaption } : {}),
      });
      checks.push(async () => {
        if (!await this.registry.confirmPublicComePlay(next)) throw missing();
      });
      return { id, revision: next.revision };
    });
  }
}

export function createPublicComePlayService({ appEnv, manifest, browseManifest, podPrivacyReady, accountHistory, competitions, registry, now = Date.now } = {}) {
  if (appEnv !== 'test' || podPrivacyReady !== true || !accountHistory || !competitions || !registry) return null;
  const captured = captureManifest(manifest);
  return captured ? new PublicComePlayService({ manifest: captured, browseAreas: captureBrowseManifest(browseManifest, captured.plans),
    accountHistory, competitions, registry, now }) : null;
}
