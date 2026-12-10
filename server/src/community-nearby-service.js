import { isDeepStrictEqual } from 'node:util';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { NearbyProfiles, decodeNearbyProfile } from './community-nearby-profiles.js';
import { nearbyAccountId, nearbyAreaId, nearbyCollectionPath } from './database-nearby-query.js';
import { rankNearbyPlayers } from './community-nearby-ranking.js';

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
  constructor(history, manifest, now) {
    this.history = history; this.manifest = manifest; this.now = now;
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
    this.profiles = new NearbyProfiles({ store: history.store }); this.blocks = new MeetupInvitationBlocks(history.store);
  }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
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
  async browse(subject, target, input) {
    if (!shape(input, ['areaId', 'preferences']) || !this.manifest.areas.has(input.areaId)) throw failure('NEARBY_INPUT', 400);
    const areaId = input.areaId;
    let preferences;
    try { rankNearbyPlayers({ viewer: input.preferences, candidates: [], rotationDay: 0 }); preferences = structuredClone(input.preferences); }
    catch { throw failure('NEARBY_INPUT', 400); }
    return this.#run(subject, target, async viewer => {
      try {
        const rows = await this.history.store.queryNearbyArea(nearbyCollectionPath, areaId);
        if (!Array.isArray(rows) || rows.length > 50) throw failure('NEARBY_STORAGE');
        const seen = new Set(), candidates = [], eligible = [];
        for (const row of rows) {
          if (!shape(row, ['key', 'value']) || !nearbyAccountId(row.key) || seen.has(row.key)) throw failure('NEARBY_STORAGE');
          seen.add(row.key);
          const captured = decodeNearbyProfile(row.value);
          if (!captured || captured.state !== 'active' || captured.browseAreaId !== areaId) throw failure('NEARBY_STORAGE');
          if (row.key === viewer || !this.manifest.accounts.has(row.key)) continue;
          candidates.push({ accountId: row.key, captured });
        }
        for (let offset = 0; offset < candidates.length; offset += 8) {
          // Settle every candidate job in this bounded batch before failure or
          // final viewer authority; shared availability's nested reads are unchanged.
          const completed = await Promise.allSettled(candidates.slice(offset, offset + 8).map(async ({ accountId, captured }) => {
            if (await this.history.isAccountAvailable(accountId) !== true) return null;
            // Candidate checks follow awaited eligibility. The outer authority then
            // rechecks the viewer; these are ordered observations, not one global snapshot.
            if (await this.blocks.blocks(viewer, accountId) || await this.blocks.blocks(accountId, viewer)) return null;
            const current = await this.profiles.read(accountId);
            if (!isDeepStrictEqual(current, captured)) return null;
            return { listingId: current.listingId, displayName: current.displayName, introduction: current.introduction,
              deckExpectations: current.deckExpectations, availability: current.availability };
          }));
          if (completed.some(result => result.status === 'rejected')) throw failure('NEARBY_STORAGE');
          for (const result of completed) if (result.value) eligible.push(result.value);
        }
        const rotationDay = Math.floor(this.now() / 86_400_000);
        return { players: rankNearbyPlayers({ viewer: preferences, candidates: eligible, rotationDay }) };
      } catch { throw failure('NEARBY_STORAGE'); }
    });
  }
}

// Local synthetic enablement only: no environment variable or index.js option.
// Reject default/invalid/non-test configurations before touching account storage.
export function createNearbyDiscovery({ appEnv, manifest, accountHistory, now = Date.now } = {}) {
  if (appEnv !== 'test' || !manifest) return null;
  const fixed = fixtureManifest(manifest);
  if (!fixed) return null;
  if (typeof accountHistory?.existingAccount !== 'function' || typeof accountHistory?.isAccountAvailable !== 'function'
    || typeof accountHistory?.store?.read !== 'function' || typeof accountHistory?.store?.update !== 'function'
    || typeof accountHistory?.store?.queryNearbyArea !== 'function' || typeof now !== 'function') return null;
  return new NearbyDiscovery(accountHistory, fixed, now);
}
