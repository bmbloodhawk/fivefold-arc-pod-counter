import { forwardPodAudience } from './pod-live-audience.js';
import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { Competitions } from './competitions.js';
import { PodGroupRegistry } from './pod-group-registry.js';
import { coordinateCompetitionWrites } from './competition-write-coordinator.js';
import { memberRow } from './pod-group-http.js';

const failure = (code = 'STORE_REFERENCE_DENIED', status = 403) => Object.assign(new Error('That store reference is unavailable.'), { code, status });
const denied = () => failure();
const unavailable = () => failure('STORE_REFERENCE_UNAVAILABLE', 503);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const fixtureId = value => typeof value === 'string' && /^fixture-[A-Za-z0-9_-]{1,80}$/.test(value);
const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const id = (value, prefix) => typeof value === 'string' && new RegExp('^' + prefix + '_[A-Za-z0-9_-]{1,100}$').test(value);
const generation = value => Number.isSafeInteger(value) && value >= 1;
function source(value) {
  if (exact(value, ['kind', 'eventId']) && value.kind === 'tournament' && id(value.eventId, 'event')) return { kind: value.kind, eventId: value.eventId };
  if (exact(value, ['kind', 'podId', 'planId']) && value.kind === 'meetup' && id(value.podId, 'pod') && id(value.planId, 'plan'))
    return { kind: value.kind, podId: value.podId, planId: value.planId };
  throw failure('STORE_REFERENCE_INPUT', 400);
}
function input(value, exactMeetup) {
  if (!exact(value, ['organizationId', 'venueId', 'grantId', 'venueLinkId', 'source', ...(exactMeetup ? ['expectedRevision'] : [])])
    || !['organizationId', 'venueId', 'grantId', 'venueLinkId'].every(key => fixtureId(value[key]))) throw failure('STORE_REFERENCE_INPUT', 400);
  const canonical = source(value.source);
  if (exactMeetup && (canonical.kind !== 'meetup' || !generation(value.expectedRevision) || value.expectedRevision > 128)) {
    throw failure('STORE_REFERENCE_INPUT', 400);
  }
  return { organizationId: value.organizationId, venueId: value.venueId, grantId: value.grantId, venueLinkId: value.venueLinkId, source: canonical,
    ...(exactMeetup ? { expectedRevision: value.expectedRevision } : {}) };
}
function manifest(value) {
  if (!exact(value, ['accounts', 'grantIds', 'venueLinkIds']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50) return null;
  const subjects = new Map(), accounts = new Set(), sets = {};
  for (const pair of value.accounts) {
    if (!exact(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !account(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  for (const key of ['grantIds', 'venueLinkIds']) {
    if (!Array.isArray(value[key]) || value[key].length < 1 || value[key].length > 32 || !value[key].every(fixtureId)
      || new Set(value[key]).size !== value[key].length) return null;
    sets[key] = new Set(value[key]);
  }
  return { subjects, ...sets };
}

class StoreReferences {
  constructor({ accountHistory, competitions, registry, authority, groups }, fixed) {
    this.accounts = new ExistingAccountAuthority({ accountHistory }); this.competitions = competitions; this.registry = registry;
    this.authority = authority; this.manifest = fixed; this.groups = groups;
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  async #grant(value, accountId) {
    let grant; try { grant = await this.authority.readGrant(value.grantId); } catch { throw unavailable(); }
    if (!exact(grant, ['id', 'generation', 'state', 'accountId', 'organizationId', 'action', 'venueId'])
      || grant.id !== value.grantId || !generation(grant.generation) || grant.state !== 'active' || grant.accountId !== accountId
      || grant.organizationId !== value.organizationId || grant.action !== 'resolve-reference' || grant.venueId !== value.venueId) throw denied();
    return structuredClone(grant);
  }
  async #link(value) {
    let link; try { link = await this.authority.readVenueLink(value.venueLinkId); } catch { throw unavailable(); }
    if (!exact(link, ['id', 'generation', 'state', 'organizationId', 'venueId', 'source'])
      || link.id !== value.venueLinkId || !generation(link.generation) || link.state !== 'active'
      || link.organizationId !== value.organizationId || link.venueId !== value.venueId || !isDeepStrictEqual(link.source, value.source)) throw denied();
    return structuredClone(link);
  }
  async #observe(value) {
    try {
      if (value.kind === 'tournament') {
        const event = await this.competitions.observeScope('tournament', value.eventId);
        return { source: value, reference: { eventId: event.id, version: event.version } };
      }
      const pod = await this.competitions.observeScope('pod', value.podId);
      const found = await this.registry.resolvePublished(value.podId, value.planId);
      if (!found || found.scope.kind !== 'meetup' || found.entry.kind !== 'meetup') throw denied();
      return { source: value, podVersion: pod.version, found, reference: { podId: value.podId, planId: found.entry.id, revision: found.entry.revision } };
    } catch (cause) { if (cause?.status === 503) throw unavailable(); throw denied(); }
  }
  async #confirm(witness) {
    try {
      if (witness.source.kind === 'tournament') {
        const event = await this.competitions.observeScope('tournament', witness.source.eventId);
        if (event.version !== witness.reference.version) throw denied();
      } else {
        if (await this.registry.reportSourceRevision(witness.found) !== witness.reference.revision) throw denied();
        const pod = await this.competitions.observeScope('pod', witness.source.podId);
        if (pod.version !== witness.podVersion) throw denied();
      }
    } catch (cause) { if (cause?.status === 503) throw unavailable(); throw denied(); }
  }
  async #meetupEntry(subject, accountId, witness, expectedRevision, verifyAccess) {
    const { podId, planId, revision } = witness.reference;
    if (!this.groups || revision !== expectedRevision || witness.found.entry.content.status !== 'scheduled') throw denied();
    try {
      const selected = await this.groups.liveEntry(subject, accountId, { podId, id: planId, kind: 'meetup', surface: 'discussions' },
        { readOnly: true, verifyAccess });
      const entry = selected.data?.entry;
      if (selected.targetAccountId !== accountId || selected.data.podId !== podId || entry?.kind !== 'meetup' || entry.id !== planId
        || entry.revision !== revision || entry.content?.status !== 'scheduled' || !memberRow(podId, entry, false)) throw denied();
      // A retained locator survives edits. Confirm the captured revision using the current source body.
      if (await this.registry.reportSourceRevision(witness.found) !== revision) throw denied();
      return selected;
    } catch (cause) { if (cause?.status === 503) throw unavailable(); throw denied(); }
  }
  async resolve(subject, target, body, exactMeetup = false) {
    const fixed = input(body, exactMeetup);
    if (!this.allowsSubject(subject) || !this.manifest.grantIds.has(fixed.grantId) || !this.manifest.venueLinkIds.has(fixed.venueLinkId)) throw denied();
    const completed = await this.accounts.run(subject, target, {}, async accountId => {
      if (accountId !== this.manifest.subjects.get(subject)) throw denied();
      const grant = await this.#grant(fixed, accountId), link = await this.#link(fixed), witness = await this.#observe(fixed.source);
      return { grant, link, witness };
    });
    const { grant, link, witness } = completed.data;
    const confirmLink = async () => {
      const [currentGrant, currentLink] = await Promise.all([this.#grant(fixed, completed.accountId), this.#link(fixed)]);
      if (!isDeepStrictEqual(currentGrant, grant) || !isDeepStrictEqual(currentLink, link)) throw denied();
    };
    let selected;
    if (exactMeetup) {
      // Recheck the captured venue authority before the ordinary member read
      // completes its final account, Pod and retained-source observations.
      selected = await this.#meetupEntry(subject, completed.accountId, witness, fixed.expectedRevision,
        () => confirmLink().then(() => true, cause => {
          if (cause?.status === 403) return false;
          throw cause;
        }));
    }
    await confirmLink();
    await this.#confirm(witness);
    // Both fixture records are in memory. Sample them together without
    // suspending again after the last canonical source check.
    let pair;
    try { pair = this.authority.currentPair(grant.id, link.id); } catch { throw unavailable(); }
    if (!isDeepStrictEqual(pair, { grant, link })) throw denied();
    const result = { accountId: completed.accountId, data: { reference: witness.reference,
      ...(exactMeetup ? { entry: selected.data.entry } : {}) } };
    return exactMeetup ? forwardPodAudience(selected, result) : result;
  }
}

// This read-only rehearsal has no issuer, personal store, environment activation
// or index.js wiring. Removing its producer option leaves no new data to recover.
export function createStoreReferences({ appEnv, manifest: value, accountHistory, competitions, registry, authority, groups } = {}) {
  if (appEnv !== 'test' || !value) return null;
  const fixed = manifest(value);
  if (!fixed || !(competitions instanceof Competitions) || !(registry instanceof PodGroupRegistry)
    || competitions.podContentEraser !== registry || competitions.store !== coordinateCompetitionWrites(registry.store)
    || typeof accountHistory?.existingAccount !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function'
    || typeof authority?.readGrant !== 'function' || typeof authority?.readVenueLink !== 'function'
    || typeof authority?.currentPair !== 'function') return null;
  return new StoreReferences({ accountHistory, competitions, registry, authority, groups }, fixed);
}
