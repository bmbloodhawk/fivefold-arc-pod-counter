import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createCommunitySocial } from '../src/community-social-http.js';
import { digest } from '../src/competition-values.js';
import { friendId } from '../src/community-friendship-store.js';
import { CommunityPersonalSaves } from '../src/community-personal-saves.js';

async function fixture() {
  const store = new MemoryAccountHistoryStore(), history = new AccountHistory({ store });
  const accounts = [];
  for (const providerSubject of ['alice', 'bob']) {
    accounts.push({ providerSubject, accountId: await history.ensureAccount(providerSubject) });
  }
  const [alice, bob] = accounts.map(row => row.accountId);
  const discovery = createNearbyDiscovery({ appEnv: 'test', accountHistory: history, manifest: { accounts, areas: ['fixture-salem'] } });
  let tick = 10;
  const { posts, saves } = createCommunitySocial(discovery, () => ++tick);
  const read = async () => (await posts.read('bob', bob, {})).data.posts;
  const publish = async (i, own = false) => (await posts.publish(own ? 'bob' : 'alice', own ? bob : alice,
    { text: 'Body ' + i, createRequestId: 'publish_' + i, audience: own ? 'only-me' : 'public' })).data.post;
  const save = async ({ postId, authorRef }, requestId, action = 'save') =>
    (await posts.save('bob', bob, { postId, authorRef, requestId, action })).data;
  return { alice, bob, store, read, publish, save, posts, saves, blocks: discovery.blocks };
}
const conflict = { code: 'COMMUNITY_SOCIAL_CONFLICT' };

test('32 older saves remain available outside the newest page, and deletion releases capacity', async () => {
  const f = await fixture();
  for (let i = 0; i < 32; i++) await f.publish(i);
  const rows = await f.read();
  for (const [i, row] of rows.entries()) await f.save(row, 'save_old_' + i);
  for (let i = 0; i < 32; i++) await f.publish(i, true);
  const combined = await f.read();
  assert.equal(combined.length, 64);
  assert.ok(combined.slice(0, 32).every(row => row.mine && row.audience === 'only-me' && !row.saved));
  assert.deepEqual(combined.slice(32), rows.map(row => ({ ...row, saved: true })));
  await assert.rejects(f.save(combined[0], 'save_private'), { code: 'COMMUNITY_SOCIAL_LIMIT' });
  await f.posts.remove('alice', f.alice, { postId: rows[0].postId });
  await assert.rejects(f.save(rows[0], 'retry_deleted'), conflict);
  assert.deepEqual(await f.save(combined[0], 'save_private'), { saved: true });
  const current = await f.read();
  assert.equal(current.length, 63);
  assert.equal(current[0].saved, true);
  const exported = await f.saves.export(f.bob);
  assert.equal(exported.length, 32);
  assert.ok(!exported.some(row => row.postId === rows[0].postId));
  const storage = JSON.stringify([...f.store.values].filter(([path]) => path.includes('personal-saves')));
  assert.ok(!storage.includes('Body ') && !storage.includes('save_private'));
});

test('either block invalidates saves across unblock, then fresh saves and removals tolerate immediate retries', async () => {
  const f = await fixture();
  await f.publish(1);
  const [row] = await f.read();
  for (const [blocker, blocked] of [[f.alice, f.bob], [f.bob, f.alice]]) {
    const request = 'save_for_' + blocker;
    await f.save(row, request);
    await f.save(row, request);
    assert.equal((await f.read())[0].saved, true);
    await f.blocks.block(blocker, blocked, 'Player');
    assert.deepEqual(await f.read(), []);
    assert.deepEqual(await f.saves.export(f.bob), []);
    await assert.rejects(f.save(row, request), conflict);
    const [{ id }] = await f.blocks.list(blocker);
    await f.blocks.unblock(blocker, id);
    assert.equal((await f.read())[0].saved, undefined);
    await assert.rejects(f.save(row, request), conflict);
  }
  await f.save(row, 'save_fresh');
  await f.save(row, 'remove_fresh', 'unsave');
  await f.save(row, 'remove_fresh', 'unsave');
  await assert.rejects(f.save(row, 'save_fresh'), conflict);
  assert.equal((await f.read())[0].saved, undefined);
  await f.saves.erase(f.bob);
  assert.equal(await f.saves.pending(f.bob), false);
  await assert.rejects(f.save(row, 'save_erased'), conflict);
});

test('a save racing either account erasure cannot restore a reference after registration', async () => {
  for (const subject of ['alice', 'bob']) {
    const f = await fixture();
    await f.publish(1);
    const [row] = await f.read();
    const update = f.store.update.bind(f.store);
    let writes = 0;
    f.store.update = async (path, change, options) => {
      if (path.includes('/personal-saves-v1/') && ++writes === 3) await f.saves.erase(f[subject]);
      return update(path, change, options);
    };
    await assert.rejects(f.save(row, 'save_racing'), conflict);
    assert.equal(await f.saves.pending(f[subject]), false);
    const stored = JSON.stringify([...f.store.values].filter(([path]) => path.includes('personal-saves')));
    assert.ok(!stored.includes(row.postId));
  }
});

test('saved marks reuse guarded proofs per owner, bound concurrency and drain errors before decorating', async () => {
  const viewer = 'acct_viewer', saved = {}, guards = [];
  const posts = Array.from({ length: 32 }, (_, i) => {
    const owner = 'acct_owner' + (i % 8), postId = 'personal_post_' + digest(i.toString());
    saved[postId] = { owner, proof: digest([viewer, owner, postId, 'public', 0, 0, 0]) };
    return { postId, authorRef: friendId(viewer, owner), audience: 'public' };
  });
  const store = new MemoryAccountHistoryStore();
  store.read = async () => ({ state: 'active', generation: 1, saved });
  const saves = new CommunityPersonalSaves(store);
  let active = 0, peak = 0, calls = 0, fail = false;
  saves.pairs.blocks.matchingVersion = async a => {
    calls++;
    if (fail && a === viewer) throw new Error('proof read failed');
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return 0;
  };
  const decorate = rows => saves.decorate(viewer, rows, finish => guards.push(finish));
  try {
    const page = structuredClone(posts);
    await decorate(page);
    assert.equal(peak, 12);
    assert.equal(calls, 16);
    assert.equal(guards.length, 1 + 32 + 8);
    assert.deepEqual(page, posts.map(post => ({ ...post, saved: true })));
    fail = true;
    calls = 0;
    await assert.rejects(decorate(posts), /proof read failed/);
    assert.equal(active, 0);
    assert.equal(calls, 12);
    assert.ok(posts.every(post => !Object.hasOwn(post, 'saved')));
  } finally { guards.forEach(finish => finish()); }
});
