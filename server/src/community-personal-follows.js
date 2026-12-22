import { digest } from './competition-values.js';
import { nearbyAccountId } from './database-nearby-query.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { exact, hex, friendId } from './community-friendship-store.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';
import { isPublicPersonalPost } from './community-personal-posts.js';

const failure = (code = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Personal follows are unavailable.'), { code: 'COMMUNITY_SOCIAL_' + code, status });
const conflict = () => failure('CONFLICT', 409);
const invalid = () => failure('INPUT', 400);
const limit = () => failure('LIMIT', 409);
const terminal = { state: 'closed' };
const key = account => {
  if (!nearbyAccountId(account)) throw failure();
  return digest(['personal-follow-owner-v1', account]);
};
const path = id => 'account-history/personal-follows-v1/' + id + '.json';
const version = value => Number.isSafeInteger(value) && value >= 0;
const dictionary = value => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length <= 49 && Object.keys(value).every(hex);

function decode(raw) {
  if (raw === null || exact(raw, ['state']) && raw.state === 'closed') return raw;
  if (!exact(raw, ['state', 'generation', ...(raw?.peers ? ['peers'] : []), ...(raw?.outgoing ? ['outgoing'] : [])])
    || !['active', 'closing'].includes(raw.state) || !version(raw.generation) || raw.generation < 1
    || !dictionary(raw.peers ?? {}) || !Object.values(raw.peers ?? {}).every(hex) || !dictionary(raw.outgoing ?? {})) throw failure();
  const registered = new Set(Object.values(raw.peers ?? {}));
  for (const [ref, entry] of Object.entries(raw.outgoing ?? {})) {
    if (!registered.has(ref) || !exact(entry, ['history', ...(entry?.owner ? ['owner', 'epochs'] : [])])
      || !Array.isArray(entry.history) || !entry.history.length || entry.history.length > 128 || !entry.history.every(hex)
      || entry.owner && (!nearbyAccountId(entry.owner) || raw.peers[key(entry.owner)] !== ref
        || !Array.isArray(entry.epochs) || entry.epochs.length !== 2 || !entry.epochs.every(version))) throw failure();
  }
  return raw;
}
function record(raw, peers, outgoing) {
  return decode({ state: 'active', generation: (raw?.generation ?? 0) + 1,
    ...(Object.keys(peers).length ? { peers } : {}), ...(Object.keys(outgoing).length ? { outgoing } : {}) });
}
function assertActive(raw) {
  if (raw && raw.state !== 'active') throw conflict();
}
async function observed(operation) {
  const guards = [];
  let result, changed = false;
  try { result = await operation(finish => guards.push(finish)); }
  finally { for (const finish of guards) if (finish()) changed = true; }
  if (changed) throw conflict();
  return result;
}

// Only outbound choices are projected. Opaque reciprocal registrations let
// either account erase all traces without relying on the current pilot roster.
export class CommunityPersonalFollowStore {
  constructor(store) { this.store = store; this.blocks = new MeetupInvitationBlocks(store); }
  async pending(account) {
    const row = decode(await this.store.read(path(key(account))));
    return !!row && row.state !== 'closed';
  }
  async read(account, track, watchAccess) {
    const location = path(key(account));
    track?.(watchPendingRead(this.store, [account, location]));
    watchAccess?.(this.store, [account, location]);
    const row = decode(await this.store.read(location));
    assertActive(row);
    return row;
  }
  async epochs(viewer, owner) {
    const checks = await Promise.allSettled([this.blocks.matchingVersion(viewer, owner), this.blocks.matchingVersion(owner, viewer)]);
    const failed = checks.find(check => check.status === 'rejected');
    if (failed) throw failed.reason;
    const pair = checks.map(check => check.value);
    return pair.includes(null) ? null : pair;
  }
  async current(viewer, ref, entry, track, watchAccess) {
    if (!entry?.owner) return false;
    const owner = entry.owner;
    if (owner === viewer || friendId(viewer, owner) !== ref) throw failure();
    track(watchPendingRead(this.store, [owner]));
    track(this.blocks.watchBetween(viewer, owner));
    watchAccess?.(this.store, [owner, digest(viewer + ':' + owner), digest(owner + ':' + viewer)]);
    const pair = await this.epochs(viewer, owner);
    return !!pair && pair.every((value, i) => value === entry.epochs[i]);
  }
  async export(account) {
    return observed(async track => {
      const row = await this.read(account, track);
      const rows = [];
      for (const [authorRef, entry] of Object.entries(row?.outgoing ?? {})) {
        if (await this.current(account, authorRef, entry, track)) rows.push({ authorRef });
      }
      return rows;
    });
  }

  async #register(viewer, owner, beforeWrite) {
    const peer = key(owner), ref = friendId(viewer, owner);
    await this.store.update(path(key(viewer)), raw => {
      const row = decode(raw);
      assertActive(row);
      if (row?.peers?.[peer] === ref) return raw;
      if (Object.keys(row?.peers ?? {}).length >= 49) throw limit();
      return record(row, { ...row?.peers, [peer]: ref }, row?.outgoing ?? {});
    }, { beforeWrite });
  }
  async #forget(accountKey, peerKey) {
    const location = path(accountKey);
    const result = await updateWithInvalidation(this.store, location, before =>
      before?.outgoing?.[before.peers?.[peerKey]] ? [location] : [], raw => {
      const row = decode(raw);
      if (row && row.state !== 'active') return raw;
      const peers = { ...row?.peers }, outgoing = { ...row?.outgoing };
      delete outgoing[peers[peerKey]];
      delete peers[peerKey];
      // Even an absent registration must fence a delayed first CAS.
      return record(row, peers, outgoing);
    });
    const saved = decode(result);
    if (!saved || saved.state === 'active' && saved.peers?.[peerKey]) throw failure();
  }
  async register(viewer, owner, confirm) {
    await this.#register(viewer, owner, confirm);
    try {
      await this.#register(owner, viewer, async () => {
        const row = await this.read(viewer);
        if (row?.peers?.[key(owner)] !== friendId(viewer, owner)) throw conflict();
        await confirm();
      });
    } catch (cause) {
      const row = decode(await this.store.read(path(key(owner))));
      if (row && row.state !== 'active') await this.#forget(key(viewer), key(owner));
      throw cause;
    }
  }
  async save(viewer, owner, input, epochs, confirm) {
    const location = path(key(viewer)), { authorRef, action, postId, requestId } = input;
    const request = digest([action, authorRef, postId ?? null, requestId]);
    const following = action === 'follow';
    const result = await updateWithInvalidation(this.store, location, () => [location], raw => {
      const row = decode(raw);
      assertActive(row);
      if (row?.peers?.[key(owner)] !== authorRef) throw conflict();
      const old = row.outgoing?.[authorRef], history = old?.history ?? [];
      if (history.at(-1) === request) {
        if (following && !epochs.every((v, i) => v === old.epochs?.[i])) throw conflict();
        return raw;
      }
      if (history.includes(request) || (following ? old?.owner && epochs.every((v, i) => v === old.epochs[i]) : !old?.owner)) throw conflict();
      if (history.length >= (following ? 127 : 128)) throw limit();
      const entry = { history: [...history, request], ...(following ? { owner, epochs } : {}) };
      return record(row, row.peers, { ...row.outgoing, [authorRef]: entry });
    }, { beforeWrite: async () => {
      const reverse = await this.read(owner);
      if (reverse?.peers?.[key(viewer)] !== friendId(owner, viewer)) throw conflict();
      await confirm();
    } });
    if (decode(result)?.outgoing?.[authorRef]?.history.at(-1) !== request) throw failure();
  }
  async erase(account) {
    const owner = key(account), location = path(owner);
    const row = decode(await updateWithInvalidation(this.store, location, () => [account, location], raw => {
      const current = decode(raw);
      return current?.state === 'active' ? { ...current, state: 'closing' } : current ?? terminal;
    }));
    for (const peer of Object.keys(row.peers ?? {})) await this.#forget(peer, owner);
    if (decode(await this.store.update(location, () => terminal))?.state !== 'closed') throw failure();
    return { erased: true };
  }
}

export class CommunityPersonalFollows {
  constructor({ discovery, friends }) {
    this.discovery = discovery;
    this.friends = friends;
    this.repository = new CommunityPersonalFollowStore(discovery.history.store);
  }
  async #run(subject, target, operation) {
    const { authority, history, manifest } = this.discovery;
    if (!manifest.subjects.has(subject)) throw failure('FORBIDDEN', 403);
    return observed(track => authority.run(subject, target, {}, viewer => {
      if (manifest.subjects.get(subject) !== viewer) throw conflict();
      track(watchPendingRead(history.store, [viewer]));
      return operation(viewer, track);
    }));
  }
  async selected(viewer, track, watchAccess, ownerSet) {
    const row = await this.repository.read(viewer, track, watchAccess);
    const result = new Set();
    const candidates = Object.entries(row?.outgoing ?? {}).filter(([, { owner }]) =>
      (!ownerSet || ownerSet.has(owner)) && this.discovery.manifest.accounts.has(owner));
    // Finish every started guard before the caller can release its snapshot.
    for (let i = 0; i < candidates.length; i += 6) {
      const batch = await Promise.allSettled(candidates.slice(i, i + 6).map(async ([ref, entry]) =>
        await this.repository.current(viewer, ref, entry, track, watchAccess) ? ref : null));
      for (const check of batch) {
        if (check.status === 'rejected') throw check.reason;
        if (check.value) result.add(check.value);
      }
    }
    return result;
  }
  async following(subject, target, input, subscribe, { captureContributors, contributors } = {}) {
    const watchAccess = contributors === undefined ? subscribe : undefined;
    if (!exact(input, [])) throw invalid();
    return this.#run(subject, target, async (viewer, track) => {
      const { accounts } = this.discovery.manifest;
      if (!accounts.has(viewer) || contributors !== undefined && (!Array.isArray(contributors)
        || contributors.length >= accounts.size || new Set(contributors).size !== contributors.length
        || contributors.some(owner => owner === viewer || !accounts.has(owner)))) throw conflict();
      const owners = contributors && new Set(contributors);
      const selected = await this.selected(viewer, track, watchAccess, owners), following = [], visible = [];
      for (const owner of accounts) {
        if (owners && !owners.has(owner)) continue;
        const authorRef = friendId(viewer, owner);
        if (!selected.has(authorRef) || await this.discovery.history.isAccountAvailable(owner) !== true) continue;
        const alias = await this.friends.friendAlias(viewer, owner, track, watchAccess);
        following.push({ authorRef, author: alias ?? 'Player ' + authorRef.slice(0, 8) });
        visible.push(owner);
      }
      captureContributors?.(Object.freeze(visible));
      return { following };
    });
  }
  async follow(subject, target, input) {
    const add = input?.action === 'follow';
    if (!exact(input, ['action', 'authorRef', 'requestId', ...(add ? ['postId'] : [])])
      || !add && input.action !== 'unfollow' || !hex(input.authorRef)
      || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)
      || add && (typeof input.postId !== 'string' || !/^personal_post_[a-f0-9]{64}$/.test(input.postId))) throw invalid();
    const fixed = structuredClone(input);
    return this.#run(subject, target, async (viewer, track) => {
      const { history, blocks, authority, manifest } = this.discovery;
      const owner = [...manifest.accounts].find(id => id !== viewer && friendId(viewer, id) === fixed.authorRef);
      if (!owner) throw conflict();
      track(watchPendingRead(history.store, [owner, ...(add ? [fixed.postId] : [])]));
      track(blocks.watchBetween(viewer, owner));
      const epochs = await this.repository.epochs(viewer, owner);
      if (!epochs) throw conflict();
      const confirm = async () => {
        await authority.confirm(subject, viewer);
        if (await history.isAccountAvailable(owner) !== true || add && !await isPublicPersonalPost(history.store, owner, fixed.postId)) throw conflict();
        const current = await this.repository.epochs(viewer, owner);
        if (!current || !epochs.every((v, i) => v === current[i])) throw conflict();
      };
      if (add) {
        await confirm();
        await this.repository.register(viewer, owner, confirm);
      }
      await this.repository.save(viewer, owner, fixed, epochs, confirm);
      await confirm();
      return { saved: true };
    });
  }
}
