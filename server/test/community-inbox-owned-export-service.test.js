import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { AccountHistory, MemoryAccountHistoryStore, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { competitionStoreForEnvironment } from '../src/competitions.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

class MemoryStore extends MemoryAccountHistoryStore {
  calls = [];
  async read(path) { this.calls.push(['read', path]); return structuredClone(await super.read(path)); }
  async update(path, change) {
    this.calls.push(['update', path]); const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current)); const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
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
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
const load = async (history, inbox) => new (await import('../src/community-inbox-owned-export-service.js')).CommunityInboxOwnedExportService({ accountHistory: history, inbox });
async function fixture() {
  const store = new MemoryStore(); let serial = 0;
  const history = new AccountHistory({ store, createId: () => 'export_' + ++serial });
  const a = await history.ensureAccount('alice'), b = await history.ensureAccount('bob');
  const inbox = new CommunityInboxStore({ store, now: () => 1000 });
  return { store, history, a, b, inbox, service: () => load(history, inbox) };
}
function holdFinalAccount(t, f) {
  const entered = deferred(), gate = deferred(), read = f.store.read.bind(f.store); let count = 0;
  t.after(() => { gate.release(); f.store.read = read; });
  f.store.read = async path => {
    const snapshot = await read(path);
    if (path === `account-history/verified-progress/${f.a}.json` && ++count === 2) { entered.release(); await gate.promise; }
    return snapshot;
  };
  return { entered: entered.promise, release: gate.release };
}

test('owned inbox state export includes preferences-only state without writes or identifiers', async () => {
  const f = await fixture(); await f.inbox.setPreferences(f.a, { mode: 'off' }); await f.inbox.setPreferences(f.a, { podId: 'pod_private', muted: true });
  const service = await f.service(), before = structuredClone(f.store.values);
  const value = await service.exportStatePage('alice', f.a);
  assert.equal(value.targetAccountId, f.a); assert.equal(value.data.preferences.mode, 'off'); assert.equal(value.data.preferences.pods.pod_private.muted, true);
  assert.deepEqual(value.data.deliveryOperations, []); assert.equal(value.data.nextCursor, null); assert.deepEqual(f.store.values, before);
  assert.doesNotMatch(JSON.stringify(value.data), /recipient_|workId|ownerId|memberId|identityId/);
});

test('owned inbox state export finalizes preferences after the last account wait and closure', { timeout: 3000 }, async t => {
  const f = await fixture(); await f.inbox.setPreferences(f.a, { mode: 'off' });
  const service = await f.service(), held = holdFinalAccount(t, f);
  const pending = service.exportStatePage('alice', f.a), denied = assert.rejects(pending, { code: 'INBOX_CLOSED' });
  await held.entered; try { await f.inbox.eraseAccount(f.a); } finally { held.release(); }
  await denied;
});

test('owned inbox operational state pages are independently bounded and recipient-bound', async () => {
  const f = await fixture();
  for (let n = 1; n <= 3; n++) {
    const source = event(n), { podId, postId, replyId } = source;
    await f.inbox.reserveDelivery(f.a, { podId, postId, replyId, workId: 'reply_' + createHash('sha256').update(JSON.stringify({ podId, replyId })).digest('hex'),
      parentKey: 'i_0000000000001000_' + postId, replyKey: 'i_' + String(1000 + n).padStart(16, '0') + '_' + replyId,
      admission: { globalEpoch: 0, replyEpoch: 0, podEpoch: 0, recipientIdentityId: 'identity_alice', recipientMemberId: 'member_alice', recipientMembershipRevision: 0 } });
  }
  const service = await f.service(), first = await service.exportStatePage('alice', f.a, { limit: 2 });
  const second = await service.exportStatePage('alice', f.a, { limit: 2, cursor: first.data.nextCursor });
  assert.equal(first.data.deliveryOperations.length, 2); assert.match(first.data.nextCursor, /^cio1\./); assert.equal(second.data.deliveryOperations.length, 1);
  assert.equal(second.data.nextCursor, null); assert.doesNotMatch(JSON.stringify(first.data), /recipientKey|workId|replyKey|parentKey|Identity|Member/);
  await assert.rejects(service.exportStatePage('bob', f.b, { cursor: first.data.nextCursor }), error => error.status === 400);
});

test('owned inbox export pages exact metadata for the captured recipient without writes or raw list fallback', async () => {
  const f = await fixture(), ids = [];
  for (let n = 1; n <= 23; n++) ids.push((await f.inbox.append(f.a, event(n))).id);
  await f.inbox.markRead(f.a, ids[0]); await f.inbox.append(f.b, event(1));
  const deny = () => assert.fail('Export wrote, initialized or used raw list');
  f.history.ensureAccount = f.store.write = f.store.update = f.inbox.list = f.inbox.exportPage = deny;
  const service = await f.service(), first = await service.exportPage('alice', f.a), second = await service.exportPage('alice', f.a, { cursor: first.data.nextCursor });
  assert.equal(first.targetAccountId, f.a); assert.equal(first.data.items.length, 20); assert.equal(second.data.items.length, 3);
  assert.equal(second.data.nextCursor, null);
  const items = [...first.data.items, ...second.data.items];
  assert.deepEqual(items.map(row => row.id), ids.sort().reverse());
  assert.equal(items.filter(row => row.read).length, 1);
  for (const row of items) assert.deepEqual(Object.keys(row).sort(), ['attention', 'createdAt', 'id', 'kind', 'podId', 'postId', 'read', 'replyId']);
  assert.doesNotMatch(JSON.stringify(first.data), /schemaVersion|state|recipient_|head|acct_/);
  first.data.items[0].podId = 'pod_MUTATED';
  assert.equal((await f.inbox.get(f.a, items[0].id)).podId, 'pod_private');
});

test('owned inbox export requires existing fixed target and strict recipient-bound page inputs', async () => {
  const f = await fixture(), service = await f.service();
  await assert.rejects(service.exportPage('alice', undefined), { code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(service.exportPage('alice', f.b), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(service.exportPage('missing', f.a), { code: 'ACCOUNT_TARGET_CHANGED' });
  for (const options of [{ limit: 0 }, { limit: 21 }, { limit: undefined }, { direction: 'desc' }, { cursor: [] }, { cursor: 'bad' }]) {
    await assert.rejects(service.exportPage('alice', f.a, options), error => error.status === 400);
  }
  await f.inbox.append(f.a, event(1)); await f.inbox.append(f.a, event(2));
  const first = await service.exportPage('alice', f.a, { limit: 1 });
  await assert.rejects(service.exportPage('bob', f.b, { cursor: first.data.nextCursor }), error => error.status === 400);
});

for (const mode of ['populated', 'empty', 'false', 'undefined', 'private']) {
  test(`owned inbox export finalizes after actual stale account availability and recipient closure: ${mode}`, { timeout: 3000 }, async t => {
    const f = await fixture(); if (mode !== 'empty') await f.inbox.append(f.a, event(1));
    if (['false', 'undefined', 'private'].includes(mode)) f.store.page = async () => {
      throw mode === 'false' ? false : mode === 'undefined' ? undefined : new Error('PRIVATE_SOURCE');
    };
    const service = await f.service(), held = holdFinalAccount(t, f);
    const pending = service.exportPage('alice', f.a), denied = assert.rejects(pending, { code: 'INBOX_CLOSED' });
    await held.entered;
    try { await f.history.closeDeletionTarget(f.a); await f.inbox.eraseAccount(f.a); assert.equal(await f.history.existingAccount('alice'), f.a); }
    finally { held.release(); }
    await denied;
  });
}

for (const sourceFailed of [false, true, 'pre-proof']) test(`owned inbox export account replacement wins source outcome failed=${sourceFailed}`, { timeout: 3000 }, async t => {
  const f = await fixture(); await f.inbox.append(f.a, event(1));
  if (sourceFailed === true) f.store.page = async () => { throw false; };
  if (sourceFailed === 'pre-proof') f.inbox.prepareExportPage = async () => {
    throw Object.assign(new Error('PRIVATE_PREPROOF_ACCOUNT'), { code: 'ACCOUNT_TARGET_CHANGED', status: 409 });
  };
  const service = await f.service(), held = holdFinalAccount(t, f); let finalizations = 0;
  const finalize = f.inbox.finalizeExportPage.bind(f.inbox);
  f.inbox.finalizeExportPage = (...args) => { finalizations++; return finalize(...args); };
  const pending = service.exportPage('alice', f.a), denied = assert.rejects(pending, { code: 'ACCOUNT_TARGET_CHANGED' });
  await held.entered;
  let replacement;
  try { await f.history.detachDeletionTarget('alice', f.a); replacement = await f.history.ensureAccount('alice'); }
  finally { held.release(); }
  await denied; assert.notEqual(replacement, f.a); assert.equal(finalizations, 0);
});

test('owned inbox export retains nonnull empty-head witness and sanitizes unchanged-scope source errors', async t => {
  const f = await fixture(); await f.inbox.append(f.a, event(1));
  f.store.page = async () => ({ items: [], nextCursor: null });
  const service = await f.service(), held = holdFinalAccount(t, f), pending = service.exportPage('alice', f.a);
  const denied = assert.rejects(pending, { code: 'INBOX_STORAGE' }); await held.entered;
  try { f.store.values.delete('community-inbox-v1/recipient_' + createHash('sha256').update(f.a).digest('hex') + '/head.json'); }
  finally { held.release(); }
  await denied;
  const fresh = await fixture(); await fresh.inbox.append(fresh.a, event(1));
  for (const failure of [false, undefined, new Error('PRIVATE_SOURCE')]) {
    fresh.store.page = async () => { throw failure; };
    await assert.rejects((await fresh.service()).exportPage('alice', fresh.a), error => error.code === 'INBOX_STORAGE' && !error.message.includes('PRIVATE'));
  }
  for (const code of ['ACCOUNT_TARGET_CHANGED', 'toString', '__proto__', { toString: 'invalid' }]) {
    fresh.inbox.prepareExportPage = async () => { throw Object.assign(new Error('PRIVATE_FORGED_ACCOUNT'), { code, status: 409 }); };
    await assert.rejects((await fresh.service()).exportPage('alice', fresh.a), error => error.status === 503 && !error.message.includes('PRIVATE'));
  }
});

test('owned inbox export response limit cannot be changed by a dependency mutating its options', async () => {
  const f = await fixture(); for (let n = 1; n <= 3; n++) await f.inbox.append(f.a, event(n));
  const prepare = f.inbox.prepareExportPage.bind(f.inbox);
  f.inbox.prepareExportPage = (owner, input) => { input.limit = 20; return prepare(owner, input); };
  await assert.rejects((await f.service()).exportPage('alice', f.a, { limit: 1 }), { code: 'INBOX_EXPORT_UNAVAILABLE' });
});

test('owned inbox export native fresh adapters use the existing environment scope and only bounded reads', { timeout: 10000 }, async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const writer = () => { const ledger = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); ledger.accessToken = async () => 'local-fixture-only'; return ledger; };
  const ledger = writer(), history = new AccountHistory({ store: accountHistoryStoreForEnvironment(ledger, 'staging') });
  const a = await history.ensureAccount('alice'), inbox = new CommunityInboxStore({ store: competitionStoreForEnvironment(ledger, 'staging'), now: () => 1000 });
  const first = await inbox.append(a, event(1)); await inbox.markRead(a, first.id);
  for (let n = 2; n <= 3; n++) await inbox.append(a, event(n));
  const start = database.calls.length, page = await (await load(history, inbox)).exportPage('alice', a, { limit: 2 });
  const nextLedger = writer(), next = await (await load(new AccountHistory({ store: accountHistoryStoreForEnvironment(nextLedger, 'staging') }),
    new CommunityInboxStore({ store: competitionStoreForEnvironment(nextLedger, 'staging') }))).exportPage('alice', a, { limit: 2, cursor: page.data.nextCursor });
  const items = [...page.data.items, ...next.data.items]; assert.equal(items.length, 3); assert.equal(items.find(row => row.id === first.id).read, true);
  const calls = database.calls.slice(start); assert.ok(calls.every(call => call.method === 'GET' && call.path.startsWith('/staging/')));
  assert.equal(calls.filter(call => call.query && call.path.endsWith('/rows.json')).length, 2);
  t.diagnostic(JSON.stringify({ reads: calls.length, bytes: calls.reduce((sum, call) => sum + (call.responseBytes ?? 0), 0), writes: 0 }));
});

async function receiptRoute(target, items, limit) {
  const { communityInboxExportRoute } = await import('../src/community-inbox-export-http.js');
  const path = '/api/account/export/community-inbox';
  return communityInboxExportRoute({ req: { url: path, method: 'POST', headers: { 'content-type': 'application/json' } },
    url: new URL(path, 'http://fixture'), verifySubject: async () => 'alice',
    readBody: async () => ({ targetAccountId: target, limit }),
    service: { exportPage: async () => ({ targetAccountId: target, data: { items, nextCursor: null } }) } });
}

test('export receipt regression: duplicate notice IDs with changed timestamps fail the real route', async () => {
  const f = await fixture(); await f.inbox.append(f.a, event(1));
  const saved = (await (await f.service()).exportPage('alice', f.a)).data.items[0];
  const response = await receiptRoute(f.a, [{ ...saved, createdAt: 2000 }, saved], 2);
  assert.equal(response.status, 503);
});

test('export receipt regression: public array iterator cannot expand captured own indexed rows', async () => {
  const f = await fixture(); for (let n = 1; n <= 2; n++) await f.inbox.append(f.a, event(n));
  const saved = (await (await f.service()).exportPage('alice', f.a)).data.items;
  let iterations = 0;
  class MisleadingArray extends Array { *[Symbol.iterator]() { iterations++; yield saved[0]; yield saved[1]; } }
  const items = new MisleadingArray(saved[0]); assert.equal(items.length, 1);
  const response = await receiptRoute(f.a, items, 1);
  assert.equal(response.status, 200); assert.deepEqual(response.data.data.items, [saved[0]]);
  assert.equal(iterations, 0);
});

test('export receipt regression: internal projection uses own rows without a dependency iterator', async () => {
  const f = await fixture(); for (let n = 1; n <= 2; n++) await f.inbox.append(f.a, event(n));
  const raw = await f.inbox.exportPage(f.a), finalize = f.inbox.finalizeExportPage.bind(f.inbox); let iterations = 0;
  class MisleadingArray extends Array { *[Symbol.iterator]() { iterations++; yield raw.items[0]; yield raw.items[1]; } }
  f.inbox.finalizeExportPage = async (...args) => ({ ...await finalize(...args), items: new MisleadingArray(raw.items[0]) });
  const result = await (await f.service()).exportPage('alice', f.a, { limit: 1 });
  assert.equal(result.data.items.length, 1); assert.equal(result.data.items[0].id, raw.items[0].id); assert.equal(iterations, 0);
});
