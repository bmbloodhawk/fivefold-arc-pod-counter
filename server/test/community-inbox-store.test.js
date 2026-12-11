import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { ExistingAccountAuthority } from '../src/existing-account-authority.js';

const event = (n = 1, extra = {}) => ({ kind: 'pod-reply', podId: 'pod_private', postId: 'post_' + 'a'.repeat(64),
  replyId: 'comment_' + n.toString(16).padStart(64, '0'), attention: 'quiet', ...extra });
const root = account => 'community-inbox-v1/recipient_' + createHash('sha256').update(account).digest('hex');
function deliveryInput(n = 1, podId = 'pod_private') {
  const postId = 'post_' + 'a'.repeat(64), replyId = 'comment_' + n.toString(16).padStart(64, '0');
  return { workId: 'reply_' + createHash('sha256').update(JSON.stringify({ podId, replyId })).digest('hex'), podId, postId, replyId,
    parentKey: 'i_0000000000001000_' + postId, replyKey: 'i_' + String(1000 + n).padStart(16, '0') + '_' + replyId,
    admission: { globalEpoch: 0, replyEpoch: 0, podEpoch: 0, recipientIdentityId: 'identity_alice', recipientMemberId: 'member_alice', recipientMembershipRevision: 0 } };
}
const load = async (store, now = () => 1000) => new (await import('../src/community-inbox-store.js')).CommunityInboxStore({ store, now });
class MemoryStore {
  values = new Map(); calls = [];
  async read(path) { this.calls.push(['read', path]); return structuredClone(this.values.get(path) ?? null); }
  async update(path, change) {
    this.calls.push(['update', path]);
    const current = this.values.get(path) ?? null;
    change(structuredClone(current));
    const next = change(structuredClone(current));
    this.values.set(path, structuredClone(next));
    return structuredClone(next);
  }
  async page(path, { limit, cursor, direction }) {
    this.calls.push(['page', path, { limit, cursor, direction }]);
    const prefix = path.slice(0, -5) + '/';
    const rows = [...this.values].filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key: key.slice(prefix.length, -5), value: structuredClone(value) }))
      .filter(row => cursor === null || (direction === 'asc' ? row.key > cursor : row.key < cursor))
      .sort((a, b) => a.key.localeCompare(b.key) * (direction === 'asc' ? 1 : -1));
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].key : null };
  }
}

test('inbox preferences default quietly without enrolling a recipient or allocating state', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  const preferences = await inbox.preferences('acct_A');
  assert.deepEqual(preferences, { mode: 'quiet', ownPostReplies: true, globalEpoch: 0, replyEpoch: 0, pods: {} });
  preferences.mode = 'off'; assert.equal((await inbox.preferences('acct_A')).mode, 'quiet'); assert.equal(memory.values.size, 0);
});

test('inbox preferences use field-specific monotonic epochs and preserve legacy visible notices', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), saved = await inbox.append('acct_A', event()); await inbox.markRead('acct_A', saved.id);
  await inbox.setPreferences('acct_A', { mode: 'off' }); await inbox.setPreferences('acct_A', { mode: 'off' });
  await inbox.setPreferences('acct_A', { ownPostReplies: false }); await inbox.setPreferences('acct_A', { podId: 'pod_private', muted: true });
  await inbox.setPreferences('acct_A', { podId: 'pod_other', muted: true });
  const changed = await inbox.setPreferences('acct_A', { mode: 'quiet' });
  assert.equal(changed.globalEpoch, 2); assert.equal(changed.replyEpoch, 1); assert.equal(changed.pods.pod_private.epoch, 1);
  assert.equal(changed.pods.pod_other.epoch, 1); assert.equal((await inbox.get('acct_A', saved.id)).read, true);
  await inbox.append('acct_A', event(2)); assert.deepEqual(await inbox.preferences('acct_A'), changed);
});

test('preferences-only recipient erasure removes settings and permanently fences late mutations', async () => {
  const memory = new MemoryStore(), inbox = await load(memory); await inbox.setPreferences('acct_A', { mode: 'off' });
  assert.deepEqual(await inbox.eraseAccount('acct_A'), { erased: true });
  await assert.rejects((await load(memory)).setPreferences('acct_A', { mode: 'quiet' }), { code: 'INBOX_CLOSED' });
  await assert.rejects(inbox.preferences('acct_A'), { code: 'INBOX_CLOSED' });
  assert.deepEqual(memory.values.get(root('acct_A') + '/head.json'), { schemaVersion: 1, state: 'closed' });
});

test('inbox preferences reject malformed patches before storage and normalize native empty-map omission', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  for (const input of [{}, { mode: 'normal' }, { mode: 'off', ownPostReplies: false }, { podId: 'pod_private' }, { muted: true }, { podId: 'bad', muted: true }]) {
    await assert.rejects(inbox.setPreferences('acct_A', input), { code: 'INBOX_INPUT' });
  }
  assert.equal(memory.calls.length, 0);
  memory.values.set(root('acct_A') + '/head.json', { schemaVersion: 2, state: 'active', preferences: { mode: 'off', ownPostReplies: true, globalEpoch: 1, replyEpoch: 0 } });
  assert.deepEqual(await inbox.preferences('acct_A'), { mode: 'off', ownPostReplies: true, globalEpoch: 1, replyEpoch: 0, pods: {} });
  assert.deepEqual(await inbox.list('acct_A'), { items: [], nextCursor: null });
});

test('registered delivery remains invisible to get/read/list until its policy-fenced visibility ACK', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), reserved = await inbox.reserveDelivery('acct_A', deliveryInput());
  assert.equal(reserved.accepted, true); assert.equal(await inbox.get('acct_A', reserved.id), null); assert.equal(await inbox.markRead('acct_A', reserved.id), null);
  await inbox.materializeDelivery(reserved.recipientKey, reserved.id, deliveryInput().workId, reserved.reservationDigest);
  assert.deepEqual(await inbox.list('acct_A'), { items: [], nextCursor: null });
  assert.equal(await inbox.makeDeliveryVisible(reserved.recipientKey, reserved.id, deliveryInput().workId, reserved.reservationDigest), true);
  assert.equal((await inbox.get('acct_A', reserved.id)).read, false); await inbox.markRead('acct_A', reserved.id);
  await inbox.materializeDelivery(reserved.recipientKey, reserved.id, deliveryInput().workId, reserved.reservationDigest);
  assert.equal((await inbox.get('acct_A', reserved.id)).read, true);
});

test('Mark all freezes visible items across unseen pages while pending and unwritten legacy rows remain unread', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), saved = [];
  for (let n = 1; n <= 26; n++) saved.push(await inbox.append('acct_A', event(n)));
  const missing = saved.pop(), missingPath = root('acct_A') + '/rows/' + 'i_0000000000001000_' + missing.id + '.json'; memory.values.delete(missingPath);
  const pending = [];
  for (const [n, stamp] of [[100, 500], [101, 1000]]) {
    const input = deliveryInput(n); input.replyKey = 'i_' + String(stamp).padStart(16, '0') + '_' + input.replyId;
    const slot = await inbox.reserveDelivery('acct_A', input); await inbox.materializeDelivery(slot.recipientKey, slot.id, input.workId, slot.reservationDigest); pending.push({ input, slot });
  }
  const proof = await inbox.prepareExportPage('acct_A'), start = memory.calls.length;
  assert.equal(await inbox.markAllRead('acct_A'), undefined);
  assert.equal(memory.calls.slice(start).filter(([op]) => op === 'update').length, 1);
  assert.ok((await inbox.finalizeExportPage('acct_A', proof)).items.every(row => row.read === false));
  for (const row of saved) assert.equal((await inbox.get('acct_A', row.id)).read, true);
  assert.equal(await inbox.get('acct_A', missing.id), null);
  assert.equal((await inbox.append('acct_A', event(26))).read, false);
  for (const { input, slot } of pending) { await inbox.makeDeliveryVisible(slot.recipientKey, slot.id, input.workId, slot.reservationDigest); assert.equal((await inbox.get('acct_A', slot.id)).read, false); }
  const first = await inbox.exportPage('acct_A'), rest = await inbox.exportPage('acct_A', { cursor: first.nextCursor });
  assert.equal([...first.items, ...rest.items].filter(row => row.read).length, 25);
});

test('Mark all conditional retries cannot expand the frozen set to a newly visible equal-time item', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), first = deliveryInput(1), second = deliveryInput(2);
  second.replyKey = 'i_0000000000001001_' + second.replyId;
  const a = await inbox.reserveDelivery('acct_A', first), b = await inbox.reserveDelivery('acct_A', second);
  for (const [input, slot] of [[first, a], [second, b]]) await inbox.materializeDelivery(slot.recipientKey, slot.id, input.workId, slot.reservationDigest);
  await inbox.makeDeliveryVisible(a.recipientKey, a.id, first.workId, a.reservationDigest);
  const update = memory.update.bind(memory); let retried = false;
  memory.update = async (path, change) => {
    if (!retried && path.endsWith('/head.json')) {
      retried = true; change(structuredClone(memory.values.get(path)));
      const current = memory.values.get(path); current.notices[b.id].phase = 'visible';
    }
    return update(path, change);
  };
  await inbox.markAllRead('acct_A'); assert.equal(retried, true);
  assert.equal((await inbox.get('acct_A', a.id)).read, true); assert.equal((await inbox.get('acct_A', b.id)).read, false);
});

test('Off and per-Pod epoch changes suppress pending visibility without altering old read state', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), old = await inbox.append('acct_A', event(99)); await inbox.markRead('acct_A', old.id);
  const pending = await inbox.reserveDelivery('acct_A', deliveryInput()); await inbox.materializeDelivery(pending.recipientKey, pending.id, deliveryInput().workId, pending.reservationDigest);
  await inbox.setPreferences('acct_A', { mode: 'off' }); await inbox.setPreferences('acct_A', { mode: 'quiet' });
  assert.equal(await inbox.makeDeliveryVisible(pending.recipientKey, pending.id, deliveryInput().workId, pending.reservationDigest), false);
  assert.equal(await inbox.get('acct_A', pending.id), null); assert.equal((await inbox.get('acct_A', old.id)).read, true);
});

test('per-Pod replies suppress old work without changing another Pod or retained items', async () => {
  let now = 1002;
  const memory = new MemoryStore(), inbox = await load(memory, () => now), account = 'acct_A';
  const previous = await inbox.append(account, event(99)); await inbox.markRead(account, previous.id);
  const input = deliveryInput(), pending = await inbox.reserveDelivery(account, input);
  await inbox.materializeDelivery(pending.recipientKey, pending.id, input.workId, pending.reservationDigest);

  await inbox.setPreferences(account, { podId: input.podId, ownPostReplies: false });
  assert.deepEqual(await inbox.reserveDelivery(account, deliveryInput(3)), { accepted: false });
  assert.equal((await inbox.reserveDelivery(account, deliveryInput(3, 'pod_other'))).accepted, true);
  now = 1004;
  const enabled = await inbox.setPreferences(account, { podId: input.podId, ownPostReplies: true });
  assert.equal(enabled.pods[input.podId].epoch, 0);
  assert.equal(await inbox.makeDeliveryVisible(pending.recipientKey, pending.id, input.workId, pending.reservationDigest), false);

  const beforeChange = deliveryInput(4), fresh = deliveryInput(5);
  for (const request of [beforeChange, fresh]) request.admission.podEpoch = 2;
  assert.deepEqual(await inbox.reserveDelivery(account, beforeChange), { accepted: false });
  const freshSlot = await inbox.reserveDelivery(account, fresh);
  assert.equal(freshSlot.accepted, true);

  await inbox.setPreferences(account, { podId: input.podId, muted: true });
  await inbox.setPreferences(account, { podId: input.podId, muted: false });
  assert.equal(await inbox.makeDeliveryVisible(freshSlot.recipientKey, freshSlot.id, fresh.workId, freshSlot.reservationDigest), false);

  await inbox.setPreferences(account, { ownPostReplies: false });
  const globallyStopped = deliveryInput(6);
  globallyStopped.admission.replyEpoch = 1; globallyStopped.admission.podEpoch = 4;
  assert.deepEqual(await inbox.reserveDelivery(account, globallyStopped), { accepted: false });
  assert.equal((await inbox.get(account, previous.id)).read, true);
  assert.equal(await inbox.get(account, pending.id), null);
});

test('delivery state export describes registered pending work without raw routing or identity metadata', async () => {
  const memory = new MemoryStore(), inbox = await load(memory); await inbox.reserveDelivery('acct_A', deliveryInput());
  const proof = await inbox.prepareExportState('acct_A'), state = await inbox.finalizeExportState('acct_A', proof);
  assert.equal(state.deliveryOperations.length, 1); assert.equal(state.deliveryOperations[0].state, 'pending');
  assert.doesNotMatch(JSON.stringify(state), /workId|recipientKey|replyKey|parentKey|Identity|Member/);
});

test('per-notice cancellation advances through terminal physical rows without resurfacing them', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), reserved = await inbox.reserveDelivery('acct_A', deliveryInput());
  await inbox.materializeDelivery(reserved.recipientKey, reserved.id, deliveryInput().workId, reserved.reservationDigest);
  await inbox.makeDeliveryVisible(reserved.recipientKey, reserved.id, deliveryInput().workId, reserved.reservationDigest);
  await inbox.cancelDeliveryByKey(reserved.recipientKey, reserved.id, deliveryInput().workId);
  assert.deepEqual(await inbox.list('acct_A'), { items: [], nextCursor: null });
  await assert.rejects(inbox.materializeDelivery(reserved.recipientKey, reserved.id, deliveryInput().workId, reserved.reservationDigest), { code: 'INBOX_CLOSED' });
});

test('friendly source erasure closes the exact row while recipient account cleanup is paused', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), account = 'acct_A', podId = 'pod_private';
  const { friendlyChallengePreference } = await import('../src/community-inbox-store.js');
  const membership = { id: 'member_alice', revision: 1 };
  const preferences = await inbox.setPreferences(account, { podId, friendlyChallenges: true }, membership);
  await inbox.deliverFriendlyChallenge(account, { kind: 'pod-friendly-challenge', podId, challengeId: 'challenge_' + 'a'.repeat(64), attention: 'quiet' },
    1000, membership, friendlyChallengePreference(preferences, podId, membership.id, membership.revision), async () => true);
  const [{ id }] = (await inbox.list(account)).items;
  const base = root(account), path = base + '/rows/i_0000000000001000_' + id + '.json';
  const update = memory.update.bind(memory);
  let interrupted = false;
  memory.update = async (target, change) => {
    if (target === path && !interrupted) { interrupted = true; throw new Error('Recipient cleanup paused before its row write.'); }
    return update(target, change);
  };
  await assert.rejects(inbox.eraseAccount(account), { code: 'INBOX_STORAGE' });
  const closing = structuredClone(memory.values.get(base + '/head.json'));
  assert.equal(closing.state, 'closing');
  assert.equal(memory.values.get(path).kind, 'pod-friendly-challenge');
  await inbox.eraseFriendlyChallenge(base.slice(-64), id);
  assert.deepEqual(memory.values.get(path), { schemaVersion: 1, state: 'closed' });
  assert.deepEqual(memory.values.get(base + '/head.json'), closing);
  assert.deepEqual(await inbox.eraseAccount(account), { erased: true });
});

test('metadata-only append is stable across independent retries and read marks; outputs are detached', async () => {
  const memory = new MemoryStore(), left = await load(memory), right = await load(memory, () => 2000);
  const saved = await left.append('acct_A', event());
  assert.match(saved.id, /^notice_[a-f0-9]{64}$/);
  assert.equal(saved.createdAt, 1000); assert.equal(saved.read, false);
  const read = await right.markRead('acct_A', saved.id);
  assert.equal(read.read, true);
  assert.deepEqual(await right.append('acct_A', event()), read);
  saved.podId = 'pod_MUTATED'; read.read = false;
  assert.equal((await left.get('acct_A', read.id)).read, true);
  assert.equal((await left.get('acct_A', read.id)).podId, 'pod_private');
  const foreign = await left.append('acct_B', event());
  assert.notEqual(foreign.id, read.id);
  assert.equal(await left.get('acct_B', read.id), null);
  assert.equal(await left.markRead('acct_B', read.id), null);
  await assert.rejects(right.append('acct_A', event(1, { attention: 'normal' })), { code: 'INBOX_CONFLICT' });
  assert.ok(!JSON.stringify([...memory.values]).includes('acct_A'));
});

test('chronological pages use stable equal-time order and recipient-bound cursors, with read-only export', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  const rows = [];
  for (let n = 1; n <= 25; n++) rows.push(await inbox.append('acct_A', event(n)));
  const first = await inbox.list('acct_A');
  assert.equal(first.items.length, 20); assert.ok(first.nextCursor);
  const second = await inbox.list('acct_A', { cursor: first.nextCursor });
  assert.equal(second.items.length, 5); assert.equal(second.nextCursor, null);
  assert.deepEqual([...first.items, ...second.items].map(row => row.id), rows.map(row => row.id).sort().reverse());
  await assert.rejects(inbox.list('acct_B', { cursor: first.nextCursor }), { code: 'INBOX_INPUT' });
  await assert.rejects(inbox.list('acct_A', { cursor: first.nextCursor, direction: 'asc' }), { code: 'INBOX_INPUT' });
  const before = memory.calls.length;
  assert.deepEqual(await inbox.exportPage('acct_A'), first);
  assert.ok(memory.calls.slice(before).every(([method]) => method !== 'update'));
  assert.ok(memory.calls.every(([, path]) => path !== root('acct_A') + '.json'));
  assert.ok(memory.calls.filter(([method]) => method === 'page').every(([, , options]) => options.limit <= 20));
});

test('missing reads allocate nothing, input is strict and attention is explicit', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  assert.deepEqual(await inbox.list('acct_A'), { items: [], nextCursor: null });
  assert.equal(await inbox.get('acct_A', 'notice_' + '0'.repeat(64)), null);
  assert.equal(memory.values.size, 0);
  for (const input of [event(1, { text: 'PRIVATE' }), event(1, { attention: undefined }), event(1, { postId: '../x' }),
    event(1, { replyId: 'post_' + 'a'.repeat(64) }), event(1, { kind: 'mention' })]) {
    await assert.rejects(inbox.append('acct_A', input), { code: 'INBOX_INPUT' });
  }
  for (const options of [{ limit: 0 }, { limit: 21 }, { cursor: 'bad' }, { extra: true }]) {
    await assert.rejects(inbox.list('acct_A', options), { code: 'INBOX_INPUT' });
  }
  await assert.rejects(inbox.append('../account', event()), { code: 'INBOX_INPUT' });
  assert.equal(memory.values.size, 0);
});

test('capture input before asynchronous registration; retry conflicts cannot alter first attention/time', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  const input = event(), original = memory.update.bind(memory); let changed = false;
  memory.update = async (path, change) => {
    if (!changed) { changed = true; input.podId = 'pod_later'; input.attention = 'normal'; }
    return original(path, change);
  };
  const saved = await inbox.append('acct_A', input);
  assert.equal(saved.podId, 'pod_private'); assert.equal(saved.attention, 'quiet');
});

test('capacity is explicit and never evicts existing read state or registers a rejected event', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  let first;
  for (let n = 1; n <= 256; n++) { const row = await inbox.append('acct_A', event(n)); first ??= row; }
  await inbox.markRead('acct_A', first.id);
  await assert.rejects(inbox.append('acct_A', event(257)), { code: 'INBOX_LIMIT' });
  assert.equal((await inbox.get('acct_A', first.id)).read, true);
  assert.equal((await inbox.append('acct_A', event(1))).read, true);
  assert.equal(Object.keys(memory.values.get(root('acct_A') + '/head.json').notices).length, 256);
});

test('resumable bounded erasure fences every row, including corrupt payloads, and permanently closes absent accounts', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  for (let n = 1; n <= 23; n++) await inbox.append('acct_A', event(n));
  const rowPath = [...memory.values.keys()].find(path => path.includes('/rows/'));
  memory.values.set(rowPath, { broken: 'PRIVATE' });
  await assert.rejects(inbox.list('acct_A'), { code: 'INBOX_STORAGE' });
  assert.deepEqual(await inbox.eraseAccount('acct_A'), { erased: false });
  const fresh = await load(memory);
  await assert.rejects(fresh.list('acct_A'), { code: 'INBOX_CLOSED' });
  assert.deepEqual(await fresh.eraseAccount('acct_A'), { erased: true });
  assert.deepEqual(await fresh.eraseAccount('acct_A'), { erased: true });
  assert.deepEqual(memory.values.get(root('acct_A') + '/head.json'), { schemaVersion: 1, state: 'closed' });
  assert.ok([...memory.values].filter(([path]) => path.includes('/rows/')).every(([, row]) => row.state === 'closed' && Object.keys(row).length === 2));
  assert.deepEqual(await fresh.eraseAccount('acct_B'), { erased: true });
  await assert.rejects(fresh.append('acct_B', event()), { code: 'INBOX_CLOSED' });
});

test('unknown/falsy storage failures stay errors and a final closed head wins stale row results/errors', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  const saved = await inbox.append('acct_A', event()), original = memory.read.bind(memory);
  for (const outcome of [null, false, undefined]) {
    memory.read = async path => { if (path.includes('/rows/')) throw outcome; return original(path); };
    await assert.rejects(inbox.get('acct_A', saved.id), { code: 'INBOX_STORAGE' });
  }
  memory.read = async path => {
    if (path.includes('/rows/')) { await inbox.eraseAccount('acct_A'); throw new Error('PRIVATE_FAILURE'); }
    return original(path);
  };
  await assert.rejects(inbox.get('acct_A', saved.id), { code: 'INBOX_CLOSED' });
});

test('row key/hash/registration corruption and a disappeared final head remain storage failures', async () => {
  for (const mutate of [row => ({ ...row, podId: 'pod_other' }), row => ({ ...row, createdAt: row.createdAt + 1 }),
    row => ({ ...row, attention: 'normal' }), row => ({ ...row, read: 'false' }), row => ({ ...row, text: 'PRIVATE' })]) {
    const memory = new MemoryStore(), inbox = await load(memory), saved = await inbox.append('acct_A', event());
    const path = [...memory.values.keys()].find(path => path.includes('/rows/'));
    memory.values.set(path, mutate(memory.values.get(path)));
    await assert.rejects(inbox.get('acct_A', saved.id), { code: 'INBOX_STORAGE' });
    await assert.rejects(inbox.list('acct_A'), { code: 'INBOX_STORAGE' });
    assert.deepEqual(await inbox.eraseAccount('acct_A'), { erased: true });
  }
  const memory = new MemoryStore(), inbox = await load(memory), saved = await inbox.append('acct_A', event());
  const original = memory.read.bind(memory);
  memory.read = async path => {
    const result = await original(path);
    if (path.includes('/rows/')) memory.values.delete(root('acct_A') + '/head.json');
    return result;
  };
  await assert.rejects(inbox.get('acct_A', saved.id), { code: 'INBOX_STORAGE' });
});

test('unconfirmed updates and invalid pages fail instead of inventing successful notice state', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  memory.update = async () => null;
  await assert.rejects(inbox.append('acct_A', event()), { code: 'INBOX_STORAGE' });
  const valid = new MemoryStore(), other = await load(valid), saved = await other.append('acct_A', event());
  for (const page of [{ items: [], nextCursor: 'invalid' }, { items: [{ key: 'bad', value: saved }], nextCursor: null },
    { items: [], nextCursor: null, complete: true }]) {
    valid.page = async () => page;
    await assert.rejects(other.list('acct_A'), { code: 'INBOX_STORAGE' });
  }
});

const cursorAfter = after => 'ci1.' + Buffer.from(JSON.stringify({
  recipientKey: createHash('sha256').update('acct_A').digest('hex'), direction: 'desc', after,
})).toString('base64url');

test('cursor after rejects a canonical array position as INBOX_INPUT before storage', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  const after = 'i_0000000000001000_notice_' + '0'.repeat(64);
  await assert.rejects(inbox.list('acct_A', { cursor: cursorAfter([after]) }), { code: 'INBOX_INPUT' });
  assert.equal(memory.calls.length, 0);
});

test('cursor after rejects an object position as INBOX_INPUT without raw coercion errors', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  await assert.rejects(inbox.list('acct_A', { cursor: cursorAfter({ toString: 'invalid' }) }), { code: 'INBOX_INPUT' });
  assert.equal(memory.calls.length, 0);
});

test('sparse adapter pages reject skipped positions as INBOX_STORAGE', async () => {
  const memory = new MemoryStore(), inbox = await load(memory);
  await inbox.append('acct_A', event());
  memory.page = async () => ({ items: new Array(1), nextCursor: null });
  await assert.rejects(inbox.list('acct_A'), { code: 'INBOX_STORAGE' });
});

const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
async function exportFixture(t, populated) {
  const backing = new MemoryAccountHistoryStore(), entered = deferred(), gate = deferred();
  let progressPath, progressReads = 0, armed = false;
  t.after(() => gate.release());
  const accountStore = {
    async read(path) {
      const snapshot = structuredClone(await backing.read(path));
      if (armed && path === progressPath && ++progressReads === 2) { entered.release(); await gate.promise; }
      return snapshot;
    },
    write: (...args) => backing.write(...args), update: (...args) => backing.update(...args),
  };
  const history = new AccountHistory({ store: accountStore, createId: () => 'export_fixture' });
  const accountId = await history.ensureAccount('provider');
  progressPath = `account-history/verified-progress/${accountId}.json`;
  const memory = new MemoryStore(), inbox = await load(memory);
  if (populated) await inbox.append(accountId, event());
  return { history, memory, inbox, accountId, entered, gate, arm: () => { armed = true; },
    authority: new ExistingAccountAuthority({ accountHistory: history }), accountCompleted: false };
}
async function preparedAfterAccount(f) {
  const completed = await f.authority.run('provider', f.accountId, {}, owner => f.inbox.prepareExportPage(owner));
  f.accountCompleted = true;
  return f.inbox.finalizeExportPage(completed.accountId, completed.data);
}

for (const mode of ['populated', 'empty', 'reserved', 'false', 'undefined', 'private']) {
  test(`prepared export observes real account-first closure after final account await: ${mode}`, { timeout: 3000 }, async t => {
    const f = await exportFixture(t, mode !== 'empty' && mode !== 'reserved');
    if (mode === 'reserved') {
      const update = f.memory.update.bind(f.memory);
      f.memory.update = async (path, change) => { if (path.includes('/rows/')) throw false; return update(path, change); };
      await assert.rejects(f.inbox.append(f.accountId, event()), { code: 'INBOX_STORAGE' });
      f.memory.update = update;
    }
    if (['false', 'undefined', 'private'].includes(mode)) f.memory.page = async () => {
      throw mode === 'false' ? false : mode === 'undefined' ? undefined : new Error('PRIVATE_SOURCE_FAILURE');
    };
    f.arm(); const pending = preparedAfterAccount(f), denied = assert.rejects(pending, { code: 'INBOX_CLOSED' });
    await f.entered.promise;
    const pageQueries = f.memory.calls.filter(([method]) => method === 'page').length;
    try {
      assert.deepEqual(await f.history.closeDeletionTarget(f.accountId), { targetAccountId: f.accountId, closed: true });
      assert.deepEqual(await f.inbox.eraseAccount(f.accountId), { erased: true });
      assert.equal(await f.history.existingAccount('provider'), f.accountId);
    } finally { f.gate.release(); }
    await denied; assert.equal(f.accountCompleted, true);
    assert.equal(await f.history.isAccountAvailable(f.accountId), false);
    assert.equal(f.memory.calls.filter(([method]) => method === 'page').length, pageQueries);
  });
}

for (const mode of ['populated', 'existing-empty', 'failed']) {
  test(`prepared export remembers a nonnull head that disappears during final account wait: ${mode}`, { timeout: 3000 }, async t => {
    const f = await exportFixture(t, true);
    if (mode === 'existing-empty') f.memory.page = async () => ({ items: [], nextCursor: null });
    if (mode === 'failed') f.memory.page = async () => { throw undefined; };
    f.arm(); const pending = preparedAfterAccount(f), denied = assert.rejects(pending, { code: 'INBOX_STORAGE' });
    await f.entered.promise;
    try { f.memory.values.delete(root(f.accountId) + '/head.json'); } finally { f.gate.release(); }
    await denied; assert.equal(f.accountCompleted, true);
  });
}

test('prepared export proofs are opaque, store/recipient bound, one-use and return a detached selected snapshot', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), other = await load(memory);
  const saved = await inbox.append('acct_A', event()), proof = await inbox.prepareExportPage('acct_A');
  assert.equal(Object.isFrozen(proof), true); assert.deepEqual(Reflect.ownKeys(proof), []);
  for (const forged of [{}, structuredClone(proof), null]) await assert.rejects(inbox.finalizeExportPage('acct_A', forged), { code: 'INBOX_INPUT' });
  await assert.rejects(other.finalizeExportPage('acct_A', proof), { code: 'INBOX_INPUT' });
  await assert.rejects(inbox.finalizeExportPage('acct_B', proof), { code: 'INBOX_INPUT' });
  await inbox.markRead('acct_A', saved.id);
  const before = memory.calls.length;
  memory.page = async () => assert.fail('Finalization queried another payload page');
  const page = await inbox.finalizeExportPage('acct_A', proof);
  assert.equal(page.items[0].read, false, 'The export retains its prepared snapshot, not a later payload reread');
  assert.deepEqual(memory.calls.slice(before), [['read', root('acct_A') + '/head.json']]);
  page.items[0].podId = 'pod_MUTATED';
  assert.equal((await inbox.get('acct_A', saved.id)).podId, 'pod_private');
  await assert.rejects(inbox.finalizeExportPage('acct_A', proof), { code: 'INBOX_INPUT' });
});

test('prepared export consumes a valid proof before awaiting and keeps it consumed after failed finalization', async t => {
  const memory = new MemoryStore(), inbox = await load(memory);
  await inbox.append('acct_A', event()); const proof = await inbox.prepareExportPage('acct_A');
  const entered = deferred(), gate = deferred(), read = memory.read.bind(memory); t.after(() => gate.release());
  memory.read = async path => { const snapshot = await read(path); entered.release(); await gate.promise; return snapshot; };
  const first = inbox.finalizeExportPage('acct_A', proof); await entered.promise;
  await assert.rejects(inbox.finalizeExportPage('acct_A', proof), { code: 'INBOX_INPUT' });
  gate.release(); assert.equal((await first).items.length, 1); memory.read = read;
  const doomed = await inbox.prepareExportPage('acct_A'); await inbox.eraseAccount('acct_A');
  await assert.rejects(inbox.finalizeExportPage('acct_A', doomed), { code: 'INBOX_CLOSED' });
  await assert.rejects(inbox.finalizeExportPage('acct_A', doomed), { code: 'INBOX_INPUT' });
});

test('prepared export captures options before I/O and validates arguments without storage', async () => {
  const memory = new MemoryStore(), inbox = await load(memory), input = { limit: 1 };
  for (let n = 1; n <= 3; n++) await inbox.append('acct_A', event(n));
  const read = memory.read.bind(memory);
  memory.read = async path => { input.limit = 21; input.cursor = 'invalid'; return read(path); };
  const proof = await inbox.prepareExportPage('acct_A', input);
  assert.equal((await inbox.finalizeExportPage('acct_A', proof)).items.length, 1);
  const before = memory.calls.length;
  await assert.rejects(inbox.prepareExportPage('../account'), { code: 'INBOX_INPUT' });
  await assert.rejects(inbox.prepareExportPage('acct_A', { limit: 21 }), { code: 'INBOX_INPUT' });
  assert.equal(memory.calls.length, before);
});

test('prepared export preserves stored source failures, empty absence and registration progress without writes', async () => {
  for (const failure of [false, undefined, new Error('PRIVATE_SOURCE_FAILURE')]) {
    const memory = new MemoryStore(), inbox = await load(memory); await inbox.append('acct_A', event());
    memory.page = async () => { throw failure; };
    const before = memory.calls.length, proof = await inbox.prepareExportPage('acct_A');
    await assert.rejects(inbox.finalizeExportPage('acct_A', proof), error => error.code === 'INBOX_STORAGE' && !error.message.includes('PRIVATE'));
    assert.ok(memory.calls.slice(before).every(([method]) => method === 'read'));
  }
  const memory = new MemoryStore(), inbox = await load(memory), empty = await inbox.prepareExportPage('acct_absent');
  assert.deepEqual(await inbox.finalizeExportPage('acct_absent', empty), { items: [], nextCursor: null });
  assert.equal(memory.values.size, 0);
  const first = await inbox.append('acct_A', event(1)); await inbox.append('acct_A', event(2));
  const proof = await inbox.prepareExportPage('acct_A');
  delete memory.values.get(root('acct_A') + '/head.json').notices[first.id];
  await assert.rejects(inbox.finalizeExportPage('acct_A', proof), { code: 'INBOX_STORAGE' });
});

test('prepared export interleaved A and B preparations retain independent per-invocation head witnesses', async t => {
  const memory = new MemoryStore(), inbox = await load(memory);
  const a = await inbox.append('acct_A', event()), b = await inbox.append('acct_B', event());
  const entered = deferred(), gate = deferred(), page = memory.page.bind(memory); t.after(() => gate.release());
  memory.page = async (path, options) => {
    if (path === root('acct_A') + '/rows.json') { entered.release(); await gate.promise; }
    return page(path, options);
  };
  const pendingA = inbox.prepareExportPage('acct_A'); await entered.promise;
  const proofB = await inbox.prepareExportPage('acct_B');
  gate.release(); const proofA = await pendingA;
  assert.deepEqual((await inbox.finalizeExportPage('acct_B', proofB)).items.map(row => row.id), [b.id]);
  assert.deepEqual((await inbox.finalizeExportPage('acct_A', proofA)).items.map(row => row.id), [a.id]);
});
