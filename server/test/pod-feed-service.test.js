import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { Competitions, digest } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { PodGroupService } from '../src/pod-group-service.js';
import { createCommunityPodCursor } from '../src/community-pod-cursor.js';
import { createPodLiveAudience } from '../src/pod-live-audience.js';
import { podGroupRoute } from '../src/pod-group-http.js';
import { PodGroupOwnedExportService } from '../src/pod-group-owned-export-service.js';

class FeedMemoryStore extends MemoryAccountHistoryStore {
  pages = [];
  async read(path) {
    if (path.endsWith('/state.json') && !this.values.has(path)) return structuredClone(this.values.get(path.slice(0, -11) + '.json')?.state ?? null);
    return structuredClone(await super.read(path));
  }
  async write(path, value) { return super.write(path, structuredClone(value)); }
  async update(path, change) {
    const current = structuredClone(this.values.get(path) ?? null);
    change(structuredClone(current));
    const next = change(current); this.values.set(path, structuredClone(next)); return structuredClone(next);
  }
  async page(path, { limit, cursor = null, direction = 'asc' }) {
    this.pages.push({ path, limit, cursor, direction });
    let entries;
    if (path.endsWith('/refs.json')) entries = Object.entries(this.values.get(path.slice(0, -10) + '.json')?.refs || {});
    else {
      const prefix = path.slice(0, -5) + '/';
      entries = [...this.values].filter(([key, value]) => key.startsWith(prefix) && value !== null)
        .map(([key, value]) => [key.slice(prefix.length, -5), value]);
    }
    const sign = direction === 'asc' ? 1 : -1;
    const rows = entries.sort(([a], [b]) => sign * (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => cursor === null || (direction === 'asc' ? key > cursor : key < cursor));
    return { items: rows.slice(0, limit).map(([key, value]) => ({ key, value: structuredClone(value) })),
      nextCursor: rows.length > limit ? rows[limit - 1][0] : null };
  }
}
const denied = error => error?.status === 403 && error.code === 'COMPETITION_ACCESS';
const safeStatus = status => error => error?.status === status && !String(error.message).includes('PRIVATE');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function holdOnce(object, method, matches = () => true, after = false) {
  const original = object[method].bind(object), entered = deferred(), released = deferred(); let held = false;
  object[method] = async (...args) => {
    if (held || !matches(...args)) return original(...args);
    held = true; const result = after ? await original(...args) : undefined;
    entered.resolve(); await released.promise; return after ? result : original(...args);
  };
  return { entered: entered.promise, release: () => released.resolve(), restore: () => { object[method] = original; } };
}
async function fixture({ blocks = false, podOwnershipEnabled = false } = {}) {
  const store = new FeedMemoryStore(); let accountSequence = 0, podSequence = 0, time = 1000;
  const history = new AccountHistory({ store, createId: () => `feed_account${++accountSequence}` }), accounts = {};
  for (const subject of ['alice', 'bob', 'carol', 'stranger']) accounts[subject] = await history.ensureAccount(subject);
  const registry = new PodGroupRegistry({ store, now: () => time });
  const competitions = new Competitions({ store, podOwnershipEnabled, now: () => time, createId: () => `feed_pod${++podSequence}`, podContentEraser: registry });
  const pod = await competitions.createPod(accounts.alice, { name: 'Private feed', displayName: 'Alice' });
  const invite = await competitions.invite(accounts.alice, 'pod', pod.id);
  for (const subject of ['bob', 'carol']) await competitions.joinPod(accounts[subject], invite.token, { displayName: subject === 'bob' ? 'Bob' : 'Carol' });
  const point = new PodGroupStore({ store, now: () => time });
  const service = new PodGroupService({ accountHistory: history, competitions, registry,
    invitationBlocks: blocks ? new MeetupInvitationBlocks(store) : undefined });
  const owned = new PodGroupOwnedExportService({ accountHistory: history, registry });
  const scope = (subject, request, kind = 'post', parentId) => ({ podId: pod.id, ownerId: accounts[subject], createRequestId: request, kind,
    ...(parentId === undefined ? {} : { parentId }) });
  return { store, history, accounts, competitions, pod, invite, registry, point, service, owned, scope, tick: () => ++time,
    post: (subject = 'alice', createRequestId = 'feed_post_0001', text = 'Topic') => service.createFeed(subject, accounts[subject], { podId: pod.id, kind: 'post', createRequestId, content: { text } }),
    comment: (subject, parentId, createRequestId = 'feed_comment_0001', text = 'Independent reply') => service.createFeed(subject, accounts[subject], { podId: pod.id, parentId, kind: 'comment', createRequestId, content: { text } }),
    feed: (subject = 'alice', options = {}) => service.feed(subject, accounts[subject], { podId: pod.id, ...options }),
    comments: (subject, parentId, options = {}) => service.comments(subject, accounts[subject], { podId: pod.id, parentId, ...options }),
    leave: subject => competitions.podMemberAction(accounts[subject], pod.id, { action: 'leave' }) };
}

for (const gaps of [0, 1, 2, 3, 4]) test('Discussions open can include at most one bounded continuation after ' + gaps + ' removals', async () => {
  const f = await fixture(), podId = f.pod.id;
  const oldest = (await f.post('bob', 'opening_oldest')).data.entry;
  f.tick();
  const message = async request => (await f.service.create('alice', f.accounts.alice, { podId, kind: 'message',
    createRequestId: request, content: { text: request } })).data.entry;
  const latest = await message('opening_latest');
  for (let i = 0; i < gaps; i++) {
    f.tick(); const item = await message('opening_deleted_' + i);
    await f.service.remove('alice', f.accounts.alice, { podId, id: item.id });
  }
  const open = async (hint, viewer = 'carol') => {
    const req = { method: 'POST', url: '/api/competitions/pods/' + podId + '/discussions/open',
      headers: { 'content-type': 'application/json', ...(hint ? { 'x-pod-first-readable': hint } : {}) } };
    return podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true, service: f.service,
      verifySubject: async () => viewer, admit: async () => true, readBody: async () => ({ limit: 1 }) });
  };
  const baseline = (await open()).data.data;
  assert.deepEqual((await open('other')).data.data, baseline);
  f.store.pages.length = 0;
  const result = await open('1');
  assert.equal(result.status, 200);
  const { following, ...first } = result.data.data;
  assert.deepEqual(first, baseline);
  assert.deepEqual(f.store.pages.map(p => p.limit), gaps ? [1, 1, 3, 3] : [1, 1]);
  if (!gaps) assert.equal(following, undefined);
  else {
    assert.ok(following && following.entries.length <= 3);
    assert.notEqual(following.nextCursor, first.nextCursor);
    assert.deepEqual(following.entries.filter(row => !row.removed).map(row => row.id), gaps < 4 ? [latest.id] : []);
  }
  const after = await f.service.discussions('carol', f.accounts.carol, { podId, cursor: (following ?? first).nextCursor });
  const all = [...first.entries, ...(following?.entries ?? []), ...after.data.entries];
  assert.deepEqual(all.map(row => row.id), (await f.service.openDiscussions('carol', { podId })).data.entries.map(row => row.id));
  assert.deepEqual(all.filter(row => !row.removed).map(row => row.id), [latest.id, oldest.id]);
  assert.equal((await open('1', 'stranger')).status, 403);
});

test('Discussions loses both pages if membership ends during the conditional history read', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  await f.post('alice', 'opening_private', 'PRIVATE_BEFORE_LEAVE');
  f.tick(); const removed = (await f.post('alice', 'opening_retired')).data.entry;
  await f.service.removeFeed('alice', f.accounts.alice, { podId, id: removed.id });
  const held = holdOnce(f.store, 'page', (_, options) => options.limit === 3 && Boolean(options.cursor), true);
  t.after(() => { held.release(); held.restore(); });
  const request = f.service.openDiscussions('carol', { podId, limit: 1 }, { includeFollowing: true });
  await Promise.race([held.entered, request.then(() => assert.fail('expected one history continuation'))]);
  await f.leave('carol');
  held.release();
  await assert.rejects(request, denied);
});

for (const gap of ['removed with replies', 'removed', 'staged']) test('First readable Discussions history preserves the physical cursor after ' + gap, async () => {
  const f = await fixture(), podId = f.pod.id;
  const message = async request => (await f.service.create('alice', f.accounts.alice, { podId, kind: 'message',
    createRequestId: request, content: { text: request } })).data.entry;
  const oldest = await message('earliest_message');
  f.tick(); const post = (await f.post('bob', 'first_visible_post')).data.entry;
  f.tick(); let marker;
  if (gap === 'staged') await f.point.stage(f.scope('alice', 'unpublished_message', 'message'), { text: 'PRIVATE GAP' });
  else {
    const removed = await message('removed_message');
    if (gap === 'removed with replies') await f.comment('carol', removed.id);
    marker = { id: removed.id, kind: 'message', removed: true };
    await f.service.remove('alice', f.accounts.alice, { podId, id: removed.id });
  }
  f.tick(); await message('newest_message');
  const cursor = (await f.service.openDiscussions('carol', { podId, limit: 1 })).data.nextCursor;
  const read = async (position, hint, viewer = 'carol') => {
    const req = { method: 'POST', url: '/api/competitions/pods/' + podId + '/discussions/history',
      headers: { 'content-type': 'application/json', ...(hint ? { 'x-pod-first-readable': hint } : {}) } };
    return podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true, service: f.service,
      verifySubject: async () => viewer, admit: async () => true,
      readBody: async () => ({ targetAccountId: f.accounts[viewer], limit: 3, cursor: position }) });
  };
  const normal = await read(cursor);
  assert.equal(normal.status, 200);
  assert.equal(normal.data.data.nextCursor, null);
  assert.deepEqual((await read(cursor, 'other')).data, normal.data);
  const result = await read(cursor, '1');
  assert.equal(result.status, 200);
  const first = result.data.data;
  assert.deepEqual(first.entries.map(row => row.id), marker ? [marker.id, post.id] : [post.id]);
  if (marker) assert.deepEqual(first.entries[0], marker);
  assert.ok(first.nextCursor && first.nextCursor !== cursor);
  const last = (await read(first.nextCursor)).data.data;
  assert.deepEqual(last.entries.map(row => row.id), [oldest.id]);
  assert.equal(last.nextCursor, null);
  assert.deepEqual([...first.entries, ...last.entries], normal.data.data.entries);
  assert.equal((await read(cursor, '1', 'stranger')).status, 403);
});

test('Discussions combines literal root IDs and author-owned replies to legacy roots', async () => {
  const f = await fixture();
  const old = await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'message', createRequestId: 'discussion_old_0001', content: { text: 'PRIVATE_OLD_MESSAGE' } });
  f.tick(); const post = await f.post('bob', 'discussion_post_0001');
  const child = await f.comment('carol', old.data.entry.id, 'discussion_reply_0001');
  const opened = await f.service.openDiscussions('bob', { podId: f.pod.id, limit: 1 });
  assert.deepEqual(opened.data.entries.map(row => row.id), [post.data.entry.id]); assert.match(opened.data.nextCursor, /^pd1\./);
  const older = await f.service.discussions('bob', f.accounts.bob, { podId: f.pod.id, cursor: opened.data.nextCursor, limit: 1 });
  assert.deepEqual(older.data.entries.map(row => row.id), [old.data.entry.id]); assert.equal(older.data.nextCursor, null);
  await f.service.remove('alice', f.accounts.alice, { podId: f.pod.id, id: old.data.entry.id });
  const page = await f.service.openDiscussions('bob', { podId: f.pod.id });
  assert.deepEqual(page.data.entries.at(-1), { id: old.data.entry.id, kind: 'message', removed: true });
  assert.equal(JSON.stringify(page).includes('PRIVATE_OLD_MESSAGE'), false);
  const replies = await f.comments('bob', old.data.entry.id); assert.equal(replies.data.parentRemoved, true);
  assert.equal(replies.data.entries[0].id, child.data.entry.id); assert.deepEqual(replies.data.entries[0].author, { label: 'Carol' });
});

for (const kind of ['message', 'meetup']) test(`Discussions admits a captured ${kind} within its metadata read budget and checks current state at delivery`, async () => {
  const f = await fixture(), content = kind === 'message' ? { text: 'Captured message' } : { title: 'Captured meetup', startsAt: 100000,
    timeZone: 'UTC', place: { kind: 'remote', label: 'Saved place' }, status: 'scheduled' };
  const saved = (await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind,
    createRequestId: 'discussions_budget_' + kind, content })).data.entry;
  const prepare = f.registry.prepareMemberDiscussions.bind(f.registry), read = f.store.read.bind(f.store);
  let preparing = false, admissionReads = 0, admissionStateReads = 0, deliveryStateReads = 0;
  f.registry.prepareMemberDiscussions = async (...args) => {
    preparing = true; try { return await prepare(...args); } finally { preparing = false; }
  };
  f.store.read = path => {
    if (preparing) { admissionReads++; if (path.endsWith('/state.json')) admissionStateReads++; }
    else if (path.endsWith('/state.json')) deliveryStateReads++;
    return read(path);
  };
  const result = await f.service.openDiscussions('carol', { podId: f.pod.id, limit: 1 });
  assert.deepEqual(result.data.entries.map(row => row.id), [saved.id]); assert.deepEqual(result.data.entries[0].content, content);
  assert.ok(admissionReads <= 20, `Captured ${kind} admission used ${admissionReads} metadata reads`);
  assert.equal(admissionStateReads, 0); assert.ok(deliveryStateReads >= 2); assert.equal(result.data.nextCursor, null);
});

test('Discussions bounds a foreign message open without reloading author or Pod registrations', async () => {
  const f = await fixture(), podId = f.pod.id;
  await f.service.create('alice', f.accounts.alice, { podId, kind: 'message',
    createRequestId: 'discussions_read_count', content: { text: 'First' } });
  f.store.pages.length = 0;
  const paths = [], read = f.store.read.bind(f.store);
  f.store.read = path => { paths.push(path); return read(path); };
  const result = await f.service.openDiscussions('carol', { podId, limit: 1 });
  assert.equal(result.data.entries[0].author.label, 'Alice');
  const counts = prefix => paths.filter(path => path.startsWith(prefix)).length;
  assert.ok(counts('pod-group-registry-v1/') <= 20, 'duplicate registry reads');
  assert.equal(counts('competitions/directory.json'), 2, 'capture and final confirmation stay shared');
  for (const field of ['accounts', 'closed']) {
    const prefix = 'competitions/directory/' + field + '/';
    assert.equal(counts(prefix + digest(f.accounts.carol) + '.json'), 3);
    assert.equal(counts(prefix + digest(f.accounts.alice) + '.json'), 1);
  }
  assert.ok(paths.length + f.store.pages.length <= 50, 'opening read budget');
});

for (const loss of ['closed', 'remapped', 'binding failure', 'closure failure'])
test('Discussions keeps a single author check effective through delivery · ' + loss, async () => {
  const f = await fixture(), podId = f.pod.id;
  await f.post();
  const other = await f.competitions.identity(f.accounts.bob);
  const read = f.store.read.bind(f.store);
  const field = loss === 'closed' || loss === 'closure failure' ? 'closed' : 'accounts';
  const path = 'competitions/directory/' + field + '/' + digest(f.accounts.alice) + '.json';
  let checks = 0;
  f.store.read = async target => {
    if (target !== path) return read(target);
    checks++;
    if (loss.endsWith('failure')) throw new Error('PRIVATE_AUTHOR_CHECK');
    // Only this observation changes. The final directory still names Alice.
    return loss === 'closed' ? true : other;
  };
  const open = f.service.openDiscussions('carol', { podId, limit: 1 });
  if (loss.endsWith('failure')) await assert.rejects(open, safeStatus(503));
  else assert.equal((await open).data.entries[0].author.label, 'Pod member unavailable');
  assert.equal(checks, 1);
});

test('Single Discussion checks Pod closure after the last admission author read', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  await f.post();
  let heads = 0;
  const held = holdOnce(f.store, 'read', path => path.includes('/author_') && path.endsWith('/head.json') && ++heads === 2, true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.registry.prepareMemberDiscussions(f.accounts.carol, podId, { limit: 1 });
  await Promise.race([held.entered, pending.then(() => assert.fail('missing trailing author read'))]);
  await f.registry.closePod(podId);
  held.release();
  await assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED' });
});

for (const stage of [1, 2, 3]) for (const loss of ['closed', 'missing', 'binding failure', 'closure failure'])
test('Discussions checks the viewer at observation ' + stage + ' · ' + loss, async () => {
  const f = await fixture(), podId = f.pod.id;
  await f.post('alice', 'point_viewer', 'PRIVATE_ONLY');
  const key = digest(f.accounts.carol), read = f.store.read.bind(f.store);
  const paths = ['accounts', 'closed'].map(name => 'competitions/directory/' + name + '/' + key + '.json');
  const counts = [0, 0];
  f.store.read = async path => {
    const index = paths.indexOf(path);
    if (index < 0 || ++counts[index] !== stage) return read(path);
    if (index === 0 && loss === 'missing') return null;
    if (index === 1 && loss === 'closed') return true;
    if (loss === ['binding failure', 'closure failure'][index]) throw new Error('PRIVATE_DIRECTORY');
    return read(path);
  };
  await assert.rejects(f.service.openDiscussions('carol', { podId, limit: 1 }), loss.endsWith('failure') ? safeStatus(503) : denied);
  assert.ok(counts.every(count => count >= stage));
});

for (const phase of ['after page', 'after account']) test('Discussions rejects a different active viewer ' + phase, { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  await f.post();
  const viewer = await f.competitions.identity(f.accounts.carol), other = await f.competitions.identity(f.accounts.bob);
  let scopes = 0;
  const held = holdOnce(f.store, 'read', path => path === 'competitions/pods/' + podId + '.json'
    && ++scopes === (phase === 'after page' ? 2 : 3), true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([held.entered, pending.then(() => assert.fail('missing fresh roster'))]);
  // A later successful lookup must not override a mismatch seen in this phase.
  const read = f.store.read.bind(f.store);
  let remapped = false;
  f.store.read = async path => {
    const current = await read(path);
    if (!remapped && path === 'competitions/directory/accounts/' + digest(f.accounts.carol) + '.json') {
      remapped = true;
      return other;
    }
    if (!remapped && path === 'competitions/directory.json') {
      current.accounts[current.identities[viewer].accountKey] = other;
      remapped = true;
    }
    return current;
  };
  held.release();
  await assert.rejects(pending, denied);
  assert.equal(remapped, true);
});

test('Discussions preserves viewer denial if the roster read also fails', async () => {
  const f = await fixture(), podId = f.pod.id;
  await f.post();
  const viewer = await f.competitions.identity(f.accounts.carol);
  const read = f.store.read.bind(f.store);
  let scopes = 0, closed = false;
  f.store.read = async path => {
    if (path === 'competitions/pods/' + podId + '.json' && ++scopes === 2) {
      closed = true;
      throw new Error('PRIVATE_ROSTER_FAILURE');
    }
    const current = await read(path);
    if (closed && path === 'competitions/directory.json') {
      current.closed[current.identities[viewer].accountKey] = true;
      closed = false;
    }
    return current;
  };
  await assert.rejects(f.service.openDiscussions('carol', { podId, limit: 1 }), denied);
  assert.equal(closed, false);
});

for (const removed of [true, false]) test('Discussions reuses the indexed post locator for ' + (removed ? 'a removal' : 'a live post'), async () => {
  const f = await fixture(), entry = (await f.post()).data.entry;
  if (removed) await f.point.erase(f.scope('alice', 'feed_post_0001'));
  let locators = 0, bodies = 0;
  const read = f.store.read.bind(f.store);
  f.store.read = path => {
    if (path.endsWith('/locators/' + entry.id + '.json')) locators++;
    if (path.includes('/bodies/')) bodies++;
    return read(path);
  };
  const page = await f.point.discussionCandidates(f.pod.id, { limit: 1 });
  assert.equal(page.candidates.length, 1);
  if (removed) assert.deepEqual(page.candidates[0], { id: entry.id, kind: 'post', removed: true });
  else assert.equal(page.candidates[0].entry.id, entry.id);
  assert.equal(locators, removed ? 1 : 2);
  assert.equal(bodies, removed ? 0 : 1);
});

for (const outcome of ['read', 'removal', 'failure']) test('Discussions captures at most three ordered roots together · ' + outcome,
  { timeout: 5000 }, async t => {
    const f = await fixture(), podId = f.pod.id, ids = [];
    for (let i = 0; i < 5; i++) {
      ids.unshift((await f.post('alice', 'history_group_' + i, 'Row ' + i)).data.entry.id); f.tick();
    }
    const read = f.store.read.bind(f.store), bodies = [], release = deferred(), entered = deferred();
    t.after(release.resolve);
    let pending = true;
    f.store.read = async path => {
      if (!path.includes('/bodies/')) return read(path);
      const id = ids.find(id => path.endsWith(id + '.json'));
      bodies.push(id);
      if (id === ids[0]) { entered.resolve(); await release.promise; }
      if (id === ids[1] && outcome === 'failure') throw new Error('PRIVATE_FAILED_ROW');
      return read(path);
    };
    const opened = f.service.openDiscussions('carol', { podId, limit: 4 });
    opened.then(() => { pending = false; }, () => { pending = false; });
    await entered.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(bodies, ids.slice(0, 3));
    assert.ok(pending, 'drain all outstanding reads before reporting any failure');
    if (outcome === 'removal') await f.point.erase(f.scope('alice', 'history_group_3'));
    release.resolve();
    if (outcome === 'failure') {
      await assert.rejects(opened, safeStatus(503));
      assert.equal(bodies.length, 3);
      return;
    }
    const { data } = await opened;
    assert.deepEqual(data.entries.map(row => row.id), ids.slice(0, 4));
    if (outcome === 'removal') assert.deepEqual(data.entries[1], { id: ids[1], kind: 'post', removed: true });
    else assert.deepEqual(data.entries.map(row => row.content.text), ['Row 4', 'Row 3', 'Row 2', 'Row 1']);
    const next = await f.service.discussions('carol', f.accounts.carol, { podId, limit: 3, cursor: data.nextCursor });
    assert.deepEqual(next.data.entries.map(row => row.id), [ids[4]]);
    assert.equal(next.data.nextCursor, null);
  });

test('the first readable continuation never starts a later body in the batch', async () => {
  const f = await fixture(), podId = f.pod.id;
  const old = (await f.post('alice', 'first_readable_old')).data.entry;
  f.tick();
  const latest = (await f.post('alice', 'first_readable_latest')).data.entry;
  f.tick();
  const removed = (await f.post('alice', 'first_readable_removed')).data.entry;
  await f.point.erase(f.scope('alice', 'first_readable_removed'));
  const read = f.store.read.bind(f.store), bodies = [];
  f.store.read = path => { if (path.includes('/bodies/')) bodies.push(path); return read(path); };
  const { data } = await f.service.openDiscussions('carol', { podId, limit: 1 }, { includeFollowing: true });
  assert.deepEqual(data.entries, [{ id: removed.id, kind: 'post', removed: true }]);
  assert.equal(data.following.entries[0].id, latest.id);
  assert.equal(bodies.length, 1);
  assert.ok(bodies[0].endsWith(latest.id + '.json'));
  const next = await f.service.discussions('carol', f.accounts.carol, { podId, cursor: data.following.nextCursor });
  assert.deepEqual(next.data.entries.map(row => row.id), [old.id]);
});

test('Discussions confirms all authors together and keeps unavailable names private', async () => {
  const f = await fixture(), podId = f.pod.id;
  for (const [i, subject] of ['alice', 'bob', 'carol', 'alice'].entries()) {
    await f.post(subject, 'discussions_shared_' + i); f.tick();
  }
  const read = f.store.read.bind(f.store);
  let directories = 0;
  f.store.read = path => { if (path === 'competitions/directory.json') directories++; return read(path); };
  const open = () => f.service.openDiscussions('carol', { podId, limit: 4 });
  const labels = async () => (await open()).data.entries.map(entry => entry.author.label);
  assert.deepEqual(await labels(), ['Alice', 'Carol', 'Bob', 'Alice']);
  assert.equal(directories, 3, 'only author checks use shared observations, independent of author count');
  const bob = await f.competitions.identity(f.accounts.bob);
  const dir = f.store.values.get('competitions/directory.json');
  delete dir.identities[bob];
  assert.deepEqual(await labels(), ['Alice', 'Carol', 'Pod member unavailable', 'Alice']);
  const alice = await f.competitions.identity(f.accounts.alice);
  delete dir.accounts[dir.identities[alice].accountKey];
  assert.deepEqual(await labels(), ['Pod member unavailable', 'Carol', 'Pod member unavailable', 'Pod member unavailable']);
});

for (const retiring of ['alice', 'bob']) test('Discussions hides a retired ' + retiring + ' alias during shared confirmation', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  await f.post('bob', 'discussions_older'); f.tick(); await f.post();
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  let final = false;
  f.registry.finalizeMemberResponse = (...args) => { final = true; return finalize(...args); };
  const held = holdOnce(f.store, 'read', path => final && path === 'competitions/directory.json', true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId, limit: 2 });
  await Promise.race([held.entered, pending.then(() => assert.fail('missing final directory read'))]);
  await f.competitions.eraseAccount(f.accounts[retiring]);
  held.release();
  const entries = (await pending).data.entries;
  assert.deepEqual(entries.map(entry => entry.author.label), retiring === 'alice'
    ? ['Pod member unavailable', 'Bob'] : ['Alice', 'Pod member unavailable']);
});

for (const fail of [false, true]) test('Discussions checks the requester after final foreign lookup' + (fail ? ' failure' : ''), async () => {
  const f = await fixture(), podId = f.pod.id;
  await f.post();
  const viewer = await f.competitions.identity(f.accounts.carol);
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry), read = f.store.read.bind(f.store);
  let final = false, changed = false;
  f.registry.finalizeMemberResponse = (...args) => { final = true; return finalize(...args); };
  f.store.read = async path => {
    const value = await read(path);
    if (final && !changed && path === 'competitions/directory/accounts/' + digest(f.accounts.alice) + '.json') {
      changed = true;
      const dir = f.store.values.get('competitions/directory.json');
      dir.closed[dir.identities[viewer].accountKey] = true;
      if (fail) throw new Error('PRIVATE_FOREIGN_LOOKUP');
    }
    return value;
  };
  await assert.rejects(f.service.openDiscussions('carol', { podId }), denied);
  assert.ok(changed);
});

for (const loss of ['author', 'Pod', 'message']) test('Discussions confirms ' + loss + ' retention after the last status read', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id, request = 'discussions_delivery_loss';
  const { data: { entry } } = await f.service.create('alice', f.accounts.alice, { podId, kind: 'message',
    createRequestId: request, content: { text: 'PRIVATE_LATE_LOSS' } });
  await f.comment('bob', entry.id, 'discussions_delivery_reply');
  let stateReads = 0;
  const held = holdOnce(f.store, 'read', path => path.endsWith('/state.json') && ++stateReads === 2, true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([held.entered, pending.then(() => assert.fail('missing final status read'))]);
  if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
  if (loss === 'Pod') await f.registry.closePod(podId);
  if (loss === 'message') await f.point.erase(f.scope('alice', request, 'message'));
  held.release();
  if (loss === 'Pod') await assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED' });
  else assert.deepEqual((await pending).data.entries, [{ id: entry.id, kind: 'message', removed: true }]);
});

test('Live Discussions delivers a foreign post once within the registration and directory budgets', async () => {
  const f = await fixture(), podId = f.pod.id, { id, kind } = (await f.post()).data.entry;
  const paths = [], read = f.store.read.bind(f.store);
  f.store.read = path => { paths.push(path); return read(path); };
  f.store.pages.length = 0;
  const { data } = await f.service.liveEntry('carol', f.accounts.carol, { podId, surface: 'discussions', id, kind });
  assert.equal(data.entry.id, id);
  assert.deepEqual(data.entry.author, { label: 'Alice' });
  assert.deepEqual(data.entry.actions, { edit: false, cancel: false, remove: false });
  assert.equal(paths.filter(path => path.includes('/bodies/')).length, 1);
  assert.equal(paths.filter(path => path === 'competitions/directory.json').length, 3);
  assert.ok(paths.length + f.store.pages.length <= 55);
});

for (const loss of ['member', 'author', 'Pod', 'author registration', 'Pod registration']) {
  test('Live Discussions rechecks ' + loss + ' after the last account wait', { timeout: 5000 }, async t => {
    const f = await fixture(), podId = f.pod.id, { id, kind } = (await f.post()).data.entry;
    let reads = 0;
    const held = holdOnce(f.history, 'isAccountAvailable', () => ++reads === 2, true);
    t.after(() => { held.release(); held.restore(); });
    const pending = f.service.liveEntry('carol', f.accounts.carol, { podId, surface: 'discussions', id, kind });
    await Promise.race([held.entered, pending.then(() => assert.fail('missing final account check'))]);
    if (loss === 'member') await f.leave('carol');
    else if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
    else if (loss === 'Pod') await f.registry.closePod(podId);
    else {
      const prefix = 'pod-group-registry-v1/' + (loss === 'author registration' ? 'author_' : podId);
      const bucket = [...f.store.values.keys()].find(path => path.startsWith(prefix) && path.includes('/buckets/'));
      assert.ok(bucket); f.store.values.set(bucket, { private: 'PRIVATE_INVALID_BUCKET' });
    }
    const read = f.store.read.bind(f.store);
    f.store.read = path => { assert.ok(!path.includes('/bodies/')); return read(path); };
    held.release();
    if (loss === 'member') await assert.rejects(pending, denied);
    else if (loss === 'author') assert.deepEqual((await pending).data.entry, { id, kind, removed: true });
    else if (loss === 'Pod') await assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED' });
    else await assert.rejects(pending, safeStatus(503));
  });
}

for (const loss of ['none', 'author', 'post', 'Pod', 'registration', 'viewer']) test(
  'Discussions starts only lifetime checks during final identity checks · ' + loss, { timeout: 5000 }, async t => {
    const f = await fixture(), podId = f.pod.id, post = (await f.post()).data.entry;
    const finalize = f.registry.finalizeMemberResponse.bind(f.registry), read = f.store.read.bind(f.store);
    let delivery = false, started = false, waiting = true, authorHeads = 0, locators = 0, buckets = 0, bodies = 0;
    const entered = deferred(), release = deferred();
    t.after(release.resolve);
    f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
    f.store.read = async path => {
      if (delivery && waiting) {
        if (path.includes('/author_') && path.endsWith('/head.json')) authorHeads++;
        if (path.endsWith('/locators/' + post.id + '.json')) locators++;
        if (path.includes('/buckets/')) buckets++;
        if (path.includes('/bodies/')) bodies++;
        if (path === 'competitions/directory/accounts/' + digest(f.accounts.alice) + '.json' && !started) {
          started = true;
          const captured = await read(path);
          entered.resolve(); await release.promise;
          return captured;
        }
      }
      return read(path);
    };
    const opening = f.service.openDiscussions('carol', { podId, limit: 1 });
    await Promise.race([entered.promise, opening.then(() => assert.fail('missing author check'))]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual({ authorHeads, locators, buckets, bodies }, { authorHeads: 1, locators: 0, buckets: 0, bodies: 0 });
    waiting = false;
    if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
    if (loss === 'post') await f.point.erase(f.scope('alice', 'feed_post_0001'));
    if (loss === 'Pod') await f.registry.closePod(podId);
    if (loss === 'registration' || loss === 'viewer') {
      const bucket = [...f.store.values.keys()].find(path => path.includes('/author_') && path.includes('/buckets/'));
      f.store.values.set(bucket, { private: 'PRIVATE_INVALID_REGISTRATION' });
    }
    if (loss === 'viewer') {
      const viewer = await f.competitions.identity(f.accounts.carol), directory = f.store.values.get('competitions/directory.json');
      directory.closed[directory.identities[viewer].accountKey] = true;
    }
    release.resolve();
    if (loss === 'viewer') await assert.rejects(opening, denied);
    else if (loss === 'Pod') await assert.rejects(opening, { code: 'GROUP_REGISTRY_CLOSED' });
    else if (loss === 'registration') await assert.rejects(opening, safeStatus(503));
    else if (loss === 'none') assert.equal((await opening).data.entries[0].content.text, 'Topic');
    else assert.deepEqual((await opening).data.entries, [{ id: post.id, kind: 'post', removed: true }]);
  });

for (const kind of ['message', 'meetup']) for (const live of [false, true]) for (const hasReply of [false, true])
for (const loss of ['root', 'author']) test(
  'Removing a ' + kind + ' ' + loss + ' while the final identity check waits · ' + (live ? 'live' : 'open') + (hasReply ? ' with reply' : ' without reply'),
  { timeout: 5000 }, async t => {
    const f = await fixture(), podId = f.pod.id, createRequestId = 'remove_during_confirmation';
    const content = kind === 'message' ? { text: 'PRIVATE_LATE' } : { title: 'PRIVATE_LATE', startsAt: 100000,
      timeZone: 'UTC', place: { kind: 'remote', label: 'Saved place' }, status: 'scheduled' };
    const { id } = (await f.service.create('alice', f.accounts.alice, { podId, kind, createRequestId, content })).data.entry;
    if (hasReply) await f.comment('bob', id);
    const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
    let delivery = false;
    f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
    const check = live ? 'competitions/directory.json' : 'competitions/directory/accounts/' + digest(f.accounts.alice) + '.json';
    const held = holdOnce(f.store, 'read', path => delivery && path === check, true);
    t.after(() => { held.release(); held.restore(); });
    const pending = live ? f.service.liveEntry('carol', f.accounts.carol, { podId, surface: 'discussions', id, kind })
      : f.service.openDiscussions('carol', { podId, limit: 1 });
    await Promise.race([held.entered, pending.then(() => assert.fail('missing identity check'))]);
    await new Promise(resolve => setImmediate(resolve));
    if (loss === 'author') await f.registry.eraseAuthor(f.accounts.alice);
    else await f.point.erase(f.scope('alice', createRequestId, kind));
    held.release();
    if (live && !hasReply) await assert.rejects(pending, { status: 404, code: 'GROUP_CONTENT_UNAVAILABLE' });
    else {
      const { data } = await pending;
      assert.deepEqual(live ? [data.entry] : data.entries, hasReply ? [{ id, kind, removed: true }] : []);
    }
  });

for (const kind of ['post', 'message', 'meetup']) for (const loss of ['root', 'root with reply', 'author', 'member', 'account'])
test('Discussions rechecks ' + kind + ' after a slower sibling · ' + loss, { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id, older = (await f.post('bob', 'older_sibling')).data.entry;
  f.tick();
  const createRequestId = 'newer_sibling', content = kind === 'meetup'
    ? { title: 'PRIVATE_NEWER', startsAt: 100000, timeZone: 'UTC', place: { kind: 'remote', label: 'Saved place' }, status: 'scheduled' }
    : { text: 'PRIVATE_NEWER' };
  const { id } = (kind === 'post' ? await f.post('alice', createRequestId, content.text)
    : await f.service.create('alice', f.accounts.alice, { podId, kind, createRequestId, content })).data.entry;
  if (loss === 'root with reply') await f.comment('bob', id);
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  let delivery = false;
  f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
  const held = holdOnce(f.store, 'read', path => delivery && path.endsWith('/locators/' + older.id + '.json'), true);
  t.after(() => { held.release(); held.restore(); });
  const opening = f.service.openDiscussions('carol', { podId, limit: 2 });
  await Promise.race([held.entered, opening.then(() => assert.fail('missing delivery check for older row'))]);
  if (loss === 'member') await f.leave('carol');
  else if (loss === 'account') { await f.history.deleteAccount('carol'); await f.history.ensureAccount('carol'); }
  else if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
  else if (kind === 'post') await f.service.removeFeed('alice', f.accounts.alice, { podId, id });
  else await f.service.remove('alice', f.accounts.alice, { podId, id });
  held.release();
  if (loss === 'member') return assert.rejects(opening, denied);
  if (loss === 'account') return assert.rejects(opening, { status: 409, code: 'ACCOUNT_TARGET_CHANGED' });
  const { entries } = (await opening).data;
  assert.equal(JSON.stringify(entries).includes('PRIVATE_NEWER'), false);
  assert.equal(entries.at(-1).id, older.id);
  // A normal removal records publication even for a message with no replies.
  assert.deepEqual(entries.slice(0, -1), [{ id, kind, removed: true }]);
});

test('Discussions still validates the actual author registration at delivery', async () => {
  const f = await fixture(), podId = f.pod.id;
  await f.post();
  const prepare = f.registry.prepareMemberDiscussions.bind(f.registry);
  f.registry.prepareMemberDiscussions = async (...args) => {
    const handle = await prepare(...args);
    const path = [...f.store.values.keys()].find(key => key.includes('/author_') && key.includes('/buckets/'));
    assert.ok(path);
    f.store.values.set(path, { private: 'PRIVATE_INVALID_AUTHOR' });
    return handle;
  };
  await assert.rejects(f.service.openDiscussions('carol', { podId }), safeStatus(503));
});

for (const count of [1, 2]) test('Discussions brackets each registration phase for ' + count + ' roots', async () => {
  const f = await fixture(), read = f.store.read.bind(f.store);
  if (count === 2) { await f.post('bob', 'other_post_0001'); f.tick(); }
  const post = await f.post();
  const phases = [];
  let turn;
  f.store.read = async path => {
    if (!path.startsWith('pod-group-registry-v1/')) return read(path);
    const key = path.includes('/author_') ? 'author' : 'pod';
    const label = key + (path.endsWith('/head.json') ? ' head' : ' bucket');
    // Complete all reads started together in a single turn. Independent
    // sibling callbacks otherwise run between each other's completions.
    if (!turn) {
      phases.push([]);
      turn = new Promise(resolve => setImmediate(() => { turn = null; resolve(); }));
    }
    phases.at(-1).push(label);
    await turn;
    return read(path);
  };
  const response = await f.service.openDiscussions('carol', { podId: f.pod.id, limit: count });
  assert.equal(response.data.entries.length, count);
  assert.equal(response.data.entries[0].id, post.data.entry.id);
  const pod = ['pod head'], heads = ['author head', 'pod head'], buckets = ['author bucket', 'pod bucket'];
  const retained = [heads, ['pod bucket'], pod];
  const each = sequence => Array.from({ length: count }, () => sequence).flat();
  // Each sibling pair settles both heads before buckets, then both buckets
  // before trailing heads. A last author check follows the page-wide pass.
  const together = sequence => sequence.map(phase => Array.from({ length: count }, () => phase).flat());
  assert.deepEqual(phases, [
    pod, ...together([heads, buckets]), ...(count > 1 ? together([heads, ...retained]) : [['author head']]), pod,
    pod, ...together([count === 1 ? ['author head'] : heads, buckets, heads, ...retained]),
    ...(count > 1 ? [...each([['author head']]), pod] : []),
  ]);
});

for (const heldKey of ['author', 'pod']) test('Discussions waits for the ' + heldKey + ' bucket before checking retention', { timeout: 5000 }, async t => {
  const f = await fixture(), post = await f.post(), read = f.store.read.bind(f.store);
  const entered = deferred(), release = deferred(), started = new Set();
  t.after(release.resolve);
  let advanced = false, waiting = true;
  f.store.read = async path => {
    if (waiting && path.includes('/buckets/')) {
      const key = path.includes('/author_') ? 'author' : 'pod';
      started.add(key);
      if (started.size === 2) entered.resolve();
      if (key === heldKey) await release.promise;
    } else if (waiting && started.size) advanced = true;
    return read(path);
  };
  const opened = f.service.openDiscussions('carol', { podId: f.pod.id, limit: 1 });
  await Promise.race([entered.promise, opened.then(() => assert.fail('expected both buckets'))]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(advanced, false);
  waiting = false;
  await f.registry.closeAuthor(f.accounts.alice);
  release.resolve();
  assert.deepEqual((await opened).data.entries, [{ id: post.data.entry.id, kind: 'post', removed: true }]);
});

for (const change of ['erase', 'replace', 'unpublish']) test('Discussions checks post placement after reading the body on ' + change, { timeout: 5000 }, async t => {
  const f = await fixture(), post = (await f.post()).data.entry, podId = f.pod.id;
  const locator = 'pod-group-v1/' + podId + '/locators/' + post.id + '.json';
  const held = holdOnce(f.store, 'read', path => path.includes('/bodies/'), true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([held.entered, pending.then(() => assert.fail('expected the post body'))]);
  if (change === 'erase') await f.point.erase(f.scope('alice', 'feed_post_0001'));
  if (change === 'replace') f.store.values.get(locator).key = 'i_0000000000009000_' + post.id;
  if (change === 'unpublish') f.store.values.get(locator).published = false;
  held.release();
  if (change === 'erase') assert.deepEqual((await pending).data.entries, [{ id: post.id, kind: 'post', removed: true }]);
  else await assert.rejects(pending, safeStatus(503));
});

for (const limit of [1, 2]) for (const kind of ['message', 'meetup'])
test('Discussions drops a ' + kind + ' removed during the final publication check · limit ' + limit, { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  const older = (await f.post()).data.entry; f.tick();
  const sibling = limit === 2 && (await f.post('alice', 'healthy_sibling')).data.entry; f.tick();
  const content = kind === 'message' ? { text: 'PRIVATE_REVIEWED' } : { title: 'PRIVATE_REVIEWED', startsAt: 100000,
    timeZone: 'UTC', place: { kind: 'remote', label: 'Saved place' }, status: 'scheduled' };
  const { id } = (await f.service.create('bob', f.accounts.bob, { podId, kind, content, createRequestId: 'reviewed_root' })).data.entry;
  if (kind === 'meetup') await f.comment('alice', id);
  const reportId = (await f.service.submitReport('carol', f.accounts.carol, { podId, id, requestId: 'reviewed_report',
    observedRevision: 1, reason: 'spam' })).data.report.id;
  let observations = 0;
  const proof = holdOnce(f.store, 'read', path => path.endsWith('/' + id + '/parent.json') && ++observations === 2, true);
  const close = holdOnce(f.store, 'update', path => path.endsWith('/locators/' + id + '.json'));
  t.after(() => { proof.release(); close.release(); proof.restore(); close.restore(); });
  const opening = f.service.openDiscussions('carol', { podId, limit });
  await Promise.race([proof.entered, opening.then(() => assert.fail('missing final publication check'))]);
  const remove = f.service.decideReport('alice', f.accounts.alice, { podId, reportId, decision: 'remove', expectedRevision: 1 });
  await Promise.race([close.entered, remove.then(() => assert.fail('missing locator closure'))]);
  // Revision-checked moderation drains the body before closing its locator.
  proof.release();
  let cursor;
  try {
    const { data } = await opening;
    assert.deepEqual(data.entries.map(entry => entry.id), sibling ? [sibling.id] : []);
    cursor = data.nextCursor; assert.ok(cursor);
  }
  finally { close.release(); await remove; }
  const next = await f.service.discussions('carol', f.accounts.carol, { podId, limit: 1, cursor });
  assert.deepEqual(next.data.entries.map(entry => entry.id), [older.id]);
  const refreshed = await f.service.openDiscussions('carol', { podId, limit: 1 });
  assert.deepEqual(refreshed.data.entries, [{ id, kind, removed: true }]);
});

for (const heldIndex of [0, 1]) for (const loss of ['root', 'author', 'member', 'account'])
test('Discussions holds the final locator for row ' + heldIndex + ' during sibling ' + loss + ' loss', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  const older = (await f.post('bob', 'older_late', 'Older')).data.entry; f.tick();
  const newer = (await f.post('alice', 'newer_late', 'Newer')).data.entry;
  const [heldRow, removed, owner] = heldIndex ? [older, newer, 'alice'] : [newer, older, 'bob'];
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  let delivery = false, locators = 0;
  f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
  const held = holdOnce(f.store, 'read', path => delivery && path.endsWith('/locators/' + heldRow.id + '.json') && ++locators === 3, true);
  t.after(() => { held.release(); held.restore(); });
  const opening = f.service.openDiscussions('carol', { podId, limit: 2 });
  await Promise.race([held.entered, opening.then(() => assert.fail('missing final locator'))]);
  await new Promise(resolve => setImmediate(resolve));
  if (loss === 'root') await f.service.removeFeed(owner, f.accounts[owner], { podId, id: removed.id });
  if (loss === 'author') await f.registry.eraseAuthor(f.accounts[owner]);
  if (loss === 'member') await f.leave('carol');
  if (loss === 'account') await f.history.deleteAccount('carol');
  held.release();
  if (loss === 'member') return assert.rejects(opening, denied);
  if (loss === 'account') return assert.rejects(opening, { status: 409, code: 'ACCOUNT_TARGET_CHANGED' });
  const { entries } = (await opening).data;
  assert.deepEqual(entries[1 - heldIndex], { id: removed.id, kind: 'post', removed: true });
  assert.equal(entries[heldIndex].content.text, heldRow.content.text);
});

for (const live of [false, true]) for (const loss of ['closed Pod', 'missing bucket', 'failed read'])
test('Single Discussion checks the final Pod head · ' + loss + (live ? ' live' : ' open'), { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id, { id, kind } = (await f.post('alice', 'pod_head', 'PRIVATE_HEAD')).data.entry;
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry), read = f.store.read.bind(f.store);
  const prefix = 'pod-group-registry-v1/' + podId + '/';
  let delivery = false, buckets = 0, stalled = false;
  const entered = deferred(), release = deferred();
  t.after(release.resolve);
  f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
  f.store.read = async path => {
    const value = await read(path);
    if (delivery && path.startsWith(prefix + 'buckets/')) buckets++;
    if (!stalled && buckets === 2 && path === prefix + 'head.json') {
      stalled = true; entered.resolve(); await release.promise;
      if (loss === 'missing bucket') return { ...value, buckets: { [value.buckets.b_00 ? 'b_01' : 'b_00']: true } };
      if (loss === 'failed read') throw new Error('PRIVATE_FAILED_HEAD');
    }
    return value;
  };
  const pending = live ? f.service.liveEntry('carol', f.accounts.carol, { podId, surface: 'discussions', id, kind })
    : f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([entered.promise, pending.then(() => assert.fail('missing final Pod check'))]);
  if (loss === 'closed Pod') await f.registry.closePod(podId);
  release.resolve();
  if (loss === 'closed Pod') return assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED' });
  if (loss === 'failed read') return assert.rejects(pending, safeStatus(503));
  if (live) return assert.rejects(pending, safeStatus(404));
  assert.deepEqual((await pending).data.entries, []);
});

for (const live of [false, true]) for (const loss of ['root', 'author', 'leave', 'remove', 'account', 'identity', 'lost identity ack', 'other'])
test('Single Discussion checks ' + loss + ' after the last locator snapshot · ' + (live ? 'live' : 'open'), { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id, { id, kind } = (await f.post('alice', 'single_final', 'PRIVATE_SINGLE')).data.entry;
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  let delivery = false, locators = 0;
  f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
  const held = holdOnce(f.store, 'read', path => delivery && path.endsWith('/locators/' + id + '.json') && ++locators === 2, true);
  t.after(() => { held.release(); held.restore(); });
  const pending = live ? f.service.liveEntry('carol', f.accounts.carol, { podId, surface: 'discussions', id, kind })
    : f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([held.entered, pending.then(() => assert.fail('missing final locator'))]);
  if (loss === 'root') await f.service.removeFeed('alice', f.accounts.alice, { podId, id });
  if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
  if (loss === 'leave' || loss === 'other') await f.leave(loss === 'leave' ? 'carol' : 'bob');
  if (loss === 'remove') {
    const scope = await f.competitions.observeScope('pod', podId);
    const viewer = f.competitions.member(scope, await f.competitions.identity(f.accounts.carol));
    await f.competitions.podMemberAction(f.accounts.alice, podId, { action: 'remove', targetId: viewer.id });
  }
  if (loss === 'account') await f.history.deleteAccount('carol');
  if (loss === 'identity') await f.competitions.eraseAccount(f.accounts.carol);
  if (loss === 'lost identity ack') {
    const update = f.store.update.bind(f.store);
    f.store.update = async (...args) => { await update(...args); throw new Error('Lost acknowledgement'); };
    await assert.rejects(f.competitions.eraseAccount(f.accounts.carol), /Lost acknowledgement/);
  }
  held.release();
  if (loss === 'account') return assert.rejects(pending, { status: 409, code: 'ACCOUNT_TARGET_CHANGED' });
  if (['leave', 'remove', 'identity', 'lost identity ack'].includes(loss)) return assert.rejects(pending, denied);
  const { data } = await pending;
  const entry = live ? data.entry : data.entries[0];
  if (loss === 'other') assert.equal(entry.content.text, 'PRIVATE_SINGLE');
  else assert.deepEqual(entry, { id, kind, removed: true });
});

for (const loss of ['leave', 'account', 'leave uncertain', 'account uncertain', 'identity uncertain'])
test('Discussion release denies a late ' + loss + ' during the final roster snapshot', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  await f.post('alice', 'roster_stall', 'PRIVATE_ROSTER');
  let scopes = 0;
  const held = holdOnce(f.competitions, 'observeScope', () => ++scopes === 2, true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([held.entered, pending.then(() => assert.fail('missing final roster'))]);
  const account = loss.startsWith('account'), identity = loss.startsWith('identity');
  const path = account ? 'account-history/verified-progress/' + f.accounts.carol + '.json'
    : identity ? 'competitions/directory.json' : 'competitions/pods/' + podId + '.json';
  const update = f.store.update.bind(f.store);
  if (loss.includes('uncertain')) f.store.update = async (...args) => {
    const result = await update(...args);
    if (args[0] === path) throw new Error('Lost acknowledgement');
    return result;
  };
  const change = account ? f.history.closeDeletionTarget(f.accounts.carol)
    : identity ? f.competitions.eraseAccount(f.accounts.carol) : f.leave('carol');
  if (loss.includes('uncertain')) await assert.rejects(change, /Lost acknowledgement/);
  else await change;
  held.release();
  await assert.rejects(pending, account ? { status: 409, code: 'ACCOUNT_TARGET_CHANGED' } : denied);
});

test('Discussion page invalidations are scoped, bounded and cleared after failure', async () => {
  const f = await fixture(), other = await fixture();
  const first = (await f.post()).data.entry, second = (await f.post('bob', 'other_record')).data.entry;
  const unrelated = (await other.post()).data.entry;
  assert.equal(unrelated.id, first.id);
  let attempts = 0;
  const result = await f.point.checkDiscussionPage([first.id], async () => {
    attempts++;
    await f.point.erase(f.scope('bob', 'other_record'));
    await other.point.erase(other.scope('alice', 'feed_post_0001'));
    return [{ id: second.id }];
  });
  assert.deepEqual(result, [{ id: second.id }]);
  assert.equal(attempts, 1);
  await assert.rejects(f.point.checkDiscussionPage([first.id], async () => {
    attempts++;
    await f.point.erase(f.scope('alice', 'feed_post_0001'));
    return [{ content: 'PRIVATE_STALE' }];
  }), safeStatus(503));
  assert.equal(attempts, 3);
  assert.deepEqual(await f.point.checkDiscussionPage([first.id], async () => []), []);
});

test('Discussions checks author retirement after a slow first delivery status', { timeout: 5000 }, async t => {
  const f = await fixture(), podId = f.pod.id;
  const { data: { entry } } = await f.service.create('alice', f.accounts.alice, { podId, kind: 'message',
    createRequestId: 'delayed_delivery_status', content: { text: 'PRIVATE_HELD_STATUS' } });
  let locators = 0;
  // Initial page, admission, then both sides of the first delivery status.
  const held = holdOnce(f.store, 'read', path => path.endsWith('/locators/' + entry.id + '.json') && ++locators === 4, true);
  t.after(() => { held.release(); held.restore(); });
  const opening = f.service.openDiscussions('carol', { podId, limit: 1 });
  await Promise.race([held.entered, opening.then(() => assert.fail('missing first status'))]);
  await new Promise(resolve => setImmediate(resolve));
  await f.registry.eraseAuthor(f.accounts.alice);
  held.release();
  assert.deepEqual((await opening).data.entries, [{ id: entry.id, kind: 'message', removed: true }]);
});

test('Discussions hides an erased post when the last author check returns an earlier snapshot', { timeout: 5000 }, async t => {
  const f = await fixture(), post = await f.post('alice', 'slow_author_check', 'PRIVATE_PENDING_POST');
  let delivery = false, locators = 0;
  const finalize = f.registry.finalizeMemberResponse.bind(f.registry);
  f.registry.finalizeMemberResponse = (...args) => { delivery = true; return finalize(...args); };
  const held = holdOnce(f.store, 'read', path => {
    if (delivery && path.endsWith('/locators/' + post.data.entry.id + '.json')) locators++;
    return locators === 2 && path.includes('/author_') && path.endsWith('/head.json');
  }, true);
  t.after(() => { held.release(); held.restore(); });
  const opened = f.service.openDiscussions('carol', { podId: f.pod.id, limit: 1 });
  await Promise.race([held.entered, opened.then(() => assert.fail('missing fresh author check'))]);
  await f.registry.eraseAuthor(f.accounts.alice);
  held.release();
  assert.deepEqual((await opened).data.entries, [{ id: post.data.entry.id, kind: 'post', removed: true }]);
});

test('a single Discussion never exposes a body if the author closes during the Pod bucket read', async t => {
  const f = await fixture(), post = await f.post('alice', 'close_during_pod', 'PRIVATE_PENDING_ROOT');
  let buckets = 0;
  const hold = holdOnce(f.store, 'read', path => path.startsWith('pod-group-registry-v1/' + f.pod.id + '/buckets/') && ++buckets === 2);
  t.after(() => { hold.release(); hold.restore(); });
  const opening = f.service.openDiscussions('carol', { podId: f.pod.id, limit: 1 });
  await Promise.race([hold.entered, opening.then(() => assert.fail('expected a second Pod bucket check'))]);
  await f.registry.closeAuthor(f.accounts.alice);
  hold.release();
  const { data } = await opening;
  assert.ok(data.entries.length <= 1);
  if (data.entries.length) assert.deepEqual(data.entries[0], { id: post.data.entry.id, kind: 'post', removed: true });
});

for (const outcome of ['Pod closure during author lookup', 'Pod closure during Pod lookup', 'author read failure'])
test('Discussions waits for both heads and honors ' + outcome, { timeout: 5000 }, async t => {
  const f = await fixture(), read = f.store.read.bind(f.store);
  await f.post();
  const entered = deferred(), release = deferred();
  const holdPod = outcome === 'Pod closure during Pod lookup';
  let paired = false, authorWaiting = false, readBucket = false;
  t.after(release.resolve);
  f.store.read = async path => {
    if (path.includes('/author_') && path.endsWith('/head.json') && !paired) {
      authorWaiting = true;
      await new Promise(resolve => setImmediate(resolve));
      if (paired && !holdPod) {
        await release.promise;
        if (outcome === 'author read failure') throw new Error('PRIVATE author failure');
      }
      authorWaiting = false;
    }
    if (authorWaiting && path === 'pod-group-registry-v1/' + f.pod.id + '/head.json' && !paired) {
      paired = true;
      const podSnapshot = await read(path);
      entered.resolve();
      if (holdPod) await release.promise;
      return outcome === 'author read failure' ? null : podSnapshot;
    }
    if (paired && path.includes('/buckets/')) readBucket = true;
    return read(path);
  };
  const opened = f.service.openDiscussions('carol', { podId: f.pod.id, limit: 1 });
  const failed = assert.rejects(opened, outcome === 'author read failure' ? safeStatus(503) : { code: 'GROUP_REGISTRY_CLOSED' });
  await Promise.race([entered.promise, opened.then(() => assert.fail('missing paired head read'))]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(readBucket, false);
  if (outcome !== 'author read failure') await f.registry.closePod(f.pod.id);
  release.resolve();
  await failed;
  if (outcome === 'author read failure') assert.equal(readBucket, false);
});

for (const certified of [false, true]) test(`Discussions admission preserves ${certified ? 'certified removal' : 'uncertified omission'} while its point read waits`, { timeout: 5000 }, async t => {
  const f = await fixture(), request = 'discussions_admit_remove', parent = (await f.service.create('alice', f.accounts.alice,
    { podId: f.pod.id, kind: 'message', createRequestId: request, content: { text: 'PRIVATE_ADMISSION_PARENT' } })).data.entry;
  if (certified) await f.comment('bob', parent.id, 'discussions_admit_child');
  let locators = 0;
  const held = holdOnce(f.store, 'read', path => path.endsWith('/locators/' + parent.id + '.json') && ++locators === 2);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId: f.pod.id, limit: 1 }); await held.entered;
  await f.point.erase(f.scope('alice', request, 'message')); held.release();
  const result = await pending;
  assert.deepEqual(result.data.entries, certified ? [{ id: parent.id, kind: 'message', removed: true }] : []);
  assert.equal(result.data.nextCursor, null); assert.equal(JSON.stringify(result).includes('PRIVATE_'), false);
});

for (const damage of ['erased key', 'certificate']) test(`Discussions failed-admission fallback rejects a changed ${damage}`, { timeout: 5000 }, async t => {
  const f = await fixture(), request = 'discussions_admit_damage', parent = (await f.service.create('alice', f.accounts.alice,
    { podId: f.pod.id, kind: 'message', createRequestId: request, content: { text: 'PRIVATE_ADMISSION_DAMAGE' } })).data.entry;
  await f.comment('bob', parent.id, 'discussions_damage_child');
  const locator = 'pod-group-v1/' + f.pod.id + '/locators/' + parent.id + '.json'; let reads = 0;
  const held = holdOnce(f.store, 'read', path => path === locator && ++reads === 2);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.service.openDiscussions('carol', { podId: f.pod.id }), rejected = assert.rejects(pending, safeStatus(503));
  await held.entered; await f.point.erase(f.scope('alice', request, 'message'));
  if (damage === 'erased key') f.store.values.get(locator).key = 'i_0000000000009000_' + parent.id;
  else f.store.values.get('pod-feed-v1/' + f.pod.id + '/threads/' + parent.id + '/parent.json').id = 'message_' + 'f'.repeat(64);
  held.release(); await rejected;
});

for (const loss of ['closed author', 'missing author head']) test(`Discussions admission preserves ${loss} semantics`, async () => {
  const f = await fixture(), parent = (await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'message',
    createRequestId: 'discussions_author_loss', content: { text: 'PRIVATE_CLOSED_AUTHOR' } })).data.entry;
  if (loss === 'closed author') await f.registry.closeAuthor(f.accounts.alice);
  else {
    const path = [...f.store.values.keys()].find(key => key.startsWith('pod-group-registry-v1/author_') && key.endsWith('/head.json'));
    assert.ok(path); f.store.values.delete(path);
  }
  const pending = f.service.openDiscussions('carol', { podId: f.pod.id });
  if (loss === 'missing author head') await assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED', status: 409 });
  else assert.deepEqual((await pending).data.entries, [{ id: parent.id, kind: 'message', removed: true }]);
});

for (const damage of ['state', 'certificate', 'missing locator', 'replacement key']) test(`Discussions delivery preserves safe ${damage} handling after captured-row admission`, async () => {
  const f = await fixture(), parent = (await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'message',
    createRequestId: 'discussions_delivery_damage', content: { text: 'PRIVATE_DELIVERY_DAMAGE' } })).data.entry;
  const prepare = f.registry.prepareMemberDiscussions.bind(f.registry);
  f.registry.prepareMemberDiscussions = async (...args) => {
    const handle = await prepare(...args), locator = 'pod-group-v1/' + f.pod.id + '/locators/' + parent.id + '.json';
    if (damage === 'state') {
      const key = f.store.values.get(locator).key;
      f.store.values.set('pod-group-v1/' + f.pod.id + '/entries/' + key + '/state.json', 'PRIVATE_INVALID_STATE');
    } else if (damage === 'certificate') f.store.values.set('pod-feed-v1/' + f.pod.id + '/threads/' + parent.id + '/parent.json', { private: 'PRIVATE_CERTIFICATE' });
    else if (damage === 'missing locator') f.store.values.delete(locator);
    else f.store.values.get(locator).key = 'i_0000000000009000_' + parent.id;
    return handle;
  };
  const pending = f.service.openDiscussions('carol', { podId: f.pod.id });
  if (damage === 'missing locator') assert.deepEqual((await pending).data, { podId: f.pod.id, entries: [], nextCursor: null });
  else await assert.rejects(pending, safeStatus(503));
});

test('Discussions keeps its captured revision and the next opening sees an edit', async () => {
  const f = await fixture(), request = 'discussions_captured_edit', parent = (await f.service.create('alice', f.accounts.alice,
    { podId: f.pod.id, kind: 'message', createRequestId: request, content: { text: 'First revision' } })).data.entry;
  const prepare = f.registry.prepareMemberDiscussions.bind(f.registry); let edited = false;
  f.registry.prepareMemberDiscussions = async (...args) => {
    const handle = await prepare(...args);
    if (!edited) { edited = true; await f.registry.revise(f.scope('alice', request, 'message'),
      { requestId: 'discussions_captured_edit2', expectedRevision: 1, content: { text: 'Second revision' } }); }
    return handle;
  };
  const first = (await f.service.openDiscussions('carol', { podId: f.pod.id })).data.entries[0];
  assert.equal(first.id, parent.id); assert.equal(first.revision, 1); assert.equal(first.content.text, 'First revision');
  const next = (await f.service.openDiscussions('carol', { podId: f.pod.id })).data.entries[0];
  assert.equal(next.id, parent.id); assert.equal(next.revision, 2); assert.equal(next.content.text, 'Second revision');
});

test('legacy publication witness survives its first reply author erasure and exports only the remaining author', async () => {
  const f = await fixture(), parent = (await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'message',
    createRequestId: 'legacy_witness_parent', content: { text: 'PRIVATE_PARENT_PAYLOAD' } })).data.entry;
  await f.comment('bob', parent.id, 'legacy_first_witness', 'PRIVATE_FIRST_REPLY');
  const retained = (await f.comment('carol', parent.id, 'legacy_second_reply', 'Independent retained reply')).data.entry;
  assert.equal((await f.registry.eraseAuthor(f.accounts.bob, { limit: 20 })).erased, true);
  assert.equal((await f.registry.eraseAuthor(f.accounts.alice, { limit: 20 })).erased, true);
  const page = await f.service.openDiscussions('carol', { podId: f.pod.id });
  assert.deepEqual(page.data.entries, [{ id: parent.id, kind: 'message', removed: true }]);
  const replies = await f.comments('carol', parent.id); assert.deepEqual(replies.data.entries.map(row => row.id), [retained.id]);
  const exported = await f.owned.exportPage('carol', f.accounts.carol, { limit: 20 });
  assert.ok(exported.data.entries.some(row => row.id === retained.id && row.parentId === parent.id));
  assert.equal(JSON.stringify(exported).includes('PRIVATE_'), false);
  let erased = false;
  for (let step = 0; step < 64 && !erased; step++) erased = (await f.registry.erasePod(f.pod.id, { limit: 20 })).erased;
  assert.equal(erased, true);
  await assert.rejects(f.comments('carol', parent.id), safeStatus(409));
});

for (const loss of ['parent', 'member', 'account', 'pod']) test(`Discussions final gates preserve ${loss} loss without fresh payload or name reads`, { timeout: 5000 }, async t => {
  const f = await fixture(), parent = (await f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'message',
    createRequestId: 'legacy_final_parent', content: { text: 'PRIVATE_FINAL_PARENT' } })).data.entry;
  await f.comment('bob', parent.id, 'legacy_final_reply');
  const held = holdOnce(f.history, 'isAccountAvailable', (() => { let reads = 0; return () => ++reads === 2; })(), true);
  t.after(() => { held.release(); held.restore(); });
  const running = f.service.openDiscussions('carol', { podId: f.pod.id });
  const rejected = loss === 'member' ? assert.rejects(running, denied) : loss === 'account' || loss === 'pod' ? assert.rejects(running, safeStatus(409)) : null;
  await held.entered;
  if (loss === 'parent') await f.point.erase(f.scope('alice', 'legacy_final_parent', 'message'));
  if (loss === 'member') await f.leave('carol');
  if (loss === 'account') { await f.history.deleteAccount('carol'); await f.history.ensureAccount('carol'); }
  if (loss === 'pod') await f.registry.erasePod(f.pod.id, { limit: 20 });
  const read = f.store.read.bind(f.store);
  f.store.read = async path => { assert.ok(!/\/(?:entries|bodies)\/i_[^/]+\.json$/.test(path), 'Final gate fetched body payload'); return read(path); };
  f.competitions.name = () => assert.fail('Final gate fetched a name'); f.competitions.participantDirectory = () => assert.fail('Final gate fetched aliases');
  held.release();
  if (rejected) await rejected; else assert.deepEqual((await running).data.entries, [{ id: parent.id, kind: 'message', removed: true }]);
});

test('feed service current members share separate canonical posts and parent-bound comments with private author DTOs', async () => {
  const f = await fixture(), opened = await f.service.openFeed('bob', { podId: f.pod.id });
  assert.deepEqual(opened, { targetAccountId: f.accounts.bob, data: { podId: f.pod.id, entries: [], nextCursor: null } });
  const post = await f.post('alice', 'feed_main_post', 'Literal <b>topic</b>'), id = post.data.entry.id;
  assert.match(id, /^post_[a-f0-9]{64}$/); assert.equal(post.data.entry.kind, 'post');
  const comment = await f.comment('bob', id), reply = comment.data.entry;
  assert.match(reply.id, /^comment_[a-f0-9]{64}$/); assert.equal(reply.parentId, id); assert.equal(comment.data.parentId, id);
  assert.deepEqual(reply.author, { label: 'Bob' }); assert.deepEqual(reply.actions, { edit: true, cancel: false, remove: true });
  assert.deepEqual((await f.feed('bob')).data.entries.map(row => row.id), [id]);
  const page = await f.comments('carol', id);
  assert.deepEqual(Object.keys(page.data).sort(), ['entries', 'nextCursor', 'parentId', 'parentRemoved', 'podId']);
  assert.equal(page.data.parentRemoved, false); assert.equal(page.data.entries[0].id, reply.id);
  assert.deepEqual(page.data.entries[0].actions, { edit: false, cancel: false, remove: false });
  for (const secret of ['ownerId', 'createRequestId', 'bodyDigest', 'requests', f.accounts.alice, f.accounts.bob, 'identity_']) assert.equal(JSON.stringify(page.data).includes(secret), false);
  assert.deepEqual((await f.service.history('alice', f.accounts.alice, { podId: f.pod.id })).data.entries, []);
});

test('feed service parent removal keeps independent comments under an anonymous parent and blocks a fresh reply', async () => {
  const f = await fixture(), post = (await f.post('alice', 'feed_removed_parent', 'PRIVATE_PARENT_BODY')).data.entry;
  const comment = (await f.comment('bob', post.id, 'feed_retained_reply', 'Retained independently')).data.entry;
  assert.deepEqual(await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: post.id }),
    { targetAccountId: f.accounts.alice, data: { podId: f.pod.id, id: post.id, removed: true } });
  assert.deepEqual((await f.feed('carol')).data.entries, [{ id: post.id, kind: 'post', removed: true }]);
  const replies = await f.comments('carol', post.id); assert.equal(replies.data.parentRemoved, true);
  assert.equal(replies.data.entries[0].id, comment.id); assert.equal(JSON.stringify(replies).includes('PRIVATE_PARENT_BODY'), false);
  await assert.rejects(f.comment('carol', post.id, 'feed_rejected_new'), safeStatus(409));
  const edited = await f.service.editFeed('bob', f.accounts.bob, { podId: f.pod.id, id: comment.id, parentId: post.id,
    requestId: 'feed_reply_edit', expectedRevision: 1, content: { text: 'Edited retained reply' } });
  assert.equal(edited.data.entry.revision, 2); assert.equal(edited.data.entry.parentId, post.id);
});

test('feed service owned export includes only literal authors across staged posts comments and conversation', async () => {
  const f = await fixture(), post = (await f.post('alice', 'feed_export_parent')).data.entry;
  const comment = (await f.comment('bob', post.id, 'feed_export_comment', 'Owned comment bytes')).data.entry;
  await f.registry.stage(f.scope('bob', 'feed_export_staged', 'post'), { text: 'Saved staged post' });
  await f.service.create('bob', f.accounts.bob, { podId: f.pod.id, kind: 'message', createRequestId: 'feed_export_chat', content: { text: 'Owned chat bytes' } });
  const entries = []; let cursor = null;
  do { const page = await f.owned.exportPage('bob', f.accounts.bob, { limit: 20, cursor }); entries.push(...page.data.entries); cursor = page.data.nextCursor; } while (cursor);
  assert.deepEqual(entries.map(row => row.kind).sort(), ['comment', 'message', 'post']);
  assert.equal(entries.find(row => row.kind === 'comment').id, comment.id); assert.equal(entries.find(row => row.kind === 'comment').parentId, post.id);
  assert.equal(entries.find(row => row.kind === 'post').state, 'staged');
  assert.equal(entries.some(row => row.id === post.id), false);
});

test('feed service author closure masks a live parent before drain but preserves admitted independent replies and exact retry', async () => {
  const f = await fixture(), parent = (await f.post('alice', 'feed_author_parent', 'PRIVATE_CLOSED_AUTHOR')).data.entry;
  const child = (await f.comment('bob', parent.id, 'feed_author_reply', 'Retained independent text')).data.entry;
  await f.registry.closeAuthor(f.accounts.alice);
  assert.equal((await f.point.resolvePublished(f.pod.id, parent.id)).entry.content.text, 'PRIVATE_CLOSED_AUTHOR', 'This case must precede physical drain.');
  assert.deepEqual((await f.feed('carol')).data.entries, [{ id: parent.id, kind: 'post', removed: true }]);
  const page = await f.comments('carol', parent.id); assert.equal(page.data.parentRemoved, true); assert.equal(page.data.entries[0].id, child.id);
  assert.equal(JSON.stringify(page).includes('PRIVATE_CLOSED_AUTHOR'), false);
  await assert.rejects(f.comment('carol', parent.id, 'feed_closed_fresh'), safeStatus(409));
  const retry = await f.comment('bob', parent.id, 'feed_author_reply', 'Retained independent text');
  assert.equal(retry.data.entry.id, child.id); assert.equal(retry.data.entry.revision, 1);
});

test('feed service comments only expose their exact parent and preserve author edit versus admin remove boundaries', async () => {
  const f = await fixture(), first = (await f.post('alice', 'feed_first_parent')).data.entry, second = (await f.post('bob', 'feed_second_parent')).data.entry;
  const child = (await f.comment('carol', first.id, 'feed_bound_comment')).data.entry;
  const before = structuredClone(f.store.values);
  await assert.rejects(f.service.editFeed('alice', f.accounts.alice, { podId: f.pod.id, parentId: first.id, id: child.id,
    requestId: 'feed_admin_edit', expectedRevision: 1, content: { text: 'PRIVATE_UNAUTHORIZED_EDIT' } }), safeStatus(404));
  await assert.rejects(f.service.removeFeed('bob', f.accounts.bob, { podId: f.pod.id, parentId: first.id, id: child.id }), denied);
  await assert.rejects(f.service.editFeed('carol', f.accounts.carol, { podId: f.pod.id, parentId: second.id, id: child.id,
    requestId: 'feed_parent_swap', expectedRevision: 1, content: { text: 'PRIVATE_WRONG_THREAD' } }), safeStatus(503));
  assert.deepEqual(f.store.values, before);
  await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, parentId: first.id, id: child.id });
  assert.deepEqual((await f.comments('bob', first.id)).data.entries, []);
  assert.equal((await f.feed('bob')).data.entries.length, 2);
});

test('feed service feed and comments retain physical order page bounds and parent-bound cursors', async () => {
  const f = await fixture(), posts = [];
  for (let n = 0; n < 4; n++) { f.tick(); posts.push((await f.post('alice', `feed_page_post_${n}`)).data.entry); }
  const replies = [];
  for (let n = 0; n < 4; n++) { f.tick(); replies.push((await f.comment('bob', posts[0].id, `feed_page_reply_${n}`)).data.entry); }
  f.store.pages = [];
  const first = await f.feed('carol', { limit: 2 }); assert.deepEqual(first.data.entries.map(row => row.id), posts.slice(2).reverse().map(row => row.id));
  const next = await f.feed('carol', { limit: 2, cursor: first.data.nextCursor }); assert.deepEqual(next.data.entries.map(row => row.id), posts.slice(0, 2).reverse().map(row => row.id));
  const comments = await f.comments('alice', posts[0].id, { limit: 2 }); assert.deepEqual(comments.data.entries.map(row => row.id), replies.slice(0, 2).map(row => row.id));
  await assert.rejects(f.comments('alice', posts[1].id, { limit: 2, cursor: comments.data.nextCursor }), safeStatus(400));
  await assert.rejects(f.feed('alice', { cursor: comments.data.nextCursor }), safeStatus(400));
  assert.equal(f.store.pages.length, 3); assert.ok(f.store.pages.every(page => page.limit === 2));
});

for (const loss of ['author', 'parent', 'member', 'account']) {
  test(`feed service observes ${loss} loss during final account waits without fresh body or name enrichment`, { timeout: 5000 }, async t => {
    const f = await fixture(), parent = (await f.post('alice', 'feed_late_parent', 'PRIVATE_LATE_PARENT')).data.entry;
    await f.comment('bob', parent.id, 'feed_late_reply'); let reads = 0;
    const held = holdOnce(f.history, 'isAccountAvailable', () => ++reads === 2, true); t.after(() => { held.release(); held.restore(); });
    const running = loss === 'author' || loss === 'parent' ? f.feed('carol') : f.comments('carol', parent.id);
    const rejected = loss === 'member' ? assert.rejects(running, denied) : loss === 'account' ? assert.rejects(running, safeStatus(409)) : null;
    await held.entered;
    if (loss === 'author') await f.registry.closeAuthor(f.accounts.alice);
    if (loss === 'parent') await f.point.erase(f.scope('alice', 'feed_late_parent'));
    if (loss === 'member') await f.leave('carol');
    if (loss === 'account') { await f.history.deleteAccount('carol'); await f.history.ensureAccount('carol'); }
    const read = f.store.read.bind(f.store); f.store.read = async path => { assert.ok(!path.includes('/bodies/'), 'A final feed gate fetched payload.'); return read(path); };
    f.competitions.name = () => assert.fail('A final feed gate fetched a name.'); f.competitions.participantDirectory = () => assert.fail('A final feed gate fetched aliases.');
    held.release();
    if (rejected) await rejected; else assert.deepEqual((await running).data.entries, [{ id: parent.id, kind: 'post', removed: true }]);
  });
}

test('feed service requires frozen existing accounts and keeps conversation operations closed to Feed kinds and IDs', async () => {
  const f = await fixture(), post = (await f.post('alice', 'feed_strict_scope')).data.entry, before = structuredClone(f.store.values);
  await assert.rejects(f.service.feed('alice', undefined, { podId: f.pod.id }), { code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(f.feed('stranger'), denied);
  await assert.rejects(f.service.create('alice', f.accounts.alice, { podId: f.pod.id, kind: 'post', createRequestId: 'feed_legacy_create', content: { text: 'PRIVATE_WRONG_SURFACE' } }), safeStatus(400));
  await assert.rejects(f.service.reviseOwnById('alice', f.accounts.alice, { podId: f.pod.id, id: post.id, requestId: 'feed_legacy_edit', expectedRevision: 1, content: { text: 'PRIVATE_WRONG_SURFACE' } }), safeStatus(400));
  await assert.rejects(f.service.remove('alice', f.accounts.alice, { podId: f.pod.id, id: post.id }), safeStatus(400));
  await assert.rejects(f.service.createFeed('alice', f.accounts.alice, { podId: f.pod.id, kind: 'message', createRequestId: 'feed_wrong_kind', content: { text: 'PRIVATE_WRONG_KIND' } }), safeStatus(400));
  assert.deepEqual(f.store.values, before);
});

test('feed service bounded author erasure removes only that author across posts and comments while Pod erasure drains both kinds', async () => {
  const f = await fixture(), parent = (await f.post('alice', 'feed_erase_parent', 'PRIVATE_PARENT_ERASURE')).data.entry;
  const retained = (await f.comment('bob', parent.id, 'feed_erase_survivor', 'Independent retained comment')).data.entry;
  const other = (await f.post('bob', 'feed_erase_other', 'Independent retained post')).data.entry;
  await f.comment('alice', other.id, 'feed_erase_owned_reply', 'PRIVATE_REPLY_ERASURE');
  let complete = false;
  for (let step = 0; step < 64; step++) if ((await f.registry.eraseAuthor(f.accounts.alice, { limit: 20 })).erased) { complete = true; break; }
  assert.equal(complete, true);
  assert.equal((await f.comments('bob', parent.id)).data.entries[0].id, retained.id);
  assert.equal((await f.comments('bob', parent.id)).data.parentRemoved, true);
  assert.deepEqual((await f.comments('bob', other.id)).data.entries, []);
  const feed = (await f.feed('bob')).data.entries;
  assert.ok(feed.some(row => row.id === other.id && row.content.text === 'Independent retained post'));
  assert.ok(feed.some(row => row.id === parent.id && row.removed === true));
  assert.equal(JSON.stringify([...f.store.values]).includes('PRIVATE_PARENT_ERASURE'), false);
  assert.equal(JSON.stringify([...f.store.values]).includes('PRIVATE_REPLY_ERASURE'), false);
  const exportRows = []; let cursor = null;
  do { const page = await f.owned.exportPage('bob', f.accounts.bob, { limit: 20, cursor }); exportRows.push(...page.data.entries); cursor = page.data.nextCursor; } while (cursor);
  assert.deepEqual(exportRows.map(row => row.id).sort(), [other.id, retained.id].sort());
  complete = false;
  for (let step = 0; step < 64; step++) if ((await f.registry.erasePod(f.pod.id, { limit: 20 })).erased) { complete = true; break; }
  assert.equal(complete, true);
  assert.equal(await f.point.readPublished(f.scope('bob', 'feed_erase_survivor', 'comment', parent.id)), null);
  assert.equal(await f.point.readPublished(f.scope('bob', 'feed_erase_other')), null);
});

test('feed service actual canonical Pod deletion includes post and comment bodies through the unchanged shared eraser', async () => {
  const f = await fixture(), parent = (await f.post('alice', 'feed_delete_pod_parent', 'PRIVATE_CANONICAL_PARENT')).data.entry;
  await f.comment('bob', parent.id, 'feed_delete_pod_comment', 'PRIVATE_CANONICAL_COMMENT');
  const otherPod = await f.competitions.createPod(f.accounts.carol, { name: 'Surviving Pod', displayName: 'Carol' });
  const survivor = await f.service.createFeed('carol', f.accounts.carol, { podId: otherPod.id, kind: 'post', createRequestId: 'feed_surviving_pod', content: { text: 'Survives other Pod deletion' } });
  let deleted = false;
  for (let step = 0; step < 64; step++) {
    try { assert.deepEqual(await f.competitions.deletePod(f.accounts.alice, f.pod.id, { confirmationName: f.pod.name }), { deleted: true }); deleted = true; break; }
    catch (error) { if (error.code !== 'POD_DELETION_PENDING') throw error; }
  }
  assert.equal(deleted, true);
  await assert.rejects(f.feed('bob'), safeStatus(404));
  assert.equal(JSON.stringify([...f.store.values]).includes('PRIVATE_CANONICAL_PARENT'), false);
  assert.equal(JSON.stringify([...f.store.values]).includes('PRIVATE_CANONICAL_COMMENT'), false);
  const remaining = await f.service.feed('carol', f.accounts.carol, { podId: otherPod.id });
  assert.equal(remaining.data.entries[0].id, survivor.data.entry.id);
});

test('feed service rejects malformed and cross-scope point page evidence rather than inventing an anonymous parent', async () => {
  for (const damage of ['undefined', 'wrong-Pod', 'wrong-kind', 'bad-cursor', 'private-stub']) {
    const f = await fixture(), row = (await f.post('alice', 'feed_bad_page')).data.entry;
    if (damage === 'wrong-Pod') {
      const foreign = await f.competitions.createPod(f.accounts.alice, { name: 'Other Pod', displayName: 'Alice' });
      const other = await f.service.createFeed('alice', f.accounts.alice, { podId: foreign.id, kind: 'post',
        createRequestId: 'feed_bad_page', content: { text: 'PRIVATE_FOREIGN_BODY' } });
      const foreignBody = feedBodyPath(f, other.data.entry.id);
      f.store.values.set(feedBodyPath(f, row.id), structuredClone(f.store.values.get(foreignBody)));
    }
    const original = f.store.page.bind(f.store);
    f.store.page = async (...args) => {
      const page = await original(...args);
      if (damage === 'undefined') return undefined;
      if (damage === 'wrong-kind') page.items[0].value.id = row.id.replace('post_', 'message_');
      if (damage === 'bad-cursor') page.nextCursor = 'PRIVATE_CURSOR';
      if (damage === 'private-stub') page.items[0].value = { id: row.id, kind: 'post', removed: true, author: { label: 'PRIVATE_AUTHOR' } };
      return page;
    };
    await assert.rejects(f.feed('bob'), safeStatus(503));
  }
});

function feedBodyPath(f, id) {
  const path = [...f.store.values.keys()].find(key => key.includes('/bodies/') && key.endsWith('_' + id + '.json'));
  assert.ok(path); return path;
}

test('member Feed reads one canonical body per visible post and a subsequent page sees a concurrent edit', { timeout: 5000 }, async t => {
  const f = await fixture(), saved = (await f.post('alice', 'feed_snap_edit', 'First revision')).data.entry;
  const body = feedBodyPath(f, saved.id), held = holdOnce(f.store, 'read', path => path === body, true);
  t.after(() => { held.release(); held.restore(); });
  const pending = f.feed('bob'); await held.entered;
  await f.registry.revise(f.scope('alice', 'feed_snap_edit'), { requestId: 'feed_snap_edit_2', expectedRevision: 1, content: { text: 'Second revision' } });
  held.release();
  const [first] = (await pending).data.entries;
  assert.equal(first.revision, 1); assert.equal(first.content.text, 'First revision');
  const read = f.store.read.bind(f.store), paths = [];
  f.store.read = path => { paths.push(path); return read(path); };
  const [fresh] = (await f.feed('bob')).data.entries;
  assert.equal(fresh.id, saved.id); assert.equal(fresh.revision, 2); assert.equal(fresh.content.text, 'Second revision');
  assert.equal(paths.filter(path => path === body).length, 1);
});

test('member Feed pins the physical index key and cursor before any post lookup waits', { timeout: 5000 }, async t => {
  const f = await fixture(), older = (await f.post('alice', 'feed_index_old')).data.entry;
  f.tick(); const first = (await f.post('bob', 'feed_index_new')).data.entry;
  const page = f.store.page.bind(f.store); let source;
  f.store.page = async (...args) => (source = await page(...args));
  const held = holdOnce(f.store, 'read', path => path.endsWith('/locators/' + first.id + '.json'));
  t.after(() => { held.release(); held.restore(); });
  const pending = f.feed('carol', { limit: 1 }); await held.entered;
  source.items[0].key = 'i_0000000000000001_' + first.id; source.nextCursor = source.items[0].key;
  held.release(); const result = (await pending).data;
  assert.deepEqual(result.entries.map(entry => entry.id), [first.id]); assert.ok(result.nextCursor);
  assert.deepEqual((await f.feed('carol', { limit: 1, cursor: result.nextCursor })).data.entries.map(row => row.id), [older.id]);
});

test('member Feed rejects a substituted index key for a physically removed published post', async () => {
  const f = await fixture(), saved = (await f.post()).data.entry;
  await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: saved.id });
  const page = f.store.page.bind(f.store);
  f.store.page = async (...args) => {
    const result = await page(...args); result.items[0].key = 'i_0000000000009000_' + saved.id; return result;
  };
  await assert.rejects(f.feed('bob'), safeStatus(503));
});

for (const lost of ['missing', 'unpublished', 'erased']) {
  test('member Feed omits a captured row after ' + lost + ' admission even if its next observation is open', async () => {
    const f = await fixture(), saved = (await f.post()).data.entry;
    const read = f.store.read.bind(f.store); let locators = 0, bodies = 0;
    f.store.read = async path => {
      const value = await read(path);
      if (path.includes('/bodies/')) bodies++;
      if (path.endsWith('/locators/' + saved.id + '.json') && ++locators === 7) {
        if (lost === 'missing') return null;
        return lost === 'unpublished' ? { ...value, published: false } : { ...value, state: 'erased' };
      }
      return value;
    };
    assert.deepEqual((await f.feed('bob')).data.entries, []);
    assert.equal(bodies, 1); assert.ok(locators > 7);
  });
}

test('member Feed takes its canonical snapshot from the original point store independent of public point projections', async t => {
  const f = await fixture(), saved = (await f.post('alice', 'feed_canonical_source', 'Original post')).data.entry;
  const other = new FeedMemoryStore(), registry = new PodGroupRegistry({ store: other, now: () => saved.createdAt });
  const scope = f.scope('alice', 'feed_canonical_source'); await registry.stage(scope, { text: 'PRIVATE_OTHER_PAYLOAD' }); await registry.publish(scope, 1);
  f.registry.store = other;
  const methods = ['feedCandidates', 'resolvePublished'];
  for (const method of methods) {
    const original = PodGroupStore.prototype[method]; t.after(() => { PodGroupStore.prototype[method] = original; });
    PodGroupStore.prototype[method] = () => { throw new Error('PRIVATE_PUBLIC_OVERRIDE'); };
  }
  const result = await f.feed('bob');
  assert.equal(result.data.entries[0].id, saved.id); assert.equal(result.data.entries[0].content.text, 'Original post');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});

for (const action of ['drain author', 'remove post', 'replace key', 'replace erased key']) {
  test('member Feed preserves the original placement while a sibling body waits: ' + action, { timeout: 5000 }, async t => {
    const f = await fixture(), older = (await f.post('carol', 'feed_wait_old')).data.entry;
    f.tick(); const sibling = (await f.post('bob', 'feed_wait_sibling')).data.entry;
    f.tick(); const parent = (await f.post('alice', 'feed_wait_parent', 'PRIVATE_PARENT')).data.entry;
    const reply = (await f.comment('bob', parent.id, 'feed_wait_reply')).data.entry;
    const siblingBody = feedBodyPath(f, sibling.id), held = holdOnce(f.store, 'read', path => path === siblingBody, true);
    t.after(() => { held.release(); held.restore(); });
    const pending = f.feed('carol', { limit: 2 });
    const replace = action.startsWith('replace'), rejected = replace ? assert.rejects(pending, safeStatus(503)) : null;
    await held.entered;
    if (action === 'drain author') assert.equal((await f.registry.eraseAuthor(f.accounts.alice)).erased, true);
    if (action === 'remove post') await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: parent.id });
    if (replace) {
      const other = new FeedMemoryStore(), registry = new PodGroupRegistry({ store: other, now: () => 9000 });
      const scope = f.scope('alice', 'feed_wait_parent'); await registry.stage(scope, { text: 'PRIVATE_REPLACEMENT' }); await registry.publish(scope, 1);
      if (action === 'replace erased key') await new PodGroupStore({ store: other }).erase(scope);
      const locator = 'pod-group-v1/' + f.pod.id + '/locators/' + parent.id + '.json', placement = other.values.get(locator);
      assert.notEqual(placement.key, f.store.values.get(locator).key);
      const body = 'pod-feed-v1/' + f.pod.id + '/bodies/' + placement.key + '.json';
      f.store.values.set(locator, structuredClone(placement)); f.store.values.set(body, structuredClone(other.values.get(body)));
    }
    held.release(); if (rejected) { await rejected; return; }
    const page = (await pending).data;
    assert.deepEqual(page.entries[0], { id: parent.id, kind: 'post', removed: true });
    assert.equal(page.entries[1].id, sibling.id); assert.ok(page.nextCursor);
    assert.deepEqual((await f.feed('carol', { cursor: page.nextCursor })).data.entries.map(row => row.id), [older.id]);
    const thread = (await f.comments('carol', parent.id)).data;
    assert.equal(thread.parentRemoved, true); assert.deepEqual(thread.entries.map(row => row.id), [reply.id]);
  });
}

for (const outcome of ['outage', 'closed author', 'closed Pod', 'former requester']) {
  test('member Feed preserves ' + outcome + ' on a falsy admission failure', async () => {
    const f = await fixture(), row = (await f.post('alice')).data.entry, original = f.store.read.bind(f.store);
    let locators = 0;
    f.store.read = async path => {
      if (path.endsWith('/locators/' + row.id + '.json') && ++locators === 7) {
        if (outcome === 'closed author') await f.registry.closeAuthor(f.accounts.alice);
        if (outcome === 'closed Pod' || outcome === 'former requester') await f.registry.closePod(f.pod.id);
        if (outcome === 'former requester') await f.leave('bob');
        throw false;
      }
      return original(path);
    };
    const pending = f.feed('bob');
    if (outcome === 'closed author') assert.deepEqual((await pending).data.entries, [{ id: row.id, kind: 'post', removed: true }]);
    else await assert.rejects(pending, outcome === 'former requester' ? denied : outcome === 'closed Pod' ? { code: 'GROUP_REGISTRY_CLOSED' } : safeStatus(503));
    assert.ok(locators >= 7);
  });
}

test('member Feed preserves the physical cursor past a staged indexed post without reading or filling its body', { timeout: 5000 }, async t => {
  const f = await fixture(), older = (await f.post('bob', 'feed_sparse_old')).data.entry;
  f.tick(); const scope = f.scope('alice', 'feed_sparse_stage'), staged = await f.registry.stage(scope, { text: 'PRIVATE_STAGED' });
  const body = feedBodyPath(f, staged.id), held = holdOnce(f.store, 'update', path => path === body);
  t.after(() => { held.release(); held.restore(); });
  const publishing = f.registry.publish(scope, 1); await held.entered;
  try {
    const read = f.store.read.bind(f.store); let bodyReads = 0;
    f.store.read = path => { if (path === body) bodyReads++; return read(path); };
    const empty = (await f.feed('carol', { limit: 1 })).data; assert.deepEqual(empty.entries, []); assert.ok(empty.nextCursor); assert.equal(bodyReads, 0);
    assert.deepEqual((await f.feed('carol', { limit: 1, cursor: empty.nextCursor })).data.entries.map(row => row.id), [older.id]);
  } finally { held.release(); await publishing; }
});

test('feed service consumes projected thread response before binding failures and cannot replay another parent context', async () => {
  const f = await fixture(), parent = (await f.post('alice', 'feed_batch_parent')).data.entry;
  await f.comment('bob', parent.id, 'feed_batch_child');
  const batch = await f.registry.prepareMemberComments(f.accounts.carol, f.pod.id, parent.id);
  await assert.rejects(f.registry.projectMemberAuthors(f.accounts.carol, f.pod.id, 'feed', batch, () => assert.fail('Wrong purpose acquired aliases.')), safeStatus(400));
  await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.carol, f.pod.id, 'comments', batch), safeStatus(400));
  const fresh = await f.registry.prepareMemberComments(f.accounts.carol, f.pod.id, parent.id);
  await assert.rejects(new PodGroupRegistry({ store: f.store }).finalizeMemberResponse(f.accounts.carol, f.pod.id, 'comments', fresh, undefined, parent.id), safeStatus(400));
  const raw = await f.registry.finalizeMemberResponse(f.accounts.carol, f.pod.id, 'comments', fresh, undefined, parent.id);
  assert.equal(raw.parentRemoved, false); assert.equal(raw.entries[0].parentId, parent.id);
});

for (const boundary of ['projection', 'finalization']) {
  test(`feed service binds an empty thread batch to the requested parent at ${boundary}`, async () => {
    const f = await fixture(), parentA = (await f.post('alice', 'feed_bound_parent_a')).data.entry.id;
    const parentB = (await f.post('bob', 'feed_bound_parent_b')).data.entry.id;
    await f.service.removeFeed('bob', f.accounts.bob, { podId: f.pod.id, id: parentB });
    const rawB = await f.registry.prepareMemberComments(f.accounts.carol, f.pod.id, parentB);
    const project = f.registry.projectMemberAuthors.bind(f.registry);
    const substituted = boundary === 'projection' ? rawB
      : await project(f.accounts.carol, f.pod.id, 'comments', rawB, () => new Map(), parentB);
    if (boundary === 'projection') f.registry.prepareMemberComments = async () => substituted;
    else f.registry.projectMemberAuthors = async (...args) => { await project(...args); return substituted; };
    await assert.rejects(f.comments('carol', parentA), safeStatus(400));
    await assert.rejects(f.registry.finalizeMemberResponse(f.accounts.carol, f.pod.id, 'comments', substituted,
      boundary === 'projection' ? undefined : () => new Map(), parentB), safeStatus(400));
  });
}

for (const parentState of ['removed', 'author-closed', 'unknown', 'foreign-Pod', 'unpublished']) {
  test(`feed service known ${parentState} parent denies fresh reply before enrolling or saving draft bytes`, async () => {
    const f = await fixture(); let parentId;
    if (parentState === 'unknown') parentId = 'post_' + '0'.repeat(64);
    else if (parentState === 'foreign-Pod') {
      const pod = await f.competitions.createPod(f.accounts.alice, { name: 'Foreign parent Pod', displayName: 'Alice' });
      parentId = (await f.service.createFeed('alice', f.accounts.alice, { podId: pod.id, kind: 'post', createRequestId: 'feed_foreign_parent', content: { text: 'Foreign parent' } })).data.entry.id;
    } else if (parentState === 'unpublished') parentId = (await f.registry.stage(f.scope('alice', 'feed_unpublished_parent'), { text: 'Not published' })).id;
    else {
      parentId = (await f.post('alice', 'feed_pre_stage_parent')).data.entry.id;
      if (parentState === 'removed') await f.service.removeFeed('alice', f.accounts.alice, { podId: f.pod.id, id: parentId });
      else await f.registry.closeAuthor(f.accounts.alice);
    }
    const before = structuredClone(f.store.values);
    await assert.rejects(f.comment('carol', parentId, 'feed_rejected_draft', 'PRIVATE_UNSAVED_REPLY'), safeStatus(['removed', 'author-closed'].includes(parentState) ? 409 : 404));
    assert.deepEqual(f.store.values, before, 'A known unavailable parent enrolled or persisted a rejected fresh reply.');
  });
}

for (const blocker of ['alice', 'bob']) test('Pod reads honor either block direction when ' + blocker + ' blocks', async () => {
  const f = await fixture({ blocks: true }), podId = f.pod.id;
  const { service, accounts } = f, blocks = service.invitationBlocks;
  const own = (await f.post('alice')).data.entry;
  f.tick();
  const other = (await f.post('bob')).data.entry;
  const hidden = (await f.comment('bob', own.id)).data.entry;
  const visible = (await f.comment('carol', own.id)).data.entry;
  const sibling = (await f.comment('carol', other.id)).data.entry;
  f.tick();
  const message = (await service.create('bob', accounts.bob, { podId, kind: 'message', createRequestId: 'blocked_message', content: { text: 'PRIVATE' } })).data.entry;
  const target = blocker === 'alice' ? 'bob' : 'alice';
  await blocks.block(accounts[blocker], accounts[target], target);
  const ids = result => result.data.entries.map(entry => entry.id);
  const missing = error => error.code === 'GROUP_CONTENT_UNAVAILABLE' && error.status === 404;
  const open = options => service.openDiscussions('alice', { podId, ...options });
  const first = await open({ limit: 1 });
  assert.deepEqual(ids(first), []);
  assert.ok(first.data.nextCursor);
  assert.deepEqual(ids(await service.discussions('alice', accounts.alice, { podId, cursor: first.data.nextCursor })), [own.id]);
  assert.deepEqual(ids(await f.feed('alice')), [own.id]);
  assert.deepEqual(ids(await f.feed('bob')), [other.id]);
  assert.deepEqual(ids(await service.open('alice', { podId })), []);
  assert.deepEqual(ids(await service.open('carol', { podId })), [message.id]);
  assert.deepEqual(ids(await f.comments('alice', own.id)), [visible.id]);
  await assert.rejects(f.comments('alice', other.id), missing);
  await assert.rejects(f.comment('alice', other.id, 'blocked_reply'), missing);
  const selected = (parentId, replyId) => service.selectedReply('alice', accounts.alice, { podId, parentId, replyId });
  await assert.rejects(selected(own.id, hidden.id), missing);
  await assert.rejects(selected(other.id, sibling.id), missing);
  assert.deepEqual(ids(await selected(own.id, visible.id)), [visible.id]);
  const live = entry => service.liveEntry('alice', accounts.alice, { podId, surface: 'discussions',
    kind: entry.kind, id: entry.id, ...(entry.parentId ? { parentId: entry.parentId } : {}) });
  for (const entry of [other, message, hidden, sibling]) await assert.rejects(live(entry), error => missing(error) && error.hiddenForViewer === true);
  await assert.rejects(service.authorizeLive('alice', accounts.alice, { podId, surface: 'discussions', parentId: other.id }), missing);
  assert.equal((await live(visible)).data.entry.id, visible.id);
  await blocks.unblock(accounts[blocker], (await blocks.list(accounts[blocker]))[0].id);
  assert.deepEqual(ids(await open()), [message.id, other.id, own.id]);
});

test('a block while the Pod read is returning an older snapshot invalidates the response', { timeout: 5000 }, async () => {
  const f = await fixture({ blocks: true }), blocks = f.service.invitationBlocks;
  await f.post();
  const held = holdOnce(blocks, 'blockedAmong', () => true, true);
  const opening = f.service.openDiscussions('bob', { podId: f.pod.id });
  await held.entered;
  try { await blocks.block(f.accounts.alice, f.accounts.bob, 'Bob'); }
  finally { held.release(); }
  await assert.rejects(opening, error => error.code === 'GROUP_CONTENT_CONFLICT');
});

test('one Discussions page shares the viewer block read across different authors', async () => {
  const f = await fixture({ blocks: true });
  await f.post('bob');
  f.tick();
  await f.post('carol');
  const paths = [], read = f.store.read.bind(f.store);
  f.store.read = async (path, ...args) => {
    if (path.includes('meetup-invitation-blocks/')) paths.push(path);
    return read(path, ...args);
  };
  const open = () => f.service.openDiscussions('alice', { podId: f.pod.id });
  assert.equal((await open()).data.entries.length, 2);
  assert.equal(paths.length, 3);
  assert.equal(new Set(paths).size, 3);
  await f.service.invitationBlocks.block(f.accounts.bob, f.accounts.alice, 'Alice');
  assert.equal((await open()).data.entries.length, 1);
});

test('since-joining applies to whole threads across Feed, Discussions, live, selected replies and personal previews', async () => {
  const f = await fixture({ blocks: true, podOwnershipEnabled: true });
  const { service, competitions, accounts, registry } = f, podId = f.pod.id;
  const old = (await f.post()).data.entry;
  await competitions.podMemberAction(accounts.alice, podId, { action: 'history', historyPolicy: 'since-joining' });
  await competitions.joinPod(accounts.stranger, f.invite.token, { displayName: 'New member' });
  const fresh = (await f.post('alice', 'fresh_root_0001')).data.entry;
  const reply = (await f.comment('bob', old.id)).data.entry;
  const target = accounts.stranger, parentId = old.id;
  const restricted = { code: 'GROUP_CONTENT_UNAVAILABLE' };
  const ids = result => result.data.entries.map(row => row.entry?.id ?? row.id);
  assert.deepEqual(ids(await f.feed('stranger')), [fresh.id]);
  assert.deepEqual(ids(await service.openDiscussions('stranger', { podId })), [fresh.id]);
  assert.deepEqual(ids(await service.communityFeed('stranger', target, { podId })), [fresh.id]);
  await assert.rejects(f.comment('stranger', old.id, 'hidden_reply_01'), restricted);
  await assert.rejects(f.comments('stranger', old.id), restricted);
  await assert.rejects(service.selectedReply('stranger', target, { podId, parentId, replyId: reply.id }), restricted);
  await assert.rejects(service.authorizeLive('stranger', target, { podId, surface: 'feed', parentId }), restricted);
  await assert.rejects(service.liveEntry('stranger', target, { podId, surface: 'discussions', parentId,
    kind: 'comment', id: reply.id }), { ...restricted, hiddenForViewer: true });
  const own = (await f.comment('stranger', fresh.id, 'visible_reply_01')).data.entry;
  assert.deepEqual(ids(await f.comments('stranger', fresh.id)), [own.id]);
  assert.deepEqual(ids(await service.selectedReply('stranger', target, { podId, parentId: fresh.id, replyId: own.id })), [own.id]);
  await service.removeFeed('alice', accounts.alice, { podId, id: old.id });
  await assert.rejects(service.liveEntry('stranger', target, { podId, surface: 'discussions',
    kind: 'post', id: old.id }), { ...restricted, hiddenForViewer: true });
  assert.deepEqual(ids(await f.feed('stranger')), [fresh.id]);
  registry.discussionRootVersion = async () => null;
  assert.deepEqual(ids(await f.feed('stranger')), [], 'legacy roots require explicit evidence');
  await assert.rejects(f.comment('stranger', fresh.id, 'no_proof_reply'), restricted);
  registry.discussionRootVersion = async () => { throw new Error('PRIVATE proof unavailable'); };
  await assert.rejects(f.feed('stranger'), safeStatus(503));
  assert.ok(ids(await f.feed('carol')).includes(fresh.id), 'unrestricted reads do not fetch history evidence');
});

test('since-joining discards a page if the seat leaves during history evidence lookup', async () => {
  const f = await fixture({ podOwnershipEnabled: true }), podId = f.pod.id;
  await f.competitions.podMemberAction(f.accounts.alice, podId, { action: 'history', historyPolicy: 'since-joining' });
  await f.competitions.joinPod(f.accounts.stranger, f.invite.token, { displayName: 'New member' });
  await f.post();
  const held = holdOnce(f.registry, 'discussionRootVersion', () => true, true);
  const running = assert.rejects(f.feed('stranger'), denied);
  await held.entered;
  try { await f.leave('stranger'); } finally { held.release(); }
  await running;
});

test('community feed sources skip empty Pods, membership listing and storage writes on bounded rechecks', async t => {
  const f = await fixture({ blocks: true }), { competitions, service, accounts, store } = f;
  const empty = [];
  for (let i = 0; i < 3; i++) empty.push(await competitions.createPod(accounts.alice, { name: 'Empty ' + i, displayName: 'Alice' }));
  const post = (await f.post('bob', 'private_note_01', 'PRIVATE note')).data.entry;
  const read = store.read.bind(store);
  let reads = 0;
  store.read = key => { reads++; return read(key); };
  const snapshot = structuredClone(store.values);
  const run = options => service.communityFeed('alice', accounts.alice, {}, options);
  const baseline = await run();
  const normal = reads;
  let sources;
  reads = 0;
  store.pages.length = 0;
  assert.deepEqual(await run({ captureSources: value => { sources = value; } }), baseline);
  assert.equal(reads, normal);
  const initialPages = store.pages.length;
  assert.deepEqual(sources.map(source => source.id), [f.pod.id]);
  assert.deepEqual(Object.keys(sources[0]), ['id', 'seat']);
  assert.match(sources[0].seat, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(sources) && Object.isFrozen(sources[0]));
  assert.ok(!JSON.stringify(sources).includes('PRIVATE'));
  assert.deepEqual(baseline.data.entries.map(row => row.entry.id), [post.id]);
  competitions.list = () => assert.fail('A recheck must never list memberships');
  const observe = competitions.observeScope.bind(competitions);
  competitions.observeScope = (kind, id) => {
    assert.equal(id, f.pod.id);
    return observe(kind, id);
  };
  reads = 0;
  store.pages.length = 0;
  assert.deepEqual(await run({ sources }), baseline);
  assert.ok(reads < normal && store.pages.length < initialPages);
  t.diagnostic('4 Pods, one contributing. Initial ' + normal + ' reads + ' + initialPages + ' pages, recheck ' + reads + ' reads + ' + store.pages.length + ' pages');
  assert.deepEqual(store.values, snapshot);
  await assert.rejects(service.communityFeed('alice', undefined, {}, { sources }), { code: 'ACCOUNT_TARGET_REQUIRED' });
  await assert.rejects(service.communityFeed('bob', accounts.bob, {}, { sources }), denied);
  await assert.rejects(service.communityFeed('alice', accounts.alice, { podId: empty[0].id }, { sources }), safeStatus(400));
  for (const bad of [null, [...sources, ...sources], [{ ...sources[0], text: 'PRIVATE' }], Array(5).fill(sources[0])]) {
    await assert.rejects(run({ sources: bad }), safeStatus(400));
  }
  await assert.rejects(service.communityFeed('alice', accounts.alice, { sources }), safeStatus(400));
});

test('community feed sources keep original Pod ordering and observe block or withdrawal on another read', async () => {
  const f = await fixture({ blocks: true }), { competitions, service, accounts } = f;
  const first = (await f.post('bob')).data.entry;
  const secondPod = await competitions.createPod(accounts.alice, { name: 'Second', displayName: 'Alice' });
  f.tick();
  const second = (await service.createFeed('alice', accounts.alice, { podId: secondPod.id, kind: 'post',
    createRequestId: 'second_post', content: { text: 'Newer' } })).data.entry;
  const run = options => service.communityFeed('alice', accounts.alice, {}, options);
  let sources;
  const initial = await run({ captureSources: value => { sources = value; } });
  assert.equal(sources.length, 2);
  assert.deepEqual(initial.data.entries.map(row => row.entry.id), [second.id, first.id]);
  assert.deepEqual(await run({ sources }), initial);
  await service.invitationBlocks.block(accounts.bob, accounts.alice, 'Alice');
  assert.deepEqual((await run({ sources })).data.entries.map(row => row.entry.id), [second.id]);
  await service.removeFeed('alice', accounts.alice, { podId: secondPod.id, id: second.id });
  assert.deepEqual((await run({ sources })).data.entries, []);
  let empty;
  await run({ captureSources: value => { empty = value; } });
  assert.deepEqual(empty, []);
  await f.post('alice', 'added_later');
  assert.deepEqual((await run({ sources: empty })).data.entries, []);
});

test('community feed sources reject membership replacement, moderation and history changes even with the same visible row', async () => {
  const f = await fixture({ blocks: true }), { competitions, service, accounts } = f, podId = f.pod.id;
  await f.post();
  const run = options => service.communityFeed('bob', accounts.bob, { podId }, options);
  let sources;
  const original = await run({ captureSources: value => { sources = value; } });
  const member = competitions.member.bind(competitions);
  for (const change of [{ moderator: true }, { role: 'admin' }, { historyFromVersion: 1 }]) {
    competitions.member = (...args) => ({ ...member(...args), ...change });
    await assert.rejects(run({ sources }), denied);
  }
  competitions.member = member;
  await f.leave('bob');
  await competitions.joinPod(accounts.bob, f.invite.token, { displayName: 'Bob' });
  assert.deepEqual(await run(), original);
  await assert.rejects(run({ sources }), denied);
});

async function communityPage(f, body, { service = f.service, onFeedCheck, podPageCursor } = {}) {
  const req = { method: 'POST', url: '/api/community/feed', headers: {
    authorization: 'Bearer fixture', 'content-type': 'application/json', accept: 'text/event-stream',
  } };
  return podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true,
    verifySubject: async () => 'bob', admit: async () => true, readBody: async () => body,
    service, watchAccess() {}, onFeedCheck, podPageCursor });
}

test('Community Pod pages follow exact Discussions order and recheck only the selected older page', async () => {
  const f = await fixture({ blocks: true }), podId = f.pod.id, targetAccountId = f.accounts.bob;
  const body = { targetAccountId, podId, limit: 6 };
  for (let i = 0; i < 14; ++i) {
    if (i % 3 === 0) f.tick();
    if (i % 2) await f.post('alice', 'paging_post_' + i);
    else await f.service.create('carol', f.accounts.carol, {
      podId, kind: 'message', createRequestId: 'paging_message_' + i, content: { text: 'Message ' + i },
    });
  }
  const snapshot = structuredClone(f.store.values);
  const preview = (await communityPage(f, { podId })).data.data;
  assert.equal(preview.entries.length, 3);
  assert.deepEqual(Object.keys(preview).sort(), ['entries', 'hasMore']);
  f.competitions.list = () => assert.fail('single-Pod history must never list other Pods');
  const ids = new Set();
  let cursor, canonicalCursor, check, second;
  for (const count of [6, 6, 2]) {
    const input = { ...body, ...(cursor ? { cursor } : {}) };
    f.store.pages.length = 0;
    const result = await communityPage(f, input, { onFeedCheck: fn => { if (ids.size === 6) check = fn; } });
    assert.equal(result.status, 200);
    assert.deepEqual(f.store.pages.map(page => page.limit), [6, 6]);
    const canonical = (await f.service.discussions('bob', targetAccountId, { podId, limit: 6, cursor: canonicalCursor })).data;
    canonicalCursor = canonical.nextCursor;
    cursor = result.data.data.nextCursor;
    if (canonicalCursor) assert.match(cursor, /^cp1\.[A-Za-z0-9_-]{731}$/);
    else assert.equal(cursor, null);
    assert.deepEqual(result.data, { targetAccountId, data: {
      entries: canonical.entries.map(entry => ({ podId, podName: 'Private feed', entry })),
      hasMore: canonical.nextCursor !== null, nextCursor: cursor,
    } });
    if (ids.size === 6) second = canonical.entries;
    assert.equal(canonical.entries.length, count);
    for (const entry of canonical.entries) ids.add(entry.id);
  }
  assert.equal(cursor, null);
  assert.equal(ids.size, 14);
  assert.equal(await check(), true);
  assert.deepEqual(f.store.values, snapshot);
  f.tick();
  await f.post('alice', 'paging_newer');
  assert.equal(await check(), true, 'new posts before the cursor do not shift an older page');
  const post = second.find(row => row.kind === 'post');
  await f.service.removeFeed('alice', f.accounts.alice, { podId, id: post.id });
  assert.equal(await check(), false);
});

test('Community Pod pages preserve the canonical empty boundary after filtering, then deny revoked seats', async () => {
  const f = await fixture({ blocks: true }), podId = f.pod.id, targetAccountId = f.accounts.bob;
  const body = { targetAccountId, podId, limit: 6 };
  const older = (await f.post('carol', 'visible_after_gap')).data.entry.id;
  for (let i = 0; i < 6; ++i) { f.tick(); await f.post('alice', 'blocked_post_' + i, 'PRIVATE_BODY'); }
  await f.service.invitationBlocks.block(f.accounts.alice, targetAccountId, 'Bob');
  const canonical = (await f.service.discussions('bob', targetAccountId, { podId, limit: 6 })).data;
  assert.ok(canonical.nextCursor);
  const empty = await communityPage(f, body, { onFeedCheck: () => assert.fail('no visible contributors') });
  const { nextCursor } = empty.data.data;
  assert.match(nextCursor, /^cp1\.[A-Za-z0-9_-]{731}$/);
  assert.deepEqual(empty.data.data, { entries: [], hasMore: true, nextCursor });
  assert.doesNotMatch(JSON.stringify(empty.data), /pd1\.|PRIVATE_BODY/);
  let check;
  const input = { ...body, cursor: nextCursor };
  const next = await communityPage(f, input, { onFeedCheck: fn => { check = fn; } });
  assert.deepEqual(next.data.data.entries.map(row => row.entry.id), [older]);
  assert.equal(next.data.data.nextCursor, null);
  assert.equal(await check(), true);
  await f.leave('bob');
  await assert.rejects(check(), denied);
  assert.equal((await communityPage(f, input)).status, 403);
  await f.competitions.joinPod(targetAccountId, f.invite.token, { displayName: 'Bob' });
  await assert.rejects(check(), denied);
});

test('Community Pod pages reject cross-Pod, unbound, malformed or non-progressing requests and receipts', async () => {
  const f = await fixture({ blocks: true }), podId = f.pod.id, targetAccountId = f.accounts.bob;
  const other = await f.competitions.createPod(targetAccountId, { name: 'Other Pod', displayName: 'Bob' });
  for (let i = 0; i < 13; ++i) { f.tick(); await f.post('alice', 'page_boundary_' + i); }
  const body = { targetAccountId, podId, limit: 6 };
  const podPageCursor = createCommunityPodCursor();
  const first = (await communityPage(f, body, { podPageCursor })).data.data;
  const cursor = first.nextCursor;
  assert.equal((await communityPage(f, { ...body, cursor })).status, 400, 'different server key');
  const canonical = podPageCursor.open(targetAccountId, podId, cursor);
  assert.match(canonical, /^pd1\./);
  const second = (await f.service.communityFeed('bob', targetAccountId, { podId, limit: 6, cursor: canonical })).data;
  for (const bad of [{ limit: 6, podId }, { limit: 6, targetAccountId }, { targetAccountId, podId, cursor },
    { ...body, cursor, podId: other.id }, { ...body, cursor, targetAccountId: f.accounts.alice },
    { ...body, cursor: canonical }, { ...body, cursor: cursor + '=' }, { ...body, limit: 7 },
    { ...body, limit: '6' }, { ...body, cursor: '' }, { ...body, before: cursor }, { ...body, sources: [] }]) {
    assert.equal((await communityPage(f, bad, { podPageCursor })).status, 400);
  }
  assert.equal((await communityPage(f, { ...body, targetAccountId: f.accounts.alice })).status, 409);
  const badPages = [{ ...second, hasMore: false }, { ...second, nextCursor: canonical },
    { ...second, entries: first.entries }, { ...second, entries: second.entries.slice().reverse() },
    { ...second, nextCursor: 'PRIVATE_CURSOR' }, { ...second, entries: [second.entries[0], second.entries[0]] },
    { ...second, entries: [...second.entries, first.entries[0]] }, { ...second, entries: [{ ...second.entries[0], podId: other.id }] }];
  for (const data of badPages) {
    const service = { communityFeed: async () => ({ targetAccountId, data }) };
    const result = await communityPage(f, { ...body, cursor }, { service, podPageCursor });
    assert.equal(result.status, 503);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CURSOR|Private feed/);
  }
});

async function selectedMeetupFixture() {
  const f = await fixture({ blocks: true, podOwnershipEnabled: true }), podId = f.pod.id;
  const content = { title: 'Private meetup', startsAt: 100000, timeZone: 'UTC',
    place: { kind: 'remote', label: 'Remote' }, status: 'scheduled' };
  const { id } = (await f.service.create('alice', f.accounts.alice,
    { podId, kind: 'meetup', createRequestId: 'selected_meetup1', content })).data.entry;
  const receipts = [];
  f.service.liveAudience = createPodLiveAudience(f.service.invitationBlocks, {
    seal(...args) { receipts.push(args); return 'opaque'; },
  });
  const read = (name = 'bob', patch = {}, options = {}, audience = true) => {
    const req = { method: 'POST', url: '/api/competitions/pods/' + podId + '/discussions/meetup',
      headers: { 'content-type': 'application/json', ...(audience ? { 'x-pod-audience': '1' } : {}) } };
    return podGroupRoute({ req, url: new URL(req.url, 'http://fixture'), enabled: true, feedEnabled: true, service: f.service,
      verifySubject: async () => name, admit: async ({ operation }) => operation === 'history',
      readBody: async () => ({ targetAccountId: f.accounts[name], planId: id, revision: 1, ...patch }), ...options });
  };
  return { ...f, id, podId, receipts, read, content };
}

test('selected Community meetup requires the scheduled exact revision and only issues audience receipts on success', async () => {
  const { accounts, id, podId, content, read, receipts, service, store } = await selectedMeetupFixture();
  const before = structuredClone(store.values);
  const result = await read();
  assert.equal(result.status, 200, JSON.stringify(result));
  assert.deepEqual(result.data, { targetAccountId: accounts.bob, data: { podId, entry: result.data.data.entry } });
  assert.equal(result.data.data.entry.id, id);
  assert.deepEqual(result.data.data.entry.content, content);
  assert.equal(result.headers['x-pod-audience'], 'opaque');
  assert.deepEqual(receipts[0], [accounts.bob, podId, receipts[0][2], [accounts.alice]]);
  assert.match(receipts[0][2], /^[a-f0-9]{64}$/);
  assert.equal((await read('bob', {}, {}, false)).headers['x-pod-audience'], undefined);
  assert.deepEqual(store.values, before);
  await service.reviseOwnById('alice', accounts.alice, { podId, id, requestId: 'selected_edit_01',
    expectedRevision: 1, content: { ...content, title: 'Changed' } });
  assert.equal((await read('bob', { revision: 2 })).status, 200);
  const count = receipts.length;
  assert.equal((await read()).status, 404);
  await service.cancelOwnById('alice', accounts.alice, { podId, id, requestId: 'selected_cancel_01', expectedRevision: 2 });
  const cancelled = await read('bob', { revision: 3 });
  assert.equal(cancelled.status, 404);
  assert.equal(cancelled.headers['x-pod-audience'], undefined);
  assert.equal(receipts.length, count);
});

test('selected Community meetup enforces Discussions gates, membership, blocks and old history boundaries', async () => {
  const { read, service, podId, accounts, competitions, invite, receipts } = await selectedMeetupFixture();
  for (const patch of [{ revision: 0 }, { revision: '1' }, { planId: 'invalid' }, { ownerId: accounts.alice }]) {
    assert.equal((await read('bob', patch)).status, 400);
  }
  for (const gate of [{ enabled: false }, { feedEnabled: false }]) assert.equal((await read('bob', {}, gate)).status, 404);
  assert.equal((await read('bob', {}, { admit: async () => false })).status, 429);
  assert.equal((await read('bob', { targetAccountId: accounts.alice })).status, 409);
  assert.equal((await read('bob', { planId: 'plan_' + '0'.repeat(64) })).status, 404);
  assert.equal((await read('stranger')).status, 403);
  await competitions.podMemberAction(accounts.alice, podId, { action: 'history', historyPolicy: 'since-joining' });
  await competitions.joinPod(accounts.stranger, invite.token, { displayName: 'New member' });
  assert.equal((await read('stranger')).status, 404);
  await service.invitationBlocks.block(accounts.alice, accounts.bob, 'Bob');
  await service.invitationBlocks.block(accounts.carol, accounts.alice, 'Alice');
  assert.equal((await read('bob')).status, 404);
  assert.equal((await read('carol')).status, 404);
  assert.equal(receipts.length, 0);
});
