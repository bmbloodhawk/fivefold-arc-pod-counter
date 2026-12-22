import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { communitySocialRoute, createCommunitySocial } from '../src/community-social-http.js';

const eligible = { list: 'friends', following: 'follows', inbox: 'messages', 'message-requests': 'messages', 'message-permissions': 'messages',
  messages: 'messages', 'shared-decks': 'deckShares', 'deck-shares': 'deckShares',
  'planned-decks': 'plannedDecks', 'deck-list': 'deckLists', 'message-review': 'messageReports',
  thread: 'discussion', mentions: 'discussion', review: 'moderation', read: 'posts' };
function route(operation, body, service, account = 'acct_reader') {
  const url = new URL('http://local/api/community/social/' + operation);
  const req = { url: url.pathname, method: 'POST', headers: {
    'content-type': 'application/json', 'x-account-target': account, accept: 'text/event-stream',
  } };
  const state = { subject: 'reader', verified: 0, admitted: 0, bodyReads: 0, checks: [], watches: 0 };
  const options = { req, url, service,
    verifySubject: async () => { state.verified++; return state.subject; },
    admit: () => { state.admitted++; return true; },
    readBody: async () => { state.bodyReads++; return body; },
    watchAccess: () => { state.watches++; },
    onRecheck: callback => state.checks.push(callback),
  };
  return { req, state, open: extra => communitySocialRoute({ ...options, ...extra }) };
}

const cohort = () => ({ allowsSubject: name => name === 'reader',
  allowsPair: (name, target) => name === 'reader' && target === 'acct_reader' });

test('only selected successful streams register rechecks, preserving lookup and admission without adding subscriptions', async () => {
  for (const [operation, key] of Object.entries(eligible)) {
    const lookup = { original: { id: 'first' } };
    let calls = 0, content = 'private';
    const handler = { async [operation](subject, target, input, watch) {
      assert.equal(this, handler);
      assert.equal(subject, 'reader');
      assert.equal(target, 'acct_reader');
      assert.deepEqual(input, { original: { id: 'first' } });
      watch({}, ['sample']);
      input.original.id = 'changed';
      calls++;
      return { accountId: target, data: { content } };
    } };
    const f = route(operation, lookup, { discovery: cohort(), [key]: handler });
    const result = await f.open();
    assert.equal(result.status, 200, operation);
    assert.equal(f.state.checks.length, 1);
    const [check] = f.state.checks;
    result.data.data.content = 'modified after dispatch';
    lookup.original.id = 'another';
    assert.equal(await check(), true);
    assert.equal(await check(), true);
    content = 'replaced';
    assert.equal(await check(), false);
    const expected = ['read', 'thread', 'messages', 'list', 'following', 'mentions',
      'message-requests', 'message-permissions'].includes(operation) ? 5 : 4;
    assert.equal(calls, expected);
    assert.equal(f.state.verified, expected);
    assert.equal(f.state.admitted, 1);
    assert.equal(f.state.bodyReads, 1);
    assert.equal(f.state.watches, 1);
    assert.equal((await f.open({ admit: () => false })).status, 429);
    assert.equal(f.state.checks.length, 1);
    assert.equal(calls, expected);
  }
});

test('writes, failed reads and missing watchers cannot install a callback', async () => {
  for (const [operation, key] of Object.entries({ send: 'messages', receive: 'messages', 'message-reviewed': 'messageReports',
    'set-deck-list': 'deckLists', 'planned-deck': 'plannedDecks', 'share-deck': 'deckShares', decide: 'moderation',
    discuss: 'discussion', 'set-mentions': 'discussion' })) {
    const f = route(operation, {}, { discovery: cohort(), [key]: {
      async [operation]() { return { accountId: 'acct_reader', data: {} }; },
    } });
    assert.equal((await f.open()).status, 200, operation);
    assert.equal(f.state.checks.length, 0);
  }
  const f = route('messages', {}, { discovery: cohort(), messages: { async messages() { throw new Error(); } } });
  assert.equal((await f.open()).status, 503);
  assert.equal((await f.open({ watchAccess: undefined })).status, 400);
  assert.equal(f.state.checks.length, 0);
});

test('rechecks fail closed on subject, target, cohort, account receipt or storage changes', async () => {
  let accountId = 'acct_reader', fail = false, calls = 0;
  const discovery = cohort();
  const f = route('messages', {}, { discovery, messages: { async messages() {
    calls++;
    if (fail) throw new Error('transient');
    return { accountId, data: { same: true } };
  } } });
  await f.open();
  const [check] = f.state.checks;
  f.state.subject = 'other';
  assert.equal(await check(), false);
  f.state.subject = 'reader';
  f.req.headers['x-account-target'] = 'acct_other';
  assert.equal(await check(), false);
  f.req.headers['x-account-target'] = 'acct_reader';
  discovery.allowsPair = () => false;
  assert.equal(await check(), false);
  assert.equal(calls, 2, 'first response includes a permission recheck');
  discovery.allowsPair = cohort().allowsPair;
  accountId = 'acct_other';
  assert.equal(await check(), false);
  accountId = 'acct_reader';
  fail = true;
  assert.equal(await check(), false);
});

test('anonymous planned deck comparisons tolerate order changes but preserve duplicate counts', async () => {
  let others = [{ commander: 'One' }, { commander: 'Two' }, { commander: 'One' }];
  const f = route('planned-decks', {}, { discovery: cohort(), plannedDecks: {
    async ['planned-decks']() { return { accountId: 'acct_reader', data: { others, unknown: 1 } }; },
  } });
  await f.open();
  const [check] = f.state.checks;
  others = [others[0], others[2], others[1]];
  assert.equal(await check(), true);
  others = others.slice(1);
  assert.equal(await check(), false);
});

test('an actual thread recheck observes an out-of-process withdrawal without storage writes or live watcher growth', async () => {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['reader', 'author']) accounts.push({ providerSubject, accountId: await accountHistory.ensureAccount(providerSubject) });
  const [reader, author] = accounts.map(entry => entry.accountId);
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  const service = createCommunitySocial(discovery);
  const { data: { post } } = await service.posts.publish('author', author, {
    createRequestId: 'public_item', audience: 'public', text: 'Read once',
  });
  const f = route('thread', { postId: post.postId, authorRef: service.friends.friendId(reader, author) }, service, reader);
  assert.equal((await f.open()).status, 200);
  const [check] = f.state.checks, count = f.state.watches;
  const [location, row] = [...store.values].find(([path]) => path.includes('personal-posts-v1'));
  store.update = store.write = () => assert.fail('A recheck attempted a write');
  assert.equal(await check(), true);
  store.values.set(location, { ...row, posts: { [post.postId]: false } });
  assert.equal(await check(), false);
  assert.equal(f.state.watches, count);
});

test('thread rechecks read only original contributors, including parent and reaction authors, and always verify the root', async () => {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [], ids = {};
  const names = ['reader', 'author', 'parent', 'child', 'reactor', 'later', ...Array.from({ length: 44 }, (_, i) => 'other' + i)];
  for (const providerSubject of names) {
    const accountId = await accountHistory.ensureAccount(providerSubject);
    ids[providerSubject] = accountId;
    accounts.push({ providerSubject, accountId });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  const service = createCommunitySocial(discovery);
  const { data: { post } } = await service.posts.publish('author', ids.author, {
    createRequestId: 'thread_source', audience: 'public', text: 'Discussion',
  });
  const source = name => ({ postId: post.postId, authorRef: service.friends.friendId(ids[name], ids.author) });
  const act = (name, action, fields) => service.discussion.discuss(name, ids[name],
    { ...source(name), action, requestId: 'reaction_' + name + '_' + action, ...fields });
  await act('parent', 'reply', { text: 'Parent' });
  const [{ replyId: parentId }] = (await service.discussion.thread('reader', ids.reader, source('reader'))).data.replies;
  await act('child', 'reply', { parentId, text: 'Child' });
  await act('reactor', 'like');
  const injected = route('thread', { ...source('reader'), contributors: [] }, service, ids.reader);
  assert.equal((await injected.open()).status, 400);
  assert.equal(injected.state.checks.length, 0);
  const reads = [], read = store.read.bind(store);
  store.read = key => { reads.push(key); return read(key); };
  const f = route('thread', source('reader'), service, ids.reader);
  const first = await f.open();
  assert.equal(first.status, 200);
  assert.equal(first.data.data.replies.length, 2);
  assert.equal(first.data.data.likes, 1);
  const contributors = () => reads.filter(path => path.includes('/personal-discussion-v1/')).length;
  assert.equal(contributors(), 53, 'initial 50 plus three contributors before first disclosure');
  const [check] = f.state.checks;
  reads.length = 0;
  assert.equal(await check(), true);
  assert.equal(contributors(), 3);
  assert.equal(reads.filter(path => path.includes('/personal-posts-v1/')).length, 1);
  // A remote newcomer waits for refresh; local thread notifications still
  // retire the original subscription through its existing thread guard.
  await act('later', 'reply', { text: 'New participant' });
  assert.equal(await check(), true);
  discovery.manifest.accounts.delete(ids.child);
  assert.equal(await check(), false);
  discovery.manifest.accounts.add(ids.child);
  assert.equal(await check(), true);
  await act('parent', 'remove', { replyId: parentId });
  assert.equal(await check(), false);
  const refreshed = await service.discussion.thread('reader', ids.reader, source('reader'));
  assert.deepEqual(refreshed.data.replies.map(row => row.text), ['New participant']);
  const updated = route('thread', source('reader'), service, ids.reader);
  await updated.open();
  await act('reactor', 'unlike');
  assert.equal(await updated.state.checks[0](), false);
});

test('a feed recheck validates displayed follows only and retires changed attribution', async () => {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['reader', 'visible', 'former']) {
    accounts.push({ providerSubject, accountId: await accountHistory.ensureAccount(providerSubject) });
  }
  const [reader, visible, former] = accounts.map(entry => entry.accountId);
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  const service = createCommunitySocial(discovery);
  for (const { providerSubject, accountId } of accounts.slice(1)) {
    const { data: { post } } = await service.posts.publish(providerSubject, accountId, {
      createRequestId: 'follow_post', audience: 'public', text: 'Public note',
    });
    await service.follows.follow('reader', reader, {
      action: 'follow', authorRef: service.friends.friendId(reader, accountId), postId: post.postId, requestId: 'follow_' + providerSubject,
    });
    if (accountId === former) await service.posts.remove(providerSubject, accountId, { postId: post.postId });
  }
  const feed = route('read', {}, service, reader);
  const result = await feed.open();
  assert.deepEqual(result.data.data.posts.map(post => post.following), [true]);
  const repository = service.follows.repository, current = repository.current.bind(repository);
  const lookedUp = [];
  repository.current = (...args) => { lookedUp.push(args[2].owner); return current(...args); };
  const [check] = feed.state.checks;
  assert.equal(await check(), true);
  assert.deepEqual(lookedUp, [visible]);
  await service.follows.follow('reader', reader, {
    action: 'unfollow', authorRef: service.friends.friendId(reader, visible), requestId: 'remove_follow',
  });
  assert.equal(await check(), false);
});

test('an empty feed keeps its original stream guards without recurring storage reads', async () => {
  const feed = route('read', {}, { discovery: cohort(), posts: { async read(subject, target, input, watch) {
    watch({}, [target]);
    return { accountId: target, data: { posts: [] } };
  } } });
  assert.equal((await feed.open()).status, 200);
  assert.equal(feed.state.watches, 1);
  assert.equal(feed.state.checks.length, 0);
});

test('12-post preview keeps its continuation hint, excludes older saves and rechecks only displayed authors', async () => {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [];
  for (let i = 0; i <= 34; i++) {
    const providerSubject = i ? 'author' + i : 'reader';
    accounts.push({ providerSubject, accountId: await accountHistory.ensureAccount(providerSubject) });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  let now = 100;
  const service = createCommunitySocial(discovery, () => ++now);
  const reader = accounts[0].accountId, open = body => route('read', body, service, reader);
  const preview = () => open({ limit: 12 });
  for (const body of [{ limit: 0 }, { limit: '12' }, { limit: 31 }, { limit: 12, hasMore: true }, { limit: 12, contributors: [] }]) {
    assert.equal((await open(body).open()).status, 400);
  }
  assert.deepEqual((await preview().open()).data.data, { posts: [], hasMore: false });
  const posts = [];
  for (const { providerSubject, accountId } of accounts.slice(1)) {
    const result = await service.posts.publish(providerSubject, accountId, {
      createRequestId: 'preview_post', text: providerSubject, audience: 'public',
    });
    posts.push(result.data.post);
    if (posts.length === 12) {
      const first = preview();
      assert.equal((await first.open()).data.data.hasMore, false);
      assert.equal(await first.state.checks[0](), true);
    }
  }
  const reads = [], read = store.read.bind(store);
  store.read = key => { reads.push(key); return read(key); };
  for (const [body, expectedReads, count] of [[{}, 141, 32], [{ limit: 12 }, 61, 12]]) {
    const feed = open(body), result = (await feed.open()).data.data;
    assert.equal(result.posts.length, count);
    assert.equal(result.hasMore, count === 12 ? true : undefined);
    reads.length = 0;
    assert.equal(await feed.state.checks[0](), true);
    assert.equal(reads.length, expectedReads);
    assert.equal(reads.filter(key => key.includes('/personal-posts-v1/')).length, count + 1);
  }
  for (const i of [1, 34]) {
    await service.posts.save('reader', reader, { action: 'save', requestId: 'preview_save' + i,
      postId: posts[i - 1].postId, authorRef: service.friends.friendId(reader, accounts[i].accountId) });
  }
  const full = (await open({}).open()).data.data;
  assert.equal(full.posts.length, 33);
  assert.equal(full.posts.at(-1).saved, true);
  const first = open({ limit: 32 }), initial = (await first.open()).data.data;
  assert.deepEqual(initial, { posts: full.posts.slice(0, 32), hasMore: true });
  const { postId, createdAt } = initial.posts.at(-1);
  const second = open({ limit: 32, before: { postId, createdAt } });
  const next = (await second.open()).data.data;
  assert.deepEqual(next.posts.map(row => row.postId), [posts[1].postId, posts[0].postId]);
  assert.equal(next.posts[1].saved, true);
  assert.equal(next.hasMore, false);
  reads.length = 0;
  assert.equal(await second.state.checks[0](), true);
  assert.equal(reads.filter(key => key.includes('/personal-posts-v1/')).length, 3);
  const limited = preview(), page = (await limited.open()).data.data;
  assert.deepEqual(page, { posts: full.posts.slice(0, 12), hasMore: true });
  assert.equal(page.posts[0].saved, true);
  const [check] = limited.state.checks;
  assert.equal(await check(), true);
  await service.posts.remove('author1', accounts[1].accountId, { postId: posts[0].postId });
  assert.equal(await second.state.checks[0](), false);
  assert.equal(await first.state.checks[0](), true);
  assert.equal(await check(), true);
  await service.posts.remove('author34', accounts[34].accountId, { postId: posts[33].postId });
  assert.equal(await check(), false);
});

test('preview guards off-page attribution while unrelated continuation changes wait for refresh', async () => {
  const store = new MemoryAccountHistoryStore(), accountHistory = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['reader', 'author', 'sharer']) {
    accounts.push({ providerSubject, accountId: await accountHistory.ensureAccount(providerSubject) });
  }
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory, manifest: { accounts, areas: ['fixture-salem'] } });
  let now = 100;
  const service = createCommunitySocial(discovery, () => ++now);
  const open = () => route('read', { limit: 12 }, service, accounts[0].accountId);
  const publish = async (actor, key, options = {}) => (await service.posts.publish(accounts[actor].providerSubject,
    accounts[actor].accountId, { createRequestId: 'preview_post_' + key, text: 'Post ' + key, audience: 'public', ...options })).data.post;
  const original = await publish(1, 'source');
  for (let i = 0; i < 12; i++) await publish(2, i);
  const before = open();
  assert.equal((await before.open()).data.data.hasMore, true);
  await service.posts.remove('author', accounts[1].accountId, { postId: original.postId });
  assert.equal((await open().open()).data.data.hasMore, false);
  assert.equal(await before.state.checks[0](), true);
  const source = await publish(1, 'new');
  for (let i = 12; i < 23; i++) await publish(2, i);
  await publish(2, 'share', { sharedPostId: source.postId });
  const shared = open(), page = (await shared.open()).data.data;
  assert.equal(page.posts[0].sharedFrom.postId, source.postId);
  assert.equal(page.posts.some(post => post.postId === source.postId), false);
  assert.equal(await shared.state.checks[0](), true);
  await service.posts.remove('author', accounts[1].accountId, { postId: source.postId });
  assert.equal(await shared.state.checks[0](), false);
});

test('a mention page without links never polls for new replies', async () => {
  for (const enabled of [true, false]) {
    const f = route('mentions', {}, { discovery: cohort(), discussion: {
      async mentions() { return { accountId: 'acct_reader', data: { enabled, revision: 1, mentions: [] } }; },
    } });
    assert.equal((await f.open()).status, 200);
    assert.equal(f.state.checks.length, 0);
  }
});

test('empty consent pages skip polling while a settings-only inbox rechecks the receive policy', async () => {
  for (const [operation, field] of [['message-requests', 'requests'], ['message-permissions', 'permissions']]) {
    const f = route(operation, {}, { discovery: cohort(), messages: {
      async [operation]() { return { accountId: 'acct_reader', data: { [field]: [] } }; },
    } });
    assert.equal((await f.open()).status, 200);
    assert.equal(f.state.checks.length, 0);
  }
  let receive = 'matches';
  const f = route('inbox', { settingsOnly: true }, { discovery: cohort(), messages: {
    async inbox(subject, target, body, watch, options) {
      assert.deepEqual(body, { settingsOnly: true });
      if (options.captureContributors) options.captureContributors([]);
      else assert.deepEqual(options.contributors, []);
      return { accountId: target, data: { conversations: [], receive, revision: 1 } };
    },
  } });
  assert.equal((await f.open()).status, 200);
  assert.equal(await f.state.checks[0](), true);
  receive = 'off';
  assert.equal(await f.state.checks[0](), false);
});

test('relationship snapshots only recheck displayed peers and never poll empty pages', async () => {
  for (const [operation, key, collection] of [['list', 'friends', 'friendships'], ['following', 'follows', 'following']]) {
    const actors = [], rows = [];
    const f = route(operation, {}, { discovery: cohort(), [key]: {
      async [operation](subject, target, input, watch, options) {
        assert.deepEqual(input, {});
        if (options.captureContributors) options.captureContributors(actors);
        else {
          assert.ok(Object.isFrozen(options.contributors));
          assert.deepEqual(options.contributors, ['acct_peer']);
        }
        return { accountId: target, data: { [collection]: [...rows] } };
      },
    } });
    assert.equal((await f.open()).status, 200);
    assert.equal(f.state.checks.length, 0);
    actors.push('acct_peer');
    rows.push({ alias: 'Local peer' });
    assert.equal((await f.open()).status, 200);
    actors.push('acct_later');
    assert.equal(await f.state.checks[0](), true);
    rows.length = 0;
    assert.equal(await f.state.checks[0](), false);
  }
});

test('matching library rechecks compare server witnesses even with zero private lists', async () => {
  let stamp = 'a'.repeat(64);
  const f = route('deck-versions', {}, { discovery: cohort(), deckLists: {
    async ['deck-versions'](subject, target, input, watch, options) {
      assert.deepEqual(input, {});
      if (stamp) options.captureWitness(stamp);
      return { accountId: target, data: { versions: [] } };
    },
  } });
  const result = await f.open();
  assert.deepEqual(result.data.data, { versions: [] });
  assert.equal(f.state.checks.length, 1);
  assert.equal(await f.state.checks[0](), true);
  stamp = 'b'.repeat(64);
  assert.equal(await f.state.checks[0](), false);
  stamp = null;
  assert.equal(await f.state.checks[0](), false);
  assert.equal((await f.open()).status, 409);
  assert.equal(f.state.checks.length, 1);
});
