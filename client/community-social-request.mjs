import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { validNearbyAreaId } from './nearby-areas.mjs?v=3';

const messages = {
  AUTH: 'Sign in to use Community.', STALE: 'Your account changed. Reopen Community.',
  BUSY: 'Finish the current action first.', INPUT: 'Check the details and try again.',
  CONFLICT: 'This changed. Refresh before trying again.', UNKNOWN: 'The change may have been saved. Retry the same action to check.',
  LIMIT: 'The post limit has been reached.',
  UNAVAILABLE: 'Community is unavailable. Please try again.',
};
const failure = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const reference = value => matches(value, /^[a-f0-9]{64}$/);
const requestId = value => matches(value, /^[A-Za-z0-9_-]{8,100}$/);
const postId = value => matches(value, /^personal_post_[a-f0-9]{64}$/);
const positive = value => Number.isSafeInteger(value) && value > 0;
const label = (value, length) => typeof value === 'string' && value.length <= length && !!value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
const text = value => typeof value === 'string' && value.length <= 500 && !!value.trim()
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value.replaceAll('\n', ''));
const audience = value => ['friends', 'only-me', 'public'].includes(value);

const topics = new Set(['deck', 'result', 'moment', 'achievement', 'game', 'invitation', 'advice', 'event']);
const topicFields = value => Object.hasOwn(value ?? {}, 'topic') ? ['topic'] : [];
const validTopic = value => !Object.hasOwn(value ?? {}, 'topic') || topics.has(value.topic);
function attribution(source, id) {
  return source === null || exact(source, ['postId', 'authorRef', 'author'])
    && postId(source.postId) && source.postId !== id && reference(source.authorRef) && label(source.author, 100);
}
function post(row, feed = false) {
  const shared = feed && Object.hasOwn(row ?? {}, 'sharedFrom');
  const friend = Object.hasOwn(row ?? {}, 'friend'), following = Object.hasOwn(row ?? {}, 'following');
  const saved = Object.hasOwn(row ?? {}, 'saved');
  return validTopic(row) && exact(row, [...topicFields(row), 'postId', 'author', 'authorRef', 'mine', 'audience', 'text', 'createdAt', ...(friend ? ['friend'] : []), ...(following ? ['following'] : []),
    ...(saved ? ['saved'] : []), ...(shared ? ['sharedFrom'] : [])]) && (!saved || row.saved === true)
    && (!shared || attribution(row.sharedFrom, row.postId))
    && postId(row.postId) && label(row.author, 100) && reference(row.authorRef) && typeof row.mine === 'boolean'
    && (!following || row.following === true && !row.mine && row.audience === 'public')
    && (!friend || row.friend === true && !row.mine) && audience(row.audience)
    && (row.mine || row.audience === 'public' || friend && row.audience === 'friends')
    && text(row.text) && row.text === row.text.trim() && Number.isSafeInteger(row.createdAt) && row.createdAt >= 0 && row.createdAt <= 8_640_000_000_000_000;
}
const filters = {
  Friends: row => row.friend === true,
  Saved: row => row.saved === true,
  Following: row => row.following === true && row.audience === 'public',
  Mine: row => row.mine === true,
  Games: row => ['game', 'invitation', 'result'].includes(row.topic),
  Events: row => row.topic === 'event',
};
function pageInput(body) {
  const keys = ['filter', 'authorRef', 'before'].filter(key => Object.hasOwn(body ?? {}, key));
  if (!exact(body, keys)) throw failure('INPUT');
  const input = { limit: 32 };
  if (keys.includes('filter')) {
    input.filter = body.filter;
    if (!['Friends', 'Following', 'Games', 'Events'].includes(input.filter)) throw failure('INPUT');
  }
  if (keys.includes('authorRef')) {
    input.authorRef = body.authorRef;
    if (!['Friends', 'Following'].includes(input.filter) || !reference(input.authorRef)) throw failure('INPUT');
  }
  if (keys.includes('before')) {
    const cursor = body.before;
    if (!exact(cursor, ['createdAt', 'postId'])) throw failure('INPUT');
    const { createdAt, postId: id } = cursor;
    if (!Number.isSafeInteger(createdAt) || createdAt < 0 || createdAt > 8_640_000_000_000_000 || !postId(id)) throw failure('INPUT');
    input.before = { createdAt, postId: id };
  }
  return input;
}
function validatePage(data, { limit, filter, authorRef, before }) {
  if (!exact(data, ['posts', 'hasMore']) || !Array.isArray(data.posts) || data.posts.length > limit
    || typeof data.hasMore !== 'boolean' || data.hasMore && data.posts.length !== limit) throw failure('UNAVAILABLE');
  const seen = new Set(before ? [before.postId] : []);
  let previous = before;
  for (const row of data.posts) {
    if (!post(row, true) || seen.has(row.postId) || filter && !filters[filter](row) || authorRef && row.authorRef !== authorRef
      || previous && (row.createdAt > previous.createdAt || row.createdAt === previous.createdAt && row.postId <= previous.postId)) {
      throw failure('UNAVAILABLE');
    }
    seen.add(row.postId);
    previous = row;
  }
}
const personalSource = body => postId(body?.postId) && reference(body.authorRef);
function contribution(row) {
  return typeof row.mine === 'boolean' && (row.mine ? row.author === 'You' : matches(row.author, /^Player [a-f0-9]{8}$/))
    && text(row.text) && row.text.trim() === row.text && Number.isSafeInteger(row.createdAt)
    && row.createdAt >= 0 && row.createdAt <= 8_640_000_000_000_000;
}
const themes = ['mana', 'combo', 'gg'];
const reactionType = value => value === 'like' || themes.includes(value);
function thread(data, id, authorRef) {
  const themed = Object.hasOwn(data ?? {}, 'reactions');
  if (!exact(data, ['post', 'replies', 'liked', 'likes', ...(themed ? ['reactions', 'reaction'] : [])]) || !Array.isArray(data.replies) || data.replies.length > 200
    || typeof data.liked !== 'boolean' || !Number.isInteger(data.likes) || data.likes < Number(data.liked) || data.likes > 50) return false;
  if (themed) {
    const { reactions, reaction, likes, liked } = data;
    if (!exact(reactions, themes) || !themes.every(key => Number.isInteger(reactions[key]) && reactions[key] >= 0)
      || (liked ? !reactionType(reaction) : reaction !== null)) return false;
    const total = reactions.mana + reactions.combo + reactions.gg;
    if (!total || total > likes || liked && !(reaction === 'like' ? likes - total : reactions[reaction])) return false;
  }
  const root = data.post;
  if (!validTopic(root) || !exact(root, [...topicFields(root), 'postId', 'authorRef', 'author', 'mine', 'text', 'audience', 'createdAt'])
    || root.postId !== id || root.authorRef !== authorRef || !contribution(root) || !audience(root.audience)
    || root.audience === 'only-me' && (!root.mine || data.likes !== Number(data.liked))) return false;
  const ids = new Set();
  let parent, own = 0;
  for (const row of data.replies) {
    const child = Object.hasOwn(row ?? {}, 'parentId');
    if (!exact(row, ['replyId', 'author', 'mine', 'text', 'createdAt', ...(child ? ['parentId'] : [])])
      || !reference(row.replyId) || ids.has(row.replyId) || !contribution(row) || row.mine && ++own > 4
      || root.audience === 'only-me' && !row.mine || child && (!parent || parent !== row.parentId)) return false;
    if (!child) parent = row.replyId;
    ids.add(row.replyId);
  }
  return true;
}
function mentionSettings(value, extra = []) {
  const include = value?.includeReplies === true && value.enabled === true;
  return exact(value, ['enabled', 'revision', ...extra, ...(include ? ['includeReplies'] : [])])
    && typeof value.enabled === 'boolean' && Number.isSafeInteger(value.revision) && value.revision >= 0;
}
function discussionChange(body) {
  if (!personalSource(body) || !requestId(body.requestId)) return false;
  const keys = ['postId', 'authorRef', 'action', 'requestId'];
  if (body.action === 'reply') {
    const child = Object.hasOwn(body, 'parentId');
    const mention = Object.hasOwn(body, 'mentionAuthor');
    const parentMention = Object.hasOwn(body, 'mentionParent');
    return (!mention || body.mentionAuthor === true)
      && (!parentMention || child && !mention && body.mentionParent === true)
      && exact(body, [...keys, 'text', ...(child ? ['parentId'] : []), ...(mention ? ['mentionAuthor'] : parentMention ? ['mentionParent'] : [])]) && text(body.text)
      && body.text === body.text.trim() && (!child || reference(body.parentId));
  }
  if (body.action === 'react') return exact(body, [...keys, 'reaction']) && reactionType(body.reaction);
  if (body.action === 'remove') return exact(body, [...keys, 'replyId']) && reference(body.replyId);
  return ['like', 'unlike'].includes(body.action) && exact(body, keys);
}
function friendship(row) {
  return exact(row, ['friendId', 'displayName', 'status', 'revision']) && reference(row.friendId)
    && label(row.displayName, 64) && ['incoming', 'outgoing', 'friends'].includes(row.status) && positive(row.revision);
}
function followedAuthor(row) {
  return exact(row, ['authorRef', 'author']) && reference(row.authorRef) && label(row.author, 64);
}
function change(body) {
  if (!requestId(body?.requestId)) return false;
  if (body.action === 'offer') {
    const target = body.target;
    return exact(body, ['action', 'target', 'choiceToken', 'requestId']) && reference(body.choiceToken)
      && exact(target, ['kind', 'areaId', 'listingId', 'publicationRevision']) && target.kind === 'player'
      && validNearbyAreaId(target.areaId) && matches(target.listingId, /^nl_[A-Za-z0-9_-]{1,64}$/) && positive(target.publicationRevision);
  }
  return exact(body, ['action', 'friendId', 'revision', 'requestId']) && reference(body.friendId)
    && positive(body.revision) && ['accept', 'decline', 'cancel', 'unfriend'].includes(body.action);
}

const ownedCursor = value => value === null || matches(value, /^oe1\.[A-Za-z0-9_-]{1,1020}$/);
function podContribution(row, preview) {
  const comment = row?.kind === 'comment';
  if (!exact(row, ['kind', 'id', 'podId', 'revision', ...(comment ? ['parentId'] : []),
    ...(preview ? ['createdAt', 'text', 'truncated'] : [])])) return false;
  if (!['post', 'comment', 'message'].includes(row.kind) || !matches(row.id, /^(post|comment|message)_[a-f0-9]{64}$/)
    || !row.id.startsWith(row.kind + '_') || !matches(row.podId, /^pod_[A-Za-z0-9_-]{1,100}$/)
    || !positive(row.revision) || row.revision > 128
    || comment && !matches(row.parentId, /^(post|message|plan)_[a-f0-9]{64}$/)) return false;
  return !preview || Number.isSafeInteger(row.createdAt) && row.createdAt >= 0 && row.createdAt <= 8_640_000_000_000_000
    && typeof row.truncated === 'boolean' && typeof row.text === 'string' && row.text.length > 0
    && Array.from(row.text).length <= 240 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(row.text);
}

export function createCommunitySocialRequest(options) {
  const transport = createPublicCardRequest(options, { route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL', messages,
    otherDefinitive: ['COMMUNITY_SOCIAL_LIMIT', 'GROUP_CONTENT_LIMIT'], resolveRetryConflict: true });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    let uncertainBlock = false;
    function snapshot(operation, watch, field, key, limit, valid, input = {}) {
      if (!watch?.signal || typeof watch.retire !== 'function') throw failure('INPUT');
      return call(operation, input, data => {
        if (!exact(data, [field]) || !Array.isArray(data[field]) || data[field].length > limit
          || !data[field].every(valid) || new Set(data[field].map(item => item[key])).size !== data[field].length) throw failure('UNAVAILABLE');
      }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
    }
    return { ...handle,
      deckVersions: (watch, { pairHints = false } = {}) => snapshot('deck-versions', watch, 'versions', 'deckId', 128, row => {
        const hints = row?.pairHints;
        if (hints !== undefined && (pairHints !== true || !row.hasList || !exact(hints, ['loops', 'finishes', 'tutors'])
          || ![0, 1, 2, 3, 4].includes(hints.loops) || ![0, 1, 2].includes(hints.finishes)
          || ![0, 1, 2, 3, 4].includes(hints.tutors) || !(hints.loops + hints.finishes))) return false;
        return exact(row, ['deckId', 'revision', 'hasList', 'minimum', ...(hints ? ['pairHints'] : [])])
          && matches(row.deckId, /^deck_[A-Za-z0-9-]{1,80}$/) && positive(row.revision) && typeof row.hasList === 'boolean'
          && (row.hasList || !row.minimum) && [0, 3, 4, 5].includes(row.minimum);
      }, pairHints === true ? { pairHints: true } : {}),
      read: watch => snapshot('read', watch, 'posts', 'postId', 64, (row, index) => post(row, true) && (index < 32 || row.saved === true)),
      readPage(body, watch) {
        const { signal, retire } = watch ?? {};
        if (!(signal instanceof AbortSignal) || signal.aborted || typeof retire !== 'function') throw failure('INPUT');
        const input = pageInput(body);
        return call('read', input, data => validatePage(data, input), false,
          { signal, read: response => readPrivateSnapshot(response, { signal, retire }) });
      },
      readFiltered(body, watch) {
        const scoped = Object.hasOwn(body ?? {}, 'authorRef');
        const filter = body?.filter, authorRef = scoped ? body.authorRef : undefined;
        if (!exact(body, scoped ? ['filter', 'authorRef'] : ['filter']) || typeof filter !== 'string' || !Object.hasOwn(filters, filter)
          || scoped && (!['Friends', 'Following'].includes(filter) || !reference(authorRef))) throw failure('INPUT');
        const input = scoped ? { filter, authorRef } : { filter };
        return snapshot('read', watch, 'posts', 'postId', 32, (row, i, rows) => post(row, true)
          && filters[filter](row) && (!scoped || row.authorRef === authorRef) && (!i || row.createdAt <= rows[i - 1].createdAt), input);
      },
      readLatest(watch) {
        if (!watch?.signal || typeof watch.retire !== 'function') throw failure('INPUT');
        const limit = 12;
        return call('read', { limit }, data => {
          if (!exact(data, ['posts', 'hasMore']) || !Array.isArray(data.posts) || data.posts.length > limit
            || typeof data.hasMore !== 'boolean' || data.hasMore && data.posts.length !== limit
            || !data.posts.every((row, i, rows) => post(row, true) && (!i || row.createdAt <= rows[i - 1].createdAt))
            || new Set(data.posts.map(row => row.postId)).size !== data.posts.length) throw failure('UNAVAILABLE');
        }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      },
      // Use a dedicated handle for this one-shot read. Closing it also
      // cancels an in-flight capability check when the panel is dismissed.
      async pending(body, signal) {
        if (!exact(body, ['kinds']) || !Array.isArray(body.kinds) || !body.kinds.length || body.kinds.length > 3
          || ![...body.kinds].every(kind => ['friends', 'requests', 'permissions'].includes(kind))
          || new Set(body.kinds).size !== body.kinds.length || !signal) throw failure('INPUT');
        const kinds = [...body.kinds];
        if (signal.aborted) { handle.close(); throw failure('STALE'); }
        signal.addEventListener('abort', handle.close, { once: true });
        try {
          return await call('pending', { kinds }, data => {
            if (!exact(data, ['counts']) || !exact(data.counts, kinds)
              || !kinds.every(key => Number.isInteger(data.counts[key]) && data.counts[key] >= 0 && data.counts[key] <= 49))
              throw failure('UNAVAILABLE');
          });
        } finally { signal.removeEventListener('abort', handle.close); }
      },
      myResponses(body) {
        if (!exact(body, ['offset']) || !Number.isInteger(body.offset) || body.offset < 0
          || body.offset > 500 || body.offset % 20) throw failure('INPUT');
        const { offset } = body;
        return call('my-responses', { offset }, data => {
          if (!exact(data, ['items', 'hasMore']) || typeof data.hasMore !== 'boolean' || !Array.isArray(data.items)
            || data.items.length > 20 || offset + data.items.length > 512 || data.hasMore && data.items.length !== 20
            || !data.items.every(item => reference(item?.token) && (item.kind === 'reply'
              ? exact(item, ['token', 'kind', 'text', 'createdAt']) && text(item.text)
                && Number.isSafeInteger(item.createdAt) && item.createdAt >= 0 && item.createdAt <= 8640000000000000
              : item.kind === 'reaction' && exact(item, ['token', 'kind', 'reaction']) && reactionType(item.reaction)))
            || new Set(data.items.map(item => item.token)).size !== data.items.length) throw failure('UNAVAILABLE');
        });
      },
      withdrawResponse(body) {
        if (!exact(body, ['token', 'requestId']) || !reference(body.token) || !requestId(body.requestId)) throw failure('INPUT');
        return call('withdraw-response', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      contributions(body) {
        if (!exact(body, ['cursor']) || !ownedCursor(body.cursor)) throw failure('INPUT');
        const { cursor } = body;
        return call('my-contributions', { cursor }, data => {
          if (!exact(data, ['entries', 'nextCursor']) || !ownedCursor(data.nextCursor) || cursor && cursor === data.nextCursor
            || !Array.isArray(data.entries) || data.entries.length > 6 || !data.entries.every(row => podContribution(row, true))
            || new Set(data.entries.map(row => row.id)).size !== data.entries.length) throw failure('UNAVAILABLE');
        });
      },
      withdrawContribution(body) {
        if (!podContribution(body, false)) throw failure('INPUT');
        return call('withdraw-contribution', body, data => {
          if (!exact(data, ['removed']) || data.removed !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      list: watch => snapshot('list', watch, 'friendships', 'friendId', 49, friendship),
      following: watch => snapshot('following', watch, 'following', 'authorRef', 49, followedAuthor),
      mentions(body, watch) {
        if (!exact(body, []) || !watch?.signal || typeof watch.retire !== 'function') throw failure('INPUT');
        return call('mentions', {}, data => {
          if (!mentionSettings(data, ['mentions']) || !Array.isArray(data.mentions)
            || data.mentions.length > (data.enabled ? 50 : 0)
            || !data.mentions.every(row => exact(row, ['postId', 'authorRef', 'replyId', 'author', 'createdAt'])
              && personalSource(row) && reference(row.replyId) && matches(row.author, /^Player [a-f0-9]{8}$/)
              && Number.isSafeInteger(row.createdAt) && row.createdAt >= 0 && row.createdAt <= 8_640_000_000_000_000)
            || new Set(data.mentions.map(row => row.replyId)).size !== data.mentions.length) throw failure('UNAVAILABLE');
        }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      },
      setMentions(body) {
        if (!mentionSettings(body)) throw failure('INPUT');
        return call('set-mentions', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      thread(body, watch) {
        if (!exact(body, ['postId', 'authorRef']) || !personalSource(body)
          || !watch?.signal || typeof watch.retire !== 'function') throw failure('INPUT');
        const { postId: id, authorRef } = body;
        return call('thread', body, data => {
          if (!thread(data, id, authorRef)) throw failure('UNAVAILABLE');
        }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      },
      block(body) {
        const reply = Object.hasOwn(body ?? {}, 'replyId');
        if (!exact(body, ['postId', 'authorRef', ...(reply ? ['replyId'] : [])])
          || !personalSource(body) || reply && !reference(body.replyId)) throw failure('INPUT');
        return call('block', body, data => {
          if (!exact(data, ['blocked']) || data.blocked !== true) throw failure('UNAVAILABLE');
        }, true).catch(error => {
          // Replaying an unacknowledged block could undo a later unblock.
          if (error.code === 'COMMUNITY_SOCIAL_UNKNOWN') uncertainBlock = true;
          throw error;
        });
      },
      retry() {
        if (uncertainBlock && handle.isCurrent()) throw failure('CONFLICT');
        return handle.retry();
      },
      discuss(body) {
        if (!discussionChange(body)) throw failure('INPUT');
        return call('discuss', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      save(body) {
        if (!exact(body, ['action', 'authorRef', 'postId', 'requestId']) || !['save', 'unsave'].includes(body.action)
          || !reference(body.authorRef) || !postId(body.postId) || !requestId(body.requestId)) throw failure('INPUT');
        return call('save', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      follow(body) {
        const start = body?.action === 'follow';
        if (!exact(body, ['action', 'authorRef', 'requestId', ...(start ? ['postId'] : [])])
          || !reference(body.authorRef) || !requestId(body.requestId)
          || (start ? !postId(body.postId) : body.action !== 'unfollow')) throw failure('INPUT');
        return call('follow', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      publish(body) {
        const shared = Object.hasOwn(body ?? {}, 'sharedPostId');
        if (!validTopic(body) || !exact(body, ['createRequestId', 'text', 'audience', ...topicFields(body), ...(shared ? ['sharedPostId'] : [])])
          || shared && !postId(body.sharedPostId) || !requestId(body.createRequestId)
          || !text(body.text) || !audience(body.audience)) throw failure('INPUT');
        const selected = body.audience, topic = body.topic, expected = body.text.trim();
        return call('publish', body, data => {
          if (!exact(data, ['post']) || !post(data.post) || !data.post.mine || data.post.audience !== selected || data.post.topic !== topic || data.post.text !== expected) throw failure('UNAVAILABLE');
        }, true);
      },
      makePrivate(body) {
        if (!exact(body, ['postId']) || !postId(body.postId)) throw failure('INPUT');
        return call('make-private', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      remove(body) {
        if (!exact(body, ['postId']) || !postId(body.postId)) throw failure('INPUT');
        return call('remove', body, data => {
          if (!exact(data, ['removed']) || data.removed !== true) throw failure('UNAVAILABLE');
        }, true);
      },
      change(body) {
        if (!change(body)) throw failure('INPUT');
        return call('change', body, data => {
          if (!exact(data, ['saved']) || data.saved !== true) throw failure('UNAVAILABLE');
        }, true);
      },
    };
  } };
}
