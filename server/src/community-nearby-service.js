import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { NearbyProfiles, decodeNearbyProfile, nearbyProfilePath } from './community-nearby-profiles.js';
import { currentListings, watchPublication } from './pending-publication.js';
import { nearbyAccountId, nearbyAreaId, nearbyCollectionPath } from './database-nearby-query.js';
import { rankNearbyPlayers } from './community-nearby-ranking.js';
import { captureNearbyTarget, requestConflict } from './community-nearby-request-values.js';
import { nearbyStagingCohortLimit, readNearbyStagingArea } from './community-nearby-staging.js';

const failure = (code, status = 503) => Object.assign(new Error('Nearby is unavailable.'), { code, status });
const shape = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === fields.length
  && fields.every(key => Object.hasOwn(value, key));
function fixtureManifest(value) {
  if (!shape(value, ['accounts', 'areas']) || !Array.isArray(value.accounts) || value.accounts.length < 1 || value.accounts.length > 50
    || !Array.isArray(value.areas) || value.areas.length < 1 || value.areas.length > 8) return null;
  const subjects = new Map(), accounts = new Set(), areas = new Set();
  for (const pair of value.accounts) {
    if (!shape(pair, ['providerSubject', 'accountId']) || typeof pair.providerSubject !== 'string' || !pair.providerSubject.trim()
      || pair.providerSubject.length > 128 || /[\p{Cc}\p{Cf}]/u.test(pair.providerSubject) || !nearbyAccountId(pair.accountId)
      || subjects.has(pair.providerSubject) || accounts.has(pair.accountId)) return null;
    subjects.set(pair.providerSubject, pair.accountId); accounts.add(pair.accountId);
  }
  for (const area of value.areas) { if (!nearbyAreaId(area) || areas.has(area)) return null; areas.add(area); }
  return { subjects, accounts, areas };
}

class NearbyDiscovery {
  constructor(history, manifest, now, cohortOnly) {
    this.history = history; this.manifest = manifest; this.now = now; this.cohortOnly = cohortOnly;
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
    this.profiles = new NearbyProfiles({ store: history.store }); this.blocks = new MeetupInvitationBlocks(history.store);
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  allowsPair(subject, accountId) { return this.allowsSubject(subject) && this.manifest.subjects.get(subject) === accountId; }
  async #run(subject, target, operation) {
    if (!this.allowsSubject(subject)) throw failure('NEARBY_FORBIDDEN', 403);
    return this.authority.run(subject, target, { capture: false }, accountId => {
      if (accountId !== this.manifest.subjects.get(subject)) throw failure('ACCOUNT_TARGET_CHANGED', 409);
      return operation(accountId);
    });
  }
  get(subject, target) { return this.#run(subject, target, async accountId => ({ profile: await this.profiles.get(accountId) })); }
  async save(subject, target, input) {
    let fixed;
    try { fixed = structuredClone(input); } catch { throw failure('NEARBY_INPUT', 400); }
    if (fixed?.areaId !== null && !this.manifest.areas.has(fixed?.areaId)) throw failure('NEARBY_INPUT', 400);
    return this.#run(subject, target, async accountId => ({ profile: await this.profiles.save(accountId, fixed) }));
  }
  async #area(areaId) {
    if (this.cohortOnly) {
      try {
        const points = await readNearbyStagingArea(this.manifest.accounts, areaId, id => this.profiles.read(id));
        return points.map(([accountId, captured]) => ({ accountId, captured }));
      } catch { throw failure('NEARBY_STORAGE'); }
    }
    const rows = await this.history.store.queryNearbyArea(nearbyCollectionPath, areaId);
    if (!Array.isArray(rows) || rows.length > 50) throw failure('NEARBY_STORAGE');
    const seen = new Set();
    return rows.map(row => {
      if (!shape(row, ['key', 'value']) || !nearbyAccountId(row.key) || seen.has(row.key)) throw failure('NEARBY_STORAGE');
      seen.add(row.key);
      const captured = decodeNearbyProfile(row.value);
      if (!captured || captured.state !== 'active' || captured.browseAreaId !== areaId) throw failure('NEARBY_STORAGE');
      return { accountId: row.key, captured };
    });
  }
  async #candidate(viewer, { accountId, captured }, allowOwnBlock = false) {
    if (viewer === accountId || !this.manifest.accounts.has(accountId) || await this.history.isAccountAvailable(accountId) !== true) return null;
    if ((!allowOwnBlock && await this.blocks.blocks(viewer, accountId)) || await this.blocks.blocks(accountId, viewer)) return null;
    const current = await this.profiles.read(accountId);
    if (!isDeepStrictEqual(current, captured)) return null;
    return { accountId, point: captured, projection: { listingId: current.listingId, displayName: current.displayName, introduction: current.introduction,
      deckExpectations: current.deckExpectations, availability: current.availability } };
  }
  async #resolvePlayer(viewer, input, allowOwnBlock = false) {
    const target = captureNearbyTarget(input);
    if (target.kind !== 'player' || !this.manifest.areas.has(target.areaId)) throw requestConflict();
    const rows = (await this.#area(target.areaId)).filter(row => row.captured.listingId === target.listingId);
    if (rows.length !== 1 || rows[0].captured.revision !== target.publicationRevision) throw requestConflict();
    const result = await this.#candidate(viewer, rows[0], allowOwnBlock);
    if (!result) throw requestConflict(); return result;
  }
  // Trusted composition after the request service has captured its viewer.
  resolveForRequest(viewer, input) { return this.#resolvePlayer(viewer, input); }
  // A retry may observe the viewer's completed block before its response arrives.
  resolveForPlayerBlock(viewer, input) { return this.#resolvePlayer(viewer, input, true); }
  async confirmForRequest(viewer, witness) {
    const result = await this.#candidate(viewer, { accountId: witness.accountId, captured: witness.point });
    if (!result) throw requestConflict(); return result;
  }
  async browse(subject, target, input, limit) {
    if (!shape(input, ['areaId', 'preferences']) || !this.manifest.areas.has(input.areaId)) throw failure('NEARBY_INPUT', 400);
    const areaId = input.areaId;
    let preferences;
    try { rankNearbyPlayers({ viewer: input.preferences, candidates: [], rotationDay: 0, limit }); preferences = structuredClone(input.preferences); }
    catch { throw failure('NEARBY_INPUT', 400); }
    const { accountId, data: eligible } = await currentListings(track => this.#run(subject, target, async viewer => {
      try {
        const candidates = (await this.#area(areaId)).filter(row => row.accountId !== viewer && this.manifest.accounts.has(row.accountId)), eligible = [];
        for (const { accountId, captured } of candidates) {
          track(captured, watchPublication(this.history.store, nearbyProfilePath(accountId), captured.revision, this.blocks, viewer, accountId));
        }
        for (let offset = 0; offset < candidates.length; offset += 8) {
          // Settle every candidate job in this bounded batch before failure or
          // final viewer authority; shared availability's nested reads are unchanged.
          const completed = await Promise.allSettled(candidates.slice(offset, offset + 8).map(row => this.#candidate(viewer, row)));
          if (completed.some(result => result.status === 'rejected')) throw failure('NEARBY_STORAGE');
          for (const result of completed) if (result.value) eligible.push(result.value);
        }
        return eligible;
      } catch { throw failure('NEARBY_STORAGE'); }
    }));
    try {
      const rotationDay = Math.floor(this.now() / 86_400_000);
      const revisions = new Map(eligible.map(row => [row.point.listingId, row.point.revision]));
      const players = rankNearbyPlayers({ viewer: preferences, candidates: eligible.map(row => row.projection), rotationDay, limit })
        .map(row => ({ ...row, publicationRevision: revisions.get(row.listingId) }));
      return { accountId, data: limit === undefined ? { players } : { players, hasMore: eligible.length > limit } };
    } catch { throw failure('NEARBY_STORAGE'); }
  }
}

export function createNearbyDiscovery({ appEnv, manifest, accountHistory, now = Date.now, cohortOnly = false } = {}) {
  if (appEnv !== 'test' && (appEnv !== 'staging' || cohortOnly !== true) || !manifest) return null;
  const cohort = appEnv === 'staging';
  const fixed = fixtureManifest(manifest);
  if (!fixed || cohort && fixed.accounts.size > nearbyStagingCohortLimit) return null;
  if (typeof accountHistory?.existingAccount !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function'
    || typeof accountHistory?.store?.read !== 'function' || typeof accountHistory?.store?.update !== 'function'
    || !cohort && typeof accountHistory?.store?.queryNearbyArea !== 'function' || typeof now !== 'function') return null;
  return new NearbyDiscovery(accountHistory, fixed, now, cohort);
}
