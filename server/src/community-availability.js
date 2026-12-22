import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact } from './community-friendship-store.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const failure = (reason = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Availability unavailable.'), { code: 'COMMUNITY_SOCIAL_' + reason, status });
const invalid = () => failure('INPUT', 400);
const conflict = () => failure('CONFLICT', 409);
const closed = { state: 'closed' };
const path = id => 'account-history/personal-availability-v1/' + digest(['personal-availability-v1', id]) + '.json';
const version = value => Number.isSafeInteger(value) && value >= 0;
const valid = (mode, minutes) => mode === 'normal' ? minutes === 0
  : ['ready', 'planning', 'connections', 'unavailable'].includes(mode) && [60, 120, 180, 360, 1440].includes(minutes);
function decode(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['state', 'mode', 'durationMinutes', 'until', 'revision']) || raw.state !== 'active'
    || !version(raw.revision) || !raw.revision || !valid(raw.mode, raw.durationMinutes) || !version(raw.until)
    || raw.until > 8_640_000_000_000_000 || (raw.mode === 'normal') !== (raw.until === 0)) throw failure();
  return raw;
}
function snapshot(row, now) {
  if (row?.state === 'closed') throw conflict();
  if (!version(now) || now > 8_640_000_000_000_000) throw failure();
  const live = row?.until > now;
  return { mode: live ? row.mode : 'normal', revision: row?.revision ?? 0, expiresAt: live ? row.until : null, now };
}

// Coarse overrides never mutate public listing revisions, interests or
// weekly preferences. Expiry is computed on the server without a timer.
export class CommunityAvailability {
  constructor(store, discovery, now = Date.now) {
    this.store = store;
    this.discovery = discovery;
    this.now = now;
  }
  async #read(account) { return decode(await this.store.read(path(account))); }
  async pending(account) { return (await this.#read(account))?.state === 'active'; }
  async erase(account) {
    const location = path(account);
    const saved = await updateWithInvalidation(this.store, location, () => [location, account], () => closed);
    if (!isDeepStrictEqual(saved, closed)) throw failure();
    return { erased: true };
  }
  async export(account) {
    const finish = this.watch(account);
    try {
      const row = await this.#read(account);
      if (row?.state !== 'active') return undefined;
      return { mode: row.mode, durationMinutes: row.durationMinutes, expiresAt: row.until || null, revision: row.revision };
    } finally { if (finish()) throw conflict(); }
  }
  watch(account) { return watchPendingRead(this.store, [account, path(account)]); }
  async mode(account, guards) {
    if (!this.discovery.manifest.accounts.has(account)) return 'normal';
    if (guards) guards.push(this.watch(account));
    const { mode, expiresAt } = snapshot(await this.#read(account), this.now());
    if (guards && expiresAt) guards.push(() => this.now() >= expiresAt);
    return mode;
  }
  async permits(accounts) {
    const guards = [];
    let modes, changed;
    try { modes = await Promise.all(accounts.map(account => this.mode(account, guards))); }
    finally { changed = guards.map(finish => finish()).some(Boolean); }
    return !changed && !modes.includes('unavailable');
  }
  async #run(subject, target, action) {
    const { authority } = this.discovery;
    if (!this.discovery.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    return authority.run(subject, target, {}, account => {
      if (!this.discovery.allowsPair(subject, account)) throw conflict();
      return action(account);
    });
  }
  async availability(subject, target, body) {
    if (!exact(body, [])) throw invalid();
    let finish;
    try {
      return await this.#run(subject, target, async account => {
        finish = this.watch(account);
        return snapshot(await this.#read(account), this.now());
      });
    } finally { if (finish?.()) throw conflict(); }
  }
  async ['set-availability'](subject, target, body) {
    if (!exact(body, ['mode', 'durationMinutes', 'revision']) || !valid(body.mode, body.durationMinutes)
      || !version(body.revision) || !version(body.revision + 1)) throw invalid();
    const { mode, durationMinutes, revision } = body;
    return this.#run(subject, target, async account => {
      const location = path(account), until = durationMinutes ? this.now() + durationMinutes * 60_000 : 0;
      let expected;
      const result = await updateWithInvalidation(this.store, location, () => [location], raw => {
        const row = decode(raw);
        if (row?.state === 'closed') throw conflict();
        if (row?.revision === revision + 1 && row.mode === mode && row.durationMinutes === durationMinutes) {
          expected = row;
          return raw;
        }
        if ((row?.revision ?? 0) !== revision) throw conflict();
        expected = decode({ state: 'active', mode, durationMinutes, revision: revision + 1, until });
        return expected;
      }, { beforeWrite: () => this.discovery.authority.confirm(subject, account) });
      if (!expected || !isDeepStrictEqual(result, expected)) throw failure();
      return snapshot(expected, this.now());
    });
  }
}
