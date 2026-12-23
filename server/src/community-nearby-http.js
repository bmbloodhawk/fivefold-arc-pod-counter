import { validNearbyBrowseLimitHeader } from './community-nearby-ranking.js';

const base = '/api/community/nearby';
const media = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message = 'Nearby is unavailable.') => reply(status, { error: { code, message } });

// GET capability; GET/PUT profile (full state + expectedRevision); POST browse
// ({areaId, preferences:{deckExpectations,availability}}). Own operations require
// x-account-target. No request carries provider/account IDs or a client listing ID.
export async function nearbyRoute({ req, url, service, verifySubject, readBody, admit, visit, friends, matchingEnabled = true }) {
  if (!url.pathname.startsWith(base) && !req.url.startsWith(base)) return null;
  const missing = () => error(404, 'NEARBY_UNAVAILABLE');
  if (!service) return missing();
  const capability = req.method === 'GET' && url.pathname === base + '/capability';
  const get = req.method === 'GET' && url.pathname === base + '/profile';
  const save = req.method === 'PUT' && url.pathname === base + '/profile';
  const interest = req.method === 'POST' && url.pathname === base + '/interest';
  const browse = req.method === 'POST' && url.pathname === base + '/browse';
  if (req.url !== url.pathname || ![capability, get, save, browse, interest].some(Boolean)) return missing();
  // During the legacy-only phase, even an upgraded tab must receive
  // the old browse shape and cannot opt into writing new matching data.
  if (interest && matchingEnabled !== true) return missing();
  const extensions = matchingEnabled === true ? req.headers : {};
  // Older builds validate exact card shapes and assume every visible player
  // accepts direct challenges. Never return a mutual-only card to those builds.
  const matching = extensions['x-nearby-matching'] === '1';
  if (!matching && (interest || extensions['x-nearby-matching'] !== undefined)) return error(400, 'NEARBY_INPUT');
  const deckDetails = extensions['x-community-deck-details'] === '1';
  if (extensions['x-community-deck-details'] !== undefined && (!matching || !deckDetails)) return error(400, 'NEARBY_INPUT');
  const deckRoster = extensions['x-community-deck-roster'] === '1';
  if (extensions['x-community-deck-roster'] !== undefined && (!deckDetails || !deckRoster)) return error(400, 'NEARBY_INPUT');
  const playerSkill = extensions['x-community-player-skill'] === '1';
  if (extensions['x-community-player-skill'] !== undefined && (!deckRoster || !playerSkill)) return error(400, 'NEARBY_INPUT');
  const requestedMode = extensions['x-community-play-mode'];
  if (requestedMode !== undefined && (!playerSkill || requestedMode !== '1')) return error(400, 'NEARBY_INPUT');
  // A new client may send this header against an older, non-social pilot.
  const playMode = requestedMode === '1' && Boolean(friends);
  const requestedLevel = extensions['x-community-disruption-level'];
  if (requestedLevel !== undefined && (requestedMode !== '1' || requestedLevel !== '1')) return error(400, 'NEARBY_INPUT');
  const requestedTraits = extensions['x-community-deck-traits'];
  if (requestedTraits !== undefined && (requestedLevel !== '1' || requestedTraits !== '1')) return error(400, 'NEARBY_INPUT');
  const levels = playMode && requestedLevel === '1' && (requestedTraits === '1' ? 'traits' : true);
  const availability = extensions['x-community-availability'];
  if (browse && service.availability && availability !== undefined && availability !== '1') return error(400, 'NEARBY_INPUT');
  const friendships = extensions['x-community-friendships'];
  if (browse && friendships !== undefined && (!matching || friendships !== '1')) return error(400, 'NEARBY_INPUT');
  const ownerRevision = extensions['x-nearby-owner-revision'];
  if (browse && ownerRevision !== undefined && (!matching || ownerRevision !== '1')) return error(400, 'NEARBY_INPUT');
  const browseLimit = req.headers['x-nearby-browse-limit'];
  if (browse && browseLimit !== undefined && !validNearbyBrowseLimitHeader(browseLimit)) return error(400, 'NEARBY_INPUT');
  if ((save || browse || interest) && !media.test(String(req.headers['content-type'] ?? ''))) return error(415, 'NEARBY_INPUT', 'Use a JSON Nearby request.');
  if ((capability || get) && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)) return error(400, 'NEARBY_INPUT');
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED', 'Sign in to open Nearby.');
    if (!service.allowsSubject(subject)) return error(403, 'NEARBY_FORBIDDEN');
    if (!admit({ subject, operation: save || interest ? 'saveNearbyProfile' : 'open' })) return error(429, 'NEARBY_RATE_LIMIT', 'Too many requests. Try again later.');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const result = get ? await service.get(subject, target, deckDetails, deckRoster, playerSkill, playMode, levels)
      : save ? await service.save(subject, target, await readBody(8192), matching, deckDetails, deckRoster, playerSkill, playMode, levels)
      : interest ? await service.interest(subject, target, await readBody(8192))
      : await service.browse(subject, target, await readBody(8192), browseLimit === undefined ? undefined : Number(browseLimit), matching, friendships === '1' ? friends : undefined, deckDetails, availability === '1', deckRoster, playerSkill, playMode, levels, ownerRevision === '1');
    // A legacy editor could show a matching-only listing as hidden.
    if (get && !matching && result.data.profile.matching) return error(409, 'NEARBY_CONFLICT');
    const opening = get && req.headers['x-nearby-visit'] === '1' && visit ? await visit(subject) : null;
    if (opening && opening.status !== 200) return opening;
    return reply(200, { targetAccountId: result.accountId, data: opening ? { ...result.data, ...opening.data } : result.data });
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED', 'Sign in to open Nearby.');
    if (cause?.code === 'NEARBY_REQUEST_CONFLICT') return error(409, 'NEARBY_CONFLICT');
    if (cause?.code === 'NEARBY_REQUEST_INPUT') return error(400, 'NEARBY_INPUT');
    const statuses = { NEARBY_INPUT: 400, INVALID_JSON: 400, BODY_TOO_LARGE: 413, ACCOUNT_INPUT: 400,
      ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409, NEARBY_CONFLICT: 409, NEARBY_FORBIDDEN: 403,
      NEARBY_STORAGE: 503, ACCOUNT_UNAVAILABLE: 503, NEARBY_SAVE_UNKNOWN: 503 };
    if (Object.hasOwn(statuses, cause?.code)) return error(statuses[cause.code], cause.code, cause.code === 'NEARBY_SAVE_UNKNOWN'
      ? 'This save could not be confirmed. Read your profile or retry the same change.' : 'Nearby is unavailable. Reopen it and try again.');
    return error(503, 'NEARBY_UNAVAILABLE');
  }
}
