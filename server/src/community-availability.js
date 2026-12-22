import { isDeepStrictEqual } from 'node:util';
import { nearbyProfilePath } from './community-nearby-profiles.js';
import { watchPublication } from './pending-publication.js';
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
function validWindow(mode, value) {
  if (!['ready', 'planning', 'connections'].includes(mode) || !exact(value, ['publicationRevision', 'positions'])
    || !version(value.publicationRevision) || !value.publicationRevision) return false;
  const { positions } = value;
  return Array.isArray(positions) && positions.length >= 1 && positions.length <= 6
    && Reflect.ownKeys(positions).length === positions.length + 1
    && [...positions].every((n, i) => version(n) && n < 6 && (!i || n > positions[i - 1]));
}
const windowFields = row => row?.deckWindow ? { deckWindow: structuredClone(row.deckWindow) } : {};
function decode(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  const linked = Object.hasOwn(raw, 'deckWindow');
  if (!exact(raw, ['state', 'mode', 'durationMinutes', 'until', 'revision', ...(linked ? ['deckWindow'] : [])])
    || linked && !validWindow(raw.mode, raw.deckWindow) || raw.state !== 'active'
    || !version(raw.revision) || !raw.revision || !valid(raw.mode, raw.durationMinutes) || !version(raw.until)
    || raw.until > 8_640_000_000_000_000 || (raw.mode === 'normal') !== (raw.until === 0)) throw failure();
  return raw;
}
function snapshot(row, now, includeWindow = false) {
  if (row?.state === 'closed') throw conflict();
  if (!version(now) || now > 8_640_000_000_000_000) throw failure();
  const live = row?.until > now;
  return { mode: live ? row.mode : 'normal', revision: row?.revision ?? 0, expiresAt: live ? row.until : null, now,
    ...(live && includeWindow ? windowFields(row) : {}) };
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
      return { mode: row.mode, durationMinutes: row.durationMinutes, expiresAt: row.until || null, revision: row.revision, ...windowFields(row) };
    } finally { if (finish()) throw conflict(); }
  }
  watch(account) { return watchPendingRead(this.store, [account, path(account)]); }
  async status(account, guards) {
    if (!this.discovery.manifest.accounts.has(account)) return snapshot(null, this.now());
    if (guards) guards.push(this.watch(account));
    const status = snapshot(await this.#read(account), this.now(), true);
    if (guards && status.expiresAt) guards.push(() => this.now() >= status.expiresAt);
    return status;
  }
  async mode(account, guards) {
    return (await this.status(account, guards)).mode;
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
    const includeWindow = exact(body, ['deckWindow']) && body.deckWindow === true;
    if (!includeWindow && !exact(body, [])) throw invalid();
    let finish, publication;
    try {
      return await this.#run(subject, target, async account => {
        finish = this.watch(account);
        const row = await this.#read(account);
        if (!includeWindow || !row?.deckWindow || row.until <= this.now()) return snapshot(row, this.now());
        publication = this.#watchWindow(account, row.deckWindow);
        const current = await this.#currentWindow(account, row.deckWindow);
        return snapshot(row, this.now(), current);
      });
    } finally {
      const changed = publication?.();
      if (finish?.() || changed) throw conflict();
    }
  }
  #watchWindow(account, { publicationRevision }) {
    return watchPublication(this.store, nearbyProfilePath(account), publicationRevision,
      this.discovery.blocks, account, account);
  }
  async #currentWindow(account, { publicationRevision, positions }) {
    const profile = await this.discovery.profiles.read(account);
    return Boolean(profile?.discoverable && this.discovery.manifest.areas.has(profile.browseAreaId)
      && profile.revision === publicationRevision && positions.at(-1) < profile.matching?.roster?.length);
  }
  async ['set-availability'](subject, target, body) {
    const explicit = Object.hasOwn(body ?? {}, 'deckWindow');
    if (!exact(body, ['mode', 'durationMinutes', 'revision', ...(explicit ? ['deckWindow'] : [])])
      || !valid(body.mode, body.durationMinutes) || !version(body.revision) || !version(body.revision + 1)
      || explicit && body.deckWindow !== null && !validWindow(body.mode, body.deckWindow)) throw invalid();
    const { mode, durationMinutes, revision } = body;
    const selection = windowFields(body);
    const { deckWindow } = selection;
    let finish;
    try {
      return await this.#run(subject, target, async account => {
        if (deckWindow) {
          if (this.discovery.cohortOnly) throw conflict();
          finish = this.#watchWindow(account, deckWindow);
        }
        const location = path(account), now = this.now(), until = durationMinutes ? now + durationMinutes * 60_000 : 0;
        let expected, previous;
        const beforeWrite = async () => {
          await this.discovery.authority.confirm(subject, account);
          if (deckWindow && !await this.#currentWindow(account, deckWindow)) throw conflict();
          // A legacy write can drop only a retired selection. Re-observe
          // the exact old row's binding on every conditional write attempt.
          if (previous && await this.#currentWindow(account, previous)) throw conflict();
        };
        const result = await updateWithInvalidation(this.store, location, () => [location], raw => {
          const row = decode(raw);
          if (row?.state === 'closed') throw conflict();
          if (row?.revision === revision + 1 && row.mode === mode && row.durationMinutes === durationMinutes
            && isDeepStrictEqual(row.deckWindow, deckWindow)) {
            expected = row;
            return raw;
          }
          if ((row?.revision ?? 0) !== revision) throw conflict();
          previous = !explicit && row?.until > now && mode !== 'normal' && mode !== 'unavailable'
            ? row.deckWindow : undefined;
          expected = decode({ state: 'active', mode, durationMinutes, revision: revision + 1, until, ...selection });
          return expected;
        }, { beforeWrite });
        if (!expected || !isDeepStrictEqual(result, expected)) throw failure();
        // Exact retries bypass beforeWrite. Recheck the published positions
        // before acknowledging either a replay or a fresh conditional write.
        if (deckWindow && !await this.#currentWindow(account, deckWindow)) throw conflict();
        return snapshot(expected, this.now(), explicit);
      });
    } finally { if (finish?.()) throw conflict(); }
  }
}
