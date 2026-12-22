import { CommunityPersonalReports, PersonalReportService } from './community-personal-reports.js';
import { CommunityPersonalDiscussion } from './community-personal-discussion.js';
import { CommunityPersonalSaves } from './community-personal-saves.js';
import { CommunityPersonalFollows, CommunityPersonalFollowStore } from './community-personal-follows.js';
import { createCommunityFriendships, CommunityFriendshipStore } from './community-friendships.js';
import { CommunityPersonalPosts, exportPersonalPosts, hasPersonalPosts, erasePersonalPosts } from './community-personal-posts.js';

const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const failure = (status, suffix) => reply(status, { error: { code: 'COMMUNITY_SOCIAL_' + suffix, message: 'Community is unavailable.' } });

// The account owner can still export or erase stored data with discovery disabled.
export function socialAccountData(store) {
  const friends = new CommunityFriendshipStore(store);
  const follows = new CommunityPersonalFollowStore(store);
  const saves = new CommunityPersonalSaves(store);
  const discussion = new CommunityPersonalDiscussion(store);
  const reports = new CommunityPersonalReports(store);
  return {
    reports,
    cleanup: [friends, follows, saves, reports, discussion, {
      pending: account => hasPersonalPosts(store, account),
      erase: account => erasePersonalPosts(store, account),
    }],
    async export(account, pages) {
      const [friendships, personalFollows, personalSaves, personalDiscussion, personalReports, { posts }] = await Promise.all([
        friends.export(account), follows.export(account), saves.export(account), discussion.export(account),
        reports.export(account, pages && (cursor => { pages.personalReports = cursor; })), exportPersonalPosts(store, account),
      ]);
      return { ...(friendships.length ? { friendships } : {}), ...(personalFollows.length ? { personalFollows } : {}),
        ...(personalReports.length ? { personalReports } : {}), ...(personalDiscussion.length ? { personalDiscussion } : {}),
        ...(personalSaves.length ? { personalSaves } : {}), ...(posts.length ? { personalPosts: posts } : {}) };
    },
  };
}

export function createCommunitySocial(discovery, now) {
  const friends = createCommunityFriendships(discovery);
  const follows = new CommunityPersonalFollows({ discovery, friends });
  const saves = new CommunityPersonalSaves(discovery.history.store, discovery.history);
  const posts = new CommunityPersonalPosts({ discovery, friends, follows, saves, now });
  const discussion = new CommunityPersonalDiscussion(discovery.history.store, discovery, now);
  const moderation = new PersonalReportService(discovery, discussion, now);
  return { discovery, friends, follows, saves, posts, discussion, moderation };
}

export async function communitySocialRoute({ req, url, service, verifySubject, readBody, admit, watchAccess }) {
  const operation = url.pathname.slice('/api/community/social/'.length);
  const capability = operation === 'capability';
  const moderation = ['reviewer', 'queue', 'review', 'report', 'decide'].includes(operation);
  const stream = operation === 'review' || operation === 'thread' || operation === 'following' || operation === 'read' || operation === 'list';
  if (!service || req.url !== '/api/community/social/' + operation || req.method !== (capability ? 'GET' : 'POST')
    || !(capability || moderation || stream || ['follow', 'change', 'publish', 'remove', 'save', 'discuss', 'block'].includes(operation))) return failure(404, 'DISABLED');
  if (req.headers['x-event-viewer-token'] !== undefined || req.headers['x-event-token'] !== undefined) return failure(403, 'FORBIDDEN');
  if (capability && (req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0)
    || stream && !watchAccess || !capability && !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(req.headers['content-type'] ?? ''))
    return failure(400, 'INPUT');
  try {
    const subject = await verifySubject(req);
    if (!service.discovery.allowsSubject(subject)) return failure(403, 'FORBIDDEN');
    if (!admit({ subject, operation: capability || stream || ['reviewer', 'queue'].includes(operation) ? 'open' : operation })) return failure(429, 'RATE_LIMIT');
    if (capability) return reply(200, { enabled: true, syntheticOnly: true });
    const handler = moderation ? service.moderation
      : ['thread', 'discuss', 'block'].includes(operation) ? service.discussion
      : ['follow', 'following'].includes(operation) ? service.follows
      : operation === 'list' || operation === 'change' ? service.friends : service.posts;
    const result = await handler[operation](subject, req.headers['x-account-target'], await readBody(4096), watchAccess);
    return reply(200, { targetAccountId: result.accountId, data: result.data });
  } catch (error) {
    if (error?.status === 401) return reply(401, { error: { code: 'ACCOUNT_AUTH_REQUIRED', message: 'Sign in again.' } });
    if (error?.code === 'ACCOUNT_TARGET_CHANGED') return reply(409, { error: { code: error.code, message: 'Your account changed.' } });
    if ([400, 413].includes(error?.status)) return failure(400, 'INPUT');
    if (error?.status === 403) return failure(403, 'FORBIDDEN');
    if (error?.status === 409) return failure(409, error.code?.endsWith('_LIMIT') ? 'LIMIT' : 'CONFLICT');
    return failure(503, 'UNAVAILABLE');
  }
}
