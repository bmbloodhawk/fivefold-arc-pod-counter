import { CommunityPodContributions } from './community-pod-contributions.js';
import { CommunityWeeklySchedule } from './community-weekly-schedule.js';
import { digest } from './competition-values.js';
import { PersonalMentionStore } from './community-personal-mentions.js';
import { MessagePermissionStore } from './community-message-permissions.js';
import { CommunityPlannedDecks, PlannedDeckStore } from './community-planned-decks.js';
import { CommunityMessageReports } from './community-message-reports.js';
import { CommunityDeckShares } from './community-private-deck-shares.js';
import { CommunityPrivateDeckLists } from './community-private-deck-lists.js';
import { CommunityAvailability } from './community-availability.js';
import { CommunityPersonalMessages } from './community-personal-messages.js';
import { PersonalMessageStore } from './community-personal-messages-store.js';
import { CommunityPersonalReports, PersonalReportService } from './community-personal-reports.js';
import { CommunityPersonalDiscussion } from './community-personal-discussion.js';
import { CommunityPersonalSaves } from './community-personal-saves.js';
import { CommunityPersonalFollows, CommunityPersonalFollowStore } from './community-personal-follows.js';
import { createCommunityFriendships, CommunityFriendshipStore } from './community-friendships.js';
import { CommunityPersonalPosts, exportPersonalPosts, hasPersonalPosts, erasePersonalPosts } from './community-personal-posts.js';

// The live dispatcher and the route must agree on every guarded snapshot.
const streamPaths = new Set(['mentions', 'planned-decks', 'message-permissions', 'message-requests', 'message-review', 'deck-shares', 'shared-decks', 'deck-versions', 'deck-list', 'inbox', 'messages', 'review', 'thread', 'following', 'read', 'list'].map(name => '/api/community/social/' + name));
export const isCommunitySocialStream = path => streamPaths.has(path);

// Only these snapshot handlers may replay a read. Never redispatch the
// request through a general route, or include a mutation in this set.
// These collections need only their original contributors. Empty ones
// have no displayed rows to revoke, so leave discovery to manual refresh.
const displayedLists = new Map([
  ['read', 'posts'], ['mentions', 'mentions'], ['message-requests', 'requests'],
  ['message-permissions', 'permissions'], ['list', 'friendships'], ['following', 'following'],
]);
// Even with no peers, threads and inboxes still expose a root or policy.
const contributorReads = new Set([...displayedLists.keys(), 'inbox', 'thread']);
const recheckedReads = new Set([...contributorReads, 'messages', 'shared-decks', 'deck-shares',
  'planned-decks', 'deck-list', 'deck-versions', 'message-review', 'review']);
const noSubscription = () => {};
function fingerprint(operation, { accountId, data }) {
  // Peers resolve concurrently. Their anonymous summaries are a multiset,
  // including duplicate decks. Preserve ordering for transcripts and replies.
  if (operation === 'planned-decks' && Array.isArray(data.others)) {
    data = { ...data, others: data.others.map(deck => JSON.stringify(deck)).sort() };
  }
  return digest([accountId, data]);
}

// Keep the immutable lookup and receipt digest, never the original snapshot
// (which may include a private conversation, list or moderation evidence).
function recheckRead({ req, verifySubject, discovery, subject, target, read, operation, input, contributors, hasMore, expected }) {
  return async () => {
    try {
      if (await verifySubject(req) !== subject || req.headers['x-account-target'] !== target
        || !discovery.allowsSubject(subject) || !discovery.allowsPair(subject, target)) return false;
      // The handler revalidates the target and current source under its
      // temporary read guards. Keep the initial stream's live watchers only.
      let witness;
      const options = operation === 'deck-versions' ? { rechecking: true, captureWitness: value => { witness = value; } }
        : operation === 'planned-decks' || operation === 'deck-shares' ? { rechecking: true }
        : contributors ? { contributors, hasMore } : undefined;
      const result = await read(subject, target, structuredClone(input), noSubscription, options);
      return result.accountId === target && discovery.allowsPair(subject, target)
        && (operation === 'deck-versions' ? witness : fingerprint(operation, result)) === expected;
    } catch { return false; }
  };
}

const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const failure = (status, suffix) => reply(status, { error: { code: 'COMMUNITY_SOCIAL_' + suffix, message: 'Community is unavailable.' } });

// The account owner can still export or erase stored data with discovery disabled.
export function socialAccountData(store) {
  const friends = new CommunityFriendshipStore(store);
  const follows = new CommunityPersonalFollowStore(store);
  const saves = new CommunityPersonalSaves(store);
  const discussion = new CommunityPersonalDiscussion(store);
  const reports = new CommunityPersonalReports(store);
  const messages = new PersonalMessageStore(store);
  const permissions = new MessagePermissionStore(store);
  const mentions = new PersonalMentionStore(store);
  const availability = new CommunityAvailability(store);
  const weekly = new CommunityWeeklySchedule(store);
  const deckLists = new CommunityPrivateDeckLists(store);
  const deckShares = new CommunityDeckShares(store);
  const plans = new PlannedDeckStore(store);
  return {
    reports, deckLists,
    cleanup: [friends, follows, saves, reports, discussion, messages, permissions, mentions, availability, weekly, plans, deckShares, deckLists, {
      pending: account => hasPersonalPosts(store, account),
      erase: account => erasePersonalPosts(store, account),
    }],
    async export(account, pages) {
      const [friendships, personalFollows, personalSaves, personalDiscussion, personalReports, privateMessages, personalAvailability,
        personalDeckLists, personalDeckShares, plannedDecks, messagePermissions, personalMentionSettings, personalWeeklySchedule, { posts }] = await Promise.all([
        friends.export(account), follows.export(account), saves.export(account), discussion.export(account),
        reports.export(account, pages && (cursor => { pages.personalReports = cursor; })), messages.export(account), availability.export(account),
        deckLists.export(account), deckShares.export(account), plans.export(account), permissions.export(account),
        mentions.export(account), weekly.export(account), exportPersonalPosts(store, account),
      ]);
      return { ...privateMessages, ...(personalWeeklySchedule ? { personalWeeklySchedule } : {}),
        ...(personalMentionSettings ? { personalMentionSettings } : {}),
        ...(messagePermissions.length ? { messagePermissions } : {}),
        ...(plannedDecks.length ? { plannedDecks } : {}), ...(personalDeckShares.length ? { personalDeckShares } : {}),
        ...(personalDeckLists.length ? { personalDeckLists } : {}), ...(personalAvailability ? { personalAvailability } : {}),
        ...(friendships.length ? { friendships } : {}), ...(personalFollows.length ? { personalFollows } : {}),
        ...(personalReports.length ? { personalReports } : {}), ...(personalDiscussion.length ? { personalDiscussion } : {}),
        ...(personalSaves.length ? { personalSaves } : {}), ...(posts.length ? { personalPosts: posts } : {}) };
    },
  };
}

export function createCommunitySocial(discovery, now, competitions = null, podConversation = null, deckRating) {
  const friends = createCommunityFriendships(discovery);
  const follows = new CommunityPersonalFollows({ discovery, friends });
  const saves = new CommunityPersonalSaves(discovery.history.store, discovery.history);
  const posts = new CommunityPersonalPosts({ discovery, friends, follows, saves, now });
  const discussion = new CommunityPersonalDiscussion(discovery.history.store, discovery, now);
  const moderation = new PersonalReportService(discovery, discussion, now);
  const messageReports = new CommunityMessageReports(discovery, now);
  const messages = new CommunityPersonalMessages(discovery, now, competitions, friends);
  const availability = new CommunityAvailability(discovery.history.store, discovery, now);
  const weekly = new CommunityWeeklySchedule(discovery.history.store, discovery);
  const deckLists = new CommunityPrivateDeckLists(discovery.history.store, discovery, deckRating);
  const deckShares = new CommunityDeckShares(discovery.history.store, discovery, deckLists);
  const contributions = podConversation?.registry ? new CommunityPodContributions(discovery, podConversation) : null;
  const plannedDecks = new CommunityPlannedDecks(discovery, podConversation);
  return { discovery, friends, follows, saves, contributions, plannedDecks, posts, discussion, moderation, messageReports, messages, availability, weekly, deckLists, deckShares };
}

export async function communitySocialRoute({ req, url, service, verifySubject, readBody, admit, watchAccess, onRecheck }) {
  const operation = url.pathname.slice('/api/community/social/'.length);
  const capability = operation === 'capability';
  const moderation = ['reviewer', 'queue', 'review', 'report', 'decide'].includes(operation);
  const messages = ['pending', 'message-permissions', 'message-permission', 'message-requests', 'message-request', 'inbox', 'messages', 'send', 'receive'].includes(operation);
  const responses = operation === 'my-responses' || operation === 'withdraw-response';
  const contributions = service?.contributions && ['my-contributions', 'withdraw-contribution'].includes(operation);
  const weekly = ['weekly-schedule', 'set-weekly-schedule'].includes(operation);
  const availability = ['availability', 'set-availability'].includes(operation);
  const deckEvidence = ['deck-observation', 'deck-results', 'deck-rating'].includes(operation);
  const deckLists = deckEvidence || ['deck-list', 'set-deck-list', 'deck-versions'].includes(operation);
  const planned = ['planned-decks', 'planned-deck'].includes(operation);
  const deckShares = ['deck-shares', 'shared-decks', 'share-deck'].includes(operation);
  const messageReports = ['message-report', 'message-reviewer', 'message-queue', 'message-review', 'message-reviewed'].includes(operation);
  const stream = isCommunitySocialStream(req.url);
  if (!service || req.url !== '/api/community/social/' + operation || req.method !== (capability ? 'GET' : 'POST')
    || !(capability || contributions || responses || planned || messageReports || deckShares || deckLists || weekly || availability || moderation || messages || stream || ['set-mentions', 'follow', 'change', 'publish', 'make-private', 'remove', 'save', 'discuss', 'block'].includes(operation))) return failure(404, 'DISABLED');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return failure(403, 'FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)
    || stream && !watchAccess || !capability && !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers['content-type'] ?? ''))
    return failure(400, 'INPUT');
  try {
    const subject = await verifySubject(req);
    if (!service.discovery.allowsSubject(subject)) return failure(403, 'FORBIDDEN');
    if (!admit({ subject, operation: ['withdraw-contribution', 'withdraw-response', 'make-private'].includes(operation) ? 'remove'
      : capability || stream || deckEvidence || ['my-contributions', 'my-responses', 'pending', 'message-reviewer', 'message-queue', 'reviewer', 'queue', 'availability', 'weekly-schedule', 'deck-versions'].includes(operation) ? 'open' : operation })) return failure(429, 'RATE_LIMIT');
    const target = req.headers['x-account-target'];
    if (capability) {
      const current = await service.discovery.authority.confirm(subject, target);
      if (!service.discovery.allowsPair(subject, current)) return failure(403, 'FORBIDDEN');
      return reply(200, { enabled: true, syntheticOnly: true });
    }
    const body = await readBody(operation === 'set-deck-list' ? 35 * 1024 : 4096);
    const handler = contributions ? service.contributions
      : planned ? service.plannedDecks
      : messageReports ? service.messageReports
      : deckShares ? service.deckShares
      : deckLists ? service.deckLists
      : weekly ? service.weekly
      : availability ? service.availability
      : messages || operation === 'block' && Object.hasOwn(body ?? {}, 'friendId') ? service.messages
      : moderation ? service.moderation
      : responses || ['mentions', 'set-mentions', 'thread', 'discuss', 'block'].includes(operation) ? service.discussion
      : ['follow', 'following'].includes(operation) ? service.follows
      : operation === 'list' || operation === 'change' ? service.friends : service.posts;
    const recheck = stream && typeof onRecheck === 'function' && recheckedReads.has(operation);
    const input = recheck ? structuredClone(body) : undefined;
    const invoke = handler[operation].bind(handler);
    let contributors, witness;
    const capture = recheck && operation === 'deck-versions' ? { captureWitness: value => { witness = value; } }
      : recheck && contributorReads.has(operation)
      ? { captureContributors: actors => { contributors = Object.freeze([...actors]); } } : undefined;
    const result = await invoke(subject, target, body, watchAccess, capture);
    if (recheck) {
      if (result.accountId !== target) return failure(409, 'CONFLICT');
      // A matching session can use decks with no list. Even an empty
      // versions response must retire when those underlying decks change.
      if (operation === 'deck-versions' && !/^[a-f0-9]{64}$/.test(witness)) return failure(409, 'CONFLICT');
      const collection = displayedLists.get(operation);
      if (!collection || result.data[collection]?.length !== 0) {
        const check = recheckRead({ req, verifySubject, discovery: service.discovery, subject, target, read: invoke,
          operation, input, contributors, hasMore: operation === 'read' ? result.data.hasMore : undefined,
          expected: witness ?? fingerprint(operation, result) });
        // A different worker can withdraw a post or parent while we assemble
        // the rest of the page. Reconfirm the displayed sources before the
        // first frame. The periodic callback performs only one scoped pass.
        // A transcript can retain its history while losing a name or send
        // permission. Keep an empty settings-only inbox on the cheaper path.
        // Every nonempty list has displayed contributors. Offers and message
        // requests may be withdrawn while another peer is still loading.
        const confirm = collection || operation === 'thread' || operation === 'messages'
          || operation === 'inbox' && result.data.conversations?.length;
        if (confirm && !await check()) return failure(409, 'CONFLICT');
        onRecheck(check);
      }
    }
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (error) {
    if (error?.status === 401) return reply(401, { error: { code: 'ACCOUNT_AUTH_REQUIRED', message: 'Sign in again.' } });
    if (error?.code === 'ACCOUNT_TARGET_CHANGED') return reply(409, { error: { code: error.code, message: 'Your account changed.' } });
    if ([400, 413].includes(error?.status)) return failure(400, 'INPUT');
    if (error?.status === 403) return failure(403, 'FORBIDDEN');
    if (['block', 'message-request', 'message-permission'].includes(operation) && error?.code === 'GROUP_CONTENT_LIMIT')
      return reply(409, { error: { code: 'GROUP_CONTENT_LIMIT', message: 'The blocked player list is full.' } });
    if (error?.status === 409) return failure(409, error.code?.endsWith('_LIMIT') ? 'LIMIT' : 'CONFLICT');
    return failure(503, 'UNAVAILABLE');
  }
}
