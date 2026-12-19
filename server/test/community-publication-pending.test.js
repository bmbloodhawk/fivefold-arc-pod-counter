import assert from 'node:assert/strict';
import test from 'node:test';
import { AccountHistory, MemoryAccountHistoryStore, accountHistoryStoreForEnvironment } from '../src/account-history.js';
import { Competitions, competitionStoreForEnvironment } from '../src/competitions.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createNearbyPodDiscovery } from '../src/community-nearby-pod-service.js';
import { createPublicIntroductionService } from '../src/public-introduction-service.js';
import { introductionPath } from '../src/public-introductions.js';
import { nearbyProfilePath } from '../src/community-nearby-profiles.js';
import { podListingPath } from '../src/community-nearby-pod-listings.js';

const areaId = 'fixture-salem', preferences = { deckExpectations: [], availability: [] };
async function fixture(kind) {
  const memory = new MemoryAccountHistoryStore(), store = accountHistoryStoreForEnvironment(memory, 'staging');
  const history = new AccountHistory({ store });
  const owner = await history.ensureAccount('owner'), viewer = await history.ensureAccount('viewer');
  const accounts = [{ providerSubject: 'owner', accountId: owner }, { providerSubject: 'viewer', accountId: viewer }];
  const common = { appEnv: 'staging', cohortOnly: true, accountHistory: history };
  const fields = { displayName: 'Alias', introduction: 'Original' };
  const blocks = new MeetupInvitationBlocks(store);
  const result = { owner, viewer, blocks, history, store };
  if (kind === 'introduction') {
    const service = createPublicIntroductionService({ ...common, manifest: { accounts } });
    const save = (published, expectedRevision, introduction = fields.introduction) =>
      service.save('owner', owner, { ...fields, introduction, locationLabel: '', published, expectedRevision });
    const { data: { profile: { introductionId } } } = await save(true, 0);
    const read = () => service.open('viewer', viewer, { introductionId });
    const block = () => service.block('viewer', viewer, { introductionId, publicationRevision: 1 });
    return { ...result, path: introductionPath(introductionId), count: 3, read, save, block };
  }
  let service, podId;
  if (kind === 'pod') {
    result.store = competitionStoreForEnvironment(memory, 'staging');
    const registry = new PodGroupRegistry({ store: result.store });
    result.registry = registry;
    const competitions = new Competitions({ store: result.store, podContentEraser: registry, podOwnershipEnabled: true });
    podId = (await competitions.createPod(owner, { name: 'Private', displayName: 'Host' })).id;
    result.podId = podId;
    service = createNearbyPodDiscovery({ ...common, competitions, registry, podPrivacyReady: true, manifest: { accounts, pods: [podId], areas: [areaId] } });
  } else service = createNearbyDiscovery({ ...common, manifest: { accounts, areas: [areaId] } });
  const save = (discoverable, expectedRevision, introduction = fields.introduction) => service.save('owner', owner, {
    ...fields, introduction, ...preferences, areaId, acceptChallenges: true, discoverable, expectedRevision, ...(podId ? { podId } : {}),
  });
  await save(true, 0);
  const read = () => service.browse('viewer', viewer, { areaId, preferences }, 5);
  return { ...result, path: podId ? podListingPath(podId) : nearbyProfilePath(owner), count: 2, read, save };
}

test('a withdrawn introduction cannot authorize a new block from an old snapshot', async () => {
  const { store, path, block, save, blocks, viewer, owner } = await fixture('introduction');
  const read = store.read.bind(store), held = Promise.withResolvers(), release = Promise.withResolvers();
  let observations = 0;
  store.read = async key => {
    const value = await read(key);
    if (key === path && ++observations === 2) { held.resolve(); await release.promise; }
    return value;
  };
  const pending = block();
  await Promise.race([held.promise, pending.then(() => assert.fail('Missed block confirmation'))]);
  try { await save(false, 1); } finally { release.resolve(); }
  await assert.rejects(pending, { code: 'INTRODUCTION_UNAVAILABLE' });
  assert.equal(await blocks.between(viewer, owner), false);
});

for (const kind of ['player', 'pod', 'introduction']) {
  for (const change of ['withdraw', 'edit', 'owner block', 'viewer block', 'unchanged', ...(kind === 'pod' ? ['close Pod', 'close author'] : [])]) {
    test(`${kind} after the final point snapshot respects ${change}`, async () => {
      const { store, path, count, owner, viewer, blocks, save, read, registry, podId } = await fixture(kind);
      const original = store.read.bind(store), held = Promise.withResolvers(), release = Promise.withResolvers();
      let n = 0;
      store.read = async key => {
        const value = await original(key);
        if (key === path && ++n === count) { held.resolve(); await release.promise; }
        return value;
      };
      const opening = read();
      await Promise.race([held.promise, opening.then(() => assert.fail('Missed the final point read'))]);
      try {
        if (change === 'close Pod') await registry.closePod(podId);
        else if (change === 'close author') await registry.closeAuthor(owner);
        else if (change === 'owner block') await blocks.block(owner, viewer, 'Viewer');
        else if (change === 'viewer block') await blocks.block(viewer, owner, 'Owner');
        else await save(change !== 'withdraw', 1, change === 'edit' ? 'Updated' : 'Original');
      } finally { release.resolve(); }
      if (change === 'unchanged') assert.match(JSON.stringify((await opening).data), /Original/);
      else if (kind === 'introduction') await assert.rejects(opening, { code: 'INTRODUCTION_UNAVAILABLE' });
      else assert.deepEqual((await opening).data, { [kind === 'pod' ? 'pods' : 'players']: [], hasMore: false });
      if (change === 'edit') assert.match(JSON.stringify((await read()).data), /Updated/);
    });
  }
}
