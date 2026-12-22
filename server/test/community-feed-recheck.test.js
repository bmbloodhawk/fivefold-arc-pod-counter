import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';
import { erasePersonalPosts, moderatePersonalPost, personalPostAuthor } from '../src/community-personal-posts.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [], ids = {};
  for (const providerSubject of ['reader', 'author', 'sharer', 'other', 'later']) {
    const accountId = await accountHistory.ensureAccount(providerSubject);
    accounts.push({ providerSubject, accountId });
    ids[providerSubject] = accountId;
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  let now = 100;
  const { posts, friends, follows } = createCommunitySocial(discovery, () => ++now);
  const publish = async (subject, extra = {}) => (await posts.publish(subject, ids[subject], {
    text: 'Post ' + now, audience: 'public', createRequestId: 'publish_' + now, ...extra,
  })).data.post;
  const read = async options => (await posts.read('reader', ids.reader, {}, undefined, options)).data.posts;
  async function capture() {
    let refs;
    const rows = await read({ captureContributors: value => { refs = value; } });
    assert.ok(Object.isFrozen(refs) && refs.every(Object.isFrozen));
    return { rows, refs, check: () => read({ contributors: refs }) };
  }
  return { ids, store, discovery, accountHistory, posts, friends, follows, publish, read, capture };
}

test('rechecks pin the displayed page plus saved rows and exposed off-page originals without scanning unrelated authors', async () => {
  const { ids, publish, capture, store, read, posts, friends, follows } = await fixture();
  const source = await publish('author');
  const note = await publish('sharer', { sharedPostId: source.postId });
  const ref = friends.friendId(ids.reader, ids.sharer);
  const save = action => posts.save('reader', ids.reader, { action, postId: note.postId, authorRef: ref, requestId: action + '_note' });
  await save('save');
  await follows.follow('reader', ids.reader, { action: 'follow', postId: note.postId, authorRef: ref, requestId: 'follow_note' });
  for (let i = 0; i < 32; i++) await publish('other');
  const { refs, rows, check } = await capture();
  assert.equal(rows.length, 33);
  assert.deepEqual(refs.at(-1), { owner: ids.sharer, postId: note.postId, sourceOwner: ids.author, sourceId: source.postId });
  assert.ok(rows.at(-1).saved && rows.at(-1).following);
  assert.ok(!rows.some(row => row.postId === source.postId));
  assert.ok(!JSON.stringify(refs).includes('Post '));
  await publish('later');
  await publish('sharer');
  await publish('reader', { audience: 'only-me' });
  assert.notDeepEqual(await read(), rows);
  const locations = [], original = store.read.bind(store);
  store.read = key => {
    if (key.includes('/personal-posts-v1/')) locations.push(key);
    return original(key);
  };
  assert.deepEqual(await check(), rows);
  assert.equal(locations.length, 4);
  assert.ok(locations.every(key => !key.includes(personalPostAuthor(ids.later))));
  await save('unsave');
  assert.equal((await check()).at(-1).saved, undefined);
  await follows.follow('reader', ids.reader, { action: 'unfollow', authorRef: ref, requestId: 'unfollow_note' });
  assert.equal((await check()).at(-1).following, undefined);
});

test('rechecks never recover a previously unavailable attribution, even if the same original is present elsewhere', async () => {
  const { discovery, ids, publish, read, capture } = await fixture();
  const source = await publish('author');
  const note = await publish('sharer', { sharedPostId: source.postId });
  await publish('other', { sharedPostId: source.postId });
  await discovery.blocks.block(ids.author, ids.sharer, 'Player');
  const { rows, refs, check } = await capture();
  assert.equal(rows[1].sharedFrom, null);
  assert.deepEqual(refs[1], { owner: ids.sharer, postId: note.postId });
  assert.equal(rows[0].sharedFrom.postId, source.postId);
  const [block] = await discovery.blocks.list(ids.author);
  await discovery.blocks.unblock(ids.author, block.id);
  assert.equal((await read())[1].sharedFrom.postId, source.postId);
  assert.deepEqual(await check(), rows);
  await discovery.blocks.block(ids.other, ids.author, 'Author');
  assert.equal((await check())[0].sharedFrom, null);
});

test('rechecks retire source permissions on account loss, moderation, erasure, deletion and either viewer block direction', async () => {
  for (const action of ['unavailable', 'hide', 'erase', 'remove', 'block', 'reverse']) {
    const f = await fixture();
    const source = await f.publish('author');
    const note = await f.publish('sharer', { sharedPostId: source.postId });
    const { rows, check } = await f.capture();
    assert.equal(rows[0].sharedFrom.postId, source.postId);
    const { reader, author } = f.ids;
    if (action === 'unavailable') f.accountHistory.isAccountAvailable = async id => id !== author;
    if (action === 'hide') await moderatePersonalPost(f.store, { authorId: author, postId: source.postId }, 'report', 'hide');
    if (action === 'erase') await erasePersonalPosts(f.store, author);
    if (action === 'remove') await f.posts.remove('author', author, { postId: source.postId });
    if (action === 'block') await f.discovery.blocks.block(reader, author, 'Author');
    if (action === 'reverse') await f.discovery.blocks.block(author, reader, 'Reader');
    const latest = await check();
    assert.equal(latest.length, 1, action);
    assert.equal(latest[0].postId, note.postId);
    assert.equal(latest[0].sharedFrom, null);
  }
});

test('rechecks refresh friend aliases, friends-only visibility and attribution independently', async () => {
  const { publish, friends, ids, capture } = await fixture();
  let alias = 'Prior alias';
  friends.feedAliases = () => async owner => owner === ids.author ? alias : null;
  const source = await publish('author');
  await publish('author', { audience: 'friends' });
  await publish('sharer', { sharedPostId: source.postId });
  const { rows, check } = await capture();
  assert.equal(rows.length, 3);
  assert.equal(rows[0].sharedFrom.author, alias);
  alias = 'Nearby player';
  assert.equal((await check())[0].sharedFrom.author, alias);
  alias = null;
  const fresh = await check();
  assert.equal(fresh.length, 2);
  assert.match(fresh[0].sharedFrom.author, /^Player /);
  assert.equal(fresh[1].friend, undefined);
});

test('empty feeds stay empty until refresh, server scopes fail closed, and final authority is guarded', async () => {
  const { posts, discovery, capture, ids, publish, read } = await fixture();
  const empty = await capture();
  const post = await publish('author');
  assert.deepEqual(await empty.check(), []);
  const { check, refs } = await capture();
  await assert.rejects(posts.read('reader', ids.reader, { contributors: refs }), { status: 400 });
  await assert.rejects(read({ contributors: [...refs, ...refs] }), { status: 409 });
  discovery.manifest.accounts.delete(ids.author);
  await assert.rejects(check(), { status: 409 });
  discovery.manifest.accounts.add(ids.author);
  const run = discovery.authority.run.bind(discovery.authority);
  discovery.authority.run = async (...args) => {
    const result = await run(...args);
    discovery.authority.run = run;
    await posts.remove('author', ids.author, { postId: post.postId });
    return result;
  };
  await assert.rejects(check(), { status: 409 });
});
