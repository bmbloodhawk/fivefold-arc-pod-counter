import assert from 'node:assert/strict';
import test from 'node:test';

test('public Game story contract rejects source IDs and preserves literal tie/zero facts', async () => {
  const { captureGameStory, gameStoryFactLabel } = await import('./pod-game-story.mjs');
  const value = { kind: 'game-story', attachment: { kind: 'saved-game', schemaVersion: 1, facts: { result: 'tied', durationMs: 0, commanderName: '<literal>' } } };
  assert.deepEqual(captureGameStory(value), value); assert.equal(gameStoryFactLabel('result', 'tied')[1], 'Draw'); assert.match(gameStoryFactLabel('durationMs', 0)[1], /0/);
  for (const bad of [{ ...value, selection: { gameId: 'game_private' } }, { ...value, attachment: { ...value.attachment, facts: { opponentName: 'PRIVATE' } } },
    { ...value, attachment: null }, { ...value, attachment: { ...value.attachment, facts: {} } }]) assert.throws(() => captureGameStory(bad));
});

test('Game story selection captures only a game ID and canonical unchecked/selected field names', async () => {
  const { captureGameStorySelection } = await import('./pod-game-story.mjs');
  assert.deepEqual(captureGameStorySelection({ gameId: 'game_owned', fields: [] }), { gameId: 'game_owned', fields: [] });
  assert.deepEqual(captureGameStorySelection({ gameId: 'game_owned', fields: ['durationMs', 'result'] }).fields, ['result', 'durationMs']);
  assert.throws(() => captureGameStorySelection({ gameId: 'game_owned', fields: [], facts: {} }));
});

test('v2 source pages validate independent physical cursors and accept empty advancing pages', async () => {
  const { validateGameStorySources } = await import('./pod-game-story.mjs'), { createHash } = await import('node:crypto');
  const targetAccountId = 'acct_A', podId = 'pod_owned', accountKey = createHash('sha256').update(targetAccountId).digest('hex');
  const cursor = positions => 'gs2.' + Buffer.from(JSON.stringify({ accountKey, ...positions })).toString('base64url');
  const first = cursor({ native: { value: 1000, key: 'z', inclusive: false }, recovered: { value: 900, key: 'y', inclusive: true } });
  const second = cursor({ native: { value: 950, key: 'x', inclusive: false }, recovered: { value: 900, key: 'y', inclusive: true } });
  const page = { targetAccountId, data: { schemaVersion: 2, podId, items: [], nextCursor: second } }; let checks = 0;
  assert.deepEqual(await validateGameStorySources(page, { targetAccountId, podId, cursor: first }, () => { checks++; }), page); assert.ok(checks >= 3);
  await assert.rejects(validateGameStorySources({ ...page, data: { ...page.data, nextCursor: first } }, { targetAccountId, podId, cursor: first }, () => {}));
  await assert.rejects(validateGameStorySources(page, { targetAccountId: 'acct_B', podId, cursor: first }, () => {}));
  const bad = { ...page, data: { ...page.data, items: [{ gameId: 'game_owned', completedAt: 1001, facts: { tableSize: 4 }, position: { branch: 'native', value: 1001, key: 'a' } }] } };
  await assert.rejects(validateGameStorySources(bad, { targetAccountId, podId, cursor: first }, () => {}));
});

test('typed My moment public and export cards reject source selection and retain complete safe snapshots', async () => {
  const { captureGameStory, capturePodStoryExportEntries } = await import('./pod-game-story.mjs');
  const card = { schemaVersion: 1, id: 'commander-magnet', category: 'Commander Magnet', title: 'Marked by Legends', variant: 1,
    line: 'One commander kept finding you.', fact: '12 commander damage from one commander', art: 'commander-magnet' };
  const story = { kind: 'personal-moment', attachment: card }; assert.deepEqual(captureGameStory(story), story);
  assert.throws(() => captureGameStory({ ...story, selection: { gameId: 'game_private' } }));
  const legacy = capturePodStoryExportEntries([{ kind: 'post', content: { text: 'Caption' }, personalMomentStory: story }]); assert.deepEqual(legacy[0].personalMomentStory, story);
  assert.throws(() => capturePodStoryExportEntries([{ kind: 'post', story, personalMomentStory: story }]));
});
