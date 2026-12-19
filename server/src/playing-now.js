import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { beginReadInvalidation, updateWithInvalidation } from './pending-read.js';

// A new explicit declaration or renewal grants two hours. Retain existing deadlines.
export const playingNowTtl = 2 * 60 * 60_000;
export const playingNowAccount = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
export const playingNowId = value => typeof value === 'string' && /^playing_now_[a-f0-9]{64}$/.test(value);
export const playingNowRevision = value => Number.isSafeInteger(value) && value >= 0;
export const playingNowShape = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
export const playingNowError = (code = 'PLAYING_NOW_STORAGE', status = 503) => Object.assign(
  new Error('Playing Now is unavailable.'), { code, status },
);
const storage = () => playingNowError();
const conflict = () => playingNowError('PLAYING_NOW_CONFLICT', 409);
const retired = () => playingNowError('ACCOUNT_TARGET_CHANGED', 409);
const digest = value => createHash('sha256').update(value).digest('hex');
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const terminal = Object.freeze({ state: 'closed' });
const fields = ['schemaVersion', 'state', 'ownerId', 'revision', 'lastOperation', 'requestDigest', 'declaredAt', 'expiresAt'];

export function playingNowIdFor(owner) {
  if (!playingNowAccount(owner)) throw storage();
  return 'playing_now_' + digest('playing-now:' + owner);
}
function path(id) {
  if (!playingNowId(id)) throw playingNowError('PLAYING_NOW_INPUT', 400);
  return 'account-history/playing-now-v1/' + id + '.json';
}
function decode(value, id) {
  if (value === null || isDeepStrictEqual(value, terminal)) return value;
  if (!playingNowShape(value, fields) || value.schemaVersion !== 1 || value.state !== 'active'
    || !playingNowRevision(value.revision) || value.revision === 0 || playingNowIdFor(value.ownerId) !== id
    || !['declare', 'withdraw'].includes(value.lastOperation) || typeof value.requestDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.requestDigest) || !time(value.declaredAt) || !time(value.expiresAt)
    || ![5 * 60_000, playingNowTtl].includes(value.expiresAt - value.declaredAt)) throw storage();
  return value;
}
export function playingNowActive(point, now) {
  if (!time(now)) throw storage();
  return point?.state === 'active' && point.lastOperation === 'declare' && point.declaredAt <= now && now < point.expiresAt;
}
export function ownedPlayingNow(id, point, now) {
  if (point?.state === 'closed') throw retired();
  return {
    id, revision: point?.revision ?? 0, active: playingNowActive(point, now),
    declaredAt: point?.declaredAt ?? null, expiresAt: point?.expiresAt ?? null,
  };
}
export function capturePlayingNowChange(input) {
  if (!playingNowShape(input, ['expectedRevision', 'requestId']) || !playingNowRevision(input.expectedRevision)
    || input.expectedRevision >= Number.MAX_SAFE_INTEGER || typeof input.requestId !== 'string'
    || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)) throw playingNowError('PLAYING_NOW_INPUT', 400);
  return { expectedRevision: input.expectedRevision, requestDigest: digest(input.requestId) };
}

export class PlayingNow {
  constructor(store) { this.store = store; }
  async read(id) {
    try { return decode(await this.store.read(path(id)), id); } catch { throw storage(); }
  }
  async change(owner, operation, intent, now) {
    const { expectedRevision, requestDigest } = intent, id = playingNowIdFor(owner);
    if (!time(now) || operation === 'declare' && !time(now + playingNowTtl)) throw storage();
    let expected;
    try {
      // Keep retries of the replacement visible. A new game also cancels
      // alerts that have not yet been handed to the device provider.
      const affected = () => [id + '/' + expectedRevision, ...(operation === 'declare' ? [id + '/alerts'] : [])];
      const saved = await updateWithInvalidation(this.store, path(id), affected, raw => {
        const current = decode(raw, id);
        if (current?.state === 'closed') throw retired();
        if (current?.requestDigest === requestDigest) {
          if (current.revision !== expectedRevision + 1 || current.lastOperation !== operation) throw conflict();
          expected = current;
          return raw;
        }
        if ((current?.revision ?? 0) !== expectedRevision) throw conflict();
        if (operation === 'declare' && playingNowActive(current, now) && now <= current.declaredAt) throw conflict();
        if (operation === 'withdraw' && (!current || current.lastOperation === 'withdraw')) {
          expected = current;
          return raw;
        }
        expected = {
          schemaVersion: 1, state: 'active', ownerId: owner, revision: expectedRevision + 1, lastOperation: operation,
          requestDigest, declaredAt: operation === 'declare' ? now : current.declaredAt,
          expiresAt: operation === 'declare' ? now + playingNowTtl : current.expiresAt,
        };
        return decode(expected, id);
      });
      if (expected === undefined || !isDeepStrictEqual(decode(saved, id), expected)) throw playingNowError('PLAYING_NOW_SAVE_UNKNOWN');
      return expected;
    } catch (cause) {
      if (['ACCOUNT_TARGET_CHANGED', 'PLAYING_NOW_CONFLICT', 'PLAYING_NOW_STORAGE', 'PLAYING_NOW_SAVE_UNKNOWN'].includes(cause?.code)) throw cause;
      throw playingNowError('PLAYING_NOW_SAVE_UNKNOWN');
    }
  }
  async export(owner, now) {
    const id = playingNowIdFor(owner), point = await this.read(id);
    return point?.state === 'active' ? ownedPlayingNow(id, point, now) : undefined;
  }
  async close(owner) {
    const id = playingNowIdFor(owner);
    const finish = beginReadInvalidation(this.store, id);
    try {
      const saved = await this.store.update(path(id), () => terminal);
      if (!isDeepStrictEqual(saved, terminal)) throw playingNowError('ACCOUNT_DELETION_UNAVAILABLE');
    } finally { finish(); }
  }
}
