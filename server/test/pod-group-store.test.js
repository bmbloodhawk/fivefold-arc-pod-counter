import assert from 'node:assert/strict';
import test from 'node:test';

const scope = (request = 'create_0001', extra = {}) => ({ podId: 'pod_group', ownerId: 'acct_A', createRequestId: request, kind: 'message', ...extra });
const meetup = (title = 'Friday') => ({ title, startsAt: 1_900_000_000_000, timeZone: 'America/Los_Angeles', place: { kind: 'public-venue', label: 'Local game shop' }, status: 'scheduled' });
const load = async (store, now = () => 1000) => new (await import('../src/pod-group-store.js')).PodGroupStore({ store, now });
class MemoryStore {
  values = new Map();
  calls = [];
  async read(path) { this.calls.push(['read', path]); return structuredClone(this.values.get(path) ?? null); }
  async update(path, change) {
    this.calls.push(['update', path]);
    const current = await this.read(path);
    change(structuredClone(current)); // The native adapter may retry a callback.
    const next = change(structuredClone(current));
    this.values.set(path, structuredClone(next));
    return structuredClone(next);
  }
  async page(path, { limit, cursor, direction }) {
    this.calls.push(['page', path, { limit, cursor, direction }]);
    const prefix = path.slice(0, -5) + '/';
    const rows = [...this.values].filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key: key.slice(prefix.length, -5), value: structuredClone(value) }))
      .sort((a, b) => a.key.localeCompare(b.key) * (direction === 'asc' ? 1 : -1))
      .filter(row => !cursor || (direction === 'asc' ? row.key > cursor : row.key < cursor));
    return { items: rows.slice(0, limit), nextCursor: rows.length > limit ? rows[limit - 1].key : null };
  }
}

test('stage/publish exact retries preserve identity, time and detached literal content', async () => {
  const memory = new MemoryStore(); let time = 1000;
  const store = await load(memory, () => time++), target = scope();
  const first = await store.stage(target, { text: '<literal>\nhello' });
  assert.equal(first.revision, 1); assert.equal(await store.readPublished(target), null);
  const retry = await store.stage(target, { text: '<literal>\nhello' });
  assert.deepEqual(retry, first);
  const published = await store.publish(target, 1);
  assert.deepEqual(await store.publish(target, 1), published);
  published.content.text = 'mutated';
  assert.equal((await store.readPublished(target)).content.text, '<literal>\nhello');
  await assert.rejects(store.stage(target, { text: 'changed' }), { code: 'GROUP_CONTENT_CONFLICT' });
  const ids = [first.id];
  for (const extra of [{ ownerId: 'acct_B' }, { podId: 'pod_other' }, { kind: 'meetup' }]) {
    const next = await store.stage(scope('create_0001', extra), extra.kind ? meetup() : { text: 'other' }); ids.push(next.id);
    assert.equal(await store.readPublished(scope('create_0001', extra)), null);
  }
  assert.equal(new Set(ids).size, 4);
});

test('meetup revisions/cancellation retain one plan and reject changed, old and reused operations', async () => {
  const memory = new MemoryStore(), store = await load(memory), target = scope('plan_0001', { kind: 'meetup' });
  const first = await store.stage(target, meetup()); await store.publish(target, 1);
  const input = { requestId: 'update_0001', expectedRevision: 1, content: meetup('Saturday') };
  const second = await store.revise(target, input);
  assert.equal(second.id, first.id); assert.equal(second.createdAt, first.createdAt); assert.equal(second.revision, 2);
  assert.deepEqual(await store.revise(target, input), second);
  await assert.rejects(store.revise(target, { ...input, content: meetup('changed') }), { code: 'GROUP_CONTENT_CONFLICT' });
  const third = await store.revise(target, { requestId: 'update_0002', expectedRevision: 2, content: { ...meetup('Saturday'), status: 'cancelled' } });
  assert.equal(third.revision, 3); assert.equal(third.content.place.label, 'Local game shop');
  await assert.rejects(store.revise(target, input), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(store.revise(target, { ...input, expectedRevision: 3 }), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(store.publish(target, 2), { code: 'GROUP_CONTENT_CONFLICT' });
  await assert.rejects(store.stage(target, meetup()), { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal((await store.history(target.podId)).entries.length, 1);
  await store.erase(target); assert.equal(await store.readPublished(target), null);
});

test('strict scope/content/cursor bounds fail before writes', async () => {
  const memory = new MemoryStore(), store = await load(memory);
  for (const target of [scope('', {}), scope('request_01', { podId: '../pod' }), { ...scope(), surprise: true }, scope('request_01', { ownerId: 'not-account' })]) {
    await assert.rejects(store.stage(target, { text: 'hello' }), { code: 'GROUP_CONTENT_INPUT' });
  }
  for (const content of [{ text: '' }, { text: 'x'.repeat(8193) }, { text: 'hello', attachment: true }, { text: '\u0000' }]) {
    await assert.rejects(store.stage(scope(), content), { code: 'GROUP_CONTENT_INPUT' });
  }
  for (const content of [{ ...meetup(), timeZone: 'Unknown/Zone' }, { ...meetup(), timeZone: '+01:00' }, { ...meetup(), startsAt: NaN },
    { ...meetup(), address: 'private' }, { ...meetup(), place: { kind: 'private-area', label: 'Westside', latitude: 1 } },
    { ...meetup(), status: 'playing-now' }]) {
    await assert.rejects(store.stage(scope('plan_0001', { kind: 'meetup' }), content), { code: 'GROUP_CONTENT_INPUT' });
  }
  for (const options of [{ limit: 21 }, { cursor: 'bad' }, { extra: true }, { direction: 'sideways' }]) {
    await assert.rejects(store.history('pod_group', options), { code: 'GROUP_CONTENT_INPUT' });
  }
  assert.equal(memory.calls.length, 0);
});

test('bounded equal-time history reaches retained rows through staged/tombstoned entries and stable edits', async () => {
  const memory = new MemoryStore(), store = await load(memory), expected = [];
  for (let i = 0; i < 47; i++) {
    const target = scope(`create_${String(i).padStart(4, '0')}`), row = await store.stage(target, { text: `entry ${i}` });
    if (i % 7) { await store.publish(target, 1); expected.push(row.id); }
    if (i === 4) { await store.erase(target); expected.splice(expected.indexOf(row.id), 1); }
  }
  const seen = []; let cursor = null, calls = 0;
  do {
    const page = await store.history('pod_group', { limit: 6, cursor }); calls++;
    assert.ok(page.entries.length <= 6); seen.push(...page.entries.map(row => row.id)); cursor = page.nextCursor;
    if (cursor) {
      await assert.rejects(store.history('pod_other', { limit: 6, cursor }), { code: 'GROUP_CONTENT_INPUT' });
      await assert.rejects(store.history('pod_group', { limit: 6, cursor, direction: 'desc' }), { code: 'GROUP_CONTENT_INPUT' });
    }
  } while (cursor);
  assert.equal(calls, 8); assert.deepEqual(seen, expected.sort()); assert.equal(new Set(seen).size, seen.length);
  const newest = await store.history('pod_group', { limit: 6, direction: 'desc' });
  assert.deepEqual(newest.entries.map(row => row.id), [...seen].reverse().slice(0, newest.entries.length));
  assert.ok(memory.calls.filter(call => call[0] === 'page').every(call => call[2].limit <= 20));
});

test('erase before create and erase of damaged body leave no authored values or digests and preserve other owners', async () => {
  const memory = new MemoryStore(), store = await load(memory), target = scope();
  await store.erase(target); await store.erase(target);
  await assert.rejects(store.stage(target, { text: 'never saved' }), { code: 'GROUP_CONTENT_ERASED' });
  const other = scope('create_other', { ownerId: 'acct_B' }); await store.stage(other, { text: 'independent' }); await store.publish(other, 1);
  const damaged = scope('create_broken'), row = await store.stage(damaged, { text: 'PRIVATE_BODY' });
  const bodyPath = [...memory.values.keys()].find(path => path.includes('/entries/') && path.includes(row.id));
  memory.values.set(bodyPath, { damaged: 'PRIVATE_BODY', bodyDigest: 'PRIVATE_DIGEST' });
  await assert.rejects(store.publish(damaged, 1), { code: 'GROUP_CONTENT_STORAGE' });
  await store.erase(damaged);
  assert.deepEqual(memory.values.get(bodyPath), { schemaVersion: 1, state: 'erased' });
  assert.ok(!JSON.stringify([...memory.values]).includes('PRIVATE'));
  assert.equal((await store.readPublished(other)).content.text, 'independent');
});

test('unknown acknowledgements recover placement/stage/publish/revision/erase without duplicate writes', async () => {
  for (const phase of ['placement', 'stage', 'publish', 'revise', 'erase', 'erase-locator']) {
    const memory = new MemoryStore(), store = await load(memory), target = scope('plan_0001', { kind: 'meetup' });
    if (!['placement', 'stage'].includes(phase)) { await store.stage(target, meetup()); if (phase !== 'publish') await store.publish(target, 1); }
    const update = memory.update.bind(memory); let lost = false;
    memory.update = async (path, change) => {
      const result = await update(path, change);
      const matches = ['placement', 'erase-locator'].includes(phase) ? path.includes('/locators/') : path.includes('/entries/');
      if (!lost && matches) { lost = true; throw new Error('PRIVATE_LOST_ACK'); }
      return result;
    };
    const action = () => phase.startsWith('erase') ? store.erase(target)
      : phase === 'publish' ? store.publish(target, 1)
        : phase === 'revise' ? store.revise(target, { requestId: 'update_0001', expectedRevision: 1, content: meetup('Saturday') })
          : store.stage(target, meetup());
    await assert.rejects(action(), { code: 'GROUP_CONTENT_STORAGE' }); await action();
    const bodies = [...memory.values].filter(([path]) => path.includes('/entries/'));
    assert.equal(bodies.length, 1); assert.equal(lost, true);
    if (phase.startsWith('erase')) assert.deepEqual(bodies[0][1], { schemaVersion: 1, state: 'erased' });
    else assert.equal(bodies[0][1].revision, phase === 'revise' ? 2 : 1);
  }
});

test('inputs freeze before awaits; malformed storage acknowledgements and closed locators fail safely', async () => {
  const memory = new MemoryStore(), store = await load(memory), target = scope(), content = { text: 'original' };
  const update = memory.update.bind(memory); let changed = false;
  memory.update = async (...args) => { if (!changed) { changed = true; target.ownerId = 'acct_B'; content.text = 'changed'; } return update(...args); };
  await store.stage(target, content); await store.publish(scope(), 1);
  assert.equal((await store.readPublished(scope())).content.text, 'original');
  const locator = [...memory.values.keys()].find(path => path.includes('/locators/'));
  memory.values.set(locator, { schemaVersion: 1, state: 'open', key: 'broken' });
  await assert.rejects(store.erase(scope()), { code: 'GROUP_CONTENT_STORAGE' });
  memory.update = async () => ({ wrong: true });
  await assert.rejects(store.stage(scope('create_other'), { text: 'safe' }), { code: 'GROUP_CONTENT_STORAGE' });
});

test('used-operation capacity fails explicitly without evicting content or retry evidence', async () => {
  const memory = new MemoryStore(), store = await load(memory), target = scope('plan_0001', { kind: 'meetup' });
  await store.stage(target, meetup()); await store.publish(target, 1);
  for (let revision = 1; revision < 128; revision++) {
    await store.revise(target, { requestId: `update_${String(revision).padStart(4, '0')}`, expectedRevision: revision, content: meetup(`Revision ${revision + 1}`) });
  }
  await assert.rejects(store.revise(target, { requestId: 'update_limit', expectedRevision: 128, content: meetup('Too far') }), { code: 'GROUP_CONTENT_LIMIT' });
  assert.equal((await store.readPublished(target)).revision, 128);
});

test('malformed or unordered physical history pages fail closed', async () => {
  const memory = new MemoryStore(), store = await load(memory), target = scope();
  const row = await store.stage(target, { text: 'hello' }); await store.publish(target, 1);
  const key = [...memory.values.keys()].find(path => path.includes('/entries/') && path.includes(row.id)).split('/').at(-1).slice(0, -5);
  const value = [...memory.values].find(([path]) => path.includes('/entries/'))[1];
  for (const page of [{ items: [], nextCursor: undefined }, { items: [], nextCursor: key },
    { items: [{ key, value }, { key, value }], nextCursor: null }]) {
    memory.page = async () => page;
    await assert.rejects(store.history('pod_group'), { code: 'GROUP_CONTENT_STORAGE' });
  }
});

test('valid-shaped locator acknowledgements cannot move or discard the cleanup witness', async () => {
  for (const action of ['stage', 'erase']) {
    const memory = new MemoryStore(), store = await load(memory), target = scope();
    if (action === 'erase') { await store.stage(target, { text: 'PRIVATE_BODY' }); await store.publish(target, 1); }
    const update = memory.update.bind(memory);
    memory.update = async (path, change) => {
      const result = await update(path, change);
      if (path.includes('/locators/')) return { ...result, key: action === 'erase' ? '' : result.key.replace('0000000000001000', '0000000000001001') };
      return result;
    };
    await assert.rejects(action === 'erase' ? store.erase(target) : store.stage(target, { text: 'PRIVATE_BODY' }), { code: 'GROUP_CONTENT_STORAGE' });
    if (action === 'stage') assert.equal([...memory.values.keys()].filter(path => path.includes('/entries/')).length, 0);
    memory.update = update; await store.erase(target);
    assert.ok(!JSON.stringify([...memory.values]).includes('PRIVATE_BODY'));
  }
});

test('valid-shaped body tampering fails integrity checks but remains erasable', async () => {
  for (const tamper of [body => { body.content.title = 'PRIVATE_TAMPER'; }, body => { body.content.place.label = 'PRIVATE_TAMPER'; },
    body => { body.updatedAt++; }, body => { body.lastRequestId = body.createRequestId; }]) {
    const memory = new MemoryStore(), store = await load(memory), target = scope('plan_0001', { kind: 'meetup' });
    const first = await store.stage(target, meetup()); await store.publish(target, 1);
    await store.revise(target, { requestId: 'change_0001', expectedRevision: 1, content: meetup('Saturday') });
    const path = [...memory.values.keys()].find(path => path.includes('/entries/') && path.includes(first.id));
    const damaged = structuredClone(memory.values.get(path)); tamper(damaged); memory.values.set(path, damaged);
    for (const action of [() => store.readPublished(target), () => store.history('pod_group'), () => store.publish(target, 2),
      () => store.revise(target, { requestId: 'change_0002', expectedRevision: 2, content: meetup('Sunday') })]) {
      await assert.rejects(action(), { code: 'GROUP_CONTENT_STORAGE' });
    }
    await store.erase(target); assert.deepEqual(memory.values.get(path), { schemaVersion: 1, state: 'erased' });
  }
});

test('valid storage acknowledgements and records accept reordered JSON fields', async () => {
  const reverse = value => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reverse(child)])) : value;
  const memory = new MemoryStore(), update = memory.update.bind(memory), store = await load(memory), target = scope('plan_0001', { kind: 'meetup' });
  memory.update = async (...args) => reverse(await update(...args));
  const first = await store.stage(target, meetup()); await store.publish(target, 1);
  await store.revise(target, { requestId: 'change_0001', expectedRevision: 1, content: meetup('Saturday') });
  for (const [path, value] of memory.values) memory.values.set(path, reverse(value));
  assert.equal((await store.readPublished(target)).revision, 2);
  assert.equal((await store.history('pod_group')).entries[0].id, first.id);
  await store.erase(target); assert.equal(await store.readPublished(target), null);
});

test('discussion roots freeze the first observed Pod version across publish, replay, edit and removal', async () => {
  const memory = new MemoryStore(), store = await load(memory);
  for (const kind of ['message', 'post', 'meetup']) {
    const target = scope('versioned_' + kind, { kind }), body = kind === 'meetup' ? meetup() : { text: 'First' };
    const staged = await store.stage(target, body, undefined, undefined, 7);
    const version = () => store.discussionRootVersion(target.podId, staged.id);
    assert.equal(await version(), 7);
    assert.equal(Object.hasOwn(staged, 'rootVersion'), false);
    await store.publish(target, 1);
    assert.deepEqual(await store.stage(target, body, undefined, undefined, 40), staged);
    assert.equal(await version(), 7);
    await store.revise(target, { requestId: 'revision_1', expectedRevision: 1,
      content: kind === 'meetup' ? meetup('Saturday') : { text: 'Changed' } });
    const found = await store.resolvePublished(target.podId, staged.id);
    assert.equal(Object.hasOwn(found.entry, 'rootVersion'), false);
    await store.removePublished(target, found.placement);
    assert.equal(await version(), 7);
    await store.erase(target);
    assert.equal(await version(), 7);
    assert.equal(await store.discussionRootVersion('pod_other', staged.id), null);
  }
});

test('legacy and malformed discussion evidence cannot be upgraded by a new retry', async () => {
  const memory = new MemoryStore(), store = await load(memory), target = scope(), body = { text: 'Legacy' };
  for (const version of [null, 0, -1, '1', 1.25, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(store.stage(target, body, undefined, undefined, version), { code: 'GROUP_CONTENT_INPUT' });
  }
  assert.equal(memory.calls.length, 0);
  const staged = await store.stage(target, body);
  await store.stage(target, body, undefined, undefined, 9);
  assert.equal(await store.discussionRootVersion(target.podId, staged.id), null);
  const child = scope('child_version', { kind: 'comment', parentId: staged.id });
  await assert.rejects(store.stage(child, body, undefined, undefined, 9), { code: 'GROUP_CONTENT_INPUT' });
  const saved = memory.values.get('pod-group-v1/' + target.podId + '/locators/' + staged.id + '.json');
  saved.rootVersion = '9';
  await assert.rejects(store.discussionRootVersion(target.podId, staged.id), { code: 'GROUP_CONTENT_STORAGE' });
  await assert.rejects(store.stage(target, body, undefined, undefined, 9), { code: 'GROUP_CONTENT_STORAGE' });
});
