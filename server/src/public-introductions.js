import { updatePublication } from './pending-publication.js';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';

export const introductionFailure = (code, status = 503) => Object.assign(new Error('Public introduction is unavailable.'), { code, status });
export const introductionShape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const introductionAccount = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
export const introductionId = value => typeof value === 'string' && /^introduction_[a-f0-9]{64}$/.test(value);
export const introductionReportId = value => typeof value === 'string' && /^introduction_report_[a-f0-9]{64}$/.test(value);
export function introductionIdFor(account) {
  if (!introductionAccount(account)) throw introductionFailure('INTRODUCTION_STORAGE');
  return 'introduction_' + createHash('sha256').update(account).digest('hex');
}
export function introductionPath(id) { if (!introductionId(id)) throw introductionFailure('INTRODUCTION_INPUT', 400); return 'account-history/public-introductions-v1/' + id + '.json'; }
const defaults = { published: false, displayName: '', introduction: '', locationLabel: '' };
const fields = Object.keys(defaults), revision = value => Number.isSafeInteger(value) && value >= 0;
const text = (value, max) => typeof value === 'string' && value.length <= max && value === value.normalize('NFC').trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
function desired(input) {
  if (!introductionShape(input, fields) || typeof input.published !== 'boolean' || !text(input.displayName, 64) || !text(input.introduction, 160)
    || !text(input.locationLabel, 64) || input.published && !input.displayName) throw introductionFailure('INTRODUCTION_INPUT', 400);
  return structuredClone(input);
}
const stateOf = value => Object.fromEntries(fields.map(key => [key, value[key]]));
export function decodeIntroduction(raw, id) {
  if (raw === null || isDeepStrictEqual(raw, { state: 'closed' })) return raw;
  try {
    const optional = ['publicationLifetime', 'moderationReceipt'].filter(key => Object.hasOwn(raw ?? {}, key));
    // A pending moderation receipt requires this reader during recovery.
    // Acknowledge applied reports or erase the matching receipt before rollback.
    if (!introductionShape(raw, ['schemaVersion', 'state', 'revision', 'ownerId', ...fields, ...optional]) || raw.schemaVersion !== 1 || raw.state !== 'active'
      || optional.includes('moderationReceipt') && !introductionReportId(raw.moderationReceipt)
      || !revision(raw.revision) || raw.revision < 1 || introductionIdFor(raw.ownerId) !== id) throw null;
    const publicationLifetime = raw.publicationLifetime ?? (raw.published ? raw.revision : 0);
    if (!revision(publicationLifetime) || publicationLifetime > raw.revision || raw.published && publicationLifetime < 1) throw null;
    desired(stateOf(raw)); return { ...structuredClone(raw), publicationLifetime };
  } catch { throw introductionFailure('INTRODUCTION_STORAGE'); }
}
const owned = (id, point) => ({ introductionId: id, revision: point?.revision ?? 0, ...stateOf(point ?? defaults) });
export class PublicIntroductions {
  constructor({ store }) { this.store = store; }
  async read(id) { try { return decodeIntroduction(await this.store.read(introductionPath(id)), id); } catch { throw introductionFailure('INTRODUCTION_STORAGE'); } }
  async own(account) {
    const id = introductionIdFor(account), point = await this.read(id);
    if (point?.state === 'closed') throw introductionFailure('ACCOUNT_TARGET_CHANGED', 409);
    return owned(id, point);
  }
  async export(account) { const id = introductionIdFor(account), point = await this.read(id); return point?.state === 'active' ? owned(id, point) : undefined; }
  async save(account, input) {
    if (!introductionShape(input, ['expectedRevision', ...fields]) || !revision(input.expectedRevision)) throw introductionFailure('INTRODUCTION_INPUT', 400);
    const fixed = desired(stateOf(input)), expectedRevision = input.expectedRevision, id = introductionIdFor(account); let expected;
    try {
      const saved = await updatePublication(this.store, introductionPath(id), raw => {
        const current = decodeIntroduction(raw, id);
        if (current?.state === 'closed') throw introductionFailure('ACCOUNT_TARGET_CHANGED', 409);
        const base = current?.revision ?? 0;
        if (current && isDeepStrictEqual(stateOf(current), fixed) && [expectedRevision, expectedRevision + 1].includes(base)) { expected = current; return raw; }
        if (base !== expectedRevision || base === Number.MAX_SAFE_INTEGER) throw introductionFailure('INTRODUCTION_CONFLICT', 409);
        const publicationLifetime = fixed.published && !current?.published ? base + 1 : current?.publicationLifetime ?? 0;
        expected = { schemaVersion: 1, state: 'active', revision: base + 1, ownerId: account, ...fixed, publicationLifetime,
          ...(current?.moderationReceipt ? { moderationReceipt: current.moderationReceipt } : {}) };
        return structuredClone(expected);
      });
      if (!expected || !isDeepStrictEqual(decodeIntroduction(saved, id), expected)) throw introductionFailure('INTRODUCTION_SAVE_UNKNOWN');
      return owned(id, expected);
    } catch (cause) {
      if (['ACCOUNT_TARGET_CHANGED', 'INTRODUCTION_CONFLICT', 'INTRODUCTION_STORAGE'].includes(cause?.code)) throw cause;
      throw introductionFailure('INTRODUCTION_SAVE_UNKNOWN');
    }
  }
  async hide(id, source, reportId, beforeWrite) {
    if (!introductionReportId(reportId)) throw introductionFailure('INTRODUCTION_INPUT', 400);
    const saved = await updatePublication(this.store, introductionPath(id), raw => {
      const current = decodeIntroduction(raw, id);
      if (!isDeepStrictEqual(current, source) || current?.state !== 'active' || !current.published
        || current.moderationReceipt || current.revision === Number.MAX_SAFE_INTEGER) throw introductionFailure('INTRODUCTION_CONFLICT', 409);
      // The revision closes its current Follow lifetime. This opaque marker is
      // the same-write proof of moderation, even after an ordinary owner edit.
      return { ...current, published: false, revision: current.revision + 1, moderationReceipt: reportId };
    }, { beforeWrite });
    if (decodeIntroduction(saved, id)?.moderationReceipt !== reportId) throw introductionFailure('INTRODUCTION_SAVE_UNKNOWN');
  }
  async clearModerationReceipt(id, reportId, fenceRevision) {
    const canFence = current => fenceRevision !== undefined && current?.published === true && !current.moderationReceipt
      && current.revision === fenceRevision && current.revision < Number.MAX_SAFE_INTEGER;
    const saved = await updatePublication(this.store, introductionPath(id), raw => {
      const current = decodeIntroduction(raw, id);
      if (current?.moderationReceipt === reportId) {
        const { moderationReceipt, ...retained } = raw;
        return retained;
      }
      // A pending Hide may already have dispatched its old conditional PUT.
      // Advance that exact public revision while retaining its Follow lifetime.
      return canFence(current) ? { ...current, revision: current.revision + 1 } : raw;
    });
    const retained = decodeIntroduction(saved, id);
    if (retained?.moderationReceipt === reportId || canFence(retained)) throw introductionFailure('INTRODUCTION_SAVE_UNKNOWN');
  }
  async close(account) {
    const saved = await updatePublication(this.store, introductionPath(introductionIdFor(account)), () => ({ state: 'closed' }));
    if (!isDeepStrictEqual(saved, { state: 'closed' })) throw introductionFailure('ACCOUNT_DELETION_UNAVAILABLE');
  }
}
