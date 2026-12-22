import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact } from './community-friendship-store.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const path = account => 'account-history/personal-mentions-v1/' + digest(['personal-mentions-v1', account]) + '.json';
const closed = { state: 'closed' };
const failure = (code = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Personal mentions unavailable.'), { code: 'COMMUNITY_SOCIAL_' + code, status });
const conflict = () => failure('CONFLICT', 409);
const version = n => Number.isSafeInteger(n) && n >= 0;

function decode(raw) {
  if (raw === null || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['enabled', 'revision']) || typeof raw.enabled !== 'boolean' || !version(raw.revision) || !raw.revision) throw failure();
  return { enabled: raw.enabled, revision: raw.revision };
}

// Only the opt-in is stored here. Mentions are a manual filter over currently
// visible replies, separate from Pod inbox notices and device notifications.
export class PersonalMentionStore {
  constructor(store) { this.store = store; }
  async pending(account) {
    const raw = await this.store.read(path(account));
    return raw !== null && !isDeepStrictEqual(raw, closed);
  }
  async erase(account) {
    const location = path(account);
    const result = await updateWithInvalidation(this.store, location, () => [account, location], () => closed);
    if (!isDeepStrictEqual(result, closed)) throw failure();
    return { erased: true };
  }
  async export(account) {
    const location = path(account), finish = watchPendingRead(this.store, [account, location]);
    try {
      const row = decode(await this.store.read(location));
      return row?.state === 'closed' ? null : row;
    } finally { if (finish()) throw conflict(); }
  }
  async read(account, watch) {
    const location = path(account);
    watch?.([account, location]);
    const row = decode(await this.store.read(location));
    if (row?.state === 'closed') throw conflict();
    return row ?? { enabled: false, revision: 0 };
  }
  async set(account, body, confirm) {
    if (!exact(body, ['enabled', 'revision']) || typeof body.enabled !== 'boolean'
      || !version(body.revision) || !version(body.revision + 1)) throw failure('INPUT', 400);
    const { enabled, revision } = body;
    const location = path(account), next = { enabled, revision: revision + 1 };
    const result = await updateWithInvalidation(this.store, location, () => [location], raw => {
      const row = decode(raw);
      if (isDeepStrictEqual(row, next)) return raw;
      if (row?.state === 'closed' || (row?.revision ?? 0) !== revision) throw conflict();
      return next;
    }, { beforeWrite: confirm });
    if (!isDeepStrictEqual(result, next)) throw failure();
    return { saved: true };
  }
}
