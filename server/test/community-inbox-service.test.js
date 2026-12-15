import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { Competitions } from '../src/competitions.js';

class MemoryStore extends MemoryAccountHistoryStore {
  calls = [];
  async read(path) { this.calls.push(['read', path]); return structuredClone(await super.read(path)); }
  async update(path, change) {
    this.calls.push(['update', path]); const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current)); const next = change(current);
    this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.calls.push(['page', path]); const prefix = path.slice(0, -5) + '/';
    const rows = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null)
      .map(([key, value]) => ({ key: key.slice(prefix.length, -5), value: structuredClone(value) }))
      .filter(row => cursor === null || (direction === 'asc' ? row.key > cursor : row.key < cursor))
      .sort((a, b) => a.key.localeCompare(b.key) * (direction === 'asc' ? 1 : -1));
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].key : null };
  }
}
const event = n => ({ kind: 'pod-reply', podId: 'pod_private', postId: 'post_' + 'a'.repeat(64),
  replyId: 'comment_' + n.toString(16).padStart(64, '0'), attention: 'quiet' });
const missingId = 'notice_' + '0'.repeat(64);
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const load = async f => new (await import('../src/community-inbox-service.js')).CommunityInboxService({ accountHistory: f.history, inbox: f.inbox });
async function fixture() {
  const store = new MemoryStore(); let serial = 0;
  const history = new AccountHistory({ store, createId: () => 'updates_' + ++serial });
  const a = await history.ensureAccount('alice'), b = await history.ensureAccount('bob');
  return { store, history, a, b, inbox: new CommunityInboxStore({ store, now: () => 1000 }) };
}
function holdAccount(t, f, occurrence = 2) {
  const entered = deferred(), gate = deferred(), read = f.store.read.bind(f.store); let count = 0;
  t.after(() => { gate.release(); f.store.read = read; });
  f.store.read = async path => {
    const snapshot = await read(path);
    if (path === `account-history/verified-progress/${f.a}.json` && ++count === occurrence) { entered.release(); await gate.promise; }
    return snapshot;
  };
  return { entered: entered.promise, release: gate.release };
}
const privateSafe = (error, code, status) => error.code === code && error.status === status
  && !error.message.includes('PRIVATE') && !JSON.stringify(error).includes('PRIVATE');

test('member list reuses bounded owned pages and returns detached metadata without writes or raw fallback', async () => {
  const f = await fixture(), ids = [];
  for (let n = 1; n <= 23; n++) ids.push((await f.inbox.append(f.a, event(n))).id);
  await f.inbox.markRead(f.a, ids[0]); await f.inbox.append(f.b, event(1));
  const deny = () => assert.fail('List wrote, initialized or used raw inbox paging');
  f.history.ensureAccount = f.store.write = f.store.update = f.inbox.list = f.inbox.exportPage = deny;
  const service = await load(f), first = await service.list('alice', f.a);
  const second = await service.list('alice', f.a, { cursor: first.data.nextCursor });
  assert.equal(first.targetAccountId, f.a); assert.equal(first.data.items.length, 20);
  assert.equal(second.data.items.length, 3); assert.equal(second.data.nextCursor, null);
  const items = [...first.data.items, ...second.data.items];
  assert.deepEqual(items.map(row => row.id), ids.sort().reverse());
  assert.equal(items.filter(row => row.read).length, 1);
  for (const row of items) assert.deepEqual(Object.keys(row).sort(), ['attention', 'createdAt', 'id', 'kind', 'podId', 'postId', 'read', 'replyId']);
  assert.doesNotMatch(JSON.stringify(first.data), /schemaVersion|state|recipient_|head|acct_/);
  const originalPod = first.data.items[0].podId; first.data.items[0].podId = 'pod_CHANGED';
  assert.equal((await f.inbox.get(f.a, first.data.items[0].id)).podId, originalPod);
});

test('member marking is monotonic and returns no row or account receipt', async () => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1)), service = await load(f);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(await service.markRead('alice', f.a, { noticeId: saved.id }), undefined);
    assert.deepEqual(await f.inbox.get(f.a, saved.id), { ...saved, read: true });
  }
});

test('Mark all returns only a fixed-account ACK and never retargets another recipient', async () => {
  const f = await fixture(), a = await f.inbox.append(f.a, event(1)), b = await f.inbox.append(f.b, event(2)), service = await load(f);
  assert.equal(await service.markAllRead('alice', f.a, {}), undefined); assert.equal((await f.inbox.get(f.a, a.id)).read, true); assert.equal((await f.inbox.get(f.b, b.id)).read, false);
  await assert.rejects(service.markAllRead('alice', f.b, {}), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(service.markAllRead('alice', f.a, { cursor: null }), { code: 'INBOX_SERVICE_INPUT' });
});

test('owned Updates settings require fixed A, capture one exact SET before waiting and expose defaults without enrollment', async () => {
  const f = await fixture(), service = await load(f), before = structuredClone(f.store.values);
  assert.equal((await service.preferences('alice', f.a)).data.preferences.mode, 'quiet'); assert.deepEqual(f.store.values, before);
  const patch = { mode: 'off' }, pending = service.setPreferences('alice', f.a, patch); patch.mode = 'quiet';
  assert.equal(await pending, undefined); assert.equal((await service.preferences('alice', f.a)).data.preferences.mode, 'off');
  await assert.rejects(service.setPreferences('alice', f.b, { mode: 'quiet' }), { code: 'ACCOUNT_TARGET_CHANGED' });
  assert.equal((await f.inbox.preferences(f.b)).mode, 'quiet');
  for (const value of [{ mode: 'off', ownPostReplies: false }, { mode: 'normal' }, { muted: true }]) await assert.rejects(service.setPreferences('alice', f.a, value), { status: 400 });
});

test('Pod mute does not adopt a leave/rejoin membership while its storage operation waits', async () => {
  const f = await fixture(); let serial = 0;
  const competitions = new Competitions({ store: f.store, createId: () => 'settings_' + ++serial });
  const pod = await competitions.createPod(f.a, { name: 'Settings Pod', displayName: 'Alice' }), invite = await competitions.invite(f.a, 'pod', pod.id);
  await competitions.joinPod(f.b, invite.token, { displayName: 'Bob' });
  const { CommunityInboxService } = await import('../src/community-inbox-service.js'), service = new CommunityInboxService({ accountHistory: f.history, inbox: f.inbox, competitions });
  const entered = deferred(), gate = deferred(), write = f.inbox.setPreferences.bind(f.inbox);
  f.inbox.setPreferences = async (...args) => { entered.release(); await gate.promise; return write(...args); };
  const pending = service.setPreferences('bob', f.b, { podId: pod.id, muted: true }), denied = assert.rejects(pending, { code: 'COMPETITION_ACCESS', status: 403 });
  await entered.promise;
  try { await competitions.podMemberAction(f.b, pod.id, { action: 'leave' }); await competitions.joinPod(f.b, invite.token, { displayName: 'Bob again' }); }
  finally { gate.release(); }
  await denied; assert.equal(await service.setPreferences('bob', f.b, { mode: 'off' }), undefined);
});

test('empty list and missing mark neither allocate recipient state nor imply notice existence', async () => {
  const f = await fixture(), service = await load(f), before = structuredClone(f.store.values);
  f.history.ensureAccount = () => assert.fail('Member service allocated an account');
  assert.deepEqual(await service.list('alice', f.a), { targetAccountId: f.a, data: { items: [], nextCursor: null } });
  assert.equal(await service.markRead('alice', f.a, { noticeId: missingId }), undefined);
  assert.deepEqual(f.store.values, before);
});

test('list and mark require the provided existing account without allocation or B adoption', async () => {
  const f = await fixture(), saved = await f.inbox.append(f.b, event(1)), service = await load(f);
  f.history.ensureAccount = () => assert.fail('Member service allocated an account');
  const start = f.store.calls.length;
  for (const method of ['list', 'markRead']) {
    const call = (subject, target) => service[method](subject, target, method === 'list' ? {} : { noticeId: saved.id });
    await assert.rejects(call('alice', undefined), { code: 'ACCOUNT_TARGET_REQUIRED' });
    await assert.rejects(call('alice', f.b), { code: 'ACCOUNT_TARGET_CHANGED' });
    await assert.rejects(call('missing', f.a), { code: 'ACCOUNT_TARGET_CHANGED' });
  }
  assert.ok(f.store.calls.slice(start).every(([, path]) => !path.startsWith('community-inbox-v1/')));
  assert.equal((await f.inbox.get(f.b, saved.id)).read, false);
});

test('new mark input is one exact enumerable own data field and rejects before account or inbox reads', async () => {
  const f = await fixture(), service = await load(f); let getters = 0;
  const accessor = Object.defineProperty({}, 'noticeId', { enumerable: true, get() { getters++; return missingId; } });
  const hidden = Object.defineProperty({}, 'noticeId', { value: missingId });
  const symbol = { noticeId: missingId, [Symbol('extra')]: true };
  const start = f.store.calls.length;
  for (const input of [undefined, null, [], {}, { noticeId: 'bad' }, { noticeId: missingId, read: false },
    Object.create({ noticeId: missingId }), accessor, hidden, symbol]) {
    await assert.rejects(service.markRead('alice', f.a, input), { code: 'INBOX_SERVICE_INPUT', status: 400 });
  }
  assert.equal(getters, 0); assert.equal(f.store.calls.length, start);
});

test('list preserves the existing strict page and recipient cursor contract', async () => {
  const f = await fixture(); for (let n = 1; n <= 2; n++) await f.inbox.append(f.a, event(n));
  const service = await load(f);
  for (const input of [{ limit: 21 }, { direction: 'desc' }]) {
    await assert.rejects(service.list('alice', f.a, input), { code: 'INBOX_EXPORT_INPUT' });
  }
  const first = await service.list('alice', f.a, { limit: 1 });
  await assert.rejects(service.list('bob', f.b, { cursor: first.data.nextCursor }), { code: 'INBOX_EXPORT_INPUT' });
});

for (const method of ['list', 'markRead']) test(`${method} captures request primitives before held account access`, { timeout: 3000 }, async t => {
  const f = await fixture(), first = await f.inbox.append(f.a, event(1)), second = await f.inbox.append(f.a, event(2));
  const service = await load(f), held = holdAccount(t, f, 1);
  const input = method === 'list' ? { limit: 1 } : { noticeId: first.id };
  const pending = service[method]('alice', f.a, input); await held.entered;
  if (method === 'list') input.limit = 2; else input.noticeId = second.id;
  held.release(); const result = await pending;
  if (method === 'list') assert.equal(result.data.items.length, 1);
  else {
    assert.equal(result, undefined);
    assert.equal((await f.inbox.get(f.a, first.id)).read, true);
    assert.equal((await f.inbox.get(f.a, second.id)).read, false);
  }
});

test('mark captures the validated descriptor value without rereading the input property', async () => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1)), service = await load(f);
  const input = new Proxy({ noticeId: saved.id }, { get() { throw new Error('PRIVATE_INPUT_GET'); } });
  assert.equal(await service.markRead('alice', f.a, input), undefined);
  assert.equal((await f.inbox.get(f.a, saved.id)).read, true);
});

test('member list retains the prepared page fence through final account waits', { timeout: 3000 }, async t => {
  const f = await fixture(); await f.inbox.append(f.a, event(1));
  const service = await load(f), held = holdAccount(t, f), pending = service.list('alice', f.a);
  const denied = assert.rejects(pending, { code: 'INBOX_CLOSED' }); await held.entered;
  try { await f.inbox.eraseAccount(f.a); } finally { held.release(); }
  await denied;
});

for (const phase of ['before', 'during']) test(`member mark rejects recipient closure ${phase} its fenced store operation`, { timeout: 3000 }, async t => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1)), service = await load(f);
  if (phase === 'before') {
    await f.inbox.eraseAccount(f.a);
    await assert.rejects(service.markRead('alice', f.a, { noticeId: saved.id }), { code: 'INBOX_CLOSED' });
    return;
  }
  const entered = deferred(), gate = deferred(), update = f.store.update.bind(f.store); let held = false;
  t.after(() => { gate.release(); f.store.update = update; });
  f.store.update = async (path, change) => {
    if (!held && path.includes('/rows/')) { held = true; entered.release(); await gate.promise; }
    return update(path, change);
  };
  const pending = service.markRead('alice', f.a, { noticeId: saved.id });
  const denied = assert.rejects(pending, { code: 'INBOX_CLOSED' }); await entered.promise;
  try { await f.inbox.eraseAccount(f.a); } finally { gate.release(); }
  await denied;
});

test('confirmed mark can ACK after later inbox-only closure without a new source proof or read', { timeout: 3000 }, async t => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1)), service = await load(f);
  const deny = () => assert.fail('Mark made an unnecessary source read or proof');
  f.inbox.get = f.inbox.list = f.inbox.prepareExportPage = f.inbox.finalizeExportPage = deny;
  const held = holdAccount(t, f), pending = service.markRead('alice', f.a, { noticeId: saved.id });
  await held.entered;
  try { await f.inbox.eraseAccount(f.a); } finally { held.release(); }
  assert.equal(await pending, undefined);
});

for (const method of ['list', 'markRead']) for (const failed of [false, true]) {
  test(`${method} final account replacement wins source failed=${failed}`, { timeout: 3000 }, async t => {
    const f = await fixture(), saved = await f.inbox.append(f.a, event(1));
    if (failed) f.inbox[method === 'list' ? 'prepareExportPage' : 'markRead'] = async () => { throw false; };
    const service = await load(f), held = holdAccount(t, f);
    const pending = service[method]('alice', f.a, method === 'list' ? {} : { noticeId: saved.id });
    const denied = assert.rejects(pending, error => privateSafe(error, 'ACCOUNT_TARGET_CHANGED', 409));
    await held.entered;
    try { await f.history.detachDeletionTarget('alice', f.a); assert.notEqual(await f.history.ensureAccount('alice'), f.a); }
    finally { held.release(); }
    await denied;
  });
}

for (const failed of [false, true]) test(`mark final account failure wins source failed=${failed}`, async () => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1));
  if (failed) f.inbox.markRead = async () => { throw undefined; };
  const available = f.history.isAccountAvailable.bind(f.history); let count = 0;
  f.history.isAccountAvailable = async id => { if (++count === 2) throw new Error('PRIVATE_ACCOUNT'); return available(id); };
  const service = await load(f);
  await assert.rejects(service.markRead('alice', f.a, { noticeId: saved.id }), error => privateSafe(error, 'ACCOUNT_UNAVAILABLE', 503));
});

test('mark sanitizes source failures by phase, including falsy rejections and forged account codes', async () => {
  const f = await fixture(), service = await load(f);
  const getter = Object.defineProperty({}, 'code', { get() { throw new Error('PRIVATE_CODE_GET'); } });
  for (const cause of [undefined, null, false, 0, '', new Error('PRIVATE_SOURCE'), getter,
    { code: 'ACCOUNT_TARGET_CHANGED', status: 409, message: 'PRIVATE_FORGED' }, { code: 'toString' }, { code: '__proto__' }, { code: {} }]) {
    f.inbox.markRead = async () => { throw cause; };
    await assert.rejects(service.markRead('alice', f.a, { noticeId: missingId }), error => privateSafe(error, 'INBOX_SERVICE_UNAVAILABLE', 503));
  }
  for (const [code, status] of [['INBOX_INPUT', 400], ['INBOX_CLOSED', 409], ['INBOX_STORAGE', 503]]) {
    f.inbox.markRead = async () => { throw Object.assign(new Error('PRIVATE_SOURCE'), { code, status: 200, privateData: 'PRIVATE_DATA' }); };
    await assert.rejects(service.markRead('alice', f.a, { noticeId: missingId }), error => privateSafe(error, code, status));
  }
});

test('member service requires the actual prepared inbox and a mark operation', async () => {
  const f = await fixture(), { CommunityInboxService } = await import('../src/community-inbox-service.js');
  assert.throws(() => new CommunityInboxService({ accountHistory: f.history, inbox: {} }), TypeError);
  f.inbox.markRead = undefined;
  assert.throws(() => new CommunityInboxService({ accountHistory: f.history, inbox: f.inbox }), TypeError);
});

test('notice activation marks the owned notice before deriving a fixed-A canonical reply target', async () => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1));
  const selection = { targetAccountId: f.a, data: { selectedReplyId: saved.replyId } };
  const { CommunityInboxService } = await import('../src/community-inbox-service.js');
  const service = new CommunityInboxService({ accountHistory: f.history, inbox: f.inbox, groups: { selectedReply: async (subject, target, input) => {
    assert.equal(subject, 'alice'); assert.equal(target, f.a);
    assert.deepEqual(input, { podId: saved.podId, parentId: saved.postId, replyId: saved.replyId });
    assert.equal((await f.inbox.get(f.a, saved.id)).read, true); return selection;
  } } });
  assert.equal(await service.openNotice('alice', f.a, { noticeId: saved.id }), selection);
  await assert.rejects(service.openNotice('alice', f.a, { noticeId: missingId }), { code: 'INBOX_NOTICE_UNAVAILABLE' });
});

test('activation resolves the source only from a single confirmed read result', async () => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1));
  const { CommunityInboxService } = await import('../src/community-inbox-service.js');
  let opened = 0;
  const service = new CommunityInboxService({ accountHistory: f.history, inbox: f.inbox, groups: {
    selectedReply: async () => { opened++; return saved.replyId; },
  } });
  const open = () => service.openNotice('alice', f.a, { noticeId: saved.id });
  for (let visit = 1; visit <= 2; visit++) {
    const start = f.store.calls.length;
    assert.equal(await open(), saved.replyId);
    assert.equal(opened, visit);
    assert.equal(f.store.calls.slice(start).filter(([, path]) => path.includes('/rows/')).length, 1);
  }
  // A withdrawal observed by the final recipient check invalidates the target.
  f.inbox.markRead = async () => null;
  await assert.rejects(open(), { code: 'INBOX_NOTICE_UNAVAILABLE' });
  assert.equal(opened, 2);
});

test('notice activation preserves a confirmed read when source content is unavailable', async () => {
  const f = await fixture(), saved = await f.inbox.append(f.a, event(1));
  const { CommunityInboxService } = await import('../src/community-inbox-service.js');
  const service = new CommunityInboxService({ accountHistory: f.history, inbox: f.inbox, groups: { selectedReply: async () => {
    throw Object.assign(new Error('Unavailable source'), { code: 'GROUP_CONTENT_UNAVAILABLE', status: 404 });
  } } });
  await assert.rejects(service.openNotice('alice', f.a, { noticeId: saved.id }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.equal((await f.inbox.get(f.a, saved.id)).read, true);
});
