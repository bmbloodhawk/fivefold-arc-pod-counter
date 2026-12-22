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

class PublicTextStore extends MemoryStore {
  async page(path, options) {
    if (!path.endsWith('/posts.json')) return super.page(path, options);
    assert.deepEqual(options, { cursor: null, direction: 'desc', limit: 8 });
    const prefix = path.slice(0, -5) + '/';
    const items = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value)
      .map(([key, value]) => ({ key: key.slice(prefix.length, -5), value }))
      .sort((a, b) => a.key > b.key ? -1 : 1);
    return { items: items.slice(0, 8), nextCursor: items.length > 8 ? items[7].key : null };
  }
}

test('public text requires first reservation consent, exact publication lifetime, current owner and unchanged root', async () => {
  const store = new PublicTextStore(), registry = await make(store);
  const audience = { publicFromVersion: 5, listingLifetime: 7 };
  const post = scope('public_post_1', { kind: 'post' }), content = { text: 'Open invitation' };
  const stage = (s, a) => registry.stage(s, content, undefined, undefined, 9, a);
  const read = (a = audience, owner = post.ownerId, track) => registry.publicPodTexts(post.podId, owner, a, track);
  const privatePost = scope('private_post', { kind: 'post' });
  await stage(privatePost);
  await registry.publish(privatePost, 1);
  await assert.rejects(stage(privatePost, audience), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(stage(post, { ...audience, publicFromVersion: 10 }));
  await assert.rejects(stage(post, { ...audience, listingLifetime: 0 }));
  await assert.rejects(stage(scope('not_public_message'), audience));
  await assert.rejects(registry.stage(post, content, undefined, { prepare() {} }, 8, audience));
  const entry = await stage(post, audience);
  assert.deepEqual(await read(), []);
  await assert.rejects(stage(post), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(stage(post, { ...audience, listingLifetime: 8 }), { code: 'GROUP_CONTENT_CONFLICT' });
  await registry.publish(post, 1);
  assert.deepEqual(await read(), [{ text: content.text, createdAt: 1000 }]);
  assert.deepEqual(await read(audience, 'acct_B'), []);
  assert.deepEqual(await read({ ...audience, publicFromVersion: 6 }), []);
  assert.deepEqual(await read({ ...audience, listingLifetime: 8 }), []);
  const guards = [];
  await read(audience, post.ownerId, finish => guards.push(finish));
  const found = await registry.resolvePublished(post.podId, entry.id);
  await registry.revise(post, { requestId: 'legacy_edit_01', expectedRevision: 1, content: { text: 'Only members' } }, found.placement);
  assert.deepEqual(guards.map(finish => finish()), [true]);
  assert.deepEqual(await read(), []);
});

test('public text reads bound the source page and drop deleted posts without including replies', async () => {
  const store = new PublicTextStore(), registry = await make(store);
  const audience = { publicFromVersion: 1, listingLifetime: 1 };
  const watched = [];
  const read = track => registry.publicPodTexts('pod_group', 'acct_A', audience, track, (source, keys) => {
    assert.equal(source, store);
    watched.push(keys);
  });
  let latest;
  for (let index = 0; index < 10; index++) {
    const post = scope('post_public_' + index, { kind: 'post' });
    const entry = await registry.stage(post, { text: 'post' + index }, undefined, undefined, 3, audience);
    await registry.publish(post, 1);
    if (!latest || latest.id < entry.id) latest = { post, id: entry.id, text: entry.content.text };
  }
  const reply = scope('reply_private', { kind: 'comment', parentId: latest.id });
  await registry.stage(reply, { text: 'Private reply' });
  await registry.publish(reply, 1);
  let release;
  const rows = await read(finish => { release = finish; });
  assert.equal(rows.length, 3);
  assert.equal(rows[0].text, latest.text);
  assert.equal(watched[0][0], 'pod_group');
  assert.match(watched[0][1], /^author_/);
  assert.equal(watched[1].length, 3);
  assert.equal(watched[1][0], latest.id);
  assert.ok(rows.every(row => /^post\d$/.test(row.text)));
  const found = await registry.resolvePublished('pod_group', latest.id);
  await registry.removePublished(latest.post, found.placement);
  assert.equal(release(), true);
  assert.ok((await read()).every(row => row.text !== latest.text));
});

test('an interrupted public reservation cannot accept private bytes, and editing during a final read retires the result', async () => {
  const store = new PublicTextStore(), registry = await make(store);
  const audience = { publicFromVersion: 2, listingLifetime: 3 };
  const post = scope('public_interrupted', { kind: 'post' });
  const update = store.update.bind(store);
  store.update = async (path, change) => {
    if (path.includes('/bodies/')) throw new Error('interrupted');
    return update(path, change);
  };
  const stage = () => registry.stage(post, { text: 'Confirmed public' }, undefined, undefined, 2, audience);
  await assert.rejects(stage());
  store.update = update;
  await assert.rejects(registry.stage(post, { text: 'Private retry' }, undefined, undefined, 2), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(registry.stageStory(post, { text: 'Private story' }, { gameId: 'game_owned', fields: ['durationMs'] },
    () => assert.fail(), 2), { code: 'GROUP_CONTENT_CONFLICT' });
  await stage();
  await registry.publish(post, 1);
  const resolve = registry.resolvePublished.bind(registry);
  registry.resolvePublished = async (...args) => {
    const result = await resolve(...args);
    await registry.revise(post, { requestId: 'during_final_read', expectedRevision: 1, content: { text: 'Private edit' } }, result.placement);
    return result;
  };
  await assert.rejects(registry.publicPodTexts(post.podId, post.ownerId, audience), { code: 'GROUP_CONTENT_UNAVAILABLE' });
});

test('report references remain exact beyond the three preview rows inside one bounded page', async () => {
  let now = 1000;
  const store = new PublicTextStore();
  const registry = new (await import('../src/pod-group-registry.js')).PodGroupRegistry({ store, now: () => now++ });
  const audience = { publicFromVersion: 1, listingLifetime: 1 };
  const publish = async i => {
    const item = scope('post_report_' + i, { kind: 'post' });
    await registry.stage(item, { text: 'same text' }, undefined, undefined, 3, audience);
    await registry.publish(item, 1);
  };
  const read = postRef => registry.publicPodTexts('pod_group', 'acct_A', audience, undefined, undefined, { references: true, postRef });
  await publish(0);
  const [original] = await read();
  for (let i = 1; i <= 3; i++) await publish(i);
  const rows = await read();
  assert.equal(rows.length, 3);
  assert.equal(rows.some(row => row.postRef === original.postRef), false);
  assert.deepEqual(await read(original.postRef), [original]);
  assert.deepEqual(await read('0'.repeat(64)), []);
});

test('a verified report locator survives page churn and still requires current source and audience', async t => {
  let now = 1000;
  const store = new PublicTextStore();
  const registry = new (await import('../src/pod-group-registry.js')).PodGroupRegistry({ store, now: () => now++ });
  const audience = { publicFromVersion: 2, listingLifetime: 1 };
  const publish = async i => {
    const item = scope('report_direct_' + i, { kind: 'post' });
    const entry = await registry.stage(item, { text: 'identical' }, undefined, undefined, 3, audience);
    await registry.publish(item, 1);
    return { item, id: entry.id };
  };
  const original = await publish(0);
  const read = (options, window = audience, owner = 'acct_A', track) =>
    registry.publicPodTexts('pod_group', owner, window, track, undefined, { references: true, ...options });
  const [row] = await read({});
  let postId;
  const { postRef } = row;
  assert.deepEqual(await read({ postRef, onResolved: id => { postId = id; } }), [row]);
  assert.equal(postId, original.id);
  assert.equal(Object.hasOwn(row, 'postId'), false);
  for (let i = 1; i <= 8; i++) await publish(i);
  const newer = await publish(9);
  assert.deepEqual(await read({ postRef }), []);
  store.page = () => assert.fail('direct lookup should not page');
  let finish;
  store.calls.length = 0;
  assert.deepEqual(await read({ postRef, postId }, audience, 'acct_A', guard => { finish = guard; }), [row]);
  t.diagnostic('Direct review reads: ' + store.calls.length);
  assert.ok(store.calls.length <= 14);
  assert.equal(store.calls.filter(([, path]) => path.includes('/bodies/')).length, 1);
  await assert.rejects(read({ postId }));
  await assert.rejects(read({ postRef, postId: 'not-a-post' }));
  assert.deepEqual(await read({ postRef, postId: newer.id, onResolved: () => assert.fail() }), []);
  assert.deepEqual(await read({ postRef, postId }, { ...audience, publicFromVersion: 3 }), []);
  assert.deepEqual(await read({ postRef, postId }, { ...audience, listingLifetime: 2 }), []);
  assert.deepEqual(await read({ postRef, postId }, audience, 'acct_B'), []);
  const found = await registry.resolvePublished('pod_group', postId);
  await registry.removePublished(original.item, found.placement);
  assert.equal(finish(), true);
  assert.deepEqual(await read({ postRef, postId }), []);
});

test('Nearby hide retires only public readers and recovers a lost receipt without touching the discussion', async () => {
  const { watchPendingRead } = await import('../src/pending-read.js');
  const store = new PublicTextStore(), registry = await make(store);
  const audience = { publicFromVersion: 2, listingLifetime: 7 };
  const item = scope('hide_nearby_1', { kind: 'post' }), { podId, ownerId } = item;
  const { id: postId } = await registry.stage(item, { text: 'Public gathering' }, undefined, undefined, 3, audience);
  await registry.publish(item, 1);
  const member = () => registry.resolvePublished(podId, postId);
  const original = await member();
  const read = (options, track, watch) => registry.publicPodTexts(podId, ownerId, audience, track, watch, { references: true, ...options });
  const [row] = await read();
  const target = { postId, postRef: row.postRef, reportId: 'nearby_pod_report_' + 'a'.repeat(64) };
  const other = { ...target, reportId: 'nearby_pod_report_' + 'b'.repeat(64) };
  const marked = (ticket = target) => registry.publicPodTextHidden(podId, ownerId, ticket);
  const retired = (ticket = target, window = audience) => registry.publicPodTextRetired(podId, ownerId, ticket, window);
  const fence = ticket => registry.fencePublicPodText(podId, ownerId, ticket);
  const hide = (confirm, ticket = target) => registry.hidePublicPodText(podId, ownerId, audience, ticket, confirm);
  const confirm = async () => assert.deepEqual(await read(target), [row]);
  const update = store.update.bind(store);
  let lost = true, race = false;
  store.update = async (path, change, options) => {
    if (!options?.beforeWrite) return update(path, change);
    assert.ok(path.endsWith('/locators/' + postId + '.json'));
    const current = await store.read(path);
    const next = change(current);
    if (next === current) return current;
    await options.beforeWrite();
    if (race) {
      race = false;
      await fence(target);
      assert.notDeepEqual(await store.read(path), current);
      return store.update(path, change, options);
    }
    await assert.rejects(read(target), { code: 'GROUP_CONTENT_UNAVAILABLE' });
    assert.deepEqual(await member(), original);
    store.values.set(path, next);
    if (lost) { lost = false; throw new Error('lost acknowledgement'); }
    return next;
  };
  assert.equal(await marked(), false);
  assert.equal(await retired(), false);
  assert.equal(await retired(target, { ...audience, listingLifetime: 8 }), true);
  await assert.rejects(hide(confirm, { ...target, postRef: 'a'.repeat(64) }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  await assert.rejects(hide(() => false), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  await assert.rejects(hide(() => { throw new Error('grant expired'); }), /grant expired/);
  race = true;
  let attempts = 0;
  await assert.rejects(hide(async () => {
    await confirm();
    return ++attempts === 1;
  }), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.equal(attempts, 2);
  assert.equal(await marked(), false);
  assert.deepEqual(await read(), [row]);
  const guards = [], watchers = [];
  const privateGuard = watchPendingRead(store, [postId]);
  await read({}, end => guards.push(end), (source, keys) => watchers.push(watchPendingRead(source, keys)));
  await read(target, end => guards.push(end));
  await assert.rejects(hide(confirm), { code: 'GROUP_CONTENT_STORAGE' });
  assert.deepEqual(guards.map(end => end()), [true, true]);
  assert.ok(watchers.map(end => end()).includes(true));
  assert.equal(privateGuard(), false);
  assert.deepEqual(await member(), original);
  assert.deepEqual(await read(), []);
  assert.deepEqual(await read(target), []);
  assert.equal(await marked(), true);
  assert.equal(await marked(other), false);
  assert.equal(await retired(other), true);
  assert.equal(await retired(), false);
  await assert.rejects(fence(target), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(await fence(other), true);
  assert.equal(await registry.publicPodTextHidden(podId, 'acct_B', target), false);
  assert.equal(await hide(() => assert.fail()), true);
  await assert.rejects(hide(confirm, other), { code: 'GROUP_CONTENT_UNAVAILABLE' });
  assert.ok(!JSON.stringify([...store.values]).includes(target.reportId));
  await registry.removePublished(item, original.placement);
  assert.equal(await member(), null);
  assert.equal(await marked(), true);
  assert.deepEqual(await read(), []);
});
