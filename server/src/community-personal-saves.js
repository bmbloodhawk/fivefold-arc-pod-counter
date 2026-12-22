import { AccountHistory } from './account-history.js';
import { digest } from './competition-values.js';
import { CommunityFriendshipStore, exact, friendId, hex } from './community-friendship-store.js';
import { nearbyAccountId } from './database-nearby-query.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';
import { personalPostAudience, personalPostAuthor } from './community-personal-posts.js';

const failure = (code = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Saved posts are unavailable.'), { code: 'COMMUNITY_SOCIAL_' + code, status });
const conflict = () => failure('CONFLICT', 409);
const limit = () => failure('LIMIT', 409);
const closed = { state: 'closed' };
const validPost = id => typeof id === 'string' && /^personal_post_[a-f0-9]{64}$/.test(id);
const key = account => digest(['personal-save-owner-v1', account]);
const path = hash => 'account-history/personal-saves-v1/' + hash + '.json';
const ref = (viewer, owner) => viewer === owner ? personalPostAuthor(owner) : friendId(viewer, owner);
const entries = row => Object.entries(row?.saved ?? {});
const dictionary = value => value && typeof value === 'object' && !Array.isArray(value);
function decode(raw) {
  if (raw === null || exact(raw, ['state']) && raw.state === 'closed') return raw;
  if (!exact(raw, ['state', 'generation', ...['saved', 'peers', 'requests'].filter(field => Object.hasOwn(raw ?? {}, field))])
    || !['active', 'closing'].includes(raw.state) || !Number.isSafeInteger(raw.generation) || raw.generation < 1
    || !dictionary(raw.peers ?? {}) || Object.keys(raw.peers ?? {}).length > 49
    || !Object.entries(raw.peers ?? {}).every(([id, value]) => hex(id) && value === true)
    || !dictionary(raw.saved ?? {}) || entries(raw).length > 32
    || !Array.isArray(raw.requests ?? []) || (raw.requests ?? []).length > 512 || !(raw.requests ?? []).every(hex)) throw failure();
  for (const [postId, value] of entries(raw)) {
    if (!validPost(postId) || !exact(value, ['owner', 'proof']) || !nearbyAccountId(value.owner) || !hex(value.proof)) throw failure();
  }
  return raw;
}
function active(raw) {
  const current = decode(raw);
  if (current && current.state !== 'active') throw conflict();
  return current;
}
function record(row, changes) {
  const next = { ...row, ...changes, state: 'active', generation: (row?.generation ?? 0) + 1 };
  for (const field of ['peers', 'saved']) if (!Object.keys(next[field] ?? {}).length) delete next[field];
  return decode(next);
}

function captureSave(input) {
  if (!exact(input, ['action', 'authorRef', 'postId', 'requestId']) || !['save', 'unsave'].includes(input.action)
    || !hex(input.authorRef) || !validPost(input.postId) || typeof input.requestId !== 'string'
    || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)) throw failure('INPUT', 400);
  return structuredClone(input);
}

// A saved reference is never an access grant. The consent proof changes
// after either side unblocks or the pair enters a new friendship.
export class CommunityPersonalSaves {
  constructor(store, history = new AccountHistory({ store })) {
    this.store = store;
    this.history = history;
    this.pairs = new CommunityFriendshipStore(store);
  }
  capture(input) { return captureSave(input); }
  async pending(account) {
    const row = decode(await this.store.read(path(key(account))));
    return !!row && row.state !== 'closed';
  }
  async #read(account, track, watchAccess) {
    const location = path(key(account));
    track?.(watchPendingRead(this.store, [account, location]));
    watchAccess?.(this.store, [account, location]);
    return active(await this.store.read(location));
  }
  async #proof(viewer, owner, postId, track, audience, cache) {
    track(watchPendingRead(this.store, [owner, postId]));
    const mode = audience ?? await personalPostAudience(this.store, owner, postId, cache);
    if (!mode) return null;
    if (viewer === owner) return digest([viewer, postId, mode]);
    if (mode === 'only-me') return null;
    // A batch only spans a single guarded snapshot. Reuse consent for the
    // same owner and audience, never between requests or write checks.
    const scope = owner + ':' + mode;
    if (cache?.has(scope)) return digest([viewer, owner, postId, mode, ...cache.get(scope)]);
    const { blocks } = this.pairs;
    track(blocks.watchBetween(viewer, owner));
    const checks = await Promise.allSettled([blocks.matchingVersion(viewer, owner), blocks.matchingVersion(owner, viewer)]);
    const failed = checks.find(check => check.status === 'rejected');
    if (failed) throw failed.reason;
    const [a, b] = checks.map(check => check.value);
    if (a === null || b === null) return null;
    let revision = 0;
    if (mode === 'friends') {
      const pair = await this.pairs.read(viewer, owner, track);
      if (pair?.state !== 'friends' || !await this.pairs.current(pair) || !await this.pairs.retained(viewer, owner)) return null;
      revision = pair.revision;
    }
    if (!audience && await this.history.isAccountAvailable(owner) !== true) return null;
    cache?.set(scope, [a, b, revision]);
    return digest([viewer, owner, postId, mode, a, b, revision]);
  }
  // Candidate selection only. decorate must independently verify each proof.
  async candidates(viewer, track) {
    return new Map(entries(await this.#read(viewer, track)).map(([id, item]) => [id, item.owner]));
  }
  async decorate(viewer, posts, track, watchAccess) {
    const row = await this.#read(viewer, track, watchAccess), cache = new Map();
    const groups = new Map(), verified = new Set();
    for (const post of posts) {
      const item = row?.saved?.[post.postId];
      if (!item || ref(viewer, item.owner) !== post.authorRef) continue;
      if (!groups.has(item.owner)) groups.set(item.owner, []);
      groups.get(item.owner).push(post);
    }
    // Serialize each owner's posts to reuse guarded consent across matching audiences.
    const owners = [...groups];
    for (let i = 0; i < owners.length; i += 6) {
      const batch = await Promise.allSettled(owners.slice(i, i + 6).map(async ([owner, candidates]) => {
        for (const post of candidates) {
          const proof = await this.#proof(viewer, owner, post.postId, track, post.audience, cache);
          if (proof === row.saved[post.postId].proof) verified.add(post);
        }
      }));
      const failed = batch.find(check => check.status === 'rejected');
      if (failed) throw failed.reason;
    }
    for (const post of posts) if (verified.has(post)) post.saved = true;
  }
  async export(viewer) {
    const guards = [], track = finish => guards.push(finish), rows = [], cache = new Map();
    try {
      for (const [postId, { owner, proof }] of entries(await this.#read(viewer, track))) {
        if (proof === await this.#proof(viewer, owner, postId, track, undefined, cache)) rows.push({ authorRef: ref(viewer, owner), postId });
      }
      return rows;
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw conflict(); }
  }
  // Reciprocal opaque cleanup keys are registered before the first reference
  // so either account can erase it without an active pilot or a global scan.
  async #link(account, peer, confirm) {
    await this.store.update(path(key(account)), raw => {
      const row = active(raw), id = key(peer);
      if (row?.peers?.[id]) return raw;
      if (Object.keys(row?.peers ?? {}).length >= 49) throw limit();
      return record(row, { peers: { ...row?.peers, [id]: true } });
    }, { beforeWrite: confirm });
  }
  async #forget(accountKey, peerKey) {
    const location = path(accountKey);
    const result = await updateWithInvalidation(this.store, location, prior =>
      entries(prior).some(([, item]) => key(item.owner) === peerKey) ? [location] : [], raw => {
      const current = decode(raw);
      if (current && current.state !== 'active') return raw;
      const peers = { ...current?.peers };
      delete peers[peerKey];
      const saved = Object.fromEntries(entries(current).filter(([, item]) => key(item.owner) !== peerKey));
      return record(current, { peers, saved });
    });
    const remaining = decode(result);
    if (!remaining || remaining.state === 'active' && (remaining.peers?.[peerKey]
      || entries(remaining).some(([, item]) => key(item.owner) === peerKey))) throw failure();
  }
  async erase(account) {
    const owner = key(account), location = path(owner);
    const row = decode(await updateWithInvalidation(this.store, location, () => [account, location], raw => {
      const current = decode(raw);
      return current?.state === 'active' ? { ...current, state: 'closing' } : current ?? closed;
    }));
    if (!row || row.state === 'active') throw failure();
    for (const peer of Object.keys(row.peers ?? {})) await this.#forget(peer, owner);
    if (decode(await this.store.update(location, () => closed))?.state !== 'closed') throw failure();
    return { erased: true };
  }
  async save(viewer, input, discovery, confirmViewer, track) {
    const { authorRef, postId, requestId, action } = input, add = action === 'save';
    const owner = [...discovery.manifest.accounts].find(id => ref(viewer, id) === authorRef);
    if (!owner) throw conflict();
    const proof = await this.#proof(viewer, owner, postId, track);
    if (!proof) throw conflict();
    const location = path(key(viewer)), request = digest([action, authorRef, postId, requestId]);
    const confirm = async () => {
      await confirmViewer();
      if (proof !== await this.#proof(viewer, owner, postId, track)) throw conflict();
    };
    if (add && owner !== viewer) {
      await this.#link(viewer, owner, confirm);
      try {
        await this.#link(owner, viewer, async () => {
          if (!(await this.#read(viewer))?.peers?.[key(owner)]) throw conflict();
          await confirm();
        });
      } catch (cause) {
        const peer = decode(await this.store.read(path(key(owner))));
        if (peer && peer.state !== 'active') await this.#forget(key(viewer), key(owner));
        throw cause;
      }
    }
    // Reclaim withdrawn references only at capacity, never on ordinary reads.
    const stale = new Map();
    const previous = await this.#read(viewer);
    if (add && entries(previous).length >= 32 && !previous.saved[postId]) {
      const cache = new Map();
      for (const [id, item] of entries(previous)) {
        if (item.proof !== await this.#proof(viewer, item.owner, id, track, undefined, cache)) stale.set(id, item.proof);
      }
    }
    const next = await updateWithInvalidation(this.store, location, () => [location], raw => {
      const row = active(raw), saved = { ...row?.saved }, requests = row?.requests ?? [];
      if (viewer !== owner && !row?.peers?.[key(owner)]) throw conflict();
      if (requests.at(-1) === request && (add ? saved[postId]?.proof === proof : !saved[postId])) return raw;
      if (requests.includes(request) || !add && saved[postId]?.proof !== proof) throw conflict();
      for (const [id, prior] of stale) if (saved[id]?.proof === prior) delete saved[id];
      if (add) saved[postId] = { owner, proof };
      else delete saved[postId];
      if (Object.keys(saved).length > 32 || requests.length >= (add ? 480 : 512)) throw limit();
      return record(row, { saved, requests: [...requests, request] });
    }, { beforeWrite: async () => {
      if (viewer !== owner && !(await this.#read(owner))?.peers?.[key(viewer)]) throw conflict();
      await confirm();
    } });
    if (active(next)?.requests.at(-1) !== request) throw failure();
    await confirm();
    return { saved: true };
  }
}
