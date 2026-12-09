import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const root = 'community-meetup-announcement-v1';
const scanPath = root + '/scan.json';
const podPath = podId => root + '/pods/' + podId + '.json';
const recipients = podId => root + '/recipients/' + podId;
const digest = accountId => createHash('sha256').update(accountId).digest('hex');
const recipientPath = (podId, accountId) => recipients(podId) + '/' + digest(accountId) + '.json';
const closed = () => ({ state: 'closed' });
const unavailable = () => new Error('Meetup announcement index is unavailable.');
const isPod = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,100}$/.test(value);
const isKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isPosition = value => value === null || typeof value === 'string' && /^i_\d{16}_(?:message|plan)_[a-f0-9]{64}$/.test(value);
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;
function podRow(value) {
  if (value === null || isDeepStrictEqual(value, closed())) return value;
  if (!value || Object.keys(value).length !== (value.after === undefined ? 1 : 2)
    || value.state !== 'active' || !isPosition(value.after ?? null)) throw unavailable();
  return value;
}

async function change(store, path, update) {
  let expected;
  const saved = await store.update(path, raw => {
    expected = update(raw);
    return expected;
  });
  if (expected === undefined || !isDeepStrictEqual(saved, expected)) throw unavailable();
  return saved;
}
export async function registerMeetupAnnouncementRecipient(store, podId, accountId) {
  const pod = await change(store, podPath(podId), raw => podRow(raw) ?? { state: 'active' });
  if (pod.state !== 'active') throw unavailable();
  const row = await change(store, recipientPath(podId, accountId), raw => raw ?? { accountId });
  if (recipientRow(row, digest(accountId))?.accountId !== accountId) throw unavailable();
}
function recipientRow(value, key) {
  if (value === null || isDeepStrictEqual(value, closed())) return null;
  const confirmed = value?.confirmedAt !== undefined;
  if (!value || Object.keys(value).length !== (confirmed ? 3 : 1)
    || typeof value.accountId !== 'string' || !/^acct_[A-Za-z0-9_-]{1,100}$/.test(value.accountId) || digest(value.accountId) !== key
    || confirmed && (!nonnegativeInteger(value.requestEpoch) || !nonnegativeInteger(value.confirmedAt))) throw unavailable();
  return value;
}
export async function confirmMeetupAnnouncementRecipient(store, podId, accountId, requestEpoch, confirmedAt) {
  if (!nonnegativeInteger(requestEpoch) || !nonnegativeInteger(confirmedAt)) throw unavailable();
  const path = recipientPath(podId, accountId), key = digest(accountId);
  const saved = await change(store, path, raw => {
    const existing = recipientRow(raw, key);
    if (!existing || existing.requestEpoch >= requestEpoch) return raw;
    return { accountId, requestEpoch, confirmedAt };
  });
  if (!recipientRow(saved, key)) throw unavailable();
}
export async function readMeetupAnnouncementRecipient(store, podId, accountId) {
  return recipientRow(await store.read(recipientPath(podId, accountId)), digest(accountId));
}
export async function closeMeetupAnnouncementPod(store, podId) {
  await change(store, podPath(podId), raw => isDeepStrictEqual(raw, closed()) ? raw : closed());
}
export async function closeMeetupAnnouncementRecipient(store, podId, accountId) {
  await change(store, recipientPath(podId, accountId), raw => isDeepStrictEqual(raw, closed()) ? raw : closed());
}

async function page(store, path, cursor, limit, isValidKey) {
  const saved = await store.page(path, { cursor, limit, direction: 'asc' });
  if (!saved || !Array.isArray(saved.items) || saved.items.length > limit
    || saved.nextCursor !== null && (saved.items.length !== limit || saved.nextCursor !== saved.items.at(-1)?.key)) throw unavailable();
  let previous = cursor;
  for (const row of saved.items) {
    if (!isValidKey(row?.key) || previous !== null && row.key <= previous) throw unavailable();
    previous = row.key;
  }
  return saved;
}
export async function meetupAnnouncementPods(store, cursor, limit) {
  const saved = await page(store, root + '/pods.json', cursor, limit, isPod);
  return { ...saved, items: saved.items.filter(row => podRow(row.value)?.state === 'active') };
}
function scanAfter(value) {
  if (value === null) return null;
  if (!value || Object.keys(value).length !== 1 || !isPod(value.after)) throw unavailable();
  return value.after;
}
export async function readMeetupAnnouncementScan(store) {
  return scanAfter(await store.read(scanPath));
}
export async function advanceMeetupAnnouncementScan(store, expected, next) {
  await change(store, scanPath, raw => scanAfter(raw) !== expected ? raw : next === null ? null : { after: next });
}
export async function advanceMeetupAnnouncementPod(store, podId, expected, next) {
  await change(store, podPath(podId), raw => {
    const row = podRow(raw);
    if (row?.state !== 'active' || (row.after ?? null) !== expected) return raw;
    return next === null ? { state: 'active' } : { state: 'active', after: next };
  });
}
export async function meetupAnnouncementRecipients(store, podId, cursor, limit) {
  const saved = await page(store, recipients(podId) + '.json', cursor, limit, isKey);
  const accounts = [];
  for (const { key, value } of saved.items) { const row = recipientRow(value, key); if (row) accounts.push(row); }
  return { accounts, nextCursor: saved.nextCursor };
}
