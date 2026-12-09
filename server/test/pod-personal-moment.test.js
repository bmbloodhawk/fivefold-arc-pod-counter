import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore } from '../src/account-history.js';
import { PodGameStorySources } from '../src/pod-game-story.js';
import { PodGroupStore } from '../src/pod-group-store.js';

const card = { schemaVersion: 1, id: 'commander-magnet', category: 'Commander Magnet', title: 'Marked by Legends', variant: 1,
  line: 'One commander kept finding you.', fact: '12 commander damage from one commander', art: 'commander-magnet' };
async function fixture() {
  const store = new MemoryAccountHistoryStore(); store.page = async () => ({ items: [], nextCursor: null }); let serial = 0;
  const history = new AccountHistory({ store, createId: () => 'moment-' + ++serial }), account = await history.ensureAccount('alice');
  const game = { gameId: 'game_owned', completionVerified: true, completedAt: 1000, tableSize: 4, accoladeId: card.id, personalMoment: card };
  await store.write(`account-history/verified-progress/${account}.json`, { games: { owned: game, old: { ...game, gameId: 'game_old', personalMoment: undefined } } });
  return { store, history, account, sources: new PodGameStorySources({ accountHistory: history }), scope: { podId: 'pod_moment', ownerId: account, kind: 'post', createRequestId: 'moment_first' } };
}
test('bounded My moment sources expose only immutable preserved owned cards and never reconstruct old saves', async () => {
  const f = await fixture(), page = await f.sources.listMoments('alice', f.account, { limit: 20 });
  assert.equal(page.data.schemaVersion, 2); assert.deepEqual(page.data.items.map(item => item.gameId), ['game_owned']); assert.deepEqual(page.data.items[0].moment, card);
  assert.deepEqual(await f.sources.resolveMoment('alice', f.account, { gameId: 'game_owned' }), card);
  for (const gameId of ['game_old', 'game_foreign']) await assert.rejects(f.sources.resolveMoment('alice', f.account, { gameId }), { status: 404 });
  await f.history.deleteAccount('alice'); await f.history.ensureAccount('alice'); await assert.rejects(f.sources.listMoments('alice', f.account), { code: 'ACCOUNT_TARGET_CHANGED' });
});
test('canonical My moment narrative skips source resolution; attached first snapshot is frozen across exact retry, edit and source deletion', async () => {
  const f = await fixture(), point = new PodGroupStore({ store: f.store, now: () => 1000 });
  const narrative = await point.stageStory(f.scope, { text: 'My fresh caption' }, { kind: 'personal-moment' }, () => assert.fail('Narrative resolved a game'));
  assert.deepEqual(narrative.story, { kind: 'personal-moment' });
  const scope = { ...f.scope, createRequestId: 'moment_card' }, intent = { kind: 'personal-moment', selection: { gameId: 'game_owned' } }; let calls = 0;
  const first = await point.stageStory(scope, { text: 'Fresh card caption' }, intent, selected => { calls++; return f.sources.resolveMoment('alice', f.account, selected); });
  assert.deepEqual(first.story, { kind: 'personal-moment', attachment: card }); assert.doesNotMatch(JSON.stringify(first), /game_owned|selection/);
  await f.history.removeGame(f.account, 'game_owned');
  assert.deepEqual(await point.stageStory(scope, { text: 'Fresh card caption' }, intent, () => assert.fail('Frozen copy reread')), first); assert.equal(calls, 1);
  await assert.rejects(point.stageStory(scope, { text: 'Fresh card caption' }, { kind: 'personal-moment' }, () => card), { code: 'GROUP_CONTENT_CONFLICT' });
  await point.publish(scope, 1); const edited = await point.revise(scope, { requestId: 'edit_caption', expectedRevision: 1, content: { text: 'Edited caption' } }); assert.deepEqual(edited.story, first.story);
  await point.erase(scope); assert.equal(await point.readPublished(scope), null); assert.doesNotMatch(JSON.stringify([...f.store.values]), /Fresh card caption|Edited caption|Marked by Legends/);
});
