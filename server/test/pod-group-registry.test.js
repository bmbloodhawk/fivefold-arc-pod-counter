import assert from 'node:assert/strict';
import test from 'node:test';
import { PodGroupStore } from '../src/pod-group-store.js';
import { createHash } from 'node:crypto';

const scope = (request = 'create_0001', extra = {}) => ({ podId: 'pod_group', ownerId: 'acct_A', createRequestId: request, kind: 'message', ...extra });
const make = async store => new (await import('../src/pod-group-registry.js')).PodGroupRegistry({ store, now: () => 1000 });
class MemoryStore {
  values = new Map(); calls = [];
  async read(path) { this.calls.push(['read', path]); return structuredClone(this.values.get(path) ?? null); }
  async update(path, change) {
    this.calls.push(['update', path]); const current = await this.read(path);
    change(structuredClone(current)); const next = change(structuredClone(current));
    this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { cursor, limit, direction }) {
    assert.equal(direction, 'asc'); this.calls.push(['page', path, { cursor, limit }]);
    const prefix = path.slice(0, -5) + '/';
    const bucket = this.values.get(prefix.slice(0, -6) + '.json');
    const rows = Object.entries(bucket?.refs || {}).map(([key, value]) => ({ key, value: structuredClone(value) }))
      .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0).filter(row => !cursor || row.key > cursor);
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].key : null };
  }
}
async function drain(registry, kind, id, limit = 2) {
  for (let step = 0; step < 600; step++) { const result = await registry[kind](id, { limit }); if (result.erased) return; }
  assert.fail('Bounded test cleanup did not finish.');
}

test('actual stage enrolls both exact tuple references before any point write and preserves retry identity', async () => {
  const memory = new MemoryStore(), registry = await make(memory), target = scope();
  const update = memory.update.bind(memory);
  memory.update = async (path, change) => {
    if (path.startsWith('pod-group-v1/')) {
      const live = [...memory.values].filter(([key, value]) => key.includes('/buckets/') && Object.values(value.refs || {}).some(ref => ref?.createRequestId === target.createRequestId));
      assert.equal(live.length, 2, 'Point write happened without both registrations.');
    }
    return update(path, change);
  };
  const first = await registry.stage(target, { text: 'PRIVATE_TEXT' });
  assert.deepEqual(await registry.stage(target, { text: 'PRIVATE_TEXT' }), first);
  await registry.publish(target, 1);
  assert.equal((await registry.readPublished(target)).content.text, 'PRIVATE_TEXT');
  assert.deepEqual((await registry.listAuthor('acct_A')).items, [target]);
  assert.deepEqual((await registry.listPod('pod_group')).items, [target]);
  assert.ok(!JSON.stringify([...memory.values].filter(([path]) => path.startsWith('pod-group-registry-v1/'))).includes('PRIVATE_TEXT'));
});

test('stage checks both roots once between completed enrollment and the first point write', async () => {
  const memory = new MemoryStore(), registry = await make(memory);
  await registry.stage(scope(), { text: 'A message' });
  const firstPoint = memory.calls.findIndex(([, path]) => path.startsWith('pod-group-v1/'));
  assert.ok(firstPoint > 0);
  const before = memory.calls.slice(0, firstPoint);
  const lastEnrollment = before.findLastIndex(([method]) => method === 'update');
  // After the Pod bucket is saved, a final author bucket check is needed even
  // though author enrollment was checked earlier. A second copy adds no proof.
  const checks = before.slice(lastEnrollment + 1).filter(([method, path]) =>
    method === 'read' && path.includes('/author_') && path.includes('/buckets/'));
  assert.equal(checks.length, 1);
});

test('partial two-index registration has no body and exact retry completes the same known tuple', async () => {
  const memory = new MemoryStore(), registry = await make(memory), target = scope();
  const update = memory.update.bind(memory); let fail = true;
  memory.update = async (path, change) => { if (fail && path.includes('/pod_group/')) throw new Error('PRIVATE_DEPENDENCY'); return update(path, change); };
  await assert.rejects(registry.stage(target, { text: 'no body yet' }), { code: 'GROUP_REGISTRY_STORAGE' });
  assert.ok(![...memory.values.keys()].some(path => path.startsWith('pod-group-v1/')));
  assert.deepEqual((await registry.listAuthor('acct_A')).items, [target]);
  fail = false; const saved = await registry.stage(target, { text: 'no body yet' });
  assert.equal(saved.revision, 1); assert.deepEqual((await registry.listPod('pod_group')).items, [target]);
});

test('whole-author cleanup is fixed-target, closes missing scopes, keeps peer markers and preserves independent content', async () => {
  const memory = new MemoryStore(), registry = await make(memory), point = new PodGroupStore({ store: memory });
  const a = scope(), otherPod = scope('create_0002', { podId: 'pod_other' }), b = scope('create_0003', { ownerId: 'acct_B' });
  for (const target of [a, otherPod, b]) { await registry.stage(target, { text: target.ownerId }); await registry.publish(target, 1); }
  await drain(registry, 'eraseAuthor', 'acct_A', 1);
  for (const target of [a, otherPod]) { assert.equal(await point.readPublished(target), null); await assert.rejects(registry.stage(target, { text: 'late' }), { code: 'GROUP_REGISTRY_CLOSED' }); }
  assert.equal((await registry.readPublished(b)).content.text, 'acct_B');
  await registry.stage(scope('create_0004', { ownerId: 'acct_B', podId: 'pod_other' }), { text: 'still open' });
  assert.equal((await registry.listPod('pod_group')).items.length, 1);
  const peerBuckets = [...memory.values].filter(([path]) => path.includes('/pod_group/buckets/'));
  assert.ok(peerBuckets.some(([, value]) => Object.values(value.refs || {}).some(ref => ref?.state === 'erased')));
  await registry.eraseAuthor('acct_missing');
  await assert.rejects(registry.stage(scope('create_missing', { ownerId: 'acct_missing' }), { text: 'late' }), { code: 'GROUP_REGISTRY_CLOSED' });
});

test('whole-Pod cleanup preserves other Pods and author enrollment while pre-tombstoning registered uncreated bodies', async () => {
  const memory = new MemoryStore(), registry = await make(memory), point = new PodGroupStore({ store: memory });
  const created = scope(), pending = scope('pending_0001', { ownerId: 'acct_B' }), other = scope('create_other', { podId: 'pod_other' });
  await registry.stage(created, { text: 'remove' }); await registry.register(pending); await registry.stage(other, { text: 'keep' }); await registry.publish(other, 1);
  await drain(registry, 'erasePod', 'pod_group', 1);
  assert.equal(await point.readPublished(created), null);
  await assert.rejects(point.stage(pending, { text: 'held writer' }), { code: 'GROUP_CONTENT_ERASED' });
  assert.equal((await registry.readPublished(other)).content.text, 'keep');
  await registry.stage(scope('create_fresh', { podId: 'pod_fresh' }), { text: 'author still open' });
  await assert.rejects(registry.stage(scope('create_late'), { text: 'late Pod write' }), { code: 'GROUP_REGISTRY_CLOSED' });
});

test('unknown acknowledgements during registration and cleanup retain witnesses until exact completion', async () => {
  for (const phase of ['author-head', 'author-bucket', 'pod-head', 'pod-bucket', 'point-erase', 'peer-marker', 'own-retire', 'head-retire']) {
    const memory = new MemoryStore(), registry = await make(memory), target = scope();
    const cleanup = ['point-erase', 'peer-marker', 'own-retire', 'head-retire'].includes(phase);
    if (cleanup) await registry.stage(target, { text: 'PRIVATE_BODY' });
    const update = memory.update.bind(memory); let lost = false;
    memory.update = async (path, change) => {
      const saved = await update(path, change);
      const author = path.includes('/author_'), pod = path.includes('/pod_group/'), bucket = path.includes('/buckets/'), head = path.endsWith('/head.json');
      const matches = phase === 'author-head' ? author && head : phase === 'author-bucket' ? author && bucket
        : phase === 'pod-head' ? pod && head : phase === 'pod-bucket' ? pod && bucket
          : phase === 'point-erase' ? path.startsWith('pod-group-v1/') && saved.state === 'erased'
            : phase === 'peer-marker' ? pod && bucket && Object.values(saved.refs || {}).some(ref => ref?.state === 'erased')
              : phase === 'own-retire' ? author && bucket && saved.state === 'closed' : author && head && saved.state === 'closed';
      if (!lost && matches) { lost = true; throw new Error('PRIVATE_UNKNOWN_ACK'); } return saved;
    };
    if (cleanup) {
      let rejected = false;
      for (let attempt = 0; attempt < 4 && !rejected; attempt++) {
        try { await registry.eraseAuthor('acct_A', { limit: 1 }); } catch (error) { assert.equal(error.code, 'GROUP_REGISTRY_STORAGE'); rejected = true; }
      }
      assert.equal(rejected, true); await drain(await make(memory), 'eraseAuthor', 'acct_A', 1);
      assert.ok(!JSON.stringify([...memory.values]).includes('PRIVATE_BODY'));
    } else {
      await assert.rejects(registry.stage(target, { text: 'retry' }), { code: 'GROUP_REGISTRY_STORAGE' });
      assert.ok(![...memory.values.keys()].some(path => path.startsWith('pod-group-v1/')));
      await (await make(memory)).stage(target, { text: 'retry' });
    }
    assert.equal(lost, true);
  }
});

test('corrupt references or body failures cannot be discarded as complete; valid body corruption remains erasable', async () => {
  const memory = new MemoryStore(), registry = await make(memory), target = scope();
  const first = await registry.stage(target, { text: 'PRIVATE_BODY' });
  const body = [...memory.values.keys()].find(path => path.includes('/entries/') && path.includes(first.id));
  memory.values.set(body, { corrupt: 'PRIVATE_BODY' });
  const bucket = [...memory.values.keys()].find(path => path.includes('/author_') && path.includes('/buckets/'));
  const valid = structuredClone(memory.values.get(bucket));
  const refKey = Object.keys(valid.refs)[0]; memory.values.get(bucket).refs[refKey] = { bad: true };
  await assert.rejects(registry.eraseAuthor('acct_A'), { code: 'GROUP_REGISTRY_STORAGE' });
  assert.ok(JSON.stringify(memory.values.get(body)).includes('PRIVATE_BODY'));
  memory.values.set(bucket, valid); await drain(registry, 'eraseAuthor', 'acct_A');
  assert.deepEqual(memory.values.get(body), { schemaVersion: 1, state: 'erased' });
});

test('fixed input and canonical write acknowledgements prevent retargeting and false cleanup', async () => {
  const reverse = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverse(item)])) : value;
  const memory = new MemoryStore(), registry = await make(memory), target = scope(), body = { text: 'original' };
  const update = memory.update.bind(memory); let changed = false;
  memory.update = async (...args) => { if (!changed) { changed = true; target.ownerId = 'acct_B'; body.text = 'mutated'; } return reverse(await update(...args)); };
  await registry.stage(target, body); await registry.publish(scope(), 1);
  assert.equal((await registry.readPublished(scope())).content.text, 'original');
  memory.update = async (path, change) => {
    const saved = await update(path, change);
    return path.includes('/author_') && path.endsWith('/head.json') ? { schemaVersion: 1, state: 'closed' } : saved;
  };
  await assert.rejects(registry.eraseAuthor('acct_A'), { code: 'GROUP_REGISTRY_STORAGE' });
  memory.update = update; await drain(registry, 'eraseAuthor', 'acct_A');
});

test('bounded discovery continues through per-reference tombstones and source-bound cursors', async () => {
  const memory = new MemoryStore(), registry = await make(memory), expected = [];
  for (let i = 0; i < 40; i++) { const target = scope(`create_${String(i).padStart(4, '0')}`, { podId: `pod_${i}` }); await registry.register(target); expected.push(target); }
  await drain(registry, 'erasePod', 'pod_4');
  const seen = []; let cursor = null, pages = 0;
  do {
    const page = await registry.listAuthor('acct_A', { limit: 3, cursor }); cursor = page.nextCursor; pages++; seen.push(...page.items);
    assert.ok(page.items.length <= 3);
    if (cursor) await assert.rejects(registry.listAuthor('acct_B', { limit: 3, cursor }), { code: 'GROUP_REGISTRY_INPUT' });
  } while (cursor);
  assert.equal(seen.length, 39); assert.equal(new Set(seen.map(item => item.createRequestId)).size, 39); assert.ok(pages > 1);
  assert.ok(memory.calls.filter(call => call[0] === 'page').every(call => call[2].limit <= 20));
});

test('invalid content and revisions are captured before any registry I/O', async () => {
  const memory = new MemoryStore(), registry = await make(memory);
  await assert.rejects(registry.stage(scope(), { text: '' }), { code: 'GROUP_CONTENT_INPUT' });
  await assert.rejects(registry.revise(scope(), { requestId: 'change_0001', expectedRevision: 0, content: { text: 'bad revision' } }), { code: 'GROUP_CONTENT_INPUT' });
  await assert.rejects(registry.publish(scope(), 0), { code: 'GROUP_CONTENT_INPUT' });
  assert.equal(memory.calls.length, 0); assert.equal(memory.values.size, 0);
});

test('a saturated non-evicting peer bucket fences an absent partial reference without blocking cleanup', { timeout: 15000 }, async () => {
  const memory = new MemoryStore(), registry = await make(memory), target = scope();
  const update = memory.update.bind(memory);
  memory.update = async (path, change) => { if (path.includes('/pod_group/buckets/')) throw new Error('Interrupted second enrollment'); return update(path, change); };
  await assert.rejects(registry.stage(target, { text: 'not created' }), { code: 'GROUP_REGISTRY_STORAGE' });
  memory.update = update;
  const prefix = createHash('sha256').update(JSON.stringify(target)).digest('hex').slice(0, 2);
  const matches = [];
  for (let i = 0; i < 200000 && matches.length < 128; i++) {
    const candidate = scope(`fill_${String(i).padStart(8, '0')}`, { ownerId: 'acct_B' });
    if (createHash('sha256').update(JSON.stringify(candidate)).digest('hex').startsWith(prefix)) matches.push(candidate);
  }
  assert.equal(matches.length, 128);
  for (const candidate of matches) await registry.register(candidate);
  await drain(registry, 'eraseAuthor', 'acct_A', 1);
  const peer = memory.values.get(`pod-group-registry-v1/pod_group/buckets/b_${prefix}.json`);
  assert.equal(Object.keys(peer.refs).length, 128);
  assert.ok(!Object.values(peer.refs).some(ref => ref.ownerId === 'acct_A'));
  await assert.rejects(registry.stage(target, { text: 'late' }), { code: 'GROUP_REGISTRY_CLOSED' });
});

test('Pod completion does not discard an author-only repair intent that never entered the Pod namespace', async () => {
  const memory = new MemoryStore(), registry = await make(memory), target = scope();
  const update = memory.update.bind(memory);
  memory.update = async (path, change) => { if (path.includes('/pod_group/')) throw new Error('Pod enrollment never began'); return update(path, change); };
  await assert.rejects(registry.stage(target, { text: 'never staged' }), { code: 'GROUP_REGISTRY_STORAGE' });
  memory.update = update;
  assert.deepEqual(await registry.erasePod('pod_group'), { erased: true });
  assert.deepEqual((await registry.listAuthor('acct_A')).items, [target]);
  assert.ok(![...memory.values.keys()].some(path => path.startsWith('pod-group-v1/')));
  await assert.rejects(registry.stage(target, { text: 'late' }), { code: 'GROUP_REGISTRY_CLOSED' });
  await drain(registry, 'eraseAuthor', 'acct_A');
  assert.deepEqual((await registry.listAuthor('acct_A')).items, []);
});

test('a damaged peer-cleanup route blocks completion until its metadata witness is repaired', async () => {
  const memory = new MemoryStore(), registry = await make(memory), target = scope();
  await registry.stage(target, { text: 'original' });
  const update = memory.update.bind(memory); let lost = false;
  memory.update = async (path, change) => {
    const saved = await update(path, change);
    if (!lost && path.includes('/author_') && path.includes('/buckets/') && Object.values(saved.refs || {}).some(ref => ref?.state === 'erased')) {
      lost = true; throw new Error('Lost peer acknowledgement');
    }
    return saved;
  };
  await assert.rejects(registry.erasePod('pod_group'), { code: 'GROUP_REGISTRY_STORAGE' }); memory.update = update;
  const path = [...memory.values.keys()].find(path => path.includes('/author_') && path.includes('/buckets/'));
  const original = structuredClone(memory.values.get(path)), key = Object.keys(original.refs)[0];
  memory.values.get(path).refs[key].peer = 'pod_wrong';
  await assert.rejects(registry.eraseAuthor('acct_A'), { code: 'GROUP_REGISTRY_STORAGE' });
  assert.ok(memory.values.get(path).refs[key]);
  memory.values.set(path, original); await drain(registry, 'eraseAuthor', 'acct_A'); await drain(registry, 'erasePod', 'pod_group');
  assert.ok(!JSON.stringify([...memory.values]).includes('acct_A'));
});

test('registry carries immutable discussion evidence for story posts and ordinary posts through reply admission', async () => {
  const memory = new MemoryStore(), registry = await make(memory);
  const story = scope('version_story', { kind: 'post' }), body = { text: 'Story' };
  const selection = { gameId: 'game_owned', fields: ['durationMs'] };
  const resolve = async () => ({ kind: 'saved-game', schemaVersion: 1, facts: { durationMs: 42 } });
  const first = await registry.stageStory(story, body, selection, resolve, 5);
  await registry.publish(story, 1);
  assert.deepEqual(await registry.stageStory(story, body, selection, resolve, 13), first);
  assert.equal(await registry.discussionRootVersion(story.podId, first.id), 5);
  const parent = scope('version_post', { kind: 'post' });
  const post = await registry.stage(parent, body, undefined, undefined, 8);
  await registry.publish(parent, 1);
  const child = scope('version_reply', { kind: 'comment', parentId: post.id });
  await registry.stage(child, { text: 'Newer reply' });
  await registry.publish(child, 1);
  assert.equal(await registry.discussionRootVersion(parent.podId, post.id), 8);
  const found = await registry.resolvePublished(parent.podId, post.id);
  await registry.removePublished(parent, found.placement);
  assert.equal(await registry.discussionRootVersion(parent.podId, post.id), 8);
});

test('final member checks receive the original root ID for empty live threads and anonymous removal markers', async () => {
  const registry = await make(new MemoryStore()), parent = scope('watch_empty_thread', { kind: 'post' });
  const { podId, ownerId } = parent;
  const { id } = await registry.stage(parent, { text: 'Root' }, undefined, undefined, 2);
  await registry.publish(parent, 1);
  const found = await registry.resolvePublished(podId, id);
  await registry.removePublished(parent, found.placement);
  for (const [purpose, input] of [
    ['live-authorize', { podId, surface: 'discussions', parentId: id }],
    ['live-entry', { podId, surface: 'discussions', kind: 'post', id }],
  ]) {
    const prepared = await registry[purpose === 'live-entry' ? 'prepareMemberLiveEntry' : 'prepareMemberLiveAuthorization'](ownerId, input);
    const binding = JSON.stringify(input);
    const handle = await registry.projectMemberAuthors(ownerId, podId, purpose, prepared, async () => new Map(), input.parentId, binding);
    let seen;
    await registry.finalizeMemberResponse(ownerId, podId, purpose, handle, async (authors, rootIds) => {
      assert.equal(authors.size, 0);
      seen = rootIds;
      return new Map();
    }, input.parentId, binding);
    assert.deepEqual(seen, [id]);
  }
});
