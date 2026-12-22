import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { NearbyProfiles, decodeNearbyProfile, matchingProjection, nearbyProfilePath, watchChoice } from './community-nearby-profiles.js';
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

// An old card or retry must not restore interest after either player unblocks.
// Keep the underlying account IDs and unblock counters off the public card.
const choiceToken = (viewer, peer, version, peerVersion, revision) =>
  digest(['nearby-choice-v1', viewer, peer, version, peerVersion, revision]);

class NearbyDiscovery {
  constructor(history, manifest, now, cohortOnly) {
    this.history = history; this.manifest = manifest; this.now = now; this.cohortOnly = cohortOnly;
    this.authority = new ExistingAccountAuthority({ accountHistory: history });
    this.profiles = new NearbyProfiles({ store: history.store }); this.blocks = new MeetupInvitationBlocks(history.store);
  }
  // A scoped synthetic rehearsal may opt into richer declarations. It
  // still uses the same bounded, point-read-only Nearby cohort.
  get #extended() { return !this.cohortOnly || this.socialScope?.extendedMatching === true; }
  allowsSubject(subject) { return this.manifest.subjects.has(subject); }
  allowsPair(subject, accountId) { return this.allowsSubject(subject) && this.manifest.subjects.get(subject) === accountId; }
  async #run(subject, target, operation) {
    if (!this.allowsSubject(subject)) throw failure('NEARBY_FORBIDDEN', 403);
    return this.authority.run(subject, target, { capture: false }, accountId => {
      if (accountId !== this.manifest.subjects.get(subject)) throw failure('ACCOUNT_TARGET_CHANGED', 409);
      return operation(accountId);
    });
  }
  get(subject, target, deckDetails = false, deckRoster = false, playerSkill = false, playMode = false, levels = false) {
    return this.#run(subject, target, async accountId => {
      const profile = await this.profiles.get(accountId);
      if (profile.matching) profile.matching = matchingProjection(profile.matching, deckDetails, deckRoster && this.#extended, playerSkill && this.#extended, playMode && this.#extended, this.#extended && levels);
      return { profile };
    });
  }
  async save(subject, target, input, matching = true, deckDetails = false, deckRoster = false, playerSkill = false, playMode = false, levels = false) {
    let fixed;
    try { fixed = structuredClone(input); } catch { throw failure('NEARBY_INPUT', 400); }
    if (fixed?.areaId !== null && !this.manifest.areas.has(fixed?.areaId)) throw failure('NEARBY_INPUT', 400);
    return this.#run(subject, target, async accountId => ({ profile: await this.profiles.save(accountId, fixed, matching, deckDetails, deckRoster && this.#extended, playerSkill && this.#extended, playMode && this.#extended, this.#extended && levels) }));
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
    const blockVersion = allowOwnBlock ? null : await this.blocks.matchingVersion(viewer, accountId);
    if (!allowOwnBlock && blockVersion === null) return null;
    const peerVersion = await this.blocks.matchingVersion(accountId, viewer);
    if (peerVersion === null) return null;
    const current = await this.profiles.read(accountId);
    if (!isDeepStrictEqual(current, captured)) return null;
    return { accountId, point: captured, blockVersion, peerVersion, projection: { listingId: current.listingId, displayName: current.displayName, introduction: current.introduction,
      deckExpectations: current.deckExpectations, availability: current.availability } };
  }
  async #resolvePlayer(viewer, input, allowOwnBlock = false) {
    const target = captureNearbyTarget(input);
    if (target.kind !== 'player' || !this.manifest.areas.has(target.areaId)) throw requestConflict();
    const area = await this.#area(target.areaId);
    const rows = area.filter(row => row.captured.listingId === target.listingId);
    if (rows.length !== 1 || rows[0].captured.revision !== target.publicationRevision) throw requestConflict();
    const result = await this.#candidate(viewer, rows[0], allowOwnBlock);
    if (!result) throw requestConflict();
    return { result, area };
  }
  // Trusted composition after the request service has captured its viewer.
  async resolveForRequest(viewer, input) { return (await this.#resolvePlayer(viewer, input)).result; }
  // A retry may observe the viewer's completed block before its response arrives.
  async resolveForPlayerBlock(viewer, input) { return (await this.#resolvePlayer(viewer, input, true)).result; }
  async confirmForRequest(viewer, witness) {
    const result = await this.#candidate(viewer, { accountId: witness.accountId, captured: witness.point });
    if (!result) throw requestConflict(); return result;
  }
  async #mutualGenerations(viewer, own, recipient, other, version, peerVersion) {
    if (!own?.matching || !other?.matching || !own.browseAreaId || own.browseAreaId !== other.browseAreaId) return false;
    const sent = own.interests.find(item => item.listingId === other.listingId && item.revision === other.revision);
    const received = other.interests.find(item => item.listingId === own.listingId && item.revision === own.revision);
    if (!sent || !received) return false;
    const [a, b] = await Promise.all([version ?? this.blocks.matchingVersion(viewer, recipient), peerVersion ?? this.blocks.matchingVersion(recipient, viewer)]);
    if (sent.blockVersion !== a || (sent.peerVersion ?? 0) !== b
      || received.blockVersion !== b || (received.peerVersion ?? 0) !== a) return false;
    // Zero belongs only to interests written before pair generations existed.
    return [sent.generation ?? 0, received.generation ?? 0];
  }
  // Friend requests always require mutual interest, including on cards
  // that also permit direct game challenges.
  async currentFriendMatch(viewer, peer, token, track, watchAccess) {
    if (viewer === peer || !this.manifest.accounts.has(viewer) || !this.manifest.accounts.has(peer)) return null;
    const store = this.history.store;
    const [own, other] = await Promise.all([this.profiles.read(viewer, true), this.profiles.read(peer, true)]);
    if (!own?.matching || !other?.matching || !this.manifest.areas.has(own.browseAreaId)) return null;
    for (const [id, row, selected] of [[viewer, own, other.listingId], [peer, other, own.listingId]]) {
      const path = nearbyProfilePath(id);
      track(watchPublication(store, path, row.revision, this.blocks, viewer, peer));
      track(watchChoice(store, id, selected));
      watchAccess?.(store, [path + '/' + row.revision, path + '/choice/' + selected]);
    }
    // The first profile reads identified the precise publication and choice
    // keys. Recheck under those guards before exposing either person's alias.
    const [a, b, left, right] = await Promise.all([this.blocks.matchingVersion(viewer, peer),
      this.blocks.matchingVersion(peer, viewer), this.profiles.read(viewer, true), this.profiles.read(peer, true)]);
    if (left?.revision !== own.revision || right?.revision !== other.revision || a === null || b === null
      || token && token !== choiceToken(viewer, peer, a, b, left.choiceVersion)) return null;
    const generations = await this.#mutualGenerations(viewer, left, peer, right, a, b);
    return generations ? { own: left, other: right, versions: [a, b], generations } : null;
  }
  // Reporting and blocking use the public listing independently of contact permission.
  async authorizeContact(viewer, witness, senderKind) {
    if (witness.point.acceptChallenges) return;
    if (senderKind !== 'self') throw requestConflict();
    const store = this.history.store, peer = witness.accountId;
    const checks = [watchChoice(store, viewer, witness.point.listingId),
      watchPublication(store, nearbyProfilePath(peer), witness.point.revision, this.blocks, viewer, peer)];
    try {
      const own = await this.profiles.read(viewer, true);
      if (!own?.matching) throw requestConflict();
      checks.push(watchChoice(store, peer, own.listingId),
        watchPublication(store, nearbyProfilePath(viewer), own.revision, this.blocks, viewer, peer));
      const other = await this.profiles.read(peer, true);
      if (other?.revision !== witness.point.revision || !await this.#mutualGenerations(viewer, own, peer, other)
        || await this.blocks.between(viewer, peer)) throw requestConflict();
    } finally {
      if (checks.map(finish => finish()).some(Boolean)) throw requestConflict();
    }
  }
  async #activeChoices(viewer, own, area) {
    // Reuse the publication snapshot, never the ranked page or a contact
    // filter. Missing rows in a full indexed window may simply be off-page.
    const active = new Map();
    const retain = (id, card) => {
      if (id !== viewer && this.manifest.accounts.has(id) && card.matching) active.set(card.listingId, card.revision);
    };
    for (const { accountId, captured } of area) retain(accountId, captured);
    if (!this.cohortOnly && area.length === 50 && own.interests.some(item => !active.has(item.listingId))) {
      const unseen = [...this.manifest.accounts].filter(id => id !== viewer && !area.some(row => row.accountId === id));
      const remaining = await readNearbyStagingArea(unseen, own.browseAreaId, id => this.profiles.read(id));
      for (const [id, card] of remaining) retain(id, card);
    }
    return active;
  }
  async interest(subject, target, input) {
    if (!shape(input, ['target', 'revision', 'choiceVersion', 'interested']) || typeof input.interested !== 'boolean'
      || !Number.isSafeInteger(input.revision) || input.revision < 1
      || typeof input.choiceVersion !== 'string' || !/^[a-f0-9]{64}$/.test(input.choiceVersion)) throw failure('NEARBY_INPUT', 400);
    const fixed = structuredClone(input);
    return this.#run(subject, target, async viewer => {
      const own = await this.profiles.read(viewer, true);
      if (!own?.matching || own.revision !== fixed.revision || own.browseAreaId !== fixed.target?.areaId) throw failure('NEARBY_CONFLICT', 409);
      const { result: { point, accountId: peer, blockVersion, peerVersion }, area } = await this.#resolvePlayer(viewer, fixed.target);
      if (!point.matching) throw failure('NEARBY_CONFLICT', 409);
      const token = revision => choiceToken(viewer, peer, blockVersion, peerVersion, revision);
      // The store only accepts the immediately previous revision as an
      // idempotent acknowledgement, never as a new write.
      let expected = own.choiceVersion;
      if (token(expected) !== fixed.choiceVersion) {
        expected--;
        if (expected < 0 || token(expected) !== fixed.choiceVersion) throw failure('NEARBY_CONFLICT', 409);
      }
      const choice = { listingId: point.listingId, revision: point.revision, blockVersion, ...(peerVersion ? { peerVersion } : {}) };
      const active = await this.#activeChoices(viewer, own, area);
      const permit = fixed.interested && this.availability ? async () => {
        if (!await this.availability.permits([viewer, peer])) throw failure('NEARBY_CONFLICT', 409);
      } : undefined;
      await permit?.();
      await this.profiles.choose(viewer, own.revision, expected, choice, fixed.interested, active, permit);
      return { saved: true };
    });
  }
  async #browseCandidate(viewer, candidate, own, friends, deckDetails, deckRoster, playerSkill, playMode, levels) {
    const row = await this.#candidate(viewer, candidate);
    if (!row?.point.matching) return row;
    const other = row.point;
    row.contact = { matching: matchingProjection(other.matching, deckDetails, deckRoster, playerSkill, playMode, levels), direct: other.acceptChallenges };
    if (!own?.matching || own.browseAreaId !== other.browseAreaId) return row;
    const { blockVersion: version, peerVersion } = row;
    const sent = own.interests.some(item => item.listingId === other.listingId && item.revision === other.revision
      && item.blockVersion === version && (item.peerVersion ?? 0) === peerVersion);
    let state = 'available';
    if (sent) {
      candidate.guards.push(watchChoice(this.history.store, row.accountId, own.listingId));
      const latest = await this.profiles.read(row.accountId, true);
      state = latest?.revision === other.revision && await this.#mutualGenerations(viewer, own, row.accountId, latest, version, peerVersion) ? 'matched' : 'interested';
    }
    if (state === 'matched' && friends) {
      const status = await friends.matchStatus(viewer, row.accountId, [version, peerVersion], finish => candidate.guards.push(finish));
      if (status) row.contact.friendship = status;
    }
    row.contact.choice = { revision: own.revision, choiceVersion: choiceToken(viewer, row.accountId, version, peerVersion, own.choiceVersion), state };
    return row;
  }
  async #browsePlayer(viewer, candidate, own, matching, friends, deckDetails, status, viewerMode, deckRoster, playerSkill, playMode, levels) {
    const row = matching ? await this.#browseCandidate(viewer, candidate, own, friends, deckDetails, deckRoster, playerSkill, playMode, levels)
      : await this.#candidate(viewer, candidate);
    if (!row || !this.availability) return row;
    const { mode, deckWindow } = await this.availability.status(row.accountId, candidate.guards);
    // Apply the owner's temporary choice only to this response. A different
    // listing revision must never inherit positions from a previous roster.
    const summary = row.contact?.matching;
    if (summary?.roster && deckWindow?.publicationRevision === row.point.revision) {
      const selected = deckWindow.positions.map(i => summary.roster[i]);
      if (selected.some(entry => !entry)) throw failure('NEARBY_STORAGE');
      summary.roster = selected;
    }
    const state = row.contact?.choice?.state;
    if (state !== 'matched' && (mode === 'unavailable' || viewerMode === 'unavailable' && state !== 'interested')) return null;
    if (status && mode !== 'normal') row.contact = { ...row.contact, availabilityMode: mode };
    return row;
  }
  async browse(subject, target, input, limit, matching = true, friends, deckDetails = false, status = false, deckRoster = false, playerSkill = false, playMode = false, levels = false, includeOwnerRevision = false) {
    if (!shape(input, ['areaId', 'preferences']) || !this.manifest.areas.has(input.areaId)) throw failure('NEARBY_INPUT', 400);
    const areaId = input.areaId;
    let preferences;
    try { rankNearbyPlayers({ viewer: input.preferences, candidates: [], rotationDay: 0, limit }); preferences = structuredClone(input.preferences); }
    catch { throw failure('NEARBY_INPUT', 400); }
    const reportRevision = matching && includeOwnerRevision;
    let ownRevision;
    const { accountId, data: eligible } = await currentListings(track => this.#run(subject, target, async viewer => {
      try {
        const candidates = (await this.#area(areaId)).filter(row => row.accountId !== viewer
          && this.manifest.accounts.has(row.accountId) && (matching || row.captured.acceptChallenges)), eligible = [];
        for (const candidate of candidates) {
          const { accountId, captured } = candidate;
          const guards = [watchPublication(this.history.store, nearbyProfilePath(accountId), captured.revision, this.blocks, viewer, accountId)];
          if (matching && captured.matching) guards.push(watchChoice(this.history.store, viewer));
          candidate.guards = guards;
          track(captured, () => guards.map(finish => finish()).some(Boolean));
        }
        // Hold the pause through final validation, even for legacy clients.
        if (this.availability) for (const row of candidates) row.guards.push(this.availability.watch(viewer));
        const viewerMode = await this.availability?.mode(viewer);
        // Only opted-in cards require matching reads. Never expose incoming
        // interest through the public revision, ranking or result counts.
        const choices = matching && candidates.some(item => item.captured.matching);
        const own = choices || reportRevision ? await this.profiles.read(viewer, choices) : null;
        if (reportRevision && own?.state !== 'closed') {
          // A withdrawn card retains its revision. Interest changes do not
          // advance it, and no audience or choice data is projected here.
          ownRevision = own?.revision ?? 0;
          if (own) {
            const finish = watchPublication(this.history.store, nearbyProfilePath(viewer), ownRevision, this.blocks, viewer, viewer);
            track(own, () => {
              if (finish()) ownRevision = undefined;
            });
          }
        }
        if (own?.matching && own.browseAreaId === areaId) {
          for (const { accountId, captured, guards } of candidates) {
            if (captured.matching) guards.push(watchPublication(this.history.store, nearbyProfilePath(viewer), own.revision, this.blocks, viewer, accountId));
          }
        }
        for (let offset = 0; offset < candidates.length; offset += 8) {
          // Settle every candidate job in this bounded batch before failure or
          // final viewer authority; shared availability's nested reads are unchanged.
          const completed = await Promise.allSettled(candidates.slice(offset, offset + 8).map(row =>
            this.#browsePlayer(viewer, row, own, matching, friends, deckDetails, status, viewerMode, deckRoster && this.#extended, playerSkill && this.#extended, playMode && this.#extended, this.#extended && levels)));
          if (completed.some(result => result.status === 'rejected')) throw failure('NEARBY_STORAGE');
          for (const result of completed) if (result.value) eligible.push(result.value);
        }
        return eligible;
      } catch { throw failure('NEARBY_STORAGE'); }
    }));
    if (reportRevision && ownRevision === undefined) throw failure('NEARBY_CONFLICT', 409);
    try {
      const rotationDay = Math.floor(this.now() / 86_400_000);
      const listings = new Map(eligible.map(row => [row.point.listingId, row]));
      const players = rankNearbyPlayers({ viewer: preferences, candidates: eligible.map(row => row.projection), rotationDay, limit })
        .map(row => ({ ...row, publicationRevision: listings.get(row.listingId).point.revision, ...listings.get(row.listingId).contact }));
      return { accountId, data: { players, ...(limit === undefined ? {} : { hasMore: eligible.length > limit }),
        ...(reportRevision ? { ownRevision } : {}) } };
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
