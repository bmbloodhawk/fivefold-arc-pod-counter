import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const exact = (value, keys) => plain(value) && Reflect.ownKeys(value).length === keys.length
  && keys.every(key => { const field = Object.getOwnPropertyDescriptor(value, key); return field?.enumerable && Object.hasOwn(field, 'value'); });
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const workId = value => typeof value === 'string' && /^reply_[a-f0-9]{64}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
export const deliveryFailure = () => Object.assign(new Error('Reply delivery storage is unavailable.'), { code: 'INBOX_STORAGE', status: 503 });
export const deliveryHash = value => createHash('sha256').update(value).digest('hex');
export const replyWorkId = ({ podId, replyId }) => 'reply_' + deliveryHash(JSON.stringify({ podId, replyId }));
export function deliveryRoute(value) {
  if (!exact(value, ['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'])
    || typeof value.podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,100}$/.test(value.podId)
    || typeof value.postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(value.postId)
    || typeof value.replyId !== 'string' || !/^comment_[a-f0-9]{64}$/.test(value.replyId)
    || value.workId !== replyWorkId(value)) throw deliveryFailure();
  for (const [key, id] of [[value.replyKey, value.replyId], [value.parentKey, value.postId]]) {
    if (typeof key !== 'string' || key.length !== 19 + id.length || key !== `i_${key.slice(2, 18)}_${id}`
      || !/^i_\d{16}_/.test(key) || !time(Number(key.slice(2, 18)))) throw deliveryFailure();
  }
  return { workId: value.workId, podId: value.podId, postId: value.postId, replyId: value.replyId, replyKey: value.replyKey, parentKey: value.parentKey };
}
export function replyDecision(value) {
  if (value === undefined) return undefined;
  if (!plain(value) || value.v !== 1) throw deliveryFailure();
  if (value.decision === 'none' && exact(value, ['v', 'decision'])) return { v: 1, decision: 'none' };
  if (!workId(value.workId)) throw deliveryFailure();
  if (['aborted', 'cancelled'].includes(value.decision) && exact(value, ['v', 'decision', 'workId'])) return { v: 1, decision: value.decision, workId: value.workId };
  if (value.decision === 'preparing' && exact(value, ['v', 'decision', 'workId', 'expiresAt']) && time(value.expiresAt)) return { v: 1, decision: 'preparing', workId: value.workId, expiresAt: value.expiresAt };
  if (value.decision === 'owed' && exact(value, ['v', 'decision', 'workId', 'noticeId', 'reservationDigest', 'recipientKey'])
    && typeof value.noticeId === 'string' && /^notice_[a-f0-9]{64}$/.test(value.noticeId) && hex(value.reservationDigest) && hex(value.recipientKey)) return { ...value };
  throw deliveryFailure();
}
export function workRecord(value) {
  if (value === null) return null;
  if (exact(value, ['schemaVersion', 'state']) && value.schemaVersion === 1 && value.state === 'closed') return { schemaVersion: 1, state: 'closed' };
  const recipient = Object.hasOwn(value ?? {}, 'recipientKey'), digest = Object.hasOwn(value ?? {}, 'reservationDigest');
  if (!exact(value, ['schemaVersion', 'state', 'workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey', 'expiresAt', ...(recipient ? ['recipientKey'] : []), ...(digest ? ['reservationDigest'] : [])])
    || value.schemaVersion !== 1 || !['preparing', 'closing'].includes(value.state) || !time(value.expiresAt)
    || value.recipientKey != null && !hex(value.recipientKey) || value.reservationDigest != null && !hex(value.reservationDigest)
    || (value.recipientKey == null) !== (value.reservationDigest == null)) throw deliveryFailure();
  return { schemaVersion: 1, state: value.state, ...deliveryRoute(Object.fromEntries(['workId', 'podId', 'postId', 'replyId', 'replyKey', 'parentKey'].map(key => [key, value[key]]))),
    expiresAt: value.expiresAt, recipientKey: value.recipientKey ?? null, reservationDigest: value.reservationDigest ?? null };
}
export const replyWorkPath = id => { if (!workId(id)) throw deliveryFailure(); return 'community-reply-work-v1/jobs/' + id + '.json'; };
export async function deliveryChange(store, path, change, capture = value => value) {
  let expected;
  const saved = await store.update(path, raw => { const value = change(raw); expected = capture(value); return value; });
  const captured = capture(saved);
  if (expected === undefined || !isDeepStrictEqual(expected, captured)) throw deliveryFailure();
  return captured;
}
export async function cancelSourceBinding(store, route, recipientKey) {
  const value = deliveryRoute(route), path = `pod-feed-v1/${value.podId}/bodies/${value.replyKey}.json`;
  await deliveryChange(store, path, raw => {
    if (raw === null || exact(raw, ['schemaVersion', 'state']) && raw.schemaVersion === 1 && raw.state === 'erased') return raw;
    if (!plain(raw) || raw.id !== value.replyId || raw.kind !== 'comment' || raw.parentId !== value.postId) throw deliveryFailure();
    const decision = replyDecision(raw.replyDelivery);
    if (!decision || decision.decision === 'none') return raw;
    if (decision.workId !== value.workId || decision.decision === 'owed' && decision.recipientKey !== recipientKey) throw deliveryFailure();
    if (['cancelled', 'aborted'].includes(decision.decision)) return raw;
    return { ...raw, replyDelivery: { v: 1, decision: raw.state === 'published' ? 'cancelled' : 'aborted', workId: value.workId } };
  });
}
export async function closeReplyWork(store, id, inbox, sourceDecision, preserveSource = false) {
  const path = replyWorkPath(id);
  const saved = await deliveryChange(store, path, raw => {
    const current = workRecord(raw);
    if (current === null) return { schemaVersion: 1, state: 'closed' };
    if (current.state === 'closed' || current.state === 'closing') return raw;
    return { ...current, state: 'closing' };
  }, workRecord);
  const decision = replyDecision(sourceDecision);
  if (decision?.workId && decision.workId !== id || decision?.decision === 'owed' && saved.recipientKey
    && (saved.recipientKey !== decision.recipientKey || saved.reservationDigest !== decision.reservationDigest)) throw deliveryFailure();
  // A late worker cannot undo another worker's completed delivery. Explicit
  // source erasure still needs its saved route even after the job has closed.
  if (saved.state === 'closed' && !preserveSource) return;
  const recipientKey = saved?.recipientKey ?? (decision?.decision === 'owed' ? decision.recipientKey : null);
  if (recipientKey) {
    const noticeId = decision?.decision === 'owed' ? decision.noticeId : 'notice_' + deliveryHash(JSON.stringify({ recipientKey, kind: 'pod-reply', podId: saved.podId, postId: saved.postId, replyId: saved.replyId }));
    await inbox.cancelDeliveryByKey(recipientKey, noticeId, id, preserveSource);
  }
  if (saved.state !== 'closed') await deliveryChange(store, path, () => ({ schemaVersion: 1, state: 'closed' }), workRecord);
}
