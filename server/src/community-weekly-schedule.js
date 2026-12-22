import { isDeepStrictEqual } from 'node:util';
import { availabilityIds } from '../../client/nearby-preferences.mjs';
import { digest } from './competition-values.js';
import { exact } from './community-friendship-store.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const failure = (reason = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Weekly schedule unavailable.'), { code: 'COMMUNITY_SOCIAL_' + reason, status });
const invalid = () => failure('INPUT', 400);
const conflict = () => failure('CONFLICT', 409);
const path = id => 'account-history/weekly-schedule-v1/' + digest(['weekly-schedule-v1', id]) + '.json';
const closed = { state: 'closed' };
const version = value => Number.isSafeInteger(value) && value >= 0;

function canonical(slots) {
  if (!Array.isArray(slots) || slots.length > availabilityIds.length) return null;
  const ordered = availabilityIds.filter(id => slots.includes(id));
  return ordered.length === slots.length ? ordered : null;
}

// Empty arrays and null fields disappear in RTDB. Preserve explicit "any"
// separately from a cleared revision, and reject incomplete selected rows.
function decode(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!version(raw?.revision) || !raw.revision) throw failure();
  if (exact(raw, ['state', 'revision']) && ['any', 'cleared'].includes(raw.state)) return raw;
  if (!exact(raw, ['state', 'revision', 'slots']) || raw.state !== 'selected'
    || !raw.slots?.length || !isDeepStrictEqual(canonical(raw.slots), raw.slots)) throw failure();
  return raw;
}

function snapshot(row) {
  if (row?.state === 'closed') throw conflict();
  return { revision: row?.revision ?? 0, slots: row?.state === 'any' ? [] : row?.slots?.slice() ?? null };
}

export class CommunityWeeklySchedule {
  constructor(store, discovery) {
    this.store = store;
    this.discovery = discovery;
  }
  async #read(account) { return decode(await this.store.read(path(account))); }
  async pending(account) {
    const row = await this.#read(account);
    return !!row && row.state !== 'closed';
  }
  async erase(account) {
    const location = path(account);
    const saved = await updateWithInvalidation(this.store, location, () => [location, account], () => closed);
    if (!isDeepStrictEqual(saved, closed)) throw failure();
    return { erased: true };
  }
  async export(account) {
    const finish = watchPendingRead(this.store, [account, path(account)]);
    try {
      const row = await this.#read(account);
      if (row?.state === 'selected' || row?.state === 'any') return snapshot(row);
    } finally { if (finish()) throw conflict(); }
  }
  async #run(subject, target, action) {
    if (!this.discovery?.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    return this.discovery.authority.run(subject, target, {}, account => {
      if (!this.discovery.allowsPair(subject, account)) throw conflict();
      return action(account);
    });
  }
  async ['weekly-schedule'](subject, target, body) {
    if (!exact(body, [])) throw invalid();
    let finish;
    try {
      return await this.#run(subject, target, async account => {
        finish = watchPendingRead(this.store, [account, path(account)]);
        return snapshot(await this.#read(account));
      });
    } finally { if (finish?.()) throw conflict(); }
  }
  async ['set-weekly-schedule'](subject, target, body) {
    if (!exact(body, ['revision', 'slots']) || !version(body.revision) || !version(body.revision + 1)) throw invalid();
    const revision = body.revision + 1, slots = canonical(body.slots);
    if (slots === null && body.slots !== null) throw invalid();
    const next = slots?.length ? { state: 'selected', revision, slots }
      : { state: slots === null ? 'cleared' : 'any', revision };
    return this.#run(subject, target, async account => {
      const location = path(account);
      const saved = await updateWithInvalidation(this.store, location, () => [location], raw => {
        const row = decode(raw);
        if (isDeepStrictEqual(row, next)) return raw;
        if (row?.state === 'closed' || (row?.revision ?? 0) !== revision - 1) throw conflict();
        return next;
      }, { beforeWrite: () => this.discovery.authority.confirm(subject, account) });
      if (!isDeepStrictEqual(saved, next)) throw failure();
      return snapshot(next);
    });
  }
}
