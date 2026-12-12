import { podListingId } from './community-nearby-pod-listings.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { introductionAccount, introductionId, introductionIdFor, introductionShape as exact } from './public-introductions.js';

export const privateFollowKind = 'private-follow';
export const followFailure = (code, status = 503) => Object.assign(new Error('Saved introductions are unavailable. Reopen them and try again.'), { code, status });
const invalid = () => followFailure('FOLLOW_INPUT', 400), conflict = () => followFailure('FOLLOW_CONFLICT', 409), corrupt = () => followFailure('FOLLOW_STORAGE');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const revision = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => revision(value) && value >= 1;
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const closed = { state: 'closed' };
// Keep a player's introduction and each represented Pod independent, even for the same owner.
export const podIntroductionId = id => typeof id === 'string' && /^pod_intro_[a-f0-9]{64}$/.test(id);
export const podIntroductionIdFor = (publisher, pod) => 'pod_intro_' + hash([publisher, pod]);
const targetId = id => introductionId(id) || podIntroductionId(id);
const podFields = value => Object.hasOwn(value, 'podId') ? ['podId'] : [];
const pairOf = value => ({ followerId: value.followerId, publisherId: value.publisherId,
  introductionId: value.introductionId, ...(Object.hasOwn(value, 'podId') ? { podId: value.podId } : {}) });
export function capturePrivateFollowPair(value) {
  if (!value || !exact(value, ['followerId', 'publisherId', 'introductionId', ...podFields(value)]) || !introductionAccount(value.followerId) || !introductionAccount(value.publisherId)
    || value.followerId === value.publisherId) throw invalid();
  const pod = Object.hasOwn(value, 'podId');
  if (pod && !podListingId(value.podId)) throw invalid();
  if ((pod ? podIntroductionIdFor(value.publisherId, value.podId) : introductionIdFor(value.publisherId)) !== value.introductionId) throw invalid();
  return pairOf(value);
}
export function privateFollowId(follower, introduction) {
  if (!introductionAccount(follower) || !targetId(introduction)) throw invalid();
  return 'follow_' + hash([follower, introduction]);
}
export const privateFollowPath = (follower, introduction) => 'private-follows-v1/' + privateFollowId(follower, introduction) + '.json';
export function privateFollowRoot(owner, role = 'outgoing') {
  if (!introductionAccount(owner) || !['outgoing', 'incoming'].includes(role)) throw invalid();
  return 'author_pf_' + hash({ ownerId: owner, role });
}
export const isPrivateFollowRoot = value => typeof value === 'string' && /^author_pf_[a-f0-9]{64}$/.test(value);
export function capturePrivateFollowReference(value) {
  if (!value || !exact(value, ['kind', 'ownerId', 'role', 'followerId', 'publisherId', 'introductionId', ...podFields(value)]) || value.kind !== privateFollowKind
    || !['outgoing', 'incoming'].includes(value.role)) throw invalid();
  const pair = capturePrivateFollowPair(pairOf(value));
  if (value.ownerId !== pair[value.role === 'outgoing' ? 'followerId' : 'publisherId']) throw invalid();
  return { kind: privateFollowKind, ownerId: value.ownerId, role: value.role, ...pair };
}
export function privateFollowReferences(input) {
  const pair = capturePrivateFollowPair(pairOf(input));
  return ['outgoing', 'incoming'].map(role => capturePrivateFollowReference({ kind: privateFollowKind, role,
    ownerId: pair[role === 'outgoing' ? 'followerId' : 'publisherId'], ...pair }));
}
export function captureFollowIntent(value) {
  const follow = value?.operation === 'follow';
  if (!exact(value, ['operation', 'requestId', 'expectedRevision', ...(follow ? ['publicationRevision'] : [])])
    || !['follow', 'unfollow'].includes(value.operation) || !requestId(value.requestId) || !revision(value.expectedRevision)
    || follow && !positive(value.publicationRevision)) throw invalid();
  return { operation: value.operation, requestId: value.requestId, expectedRevision: value.expectedRevision, ...(follow ? { publicationRevision: value.publicationRevision } : {}) };
}
const intentDigest = (pair, intent, lifetime) => hash({ pair, intent, publicationLifetime: lifetime });
export function decodePrivateFollow(raw, follower, introduction) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  try {
    if (!exact(raw, ['schemaVersion', 'state', 'id', 'followerId', 'publisherId', 'introductionId', 'revision', 'following', 'publicationLifetime', 'receipts', ...podFields(raw)])
      || raw.schemaVersion !== 1 || raw.state !== 'active' || raw.id !== privateFollowId(follower, introduction) || raw.followerId !== follower
      || raw.introductionId !== introduction || !positive(raw.revision) || typeof raw.following !== 'boolean' || !positive(raw.publicationLifetime)
      || !raw.receipts || ![Object.prototype, null].includes(Object.getPrototypeOf(raw.receipts))
      || Object.keys(raw.receipts).length < 1 || Object.keys(raw.receipts).length > 2) throw null;
    const pair = capturePrivateFollowPair(pairOf(raw));
    const ids = new Set(), revisions = new Set();
    for (const [operation, receipt] of Object.entries(raw.receipts)) {
      if (!['follow', 'unfollow'].includes(operation) || !exact(receipt, ['intent', 'publicationLifetime', 'appliedRevision', 'digest'])) throw null;
      const intent = captureFollowIntent(receipt.intent);
      if (intent.operation !== operation || !positive(receipt.publicationLifetime) || receipt.publicationLifetime > raw.publicationLifetime
        || operation === 'follow' && receipt.publicationLifetime > intent.publicationRevision
        || receipt.appliedRevision !== intent.expectedRevision + 1 || !positive(receipt.appliedRevision) || receipt.appliedRevision > raw.revision
        || ids.has(intent.requestId) || revisions.has(receipt.appliedRevision) || receipt.digest !== intentDigest(pair, intent, receipt.publicationLifetime)) throw null;
      ids.add(intent.requestId); revisions.add(receipt.appliedRevision);
    }
    const latest = raw.receipts[raw.following ? 'follow' : 'unfollow'];
    if (!latest || latest.appliedRevision !== raw.revision || latest.publicationLifetime !== raw.publicationLifetime) throw null;
    return structuredClone(raw);
  } catch { throw corrupt(); }
}
export function privateFollowReplay(point, input) {
  const intent = captureFollowIntent(input);
  if (point?.state !== 'active') return false;
  const receipt = Object.values(point.receipts).find(row => row.intent.requestId === intent.requestId);
  if (!receipt) return false;
  if (!isDeepStrictEqual(receipt.intent, intent)) throw conflict();
  return true;
}
export function captureOwnedPrivateFollow(value) {
  if (!exact(value, ['kind', 'introductionId', 'revision', 'following', 'publicationLifetime']) || value.kind !== privateFollowKind
    || !targetId(value.introductionId) || !positive(value.revision) || typeof value.following !== 'boolean' || !positive(value.publicationLifetime)) throw corrupt();
  return structuredClone(value);
}
export const ownedPrivateFollow = point => captureOwnedPrivateFollow({ kind: privateFollowKind, introductionId: point.introductionId,
  revision: point.revision, following: point.following, publicationLifetime: point.publicationLifetime });

export class PrivateFollows {
  constructor({ store }) { this.store = store; }
  async read(follower, introduction) {
    try { return decodePrivateFollow(await this.store.read(privateFollowPath(follower, introduction)), follower, introduction); }
    catch { throw corrupt(); }
  }
  async prepare(pair, input, publicationLifetime) {
    pair = capturePrivateFollowPair(pair); const intent = captureFollowIntent(input), current = await this.read(pair.followerId, pair.introductionId);
    if (current?.state === 'closed') throw conflict();
    if (current && current.publisherId !== pair.publisherId) throw corrupt();
    if (privateFollowReplay(current, intent)) return { baseRevision: current.revision, next: current };
    const base = current?.revision ?? 0;
    if (base !== intent.expectedRevision || base === Number.MAX_SAFE_INTEGER || !positive(publicationLifetime)
      || intent.operation === 'follow' && publicationLifetime > intent.publicationRevision
      || current && publicationLifetime < current.publicationLifetime) throw conflict();
    const receipt = { intent, publicationLifetime, appliedRevision: base + 1, digest: intentDigest(pair, intent, publicationLifetime) };
    const next = { schemaVersion: 1, state: 'active', id: privateFollowId(pair.followerId, pair.introductionId), ...pair, revision: base + 1,
      following: intent.operation === 'follow', publicationLifetime, receipts: { ...current?.receipts, [intent.operation]: receipt } };
    decodePrivateFollow(next, pair.followerId, pair.introductionId); return { baseRevision: base, next };
  }
  async commit(pair, attempt) {
    pair = capturePrivateFollowPair(pair);
    const next = decodePrivateFollow(attempt.next, pair.followerId, pair.introductionId);
    if (next?.state !== 'active' || next.publisherId !== pair.publisherId || !revision(attempt.baseRevision)) throw invalid();
    try {
      const saved = await this.store.update(privateFollowPath(pair.followerId, pair.introductionId), raw => {
        const current = decodePrivateFollow(raw, pair.followerId, pair.introductionId);
        if (isDeepStrictEqual(current, next)) return raw;
        if (current?.state === 'closed' || (current?.revision ?? 0) !== attempt.baseRevision) throw conflict();
        return structuredClone(next);
      });
      if (!isDeepStrictEqual(decodePrivateFollow(saved, pair.followerId, pair.introductionId), next)) throw null;
      return next;
    } catch (cause) { if (['FOLLOW_CONFLICT', 'FOLLOW_STORAGE'].includes(cause?.code)) throw cause; throw followFailure('FOLLOW_SAVE_UNKNOWN'); }
  }
  async erase(reference) {
    const pair = capturePrivateFollowPair(pairOf(reference));
    const saved = await this.store.update(privateFollowPath(pair.followerId, pair.introductionId), raw => {
      const current = decodePrivateFollow(raw, pair.followerId, pair.introductionId);
      if (current?.state === 'active' && current.publisherId !== pair.publisherId) throw corrupt();
      return closed;
    });
    if (!isDeepStrictEqual(saved, closed)) throw corrupt(); return { erased: true };
  }
  async retained(point) {
    const path = privateFollowPath(point.followerId, point.introductionId).slice(0, -5);
    const [state, id, revision] = await Promise.all(['state', 'id', 'revision'].map(field => this.store.read(path + '/' + field + '.json')));
    return state === 'active' && id === point.id && revision === point.revision;
  }
}
