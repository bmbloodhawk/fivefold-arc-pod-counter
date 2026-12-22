import { validMatching } from '../../client/nearby-matching.mjs';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';
import { updatePublication } from './pending-publication.js';
import { availabilityIds } from '../../client/nearby-preferences.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { nearbyAccountId, nearbyAreaId } from './database-nearby-query.js';

const failure = (code, status = 503) => Object.assign(new Error(code === 'NEARBY_SAVE_UNKNOWN'
  ? 'This save could not be confirmed. Read your profile or retry the same change.' : 'Nearby settings are unavailable.'), { code, status });
const reportId = value => typeof value === 'string' && /^nearby_player_report_[a-f0-9]{64}$/.test(value);
const terminal = Object.freeze({ state: 'closed' });
const fields = ['discoverable', 'acceptChallenges', 'areaId', 'displayName', 'introduction', 'deckExpectations', 'availability'];
const defaults = { discoverable: false, acceptChallenges: false, areaId: null, displayName: '', introduction: '', deckExpectations: [], availability: [] };
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const shape = (value, allowed, required = allowed) => plain(value) && Reflect.ownKeys(value).every(key => allowed.includes(key)) && required.every(key => Object.hasOwn(value, key));
const text = (value, max) => typeof value === 'string' && value.length <= max && value.trim() === value && value.normalize('NFC') === value && !/[\p{Cc}\p{Cf}]/u.test(value);
function tags(value, allowed) {
  if (!Array.isArray(value) || value.length > allowed.length || new Set(value).size !== value.length) throw failure('NEARBY_INPUT', 400);
  for (const item of value) if (!allowed.includes(item)) throw failure('NEARBY_INPUT', 400);
  return allowed.filter(item => value.includes(item));
}
export function nearbyDesiredProfile(input) {
  if (!shape(input, fields) || typeof input.discoverable !== 'boolean' || typeof input.acceptChallenges !== 'boolean'
    || input.areaId !== null && !nearbyAreaId(input.areaId) || !text(input.displayName, 64) || !text(input.introduction, 160)
    || input.discoverable && (!input.displayName || input.areaId === null)) throw failure('NEARBY_INPUT', 400);
  return { discoverable: input.discoverable, acceptChallenges: input.acceptChallenges, areaId: input.areaId,
    displayName: input.displayName, introduction: input.introduction,
    deckExpectations: tags(input.deckExpectations, ['precon', 'upgraded', 'high-power']),
    availability: tags(input.availability, availabilityIds) };
}
export function nearbyProfilePath(accountId) {
  if (!nearbyAccountId(accountId)) throw failure('NEARBY_STORAGE');
  return 'account-history/nearby-profiles-v1/' + accountId + '.json';
}
function deckSummary(matching, deckDetails, levels) {
  const { bracket, pace, consistency, earliest, combo, disruption } = matching;
  const summary = { bracket, pace, consistency };
  if (deckDetails && Object.hasOwn(matching, 'earliest')) {
    Object.assign(summary, { earliest, combo, disruption: [...disruption] });
    if (levels && Object.hasOwn(matching, 'disruptionLevel')) summary.disruptionLevel = matching.disruptionLevel;
    if (levels === 'traits' && Object.hasOwn(matching, 'playstyle')) summary.playstyle = matching.playstyle;
  }
  return summary;
}
export function matchingProjection(matching, deckDetails, deckRoster = false, playerSkill = false, playMode = false, levels = false) {
  const showLevels = deckDetails && deckRoster && playerSkill && playMode && levels;
  const summary = deckSummary(matching, deckDetails, showLevels);
  if (deckDetails && deckRoster && matching.roster) summary.roster = matching.roster.map(entry => ({
    commander: entry.commander, ...deckSummary(entry, true, showLevels),
  }));
  if (deckDetails && deckRoster && playerSkill && Object.hasOwn(matching, 'skill')) summary.skill = matching.skill;
  if (deckDetails && deckRoster && playerSkill && playMode && Object.hasOwn(matching, 'playMode')) summary.playMode = matching.playMode;
  return summary;
}
// RTDB removes empty arrays. Restore only on stored summaries carrying
// both companion fields. Wire inputs always require the full trio.
function restoreDisruption(row) {
  return plain(row) && Object.hasOwn(row, 'earliest') && Object.hasOwn(row, 'combo')
    && !Object.hasOwn(row, 'disruption') ? { ...row, disruption: [] } : row;
}
function matchingFields(input, { deckDetails = true, deckRoster = true, playerSkill = true, playMode = true, levels = 'traits', stored = false } = {}) {
  if (!Object.hasOwn(input, 'matching')) return {};
  let { matching } = input;
  if (stored) {
    matching = restoreDisruption(matching);
    if (plain(matching) && Array.isArray(matching.roster)) matching = { ...matching, roster: matching.roster.map(restoreDisruption) };
  }
  if (!validMatching(matching, deckDetails, deckRoster, playerSkill, playMode, deckRoster && playerSkill && playMode && levels)) throw failure('NEARBY_INPUT', 400);
  return { matching: matchingProjection(matching, deckDetails, deckRoster, playerSkill, playMode, levels) };
}
const browseArea = profile => profile.discoverable && (profile.acceptChallenges || profile.matching) ? profile.areaId : null;
const validVersion = n => Number.isSafeInteger(n) && n >= 0;
function privateChoices(raw) {
  const { choiceVersion = 0, interests = [] } = raw;
  if (!validVersion(choiceVersion) || !Array.isArray(interests) || interests.length > 50 || new Set(interests.map(item => item.listingId)).size !== interests.length
    || interests.some(item => !shape(item, ['listingId', 'revision', 'blockVersion', 'peerVersion', 'generation'], ['listingId', 'revision', 'blockVersion'])
      || Object.hasOwn(item, 'generation') && (!validVersion(item.generation) || item.generation < 1 || item.generation > choiceVersion)
      || Object.hasOwn(item, 'peerVersion') && !validVersion(item.peerVersion) || typeof item.listingId !== 'string'
      || !/^nl_[A-Za-z0-9_-]{1,64}$/.test(item.listingId) || !validVersion(item.revision) || item.revision < 1 || !validVersion(item.blockVersion))) throw failure('NEARBY_STORAGE');
  return { choiceVersion, interests };
}
export function decodeNearbyProfile(raw, includeChoices = false) {
  if (raw === null) return null;
  if (isDeepStrictEqual(raw, terminal)) return terminal;
  try {
    if (!shape(raw, ['schemaVersion', 'state', 'revision', 'listingId', 'browseAreaId', 'moderationReceipt', 'matching', 'choiceVersion', 'interests', ...fields],
      ['schemaVersion', 'state', 'revision', 'listingId', 'discoverable', 'acceptChallenges', 'displayName', 'introduction'])
      || raw.schemaVersion !== 1 || raw.state !== 'active' || !Number.isSafeInteger(raw.revision) || raw.revision < 1
      || Object.hasOwn(raw, 'moderationReceipt') && !reportId(raw.moderationReceipt)
      || typeof raw.listingId !== 'string' || !/^nl_[A-Za-z0-9_-]{1,64}$/.test(raw.listingId)) throw failure('NEARBY_STORAGE');
    // RTDB removes explicit null fields and empty arrays; absence has these exact meanings.
    const desired = nearbyDesiredProfile(Object.fromEntries(fields.map(key => [key, Object.hasOwn(raw, key) ? raw[key] : structuredClone(defaults[key])])));
    Object.assign(desired, matchingFields(raw, { stored: true }));
    const browseAreaId = browseArea(desired);
    const choices = privateChoices(raw);
    if ((raw.browseAreaId ?? null) !== browseAreaId) throw failure('NEARBY_STORAGE');
    return { schemaVersion: 1, state: 'active', revision: raw.revision, listingId: raw.listingId, ...desired, browseAreaId, ...(includeChoices ? choices : {}),
      ...(raw.moderationReceipt ? { moderationReceipt: raw.moderationReceipt } : {}) };
  } catch { throw failure('NEARBY_STORAGE'); }
}
const desiredOf = profile => ({ ...Object.fromEntries(fields.map(key => [key, structuredClone(profile[key])])), ...matchingFields(profile) });
const owned = profile => ({ revision: profile?.revision ?? 0, listingId: profile?.listingId ?? null, ...desiredOf(profile ?? defaults) });

// A private write only invalidates the owner's browse and the selected pair.
export function watchChoice(store, owner, peerListingId) {
  return watchPendingRead(store, [nearbyProfilePath(owner) + '/choice/' + (peerListingId ?? 'own')]);
}

export class NearbyProfiles {
  constructor({ store, createId = randomUUID } = {}) { this.store = store; this.createId = createId; }
  async read(accountId, includeChoices = false) {
    try { return decodeNearbyProfile(await this.store.read(nearbyProfilePath(accountId)), includeChoices); }
    catch { throw failure('NEARBY_STORAGE'); }
  }
  async get(accountId) {
    const profile = await this.read(accountId);
    if (profile?.state === 'closed') throw failure('ACCOUNT_TARGET_CHANGED', 409);
    return owned(profile);
  }
  async export(accountId) {
    const profile = await this.read(accountId, true);
    if (profile?.state !== 'active') return undefined;
    const interests = profile.interests.map(({ listingId, revision }) => ({ listingId, revision }));
    return { ...owned(profile), ...(interests.length ? { interests } : {}) };
  }
  // Keep choices under the owner's existing deletion and export boundary. A
  // private change never advances the publicly visible publication revision.
  async choose(accountId, revision, expectedVersion, choice, interested, active, beforeWrite) {
    const path = nearbyProfilePath(accountId);
    let expected;
    try {
      const saved = await updateWithInvalidation(this.store, path, () => [path + '/choice/own', path + '/choice/' + choice.listingId], raw => {
        const current = decodeNearbyProfile(raw, true);
        if (!current?.matching || !current.browseAreaId || current.revision !== revision) throw failure('NEARBY_CONFLICT', 409);
        const version = current.choiceVersion;
        // An acknowledgement retry must never reapply maintenance using a
        // later area snapshot. Another listing may have changed since saving.
        const previous = current.interests.find(item => item.listingId === choice.listingId);
        // Stamp only a newly granted interest. Unrelated choices and retries
        // must never rotate a live pair's consent, including legacy choices.
        const { generation, ...prior } = previous ?? {};
        const same = previous && isDeepStrictEqual(prior, choice);
        if (version === expectedVersion + 1 && (interested ? same : !previous)) {
          expected = current; return raw;
        }
        if (version !== expectedVersion) throw failure('NEARBY_CONFLICT', 409);
        const interests = current.interests.filter(item => item.listingId !== choice.listingId
          && active.get(item.listingId) === item.revision);
        if (interested) interests.push(same ? previous : { ...choice, generation: version + 1 });
        if (isDeepStrictEqual(interests, current.interests)) { expected = current; return raw; }
        if (!validVersion(version + 1) || interests.length > 50) throw failure('NEARBY_CONFLICT', 409);
        expected = { ...current, interests, choiceVersion: version + 1 };
        return { ...raw, interests, choiceVersion: version + 1 };
      }, { beforeWrite });
      if (!expected || !isDeepStrictEqual(decodeNearbyProfile(saved, true), expected)) throw failure('NEARBY_SAVE_UNKNOWN');
    } catch (cause) {
      if (['NEARBY_CONFLICT', 'NEARBY_STORAGE'].includes(cause?.code)) throw cause;
      throw failure('NEARBY_SAVE_UNKNOWN');
    }
  }
  async save(accountId, input, matching = true, deckDetails = false, deckRoster = false, playerSkill = false, playMode = false, levels = false) {
    if (!shape(input, ['expectedRevision', 'matching', ...fields], ['expectedRevision', ...fields]) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw failure('NEARBY_INPUT', 400);
    const expectedRevision = input.expectedRevision, submitted = nearbyDesiredProfile(Object.fromEntries(fields.map(key => [key, input[key]])));
    if (!matching && Object.hasOwn(input, 'matching')) throw failure('NEARBY_INPUT', 400);
    Object.assign(submitted, matchingFields(input, { deckDetails, deckRoster, playerSkill, playMode, levels }));
    const listingId = 'nl_' + this.createId();
    if (!/^nl_[A-Za-z0-9_-]{1,64}$/.test(listingId)) throw failure('NEARBY_STORAGE');
    let expected;
    try {
      const result = await updatePublication(this.store, nearbyProfilePath(accountId), raw => {
        const current = decodeNearbyProfile(raw);
        if (current?.state === 'closed') throw failure('ACCOUNT_TARGET_CHANGED', 409);
        // A stale tab cannot disable matching or discard existing choices.
        let desired = submitted;
        const hasLevels = current?.matching?.disruptionLevel !== undefined
          || current?.matching?.roster?.some(entry => entry.disruptionLevel !== undefined);
        const hasTraits = current?.matching?.playstyle !== undefined
          || current?.matching?.roster?.some(entry => entry.playstyle !== undefined);
        const supportsLevels = matching && deckDetails && deckRoster && playerSkill && playMode && levels;
        if (hasTraits && supportsLevels !== 'traits'
          || hasLevels && !supportsLevels
          || current?.matching?.roster && !(matching && deckDetails && deckRoster)
          || current?.matching?.skill !== undefined && !(matching && deckDetails && deckRoster && playerSkill)
          || current?.matching?.playMode !== undefined && !(matching && deckDetails && deckRoster && playerSkill && playMode)) {
          // Permit an exact withdrawal from an older editor, preserving the
          // unseen declarations privately. A changed listing requires a capable editor.
          const visible = desiredOf(current);
          visible.discoverable = false;
          if (matching) visible.matching = matchingProjection(current.matching, deckDetails, deckRoster, playerSkill, playMode, levels);
          else delete visible.matching;
          if (!isDeepStrictEqual(visible, submitted)) throw failure('NEARBY_CONFLICT', 409);
          desired = { ...submitted, matching: current.matching };
        } else if (!matching && current?.matching || !deckDetails && current?.matching?.earliest !== undefined) {
          throw failure('NEARBY_CONFLICT', 409);
        }
        const revision = current?.revision ?? 0, same = current && isDeepStrictEqual(desiredOf(current), desired);
        if (same && (revision === expectedRevision || revision === expectedRevision + 1)) { expected = current; return raw; }
        if (revision !== expectedRevision || revision === Number.MAX_SAFE_INTEGER) throw failure('NEARBY_CONFLICT', 409);
        expected = { schemaVersion: 1, state: 'active', revision: revision + 1, listingId: current?.listingId ?? listingId,
          ...desired, browseAreaId: browseArea(desired),
          ...(current?.moderationReceipt ? { moderationReceipt: current.moderationReceipt } : {}) };
        return structuredClone(expected);
      });
      if (!expected || !isDeepStrictEqual(decodeNearbyProfile(result), expected)) throw failure('NEARBY_SAVE_UNKNOWN');
      const response = owned(expected);
      if (!matching) delete response.matching;
      else if (response.matching) response.matching = matchingProjection(response.matching, deckDetails, deckRoster, playerSkill, playMode, levels);
      return response;
    } catch (cause) {
      if (['NEARBY_CONFLICT', 'ACCOUNT_TARGET_CHANGED', 'NEARBY_STORAGE'].includes(cause?.code)) throw cause;
      throw failure('NEARBY_SAVE_UNKNOWN');
    }
  }
  async hide(accountId, source, receipt, beforeWrite) {
    if (!reportId(receipt)) throw failure('NEARBY_INPUT', 400);
    const saved = await updatePublication(this.store, nearbyProfilePath(accountId), raw => {
      const current = decodeNearbyProfile(raw);
      if (!isDeepStrictEqual(current, source) || !current?.browseAreaId || current.moderationReceipt
        || current.revision === Number.MAX_SAFE_INTEGER) throw failure('NEARBY_CONFLICT', 409);
      return { ...current, discoverable: false, browseAreaId: null, revision: current.revision + 1, moderationReceipt: receipt };
    }, { beforeWrite });
    if (decodeNearbyProfile(saved)?.moderationReceipt !== receipt) throw failure('NEARBY_SAVE_UNKNOWN');
  }

  async settleModeration(accountId, listingId, receipt, fenceRevision) {
    const matches = current => current?.state === 'active' && current.listingId === listingId;
    const canFence = current => matches(current) && current.browseAreaId && !current.moderationReceipt
      && current.revision === fenceRevision && current.revision < Number.MAX_SAFE_INTEGER;
    const saved = await updatePublication(this.store, nearbyProfilePath(accountId), raw => {
      const current = decodeNearbyProfile(raw);
      if (matches(current) && current.moderationReceipt === receipt) {
        const { moderationReceipt, ...retained } = raw;
        return retained;
      }
      // Invalidate a dispatched Hide's conditional write, without withdrawing the listing.
      return canFence(current) ? { ...current, revision: current.revision + 1 } : raw;
    });
    const current = decodeNearbyProfile(saved);
    if ((matches(current) && current.moderationReceipt === receipt) || canFence(current)) throw failure('NEARBY_SAVE_UNKNOWN');
  }

  async close(accountId) {
    try {
      const saved = await updatePublication(this.store, nearbyProfilePath(accountId), raw => isDeepStrictEqual(raw, terminal) ? raw : { ...terminal });
      if (!isDeepStrictEqual(saved, terminal)) throw new Error();
    } catch { throw failure('ACCOUNT_DELETION_UNAVAILABLE'); }
  }
}
