import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';
import { CommunityPersonalPosts, exportPersonalPosts, erasePersonalPosts, hasPersonalPosts, moderatePersonalPost, personalPostSource } from '../src/community-personal-posts.js';
import { digest } from '../src/competition-values.js';
import { watchPendingRead, invalidatePendingRead } from '../src/pending-read.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['alice', 'bob', 'carol']) {
    accounts.push({ providerSubject, accountId: await history.ensureAccount(providerSubject) });
  }
  const [alice, bob, carol] = accounts.map(row => row.accountId);
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: ['fixture-salem'] } });
  let accepted = false, clock = 100;
  const friends = {
    friendId: (viewer, author) => digest([viewer, author]),
    async friendAlias(viewer, author, track) {
      track(watchPendingRead(store, ['friendship']));
      return accepted && viewer === bob && author === alice ? 'Alice' : null;
    },
  };
  const service = new CommunityPersonalPosts({ discovery, friends, now: () => ++clock });
  const read = async (subject = 'bob', watch) => {
    const account = discovery.manifest.subjects.get(subject);
    const result = await service.read(subject, account, {}, watch);
    assert.equal(result.accountId, account);
    return result.data.posts;
  };
  const send = async input => (await service.publish('alice', alice, input)).data.post;
  const remove = post => service.remove('alice', alice, { postId: post.postId });
  const befriend = value => { accepted = value; invalidatePendingRead(store, 'friendship'); };
  return { store, history, discovery, service, alice, bob, carol, read, send, remove, befriend };
}

const draft = { createRequestId: 'publish_01', text: '  Friday games  ' };
const open = { createRequestId: 'publish_02', text: 'Anyone playing?', audience: 'public' };
const privateDraft = { createRequestId: 'publish_03', text: 'Secret', audience: 'only-me' };
const conflict = { code: 'COMMUNITY_SOCIAL_CONFLICT' };
test('no Pod or public profile is required, and only an accepted friendship reveals friends posts', async () => {
  const f = await fixture();
  const friends = await f.send(draft), privateRow = await f.send(privateDraft), publicRow = await f.send(open);
  assert.equal(friends.audience, 'friends');
  assert.equal(friends.text, 'Friday games');
  assert.deepEqual(await f.read('alice'), [publicRow, privateRow, friends]);
  const strangers = await f.read();
  assert.deepEqual(strangers.map(row => row.postId), [publicRow.postId]);
  assert.match(strangers[0].author, /^Player [a-f0-9]{8}$/);
  assert.equal(strangers[0].mine, false);
  assert.equal(strangers[0].friend, undefined);
  assert.notEqual(strangers[0].authorRef, (await f.read('carol'))[0].authorRef);
  f.befriend(true);
  const rows = await f.read();
  assert.deepEqual(rows.map(row => row.postId), [publicRow.postId, friends.postId]);
  assert.ok(rows.every(row => row.author === 'Alice' && row.friend && row.authorRef === strangers[0].authorRef));
  assert.ok(!JSON.stringify(rows).includes('acct_'));
  f.befriend(false);
  assert.deepEqual(await f.read(), strangers);
  await assert.rejects(f.service.read('outsider', f.alice, {}), { status: 403 });
  await assert.rejects(f.service.publish('bob', f.alice, open), { code: 'ACCOUNT_TARGET_CHANGED' });
  await assert.rejects(f.service.read('bob', f.bob, { accountId: f.alice }), { status: 400 });
});

test('author-only deletion, immutable consent, tombstone replay, owned export and terminal erasure', async () => {
  const f = await fixture();
  assert.equal(await hasPersonalPosts(f.store, f.alice), false);
  const row = await f.send(draft);
  assert.deepEqual(await f.send(draft), row);
  await assert.rejects(f.send({ ...draft, audience: 'public' }), conflict);
  await assert.rejects(f.send({ ...draft, text: 'Other' }), conflict);
  for (const extra of [{ audience: null }, { audience: 'everyone' }, { text: ' ' }, { text: 'a'.repeat(501) },
    { owner: f.bob }, { text: 'a\u202eb' }, { createRequestId: 'invalid' }]) {
    await assert.rejects(f.send({ ...draft, ...extra }), { status: 400 });
  }
  await assert.rejects(f.service.remove('bob', f.bob, { postId: row.postId }), conflict);
  let release;
  assert.deepEqual(await exportPersonalPosts(f.store, f.alice, finish => { release = finish; }), { posts: [row] });
  assert.deepEqual(await exportPersonalPosts(f.store, f.bob), { posts: [] });
  assert.equal((await f.remove(row)).data.removed, true);
  assert.equal(release(), true);
  assert.equal((await f.remove(row)).data.removed, true);
  assert.equal(await hasPersonalPosts(f.store, f.alice), true);
  assert.ok(!JSON.stringify([...f.store.values]).includes(row.text));
  await assert.rejects(f.send(draft), conflict);
  await f.send(privateDraft);
  await f.send(open);
  assert.deepEqual(await erasePersonalPosts(f.store, f.alice), { erased: true });
  assert.equal(await hasPersonalPosts(f.store, f.alice), false);
  assert.deepEqual(await exportPersonalPosts(f.store, f.alice), { posts: [] });
  assert.deepEqual(await f.read(), []);
  await assert.rejects(f.send(open), conflict);
  assert.deepEqual(await erasePersonalPosts(f.store, f.alice), { erased: true });
});

test('either block direction hides public and friend posts and retires pending reads', async () => {
  for (const reverse of [true, false]) {
    const f = await fixture();
    await f.send(open);
    await f.send(draft);
    f.befriend(true);
    const guards = [], streams = [];
    const rows = await f.service.feed(f.bob, guard => guards.push(guard), (store, keys) => streams.push(watchPendingRead(store, keys)));
    assert.equal(rows.length, 2);
    const [owner, peer] = reverse ? [f.alice, f.bob] : [f.bob, f.alice];
    await f.discovery.blocks.block(owner, peer, 'Player');
    assert.ok(guards.map(finish => finish()).includes(true));
    assert.ok(streams.map(finish => finish()).includes(true));
    assert.deepEqual(await f.read(), []);
  }
});

test('post deletion, unfriend, erasure and block during final account check invalidate the read', async () => {
  for (const event of ['delete', 'unfriend', 'erase', 'block']) {
    const f = await fixture();
    f.befriend(true);
    const row = await f.send(draft);
    const run = f.discovery.authority.run.bind(f.discovery.authority);
    f.discovery.authority.run = async (...args) => {
      const result = await run(...args);
      assert.equal(result.data.posts.length, 1);
      if (event === 'delete') { f.discovery.authority.run = run; await f.remove(row); }
      if (event === 'unfriend') f.befriend(false);
      if (event === 'erase') await erasePersonalPosts(f.store, f.alice);
      if (event === 'block') await f.discovery.blocks.block(f.alice, f.bob, 'Player');
      return result;
    };
    await assert.rejects(f.read(), conflict);
  }
});

test('bounded pilot rejects excess live rows, malformed records and incorrect acknowledgements', async () => {
  const f = await fixture();
  for (let i = 0; i < 32; i++) await f.send({ ...open, createRequestId: 'request_' + i });
  await assert.rejects(f.send(draft), { code: 'COMMUNITY_SOCIAL_LIMIT' });
  assert.equal((await f.read()).length, 32);
  const key = [...f.store.values.keys()].find(path => path.includes('/personal-posts-v1/'));
  const record = structuredClone(await f.store.read(key));
  await f.store.write(key, { ...record, owner: 'corrupted' });
  await assert.rejects(f.read(), { status: 503 });
  await erasePersonalPosts(f.store, f.alice);
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    const result = await update(path, change, options);
    return path.includes('/personal-posts-v1/') ? null : result;
  };
  await assert.rejects(f.service.publish('bob', f.bob, draft), { status: 503 });
});

test('account closure racing first publication leaves no orphaned text even when cleanup saw no pending key', async () => {
  const f = await fixture();
  const update = f.store.update.bind(f.store);
  let first = true;
  f.store.update = async (path, change, options) => {
    if (first && path.includes('/personal-posts-v1/')) {
      first = false;
      await f.history.closeDeletionTarget(f.alice);
      assert.equal(await hasPersonalPosts(f.store, f.alice), false);
    }
    return update(path, change, options);
  };
  await assert.rejects(f.send(open), { status: 409 });
  assert.ok(!JSON.stringify([...f.store.values]).includes(open.text));
  assert.deepEqual(await exportPersonalPosts(f.store, f.alice), { posts: [] });
});

const note = { text: 'I recommend this', topic: 'advice', audience: 'public', createRequestId: 'share_post_1' };
const byBob = (f, input) => f.service.publish('bob', f.bob, input).then(result => result.data.post);

test('sharing requires a visible Public original, separate note and immutable source, never another share', async () => {
  const f = await fixture();
  const friends = await f.send(draft), mine = await f.send(privateDraft), original = await f.send(open);
  f.befriend(true);
  for (const row of [friends, mine]) await assert.rejects(byBob(f, { ...note, sharedPostId: row.postId }), conflict);
  for (const extra of [{ sharedPostId: '' }, { sharedPostId: null }, { sharedFrom: original }, { authorRef: original.authorRef },
    { text: '  ' }, { sourceText: 'Body' }]) {
    await assert.rejects(byBob(f, { ...note, sharedPostId: original.postId, ...extra }), { status: 400 });
  }
  const input = { ...note, sharedPostId: original.postId }, shared = await byBob(f, input);
  assert.deepEqual(await byBob(f, input), shared);
  assert.deepEqual(Object.keys(shared).sort(), ['audience', 'author', 'authorRef', 'createdAt', 'mine', 'postId', 'text', 'topic']);
  await assert.rejects(byBob(f, note), conflict);
  const second = await f.send({ ...open, createRequestId: 'another_original' });
  await assert.rejects(byBob(f, { ...input, sharedPostId: second.postId }), conflict);
  await assert.rejects(f.send({ ...input, sharedPostId: shared.postId }), conflict);
  const own = await f.send({ ...input, audience: 'only-me' });
  assert.equal((await f.read('alice')).find(row => row.postId === own.postId).sharedFrom.author, 'You');
  assert.equal((await f.read('bob')).some(row => row.postId === own.postId), false);
  const row = (await f.read('bob')).find(row => row.postId === shared.postId);
  assert.deepEqual(row.sharedFrom, { postId: original.postId, author: 'Alice', authorRef: f.service.friends.friendId(f.bob, f.alice) });
  const stranger = (await f.read('carol')).find(row => row.postId === shared.postId);
  assert.match(stranger.sharedFrom.author, /^Player /);
  assert.notEqual(stranger.sharedFrom.authorRef, row.sharedFrom.authorRef);
  const raw = [...f.store.values].find(([key, value]) => key.includes('personal-posts-v1/') && value.posts?.[shared.postId])[1];
  assert.deepEqual(raw.posts[shared.postId], { sharedPostId: original.postId, text: note.text, createdAt: shared.createdAt,
    audience: 'public', topic: note.topic });
  assert.equal(JSON.stringify(raw).includes(original.text), false);
  assert.deepEqual((await exportPersonalPosts(f.store, f.bob)).posts, [shared]);
});

test('a third-party feed retires off-page attribution on moderation, erase, deletion or either source/sharer block', async () => {
  for (const action of ['moderate', 'erase', 'delete', 'source-block', 'sharer-block', 'reader-block']) {
    const f = await fixture();
    const original = await f.send(open);
    for (let i = 0; i < 31; ++i) await f.send({ ...open, text: 'Newer post', createRequestId: 'later_post_' + i });
    const input = { ...note, sharedPostId: original.postId }, shared = await byBob(f, input);
    const watches = [];
    let scans = 0;
    const read = f.store.read.bind(f.store);
    f.store.read = key => { if (key.includes('personal-posts-v1/')) scans++; return read(key); };
    const page = await f.read('carol', (store, keys) => watches.push(watchPendingRead(store, keys)));
    f.store.read = read;
    assert.equal(scans, 3);
    assert.equal(page.length, 32);
    assert.equal(page[0].sharedFrom.postId, original.postId);
    assert.equal(page.some(row => row.postId === original.postId), false);
    if (action === 'moderate') await moderatePersonalPost(f.store, { authorId: f.alice, postId: original.postId }, 'report', 'hide');
    if (action === 'erase') await erasePersonalPosts(f.store, f.alice);
    if (action === 'delete') await f.remove(original);
    if (action === 'source-block') await f.discovery.blocks.block(f.alice, f.bob, 'Bob');
    if (action === 'sharer-block') await f.discovery.blocks.block(f.bob, f.alice, 'Alice');
    if (action === 'reader-block') await f.discovery.blocks.block(f.carol, f.alice, 'Alice');
    assert.equal(watches.map(finish => finish()).some(Boolean), true, action);
    const unavailable = (await f.read('carol')).find(row => row.postId === shared.postId);
    assert.equal(unavailable.sharedFrom, null);
    assert.equal(unavailable.text, note.text);
    assert.equal(JSON.stringify(unavailable).includes(original.postId), false);
    if (action !== 'reader-block') await assert.rejects(byBob(f, input), conflict);
  }
});

test('a saved share remains a standalone note for discussions and public reports', async () => {
  const f = await fixture(), social = createCommunitySocial(f.discovery);
  const original = await f.send(open), shared = await byBob(f, { ...note, sharedPostId: original.postId });
  const read = async () => (await social.posts.read('carol', f.carol, {})).data.posts.find(row => row.postId === shared.postId);
  const { postId, authorRef } = await read();
  await social.posts.save('carol', f.carol, { postId, authorRef, requestId: 'save_note', action: 'save' });
  assert.equal((await read()).saved, true);
  const content = await personalPostSource(f.store, f.bob, postId);
  assert.deepEqual(content, { text: note.text, audience: note.audience, topic: note.topic, createdAt: shared.createdAt });
  await f.remove(original);
  const saved = await read();
  assert.equal(saved.saved, true);
  assert.equal(saved.sharedFrom, null);
  const thread = await social.discussion.thread('carol', f.carol, { postId, authorRef });
  assert.equal(thread.data.post.text, note.text);
  const releases = [];
  const item = await social.discussion.publicItem(f.carol, f.bob, postId, undefined, finish => releases.push(finish));
  releases.forEach(finish => finish());
  assert.deepEqual(item.item, { text: note.text, createdAt: shared.createdAt });
  const all = JSON.stringify([thread.data, saved, item, await social.saves.export(f.carol)]);
  assert.equal(all.includes(original.postId), false);
  assert.doesNotMatch(all, /sharedPostId/);
});

test('a withdrawn original cannot authorize a held first share or a late third-party attribution', async () => {
  const f = await fixture(), original = await f.send(open);
  const update = f.store.update.bind(f.store);
  f.store.update = async (path, change, options) => {
    if (path.includes('personal-posts-v1/') && options?.beforeWrite) {
      f.store.update = update;
      await f.remove(original);
    }
    return update(path, change, options);
  };
  await assert.rejects(byBob(f, { ...note, sharedPostId: original.postId }), conflict);
  assert.deepEqual((await exportPersonalPosts(f.store, f.bob)).posts, []);
  const next = await f.send({ ...open, createRequestId: 'new_public_1' });
  await byBob(f, { ...note, sharedPostId: next.postId });
  const run = f.discovery.authority.run.bind(f.discovery.authority);
  f.discovery.authority.run = async (...args) => {
    const result = await run(...args);
    await f.discovery.blocks.block(f.alice, f.bob, 'Bob');
    return result;
  };
  await assert.rejects(f.read('carol'), conflict);
});

test('feed batches skip unrelated friendship checks, keep only eligible rows and read each third-party block list once', async () => {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const accounts = [];
  for (let i = 0; i < 12; i++) {
    const providerSubject = 'member-' + i;
    accounts.push({ providerSubject, accountId: await history.ensureAccount(providerSubject) });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: ['fixture-salem'] } });
  let now = 1;
  const { posts } = createCommunitySocial(discovery, () => now++);
  const submit = (i, input) => posts.publish(accounts[i].providerSubject, accounts[i].accountId, input);
  const { data: { post: source } } = await submit(1, open);
  for (let i = 2; i < 12; i++) {
    await submit(i, { ...note, audience: 'public', sharedPostId: source.postId });
    await submit(i, { ...draft, createRequestId: 'private_01' });
  }
  const paths = [], read = store.read.bind(store);
  store.read = path => { paths.push(path); return read(path); };
  const { data } = await posts.read(accounts[0].providerSubject, accounts[0].accountId, {});
  assert.equal(data.posts.length, 11);
  assert.ok(data.posts.every(post => post.audience === 'public'));
  assert.equal(data.posts.filter(post => post.sharedFrom?.postId === source.postId).length, 10);
  assert.equal(paths.filter(path => path.includes('/friend-pairs-v1/')).length, 0);
  assert.equal(paths.filter(path => path.includes('/meetup-invitation-blocks/')).length, 12 + 11);
  assert.equal(paths.filter(path => path.includes('/personal-posts-v1/')).length, 12);
  assert.deepEqual(data.posts.map(post => post.createdAt), data.posts.map(post => post.createdAt).sort((a, b) => b - a));
});

test('a failed author read waits for its sibling before releasing guards', async () => {
  const f = await fixture();
  await f.send(open);
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const read = f.store.read.bind(f.store);
  let count = 0, finished = false;
  f.store.read = async path => {
    if (path.includes('/personal-posts-v1/')) {
      count++;
      if (count === 2) throw new Error('Unavailable author');
      if (count === 3) { started.resolve(); await gate.promise; }
    }
    return read(path);
  };
  const failure = assert.rejects(f.read().finally(() => { finished = true; }));
  await started.promise;
  await new Promise(setImmediate);
  assert.equal(finished, false);
  gate.resolve();
  await failure;
  assert.equal(finished, true);
});

test('make-private replaces Friends and Public IDs atomically and delayed retries cannot recreate a deleted copy', async () => {
  for (const input of [draft, open]) {
    const f = await fixture();
    f.befriend(true);
    const body = { ...input, topic: 'result' };
    const original = await f.send(body), { postId } = original;
    const change = () => f.service['make-private']('alice', f.alice, { postId });
    const guards = [];
    assert.equal((await f.read('bob', (store, keys) => guards.push(watchPendingRead(store, keys)))).length, 1);
    const update = f.store.update.bind(f.store);
    let writes = 0;
    f.store.update = (key, apply, options) => update(key, raw => {
      const next = apply(raw);
      if (next !== raw) {
        writes++;
        assert.equal(next.posts[postId], false);
        assert.deepEqual(Object.values(next.posts).filter(Boolean).map(row => row.audience), ['only-me']);
      }
      return next;
    }, options);
    assert.deepEqual(await change(), { accountId: f.alice, data: { saved: true } });
    assert.deepEqual((await change()).data, { saved: true });
    assert.equal(writes, 1);
    f.store.update = update;
    assert.ok(guards.map(finish => finish()).some(Boolean));
    await assert.rejects(f.send(body), conflict);
    assert.equal(await personalPostSource(f.store, f.alice, postId), undefined);
    const [copy] = await f.read('alice');
    assert.notEqual(copy.postId, postId);
    assert.deepEqual(copy, { ...original, postId: copy.postId, audience: 'only-me' });
    assert.deepEqual(await f.read('bob'), []);
    await f.remove(copy);
    const before = structuredClone(f.store.values);
    assert.deepEqual((await change()).data, { saved: true });
    assert.deepEqual(await f.read('alice'), []);
    assert.deepEqual(f.store.values, before);
  }
});

test('make-private preserves a share note after source loss, with no copied attribution or private source access', async () => {
  const f = await fixture(), original = await f.send(open);
  const shared = await byBob(f, { ...note, sharedPostId: original.postId });
  await f.remove(original);
  await f.service['make-private']('bob', f.bob, { postId: shared.postId });
  const [copy] = await f.read('bob');
  assert.deepEqual(copy, { ...shared, postId: copy.postId, audience: 'only-me', sharedFrom: null });
  assert.deepEqual(await f.read('alice'), []);
  const { posts } = await exportPersonalPosts(f.store, f.bob);
  assert.equal(posts.length, 1);
  assert.ok(!JSON.stringify(posts).includes(original.postId));
  assert.equal(await personalPostSource(f.store, f.bob, shared.postId), undefined);
});

test('make-private rejects closed, hidden, foreign, removed and already private sources and any supplied body changes', async () => {
  const f = await fixture(), post = await f.send(open), mine = await f.send(privateDraft), removed = await f.send(draft);
  const change = input => f.service['make-private']('alice', f.alice, input);
  const { postId } = post;
  await assert.rejects(f.service['make-private']('bob', f.bob, { postId }), conflict);
  await assert.rejects(f.service['make-private']('bob', f.alice, { postId }), { code: 'ACCOUNT_TARGET_CHANGED' });
  for (const input of [{ postId, audience: 'public' }, { postId, text: 'Changed' }, {}, { postId: 'invalid' }]) {
    await assert.rejects(change(input), { status: 400 });
  }
  await f.remove(removed);
  await moderatePersonalPost(f.store, { authorId: f.alice, postId }, 'report', 'hide');
  const before = structuredClone(f.store.values);
  for (const item of [post, mine, removed]) await assert.rejects(change({ postId: item.postId }), conflict);
  assert.deepEqual(f.store.values, before);
  await erasePersonalPosts(f.store, f.alice);
  await assert.rejects(change({ postId }), conflict);
});

test('make-private confirms identity at commit and respects lifetime capacity without dropping a live source', async () => {
  const f = await fixture(), { postId } = await f.send(open);
  const change = () => f.service['make-private']('alice', f.alice, { postId });
  const confirm = f.discovery.authority.confirm.bind(f.discovery.authority);
  f.discovery.authority.confirm = async () => { throw Object.assign(new Error(), { code: 'ACCOUNT_TARGET_CHANGED' }); };
  await assert.rejects(change(), { code: 'ACCOUNT_TARGET_CHANGED' });
  f.discovery.authority.confirm = confirm;
  const key = [...f.store.values.keys()].find(key => key.includes('/personal-posts-v1/'));
  const row = structuredClone(f.store.values.get(key));
  for (let i = 1; i < 128; i++) row.posts['personal_post_' + digest(['deleted', i])] = false;
  await f.store.write(key, row);
  await assert.rejects(change(), { code: 'COMMUNITY_SOCIAL_LIMIT' });
  assert.equal((await f.read('bob'))[0].postId, postId);
  assert.deepEqual(f.store.values.get(key), row);
});


test('a crowded Events page resolves the newest share after sorting and rechecks its off-topic source', async () => {
  const f = await fixture();
  const source = await f.send(open);
  for (let i = 0; i < 32; i++) {
    await f.service.publish('carol', f.carol,
      { ...privateDraft, createRequestId: 'own_event_' + i, topic: 'event' });
  }
  const share = await byBob(f, { ...note, topic: 'event', sharedPostId: source.postId });
  const read = async options => (await f.service.read('carol', f.carol,
    { filter: 'Events', limit: 32 }, undefined, options)).data;
  let contributors;
  const page = await read({ captureContributors: value => { contributors = value; } });
  assert.equal(page.hasMore, true);
  assert.equal(page.posts.length, 32);
  assert.equal(page.posts[0].postId, share.postId);
  assert.equal(page.posts[0].sharedFrom?.postId, source.postId);
  assert.equal(JSON.stringify(page).includes(source.text), false);
  assert.deepEqual(await read({ contributors, hasMore: true }), page);
  await f.remove(source);
  for (const options of [undefined, { contributors, hasMore: true }]) {
    const { posts } = await read(options);
    assert.equal(posts[0].postId, share.postId);
    assert.equal(posts[0].sharedFrom, null);
  }
});
