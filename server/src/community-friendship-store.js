import { digest } from './competition-values.js';
import { nearbyAccountId } from './database-nearby-query.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

export const friendFailure = (status = 409) => Object.assign(new Error('Reopen Friends and try again.'), { status,
  code: ({ 400: 'NEARBY_INPUT', 403: 'NEARBY_FORBIDDEN', 409: 'NEARBY_CONFLICT', 503: 'NEARBY_STORAGE' })[status] });
export const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
  && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const corrupt = () => friendFailure(503);
const accountKey = account => {
  if (!nearbyAccountId(account)) throw corrupt();
  return digest(['friend-account-v1', account]);
};
const indexPath = key => 'account-history/friend-refs-v1/' + key + '.json';
const pairPath = (a, b) => 'account-history/friend-pairs-v1/' + digest([a, b].sort()) + '.json';
export const friendId = (viewer, peer) => digest(['friend-v1', accountKey(viewer), accountKey(peer)]);
const closed = { state: 'closed' };
const version = value => Number.isSafeInteger(value) && value >= 0;
const terminal = raw => exact(raw, ['state']) && raw.state === 'closed';
const alive = row => row?.state === 'friends' || row?.state === 'pending';

function index(raw) {
  if (raw === null || terminal(raw)) return raw;
  if (!exact(raw, ['state', 'generation', ...(raw?.peers ? ['peers'] : [])]) || !['active', 'closing'].includes(raw.state)
    || !version(raw.generation) || !raw.generation || raw.peers && (typeof raw.peers !== 'object' || Array.isArray(raw.peers)
      || Object.keys(raw.peers).length > 49 || !Object.entries(raw.peers).every(([key, flag]) => hex(key) && flag === true))) throw corrupt();
  return raw;
}
function decode(raw, path) {
  if (raw === null || terminal(raw)) return raw;
  if (!exact(raw, ['state', 'revision', 'last', 'offers', ...(alive(raw) ? ['from', 'to', 'versions', 'profiles'] : [])])
    || !version(raw.revision) || !raw.revision || !hex(raw.last) || !Array.isArray(raw.offers)
    || !raw.offers.length || raw.offers.length > 128 || !raw.offers.every(hex)) throw corrupt();
  if (raw.state === 'ended') return raw;
  if (!alive(raw) || raw.from === raw.to || pairPath(accountKey(raw.from), accountKey(raw.to)) !== path
    || !Array.isArray(raw.versions) || raw.versions.length !== 2 || !raw.versions.every(version)
    || !Array.isArray(raw.profiles) || raw.profiles.length !== 2 || !raw.profiles.every(n => version(n) && n > 0)) throw corrupt();
  return raw;
}
export function relationship(row, viewer) {
  return { friendId: friendId(viewer, row.from === viewer ? row.to : row.from), revision: row.revision,
    status: row.state === 'friends' ? 'friends' : row.from === viewer ? 'outgoing' : 'incoming' };
}

// One conditional pair record is authoritative. Both account indexes must
// exist first so erasure can fence even a delayed first publication.
export class CommunityFriendshipStore {
  constructor(store) { this.store = store; this.blocks = new MeetupInvitationBlocks(store); }
  async pending(account) {
    const value = index(await this.store.read(indexPath(accountKey(account))));
    return !!value && !terminal(value);
  }
  async #link(key, peer, add, beforeWrite) {
    const path = indexPath(key);
    await this.store.update(path, raw => {
      const current = index(raw);
      if (current && current.state !== 'active') {
        if (add) throw friendFailure();
        return raw;
      }
      const peers = { ...current?.peers };
      if (add && peers[peer]) return raw;
      if (add && Object.keys(peers).length >= 49) throw friendFailure();
      if (add) peers[peer] = true;
      else delete peers[peer];
      // Even an absent counterpart needs a new generation to defeat a
      // publisher paused after checking its first registration.
      const generation = (current?.generation ?? 0) + 1;
      if (!version(generation)) throw corrupt();
      return { state: 'active', generation, ...(Object.keys(peers).length ? { peers } : {}) };
    }, { beforeWrite });
  }
  async register(viewer, peer) {
    const [a, b] = [accountKey(viewer), accountKey(peer)].sort();
    await this.#link(a, b, true);
    try {
      await this.#link(b, a, true, async () => {
        const first = index(await this.store.read(indexPath(a)));
        if (first?.state !== 'active' || !first.peers?.[b]) throw friendFailure();
      });
    } catch (cause) {
      if (terminal(index(await this.store.read(indexPath(b))))) await this.#link(a, b, false);
      throw cause;
    }
  }
  async retained(viewer, peer) {
    const a = accountKey(viewer), b = accountKey(peer);
    const [left, right] = await Promise.all([a, b].map(async key => index(await this.store.read(indexPath(key)))));
    return left?.state === 'active' && right?.state === 'active' && !!left.peers?.[b] && !!right.peers?.[a];
  }
  async #peerKeys(viewer, track, watchAccess) {
    const path = indexPath(accountKey(viewer));
    this.#watch([viewer, path], track, watchAccess);
    const current = index(await this.store.read(path));
    if (current && current.state !== 'active') throw friendFailure();
    return Object.keys(current?.peers ?? {});
  }
  async indexedPeers(viewer, track) {
    // Only a negative hint. Registration precedes consent and can outlive it.
    // Keep the pending guard but never subscribe a feed to the entire index.
    const keys = new Set(await this.#peerKeys(viewer, track));
    return peer => keys.has(accountKey(peer));
  }
  async rows(viewer, track, watchAccess, selected) {
    const key = accountKey(viewer), rows = [];
    const filter = selected && new Set(selected.map(accountKey));
    for (const peer of await this.#peerKeys(viewer, track, watchAccess)) {
      if (filter && !filter.has(peer)) continue;
      const pair = pairPath(key, peer);
      this.#watch([pair], track, watchAccess);
      const row = decode(await this.store.read(pair), pair);
      if (alive(row)) rows.push(row);
    }
    return rows;
  }
  #watch(keys, track, watchAccess) {
    track?.(watchPendingRead(this.store, keys));
    watchAccess?.(this.store, keys);
  }
  async read(viewer, peer, track, watchAccess) {
    const path = pairPath(accountKey(viewer), accountKey(peer));
    this.#watch([viewer, peer, path], track, watchAccess);
    return decode(await this.store.read(path), path);
  }
  async current(row) {
    if (!alive(row)) return false;
    const [a, b] = await Promise.all([this.blocks.matchingVersion(row.from, row.to), this.blocks.matchingVersion(row.to, row.from)]);
    return row.versions[0] === a && row.versions[1] === b;
  }
  async save(viewer, peer, previous, next, confirm) {
    const a = accountKey(viewer), b = accountKey(peer), path = pairPath(a, b);
    const result = await updateWithInvalidation(this.store, path, () => [path, indexPath(a), indexPath(b)], raw => {
      const current = decode(raw, path);
      if (current?.last === next.last) return raw;
      if (terminal(current) || current?.revision !== previous?.revision) throw friendFailure();
      return decode(next, path);
    }, { beforeWrite: confirm });
    if (decode(result, path)?.last !== next.last) throw friendFailure(503);
  }
  async export(viewer) {
    const guards = [], items = [];
    let changed = false;
    try {
      for (const row of await this.rows(viewer, finish => guards.push(finish))) {
        guards.push(this.blocks.watchBetween(row.from, row.to));
        if (await this.current(row)) items.push(relationship(row, viewer));
      }
    } finally { for (const finish of guards) if (finish()) changed = true; }
    if (changed) throw friendFailure();
    return items;
  }
  async erase(account) {
    const key = accountKey(account), path = indexPath(key);
    const root = index(await updateWithInvalidation(this.store, path, () => [account, path], raw => {
      const current = index(raw);
      return current?.state === 'active' ? { ...current, state: 'closing' } : current ?? closed;
    }));
    for (const peer of Object.keys(root.peers ?? {})) {
      const pair = pairPath(key, peer);
      await updateWithInvalidation(this.store, pair, () => [pair, indexPath(peer)], () => closed);
      await this.#link(peer, key, false);
    }
    if (!terminal(await this.store.update(path, () => closed))) throw corrupt();
    return { erased: true };
  }
}
