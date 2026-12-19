import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { PodGroupStore, groupIdForScope } from '../src/pod-group-store.js';
import { MemoryAccountHistoryStore } from '../src/account-history.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

class FeedMemory extends MemoryAccountHistoryStore {
  reads = []; pages = [];
  async read(path) { this.reads.push(path); return structuredClone(await super.read(path)); }
  async update(path, change) { const current = structuredClone(this.values.get(path) ?? null); change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next); }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.pages.push({ path, limit, cursor, direction }); const prefix = path.slice(0, -5) + '/';
    const sign = direction === 'asc' ? 1 : -1;
    const rows = [...this.values].filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
      .map(([key, value]) => ({ key: key.slice(prefix.length, -5), value: structuredClone(value) }))
      .sort((a, b) => sign * (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .filter(row => cursor === null || (direction === 'asc' ? row.key > cursor : row.key < cursor));
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].key : null };
  }
}
const scope = (kind = 'post', request = 'feed_create_0001', extra = {}) => ({ podId: 'pod_feed', ownerId: 'acct_alice', createRequestId: request, kind, ...extra });
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function fixture() { const store = new FeedMemory(); let time = 1000; const point = new PodGroupStore({ store, now: () => time++ });
  const publish = async (value, text = 'Literal saved text') => { const staged = await point.stage(value, { text }); return point.publish(value, staged.revision); };
  return { store, point, publish }; }

test('reply delivery marker precedes jobs and cannot publish without its acknowledged bound work', async () => {
  const f = await fixture(), parent = await f.publish(scope()), child = scope('comment', 'delivery_marker_01', { parentId: parent.id, ownerId: 'acct_bob' });
  const staged = await f.point.stage(child, { text: 'Prepared reply' }), prepared = await f.point.prepareReplyDelivery(child, 300000);
  assert.equal(prepared.decision.decision, 'preparing'); assert.equal(prepared.state, 'staged'); assert.equal(prepared.placement.id, staged.id);
  assert.ok(![...f.store.values.keys()].some(path => path.startsWith('community-reply-work-v1/')));
  await assert.rejects(f.point.publish(child, 1), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(await f.point.readPublished(child), null);
});

test('reply marker-only source erasure fences a future absent job while legacy erasure never touches the queue', async () => {
  const f = await fixture(), parent = await f.publish(scope()), child = scope('comment', 'delivery_erase_01', { parentId: parent.id, ownerId: 'acct_bob' });
  await f.point.stage(child, { text: 'Never published' }); const prepared = await f.point.prepareReplyDelivery(child, 300000);
  await f.point.erase(child);
  assert.deepEqual(f.store.values.get('community-reply-work-v1/jobs/' + prepared.decision.workId + '.json'), { schemaVersion: 1, state: 'closed' });
  const ordinary = scope('comment', 'delivery_legacy_01', { parentId: parent.id, ownerId: 'acct_carol' }); await f.publish(ordinary);
  const before = [...f.store.values.keys()].filter(path => path.startsWith('community-reply-work-v1/')); await f.point.erase(ordinary);
  assert.deepEqual([...f.store.values.keys()].filter(path => path.startsWith('community-reply-work-v1/')), before);
});

test('feed kinds bind comment parent in canonical ID without changing old message IDs', async () => {
  const f = await fixture(), old = scope('message');
  assert.equal(groupIdForScope(old), 'message_' + digest(old));
  const parent = scope(), posted = await f.publish(parent, 'Parent text'); assert.equal(posted.id, 'post_' + digest(parent));
  const comment = scope('comment', 'feed_comment_0001', { parentId: posted.id, ownerId: 'acct_bob' });
  const child = await f.publish(comment, 'Independent reply'); assert.equal(child.id, 'comment_' + digest(comment));
  assert.equal(child.parentId, posted.id);
  assert.notEqual(groupIdForScope(comment), groupIdForScope({ ...comment, parentId: 'post_' + 'f'.repeat(64) }));
});

test('feed parent removal denies an unadmitted staged reply and preserves separately admitted replies', async () => {
  const f = await fixture(), parent = scope(), posted = await f.publish(parent);
  const admitted = scope('comment', 'feed_admitted_0001', { parentId: posted.id, ownerId: 'acct_bob' }); await f.publish(admitted, 'Independent retained reply');
  const pending = scope('comment', 'feed_unadmitted_0001', { parentId: posted.id, ownerId: 'acct_carol' }); await f.point.stage(pending, { text: 'Unadmitted draft' });
  await f.point.erase(parent);
  await assert.rejects(f.point.publish(pending, 1), error => [404, 409].includes(error.status));
  assert.equal(await f.point.readPublished(pending), null); assert.equal((await f.point.readPublished(admitted)).content.text, 'Independent retained reply');
});


test('published comment-shaped body without a durable parent admission is a safe storage failure', async () => {
  const f = await fixture(), parent = await f.publish(scope()), child = scope('comment', 'unadmitted_shape_0001', { parentId: parent.id });
  const staged = await f.point.stage(child, { text: 'Staged only' });
  const path = `pod-feed-v1/${child.podId}/bodies/i_${String(staged.createdAt).padStart(16, '0')}_${staged.id}.json`;
  f.store.values.set(path, { ...f.store.values.get(path), state: 'published' });
  await assert.rejects(f.point.readPublished(child), { code: 'GROUP_CONTENT_STORAGE' });
});


const locator = value => `pod-group-v1/${value.podId}/locators/${groupIdForScope(value)}.json`;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

for (const kind of ['message', 'meetup']) test(`legacy ${kind} replies retain locator bytes and survive removed parent anonymously`, async () => {
  const f = await fixture(), parentScope = scope(kind, `legacy_${kind}_0001`);
  const body = kind === 'message' ? { text: 'PRIVATE_LEGACY_ROOT' } : { title: 'PRIVATE_LEGACY_ROOT', startsAt: 100000,
    timeZone: 'UTC', place: { kind: 'remote', label: 'PRIVATE_PLACE' }, status: 'scheduled' };
  const staged = await f.point.stage(parentScope, body), parent = await f.point.publish(parentScope, staged.revision);
  const originalLocator = structuredClone(f.store.values.get(locator(parentScope)));
  const childScope = scope('comment', `legacy_${kind}_reply01`, { parentId: parent.id, ownerId: 'acct_bob' });
  const child = await f.publish(childScope, 'Independent legacy reply');
  assert.equal(child.parentId, parent.id);
  assert.deepEqual(f.store.values.get(locator(parentScope)), originalLocator);
  await f.point.erase(parentScope);
  assert.deepEqual(await f.point.observePost(parentScope.podId, parent.id), { removed: true });
  const thread = await f.point.commentCandidates(parentScope.podId, parent.id);
  assert.equal(thread.parentRemoved, true); assert.equal(thread.candidates[0].entry.content.text, 'Independent legacy reply');
  await f.point.erase(childScope);
  assert.deepEqual(await f.point.observePost(parentScope.podId, parent.id), { removed: true });
  const pending = scope('comment', `legacy_${kind}_fresh01`, { parentId: parent.id });
  await f.point.stage(pending, { text: 'Never admitted' });
  await assert.rejects(f.point.publish(pending, 1), error => [404, 409].includes(error.status));
  assert.equal(await f.point.readPublished(pending), null);
});

test('unified physical pages preserve mixed source ordering, ties and anonymous legacy roots', async () => {
  const f = await fixture(), roots = [];
  for (const [kind, request] of [['message', 'mix_message_0001'], ['post', 'mix_post_0001'], ['message', 'mix_message_0002'], ['post', 'mix_post_0002']]) {
    const value = scope(kind, request); roots.push({ value, entry: await f.publish(value, request) });
  }
  const parent = roots[0]; await f.publish(scope('comment', 'mix_reply_0001', { parentId: parent.entry.id }), 'Retained reply');
  await f.point.erase(parent.value);
  let cursor = null; const ids = [];
  do {
    const page = await f.point.discussionCandidates('pod_feed', { limit: 1, cursor });
    assert.ok(page.candidates.length <= 1); ids.push(...page.candidates.map(row => row.entry?.id ?? row.id)); cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(ids, roots.map(row => row.entry.id).reverse());
  assert.equal(new Set(ids).size, roots.length);
});

test('unified raw key merge consumes sparse ties without refill or skipping the other source', async () => {
  const f = await fixture(), point = new PodGroupStore({ store: f.store, now: () => 5000 }), values = [];
  for (const [kind, request] of [['post', 'tied_post_0001'], ['message', 'tied_message_0001'], ['post', 'tied_post_0002'], ['message', 'tied_message_0002']]) {
    const value = scope(kind, request), staged = await point.stage(value, { text: request }); await point.publish(value, staged.revision); values.push({ value, entry: staged });
  }
  const staged = scope('message', 'tied_unpublished_0001'); await point.stage(staged, { text: 'Unpublished' });
  const erased = values.find(row => row.value.kind === 'message'); await point.erase(erased.value);
  const expected = values.filter(row => row !== erased).map(row => row.entry.id).sort().reverse();
  let cursor = null, pages = 0; const actual = []; f.store.pages = [];
  do { const page = await point.discussionCandidates('pod_feed', { limit: 1, cursor });
    actual.push(...page.candidates.map(row => row.entry?.id ?? row.id)); cursor = page.nextCursor; pages++;
  } while (cursor);
  assert.deepEqual(actual, expected); assert.equal(pages, 5); assert.equal(f.store.pages.length, pages * 2);
  assert.ok(f.store.pages.every(page => page.limit === 1 && page.direction === 'desc'));
});

test('certified legacy publication rejects a lost empty canonical placement instead of borrowing its certificate key', async () => {
  const f = await fixture(), parentScope = scope('message', 'cert_empty_parent'), parent = await f.publish(parentScope);
  await f.publish(scope('comment', 'cert_empty_child', { parentId: parent.id }), 'Independent reply'); await f.point.erase(parentScope);
  f.store.values.set(locator(parentScope), { schemaVersion: 1, state: 'erased', key: '' });
  await assert.rejects(f.point.discussionCandidates('pod_feed'), { code: 'GROUP_CONTENT_STORAGE' });
});

test('separate feed and thread pages retain anonymous published-parent stubs and independent reply edits', async () => {
  const f = await fixture(), parentScope = scope(), parent = await f.publish(parentScope, 'PRIVATE_PARENT_TEXT');
  const childScope = scope('comment', 'retained_child_0001', { parentId: parent.id, ownerId: 'acct_bob' }); const child = await f.publish(childScope, 'Independent reply');
  await f.publish(scope('message', 'old_message_0001'), 'Conversation only');
  const other = await f.publish(scope('post', 'other_parent_0001')); await f.publish(scope('comment', 'other_child_0001', { parentId: other.id }), 'Other thread');
  assert.deepEqual((await f.point.history('pod_feed')).entries.map(row => row.kind), ['message']);
  assert.deepEqual((await f.point.commentCandidates('pod_feed', parent.id)).candidates.map(row => row.entry.id), [child.id]);
  await f.point.erase(parentScope); const page = await f.point.feedCandidates('pod_feed');
  assert.deepEqual(page.candidates.find(row => row.id === parent.id), { id: parent.id, kind: 'post', removed: true });
  assert.equal(JSON.stringify(page).includes('PRIVATE_PARENT_TEXT'), false);
  const comments = await f.point.commentCandidates('pod_feed', parent.id); assert.equal(comments.parentRemoved, true); assert.equal(comments.candidates[0].entry.content.text, 'Independent reply');
  assert.equal((await f.point.revise(childScope, { requestId: 'retained_edit_0001', expectedRevision: 1, content: { text: 'Edited reply' } })).revision, 2);
  const staged = scope('post', 'never_published_0001'); await f.point.stage(staged, { text: 'Staged parent' }); await f.point.erase(staged);
  assert.equal(await f.point.observePost('pod_feed', groupIdForScope(staged)), null); assert.equal((await f.point.feedCandidates('pod_feed')).candidates.length, 2);
});

test('unknown staged or other-Pod parent cannot admit a fresh comment', async () => {
  const f = await fixture(), staged = scope('post', 'staged_parent_0001'); await f.point.stage(staged, { text: 'Staged' });
  const live = await f.publish(scope('post', 'live_parent_0001'));
  for (const [parentId, podId] of [[groupIdForScope(staged), 'pod_feed'], ['post_' + 'f'.repeat(64), 'pod_feed'], [live.id, 'pod_other']]) {
    const child = scope('comment', 'bad_parent_' + parentId.slice(-8), { parentId, podId }); await f.point.stage(child, { text: 'Unadmitted' });
    await assert.rejects(f.point.publish(child, 1), { code: 'GROUP_CONTENT_UNAVAILABLE' }); assert.equal(await f.point.readPublished(child), null);
  }
});

for (const phase of ['intent', 'slot', 'receipt', 'clear', 'index', 'body']) test(`fresh exact comment retry after lost ${phase} ACK retains atomic parent cutoff`, async () => {
  const f = await fixture(), parentScope = scope(), parent = await f.publish(parentScope);
  const child = scope('comment', `lost_${phase}_0001`, { parentId: parent.id, ownerId: 'acct_bob' }); await f.point.stage(child, { text: 'Exact saved reply' });
  const update = f.store.update.bind(f.store); let lost = false;
  f.store.update = async (path, change) => { const row = await update(path, change);
    const match = phase === 'intent' ? path.includes('/admissions/') && row.state === 'pending'
      : phase === 'slot' ? path === locator(parentScope) && row.admission !== false
        : phase === 'receipt' ? path.includes('/admissions/') && row.state === 'admitted'
          : phase === 'clear' ? path === locator(parentScope) && row.admission === false
            : phase === 'index' ? path.includes('/threads/') : path.includes('/bodies/') && row.state === 'published';
    if (!lost && match) { lost = true; return undefined; } return row; };
  await assert.rejects(f.point.publish(child, 1), { code: 'GROUP_CONTENT_STORAGE' }); assert.equal(lost, true);
  const fresh = new PodGroupStore({ store: f.store }); await fresh.erase(parentScope);
  if (phase === 'intent') { await assert.rejects(fresh.publish(child, 1), { code: 'GROUP_CONTENT_ERASED' }); assert.equal(await fresh.readPublished(child), null); }
  else { const saved = await fresh.publish(child, 1); assert.equal(saved.id, groupIdForScope(child)); assert.equal(saved.revision, 1);
    assert.equal((await fresh.publish(child, 1)).id, saved.id); assert.equal((await fresh.commentCandidates('pod_feed', parent.id)).candidates[0].entry.content.text, 'Exact saved reply'); }
});

test('fresh admission calls canonical parent guard but admitted exact retries do not reacquire it', async () => {
  const f = await fixture(), parent = await f.publish(scope()), child = scope('comment', 'guard_reply_0001', { parentId: parent.id }); await f.point.stage(child, { text: 'Guarded' });
  let denied = true, checks = 0; const guard = () => { checks++; if (denied) throw Object.assign(new Error('Parent closed'), { status: 409, code: 'GROUP_CONTENT_ERASED' }); };
  await assert.rejects(f.point.publish(child, 1, guard), { code: 'GROUP_CONTENT_ERASED' }); assert.equal(await f.point.readPublished(child), null);
  denied = false; await f.point.publish(child, 1, guard); const prior = checks; denied = true;
  await f.point.publish(child, 1, guard); assert.equal(checks, prior);
});

test('feed and comments use bounded separate physical order and canonical Pod/parent-bound cursors', async () => {
  const f = await fixture(), point = new PodGroupStore({ store: f.store, now: () => 1000 }), posts = [];
  for (let n = 0; n < 23; n++) { const value = scope('post', `paged_post_${String(n).padStart(4, '0')}`); await point.stage(value, { text: String(n) }); posts.push({ value, entry: await point.publish(value, 1) }); }
  let cursor = null; const seen = [];
  do { const page = await point.feedCandidates('pod_feed', { limit: 5, cursor }); seen.push(...page.candidates.map(row => row.entry?.id ?? row.id)); cursor = page.nextCursor; } while (cursor);
  assert.equal(new Set(seen).size, 23); assert.deepEqual(seen, posts.map(row => row.entry.id).sort().reverse());
  const first = await point.feedCandidates('pod_feed', { limit: 1 }), anchor = posts.find(row => row.entry.id === first.candidates[0].entry.id); await point.erase(anchor.value);
  assert.equal((await point.feedCandidates('pod_feed', { limit: 1, cursor: first.nextCursor })).candidates.length, 1);
  await assert.rejects(point.feedCandidates('pod_other', { cursor: first.nextCursor }), { code: 'GROUP_CONTENT_INPUT' });
  const parent = posts.find(row => row !== anchor).entry;
  for (let n = 0; n < 3; n++) { const value = scope('comment', `paged_child_${n}xxx`, { parentId: parent.id }); await point.stage(value, { text: String(n) }); await point.publish(value, 1); }
  const comments = await point.commentCandidates('pod_feed', parent.id, { limit: 1 }); assert.ok(comments.nextCursor);
  await assert.rejects(point.commentCandidates('pod_feed', anchor.entry.id, { cursor: comments.nextCursor }), { code: 'GROUP_CONTENT_INPUT' });
  assert.ok(f.store.pages.every(row => row.limit <= 20)); assert.ok(f.store.pages.filter(row => row.path.includes('/posts')).every(row => row.direction === 'desc'));
  assert.ok(f.store.pages.filter(row => row.path.includes('/comments')).every(row => row.direction === 'asc'));
});

async function native(t, options) {
  const database = await startCompetitionRestFixture(options); t.after(() => database.close());
  const adapter = () => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only'; return store; };
  const leftStore = adapter(), rightStore = adapter(); return { database, leftStore, rightStore,
    left: new PodGroupStore({ store: leftStore, now: () => 1000 }), right: new PodGroupStore({ store: rightStore, now: () => 2000 }) };
}

test('native published post retry recovers a lost acknowledgement without another write', async t => {
  const f = await native(t), post = scope();
  const staged = await f.left.stage(post, { text: 'Publish once' });
  const update = f.leftStore.update.bind(f.leftStore);
  f.leftStore.update = async (...args) => {
    const row = await update(...args);
    if (args[0] === locator(post) && row.published) throw new Error('Lost final acknowledgement');
    return row;
  };
  await assert.rejects(f.left.publish(post, 1), { code: 'GROUP_CONTENT_STORAGE' });
  assert.equal(f.database.read(locator(post)).published, true);
  const start = f.database.calls.length;
  const saved = await f.right.publish(post, 1);
  assert.equal(saved.id, staged.id);
  assert.equal(saved.content.text, 'Publish once');
  const retry = f.database.calls.slice(start);
  assert.deepEqual(retry.filter(row => row.method !== 'GET'), []);
  assert.equal(retry.filter(row => row.path === '/' + locator(post)).length, 2);
});

test('native published post retry preserves the concurrent winner and its pending reply admission', async t => {
  const f = await native(t), post = scope(), path = locator(post);
  const parent = await f.left.stage(post, { text: 'Shared post' });
  const child = scope('comment', 'concurrent_reply', { parentId: parent.id, ownerId: 'acct_bob' });
  const left = f.leftStore.update.bind(f.leftStore), right = f.rightStore.update.bind(f.rightStore);
  let start;
  f.leftStore.update = async (...args) => {
    if (args[0] === path && start === undefined) {
      await f.right.publish(post, 1);
      await f.right.stage(child, { text: 'Saved once' });
      f.rightStore.update = async (...call) => {
        const row = await right(...call);
        if (call[0] === path && row.admission) throw new Error('Lost reply acknowledgement');
        return row;
      };
      await assert.rejects(f.right.publish(child, 1), { code: 'GROUP_CONTENT_STORAGE' });
      start = f.database.calls.length;
    }
    return left(...args);
  };
  assert.equal((await f.left.publish(post, 1)).id, parent.id);
  assert.ok(start);
  assert.equal(f.database.read(path).admission.id, groupIdForScope(child));
  assert.ok(f.database.calls.slice(start).every(row => row.method === 'GET'));
  assert.equal((await f.left.publish(child, 1)).content.text, 'Saved once');
  assert.equal(f.database.read(path).admission, false);
});

test('native published post retry still checks removal and publication after reading the body', async t => {
  for (const action of ['remove', 'unpublish']) {
    const f = await native(t), post = scope();
    await f.left.stage(post, { text: 'PRIVATE' });
    await f.left.publish(post, 1);
    const update = f.rightStore.update.bind(f.rightStore);
    let changed = false;
    f.rightStore.update = async (...args) => {
      const row = await update(...args);
      if (!changed && row?.state === 'published') {
        changed = true;
        if (action === 'remove') await f.left.erase(post);
        else await f.leftStore.update(locator(post), old => ({ ...old, published: false }));
      }
      return row;
    };
    await assert.rejects(f.right.publish(post, 1), { code: action === 'remove' ? 'GROUP_CONTENT_ERASED' : 'GROUP_CONTENT_STORAGE' });
    assert.ok(changed);
    assert.equal(await f.left.readPublished(post), null);
  }
});

for (const held of ['certificate', 'state']) for (const certified of [false, true])
test(`legacy observation overlaps metadata but waits for ${held} and the last locator (reply ${certified})`, { timeout: 10000 }, async t => {
  const f = await native(t), root = scope('message', 'overlap_legacy_root');
  await f.left.stage(root, { text: 'PRIVATE_PARENT' });
  const { id } = await f.left.publish(root, 1);
  if (certified) {
    const child = scope('comment', 'overlap_legacy_reply', { parentId: id, ownerId: 'acct_bob' });
    await f.left.stage(child, { text: 'Retained reply' });
    await f.left.publish(child, 1);
  }
  const original = f.leftStore.read.bind(f.leftStore), started = new Set();
  const blocked = Promise.withResolvers(), release = Promise.withResolvers(), both = Promise.withResolvers();
  let locators = 0, captured = 0;
  f.leftStore.read = async path => {
    if (path === locator(root)) locators++;
    const branch = path.endsWith('/parent.json') ? 'certificate' : path.endsWith('/state.json') ? 'state' : null;
    if (!branch) return original(path);
    started.add(branch);
    const result = await original(path);
    if (++captured === 2) both.resolve();
    if (branch === held) { blocked.resolve(); await release.promise; }
    return result;
  };
  const result = f.left.observeDiscussionCandidate(root.podId, id, undefined, 'preliminary');
  try {
    await blocked.promise;
    assert.equal(started.size, 2);
    await both.promise;
    assert.equal(locators, 1);
    await f.right.erase(root);
  } finally { release.resolve(); await result; }
  assert.deepEqual(await result, certified ? { removed: true } : null);
  assert.equal(locators, 2);
  started.clear();
  assert.deepEqual(await f.left.observeDiscussionCandidate(root.podId, id, undefined, 'preliminary'), certified ? { removed: true } : null);
  assert.deepEqual([...started], ['certificate']);
});

for (const kind of ['message', 'meetup']) for (const erasedAt of ['first locator', 'last locator'])
test('final Discussion check keeps the first reply when a ' + kind + ' is erased at the ' + erasedAt, { timeout: 10000 }, async t => {
  const f = await native(t), root = scope(kind, 'slow_locator_root');
  const content = kind === 'message' ? { text: 'Original' } : { title: 'Original', startsAt: 100000,
    timeZone: 'UTC', place: { kind: 'remote', label: 'Online' }, status: 'scheduled' };
  await f.left.stage(root, content);
  const { id } = await f.left.publish(root, 1);
  const { key } = await f.left.resolveRemoval(root, id);
  const read = f.leftStore.read.bind(f.leftStore), release = deferred(), checked = deferred(), held = deferred();
  let locations = 0, proofs = 0, states = 0;
  f.leftStore.read = async path => {
    if (path === locator(root) && ++locations === 1) {
      const snapshot = erasedAt === 'last locator' && await read(path);
      held.resolve();
      await release.promise;
      return snapshot || read(path);
    }
    if (path.endsWith('/parent.json') && ++proofs === 1) {
      const saved = await read(path);
      checked.resolve(saved);
      return saved;
    }
    if (path.endsWith('/state.json')) states++;
    return read(path);
  };
  const opening = f.left.observeDiscussionCandidate(root.podId, id, key, 'final');
  try {
    assert.equal(proofs, 1, 'start publication check with the locator');
    assert.equal(await checked.promise, null);
    await held.promise;
    assert.equal(states, 0, 'do not read state while the locator is pending');
    const reply = scope('comment', 'first_slow_reply', { parentId: id, ownerId: 'acct_bob' });
    await f.right.stage(reply, { text: 'Independent reply' });
    await f.right.publish(reply, 1);
    await f.right.erase(root);
  } finally { release.resolve(); await opening; }
  assert.deepEqual(await opening, { removed: true });
  assert.equal(proofs, 2);
  assert.equal(locations, erasedAt === 'first locator' ? 1 : 2);
  assert.equal(states, erasedAt === 'first locator' ? 0 : 1);
  const thread = await f.right.commentCandidates(root.podId, id);
  assert.equal(thread.parentRemoved, true);
  assert.equal(thread.candidates[0].entry.content.text, 'Independent reply');
});

test('final Discussion check does not invent a thread for an erased message without a publication certificate', async () => {
  const f = await fixture(), root = scope('message'), { id } = await f.publish(root);
  const { key } = await f.point.resolveRemoval(root, id);
  await f.point.erase(root);
  f.store.reads.length = 0;
  assert.equal(await f.point.observeDiscussionCandidate(root.podId, id, key, 'final'), null);
  assert.equal(f.store.reads.filter(path => path.endsWith('/parent.json')).length, 2);
  assert.equal(f.store.reads.some(path => path.endsWith('/state.json')), false);
});

test('final Discussion locator failure takes precedence and drains a late proof error', async () => {
  const f = await fixture(), root = scope('message'), { id } = await f.publish(root);
  const { key } = await f.point.resolveRemoval(root, id);
  const failure = await f.point.observePost(root.podId, 'invalid').catch(error => error);
  const paths = [];
  f.store.read = async path => {
    paths.push(path);
    if (path === locator(root)) throw failure;
    await new Promise(resolve => setImmediate(resolve));
    throw new Error('private certificate failure');
  };
  await assert.rejects(f.point.observeDiscussionCandidate(root.podId, id, key, 'final'), error => error === failure);
  assert.equal(paths.length, 2);
  assert.ok(paths[1].endsWith('/parent.json'));
});

for (const first of ['certificate', 'state']) test('legacy observation consumes both failures when ' + first + ' fails first', async () => {
  const f = await fixture(), root = scope('message'), { id } = await f.publish(root);
  const certificateError = await f.point.observePost(root.podId, 'invalid').catch(error => error);
  const original = f.store.read.bind(f.store), entered = [], finished = [];
  let locators = 0;
  f.store.read = async path => {
    if (path === locator(root)) { locators++; return original(path); }
    const branch = path.endsWith('/parent.json') ? 'certificate' : 'state';
    entered.push(branch);
    if (first !== branch) await new Promise(resolve => setImmediate(resolve));
    finished.push(branch);
    if (branch === 'state') throw new Error('PRIVATE_STATE');
    if (first === 'state') throw certificateError;
    throw null;
  };
  await assert.rejects(f.point.observeDiscussionCandidate(root.podId, id, undefined, 'preliminary'), error =>
    first === 'state' ? error === certificateError : error.code === 'GROUP_CONTENT_STORAGE' && !error.message.includes('PRIVATE'));
  assert.deepEqual(entered, ['certificate', 'state']);
  assert.equal(finished.length, 2);
  assert.equal(finished[0], first);
  assert.equal(locators, 1);
});

for (const phase of ['locator', 'receipt', 'certificate', 'index', 'body']) test(`native legacy reply recovers only after durable admission across lost ${phase} ACK`, { timeout: 15000 }, async t => {
  const f = await native(t), parentScope = scope('message', `native_legacy_${phase}`);
  await f.left.stage(parentScope, { text: 'PRIVATE_PARENT' }); const parent = await f.left.publish(parentScope, 1);
  const before = structuredClone(f.database.read(locator(parentScope)));
  const child = scope('comment', `native_child_${phase}`, { parentId: parent.id, ownerId: 'acct_bob' });
  await f.left.stage(child, { text: 'Retained native reply' });
  const update = f.leftStore.update.bind(f.leftStore); let lost = false;
  f.leftStore.update = async (path, change) => {
    const value = await update(path, change);
    const matches = phase === 'locator' ? path === locator(parentScope)
      : phase === 'receipt' ? path.includes('/admissions/') && value.state === 'admitted'
        : phase === 'certificate' ? path.endsWith('/parent.json')
          : phase === 'index' ? path.includes('/comments/') : path.includes('/bodies/') && value.state === 'published';
    if (!lost && matches) { lost = true; throw new Error('Lost actual fixture ACK'); }
    return value;
  };
  await assert.rejects(f.left.publish(child, 1), { code: 'GROUP_CONTENT_STORAGE' }); assert.equal(lost, true);
  assert.deepEqual(f.database.read(locator(parentScope)), before);
  assert.ok(f.database.calls.some(call => call.method === 'PUT' && call.path === '/' + locator(parentScope)));
  await f.right.erase(parentScope);
  if (phase === 'locator') {
    await assert.rejects(f.right.publish(child, 1), error => [404, 409].includes(error.status));
    assert.equal(await f.right.readPublished(child), null); assert.equal(await f.right.observePost('pod_feed', parent.id), null);
  } else {
    const result = await f.right.publish(child, 1); assert.equal(result.id, groupIdForScope(child));
    assert.deepEqual(await f.right.observePost('pod_feed', parent.id), { removed: true });
    assert.equal((await f.right.commentCandidates('pod_feed', parent.id)).candidates[0].entry.content.text, 'Retained native reply');
  }
});

test('native legacy erasure beats held same-byte admission CAS and stages no public reply', { timeout: 15000 }, async t => {
  let armed = false, held = false; const entered = deferred(), release = deferred(); t.after(() => release.resolve());
  const parentScope = scope('message', 'native_legacy_race');
  const f = await native(t, { beforeConditionalPut: async ({ path }) => {
    if (armed && !held && path.endsWith('/' + groupIdForScope(parentScope) + '.json')) { held = true; entered.resolve(); await release.promise; }
  } });
  await f.left.stage(parentScope, { text: 'Parent' }); const parent = await f.left.publish(parentScope, 1);
  const child = scope('comment', 'native_legacy_race_child', { parentId: parent.id }); await f.left.stage(child, { text: 'Not published' });
  armed = true; const running = f.left.publish(child, 1), denied = assert.rejects(running, { code: 'GROUP_CONTENT_ERASED' });
  await entered.promise; try { await f.right.erase(parentScope); } finally { release.resolve(); }
  await denied; assert.ok(f.database.conflicts > 0); assert.equal(await f.right.readPublished(child), null);
  assert.equal(await f.right.observePost('pod_feed', parent.id), null);
});

test('native explicit legacy removal certifies a published empty thread and recovers lost certificate ACK without certifying staged cleanup', { timeout: 15000 }, async t => {
  const f = await native(t), parentScope = scope('message', 'native_empty_remove');
  await f.left.stage(parentScope, { text: 'PRIVATE_EMPTY_ROOT' }); const parent = await f.left.publish(parentScope, 1);
  const original = await f.left.resolveRemoval(parentScope, parent.id), update = f.leftStore.update.bind(f.leftStore); let lost = false;
  f.leftStore.update = async (path, change) => { const result = await update(path, change);
    if (!lost && path.endsWith('/parent.json')) { lost = true; throw new Error('Lost certificate ACK'); } return result; };
  await assert.rejects(f.left.removePublished(parentScope, original), { code: 'GROUP_CONTENT_STORAGE' }); assert.equal(lost, true);
  const receipt = await f.right.removePublished(parentScope, original); await f.right.finalizeRemoval(parentScope, original, receipt);
  assert.deepEqual(await f.right.observePost('pod_feed', parent.id), { removed: true });
  const retry = await f.right.removePublished(parentScope, original); await f.right.finalizeRemoval(parentScope, original, retry);
  const stagedScope = scope('message', 'native_staged_remove'), staged = await f.right.stage(stagedScope, { text: 'Never published' });
  await f.right.erase(stagedScope); const drain = await f.right.resolveRemoval(stagedScope, staged.id);
  await f.right.removePublished(stagedScope, drain);
  assert.equal(await f.right.observePost('pod_feed', staged.id), null);
});

test('native parent erasure beats a held admission PUT with actual REST412 and no fresh reply publication', { timeout: 15000 }, async t => {
  let armed = false, held = false; const entered = deferred(), release = deferred(); t.after(() => release.resolve()); const parentScope = scope();
  const f = await native(t, { beforeConditionalPut: async ({ path }) => { if (armed && !held && path.endsWith('/' + groupIdForScope(parentScope) + '.json')) { held = true; entered.resolve(); await release.promise; } } });
  await f.left.stage(parentScope, { text: 'Parent' }); const parent = await f.left.publish(parentScope, 1), child = scope('comment', 'native_denied_0001', { parentId: parent.id, ownerId: 'acct_bob' });
  await f.left.stage(child, { text: 'Unadmitted native reply' }); armed = true;
  const publishing = f.left.publish(child, 1), rejected = assert.rejects(publishing, { code: 'GROUP_CONTENT_ERASED' }); await entered.promise;
  try { await f.right.erase(parentScope); } finally { release.resolve(); }
  await rejected; assert.ok(f.database.conflicts > 0); assert.equal(await f.right.readPublished(child), null);
  assert.deepEqual((await f.right.feedCandidates('pod_feed')).candidates, [{ id: parent.id, kind: 'post', removed: true }]);
});

test('native admitted reply recovers after parent removal and strict lost parent acknowledgement', { timeout: 15000 }, async t => {
  const f = await native(t), parentScope = scope(); await f.left.stage(parentScope, { text: 'Parent' }); const parent = await f.left.publish(parentScope, 1);
  const child = scope('comment', 'native_saved_0001', { parentId: parent.id, ownerId: 'acct_bob' }); await f.left.stage(child, { text: 'Saved native reply' });
  const update = f.leftStore.update.bind(f.leftStore); let lost = false;
  f.leftStore.update = async (path, change) => { const row = await update(path, change); if (!lost && path === locator(parentScope) && row.admission) { lost = true; throw new Error('Lost actual ACK'); } return row; };
  await assert.rejects(f.left.publish(child, 1), { code: 'GROUP_CONTENT_STORAGE' }); assert.equal(lost, true); await f.right.erase(parentScope);
  const saved = await new PodGroupStore({ store: f.rightStore }).publish(child, 1); assert.equal(saved.id, groupIdForScope(child));
  assert.equal((await f.right.commentCandidates('pod_feed', parent.id)).parentRemoved, true); assert.equal((await f.right.readPublished(child)).content.text, 'Saved native reply');
  assert.equal(f.database.read(locator(parentScope)).admission, false);
  const metadata = JSON.stringify(f.database.read('pod-feed-v1/pod_feed/admissions.json')); assert.equal(metadata.includes('acct_bob'), false); assert.equal(metadata.includes('Saved native reply'), false);
});


test('comment readers suppress saved text erased during a held admission-proof observation', { timeout: 10000 }, async () => {
  for (const action of ['published', 'resolve', 'owned']) {
    const f = await fixture(), parent = await f.publish(scope()), child = scope('comment', 'late_proof_0001', { parentId: parent.id }); const entry = await f.publish(child, 'PRIVATE_ERASED_DURING_PROOF');
    const entered = deferred(), release = deferred(), read = f.store.read.bind(f.store); let held = false;
    f.store.read = async path => { const result = await read(path); if (!held && path.includes('/admissions/')) { held = true; entered.resolve(); await release.promise; } return result; };
    const running = action === 'published' ? f.point.readPublished(child) : action === 'resolve' ? f.point.resolvePublished('pod_feed', entry.id, parent.id) : f.point.readOwned(child);
    await entered.promise; try { await f.point.erase(child); } finally { release.resolve(); }
    assert.equal(await running, null, action + ' returned a body erased while its proof waited.');
  }
});


test('pre-stage metadata denies already closed unknown and foreign parents without any writes', async () => {
  const f = await fixture(), parentScope = scope(), parent = await f.publish(parentScope); await f.point.erase(parentScope);
  for (const [parentId, podId] of [[parent.id, 'pod_feed'], ['post_' + 'f'.repeat(64), 'pod_feed'], [parent.id, 'pod_other']]) {
    const child = scope('comment', 'before_stage_0001', { parentId, podId }), before = structuredClone(f.store.values);
    await assert.rejects(f.point.assertCommentStage(child), error => [404, 409].includes(error.status)); assert.deepEqual(f.store.values, before);
  }
});

test('pre-stage winning slot check is read-only and exact fresh retry bypasses a now-closed parent guard', async () => {
  const f = await fixture(), parentScope = scope(), parent = await f.publish(parentScope), child = scope('comment', 'pre_stage_slot_0001', { parentId: parent.id });
  assert.deepEqual(await f.point.assertCommentStage(child), { admitted: false }); await f.point.stage(child, { text: 'Already saved' });
  const update = f.store.update.bind(f.store); let lose = true;
  f.store.update = async (path, change) => { const row = await update(path, change); if (lose && path === locator(parentScope) && row.admission) { lose = false; throw new Error('Lost slot ACK'); } return row; };
  await assert.rejects(f.point.publish(child, 1), { code: 'GROUP_CONTENT_STORAGE' }); const before = structuredClone(f.store.values);
  assert.deepEqual(await new PodGroupStore({ store: f.store }).assertCommentStage(child, () => assert.fail('Won admission reacquired parent authority.')), { admitted: true });
  assert.deepEqual(f.store.values, before); await f.point.erase(parentScope);
  assert.deepEqual(await f.point.assertCommentStage(child, () => assert.fail('Saved retry reacquired closed parent.')), { admitted: true });
});

test('parent removal after an allowed pre-stage check preserves its independently saved unpublished bytes', async () => {
  const f = await fixture(), parentScope = scope(), parent = await f.publish(parentScope), child = scope('comment', 'moving_stage_0001', { parentId: parent.id });
  await f.point.assertCommentStage(child); await f.point.stage(child, { text: 'Legitimately staged before removal' }); await f.point.erase(parentScope);
  await assert.rejects(f.point.publish(child, 1), { code: 'GROUP_CONTENT_ERASED' }); const owned = await f.point.readOwned(child);
  assert.equal(owned.state, 'staged'); assert.equal(owned.entry.content.text, 'Legitimately staged before removal');
});

test('native independent concurrent replies share one bounded parent slot and each retain exact admission evidence', { timeout: 15000 }, async t => {
  let armed = false, puts = 0; const gate = deferred(); t.after(() => gate.resolve()); const parentScope = scope();
  const f = await native(t, { beforeConditionalPut: async ({ path }) => { if (armed && path.endsWith('/' + groupIdForScope(parentScope) + '.json') && ++puts <= 2) { if (puts === 2) gate.resolve(); await gate.promise; } } });
  await f.left.stage(parentScope, { text: 'Parent' }); const parent = await f.left.publish(parentScope, 1);
  const a = scope('comment', 'concurrent_a_0001', { parentId: parent.id, ownerId: 'acct_bob' }), b = scope('comment', 'concurrent_b_0001', { parentId: parent.id, ownerId: 'acct_carol' });
  await f.left.stage(a, { text: 'A' }); await f.right.stage(b, { text: 'B' }); armed = true;
  const results = await Promise.all([f.left.publish(a, 1), f.right.publish(b, 1)]); assert.equal(new Set(results.map(row => row.id)).size, 2); assert.ok(f.database.conflicts > 0);
  const row = f.database.read(locator(parentScope)); assert.deepEqual(Object.keys(row).sort(), ['admission', 'key', 'published', 'schemaVersion', 'state']); assert.equal(row.admission, false);
  assert.equal((await f.right.commentCandidates('pod_feed', parent.id)).candidates.length, 2);
});
