import { hidden, moderateItem, moderationFields } from './community-personal-moderation.js';
import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { nearbyAccountId } from './database-nearby-query.js';
import { exactPodListingShape as exact } from './community-nearby-pod-listings.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

// The synthetic cohort is bounded by Nearby's manifest. One conditional
// record per author also fences erasure against delayed publish retries.
const maxLive = 32, maxRequests = 128, previewLimit = 12;
const topics = new Set(['deck', 'result', 'moment', 'achievement', 'game', 'invitation', 'advice', 'event']);
const shareFields = value => Object.hasOwn(value ?? {}, 'sharedPostId') ? ['sharedPostId'] : [];
const topicFields = value => Object.hasOwn(value ?? {}, 'topic') ? ['topic'] : [];
const validTopic = value => !Object.hasOwn(value ?? {}, 'topic') || topics.has(value.topic);
const audiences = new Set(['friends', 'only-me', 'public']);
const failure = (reason = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Personal posts are unavailable.'), { code: 'COMMUNITY_SOCIAL_' + reason, status });
const invalid = () => failure('INPUT', 400);
const conflict = () => failure('CONFLICT', 409);
const terminal = { state: 'closed' }, reservation = { state: 'reserved' };
const validId = id => typeof id === 'string' && /^personal_post_[a-f0-9]{64}$/.test(id);
const validText = text => typeof text === 'string' && text.length > 0 && text.length <= 500
  && text.trim() === text && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replaceAll('\n', ''));
const order = (a, b) => b.createdAt - a.createdAt || (a.postId < b.postId ? -1 : a.postId > b.postId ? 1 : 0);
const binding = account => digest(['personal-post-author-v1', account]);
export const personalPostAuthor = binding;
function path(account) {
  if (!nearbyAccountId(account)) throw failure();
  return 'account-history/personal-posts-v1/' + binding(account) + '.json';
}
function capture(input) {
  if (!exact(input, ['createRequestId', 'text', ...topicFields(input), ...shareFields(input), ...(Object.hasOwn(input ?? {}, 'audience') ? ['audience'] : [])])) throw invalid();
  const { createRequestId, text, sharedPostId, audience = 'friends' } = input;
  if (typeof createRequestId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(createRequestId)
    || shareFields(input).length && !validId(sharedPostId)
    || typeof text !== 'string' || text.length > 500 || !validText(text.trim()) || !validTopic(input) || !audiences.has(audience)) throw invalid();
  return { createRequestId, text: text.trim(), audience, topic: input.topic, sharedPostId };
}
function decode(raw, account) {
  if (raw === null || isDeepStrictEqual(raw, reservation)) return reservation;
  if (isDeepStrictEqual(raw, terminal)) return terminal;
  if (!exact(raw, ['state', 'owner', 'posts', ...moderationFields(raw, validId, maxRequests)]) || raw.state !== 'active' || raw.owner !== binding(account)
    || !raw.posts || !exact(raw.posts, Object.keys(raw.posts)) || Object.keys(raw.posts).length > maxRequests) throw failure();
  let count = 0;
  for (const [id, post] of Object.entries(raw.posts)) {
    if (!validId(id)) throw failure();
    if (post === false) continue; // A deleted retry token retains no text or audience.
    if (!exact(post, ['text', 'audience', 'createdAt', ...topicFields(post), ...shareFields(post)])
      || shareFields(post).length && (!validId(post.sharedPostId) || post.sharedPostId === id)
      || !validTopic(post) || !validText(post.text) || !audiences.has(post.audience)
      || !Number.isSafeInteger(post.createdAt) || post.createdAt < 0 || post.createdAt > 8_640_000_000_000_000
      || hidden(raw, id) && post.audience !== 'public' || !hidden(raw, id) && ++count > maxLive) throw failure();
  }
  return raw;
}
const owned = row => Object.entries(row.posts ?? {}).filter(([, post]) => post !== false);
const live = row => owned(row).filter(([id]) => !hidden(row, id));
// Source IDs are private storage fields. Only an authorized feed read may
// attach an attribution. Threads, receipts and exports contain the note alone.
const content = ({ text, audience, createdAt, topic }) => ({ text, audience, createdAt, ...(topic ? { topic } : {}) });
const self = (owner, postId, post) => ({ postId, authorRef: binding(owner), author: 'You', mine: true, ...content(post) });
async function load(store, owner) {
  try { return decode(await store.read(path(owner)), owner); }
  catch { throw failure(); }
}
async function change(store, owner, affected, apply, beforeWrite) {
  let expected;
  try {
    const saved = await updateWithInvalidation(store, path(owner), affected, raw => {
      const next = apply(raw);
      expected = structuredClone(decode(next, owner));
      return next;
    }, { beforeWrite });
    if (!expected || saved === null || !isDeepStrictEqual(expected, decode(saved, owner))) throw failure();
    return expected;
  } catch (error) {
    if (error?.code?.startsWith('COMMUNITY_SOCIAL_') || error?.code === 'ACCOUNT_TARGET_CHANGED') throw error;
    throw failure();
  }
}
function finishAll(guards) {
  if (guards.map(finish => finish()).some(Boolean)) throw conflict();
}

// These hooks deliberately do not require an active pilot or membership.
export async function hasPersonalPosts(store, account) {
  const raw = await store.read(path(account));
  return raw !== null && !isDeepStrictEqual(raw, terminal);
}
export async function exportPersonalPosts(store, account, track) {
  const finish = watchPendingRead(store, [account, path(account)]);
  if (track) track(finish);
  try {
    const row = await load(store, account);
    return { posts: owned(row).map(([id, post]) => self(account, id, post)).sort(order) };
  } finally { if (!track && finish()) throw conflict(); }
}
export async function erasePersonalPosts(store, account) {
  await change(store, account, () => [account, path(account)], raw => isDeepStrictEqual(raw, terminal) ? raw : terminal);
  return { erased: true };
}

export async function personalPostSource(store, owner, postId, cache) {
  if (!validId(postId)) return undefined;
  const location = path(owner);
  const row = cache?.get(location) ?? await load(store, owner);
  cache?.set(location, row);
  const post = row.posts?.[postId];
  return post && !hidden(row, postId) ? content(post) : undefined;
}
export async function personalPostAudience(store, owner, postId, cache) {
  return (await personalPostSource(store, owner, postId, cache))?.audience;
}
export async function isPublicPersonalPost(store, owner, postId) {
  return await personalPostAudience(store, owner, postId) === 'public';
}

export function moderatePersonalPost(store, { authorId, postId }, reportId, mode, confirm) {
  return moderateItem(store, { path: path(authorId), decode: raw => decode(raw, authorId), id: postId,
    exists: row => row.posts?.[postId]?.audience === 'public', keys: [path(authorId), postId] }, reportId, mode, confirm);
}

function feedQuery(input) {
  if (exact(input, [])) return {};
  if (exact(input, ['limit']) && input.limit === previewLimit) return { limit: previewLimit };
  const paged = input?.limit === maxLive;
  const filtered = Object.hasOwn(input ?? {}, 'filter');
  const targeted = Object.hasOwn(input ?? {}, 'authorRef');
  const cursor = Object.hasOwn(input ?? {}, 'before');
  if (!exact(input, [...(paged ? ['limit'] : []), ...(filtered ? ['filter'] : []),
    ...(targeted ? ['authorRef'] : []), ...(cursor && paged ? ['before'] : [])])) throw invalid();
  const { filter, authorRef, before } = input;
  if (filtered && !['Friends', 'Following', 'Games', 'Events', ...(!paged ? ['Mine', 'Saved'] : [])].includes(filter)
    || targeted && (!filtered || !['Friends', 'Following'].includes(filter)
      || typeof authorRef !== 'string' || !/^[a-f0-9]{64}$/.test(authorRef))) throw invalid();
  if (cursor && (!exact(before, ['createdAt', 'postId']) || !validId(before.postId)
    || !Number.isSafeInteger(before.createdAt) || before.createdAt < 0 || before.createdAt > 8_640_000_000_000_000)) throw invalid();
  return { ...(paged ? { limit: maxLive } : {}), ...(filtered ? { filter } : {}), ...(targeted ? { authorRef } : {}),
    ...(cursor ? { before: { createdAt: before.createdAt, postId: before.postId } } : {}) };
}

function matchesFilter(row, filter, owner, saved) {
  switch (filter) {
    case 'Friends': return row.friend === true;
    case 'Following': return row.audience === 'public' && row.following === true;
    case 'Saved': return saved.get(row.postId) === owner;
    case 'Mine': return row.mine;
    case 'Games': return ['game', 'invitation', 'result'].includes(row.topic);
    case 'Events': return row.topic === 'event';
    default: return !filter;
  }
}

// Server-only references for one open snapshot. The feed can contain its
// 32 newest rows plus 32 saved rows. An attributed original may be off-page.
function feedScope(contributors, accounts) {
  if (contributors === undefined) return null;
  if (!Array.isArray(contributors) || contributors.length > maxLive + 32) throw conflict();
  const displayed = new Map(), owners = new Map(), authors = new Set();
  function include(id, owner) {
    if (!validId(id) || !accounts.has(owner) || owners.has(id) && owners.get(id) !== owner) throw conflict();
    owners.set(id, owner);
  }
  for (const ref of contributors) {
    const linked = Object.hasOwn(ref ?? {}, 'sourceId');
    if (!exact(ref, ['owner', 'postId', ...(linked ? ['sourceOwner', 'sourceId'] : [])]) || displayed.has(ref.postId)) throw conflict();
    include(ref.postId, ref.owner);
    displayed.set(ref.postId, ref);
    authors.add(ref.owner);
    if (linked) include(ref.sourceId, ref.sourceOwner);
  }
  return { displayed, owners, authors };
}

export class CommunityPersonalPosts {
  constructor({ discovery, friends, follows, saves, now = Date.now }) {
    this.discovery = discovery;
    this.store = discovery.history.store;
    this.friends = friends;
    this.follows = follows;
    this.saves = saves;
    this.now = now;
  }

  async #run(subject, target, operation) {
    const guards = [];
    const { manifest, authority } = this.discovery;
    if (!manifest.subjects.has(subject)) throw failure('FORBIDDEN', 403);
    try {
      return await authority.run(subject, target, {}, account => {
        if (manifest.subjects.get(subject) !== account) throw conflict();
        guards.push(watchPendingRead(this.store, [account]));
        return operation(account, finish => guards.push(finish));
      });
    } finally { finishAll(guards); }
  }

  // The client supplies only an opaque post ID. Resolve it once in the
  // bounded pilot, then recheck the exact owner on conditional write retries.
  async #shareSource(viewer, id, track) {
    const { manifest, history, blocks } = this.discovery;
    track(watchPendingRead(this.store, [id]));
    for (const owner of manifest.accounts) {
      const row = await load(this.store, owner);
      if (!row.posts?.[id]) continue;
      track(watchPendingRead(this.store, [owner]));
      if (owner !== viewer) track(blocks.watchBetween(viewer, owner));
      const check = async current => {
        const source = current.posts?.[id];
        if (source?.audience !== 'public' || source.sharedPostId || hidden(current, id)
          || await history.isAccountAvailable(owner) !== true || await blocks.between(viewer, owner)) throw conflict();
      };
      await check(row);
      return async () => check(await load(this.store, owner));
    }
    throw conflict();
  }

  async publish(subject, target, input) {
    const { createRequestId, text, audience, topic, sharedPostId } = capture(input);
    return this.#run(subject, target, async (owner, track) => {
      const id = 'personal_post_' + digest(['personal-post-v1', owner, createRequestId]);
      const confirmSource = sharedPostId && await this.#shareSource(owner, sharedPostId, track);
      const createdAt = this.now();
      track(watchPendingRead(this.store, [id]));
      // Register the storage key without content before the first write.
      // Deletion either sees this reservation and closes it, or the account
      // was already closed and the final authority check rejects the PUT.
      await change(this.store, owner, () => [], raw => raw ?? reservation);
      const saved = await change(this.store, owner, () => [], raw => {
        if (raw === null) throw conflict();
        const current = decode(raw, owner);
        if (current.state === 'closed') throw conflict();
        const row = current === reservation ? { state: 'active', owner: binding(owner), posts: {} } : current;
        const prior = row.posts[id];
        if (prior !== undefined) {
          if (!prior || hidden(row, id) || prior.text !== text || prior.audience !== audience || prior.topic !== topic
            || prior.sharedPostId !== sharedPostId) throw conflict();
          return raw;
        }
        if (Object.keys(row.posts).length >= maxRequests || live(row).length >= maxLive) throw failure('LIMIT', 409);
        const post = { text, audience, createdAt, ...(topic ? { topic } : {}), ...(sharedPostId ? { sharedPostId } : {}) };
        return { ...row, posts: { ...row.posts, [id]: post } };
      }, async () => {
        await this.discovery.authority.confirm(subject, owner);
        await confirmSource?.();
      });
      return { post: self(owner, id, saved.posts[id]) };
    });
  }

  async ['make-private'](subject, target, input) {
    if (!exact(input, ['postId']) || !validId(input.postId)) throw invalid();
    const { postId } = input;
    return this.#run(subject, target, async owner => {
      // Separate from publish IDs so a client-supplied createRequestId cannot
      // claim the replacement. Both tombstones survive delayed retries.
      const replacement = 'personal_post_' + digest(['private-replacement-v1', owner, postId]);
      await change(this.store, owner, () => [path(owner), postId], raw => {
        const row = decode(raw, owner), original = row.posts?.[postId];
        if (hidden(row, postId)) throw conflict();
        const prior = row.posts?.[replacement];
        if (original === false && (prior === false || prior?.audience === 'only-me')) return raw;
        if (!original || original.audience === 'only-me' || prior !== undefined) throw conflict();
        if (Object.keys(row.posts).length >= maxRequests) throw failure('LIMIT', 409);
        // Retain only the owner's note and its existing reference. Whether
        // the referenced original is still readable is resolved on feed read.
        return { ...row, posts: { ...row.posts, [postId]: false, [replacement]: { ...original, audience: 'only-me' } } };
      }, () => this.discovery.authority.confirm(subject, owner));
      return { saved: true };
    });
  }

  async remove(subject, target, input) {
    if (!exact(input, ['postId']) || !validId(input.postId)) throw invalid();
    const { postId } = input;
    return this.#run(subject, target, async owner => {
      await change(this.store, owner, () => [path(owner), postId], raw => {
        const row = decode(raw, owner);
        if (!row.posts || !Object.hasOwn(row.posts, postId)) throw conflict();
        if (row.posts[postId] === false) return raw;
        return { ...row, posts: { ...row.posts, [postId]: false } };
      });
      return { removed: true };
    });
  }

  async save(subject, target, input) {
    if (!this.saves) throw conflict();
    const fixed = this.saves.capture(input);
    return this.#run(subject, target, (viewer, track) =>
      this.saves.save(viewer, fixed, this.discovery, () => this.discovery.authority.confirm(subject, viewer), track));
  }

  async read(subject, target, input, watchAccess, options) {
    const query = feedQuery(input);
    return this.#run(subject, target, (viewer, track) =>
      this.#page(viewer, track, watchAccess, true, query, options));
  }

  async feed(viewer, track, watchAccess, includeSaved = false, options) {
    return (await this.#page(viewer, track, watchAccess, includeSaved, {}, options)).posts;
  }

  async #page(viewer, track, watchAccess, includeSaved, { limit, before, filter, authorRef: requested },
    { captureContributors, contributors, hasMore } = {}) {
    const { manifest, blocks, history } = this.discovery;
    if (!manifest.accounts.has(viewer) || typeof track !== 'function') throw failure('FORBIDDEN', 403);
    const scope = feedScope(contributors, manifest.accounts);
    const accounts = scope ? new Set(scope.owners.values()) : manifest.accounts;
    const peers = [...accounts].filter(owner => owner !== viewer);
    const peer = requested && peers.find(owner => this.friends.friendId(viewer, owner) === requested);
    if (requested && !peer) throw conflict();
    const selected = (owner, id) => !scope || scope.owners.get(id) === owner;
    track(watchPendingRead(this.store, [viewer, ...peers, path(viewer), ...peers.map(path)]));
    watchAccess?.(this.store, [viewer]);
    const focus = filter === 'Mine' ? viewer : peer;
    const checkBlocks = async owners => {
      for (const owner of owners) track(blocks.watchBetween(viewer, owner));
      return new Set(await blocks.blockedAmong(viewer, owners));
    };
    // An index entry is a hint only. Positive matches still pass all the
    // visibility and relationship checks below, including on scoped rechecks.
    const saved = filter === 'Saved' ? await this.saves?.candidates(viewer, track) : undefined;
    if (filter === 'Saved' && !saved) throw conflict();
    const indexed = !scope && !focus && filter === 'Friends' ? await this.friends.feedCandidates?.(viewer, track) : undefined;
    let primary = focus ? new Set([focus]) : undefined;
    if (indexed) primary = new Set(peers.filter(indexed));
    if (saved && !scope) primary = new Set(saved.values());
    const following = await this.follows?.selected(viewer, track, watchAccess, primary ?? scope?.authors);
    if (!scope && !primary && filter === 'Following') {
      primary = new Set(peers.filter(owner => following?.has(this.friends.friendId(viewer, owner))));
    }
    const initial = primary ? peers.filter(owner => primary.has(owner)) : peers;
    const blocked = await checkBlocks(initial);
    if (peer && (blocked.has(peer) || filter === 'Following' && !following?.has(requested))) throw conflict();
    const own = await load(this.store, viewer);
    if (own.state === 'closed') throw conflict();
    const rows = [], originals = new Map(), shares = new Map();
    const authors = captureContributors && new Map();
    const add = (owner, post, row) => {
      // The boundary is a position, never a permission or a source lookup.
      // Keep off-page public originals available for authorized attribution.
      if ((!scope || scope.displayed.has(row.postId)) && (!focus || focus === owner)
        && (!before || order(row, before) > 0) && matchesFilter(row, filter, owner, saved)) rows.push(row);
      authors?.set(row.postId, owner);
      if (post.sharedPostId) shares.set(row.postId, { owner, sourceId: post.sharedPostId });
      else if (post.audience === 'public') originals.set(row.postId, { owner, row });
    };
    for (const [id, post] of live(own)) if (selected(viewer, id)) add(viewer, post, self(viewer, id, post));
    const aliasFor = manifest.accounts.size > 2 && this.friends.feedAliases
      ? this.friends.feedAliases(viewer, track, watchAccess, indexed)
      : peer => this.friends.friendAlias(viewer, peer, track, watchAccess);
    const candidatesFor = async (owner, sources) => live(await load(this.store, owner)).filter(([id, post]) =>
      selected(owner, id) && post.audience !== 'only-me' && (!sources || sources.has(id) && post.audience === 'public'));
    const collect = async (owner, candidates) => {
      if (!candidates.length && peer !== owner) return;
      const alias = await aliasFor(owner);
      const friend = typeof alias === 'string' && alias.length > 0;
      if (peer === owner && filter === 'Friends' && !friend) throw conflict();
      const visible = candidates.filter(([, post]) => friend || post.audience === 'public');
      if (!visible.length && peer !== owner) return;
      if (await history.isAccountAvailable(owner) !== true) {
        if (peer === owner) throw conflict();
        return;
      }
      const authorRef = this.friends.friendId(viewer, owner);
      const author = friend ? alias : 'Player ' + authorRef.slice(0, 8);
      watchAccess?.(this.store, [owner, digest(viewer + ':' + owner), digest(owner + ':' + viewer)]);
      for (const [postId, post] of visible) {
        add(owner, post, { postId, authorRef, author, mine: false, ...(friend ? { friend: true } : {}),
          ...(post.audience === 'public' && following?.has(authorRef) ? { following: true } : {}), ...content(post) });
      }
    };
    // Keep guards alive until all work in a failed batch has finished.
    async function batches(items, visit, done, size = 6) {
      for (let i = 0; i < items.length; i += size) {
        const batch = await Promise.allSettled(items.slice(i, i + size).map(visit));
        const failed = batch.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        if (done?.()) break;
      }
    }
    const collectBatch = (owners, denied, sources) => batches(owners.filter(owner => !denied.has(owner)),
      async owner => collect(owner, await candidatesFor(owner, sources)),
      sources && (() => [...sources].every(id => originals.has(id))));
    if (limit && !scope && !peer) {
      // Inspect only unblocked timelines. Each newest candidate is an upper
      // bound, even when friendship checks later rule out a private post.
      // This scan issues one timeline read per owner. Keep the eligibility
      // checks and scoped rechecks at six since they fan out to other reads.
      const pending = [], deferred = [];
      await batches(initial.filter(owner => !blocked.has(owner)), async owner => {
        const candidates = await candidatesFor(owner);
        if (!candidates.length) return;
        const newest = candidates.filter(([, post]) => {
          if (filter === 'Following') return post.audience === 'public';
          return filter !== 'Games' && filter !== 'Events' || matchesFilter(post, filter);
        }).map(([postId, post]) => ({ postId, createdAt: post.createdAt }))
          .filter(row => !before || order(row, before) > 0).sort(order)[0];
        if (newest) pending.push({ owner, candidates, newest });
        else deferred.push({ owner, candidates });
      }, undefined, 12);
      pending.sort((a, b) => order(a.newest, b.newest));
      let visited = 0;
      await batches(pending, ({ owner, candidates }) => {
        visited++;
        return collect(owner, candidates);
      }, () => {
        if (rows.length <= limit || visited === pending.length) return false;
        // Only authorized rows can prove that another item exists.
        rows.sort(order);
        return order(pending[visited].newest, rows[limit]) > 0;
      });
      // An off-page author may still supply a visible share's attribution.
      // Resolve only those exact public originals with the same checks.
      if (visited < pending.length || deferred.length) {
        // The final batch can bypass the early-stop sort. Resolve sources
        // for the newest visible shares, independent of collection order.
        rows.sort(order);
        const sources = new Set(rows.slice(0, limit).map(row => shares.get(row.postId)?.sourceId)
          .filter(id => id && !originals.has(id)));
        if (sources.size) await batches(pending.slice(visited).concat(deferred), ({ owner, candidates }) => {
          const matching = candidates.filter(([id, post]) => sources.has(id) && post.audience === 'public');
          if (matching.length) return collect(owner, matching);
        });
      }
    } else await collectBatch(initial, blocked);
    // Reauthorize the exact rendered page, including every originally saved
    // row. New posts and new saves wait for the viewer's next explicit read.
    rows.sort(order);
    const page = limit ? rows.slice(0, limit) : filter ? rows.slice(0, maxLive) : rows;
    if (includeSaved) await this.saves?.decorate(viewer, page, track, watchAccess);
    const posts = saved ? page.filter(post => post.saved === true)
      : scope || limit || filter ? page : page.filter((post, index) => index < maxLive || post.saved);
    // Only an unresolved public attribution on a displayed row can expand
    // the search beyond selected authors. Rechecks never leave their scope.
    if (primary) {
      const sources = new Set(posts.map(row => shares.get(row.postId)?.sourceId).filter(id => id && !originals.has(id)));
      if (sources.size) {
        const remaining = peers.filter(owner => !primary.has(owner));
        if (remaining.length) await collectBatch(remaining, await checkBlocks(remaining), sources);
      }
    }
    // Include eligible originals outside the displayed page without a second
    // content scan. A third-party viewer also needs the source/sharer pair.
    const visibleIds = new Set(posts.map(post => post.postId));
    const pairs = [], links = [];
    for (const post of posts) {
      const share = shares.get(post.postId);
      if (!share) continue;
      post.sharedFrom = null;
      // A null original stays unavailable until refresh, even if another
      // displayed share of that same original was previously authorized.
      if (scope && scope.displayed.get(post.postId).sourceId !== share.sourceId) continue;
      const source = originals.get(share.sourceId);
      if (!source) continue;
      const a = share.owner, b = source.owner;
      let index;
      if (a !== b && a !== viewer && b !== viewer) {
        track(blocks.watchBetween(a, b));
        index = pairs.push([a, b]) - 1;
      }
      links.push({ post, source: source.row, index });
    }
    const denied = pairs.length ? await blocks.blockedPairs(pairs) : [];
    for (const { post, source, index } of links) {
      if (index !== undefined) {
        if (denied[index] !== false) continue;
        const [a, b] = pairs[index];
        watchAccess?.(this.store, [digest(a + ':' + b), digest(b + ':' + a)]);
      }
      const { postId, authorRef, author } = source;
      visibleIds.add(postId);
      post.sharedFrom = { postId, authorRef, author };
    }
    if (visibleIds.size) watchAccess?.(this.store, [...visibleIds]);
    if (captureContributors) captureContributors(Object.freeze(posts.map(({ postId, sharedFrom }) => Object.freeze({
      owner: authors.get(postId), postId,
      ...(sharedFrom ? { sourceOwner: authors.get(sharedFrom.postId), sourceId: sharedFrom.postId } : {}),
    }))));
    if (!limit) return { posts };
    // A recheck observes only the original page. Its continuation hint belongs
    // to that snapshot, so do not scan undisplayed authors to recalculate it.
    if (scope && typeof hasMore !== 'boolean') throw conflict();
    return { posts, hasMore: scope ? hasMore : rows.length > limit };
  }
}
