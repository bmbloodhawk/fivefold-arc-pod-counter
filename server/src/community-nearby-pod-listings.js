import { updatePublication } from './pending-publication.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { nearbyDesiredProfile } from './community-nearby-profiles.js';
import { nearbyAccountId, nearbyAreaId } from './database-nearby-query.js';
import { databaseKeyCompare } from './database-key-page.js';

export const podListingKind = 'pod-public-listing';
export const podListingId = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
export const exactPodListingShape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
export const podListingFailure = (code = 'NEARBY_STORAGE', status = 503) => Object.assign(new Error('Nearby Pod settings are unavailable.'), { code, status });
const bad = () => podListingFailure();
const conflict = () => podListingFailure('NEARBY_CONFLICT', 409);
const reportReceipt = value => typeof value === 'string' && /^nearby_pod_report_[a-f0-9]{64}$/.test(value);
const fields = ['discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'];
const defaults = { discoverable: false, acceptChallenges: false, areaId: null, displayName: '', introduction: '', deckExpectations: [], availability: [] };
const desiredOf = point => Object.fromEntries(fields.map(key => [key, structuredClone(point[key])]));
const revision = value => Number.isSafeInteger(value) && value >= 0;
export function capturePodPublisherBinding(value) {
  const hidden = Object.hasOwn(value ?? {}, 'hiddenSinceVersion');
  if (!exactPodListingShape(value, ['accountId', 'memberId', 'identityId', 'membershipEpoch', 'adminOrder', 'adminSince',
    ...(Object.hasOwn(value ?? {}, 'restrictionGeneration') ? ['restrictionGeneration'] : []), ...(hidden ? ['hiddenSinceVersion'] : [])])
    || hidden && (!revision(value.hiddenSinceVersion) || value.hiddenSinceVersion < 1)
    || !nearbyAccountId(value.accountId) || typeof value.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(value.memberId)
    || typeof value.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(value.identityId)
    || !revision(value.membershipEpoch) || !revision(value.adminOrder) || !revision(value.adminSince)
    || value.restrictionGeneration != null && (typeof value.restrictionGeneration !== 'string' || !/^[a-f0-9]{32}$/.test(value.restrictionGeneration))) throw bad();
  return { ...Object.fromEntries(['accountId', 'memberId', 'identityId', 'membershipEpoch', 'adminOrder', 'adminSince'].map(key => [key, value[key]])), restrictionGeneration: value.restrictionGeneration ?? null,
    ...(hidden ? { hiddenSinceVersion: value.hiddenSinceVersion } : {}) };
}
export function capturePodListingReference(input) {
  if (!exactPodListingShape(input, ['kind', 'podId', 'ownerId', 'ownerBinding']) || input.kind !== podListingKind
    || !podListingId(input.podId) || !nearbyAccountId(input.ownerId)) throw bad();
  const ownerBinding = capturePodPublisherBinding(input.ownerBinding);
  if (ownerBinding.accountId !== input.ownerId) throw bad();
  return { kind: podListingKind, podId: input.podId, ownerId: input.ownerId, ownerBinding };
}
export function podListingPath(id) { if (!podListingId(id)) throw bad(); return 'pod-public-listings-v1/' + id + '.json'; }
export function podListingAreaQuery(areaId) {
  if (!nearbyAreaId(areaId)) throw podListingFailure('NEARBY_INPUT', 400);
  return 'pod-public-listings-v1.json?' + new URLSearchParams({ orderBy: '"browseAreaId"', equalTo: JSON.stringify(areaId), limitToFirst: '50' });
}
export function decodePodListing(raw) {
  if (raw === null || isDeepStrictEqual(raw, { state: 'closed' })) return raw;
  try {
    const keys = ['schemaVersion', 'state', 'revision', 'listingId', 'ownerBinding', 'browseAreaId', 'moderationReceipt', 'publicationLifetime', ...fields];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))
      || Reflect.ownKeys(raw).some(key => !keys.includes(key))
      || !['schemaVersion', 'state', 'revision', 'listingId', 'discoverable', 'acceptChallenges', 'displayName', 'introduction'].every(key => Object.hasOwn(raw, key))
      || raw.schemaVersion !== 1 || raw.state !== 'active' || !revision(raw.revision) || raw.revision < 1
      || Object.hasOwn(raw, 'publicationLifetime') && (!revision(raw.publicationLifetime) || raw.publicationLifetime < 1 || raw.publicationLifetime > raw.revision)
      || Object.hasOwn(raw, 'moderationReceipt') && !reportReceipt(raw.moderationReceipt)
      || typeof raw.listingId !== 'string' || !/^nl_[A-Za-z0-9_-]{1,64}$/.test(raw.listingId)) throw bad();
    const desired = nearbyDesiredProfile(Object.fromEntries(fields.map(key => [key, Object.hasOwn(raw, key) ? raw[key] : structuredClone(defaults[key])])));
    const ownerBinding = raw.ownerBinding == null ? null : capturePodPublisherBinding(raw.ownerBinding);
    const browseAreaId = desired.discoverable && desired.acceptChallenges ? desired.areaId : null;
    if ((raw.browseAreaId ?? null) !== browseAreaId || !ownerBinding && !isDeepStrictEqual(desired, defaults)) throw bad();
    return { schemaVersion: 1, state: 'active', revision: raw.revision, listingId: raw.listingId, ...desired, ownerBinding, browseAreaId,
      ...(raw.publicationLifetime ? { publicationLifetime: raw.publicationLifetime } : {}),
      ...(raw.moderationReceipt ? { moderationReceipt: raw.moderationReceipt } : {}) };
  } catch { throw bad(); }
}
// First edit after a hide starts above the last listing revision. A form
// loaded before the hide cannot silently republish after visibility changes.
// Only the owner sees this pending revision. The CAS still uses the stored one.
function editorRevision(point, binding) {
  const stored = point?.revision ?? 0, hidden = binding.hiddenSinceVersion;
  if (!hidden || hidden === point?.ownerBinding?.hiddenSinceVersion) return stored;
  if (!revision(stored + hidden)) throw bad();
  return stored + hidden;
}
export function ownedPodListing(point, binding) {
  const same = point?.state === 'active' && isDeepStrictEqual(point.ownerBinding, binding);
  return { revision: editorRevision(point, binding), listingId: point?.listingId ?? null, ...desiredOf(same ? point : defaults) };
}
export function captureOwnedPodListing(entry) {
  if (!exactPodListingShape(entry, ['kind', 'podId', 'revision', 'listingId', ...fields]) || entry.kind !== podListingKind
    || !podListingId(entry.podId) || !revision(entry.revision) || entry.revision < 1
    || typeof entry.listingId !== 'string' || !/^nl_[A-Za-z0-9_-]{1,64}$/.test(entry.listingId)) throw bad();
  return { kind: podListingKind, podId: entry.podId, revision: entry.revision, listingId: entry.listingId,
    ...nearbyDesiredProfile(Object.fromEntries(fields.map(key => [key, entry[key]]))) };
}
function withoutReceipt(point) {
  if (!point) return point;
  const { moderationReceipt, ...publicPoint } = point;
  return publicPoint;
}

export class PodPublicListings {
  constructor({ store, createId = randomUUID }) { this.store = store; this.createId = createId; }
  async read(id) { try { return decodePodListing(await this.store.read(podListingPath(id))); } catch { throw bad(); } }
  async prepare(id, input, binding) {
    if (!exactPodListingShape(input, ['expectedRevision', ...fields]) || !revision(input.expectedRevision)) throw podListingFailure('NEARBY_INPUT', 400);
    const desired = nearbyDesiredProfile(Object.fromEntries(fields.map(key => [key, input[key]]))), ownerBinding = capturePodPublisherBinding(binding);
    const current = await this.read(id);
    if (current?.state === 'closed') throw podListingFailure('NEARBY_CONFLICT', 409);
    const baseRevision = current?.revision ?? 0, expected = editorRevision(current, ownerBinding);
    const same = current && isDeepStrictEqual(current.ownerBinding, ownerBinding) && isDeepStrictEqual(desiredOf(current), desired);
    if (expected !== input.expectedRevision && !(same && expected === input.expectedRevision + 1)) throw podListingFailure('NEARBY_CONFLICT', 409);
    if (same) return { baseRevision, next: current };
    if (expected === Number.MAX_SAFE_INTEGER) throw bad();
    const next = { schemaVersion: 1, state: 'active', revision: expected + 1, listingId: current?.listingId ?? 'nl_' + this.createId(),
      ...desired, ownerBinding, browseAreaId: desired.discoverable && desired.acceptChallenges ? desired.areaId : null };
    // Existing records start at their stored revision. A hidden card or a new
    // owner starts a fresh lifetime, even if the opaque listing ID is reused.
    if (next.browseAreaId) next.publicationLifetime = current?.browseAreaId && isDeepStrictEqual(current.ownerBinding, ownerBinding)
      ? current.publicationLifetime ?? current.revision : next.revision;
    decodePodListing(next); return { baseRevision, next };
  }
  async commit(id, attempt) {
    const next = withoutReceipt(attempt.next);
    try {
      const result = await updatePublication(this.store, podListingPath(id), raw => {
        const current = decodePodListing(raw);
        if (isDeepStrictEqual(withoutReceipt(current), next)) return raw;
        if (current?.state === 'closed' || (current?.revision ?? 0) !== attempt.baseRevision) throw conflict();
        // Receipt settlement does not advance the publication. Carry only the
        // marker observed by this CAS, including after an ordinary republish.
        return structuredClone({ ...next, ...(current?.moderationReceipt ? { moderationReceipt: current.moderationReceipt } : {}) });
      });
      const saved = decodePodListing(result);
      if (!isDeepStrictEqual(withoutReceipt(saved), next)) throw bad();
      return ownedPodListing(saved, next.ownerBinding);
    } catch (cause) {
      if (['NEARBY_CONFLICT', 'NEARBY_STORAGE'].includes(cause?.code)) throw cause;
      throw podListingFailure('NEARBY_SAVE_UNKNOWN');
    }
  }
  async hide(id, source, receipt, beforeWrite) {
    if (!reportReceipt(receipt)) throw bad();
    const saved = await updatePublication(this.store, podListingPath(id), raw => {
      const current = decodePodListing(raw);
      if (!isDeepStrictEqual(current, source) || !current?.browseAreaId || current.moderationReceipt
        || current.revision === Number.MAX_SAFE_INTEGER) throw conflict();
      return { ...current, discoverable: false, browseAreaId: null, revision: current.revision + 1, moderationReceipt: receipt };
    }, { beforeWrite });
    if (decodePodListing(saved)?.moderationReceipt !== receipt) throw bad();
  }
  async settleModeration(id, binding, listingId, receipt, fenceRevision) {
    const matches = current => current?.state === 'active' && current.listingId === listingId;
    const canFence = current => matches(current) && current.browseAreaId && !current.moderationReceipt
      && current.revision === fenceRevision && current.revision < Number.MAX_SAFE_INTEGER
      && isDeepStrictEqual(current.ownerBinding, binding);
    const saved = await updatePublication(this.store, podListingPath(id), raw => {
      const current = decodePodListing(raw);
      if (matches(current) && current.moderationReceipt === receipt) {
        const { moderationReceipt, ...retained } = raw;
        return retained;
      }
      return canFence(current) ? { ...current, revision: current.revision + 1 } : raw;
    });
    const current = decodePodListing(saved);
    if ((matches(current) && current.moderationReceipt === receipt) || canFence(current)) throw bad();
  }
  async area(areaId) {
    let raw; try { raw = await this.store.read(podListingAreaQuery(areaId)); } catch { throw bad(); }
    if (raw !== null && (!raw || typeof raw !== 'object' || Array.isArray(raw) || ![Object.prototype, null].includes(Object.getPrototypeOf(raw)))) throw bad();
    const rows = Object.entries(raw ?? {});
    if (rows.length > 50) throw bad();
    return rows.sort(([a], [b]) => databaseKeyCompare(a, b)).map(([id, raw]) => {
      if (!podListingId(id)) throw bad();
      const point = decodePodListing(raw);
      if (point?.state !== 'active' || point.browseAreaId !== areaId) throw bad();
      return { id, point };
    });
  }
  async erase(value) {
    let expected;
    const result = await updatePublication(this.store, podListingPath(value.podId), raw => {
      const current = decodePodListing(raw);
      if (current?.state === 'closed') { expected = current; return raw; }
      if ((current?.revision ?? 0) === Number.MAX_SAFE_INTEGER) throw bad();
      const retained = current && !isDeepStrictEqual(current.ownerBinding, value.ownerBinding);
      expected = retained ? { ...current, revision: current.revision + 1 } : { schemaVersion: 1, state: 'active',
        revision: (current?.revision ?? 0) + 1, listingId: current?.listingId ?? 'nl_' + this.createId(), ...structuredClone(defaults), ownerBinding: null, browseAreaId: null };
      return structuredClone(expected);
    });
    if (!expected || !isDeepStrictEqual(decodePodListing(result), expected)) throw bad();
    return { erased: true };
  }
  async close(id) {
    const saved = await updatePublication(this.store, podListingPath(id), raw => isDeepStrictEqual(raw, { state: 'closed' }) ? raw : { state: 'closed' });
    if (!isDeepStrictEqual(saved, { state: 'closed' })) throw bad();
  }
}
