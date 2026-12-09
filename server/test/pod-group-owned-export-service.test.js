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
      : phase === 'payload' ? holdOnce(t, f.registry, 'readOwned')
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
  const held = holdOnce(t, f.registry, 'readOwned'); const running = f.exportPage({ limit: 1 }); await held.entered;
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
      f.registry.readOwned = () => assert.fail('Foreign candidate reached body work.');
    } else {
      const read = f.registry.readOwned.bind(f.registry);
      f.registry.readOwned = async (...args) => { const observed = await read(...args);
        return { ...observed, entry: { ...observed.entry, ownerId: f.accounts.bob, content: { text: 'PRIVATE_OTHER_AUTHOR' } } }; };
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

for (const [retention, closure, podFailure = false] of [['retained', null], ['retained', 'author'], ['retained', 'reference'],
  ['erased', null], ['missing', null], ['malformed', null], ['erased', 'reference'], ['failure', null], ['failure', 'author'], ['failure', 'author', true]])
test(`published resolution checks terminal references after ${retention}, ${closure ?? 'healthy'}${podFailure ? ', final Pod I/O failure' : ''}`, { timeout: 5000 }, async t => {
  const f = await fixture(), value = f.scope(), entry = await f.publish(value), path = locator(value);
  const original = structuredClone(f.store.values.get(path));
  const held = holdOnce(t, PodGroupStore.prototype, 'isRetained', input => input.podId === value.podId && input.createRequestId === value.createRequestId, false);
  f.store.write = f.store.update = () => assert.fail('Published resolution wrote data.');
  const running = f.registry.resolvePublished(value.podId, entry.id).then(result => ({ result }), error => ({ error }));
  await held.entered;
  const namespace = `author_${digest(value.ownerId)}`, podHead = `pod-group-registry-v1/${value.podId}/head.json`;
  if (retention === 'erased') f.store.values.set(path, { schemaVersion: 1, state: 'erased', key: original.key });
  else if (retention === 'missing') f.store.values.delete(path);
  else if (retention === 'malformed') f.store.values.set(path, { ...original, extra: 'PRIVATE' });
  if (closure === 'author') f.store.values.set(`pod-group-registry-v1/${namespace}/head.json`, { schemaVersion: 1, state: 'closed' });
  else if (closure === 'reference') {
    const id = ref(value), peer = value.podId;
    const row = f.store.values.get(`pod-group-registry-v1/${namespace}/buckets/${bucket(value)}.json`);
    assert.ok(row?.refs[id]); row.refs[id] = { state: 'erased', peer, binding: digest({ namespace, id, peer }) };
    assert.equal(f.store.values.get(`pod-group-registry-v1/${namespace}/head.json`).state, 'active');
  }
  const read = f.store.read.bind(f.store); let retentionFailed = false, podFailed = false;
  if (retention === 'failure' || podFailure) f.store.read = async target => {
    if (target === path) { retentionFailed = true; throw new Error('PRIVATE retention I/O failure'); }
    if (podFailure && retentionFailed && target === podHead) { podFailed = true; throw new Error('PRIVATE final Pod I/O failure'); }
    return read(target);
  };
  held.release(); const observed = await running;
  if (podFailure) { assert.equal(observed.error?.code, 'GROUP_REGISTRY_STORAGE'); assert.equal(podFailed, true); }
  else if (closure) assert.equal(observed.error?.code, 'GROUP_REGISTRY_CLOSED');
  else if (retention === 'retained') { assert.equal(observed.error, undefined); assert.equal(observed.result.entry.id, entry.id); assert.deepEqual(observed.result.scope, value); }
  else if (retention === 'erased') { assert.equal(observed.error, undefined); assert.equal(observed.result, null); }
  else assert.equal(observed.error?.code, 'GROUP_REGISTRY_STORAGE');
  if (retention === 'failure') assert.equal(retentionFailed, true);
  if (observed.error) assert.equal(safe(podFailure || !closure ? 503 : 409)(observed.error), true);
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
  const first = await f.exportPage();
  assert.deepEqual(first.data.entries.map(entry => entry.state), [...Array(10).fill('body-unobserved'), ...Array(10).fill('staged')]);
  assert.deepEqual(first.data.entries.map(entry => entry.id), scopes.slice(0, 20).map(value => 'message_' + digest(value)));
  assert.ok(first.data.nextCursor);
  assert.equal(f.store.pages.length, 1); assert.equal(f.store.pages[0].limit, 20);
  const second = await f.exportPage({ cursor: first.data.nextCursor });
  assert.equal(second.data.entries.length, 4); assert.equal(second.data.nextCursor, null); assert.equal(f.store.pages.length, 2);
});

test('empty filtered pages and short hash buckets preserve the original physical continuation', async () => {
  const f = await fixture(); const a = f.scope('register_only'), b = f.scope('published_next');
  assert.notEqual(bucket(a), bucket(b));
  const ordered = [a, b].sort((x, y) => bucket(x) < bucket(y) ? -1 : 1);
  await f.registry.stage(ordered[0], { text: 'Removed physical anchor' }); await f.point.erase(ordered[0]); await f.publish(ordered[1]);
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


// Staged export adds only observed saved bytes or explicit no-body observations.
test('staged owned export preserves an actual saved staged message without publishing or membership work', async () => {
  const f = await fixture(), value = f.scope('staged_saved_0001');
  const staged = await f.registry.stage(value, { text: 'Saved staged bytes\n  remain exact ' });
  const before = structuredClone(f.store.values);
  f.store.write = f.store.update = () => assert.fail('Staged export wrote or published.');
  for (const method of ['identity', 'readScope', 'member']) f.competitions[method] = () => assert.fail('Staged export queried membership.');
  const result = await f.exportPage();
  assert.deepEqual(result.data.entries, [{ id: staged.id, podId: value.podId, kind: 'message',
    createdAt: staged.createdAt, updatedAt: staged.updatedAt, revision: 1, content: { text: 'Saved staged bytes\n  remain exact ' }, state: 'staged' }]);
  assert.deepEqual(f.store.values, before);
});

test('staged owned export distinguishes a registered target with no observed body without inventing saved fields', async () => {
  const f = await fixture(), value = f.scope('registered_only_0001'); await f.registry.register(value);
  const result = await f.exportPage();
  assert.deepEqual(result.data.entries, [{ id: 'message_' + digest(value), podId: value.podId, kind: 'message', state: 'body-unobserved' }]);
  for (const secret of [value.ownerId, value.createRequestId, 'createRequestId', 'bodyDigest', 'requests', 'entries/', 'locators/']) {
    assert.equal(JSON.stringify(result.data).includes(secret), false);
  }
});

test('staged owned export preserves one physical mixed published staged and registration-only order', async () => {
  const f = await fixture(), scopes = sameBucket(f, 3);
  const published = await f.publish(scopes[0]);
  const staged = await f.registry.stage(scopes[1], { text: 'Retained repair stage' }); await f.registry.register(scopes[2]);
  f.store.pages = [];
  const result = await f.exportPage({ limit: 3 });
  assert.deepEqual(result.data.entries.map(entry => entry.id), [published.id, staged.id, 'message_' + digest(scopes[2])]);
  assert.deepEqual(result.data.entries.map(entry => entry.state), [undefined, 'staged', 'body-unobserved']);
  assert.equal(f.store.pages.length, 1); assert.equal(f.store.pages[0].limit, 3); assert.equal(result.data.nextCursor, null);
});


test('staged owned export recovers actual saved bytes after a lost stage-body acknowledgement and keeps exact create retry viable', async () => {
  const f = await fixture(), value = f.scope('staged_lost_body_0001', f.accounts.alice, f.pods[0].id, 'meetup');
  const body = meetup('  Saved stage title '), update = f.store.update.bind(f.store); let lost = false;
  f.store.update = async (path, change) => { const result = await update(path, change);
    if (!lost && path.includes('/entries/')) { lost = true; return undefined; } return result; };
  await assert.rejects(f.registry.stage(value, body), safe(503));
  const exported = (await allPages(f))[0]; assert.equal(exported.state, 'staged'); assert.deepEqual(exported.content, body);
  const retry = await f.registry.stage(value, body); assert.equal(retry.revision, 1); assert.equal(retry.id, exported.id);
  await f.registry.publish(value, 1);
  const published = (await allPages(f))[0]; assert.equal(published.state, undefined);
  assert.deepEqual(Object.keys(published).sort(), ['content', 'createdAt', 'id', 'kind', 'podId', 'revision', 'updatedAt']);
});

test('staged owned export reports interrupted locator admission as body-unobserved without creating or reconstructing a body', async () => {
  const f = await fixture(), value = f.scope('staged_lost_locator_0001'), update = f.store.update.bind(f.store); let lost = false;
  f.store.update = async (path, change) => { const result = await update(path, change);
    if (!lost && path.includes('/locators/')) { lost = true; throw new Error('PRIVATE_LOST_ACK'); } return result; };
  await assert.rejects(f.registry.stage(value, { text: 'Caller only, not saved' }), safe(503));
  const before = structuredClone(f.store.values);
  const result = await f.exportPage();
  assert.deepEqual(result.data.entries, [{ id: 'message_' + digest(value), podId: value.podId, kind: 'message', state: 'body-unobserved' }]);
  assert.equal(JSON.stringify(result.data).includes('Caller only'), false); assert.deepEqual(f.store.values, before);
});

test('staged owned export no-body observation stays truthful when a first body is saved during final account waits', { timeout: 10000 }, async t => {
  for (const located of [false, true]) {
    const f = await fixture(), value = f.scope(`staged_late_body_${located}`); await f.registry.register(value);
    if (located) {
      const update = f.store.update.bind(f.store); let armed = true;
      f.store.update = async (path, change) => { if (armed && path.includes('/entries/')) { armed = false; throw new Error('PRIVATE_INTERRUPTED_STAGE'); } return update(path, change); };
      await assert.rejects(f.registry.stage(value, { text: 'Eventually saved' }), safe(503));
    }
    let reads = 0; const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
    const running = f.exportPage(); await held.entered;
    const staged = await f.registry.stage(value, { text: 'Eventually saved' });
    const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/')); return read(path); };
    held.release(); const result = await running;
    assert.deepEqual(result.data.entries, [{ id: staged.id, podId: value.podId, kind: 'message', state: 'body-unobserved' }]);
    f.store.read = read; assert.equal((await f.exportPage()).data.entries[0].state, 'staged');
  }
});

for (const state of ['staged', 'body-unobserved']) {
  for (const removal of ['point', 'Pod', 'author']) {
    test(`staged owned export ${state} observes late ${removal} closure without new body reads or refill`, { timeout: 5000 }, async t => {
      const f = await fixture(), scopes = sameBucket(f, 2);
      if (state === 'staged') await f.registry.stage(scopes[0], { text: 'PRIVATE_LATE_STAGE' });
      else await f.registry.register(scopes[0]);
      await f.publish(scopes[1]); f.store.pages = []; let reads = 0;
      const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
      const running = f.exportPage({ limit: 1 }); const rejected = removal === 'author' ? assert.rejects(running, closed) : null;
      await held.entered;
      if (removal === 'point') await f.point.erase(scopes[0]);
      if (removal === 'Pod') await f.registry.closePod(scopes[0].podId);
      if (removal === 'author') await f.registry.closeAuthor(f.accounts.alice);
      const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/entries/')); return read(path); };
      held.release();
      if (rejected) await rejected;
      else { const result = await running; assert.deepEqual(result.data.entries, []); assert.ok(result.data.nextCursor); }
      assert.equal(f.store.pages.length, 1);
    });
  }
}

test('staged owned export preserves former-member stage bytes and registrations while excluding another literal author', async () => {
  const f = await fixture(), ownStage = f.scope('staged_former_0001'), ownRegistration = f.scope('staged_former_0002', f.accounts.alice, f.pods[1].id);
  const staged = await f.registry.stage(ownStage, { text: 'My retained staged text' }); await f.registry.register(ownRegistration);
  await f.registry.stage(f.scope('staged_foreign_0001', f.accounts.bob), { text: 'PRIVATE_FOREIGN_STAGE' });
  await f.competitions.podMemberAction(f.accounts.alice, f.pods[0].id, { action: 'leave' });
  const member = (await f.competitions.getPod(f.accounts.bob, f.pods[1].id)).members.find(row => row.name === 'Alice');
  await f.competitions.podMemberAction(f.accounts.bob, f.pods[1].id, { action: 'remove', targetId: member.id });
  await f.competitions.eraseAccount(f.accounts.alice);
  for (const name of ['identity', 'readScope', 'member']) f.competitions[name] = () => assert.fail('Retained export required current membership.');
  const result = await allPages(f);
  assert.deepEqual(result.map(entry => entry.id).sort(), [staged.id, 'message_' + digest(ownRegistration)].sort());
  assert.equal(JSON.stringify(result).includes('PRIVATE_FOREIGN_STAGE'), false);
});

test('staged owned export rejects malformed point observations and unavailable reads without manufacturing no-body success', async () => {
  for (const damage of ['undefined', 'foreign-id', 'wrong-placement', 'unknown-state', 'extra-fields']) {
    const f = await fixture(), value = f.scope('staged_corrupt_0001'); await f.registry.stage(value, { text: 'Saved stage' });
    const read = f.registry.readOwned.bind(f.registry);
    f.registry.readOwned = async (...args) => { const observed = await read(...args);
      if (damage === 'undefined') throw undefined;
      if (damage === 'foreign-id') observed.entry.id = 'message_' + 'f'.repeat(64);
      if (damage === 'wrong-placement') observed.placement.key = `i_0000000000001001_${observed.entry.id}`;
      if (damage === 'unknown-state') observed.state = 'missing';
      if (damage === 'extra-fields') observed.privateContext = 'PRIVATE_SOURCE';
      return observed; };
    await assert.rejects(f.exportPage(), safe(503));
  }
});

test('staged owned export fails safely when a retained placement changes after final account waits', { timeout: 10000 }, async t => {
  for (const state of ['staged', 'body-unobserved']) {
    const f = await fixture(), value = f.scope(`staged_changed_${state}`);
    if (state === 'staged') await f.registry.stage(value, { text: 'Saved stage' });
    else {
      await f.registry.register(value);
      const staged = await f.point.stage(value, { text: 'Temporarily saved' });
      f.store.values.delete(`pod-group-v1/${value.podId}/entries/${key(staged)}.json`);
    }
    let reads = 0; const held = holdOnce(t, f.accountHistory, 'isAccountAvailable', () => ++reads === 2);
    const running = f.exportPage(), rejected = assert.rejects(running, safe(503)); await held.entered;
    const original = f.store.values.get(locator(value)); f.store.values.set(locator(value), { ...original, key: original.key.replace('0000000000001000', '0000000000001001') });
    held.release(); await rejected;
  }
});

test('staged owned export consumes its one-use batch before final metadata reentry and keeps original stage snapshot', { timeout: 5000 }, async t => {
  const f = await fixture(), value = f.scope('staged_one_use_0001'); await f.registry.stage(value, { text: 'Original stage' });
  const batch = await f.registry.prepareOwnedExport(f.accounts.alice), read = f.store.read.bind(f.store); let reentry, attempted = false;
  f.store.read = async path => { if (!attempted) { attempted = true; reentry = assert.rejects(f.registry.finalizeOwnedExport(f.accounts.alice, batch), safe(400)); } return read(path); };
  const result = await f.registry.finalizeOwnedExport(f.accounts.alice, batch); await reentry;
  assert.equal(result.entries[0].content.text, 'Original stage'); assert.equal(result.entries[0].state, 'staged');
});


test('staged owned export rejects every unknown falsy read outcome instead of hiding saved bytes', async () => {
  for (const outcome of [undefined, false, 0, '']) {
    const f = await fixture(); await f.registry.stage(f.scope('staged_falsy_0001'), { text: 'Saved bytes must not silently disappear' });
    f.registry.readOwned = async () => outcome;
    await assert.rejects(f.exportPage(), safe(503));
  }
});

test('staged owned export distinguishes author-only interrupted enrollment from validated two-sided registration with physical continuation', async () => {
  const f = await fixture(), scopes = sameBucket(f, 2), update = f.store.update.bind(f.store); let armed = true;
  f.store.update = async (path, change) => {
    if (armed && path.startsWith(`pod-group-registry-v1/${scopes[0].podId}/buckets/`)) { armed = false; throw new Error('PRIVATE_PEER_ENROLLMENT_INTERRUPTION'); }
    return update(path, change);
  };
  await assert.rejects(f.registry.register(scopes[0]), safe(503));
  await f.registry.register(scopes[1]); f.store.pages = [];
  const first = await f.exportPage({ limit: 1 }); assert.deepEqual(first.data.entries, []); assert.ok(first.data.nextCursor);
  const second = await f.exportPage({ limit: 1, cursor: first.data.nextCursor });
  assert.deepEqual(second.data.entries, [{ id: 'message_' + digest(scopes[1]), podId: scopes[1].podId, kind: 'message', state: 'body-unobserved' }]);
  assert.equal(second.data.nextCursor, null); assert.equal(f.store.pages.length, 2);
});

test('staged owned export rejects an unknown final retention acknowledgement', async t => {
  const f = await fixture(); await f.registry.stage(f.scope('staged_retention_ack'), { text: 'Saved staged bytes' });
  const original = PodGroupStore.prototype.isOwnedRetained; t.after(() => { PodGroupStore.prototype.isOwnedRetained = original; });
  PodGroupStore.prototype.isOwnedRetained = async () => undefined;
  await assert.rejects(f.exportPage(), safe(503));
});


test('staged owned export native independent adapters recover saved stage after lost ACK and keep a fixed snapshot through concurrent publication', { timeout: 15000 }, async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const adapter = (fetchImpl = fetch) => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl });
    store.accessToken = async () => 'local-fixture-only'; return store; };
  const writer = adapter(), reader = adapter(), history = new AccountHistory({ store: writer, createId: () => 'native_stage_owner' });
  const readerHistory = new AccountHistory({ store: reader }), owner = await history.ensureAccount('native-stage');
  const value = { podId: 'pod_native_stage_export', ownerId: owner, createRequestId: 'native_staged_saved', kind: 'meetup' };
  let lost = false;
  const uncertain = new PodGroupRegistry({ store: adapter(async (url, options) => {
    const response = await fetch(url, options);
    if (!lost && options?.method === 'PUT' && new URL(url).pathname.includes('/entries/') && response.ok) {
      lost = true; await response.arrayBuffer(); throw new Error('PRIVATE_NATIVE_LOST_STAGE_ACK');
    }
    return response;
  }), now: () => 1000 });
  const content = meetup('Native staged bytes'); await assert.rejects(uncertain.stage(value, content), safe(503));
  const left = new PodGroupRegistry({ store: writer, now: () => 1000 }), right = new PodGroupRegistry({ store: reader });
  const { PodGroupOwnedExportService } = await import('../src/pod-group-owned-export-service.js');
  const service = new PodGroupOwnedExportService({ accountHistory: readerHistory, registry: right });
  const first = await service.exportPage('native-stage', owner); assert.equal(first.data.entries[0].state, 'staged'); assert.deepEqual(first.data.entries[0].content, content);
  let reads = 0; const held = holdOnce(t, readerHistory, 'isAccountAvailable', () => ++reads === 2);
  const running = service.exportPage('native-stage', owner); await held.entered; await left.publish(value, 1);
  const read = reader.read.bind(reader); reader.read = async path => { assert.ok(!path.includes('/entries/'), 'Native export acquired fresh body after final account wait.'); return read(path); };
  held.release(); const snapshot = await running; assert.equal(snapshot.data.entries[0].state, 'staged'); assert.deepEqual(snapshot.data.entries[0].content, content);
  reader.read = read; const published = await service.exportPage('native-stage', owner);
  assert.equal(published.data.entries[0].state, undefined);
  assert.deepEqual(Object.keys(published.data.entries[0]).sort(), ['content', 'createdAt', 'id', 'kind', 'podId', 'revision', 'updatedAt']);
  const pages = database.calls.filter(call => call.path.endsWith('/refs.json'));
  assert.ok(pages.length >= 3 && pages.every(call => call.query && call.returnedEntries <= 21));
  assert.ok(!database.calls.some(call => call.method === 'GET' && call.path.endsWith('/entries.json')));
});

test('staged owned export native held first-body PUT reports only an observation and real independent erasure wins with REST412', { timeout: 15000 }, async t => {
  const entered = deferred(), gate = deferred(); t.after(() => gate.release()); let held = false;
  const database = await startCompetitionRestFixture({ beforeConditionalPut: async ({ path }) => {
    if (!held && path.includes('/entries/')) { held = true; entered.release(); await gate.promise; }
  } }); t.after(() => database.close());
  const adapter = () => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' });
    store.accessToken = async () => 'local-fixture-only'; return store; };
  const writer = adapter(), reader = adapter(), history = new AccountHistory({ store: writer, createId: () => 'native_unobserved_owner' });
  const owner = await history.ensureAccount('native-unobserved'), value = { podId: 'pod_native_unobserved', ownerId: owner, createRequestId: 'native_held_first_body', kind: 'message' };
  const left = new PodGroupRegistry({ store: writer, now: () => 1000 }), right = new PodGroupRegistry({ store: reader });
  const { PodGroupOwnedExportService } = await import('../src/pod-group-owned-export-service.js');
  const service = new PodGroupOwnedExportService({ accountHistory: new AccountHistory({ store: reader }), registry: right });
  const staging = left.stage(value, { text: 'Not committed before the held PUT' });
  const rejected = assert.rejects(staging, { code: 'GROUP_CONTENT_ERASED' }); await entered.promise;
  const observation = await service.exportPage('native-unobserved', owner);
  assert.deepEqual(observation.data.entries, [{ id: 'message_' + digest(value), podId: value.podId, kind: 'message', state: 'body-unobserved' }]);
  try { await new PodGroupStore({ store: reader }).erase(value); } finally { gate.release(); }
  await rejected; assert.ok(database.conflicts > 0, 'Independent erasure must produce a real conditional REST412.');
  assert.deepEqual((await service.exportPage('native-unobserved', owner)).data.entries, []);
  const saved = database.read(`pod-group-v1/${value.podId}/entries.json`); assert.deepEqual(Object.values(saved), [{ schemaVersion: 1, state: 'erased' }]);
  assert.equal(JSON.stringify(saved).includes('Not committed'), false);
});
