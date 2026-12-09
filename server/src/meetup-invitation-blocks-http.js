import { isMeetupBlockId } from './meetup-invitation-blocks.js';

const base = '/api/account/meetup-invitation-blocks';
const reply = (status, data) => ({ status, data, headers: { 'cache-control': 'no-store' } });
const error = (status, code, message) => reply(status, { error: { code, message } });

export async function meetupInvitationBlocksRoute({ req, url, authority, blocks, verifySubject, admit }) {
  if (url.pathname !== base && !url.pathname.startsWith(base + '/')) return null;
  const missing = () => error(404, 'MEETUP_BLOCKS_UNAVAILABLE', 'Meetup invitation settings are unavailable.');
  const unavailable = () => error(503, 'MEETUP_BLOCKS_UNAVAILABLE', 'Meetup invitation settings are unavailable.');
  if (!authority || !blocks) return missing();
  const listing = req.method === 'GET' && url.pathname === base;
  const blockId = url.pathname.slice(base.length + 1);
  if (req.url !== url.pathname || (!listing && (req.method !== 'DELETE' || !isMeetupBlockId(blockId)))) return missing();
  const target = req.headers['x-account-target'];
  try {
    const subject = await verifySubject(req);
    if (typeof subject !== 'string' || !subject.trim()) return error(401, 'ACCOUNT_AUTH_REQUIRED', 'Sign in to manage meetup invitation settings.');
    if (!admit({ subject, operation: listing ? 'open' : 'unblockMeetupInvitations' })) {
      return error(429, 'MEETUP_BLOCKS_RATE_LIMIT', 'Too many requests. Try again later.');
    }
    const saved = await authority.run(subject, target, { capture: false },
      owner => listing ? blocks.list(owner) : blocks.unblock(owner, blockId));
    return reply(200, { targetAccountId: saved.accountId, data: { blocks: saved.data } });
  } catch (cause) {
    if (cause?.status === 401) return error(401, 'ACCOUNT_AUTH_REQUIRED', 'Sign in to manage meetup invitation settings.');
    if (['ACCOUNT_INPUT', 'ACCOUNT_TARGET_REQUIRED', 'ACCOUNT_TARGET_CHANGED'].includes(cause?.code)) {
      return error(cause.status, cause.code, 'Reopen your profile to manage meetup invitation settings.');
    }
    return unavailable();
  }
}
