export const ACCOUNT_EXPORT_ACCEPT = 'application/vnd.fivefoldarc.account-export-v2+json';

const invalid = () => new TypeError('Invalid account export data.');
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const targetId = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const order = row => `i_${String(row.createdAt).padStart(16, '0')}_${row.id}`;
export const COMMUNITY_UPDATES_REPRESENTATION = '5';
export const COMMUNITY_POD_REPLIES_HEADER = 'x-community-updates-pod-replies';
export function communityUpdatesOptions(value) {
  const includeMentions = value === COMMUNITY_UPDATES_REPRESENTATION;
  const includeFriendlyChallenges = includeMentions || value === '4';
  const includeAnnouncements = includeFriendlyChallenges || value === '3';
  return { includeInvitations: includeAnnouncements || value === '2', includeAnnouncements,
    ...(includeFriendlyChallenges ? { includeFriendlyChallenges: true } : {}), ...(includeMentions ? { includeMentions: true } : {}) };
}
const metadataFields = ['id', 'kind', 'podId', 'postId', 'replyId', 'createdAt', 'attention', 'read'];

// Read only own data descriptors: validation must never execute DTO getters.
function fields(value, required, optional = []) {
  if (!plain(value)) throw invalid();
  const keys = Reflect.ownKeys(value), saved = {};
  if (required.some(key => !keys.includes(key))) throw invalid();
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (![...required, ...optional].includes(key) || !field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    saved[key] = field.value;
  }
  return saved;
}
function indexed(value, project) {
  if (!Array.isArray(value)) throw invalid();
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value, saved = [];
  for (let index = 0; index < length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    saved.push(project(field.value));
  }
  return saved;
}
// Schema1 nested records keep their existing JSON shape; no new deck/history schema.
function personalJson(value, ancestors = new Set()) {
  if (value === null || ['string', 'boolean'].includes(typeof value) || typeof value === 'number' && Number.isFinite(value)) return value;
  if ((!plain(value) && !Array.isArray(value)) || ancestors.has(value)) throw invalid();
  ancestors.add(value);
  let saved;
  if (Array.isArray(value)) saved = indexed(value, item => personalJson(item, ancestors));
  else {
    saved = {};
    for (const key of Reflect.ownKeys(value)) {
      const field = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== 'string' || !field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
      Object.defineProperty(saved, key, { value: personalJson(field.value, ancestors), enumerable: true, writable: true, configurable: true });
    }
  }
  ancestors.delete(value);
  return saved;
}

// Report history can outgrow the single response. Keep the downloaded v2
// preference arrays complete and do not offer a file if a continuation fails.
export async function completeAccountExport(value, target, load) {
  if (!Object.hasOwn(value ?? {}, 'reportPages')) return captureAccountExportManifest(value, target);
  const { reportPages, ...first } = fields(value, ['exportVersion', 'targetAccountId', 'export', 'sections', 'reportPages']);
  const manifest = captureAccountExportManifest(first, target);
  const preferences = manifest.export.preferences;
  const pages = fields(reportPages, [], ['publicIntroductionReports', 'nearbyPlayerReports', 'publicComePlayReports', 'nearbyPodReports', 'personalReports']);
  for (const [section, start] of Object.entries(pages)) {
    const rows = preferences[section] ??= [];
    if (!Array.isArray(rows)) throw invalid();
    let cursor = start, last = '';
    do {
      if (typeof cursor !== 'string' || !/^r_[a-f0-9]{64}\.[a-f0-9]{64}$/.test(cursor) || cursor.slice(0, 66) <= last) throw invalid();
      last = cursor.slice(0, 66);
      const page = fields(await load('1/' + section + '/' + cursor), ['targetAccountId', 'section', 'rows', 'nextCursor']);
      if (page.targetAccountId !== target || page.section !== section || !Array.isArray(page.rows) || page.rows.length > 24) throw invalid();
      rows.push(...personalJson(page.rows));
      cursor = page.nextCursor;
    } while (cursor !== null);
  }
  return manifest;
}

/** Capture a complete v2 manifest before any file is offered. No network or download side effects. */
export function captureAccountExportManifest(value, expectedTarget) {
  try {
    const saved = fields(value, ['exportVersion', 'targetAccountId', 'export', 'sections']);
    const sections = fields(saved.sections, ['podContent', 'communityInbox', 'communityInboxState']);
    const personal = fields(saved.export, ['schemaVersion', 'exportedAt', 'history', 'decks', 'preferences']);
    if (!targetId(expectedTarget) || saved.targetAccountId !== expectedTarget || saved.exportVersion !== 2
      || sections.podContent !== true || sections.communityInbox !== true || sections.communityInboxState !== true || personal.schemaVersion !== 1
      || !time(personal.exportedAt) || !plain(personal.history) || !Array.isArray(personal.decks) || !plain(personal.preferences)) throw invalid();
    return { exportVersion: 2, targetAccountId: expectedTarget, export: personalJson(personal), sections };
  } catch { throw invalid(); }
}

function position(cursor) {
  if (cursor === null) return null;
  if (typeof cursor !== 'string' || cursor.length > 512 || !/^ci1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  const decoded = fields(JSON.parse(atob(cursor.slice(4).replace(/-/g, '+').replace(/_/g, '/'))), ['recipientKey', 'direction', 'after']);
  if (!hex(decoded.recipientKey) || decoded.direction !== 'desc' || typeof decoded.after !== 'string'
    || !/^i_\d{16}_notice_[a-f0-9]{64}$/.test(decoded.after) || !time(Number(decoded.after.slice(2, 18)))) throw invalid();
  const canonical = btoa(JSON.stringify({ recipientKey: decoded.recipientKey, direction: 'desc', after: decoded.after }))
    .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (cursor !== 'ci1.' + canonical) throw invalid();
  return decoded;
}
function metadata(value, includeInvitations, includeAnnouncements, includeFriendlyChallenges, includeMentions) {
  if (includeMentions && Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-mention') {
    const saved = fields(value, ['id', 'kind', 'podId', 'postId', 'createdAt', 'attention', 'read']);
    if (typeof saved.id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(saved.id)
      || typeof saved.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(saved.podId)
      || typeof saved.postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(saved.postId)
      || !time(saved.createdAt) || saved.attention !== 'quiet' || typeof saved.read !== 'boolean') throw invalid();
    return saved;
  }
  if (includeFriendlyChallenges && Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-friendly-challenge') {
    const saved = fields(value, ['id', 'kind', 'podId', 'challengeId', 'createdAt', 'attention', 'read']);
    if (typeof saved.id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(saved.id)
      || typeof saved.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(saved.podId)
      || typeof saved.challengeId !== 'string' || !/^challenge_[a-f0-9]{64}$/.test(saved.challengeId)
      || !time(saved.createdAt) || saved.attention !== 'quiet' || typeof saved.read !== 'boolean') throw invalid();
    return saved;
  }
  if (includeAnnouncements && Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-meetup-announcement') {
    const saved = fields(value, ['id', 'kind', 'podId', 'planId', 'createdAt', 'attention', 'read']);
    if (typeof saved.id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(saved.id)
      || typeof saved.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(saved.podId)
      || typeof saved.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(saved.planId)
      || !time(saved.createdAt) || saved.attention !== 'quiet' || typeof saved.read !== 'boolean') throw invalid();
    return saved;
  }
  if (includeInvitations && Object.getOwnPropertyDescriptor(value ?? {}, 'kind')?.value === 'pod-invitation') {
    const saved = fields(value, ['id', 'kind', 'podId', 'planId', 'planRevision', 'invitationId', 'createdAt', 'attention', 'read']);
    if (typeof saved.id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(saved.id)
      || typeof saved.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(saved.podId)
      || typeof saved.planId !== 'string' || !/^plan_[a-f0-9]{64}$/.test(saved.planId)
      || !Number.isInteger(saved.planRevision) || saved.planRevision < 1 || saved.planRevision > 128
      || typeof saved.invitationId !== 'string' || !/^inv_[a-f0-9]{64}$/.test(saved.invitationId)
      || !time(saved.createdAt) || saved.attention !== 'quiet' || typeof saved.read !== 'boolean') throw invalid();
    return saved;
  }
  const saved = fields(value, metadataFields);
  if (typeof saved.id !== 'string' || !/^notice_[a-f0-9]{64}$/.test(saved.id) || saved.kind !== 'pod-reply'
    || typeof saved.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(saved.podId)
    || typeof saved.postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(saved.postId)
    || typeof saved.replyId !== 'string' || !/^comment_[a-f0-9]{64}$/.test(saved.replyId)
    || !time(saved.createdAt) || !['quiet', 'normal'].includes(saved.attention) || typeof saved.read !== 'boolean') throw invalid();
  return saved;
}
async function nativeDigestHex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const epoch = value => Number.isSafeInteger(value) && value >= 0;
export function captureCommunityInboxPreferences(input, includeInvitations = false, includeAnnouncements = false, includeFriendlyChallenges = false, includeMentions = false, includePodReplies = false) {
  const value = fields(input, ['mode', 'ownPostReplies', 'globalEpoch', 'replyEpoch', 'pods']);
  if (!['quiet', 'off'].includes(value.mode) || typeof value.ownPostReplies !== 'boolean' || !epoch(value.globalEpoch) || !epoch(value.replyEpoch)
    || !plain(value.pods) || Reflect.ownKeys(value.pods).length > 256) throw invalid();
  const pods = {};
  for (const key of Reflect.ownKeys(value.pods)) {
    if (typeof key !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(key)) throw invalid();
    const field = Object.getOwnPropertyDescriptor(value.pods, key); if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    const pod = fields(field.value, ['muted', 'epoch'], [...(includeInvitations ? ['privateInvitations'] : []),
      ...(includeAnnouncements ? ['meetupAnnouncements'] : []), ...(includeFriendlyChallenges ? ['friendlyChallenges'] : []),
      ...(includeMentions ? ['mentions'] : []), ...(includePodReplies ? ['ownPostReplies'] : [])]);
    if (typeof pod.muted !== 'boolean' || !epoch(pod.epoch)
      || Object.hasOwn(pod, 'privateInvitations') && typeof pod.privateInvitations !== 'boolean'
      || Object.hasOwn(pod, 'meetupAnnouncements') && typeof pod.meetupAnnouncements !== 'boolean'
      || Object.hasOwn(pod, 'friendlyChallenges') && typeof pod.friendlyChallenges !== 'boolean'
      || Object.hasOwn(pod, 'mentions') && typeof pod.mentions !== 'boolean'
      || Object.hasOwn(pod, 'ownPostReplies') && typeof pod.ownPostReplies !== 'boolean') throw invalid();
    pods[key] = pod;
  }
  return { ...value, pods };
}
export function captureCommunityInboxPreferenceChange(input) {
  const value = fields(input, [], ['mode', 'ownPostReplies', 'podId', 'muted', 'privateInvitations', 'meetupAnnouncements', 'friendlyChallenges', 'mentions']), keys = Object.keys(value);
  if (keys.length === 1 && ['quiet', 'off'].includes(value.mode)) return { mode: value.mode };
  if (keys.length === 1 && typeof value.ownPostReplies === 'boolean') return { ownPostReplies: value.ownPostReplies };
  if (keys.length === 2 && typeof value.podId === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)) {
    if (typeof value.muted === 'boolean') return { podId: value.podId, muted: value.muted };
    if (typeof value.ownPostReplies === 'boolean') return { podId: value.podId, ownPostReplies: value.ownPostReplies };
    if (typeof value.privateInvitations === 'boolean') return { podId: value.podId, privateInvitations: value.privateInvitations };
    if (typeof value.meetupAnnouncements === 'boolean') return { podId: value.podId, meetupAnnouncements: value.meetupAnnouncements };
    if (typeof value.friendlyChallenges === 'boolean') return { podId: value.podId, friendlyChallenges: value.friendlyChallenges };
    if (typeof value.mentions === 'boolean') return { podId: value.podId, mentions: value.mentions };
  }
  throw invalid();
}
function statePosition(cursor) {
  if (cursor === null) return null;
  if (typeof cursor !== 'string' || cursor.length > 512 || !/^cio1\.[A-Za-z0-9_-]+$/.test(cursor)) throw invalid();
  const value = fields(JSON.parse(atob(cursor.slice(5).replace(/-/g, '+').replace(/_/g, '/'))), ['recipientKey', 'after']);
  if (!hex(value.recipientKey) || typeof value.after !== 'string' || !/^notice_[a-f0-9]{64}$/.test(value.after)) throw invalid();
  const canonical = btoa(JSON.stringify({ recipientKey: value.recipientKey, after: value.after })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (cursor !== 'cio1.' + canonical) throw invalid(); return value;
}
export async function validateCommunityInboxStatePage(value, request, options) {
  const callbacks = fields(options, ['assertCurrent'], ['digestHex', 'includeInvitations', 'includeAnnouncements', 'includeFriendlyChallenges', 'includeMentions', 'includePodReplies']), assertCurrent = callbacks.assertCurrent, digestHex = callbacks.digestHex ?? nativeDigestHex;
  if (typeof assertCurrent !== 'function' || typeof digestHex !== 'function') throw invalid();
  const page = fields(request, ['targetAccountId', 'limit', 'cursor']), receipt = fields(value, ['targetAccountId', 'data']);
  const data = fields(receipt.data, ['preferences', 'deliveryOperations', 'nextCursor']);
  if (!targetId(page.targetAccountId) || receipt.targetAccountId !== page.targetAccountId || !Number.isInteger(page.limit) || page.limit < 1 || page.limit > 20) throw invalid();
  if (!Array.isArray(data.deliveryOperations) || Object.getOwnPropertyDescriptor(data.deliveryOperations, 'length')?.value > page.limit) throw invalid();
  const preferences = captureCommunityInboxPreferences(data.preferences, callbacks.includeInvitations === true, callbacks.includeAnnouncements === true,
    callbacks.includeFriendlyChallenges === true, callbacks.includeMentions === true, callbacks.includePodReplies === true), before = statePosition(page.cursor), after = statePosition(data.nextCursor);
  let previous = before?.after ?? null;
  const operations = indexed(data.deliveryOperations, input => {
    const saved = fields(input, ['id', 'kind', 'podId', 'postId', 'replyId', 'createdAt', 'attention', 'state', 'preferenceEpochs']);
    const epochs = fields(saved.preferenceEpochs, ['global', 'ownPostReplies', 'pod']);
    if (!Object.values(epochs).every(epoch) || !['pending', 'visible', 'cancelled'].includes(saved.state) || saved.attention !== 'quiet') throw invalid();
    const { state, preferenceEpochs, ...base } = saved, { read, ...checked } = metadata({ ...base, read: false });
    if (previous !== null && checked.id <= previous) throw invalid(); previous = checked.id;
    return { ...checked, state, preferenceEpochs: epochs };
  });
  if (operations.length > page.limit || after !== null && (operations.length !== page.limit || after.after !== previous)) throw invalid();
  // Reuse the metadata page's ID/hash and retirement checks; these are detached
  // safe DTOs, ordered physically for its proof rather than operationally by ID.
  const items = operations.map(({ state, preferenceEpochs, ...base }) => ({ ...base, read: false })).sort((a, b) => order(a) < order(b) ? 1 : -1);
  await validateCommunityInboxExportPage({ targetAccountId: page.targetAccountId, data: { items, nextCursor: null } }, { ...page, cursor: null }, { assertCurrent, digestHex });
  assertCurrent(); let recipientKey;
  try { recipientKey = await digestHex(page.targetAccountId); } catch { assertCurrent(); throw invalid(); }
  assertCurrent();
  if (!hex(recipientKey) || before !== null && before.recipientKey !== recipientKey || after !== null && after.recipientKey !== recipientKey) throw invalid();
  return { targetAccountId: page.targetAccountId, data: { preferences, deliveryOperations: operations, nextCursor: data.nextCursor } };
}

/**
 * Validate one detached metadata page. Request requires {targetAccountId, limit:1..20, cursor:ci1|null}.
 * assertCurrent must throw after retirement. digestHex is a test seam returning lowercase SHA256 hex.
 * Identity checks establish wire consistency; server authentication remains authoritative.
 */
export async function validateCommunityInboxExportPage(value, request, options) {
  let page, receipt, items, before, after, assertCurrent, digestHex;
  try {
    page = fields(request, ['targetAccountId', 'limit', 'cursor']);
    const callbacks = fields(options, ['assertCurrent'], ['digestHex', 'includeInvitations', 'includeAnnouncements', 'includeFriendlyChallenges', 'includeMentions']);
    assertCurrent = callbacks.assertCurrent; digestHex = Object.hasOwn(callbacks, 'digestHex') ? callbacks.digestHex : nativeDigestHex;
    if (!targetId(page.targetAccountId) || !Number.isInteger(page.limit) || page.limit < 1 || page.limit > 20
      || typeof assertCurrent !== 'function' || typeof digestHex !== 'function') throw invalid();
    receipt = fields(value, ['targetAccountId', 'data']);
    const data = fields(receipt.data, ['items', 'nextCursor']);
    if (receipt.targetAccountId !== page.targetAccountId || !Array.isArray(data.items)
      || Object.getOwnPropertyDescriptor(data.items, 'length')?.value > page.limit) throw invalid();
    // Snapshot every scalar, row and cursor before the first async boundary.
    items = indexed(data.items, item => metadata(item, callbacks.includeInvitations === true, callbacks.includeAnnouncements === true,
      callbacks.includeFriendlyChallenges === true, callbacks.includeMentions === true));
    receipt = { targetAccountId: page.targetAccountId, data: { items, nextCursor: data.nextCursor } };
    before = position(page.cursor); after = position(data.nextCursor);
    let previous = before?.after ?? null;
    const ids = new Set();
    for (const item of items) {
      const key = order(item);
      if (ids.has(item.id) || previous !== null && key >= previous) throw invalid();
      ids.add(item.id); previous = key;
    }
    if (after !== null && (before !== null && after.after >= before.after || items.length > 0 && after.after > previous)) throw invalid();
  } catch { throw invalid(); }

  async function digest(value) {
    assertCurrent();
    let result;
    try { result = await digestHex(value); }
    catch { assertCurrent(); throw invalid(); }
    assertCurrent();
    if (!hex(result)) throw invalid();
    return result;
  }
  const recipientKey = await digest(page.targetAccountId);
  if (before !== null && before.recipientKey !== recipientKey || after !== null && after.recipientKey !== recipientKey) throw invalid();
  for (const { id, kind, podId, postId, replyId, planId, planRevision, invitationId, challengeId } of items) {
    const source = kind === 'pod-invitation' ? { planId, planRevision, invitationId }
      : kind === 'pod-meetup-announcement' ? { planId } : kind === 'pod-friendly-challenge' ? { challengeId } : { postId, replyId };
    if (id !== 'notice_' + await digest(JSON.stringify({ recipientKey, kind, podId, ...source }))) throw invalid();
  }
  assertCurrent();
  return receipt;
}
