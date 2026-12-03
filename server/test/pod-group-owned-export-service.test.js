import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

// Test-only conditional/page adapter. Production memory storage is unchanged.
class MemoryStore extends MemoryAccountHistoryStore {
  pages = [];
  reads = [];
  async read(path) { this.reads.push(path); return structuredClone(await super.read(path)); }
  async write(path, value) { return super.write(path, structuredClone(value)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.pages.push({ path, limit, cursor, direction });
    const bucket = this.values.get(path.slice(0, -10) + '.json');
    const rows = Object.entries(bucket?.refs || {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .filter(([key]) => cursor === null || key > cursor);
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })),
      nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ref = value => `ref_${digest(value)}`;
const bucket = value => `b_${ref(value).slice(4, 6)}`;
const key = entry => `i_${String(entry.createdAt).padStart(16, '0')}_${entry.id}`;
const locator = scope => `pod-group-v1/${scope.podId}/locators/${scope.kind === 'meetup' ? 'plan' : 'message'}_${digest(scope)}.json`;
const meetup = title => ({ title, startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles',
  place: { kind: 'private-area', label: 'Westside' }, status: 'scheduled' });
const encode = value => 'oe1.' + Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = value => JSON.parse(Buffer.from(value.slice(4), 'base64url').toString('utf8'));
const safe = status => error => error?.status === status && !String(error.message).includes('PRIVATE')
  && !JSON.stringify(error).includes('PRIVATE');
const changed = error => safe(409)(error) && error.code === 'ACCOUNT_TARGET_CHANGED';
const closed = error => safe(409)(error) && error.code === 'GROUP_REGISTRY_CLOSED';
const deferred = () => { let release; const promise = new Promise(done => { release = done; }); return { promise, release }; };
function holdOnce(t, object, method, matches = () => true, after = true) {
  const original = object[method], entered = deferred(), gate = deferred(); let held = false;
  t.after(() => { gate.release(); object[method] = original; });
  object[method] = async function (...args) {
    if (held || !matches(...args)) return original.apply(this, args);
    held = true; const value = after ? await original.apply(this, args) : undefined;
    entered.release(); await gate.promise; return after ? value : original.apply(this, args);
  };
  return { entered: entered.promise, release: gate.release };
}
async function fixture() {
  const store = new MemoryStore(); let serial = 0;
  const accountHistory = new AccountHistory({ store, createId: () => `export${++serial}` });
  const accounts = {};
  for (const subject of ['alice', 'bob']) accounts[subject] = await accountHistory.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now: () => 1000 });
  const competitions = new Competitions({ store, createId: () => `exportpod${++serial}`, podContentEraser: registry });
  const pods = [];
  for (const name of ['First Pod', 'Second Pod']) {
    const pod = await competitions.createPod(accounts.bob, { name, displayName: 'Bob' });
    const invite = await competitions.invite(accounts.bob, 'pod', pod.id);
    await competitions.joinPod(accounts.alice, invite.token, { displayName: 'Alice' }); pods.push(pod);
  }
  const point = new PodGroupStore({ store, now: () => 1000 });
  const scope = (request = 'owned_0001', owner = accounts.alice, podId = pods[0].id, kind = 'message') =>
    ({ podId, ownerId: owner, createRequestId: request, kind });
  const publish = async (value = scope(), body = value.kind === 'meetup' ? meetup('Meet up') : { text: value.createRequestId }) => {
    const entry = await registry.stage(value, body); await registry.publish(value, entry.revision); return entry;
  };
  const service = async (history = accountHistory, source = registry) => {
    const { PodGroupOwnedExportService } = await import('../src/pod-group-owned-export-service.js');
    return new PodGroupOwnedExportService({ accountHistory: history, registry: source });
  };
  const exportPage = async (input = {}, subject = 'alice', target = accounts[subject]) =>
    (await service()).exportPage(subject, target, input);
  return { store, accountHistory, accounts, competitions, pods, point, registry, scope, publish, service, exportPage };
}
function sameBucket(f, count, podId = f.pods[0].id) {
  const scopes = [];
  for (let n = 0; scopes.length < count && n < 100000; n++) {
    const value = f.scope(`bucket_${String(n).padStart(6, '0')}`, f.accounts.alice, podId);
    if (bucket(value) === 'b_00') scopes.push(value);
  }
  assert.equal(scopes.length, count);
  return scopes.sort((a, b) => ref(a) < ref(b) ? -1 : 1);
}
async function allPages(f, input = {}, subject = 'alice') {
  const entries = []; let cursor = input.cursor ?? null;
  for (let step = 0; step < 300; step++) {
    const result = await f.exportPage({ ...input, cursor }, subject); entries.push(...result.data.entries);
    cursor = result.data.nextCursor; if (cursor === null) return entries;
  }
  assert.fail('Bounded owned export traversal did not converge.');
}

// This named case is the initial missing-module RED and later semantic owner gate.
test('owned export keeps only the captured author across left and removed Pods without competition authority', async () => {
  const f = await fixture(), expected = [];
  expected.push((await f.publish(f.scope('first_message'))).id);
  expected.push((await f.publish(f.scope('second_meetup', f.accounts.alice, f.pods[1].id, 'meetup'))).id);
  await f.publish(f.scope('foreign_message', f.accounts.bob), { text: 'PRIVATE_OTHER_AUTHOR' });
  await f.competitions.podMemberAction(f.accounts.alice, f.pods[0].id, { action: 'leave' });
  const identity = (await f.competitions.getPod(f.accounts.bob, f.pods[1].id)).members.find(row => row.name === 'Alice');
  await f.competitions.podMemberAction(f.accounts.bob, f.pods[1].id, { action: 'remove', targetId: identity.id });
  await f.competitions.eraseAccount(f.accounts.alice);
  const before = structuredClone(f.store.values), deny = () => assert.fail('Owned export queried membership, created data or wrote.');
  for (const name of ['identity', 'readScope', 'member']) f.competitions[name] = deny;
  f.accountHistory.ensureAccount = deny; f.store.write = deny; f.store.update = deny;
  const entries = await allPages(f);
  assert.deepEqual(entries.map(entry => entry.id).sort(), expected.sort());
  for (const entry of entries) assert.deepEqual(Object.keys(entry).sort(), ['content', 'createdAt', 'id', 'kind', 'podId', 'revision', 'updatedAt']);
  assert.ok(!JSON.stringify(entries).includes('PRIVATE_OTHER_AUTHOR'));
  assert.deepEqual(f.store.values, before);
});

test('missing target, absent account and recreated target never create or silently recapture', async () => {
  const f = await fixture(), service = await f.service();
  await assert.rejects(service.exportPage('alice', undefined), { status: 409, code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(service.exportPage('missing', f.accounts.alice), changed);
  await f.accountHistory.deleteAccount('alice'); const next = await f.accountHistory.ensureAccount('alice');
  assert.notEqual(next, f.accounts.alice);
  f.accountHistory.ensureAccount = () => assert.fail('Export recreated an account.');
  await assert.rejects(service.exportPage('alice', f.accounts.alice), changed);
});

test('page options reject caller authority fields and bad sizes before dependency reads', async () => {
  const f = await fixture(), service = await f.service();
  f.accountHistory.existingAccount = () => assert.fail('Malformed shape reached account reads.');
  for (const options of [null, [], { limit: 0 }, { limit: 21 }, { limit: 1.5 }, { ownerId: f.accounts.alice },
    { capture: true }, { role: 'owner' }, { cursor: 1 }, { cursor: 'x'.repeat(1025) }]) {
    await assert.rejects(service.exportPage('alice', f.accounts.alice, options), safe(400));
  }
});

test('caller option mutation during initial authority wait cannot change captured traversal', { timeout: 5000 }, async t => {
  const f = await fixture(), scopes = sameBucket(f, 3); for (const value of scopes) await f.publish(value);
  const options = { limit: 1, cursor: null }, held = holdOnce(t, f.accountHistory, 'isAccountAvailable');
  const running = f.exportPage(options); await held.entered; options.limit = 20; options.cursor = 'gr1.PRIVATE'; held.release();
  const result = await running; assert.equal(result.data.entries.length, 1); assert.ok(result.data.nextCursor);
  assert.equal(f.store.pages.at(-1).limit, 1);
});

for (const phase of ['initial', 'final']) {
  test(`held ${phase} account availability rejects a recreated profile without retargeting`, { timeout: 5000 }, async t => {
    const f = await fixture(); await f.publish(); let reads = 0, discoveries = 0;
    const original = f.registry.listAuthor.bind(f.registry);
    f.registry.listAuthor = async (...args) => { discoveries++; return original(...args); };
    const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === (phase === 'initial' ? 1 : 2));
    const running = f.exportPage(), rejected = assert.rejects(running, changed); await held.entered;
    try { await f.accountHistory.deleteAccount('alice'); await f.accountHistory.ensureAccount('alice'); } finally { held.release(); }
    await rejected; assert.equal(discoveries, phase === 'initial' ? 0 : 1);
  });
}

test('final account loss overrides successful, private and falsy preparation outcomes without final source work', { timeout: 10000 }, async t => {
  for (const outcome of ['success', new Error('PRIVATE_FAILURE'), false, undefined]) {
    const f = await fixture(); await f.publish(); const prepare = f.registry.prepareOwnedExport.bind(f.registry);
    f.registry.prepareOwnedExport = async (...args) => { const result = await prepare(...args); if (outcome !== 'success') throw outcome; return result; };
    let reads = 0, finalized = 0; const finalize = f.registry.finalizeOwnedExport.bind(f.registry);
    f.registry.finalizeOwnedExport = async (...args) => { finalized++; return finalize(...args); };
    const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
    const running = f.exportPage(), rejected = assert.rejects(running, changed); await held.entered;
    try { await f.accountHistory.deleteAccount('alice'); } finally { held.release(); }
    await rejected; assert.equal(finalized, 0);
  }
});

test('private and every falsy preparation failure remain safe failures rather than empty success', async () => {
  for (const failure of [new Error('PRIVATE_SOURCE'), undefined, null, false, 0, '']) {
    const f = await fixture(); await f.publish(); f.registry.prepareOwnedExport = async () => { throw failure; };
    await assert.rejects(f.exportPage(), safe(503));
  }
});

test('a source cannot spoof canonical account errors or leak its private error details', async () => {
  const f = await fixture(); await f.publish();
  f.registry.prepareOwnedExport = async () => { throw Object.assign(new Error('PRIVATE_SPOOF'), { status: 409, code: 'ACCOUNT_TARGET_CHANGED', provider: 'PRIVATE' }); };
  await assert.rejects(f.exportPage(), error => safe(503)(error) && error.code !== 'ACCOUNT_TARGET_CHANGED');
});

for (const phase of ['list', 'payload', 'final-account', 'final-metadata']) {
  test(`author closing during ${phase} wait denies the whole owned page`, { timeout: 5000 }, async t => {
    const f = await fixture(); await f.publish(); let reads = 0;
    const held = phase === 'list' ? holdOnce(t, f.registry, 'listAuthor')
      : phase === 'payload' ? holdOnce(t, f.registry, 'readPublished')
        : phase === 'final-account' ? holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2)
          : holdOnce(t, f.store, 'read', path => path.includes('/locators/') && ++reads === 3);
    const running = f.exportPage(), rejected = assert.rejects(running, closed); await held.entered;
    try { await f.registry.closeAuthor(f.accounts.alice); } finally { held.release(); }
    await rejected;
  });
}

test('author closure after failed preparation supersedes a stale private source failure', { timeout: 5000 }, async t => {
  const f = await fixture(); await f.publish(); let reads = 0;
  f.registry.prepareOwnedExport = async () => { throw new Error('PRIVATE_OLD_SOURCE'); };
  const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
  const running = f.exportPage(), rejected = assert.rejects(running, closed); await held.entered;
  try { await f.registry.closeAuthor(f.accounts.alice); } finally { held.release(); }
  await rejected;
});

for (const removal of ['point', 'Pod']) {
  test(`completed ${removal} erasure during final account wait removes stale payload and keeps continuation`, { timeout: 10000 }, async t => {
    const f = await fixture(), scopes = sameBucket(f, 3);
    // Keep all references in one physical bucket while one Pod is independently removed.
    const removed = scopes[0];
    for (const value of scopes) await f.publish(value);
    let reads = 0; const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
    const running = f.exportPage({ limit: 1 }); await held.entered;
    try {
      if (removal === 'point') await f.point.erase(removed);
      else await f.competitions.deletePod(f.accounts.bob, f.pods[0].id, { confirmationName: f.pods[0].name });
    } finally { held.release(); }
    const result = await running; assert.deepEqual(result.data.entries, []); assert.ok(result.data.nextCursor);
    if (removal === 'point') assert.equal((await allPages(f)).length, 2);
  });
}

test('Pod closure and point erasure during held payload resolution omit rows without refilling', { timeout: 5000 }, async t => {
  const f = await fixture(), scopes = sameBucket(f, 3); for (const value of scopes) await f.publish(value);
  const held = holdOnce(t, f.registry, 'readPublished'); const running = f.exportPage({ limit: 1 }); await held.entered;
  try { await f.point.erase(scopes[0]); } finally { held.release(); }
  const result = await running; assert.deepEqual(result.data.entries, []); assert.ok(result.data.nextCursor);
  assert.equal(f.store.pages.length, 1);
});

test('literal candidate and returned point ownership mismatches fail before foreign projection', async () => {
  for (const source of ['candidate', 'point']) {
    const f = await fixture(); await f.publish();
    if (source === 'candidate') {
      const list = f.registry.listAuthor.bind(f.registry);
      f.registry.listAuthor = async (...args) => { const page = await list(...args); page.items[0].ownerId = f.accounts.bob; return page; };
      f.registry.readPublished = () => assert.fail('Foreign candidate reached body work.');
    } else {
      const read = f.registry.readPublished.bind(f.registry);
      f.registry.readPublished = async (...args) => ({ ...await read(...args), ownerId: f.accounts.bob, content: { text: 'PRIVATE_OTHER_AUTHOR' } });
    }
    await assert.rejects(f.exportPage(), safe(503));
  }
});

test('prepared handles cannot be forged, retargeted, finalized by another registry or replayed', async () => {
  const f = await fixture(); await f.publish(); const handle = await f.registry.prepareOwnedExport(f.accounts.alice);
  const other = new PodGroupRegistry({ store: f.store });
  await assert.rejects(f.registry.finalizeOwnedExport(f.accounts.alice, {}), safe(400));
  await assert.rejects(f.registry.finalizeOwnedExport(f.accounts.bob, handle), safe(400));
  await assert.rejects(other.finalizeOwnedExport(f.accounts.alice, handle), safe(400));
  assert.ok(!JSON.stringify(handle).includes(f.accounts.alice));
  assert.equal((await f.registry.finalizeOwnedExport(f.accounts.alice, handle)).entries.length, 1);
  await assert.rejects(f.registry.finalizeOwnedExport(f.accounts.alice, handle), safe(400));
});

test('retained placement observer reads only its original locator and detects exact-key loss', async () => {
  const f = await fixture(), scope = f.scope(), entry = await f.publish(scope), path = locator(scope);
  const original = structuredClone(f.store.values.get(path)); f.store.reads = [];
  f.store.write = f.store.update = () => assert.fail('Retention observation wrote data.');
  assert.equal(await f.point.isRetained(scope, { id: entry.id, key: key(entry) }), true);
  assert.deepEqual(f.store.reads, [path]);
  for (const value of [null, { ...original, key: key({ ...entry, createdAt: 1001 }) }, { ...original, extra: 'PRIVATE' }]) {
    f.store.values.set(path, value);
    await assert.rejects(f.point.isRetained(scope, { id: entry.id, key: key(entry) }), safe(503));
  }
  f.store.values.set(path, { schemaVersion: 1, state: 'erased', key: original.key });
  assert.equal(await f.point.isRetained(scope, { id: entry.id, key: key(entry) }), false);
  f.store.values.set(path, { schemaVersion: 1, state: 'erased', key: '' });
  assert.equal(await f.point.isRetained(scope, { id: entry.id, key: key(entry) }), false);
});

test('malformed or unrelated original placement cannot authorize a locator read', async () => {
  const f = await fixture(), scope = f.scope(), entry = await f.publish(scope); f.store.reads = [];
  for (const observed of [{ id: entry.id, key: 'bad' }, { id: 'message_' + '0'.repeat(64), key: key(entry) },
    { id: entry.id, key: key(entry), extra: true }, null]) {
    await assert.rejects(f.point.isRetained(scope, observed), safe(400));
  }
  assert.equal(f.store.reads.length, 0);
});

test('one physical page defaults to twenty and continues through staged, register-only and erased refs', async () => {
  const f = await fixture(), scopes = sameBucket(f, 25);
  for (let n = 0; n < scopes.length; n++) {
    if (n < 10) await f.registry.register(scopes[n]);
    else if (n < 20) await f.registry.stage(scopes[n], { text: 'UNPUBLISHED_REPAIR_BODY' });
    else await f.publish(scopes[n]);
  }
  await f.point.erase(scopes[20]); f.store.pages = [];
  const first = await f.exportPage(); assert.deepEqual(first.data.entries, []); assert.ok(first.data.nextCursor);
  assert.equal(f.store.pages.length, 1); assert.equal(f.store.pages[0].limit, 20);
  const second = await f.exportPage({ cursor: first.data.nextCursor });
  assert.equal(second.data.entries.length, 4); assert.equal(second.data.nextCursor, null); assert.equal(f.store.pages.length, 2);
});

test('empty filtered pages and short hash buckets preserve the original physical continuation', async () => {
  const f = await fixture(); const a = f.scope('register_only'), b = f.scope('published_next');
  assert.notEqual(bucket(a), bucket(b));
  const ordered = [a, b].sort((x, y) => bucket(x) < bucket(y) ? -1 : 1);
  await f.registry.register(ordered[0]); await f.publish(ordered[1]);
  const first = await f.exportPage({ limit: 20 }); assert.deepEqual(first.data.entries, []); assert.ok(first.data.nextCursor);
  assert.equal((await f.exportPage({ cursor: first.data.nextCursor })).data.entries.length, 1);
  assert.equal(f.store.pages.length, 2);
});

test('a removed cursor anchor remains traversable without refilling or restarting', async () => {
  const f = await fixture(), scopes = sameBucket(f, 3); for (const value of scopes) await f.publish(value);
  const first = await f.exportPage({ limit: 1 }), position = decode(first.data.nextCursor);
  const author = `author_${digest(f.accounts.alice)}`, path = `pod-group-registry-v1/${author}/buckets/${position.bucket}.json`;
  const saved = structuredClone(f.store.values.get(path)); delete saved.refs[position.after]; f.store.values.set(path, saved);
  const remaining = await allPages(f, { limit: 1, cursor: first.data.nextCursor });
  assert.deepEqual(remaining.map(entry => entry.id), await Promise.all(scopes.slice(1).map(async value => (await f.point.readPublished(value)).id)));
});

test('position-only cursor contains only documented own-target position and crosses registry instances', async () => {
  const f = await fixture(), scopes = sameBucket(f, 3); for (const value of scopes) await f.publish(value);
  const first = await f.exportPage({ limit: 1 }), position = decode(first.data.nextCursor);
  assert.deepEqual(Object.keys(position), ['version', 'targetAccountId', 'bucket', 'after']);
  assert.equal(position.version, 1); assert.equal(position.targetAccountId, f.accounts.alice);
  assert.equal(position.bucket, bucket(scopes[0])); assert.equal(position.after, ref(scopes[0]));
  assert.ok(!JSON.stringify(position).includes('author_')); assert.ok(!first.data.nextCursor.includes('gr1'));
  const other = await f.service(f.accountHistory, new PodGroupRegistry({ store: f.store }));
  const second = await other.exportPage('alice', f.accounts.alice, { limit: 1, cursor: first.data.nextCursor });
  assert.equal(second.data.entries[0].id, (await f.point.readPublished(scopes[1])).id);
});

test('malformed, raw, wrong-target and wrong-version cursors reject before content discovery', async () => {
  const f = await fixture(), scopes = sameBucket(f, 2); for (const value of scopes) await f.publish(value);
  const first = await f.exportPage({ limit: 1 }), position = decode(first.data.nextCursor); let discoveries = 0;
  const list = f.registry.listAuthor.bind(f.registry);
  f.registry.listAuthor = async (...args) => { discoveries++; return list(...args); };
  for (const cursor of ['gr1.' + Buffer.from('{}').toString('base64url'), 'oe2.AAAA', 'oe1.@@@@', first.data.nextCursor + '=',
    encode({ ...position, version: 2 }), encode({ ...position, targetAccountId: f.accounts.bob }),
    encode({ ...position, bucket: 'b_zz' }), encode({ ...position, after: 'ref_' + 'ff' + '0'.repeat(62) }),
    encode({ ...position, extra: true }), encode([]), encode({ ...position, after: 1 })]) {
    await assert.rejects(f.exportPage({ cursor }), safe(400));
  }
  assert.equal(discoveries, 0);
});

test('borrowed and edited valid positions never change owner or bypass frozen-account authority', async () => {
  const f = await fixture(), scopes = sameBucket(f, 3); for (const value of scopes) await f.publish(value);
  const ownBob = await f.publish(f.scope('bob_own_0001', f.accounts.bob), { text: 'Bob owns this' });
  const first = await f.exportPage({ limit: 1 }), position = decode(first.data.nextCursor);
  await assert.rejects(f.exportPage({ cursor: first.data.nextCursor }, 'bob'), safe(400));
  await assert.rejects(f.exportPage({ cursor: encode({ ...position, targetAccountId: f.accounts.bob }) }, 'alice', f.accounts.bob), changed);
  const edited = await f.exportPage({ cursor: encode({ ...position, after: null }) });
  assert.ok(edited.data.entries.length > 0); assert.ok(edited.data.entries.every(entry => entry.id !== ownBob.id));
  const bob = await f.exportPage({ cursor: encode({ ...position, targetAccountId: f.accounts.bob, after: null }) }, 'bob');
  assert.ok(bob.data.entries.every(entry => entry.id === ownBob.id));
});

test('native independent REST adapters retain owned paging and filter completed erasure after final account wait', { timeout: 15000 }, async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const adapter = () => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only'; return store; };
  const leftStore = adapter(), rightStore = adapter(); let serial = 0;
  const leftHistory = new AccountHistory({ store: leftStore, createId: () => `exportnative${++serial}` });
  const rightHistory = new AccountHistory({ store: rightStore }); const owner = await leftHistory.ensureAccount('native');
  const left = new PodGroupRegistry({ store: leftStore, now: () => 1000 }), right = new PodGroupRegistry({ store: rightStore });
  const { PodGroupOwnedExportService } = await import('../src/pod-group-owned-export-service.js');
  const service = new PodGroupOwnedExportService({ accountHistory: rightHistory, registry: right });
  const value = { podId: 'pod_native_owned', ownerId: owner, createRequestId: 'native_owned', kind: 'meetup' };
  const entry = await left.stage(value, meetup('Native meeting')); await left.publish(value, 1);
  assert.equal((await service.exportPage('native', owner)).data.entries[0].id, entry.id);
  let reads = 0; const held = holdOnce(t, rightHistory, 'isAccountAvailable', () => ++reads === 2);
  const running = service.exportPage('native', owner); await held.entered;
  try { assert.deepEqual(await left.erasePod(value.podId, { limit: 20 }), { erased: true }); } finally { held.release(); }
  assert.deepEqual((await running).data.entries, []);
  const pages = database.calls.filter(call => call.path.endsWith('/refs.json'));
  assert.ok(pages.length >= 2 && pages.every(call => call.query && call.returnedEntries <= 21));
});



test('after final account observations the service performs metadata checks without new payload reads', { timeout: 5000 }, async t => {
  const f = await fixture(), entry = await f.publish(); let reads = 0;
  const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
  const running = f.exportPage(); await held.entered;
  const original = f.store.read.bind(f.store);
  f.store.read = async path => {
    assert.ok(!path.startsWith('pod-group-v1/') || !path.includes('/entries/'), 'Fresh payload read after account gate.');
    return original(path);
  };
  held.release(); assert.equal((await running).data.entries[0].id, entry.id);
});
