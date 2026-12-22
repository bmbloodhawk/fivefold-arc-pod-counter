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
  const deckLists = new CommunityPrivateDeckLists(store);
  const deckShares = new CommunityDeckShares(store);
  const plans = new PlannedDeckStore(store);
  return {
    reports, deckLists,
    cleanup: [friends, follows, saves, reports, discussion, messages, permissions, mentions, availability, plans, deckShares, deckLists, {
      pending: account => hasPersonalPosts(store, account),
      erase: account => erasePersonalPosts(store, account),
    }],
    async export(account, pages) {
      const [friendships, personalFollows, personalSaves, personalDiscussion, personalReports, privateMessages, personalAvailability,
        personalDeckLists, personalDeckShares, plannedDecks, messagePermissions, personalMentionSettings, { posts }] = await Promise.all([
        friends.export(account), follows.export(account), saves.export(account), discussion.export(account),
        reports.export(account, pages && (cursor => { pages.personalReports = cursor; })), messages.export(account), availability.export(account),
        deckLists.export(account), deckShares.export(account), plans.export(account), permissions.export(account),
        mentions.export(account), exportPersonalPosts(store, account),
      ]);
      return { ...privateMessages, ...(personalMentionSettings ? { personalMentionSettings } : {}),
        ...(messagePermissions.length ? { messagePermissions } : {}),
        ...(plannedDecks.length ? { plannedDecks } : {}), ...(personalDeckShares.length ? { personalDeckShares } : {}),
        ...(personalDeckLists.length ? { personalDeckLists } : {}), ...(personalAvailability ? { personalAvailability } : {}),
        ...(friendships.length ? { friendships } : {}), ...(personalFollows.length ? { personalFollows } : {}),
        ...(personalReports.length ? { personalReports } : {}), ...(personalDiscussion.length ? { personalDiscussion } : {}),
        ...(personalSaves.length ? { personalSaves } : {}), ...(posts.length ? { personalPosts: posts } : {}) };
    },
  };
}

export function createCommunitySocial(discovery, now, competitions = null, podConversation = null) {
  const friends = createCommunityFriendships(discovery);
  const follows = new CommunityPersonalFollows({ discovery, friends });
  const saves = new CommunityPersonalSaves(discovery.history.store, discovery.history);
  const posts = new CommunityPersonalPosts({ discovery, friends, follows, saves, now });
  const discussion = new CommunityPersonalDiscussion(discovery.history.store, discovery, now);
  const moderation = new PersonalReportService(discovery, discussion, now);
  const messageReports = new CommunityMessageReports(discovery, now);
  const messages = new CommunityPersonalMessages(discovery, now, competitions);
  const availability = new CommunityAvailability(discovery.history.store, discovery, now);
  const deckLists = new CommunityPrivateDeckLists(discovery.history.store, discovery);
  const deckShares = new CommunityDeckShares(discovery.history.store, discovery, deckLists);
  const plannedDecks = new CommunityPlannedDecks(discovery, podConversation);
  return { discovery, friends, follows, saves, plannedDecks, posts, discussion, moderation, messageReports, messages, availability, deckLists, deckShares };
}

export async function communitySocialRoute({ req, url, service, verifySubject, readBody, admit, watchAccess }) {
  const operation = url.pathname.slice('/api/community/social/'.length);
  const capability = operation === 'capability';
  const moderation = ['reviewer', 'queue', 'review', 'report', 'decide'].includes(operation);
  const messages = ['message-permissions', 'message-permission', 'message-requests', 'message-request', 'inbox', 'messages', 'send', 'receive'].includes(operation);
  const availability = ['availability', 'set-availability'].includes(operation);
  const deckLists = ['deck-list', 'set-deck-list', 'deck-versions'].includes(operation);
  const planned = ['planned-decks', 'planned-deck'].includes(operation);
  const deckShares = ['deck-shares', 'shared-decks', 'share-deck'].includes(operation);
  const messageReports = ['message-report', 'message-reviewer', 'message-queue', 'message-review', 'message-reviewed'].includes(operation);
  const stream = isCommunitySocialStream(req.url);
  if (!service || req.url !== '/api/community/social/' + operation || req.method !== (capability ? 'GET' : 'POST')
    || !(capability || planned || messageReports || deckShares || deckLists || availability || moderation || messages || stream || ['set-mentions', 'follow', 'change', 'publish', 'remove', 'save', 'discuss', 'block'].includes(operation))) return failure(404, 'DISABLED');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return failure(403, 'FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)
    || stream && !watchAccess || !capability && !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers['content-type'] ?? ''))
    return failure(400, 'INPUT');
  try {
    const subject = await verifySubject(req);
    if (!service.discovery.allowsSubject(subject)) return failure(403, 'FORBIDDEN');
    if (!admit({ subject, operation: capability || stream || ['message-reviewer', 'message-queue', 'reviewer', 'queue', 'availability', 'deck-versions'].includes(operation) ? 'open' : operation })) return failure(429, 'RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const body = await readBody(operation === 'set-deck-list' ? 35 * 1024 : 4096);
    const handler = planned ? service.plannedDecks
      : messageReports ? service.messageReports
      : deckShares ? service.deckShares
      : deckLists ? service.deckLists
      : availability ? service.availability
      : messages || operation === 'block' && Object.hasOwn(body ?? {}, 'friendId') ? service.messages
      : moderation ? service.moderation
      : ['mentions', 'set-mentions', 'thread', 'discuss', 'block'].includes(operation) ? service.discussion
      : ['follow', 'following'].includes(operation) ? service.follows
      : operation === 'list' || operation === 'change' ? service.friends : service.posts;
    const result = await handler[operation](subject, req.headers['x-account-target'], body, watchAccess);
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (error) {
    if (error?.status === 401) return reply(401, { error: { code: 'ACCOUNT_AUTH_REQUIRED', message: 'Sign in again.' } });
    if (error?.code === 'ACCOUNT_TARGET_CHANGED') return reply(409, { error: { code: error.code, message: 'Your account changed.' } });
    if ([400, 413].includes(error?.status)) return failure(400, 'INPUT');
    if (error?.status === 403) return failure(403, 'FORBIDDEN');
    if (['block', 'message-request'].includes(operation) && error?.code === 'GROUP_CONTENT_LIMIT')
      return reply(409, { error: { code: 'GROUP_CONTENT_LIMIT', message: 'The blocked player list is full.' } });
    if (error?.status === 409) return failure(409, error.code?.endsWith('_LIMIT') ? 'LIMIT' : 'CONFLICT');
    return failure(503, 'UNAVAILABLE');
  }
}
