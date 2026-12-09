import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { createHash } from 'node:crypto';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';

const progress = account => `account-history/verified-progress/${account}.json`;
async function fixture() {
  const store = new MemoryAccountHistoryStore(); let serial = 0;
  const history = new AccountHistory({ store, createId: () => 'story-' + ++serial }), a = await history.ensureAccount('alice'), b = await history.ensureAccount('bob');
  const game = { gameId: 'game_owned', completionVerified: true, completedAt: 1000, commanderName: 'Own Commander', gameFormat: 'commander', tableSize: 4, won: false, tied: true, place: 1,
    achievementFacts: { durationMs: 0, PRIVATE_OPPONENT: 'PRIVATE' }, deckId: 'PRIVATE_DECK', sourceGameId: 'PRIVATE_ROOM', outcomeDescription: 'PRIVATE_ACTIONS' };
  await store.update(progress(a), () => ({ games: { owned: game } })); await store.update(progress(b), () => ({ games: { foreign: { ...game, gameId: 'game_foreign' } } }));
  const { PodGameStorySources } = await import('../src/pod-game-story.js');
  return { store, history, a, b, game, sources: new PodGameStorySources({ accountHistory: history }) };
}

test('game story sources are owned verified safe facts with accurate ties and recorded zero duration', async () => {
  const f = await fixture(), before = structuredClone(f.store.values); f.history.ensureAccount = f.history.summary = () => assert.fail('Source allocated or computed profile');
  const page = await f.sources.list('alice', f.a, {}); assert.equal(page.targetAccountId, f.a); assert.equal(page.data.items.length, 1);
  assert.deepEqual(page.data.items[0].facts, { commanderName: 'Own Commander', gameFormat: 'commander', tableSize: 4, result: 'tied', place: 1, durationMs: 0 });
  const selected = await f.sources.resolve('alice', f.a, { gameId: 'game_owned', fields: ['durationMs', 'result'] });
  assert.deepEqual(selected, { kind: 'saved-game', schemaVersion: 1, facts: { result: 'tied', durationMs: 0 } });
  assert.doesNotMatch(JSON.stringify(page), /PRIVATE|achievementFacts|sourceGameId|deckId/); assert.deepEqual(f.store.values, before);
  await assert.rejects(f.sources.resolve('alice', f.a, { gameId: 'game_foreign', fields: [] }), { status: 404 });
  await assert.rejects(f.sources.list('alice', f.b), { code: 'ACCOUNT_TARGET_CHANGED' });
});

test('game story sources honor actual removal fences, unverified rows and current account closure', async () => {
  const f = await fixture();
  await f.store.update(progress(f.a), current => ({ ...current, games: { owned: f.game, unverified: { ...f.game, gameId: 'game_unverified', completionVerified: false } }, removed: { owned: true } }));
  assert.deepEqual((await f.sources.list('alice', f.a)).data.items, []);
  await assert.rejects(f.sources.resolve('alice', f.a, { gameId: 'game_owned', fields: [] }), { status: 404 });
  await f.history.deleteAccount('alice'); await f.history.ensureAccount('alice');
  await assert.rejects(f.sources.list('alice', f.a), { code: 'ACCOUNT_TARGET_CHANGED' });
});

test('game story picker is bounded and source selections cannot supply facts or another account', async () => {
  const f = await fixture();
  await f.store.update(progress(f.a), () => ({ games: Object.fromEntries(Array.from({ length: 22 }, (_, n) => [String(n), { ...f.game, gameId: 'game_' + String(n).padStart(2, '0'), completedAt: 1000 + n }])) }));
  const first = await f.sources.list('alice', f.a, { limit: 20 }), second = await f.sources.list('alice', f.a, { cursor: first.data.nextCursor, limit: 20 });
  assert.equal(first.data.items.length, 20); assert.equal(second.data.items.length, 2); assert.equal(second.data.nextCursor, null);
  for (const selection of [{ gameId: 'game_00', fields: ['PRIVATE'] }, { gameId: 'game_00', fields: ['result', 'result'] }, { gameId: 'game_00', fields: [], facts: {} }]) await assert.rejects(f.sources.resolve('alice', f.a, selection), { status: 400 });
});

test('first canonical story stage freezes the copy and exact retries never reread a deleted original', async () => {
  const f = await fixture(), { PodGroupStore } = await import('../src/pod-group-store.js'); f.store.page = async () => ({ items: [], nextCursor: null });
  const point = new PodGroupStore({ store: f.store, now: () => 1000 }), scope = { podId: 'pod_story', ownerId: f.a, kind: 'post', createRequestId: 'story_create_01' }, selection = { gameId: 'game_owned', fields: ['result', 'durationMs'] };
  let reads = 0; const resolve = captured => { reads++; return f.sources.resolve('alice', f.a, captured); };
  const staged = await point.stageStory(scope, { text: 'My fresh commentary' }, selection, resolve); assert.equal(reads, 1);
  await f.store.update(progress(f.a), () => ({ games: {} }));
  assert.deepEqual(await point.stageStory(scope, { text: 'My fresh commentary' }, selection, resolve), staged); assert.equal(reads, 1);
  await point.publish(scope, 1); assert.deepEqual(await point.stageStory(scope, { text: 'My fresh commentary' }, selection, resolve), staged); assert.equal(reads, 1);
  await assert.rejects(point.stageStory(scope, { text: 'My fresh commentary' }, { ...selection, gameId: 'game_changed' }, resolve), { code: 'GROUP_CONTENT_CONFLICT' }); assert.equal(reads, 1);
  assert.doesNotMatch(JSON.stringify(staged), /game_owned|selection|PRIVATE/);
  const edited = await point.revise(scope, { expectedRevision: 1, requestId: 'story_edit_01', content: { text: 'Revised commentary' } }); assert.deepEqual(edited.story, staged.story);
  await point.erase(scope); assert.equal(await point.readPublished(scope), null);
  const bodies = [...f.store.values].filter(([path]) => path.includes('/bodies/')); assert.ok(bodies.every(([, value]) => JSON.stringify(value) === JSON.stringify({ schemaVersion: 1, state: 'erased' })));
});

test('racing first story stages adopt the durable winner and source erase defeats held resolution', async () => {
  const f = await fixture(), { PodGroupStore } = await import('../src/pod-group-store.js'); f.store.page = async () => ({ items: [], nextCursor: null });
  const point = new PodGroupStore({ store: f.store, now: () => 1000 }), scope = { podId: 'pod_story', ownerId: f.a, kind: 'post', createRequestId: 'story_race_01' }, selection = { gameId: 'game_owned', fields: ['durationMs'] };
  let release, entered; const gate = new Promise(done => { release = done; }), ready = new Promise(done => { entered = done; });
  const first = point.stageStory(scope, { text: 'Same story' }, selection, async () => { entered(); await gate; return { kind: 'saved-game', schemaVersion: 1, facts: { durationMs: 0 } }; }); await ready;
  const winner = await point.stageStory(scope, { text: 'Same story' }, selection, async () => ({ kind: 'saved-game', schemaVersion: 1, facts: { durationMs: 42 } })); release(); assert.deepEqual(await first, winner);
  const other = { ...scope, createRequestId: 'story_erased_01' }; let releaseOther, enteredOther;
  const held = new Promise(done => { releaseOther = done; }), started = new Promise(done => { enteredOther = done; });
  const pending = point.stageStory(other, { text: 'Never publish' }, selection, async () => { enteredOther(); await held; return { kind: 'saved-game', schemaVersion: 1, facts: { durationMs: 9 } }; });
  const denied = assert.rejects(pending, { code: 'GROUP_CONTENT_ERASED' }); await started; await point.erase(other); releaseOther(); await denied;
});

test('native narrative-only story normalizes Firebase empty-array omission and replays without its source', async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only';
  const { PodGroupStore } = await import('../src/pod-group-store.js'), point = new PodGroupStore({ store, now: () => 1000 });
  const scope = { podId: 'pod_native_story', ownerId: 'acct_A', kind: 'post', createRequestId: 'narrative_story_01' };
  const saved = await point.stageStory(scope, { text: 'My own account of the game' }, { gameId: 'game_owned', fields: [] }, async () => ({ kind: 'saved-game', schemaVersion: 1, facts: {} }));
  assert.deepEqual(saved.story, { kind: 'game-story' });
  const retry = new PodGroupStore({ store, now: () => 9000 });
  assert.deepEqual(await retry.stageStory(scope, { text: 'My own account of the game' }, { gameId: 'game_owned', fields: [] }, () => assert.fail('Retry re-resolved source')), saved);
  await retry.publish(scope, 1); assert.deepEqual((await retry.readPublished(scope)).story, { kind: 'game-story' });
  await retry.erase(scope);
});

test('native lost first-story body ACK recovers its frozen facts without another source resolution', async t => {
  const database = await startCompetitionRestFixture(); t.after(() => database.close()); let lost = false;
  const writer = fetchImpl => { const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl }); store.accessToken = async () => 'local-fixture-only'; return store; };
  const store = writer(async (url, options) => { const response = await fetch(url, options);
    if (!lost && options?.method === 'PUT' && new URL(url).pathname.includes('/bodies/')) { lost = true; await response.arrayBuffer(); throw new Error('UNKNOWN'); } return response; });
  const { PodGroupStore } = await import('../src/pod-group-store.js'), scope = { podId: 'pod_native_story', ownerId: 'acct_A', kind: 'post', createRequestId: 'lost_story_ack' };
  const selection = { gameId: 'game_owned', fields: ['durationMs'] }; let resolutions = 0;
  await assert.rejects(new PodGroupStore({ store, now: () => 1000 }).stageStory(scope, { text: 'Frozen copy' }, selection,
    async () => { resolutions++; return { kind: 'saved-game', schemaVersion: 1, facts: { durationMs: 0 } }; }), { code: 'GROUP_CONTENT_STORAGE' });
  const saved = await new PodGroupStore({ store: writer(fetch), now: () => 9000 }).stageStory(scope, { text: 'Frozen copy' }, selection, () => assert.fail('Deleted source reread'));
  assert.equal(resolutions, 1); assert.equal(saved.createdAt, 1000); assert.equal(saved.story.attachment.facts.durationMs, 0);
});
