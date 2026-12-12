import { availabilityLabels } from '../../client/nearby-preferences.mjs';
const deckLabels = { precon: 'precon games', upgraded: 'upgraded decks', 'high-power': 'high-power games' };
const invalid = () => { throw new TypeError('Invalid nearby ranking input.'); };
function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Reflect.ownKeys(value).some(key => !keys.includes(key))) invalid();
  return value;
}
function tags(value, labels) {
  if (!Array.isArray(value) || value.length > Object.keys(labels).length || new Set(value).size !== value.length) invalid();
  for (const tag of value) if (typeof tag !== 'string' || !Object.hasOwn(labels, tag)) invalid();
  return Object.keys(labels).filter(tag => value.includes(tag));
}
const text = (value, maximum, empty = false) => typeof value === 'string'
  && value.length <= maximum && (empty || value.length > 0) && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);

export const validNearbyBrowseLimitHeader = value => typeof value === 'string' && /^(?:[1-9]|[1-4][0-9]|50)$/.test(value);

// The caller must supply already eligible public projections
// from one coarse area/common time zone, after current account/contact checks.
// This ranks only that supplied window; it authorizes nothing and stores nothing.
// The default shows twelve results. Expanded browsing may show the full bounded window.
export function rankNearbyPlayers(input) {
  record(input, ['viewer', 'candidates', 'rotationDay', 'limit']);
  const { viewer, candidates, rotationDay, limit = 12 } = input;
  record(viewer, ['deckExpectations', 'availability']);
  const viewerDecks = tags(viewer.deckExpectations, deckLabels);
  const viewerTimes = tags(viewer.availability, availabilityLabels);
  if (!Array.isArray(candidates) || candidates.length > 50 || !Number.isSafeInteger(rotationDay) || rotationDay < 0
    || !Number.isInteger(limit) || limit < 1 || limit > 50) invalid();
  const seen = new Set(), groups = [[], [], [], []];
  for (const candidate of candidates) {
    record(candidate, ['listingId', 'displayName', 'introduction', 'deckExpectations', 'availability']);
    const { listingId, displayName, introduction } = candidate;
    if (typeof listingId !== 'string' || !/^nl_[A-Za-z0-9_-]{1,64}$/.test(listingId) || seen.has(listingId)
      || !text(displayName, 64) || Object.hasOwn(candidate, 'introduction') && !text(introduction, 160, true)) invalid();
    seen.add(listingId);
    const decks = tags(candidate.deckExpectations, deckLabels).filter(tag => viewerDecks.includes(tag));
    const times = tags(candidate.availability, availabilityLabels).filter(tag => viewerTimes.includes(tag));
    const reasons = [];
    if (decks.length) reasons.push('Both open to ' + decks.map(tag => deckLabels[tag]).join(', '));
    if (times.length) reasons.push('Both usually free ' + times.slice(0, 3).map(tag => availabilityLabels[tag]).join(', ')
      + (times.length > 3 ? ' and ' + (times.length - 3) + ' more times' : ''));
    const row = { listingId, displayName, ...(Object.hasOwn(candidate, 'introduction') ? { introduction } : {}), reasons };
    groups[Number(decks.length > 0) * 2 + Number(times.length > 0)].push(row);
  }
  return groups.reverse().flatMap(group => {
    group.sort((a, b) => a.listingId < b.listingId ? -1 : a.listingId > b.listingId ? 1 : 0);
    const offset = group.length ? rotationDay % group.length : 0;
    return [...group.slice(offset), ...group.slice(0, offset)];
  }).slice(0, limit);
}
