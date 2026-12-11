import { isDeepStrictEqual } from 'node:util';
import { cleanText, digest } from './competition-values.js';

export const publicComePlayKind = 'public-come-play';
export const comePlayShape = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
export const comePlayDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const comePlayId = value => typeof value === 'string' && /^come_play_[a-f0-9]{64}$/.test(value);
export const comePlayReportId = value => typeof value === 'string' && /^come_play_report_[a-f0-9]{64}$/.test(value);
export const comePlayPod = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
export const comePlayPlan = value => typeof value === 'string' && /^plan_[a-f0-9]{64}$/.test(value);
export const comePlayAccount = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
export const comePlaySourceRevision = value => Number.isInteger(value) && value >= 1 && value <= 128;
export const comePlayRevision = value => Number.isSafeInteger(value) && value >= 0;
export const comePlayError = (code = 'STORAGE', status = 503) => Object.assign(
  new Error('The public meetup card is unavailable.'), { code: 'COME_PLAY_' + code, status },
);
const closed = Object.freeze({ schemaVersion: 1, state: 'closed' });
const referenceFields = ['kind', 'podId', 'ownerId', 'planId', 'planRevision', 'memberId', 'identityId', 'membershipEpoch'];
const metadataFields = ['schemaVersion', 'state', 'reference', 'revision', 'published', 'lastIntent', 'projectionDigest'];
const ownedFields = ['kind', 'id', 'podId', 'planId', 'planRevision', 'revision', 'published'];
const hiddenIntent = (reportId, revision) => digest(['come-play-report-hide', reportId, revision]);
const settledHide = (id, revision) => digest(['come-play-report-settled', id, revision]);
export const comePlayHiddenBy = (point, reportId, revision) => point?.state === 'active' && !point.published
  && point.revision === revision + 1 && point.lastIntent === hiddenIntent(reportId, revision);
const pendingHide = (point, id) => point?.state === 'active' && !point.published
  && point.lastIntent !== digest(['withdraw', id, point.revision - 1]) && point.lastIntent !== settledHide(id, point.revision);

export function comePlayCaption(value) {
  try { return cleanText(value, 'Public venue caption', 80) === value && !/[\p{Cc}\p{Cf}]/u.test(value); }
  catch { return false; }
}
export function captureComePlayReference(value) {
  if (!comePlayShape(value, referenceFields) || value.kind !== publicComePlayKind
    || !comePlayPod(value.podId) || !comePlayAccount(value.ownerId) || !comePlayPlan(value.planId)
    || !comePlaySourceRevision(value.planRevision) || typeof value.memberId !== 'string' || !/^member_[A-Za-z0-9_-]{1,93}$/.test(value.memberId)
    || typeof value.identityId !== 'string' || !/^identity_[A-Za-z0-9_-]{1,100}$/.test(value.identityId)
    || !comePlayRevision(value.membershipEpoch)) throw comePlayError();
  return Object.fromEntries(referenceFields.map(key => [key, value[key]]));
}
export const comePlayIdFor = reference => 'come_play_' + digest(captureComePlayReference(reference));
export function comePlayPath(id) {
  if (!comePlayId(id)) throw comePlayError('INPUT', 400);
  return 'public-come-play-v1/' + id + '.json';
}
function decode(raw, id) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  const hasCaption = Object.hasOwn(raw ?? {}, 'venueCaption');
  if (!comePlayShape(raw, [...metadataFields, ...(hasCaption ? ['venueCaption'] : [])])
    || raw.schemaVersion !== 1 || raw.state !== 'active' || !comePlayRevision(raw.revision) || raw.revision < 1
    || typeof raw.published !== 'boolean' || !comePlayDigest(raw.lastIntent) || !comePlayDigest(raw.projectionDigest)
    || hasCaption && !comePlayCaption(raw.venueCaption) || comePlayIdFor(raw.reference) !== id) throw comePlayError();
  return { ...raw, reference: captureComePlayReference(raw.reference) };
}
export function captureOwnedComePlay(input) {
  const hasCaption = Object.hasOwn(input ?? {}, 'venueCaption');
  if (!comePlayShape(input, [...ownedFields, ...(hasCaption ? ['venueCaption'] : [])]) || input.kind !== publicComePlayKind
    || !comePlayId(input.id) || !comePlayPod(input.podId) || !comePlayPlan(input.planId)
    || !comePlaySourceRevision(input.planRevision) || !comePlayRevision(input.revision) || input.revision < 1
    || typeof input.published !== 'boolean' || hasCaption && !comePlayCaption(input.venueCaption)) throw comePlayError();
  return { ...input };
}
export function ownedComePlay(point) {
  const { reference, revision, published, venueCaption } = point;
  return captureOwnedComePlay({ kind: publicComePlayKind, id: comePlayIdFor(reference), podId: reference.podId,
    planId: reference.planId, planRevision: reference.planRevision, revision, published,
    ...(venueCaption ? { venueCaption } : {}) });
}

export class PublicComePlay {
  constructor(store) { this.store = store; }
  async read(id) { return decode(await this.store.read(comePlayPath(id)), id); }
  async commit(reference, expectedRevision, desired) {
    const id = comePlayIdFor(reference), path = comePlayPath(id);
    const next = decode({ schemaVersion: 1, state: 'active', reference, revision: expectedRevision + 1, ...desired }, id);
    try {
      const saved = await this.store.update(path, raw => {
        const current = decode(raw, id);
        if (isDeepStrictEqual(current, next)) return raw;
        if (current?.state === 'closed' || (current?.revision ?? 0) !== expectedRevision || pendingHide(current, id)) throw comePlayError('CONFLICT', 409);
        return next;
      });
      if (!isDeepStrictEqual(decode(saved, id), next)) throw comePlayError('SAVE_UNKNOWN');
      return next;
    } catch (cause) {
      if (cause?.code?.startsWith('COME_PLAY_')) throw cause;
      throw comePlayError('SAVE_UNKNOWN');
    }
  }
  async hide(id, previous, reportId, beforeWrite) {
    if (!comePlayReportId(reportId)) throw comePlayError('INPUT', 400);
    return this.#changeReportPublication(id, previous, { published: false, lastIntent: hiddenIntent(reportId, previous?.revision) }, beforeWrite);
  }
  async fenceStaleReport(id, previous, beforeWrite) {
    return this.#changeReportPublication(id, previous, {}, beforeWrite);
  }
  async #changeReportPublication(id, previous, change, beforeWrite) {
    if (previous?.state !== 'active' || !previous.published || previous.revision >= Number.MAX_SAFE_INTEGER) throw comePlayError('CONFLICT', 409);
    const next = { ...previous, ...change, revision: previous.revision + 1 };
    const saved = await this.store.update(comePlayPath(id), raw => {
      const current = decode(raw, id);
      if (isDeepStrictEqual(current, next)) return raw;
      if (!isDeepStrictEqual(current, previous)) throw comePlayError('CONFLICT', 409);
      return next;
    }, { beforeWrite });
    if (!isDeepStrictEqual(decode(saved, id), next)) throw comePlayError('SAVE_UNKNOWN');
    return next;
  }
  async settleReport(id, owner, reportId, revision, fence = false) {
    if (!comePlayReportId(reportId) || !comePlayAccount(owner) || !comePlayRevision(revision) || revision < 1) throw comePlayError();
    const canFence = current => fence && current?.state === 'active' && current.published && current.revision === revision;
    const saved = await this.store.update(comePlayPath(id), raw => {
      const current = decode(raw, id);
      if (current?.state !== 'active') return raw;
      if (current.reference.ownerId !== owner) throw comePlayError();
      if (comePlayHiddenBy(current, reportId, revision)) return { ...raw, lastIntent: settledHide(id, current.revision) };
      if (canFence(current) && current.revision < Number.MAX_SAFE_INTEGER) return { ...raw, revision: current.revision + 1 };
      return raw;
    });
    const current = decode(saved, id);
    if (comePlayHiddenBy(current, reportId, revision) || canFence(current) && current.revision < Number.MAX_SAFE_INTEGER) throw comePlayError('SAVE_UNKNOWN');
  }
  async erase(reference) {
    const id = comePlayIdFor(reference);
    const saved = await this.store.update(comePlayPath(id), raw => {
      const current = decode(raw, id);
      if (current?.state === 'active' && !isDeepStrictEqual(current.reference, reference)) throw comePlayError();
      return current?.state === 'closed' ? raw : closed;
    });
    if (!isDeepStrictEqual(decode(saved, id), closed)) throw comePlayError();
    return { erased: true };
  }
}
