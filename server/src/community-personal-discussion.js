import { hidden, moderateItem, moderationFields } from './community-personal-moderation.js';
import { PersonalMentionStore } from './community-personal-mentions.js';
import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { CommunityFriendshipStore, exact, friendId, hex } from './community-friendship-store.js';
import { personalPostAuthor, personalPostSource } from './community-personal-posts.js';
import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

const failure = (suffix = 'UNAVAILABLE', status = 503) =>
  Object.assign(new Error('Discussion unavailable.'), { code: 'COMMUNITY_SOCIAL_' + suffix, status });
const conflict = () => failure('CONFLICT', 409);
const invalid = () => failure('INPUT', 400);
const limit = () => failure('LIMIT', 409);
const closed = { state: 'closed' }, reserved = { state: 'reserved' };
const binding = account => digest(['personal-discussion-v1', account]);
const path = account => 'account-history/personal-discussion-v1/' + binding(account) + '.json';
const threadKey = postId => 'personal-thread/' + postId;
const validId = id => typeof id === 'string' && /^personal_post_[a-f0-9]{64}$/.test(id);
const validText = text => typeof text === 'string' && text.length > 0 && text.length <= 500
  && text.trim() === text && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replaceAll('\n', ''));
const ref = (viewer, actor) => viewer === actor ? personalPostAuthor(actor) : friendId(viewer, actor);
const author = (viewer, actor) => viewer === actor ? 'You' : 'Player ' + ref(viewer, actor).slice(0, 8);
const mentionProof = (owner, actor, id, proof, friendship, revision) =>
  digest(['personal-mention-v1', owner, actor, id, proof, friendship, revision]);
const nestedMention = (consent, parent, parentId, proof) =>
  digest(['personal-mention-parent-v1', consent, parent, parentId, proof]);
const commentMention = (recipient, owner, id, parentId, parentProof, friendship, revision) =>
  digest(['personal-comment-mention-v1', recipient, owner, id, parentId, parentProof, friendship, revision]);
const ownerProof = (owner, postId, mode) => digest([owner, postId, mode]);
const branchProof = (actor, parent, postId, parentId, epochs) =>
  epochs && digest([actor, parent, postId, parentId, epochs]);
const contributionProof = (actor, owner, postId, mode, epochs, revision) =>
  digest([actor, owner, postId, mode, epochs, revision]);
const ordered = (a, b) => a.createdAt - b.createdAt || (a.replyId < b.replyId ? -1 : a.replyId > b.replyId ? 1 : 0);
const items = value => Object.entries(value ?? {});
const map = value => value && exact(value, Object.keys(value));

// Existing like rows have no subtype. Store just the optional themed choice.
const themes = ['gg', 'combo', 'mana'];
function capture(input, write) {
  const fields = ['authorRef', 'postId'];
  if (!hex(input?.authorRef) || !validId(input?.postId)) throw invalid();
  if (write) {
    const { requestId, action } = input;
    if (!['reply', 'remove', 'like', 'unlike', 'react'].includes(action)
      || typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(requestId)) throw invalid();
    fields.push('requestId', 'action');
    if (action === 'react') {
      if (input.reaction !== 'like' && !themes.includes(input.reaction)) throw invalid();
      fields.push('reaction');
    }
    if (action === 'remove') {
      if (!hex(input.replyId)) throw invalid();
      fields.push('replyId');
    }
    if (action === 'reply') {
      fields.push('text');
      if (!validText(input.text)) throw invalid();
      if (Object.hasOwn(input, 'mentionAuthor')) {
        if (input.mentionAuthor !== true) throw invalid();
        fields.push('mentionAuthor');
      }
      if (Object.hasOwn(input, 'mentionParent')) {
        if (input.mentionParent !== true || input.mentionAuthor || !Object.hasOwn(input, 'parentId')) throw invalid();
        fields.push('mentionParent');
      }
      if (Object.hasOwn(input, 'parentId')) {
        if (!hex(input.parentId)) throw invalid();
        fields.push('parentId');
      }
    }
  }
  if (!exact(input, fields)) throw invalid();
  return Object.fromEntries(fields.map(field => [field, input[field]]));
}

const visibleReplies = (row, entry) => items(entry?.replies).filter(([id]) => !hidden(row, id));

function decode(raw, actor) {
  if (raw === null || isDeepStrictEqual(raw, reserved) || isDeepStrictEqual(raw, closed)) return raw;
  if (!exact(raw, ['state', 'actor', 'requests', 'last', ...moderationFields(raw, hex, 512), ...(raw?.threads ? ['threads'] : [])])
    || raw.state !== 'active' || raw.actor !== binding(actor) || !hex(raw.last)
    || !map(raw.requests) || !hex(raw.requests[raw.last]) || items(raw.requests).length > 512
    || items(raw.requests).some(([id, value]) => !hex(id) || !hex(value))
    || !map(raw.threads ?? {}) || items(raw.threads).length > 128) throw failure();
  for (const [postId, entry] of items(raw.threads)) {
    if (!validId(postId) || !exact(entry, ['proof', 'liked', ...(entry?.reaction ? ['reaction'] : []), ...(entry?.replies ? ['replies'] : [])])
      || !hex(entry.proof) || typeof entry.liked !== 'boolean'
      || entry.reaction && (!entry.liked || !themes.includes(entry.reaction))
      || !map(entry.replies ?? {}) || items(entry.replies).length > 512 || visibleReplies(raw, entry).length > 4) throw failure();
    for (const [id, row] of items(entry.replies)) {
      if (!hex(id) || !exact(row, ['text', 'createdAt', ...(row?.parentId ? ['parentId', 'parentProof'] : []),
        ...(row?.mention ? ['mention'] : [])]) || row.mention && !hex(row.mention)
        || !validText(row.text) || !Number.isSafeInteger(row.createdAt) || row.createdAt < 0 || row.createdAt > 8640000000000000
        || row.parentId && (!hex(row.parentId) || !hex(row.parentProof))) throw failure();
    }
  }
  return raw;
}

// Only the actor's record is needed, even if the original post disappeared.
// Reply IDs are immutable. Reactions occupy a reusable slot, so bind them to
// the latest actor write to prevent an old token removing a replacement.
function responses(row) {
  const replies = [], reactions = [];
  for (const [postId, entry] of items(row?.threads)) {
    for (const [replyId, { text, createdAt }] of items(entry.replies)) {
      const token = digest(['my-reply-v1', row.actor, postId, replyId]);
      replies.push({ postId, replyId, item: { token, kind: 'reply', text, createdAt } });
    }
    if (entry.liked) {
      const reaction = entry.reaction ?? 'like';
      const token = digest(['my-reaction-v1', row.actor, postId, row.last, reaction]);
      reactions.push({ postId, item: { token, kind: 'reaction', reaction } });
    }
  }
  replies.sort((a, b) => b.item.createdAt - a.item.createdAt || a.replyId.localeCompare(b.replyId));
  reactions.sort((a, b) => a.postId.localeCompare(b.postId));
  return replies.concat(reactions);
}

export function moderatePersonalReply(store, { authorId, postId, sourceBinding: { replyId } }, reportId, mode, confirm) {
  return moderateItem(store, { path: path(authorId), decode: raw => decode(raw, authorId), id: replyId,
    exists: row => Boolean(row.threads?.[postId]?.replies?.[replyId]),
    keys: [path(authorId), threadKey(postId), replyId] }, reportId, mode, confirm);
}

// Per-actor records contain only that actor's content, opaque source references
// and consent witnesses. They never store root text or another player's name.
export class CommunityPersonalDiscussion {
  constructor(store, discovery, now = Date.now) {
    this.store = store;
    this.discovery = discovery;
    this.pairs = new CommunityFriendshipStore(store);
    this.mentionSettings = new PersonalMentionStore(store);
    this.now = now;
  }
  async #read(actor) {
    return decode(await this.store.read(path(actor)), actor);
  }
  async pending(actor) {
    const row = await this.#read(actor);
    return !!row && row.state !== 'closed';
  }
  async erase(actor) {
    const result = await updateWithInvalidation(this.store, path(actor), () => [actor, path(actor)], () => closed);
    if (!isDeepStrictEqual(result, closed)) throw failure();
    return { erased: true };
  }
  async export(actor) {
    const finish = watchPendingRead(this.store, [actor, path(actor)]);
    try {
      return items((await this.#read(actor))?.threads).map(([postId, { liked, replies, reaction }]) => ({
        postId, liked, ...(reaction ? { reaction } : {}), replies: items(replies).map(([replyId, { text, createdAt }]) => ({ replyId, text, createdAt })).sort(ordered),
      }));
    } finally { if (finish()) throw conflict(); }
  }

  async #run(subject, target, input, watchAccess, operation) {
    const { authority, manifest } = this.discovery;
    if (!this.discovery.allowsSubject(subject)) throw failure('FORBIDDEN', 403);
    const guards = [], track = guard => guards.push(guard);
    const watch = keys => {
      track(watchPendingRead(this.store, keys));
      watchAccess?.(this.store, keys);
    };
    try {
      return await authority.run(subject, target, {}, async viewer => {
        if (!this.discovery.allowsPair(subject, viewer)) throw conflict();
        if (input === null) {
          watch([viewer]);
          return operation({ viewer, watch, track, watchAccess });
        }
        const owner = [...manifest.accounts].find(actor => ref(viewer, actor) === input.authorRef);
        if (!owner) throw conflict();
        const { postId } = input;
        watch([viewer, owner, postId]);
        const scope = { viewer, owner, postId, watch, track, watchAccess };
        return operation(scope, await this.#source(scope));
      });
    } finally { if (guards.map(finish => finish()).some(Boolean)) throw conflict(); }
  }

  async #edge(a, b, scope) {
    if (a === b) return [];
    scope.watch([digest(a + ':' + b), digest(b + ':' + a)]);
    const { blocks } = this.discovery;
    const epochs = await Promise.all([blocks.matchingVersion(a, b), blocks.matchingVersion(b, a)]);
    return epochs.includes(null) ? null : epochs;
  }
  async #friendRevision(actor, owner, { track, watchAccess } = {}) {
    const pair = await this.pairs.read(actor, owner, track, watchAccess);
    if (pair?.state !== 'friends' || !await this.pairs.current(pair) || !await this.pairs.retained(actor, owner)) return null;
    return pair.revision;
  }
  async #proof(actor, mode, scope) {
    const proof = await this.#proofForPosts(actor, mode, scope);
    return proof && proof(scope.postId);
  }
  async #proofForPosts(actor, mode, scope) {
    const { owner, watch } = scope;
    watch([actor]);
    if (actor !== scope.viewer && await this.discovery.history.isAccountAvailable(actor) !== true) return null;
    if (actor === owner) return postId => ownerProof(actor, postId, mode);
    if (mode === 'only-me') return null;
    const epochs = await this.#edge(actor, owner, scope);
    if (!epochs) return null;
    const revision = mode === 'friends' ? await this.#friendRevision(actor, owner, scope) : 0;
    return revision === null ? null : postId => contributionProof(actor, owner, postId, mode, epochs, revision);
  }
  async #source(scope) {
    const { viewer, owner, postId } = scope;
    const post = await personalPostSource(this.store, owner, postId);
    if (!post || owner !== viewer && await this.discovery.history.isAccountAvailable(owner) !== true) throw conflict();
    const proof = await this.#proof(viewer, post.audience, scope);
    if (!proof) throw conflict();
    return { post, proof };
  }

  async #entries(scope, source, selected) {
    const { owner, viewer, postId } = scope;
    const actors = source.post.audience === 'only-me' ? [viewer] : selected ?? this.discovery.manifest.accounts;
    const entries = [];
    for (const actor of actors) {
      scope.watch([actor]);
      const row = await this.#read(actor), entry = row?.threads?.[postId];
      if (!entry) continue;
      const proof = actor === viewer ? source.proof : await this.#proof(actor, source.post.audience, scope);
      if (proof !== entry.proof) continue;
      if (owner !== viewer && actor !== owner && !await this.#edge(actor, viewer, scope)) continue;
      entries.push({ actor, entry: { ...entry, replies: Object.fromEntries(visibleReplies(row, entry)) } });
    }
    return entries;
  }
  async #parentProof(scope, actor, parent, parentId) {
    const epochs = await this.#edge(actor, parent, scope);
    return branchProof(actor, parent, scope.postId, parentId, epochs);
  }

  // Internal only. Resolve the exact Public item under the same visibility
  // rules as the thread. Only the first report needs to locate its author.
  async publicItem(viewer, owner, postId, replyId, track, watchAccess, selected) {
    const watch = keys => {
      track(watchPendingRead(this.store, keys));
      watchAccess?.(this.store, keys);
    };
    watch([viewer, owner, postId]);
    const scope = { viewer, owner, postId, watch, track, watchAccess };
    let source;
    try { source = await this.#source(scope); }
    catch (error) { if (error?.code === 'COMMUNITY_SOCIAL_CONFLICT') return null; throw error; }
    if (source.post.audience !== 'public') return null;
    return this.#visibleItem(scope, source, replyId, selected);
  }

  async #visibleItem(scope, source, replyId, selected) {
    const { owner, postId, watch } = scope;
    const item = ({ text, createdAt }) => ({ text, createdAt });
    if (!replyId) return { actor: owner, item: item(source.post) };
    watch([replyId, threadKey(postId)]);
    const entries = await this.#entries(scope, source, selected);
    const authors = entries.filter(({ entry }) => entry.replies[replyId]);
    if (authors.length !== 1) return null;
    const [author] = authors;
    const reply = author.entry.replies[replyId];
    if (!reply.parentId) return { actor: author.actor, item: item(reply) };
    watch([reply.parentId]);
    const parent = entries.find(({ entry }) => entry.replies[reply.parentId]);
    if (!parent || parent.entry.replies[reply.parentId].parentId
      || reply.parentProof !== await this.#parentProof(scope, author.actor, parent.actor, reply.parentId)) return null;
    return { actor: author.actor, parent: parent.actor, item: item(reply) };
  }

  async block(subject, target, body) {
    const reply = Object.hasOwn(body ?? {}, 'replyId');
    if (!exact(body, ['postId', 'authorRef', ...(reply ? ['replyId'] : [])])
      || !hex(body.authorRef) || !validId(body.postId) || reply && !hex(body.replyId)) throw invalid();
    const input = structuredClone(body);
    const { blocks, authority } = this.discovery;
    // Resolve and release the read guards immediately before blocking:
    // the block itself invalidates the same pair's visible thread.
    const { accountId, data } = await this.#run(subject, target, input, undefined, async (scope, source) => {
      const { blockVersion = 0 } = await blocks.publicVersion(scope.viewer);
      const item = await this.#visibleItem(scope, source, input.replyId);
      if (!item || item.actor === scope.viewer) throw conflict();
      return { actor: item.actor, blockVersion };
    });
    await blocks.block(accountId, data.actor, author(accountId, data.actor), data.blockVersion);
    await authority.confirm(subject, accountId);
    return { accountId, data: { blocked: true } };
  }

  async ['set-mentions'](subject, target, body) {
    const input = structuredClone(body);
    return this.#run(subject, target, null, undefined, ({ viewer }) =>
      this.mentionSettings.set(viewer, input, () => this.discovery.authority.confirm(subject, viewer)));
  }

  async #mentionConsent({ viewer, owner }, toParent = false) {
    if (viewer === owner) return null;
    // A mention is optional. A private opt-out or an unavailable preference
    // never changes the sender's ordinary reply or its acknowledgement.
    try {
      const friendship = await this.#friendRevision(viewer, owner);
      if (!friendship) return null;
      const { authorEpoch, replyEpoch } = await this.mentionSettings.consent(owner);
      const revision = toParent ? replyEpoch : authorEpoch;
      return revision ? { friendship, revision } : null;
    } catch { return null; }
  }

  // Resolve only parents committed by the nested consent digest. Cache each
  // actor/audience and child/parent edge under this read's temporary guards.
  #mentionParents({ viewer, track }, load) {
    const proofs = new Map(), edges = new Map();
    const guarded = async operation => {
      const keys = new Set();
      const remember = (_, values) => { for (const key of values) keys.add(key); };
      const watch = values => {
        track(watchPendingRead(this.store, values));
        remember(this.store, values);
      };
      const value = await operation({ viewer, owner: viewer, watch, track, watchAccess: remember });
      return { value, keys };
    };
    return async ({ actor, postId, parentId, parentProof, consent, mention }, mode) => {
      const parent = [...this.discovery.manifest.accounts].find(id => nestedMention(consent, id, parentId, parentProof) === mention);
      if (!parent) return null;
      const entry = (await load(parent)).get(parentId);
      if (!entry || entry.postId !== postId) return null;
      const authorKey = parent + ':' + mode;
      if (!proofs.has(authorKey)) proofs.set(authorKey, await guarded(scope => this.#proofForPosts(parent, mode, scope)));
      const proof = proofs.get(authorKey);
      if (!proof.value || entry.proof !== proof.value(postId)) return null;
      const edgeKey = actor + ':' + parent;
      if (!edges.has(edgeKey)) edges.set(edgeKey, await guarded(scope => this.#edge(actor, parent, scope)));
      const edge = edges.get(edgeKey);
      if (parentProof !== branchProof(actor, parent, postId, parentId, edge.value)) return null;
      return [parentId, ...proof.keys, ...edge.keys];
    };
  }

  async mentions(subject, target, body, watchAccess, { captureContributors, contributors } = {}) {
    if (!exact(body, [])) throw invalid();
    return this.#run(subject, target, null, watchAccess, async scope => {
      const { viewer, track, watch } = scope;
      const { settings, authorEpoch, replyEpoch } = await this.mentionSettings.consent(viewer, watch);
      if (!settings.enabled) {
        captureContributors?.([]);
        return { ...settings, mentions: [] };
      }
      // The timer receives only IDs from the rendered links. Always recheck
      // cohort membership, retained friendships and the original consent.
      const accounts = this.discovery.manifest.accounts;
      if (contributors?.some(actor => !accounts.has(actor))) throw conflict();
      const eligible = [], roots = new Map();
      const indexed = await this.pairs.indexedPeers(viewer, track);
      // Retain only top-level visibility witnesses for parent checks. A
      // non-indexed parent can be read without scanning its own mentions.
      const parents = new Map();
      const load = async (actor, candidates) => {
        if (parents.has(actor)) return parents.get(actor);
        track(watchPendingRead(this.store, [actor, path(actor)]));
        const row = await this.#read(actor), visible = new Map();
        for (const [postId, entry] of items(row?.threads)) {
          for (const [replyId, reply] of visibleReplies(row, entry)) {
            if (!reply.parentId) visible.set(replyId, { postId, proof: entry.proof });
            if (reply.mention) candidates?.push({ postId, replyId, reply, proof: entry.proof });
          }
        }
        parents.set(actor, visible);
        return visible;
      };
      const parentKeys = this.#mentionParents(scope, load);
      // Cache discussion and root collections by account. Only a matching
      // comment consent witness can trigger an extra author's post read.
      for (const actor of contributors ?? accounts) {
        if (actor === viewer || !indexed(actor)) continue;
        const candidates = [];
        await load(actor, candidates);
        if (!candidates.length) continue;
        const keys = new Set();
        const remember = (_, values) => { for (const key of values) keys.add(key); };
        const friendship = await this.#friendRevision(actor, viewer, { track, watchAccess: remember });
        if (!friendship || await this.discovery.history.isAccountAvailable(actor) !== true) continue;
        const epochs = await this.#edge(actor, viewer, { watch: values => {
          track(watchPendingRead(this.store, values));
          remember(this.store, values);
        } });
        if (!epochs) continue;
        for (const { postId, replyId, reply, proof } of candidates) {
          const { mention, parentId, parentProof, createdAt } = reply;
          if (parentId && replyEpoch && mention === commentMention(viewer, actor, replyId, parentId, parentProof, friendship, replyEpoch)) {
            if (parentProof === branchProof(actor, viewer, postId, parentId, epochs)) {
              eligible.push({ actor, postId, replyId, createdAt, proof, epochs, friendship, keys, parentId, toParent: true });
            }
            continue;
          }
          const consent = mentionProof(viewer, actor, replyId, proof, friendship, authorEpoch);
          if (!parentId && mention !== consent) continue;
          eligible.push({ actor, postId, replyId, createdAt, proof, epochs, friendship, keys, consent, mention, parentId, parentProof });
        }
      }
      // Arm every source guard before caching the recipient's first post.
      // Otherwise a second root could be withdrawn between cache hits.
      if (eligible.length) track(watchPendingRead(this.store, eligible.flatMap(item => [item.postId, item.replyId])));
      eligible.sort((a, b) => b.createdAt - a.createdAt || a.replyId.localeCompare(b.replyId));
      const visible = [], rendered = new Set();
      for (const candidate of eligible) {
        const { actor, postId, replyId, createdAt, proof, epochs, friendship, keys } = candidate;
        const owner = candidate.toParent ? actor : viewer;
        const post = await personalPostSource(this.store, owner, postId, roots);
        if (!post || post.audience === 'only-me') continue;
        const revision = post.audience === 'friends' ? friendship : 0;
        let branch = [];
        if (candidate.toParent) {
          if (proof !== ownerProof(actor, postId, post.audience)) continue;
          const parent = (await load(viewer)).get(candidate.parentId);
          // The comment's proof uses the reverse block-epoch direction.
          if (parent?.postId !== postId || parent.proof !== contributionProof(viewer, actor, postId,
            post.audience, [epochs[1], epochs[0]], revision)) continue;
          branch = [candidate.parentId];
        } else {
          if (proof !== contributionProof(actor, viewer, postId, post.audience, epochs, revision)) continue;
          if (candidate.parentId) branch = await parentKeys(candidate, post.audience);
          if (!branch) continue;
        }
        watchAccess?.(this.store, [...keys, postId, replyId, ...branch]);
        rendered.add(actor);
        visible.push({ postId, authorRef: ref(viewer, owner), replyId, author: author(viewer, actor), createdAt });
        if (visible.length === 50) break;
      }
      captureContributors?.([...rendered]);
      return { ...settings, mentions: visible };
    });
  }

  // Server-only rechecks can restrict the actor reads to the prior snapshot.
  // Always reauthorize the post. New contributors in another process become
  // visible on refresh, never by expanding the current viewer's snapshot.
  async thread(subject, target, body, watchAccess, { captureContributors, contributors } = {}) {
    const input = capture(body, false);
    return this.#run(subject, target, input, watchAccess, async (scope, source) => {
      const { viewer, owner, postId } = scope;
      scope.watch([threadKey(postId)]);
      if (contributors?.some(actor => !this.discovery.manifest.accounts.has(actor))) throw conflict();
      const entries = await this.#entries(scope, source, contributors);
      captureContributors?.(entries.map(entry => entry.actor));
      const parents = new Map(), children = [];
      const reactions = { mana: 0, combo: 0, gg: 0 };
      let likes = 0, reaction = null;
      for (const { actor, entry } of entries) {
        if (entry.liked) {
          likes++;
          if (entry.reaction) reactions[entry.reaction]++;
          if (actor === viewer) reaction = entry.reaction ?? 'like';
        }
        for (const [replyId, { text, createdAt, parentId, parentProof }] of items(entry.replies)) {
          const reply = { replyId, author: author(viewer, actor), mine: actor === viewer, text, createdAt };
          if (parentId) children.push({ reply: { ...reply, parentId }, actor, parentProof });
          else parents.set(replyId, { actor, reply, children: [] });
        }
      }
      // Hidden or withdrawn parents suppress their entire branch, including
      // children written by actors who would otherwise be visible.
      for (const { actor, reply, parentProof } of children) {
        const parent = parents.get(reply.parentId);
        if (parent && parentProof === await this.#parentProof(scope, actor, parent.actor, reply.parentId)) {
          parent.children.push(reply);
        }
      }
      const replies = [...parents.values()].sort((a, b) => ordered(a.reply, b.reply))
        .flatMap(parent => [parent.reply, ...parent.children.sort(ordered)]);
      const post = { ...input, author: author(viewer, owner), mine: viewer === owner, ...source.post };
      return { post, replies, likes, liked: reaction !== null,
        ...(Object.values(reactions).some(Boolean) ? { reactions, reaction } : {}) };
    });
  }

  async #parent(scope, source, parentId) {
    scope.watch([parentId]);
    const parent = (await this.#entries(scope, source)).find(({ entry }) =>
      entry.replies?.[parentId] && !entry.replies[parentId].parentId);
    if (!parent) throw conflict();
    const proof = await this.#parentProof(scope, scope.viewer, parent.actor, parentId);
    if (!proof) throw conflict();
    return { actor: parent.actor, proof };
  }

  // Reclaim one slot at capacity when a nested reply no longer has an
  // accessible parent. Reply ids are immutable, even across remove/retry.
  async #withdrawnChild(scope, source) {
    const row = await this.#read(scope.viewer);
    const replies = Object.fromEntries(visibleReplies(row, row?.threads?.[scope.postId]));
    if (items(replies).length < 4 || !items(replies).some(([, row]) => row.parentId)) return;
    const entries = await this.#entries(scope, source);
    for (const [id, row] of items(replies)) {
      if (!row.parentId) continue;
      const parent = entries.find(({ entry }) => entry.replies?.[row.parentId]);
      if (!parent || row.parentProof !== await this.#parentProof(scope, scope.viewer, parent.actor, row.parentId)) return id;
    }
  }

  async ['my-responses'](subject, target, body) {
    if (!exact(body, ['offset']) || !Number.isInteger(body.offset) || body.offset < 0 || body.offset > 500 || body.offset % 20) throw invalid();
    const { offset } = body;
    return this.#run(subject, target, null, undefined, async ({ viewer, watch }) => {
      watch([path(viewer)]);
      const row = await this.#read(viewer);
      if (row?.state === 'closed') throw conflict();
      const all = responses(row);
      return { items: all.slice(offset, offset + 20).map(entry => entry.item), hasMore: all.length > offset + 20 };
    });
  }

  async ['withdraw-response'](subject, target, body) {
    if (!exact(body, ['token', 'requestId']) || !hex(body.token)
      || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)) throw invalid();
    const { token, requestId } = body;
    return this.#run(subject, target, null, undefined, async ({ viewer }) => {
      const location = path(viewer), request = digest([viewer, requestId]);
      const witness = digest(['withdraw-response-v1', token]);
      let expected, keys;
      const saved = await updateWithInvalidation(this.store, location, () => keys, raw => {
        const row = decode(raw, viewer);
        if (row?.state !== 'active') throw conflict();
        if (row.requests[request]) {
          if (row.requests[request] !== witness) throw conflict();
          expected = row;
          return raw;
        }
        const match = responses(row).find(entry => entry.item.token === token);
        if (!match) throw conflict();
        const { postId, replyId } = match;
        keys = [location, threadKey(postId), ...(replyId ? [replyId] : [])];
        const threads = { ...row.threads }, entry = { ...threads[postId] };
        if (replyId) {
          entry.replies = { ...entry.replies };
          delete entry.replies[replyId];
          if (!Object.keys(entry.replies).length) delete entry.replies;
        } else {
          entry.liked = false;
          delete entry.reaction;
        }
        if (entry.liked || entry.replies) threads[postId] = entry;
        else delete threads[postId];
        // A removal consumes the request slot reserved when this item was
        // added. Keep the original request tombstones and moderation receipts.
        const next = { ...row, threads, requests: { ...row.requests, [request]: witness }, last: request };
        if (!Object.keys(threads).length) delete next.threads;
        expected = decode(next, viewer);
        return expected;
      }, { beforeWrite: () => this.discovery.authority.confirm(subject, viewer) });
      if (!expected || !isDeepStrictEqual(saved, expected)) throw failure();
      return { saved: true };
    });
  }

  async discuss(subject, target, body) {
    const input = capture(body, true);
    return this.#run(subject, target, input, undefined, async (scope, source) => {
      const { viewer, postId } = scope;
      const { action, parentId, requestId, replyId, text } = input;
      const parent = parentId && await this.#parent(scope, source, parentId);
      if (input.mentionParent && (viewer !== scope.owner || viewer === parent.actor)) throw conflict();
      const consent = input.mentionParent ? await this.#mentionConsent({ viewer, owner: parent.actor }, true)
        : input.mentionAuthor && await this.#mentionConsent(scope);
      const reclaim = action === 'reply' && await this.#withdrawnChild(scope, source);
      const confirm = async () => {
        await this.discovery.authority.confirm(subject, viewer);
        if ((await this.#source(scope)).proof !== source.proof) throw conflict();
        if (parent) {
          const actor = await this.#read(parent.actor), entry = actor?.threads?.[postId];
          if (!entry?.replies?.[parentId] || hidden(actor, parentId) || entry.replies[parentId].parentId
            || entry.proof !== await this.#proof(parent.actor, source.post.audience, scope)
            || parent.proof !== await this.#parentProof(scope, viewer, parent.actor, parentId)) throw conflict();
        }
      };
      const request = digest([viewer, requestId]);
      const witness = digest([input, source.proof, parent?.proof ?? null]);
      const createdAt = this.now(), location = path(viewer);
      const keys = [location, threadKey(postId), ...(replyId ? [replyId] : [])];
      // Reserve before confirming identity so concurrent account erasure
      // can close this record and defeat a delayed first write.
      await this.store.update(location, raw => raw ?? reserved);
      let expected;
      const result = await updateWithInvalidation(this.store, location, () => keys, raw => {
        const row = decode(raw, viewer);
        if (!row || row.state === 'closed') throw conflict();
        if (row.requests?.[request]) {
          if (row.last !== request || row.requests[request] !== witness) throw conflict();
          expected = row;
          return raw;
        }
        const threads = { ...row.threads };
        const previous = threads[postId]?.proof === source.proof ? threads[postId] : undefined;
        const replies = { ...previous?.replies };
        let liked = previous?.liked ?? false;
        let reaction = previous?.reaction;
        if (action === 'reply') {
          if (reclaim && visibleReplies(row, previous).length >= 4) delete replies[reclaim];
          if (visibleReplies(row, { replies }).length >= 4) throw limit();
          const id = digest(['personal-reply-v1', viewer, postId, request]);
          let mention;
          if (consent && input.mentionParent) {
            mention = commentMention(parent.actor, viewer, id, parentId, parent.proof, consent.friendship, consent.revision);
          } else if (consent) {
            const direct = mentionProof(scope.owner, viewer, id, source.proof, consent.friendship, consent.revision);
            mention = parent ? nestedMention(direct, parent.actor, parentId, parent.proof) : direct;
          }
          replies[id] = { text, createdAt, ...(parent ? { parentId, parentProof: parent.proof } : {}), ...(mention ? { mention } : {}) };
        } else if (action === 'remove') {
          if (!replies[replyId]) throw conflict();
          delete replies[replyId];
        } else if (action === 'react') {
          const next = input.reaction === 'like' ? undefined : input.reaction;
          if (liked && reaction === next) throw conflict();
          liked = true;
          reaction = next;
        } else {
          if (liked === (action === 'like')) throw conflict();
          liked = !liked;
          reaction = undefined;
        }
        if (!liked && !items(replies).length) delete threads[postId];
        else threads[postId] = { proof: source.proof, liked, ...(reaction ? { reaction } : {}), ...(items(replies).length ? { replies } : {}) };
        const requests = { ...row.requests, [request]: witness };
        // Keep room for removing every active reply and reaction.
        const active = items(threads).reduce((n, [, entry]) => n + Number(entry.liked) + items(entry.replies).length, 0);
        if (items(threads).length > 128 || items(requests).length + active > 512) throw limit();
        expected = decode({ state: 'active', actor: binding(viewer), requests, last: request,
          ...(row.moderation ? { moderation: row.moderation } : {}),
          ...(items(threads).length ? { threads } : {}) }, viewer);
        return expected;
      }, { beforeWrite: confirm });
      if (!expected || !isDeepStrictEqual(result, expected)) throw failure();
      await confirm();
      return { saved: true };
    });
  }
}
