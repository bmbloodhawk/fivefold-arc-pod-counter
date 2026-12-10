import assert from 'node:assert/strict';
import test from 'node:test';
import { PublicIntroductions, introductionPath, introductionIdFor } from '../src/public-introductions.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PrivateFollows, privateFollowReferences, privateFollowRoot } from '../src/private-follows.js';
import { createHash } from 'node:crypto';
import { AccountHistory } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';
import { createAccountDeletionWithCleanup } from '../src/account-cleanup-participants.js';

async function fixture(t, options = {}) {
  const database = await startCompetitionRestFixture(options); t.after(() => database.close());
  const connect = (fetchImpl = fetch) => {
    const store = new FirebasePlaytestLedger({ databaseUrl: database.url, clientEmail: 'fixture', privateKey: 'fixture', fetchImpl });
    store.accessToken = async () => 'local-fixture-only'; return store;
  };
  return { database, connect };
}
const profile = { published: true, displayName: 'Fictional Rowan', introduction: 'Precons welcome.', locationLabel: 'Fixture North' };

test('native introduction lifetime survives ordinary edits and changes only on a new publication, without changing the public DTO', async t => {
  const f = await fixture(t), store = f.connect(), points = new PublicIntroductions({ store }), owner = 'acct_lifetime';
  const first = await points.save(owner, { expectedRevision: 0, ...profile });
  assert.deepEqual(Object.keys(first).sort(), ['displayName', 'introduction', 'introductionId', 'locationLabel', 'published', 'revision']);
  const id = introductionIdFor(owner);
  assert.equal((await store.read(introductionPath(id))).publicationLifetime, 1);
  await points.save(owner, { expectedRevision: 1, ...profile, introduction: 'An ordinary edit.' });
  assert.equal((await points.read(id)).publicationLifetime, 1);
  await points.save(owner, { expectedRevision: 2, ...profile, published: false });
  await points.save(owner, { expectedRevision: 3, ...profile });
  assert.equal((await points.read(id)).publicationLifetime, 4);
  await points.save(owner, { expectedRevision: 3, ...profile });
  assert.equal((await points.read(id)).publicationLifetime, 4, 'An exact lost-save retry cannot start another lifetime.');
});

test('a legacy published introduction retains its normalized lifetime on the first compatible edit', async t => {
  const f = await fixture(t), store = f.connect(), points = new PublicIntroductions({ store }), owner = 'acct_legacy';
  const id = introductionIdFor(owner);
  await store.update(introductionPath(id), () => ({ schemaVersion: 1, state: 'active', revision: 5, ownerId: owner, ...profile }));
  assert.equal((await points.read(id)).publicationLifetime, 5);
  await points.save(owner, { expectedRevision: 5, ...profile, introduction: 'Compatible edit.' });
  assert.equal((await points.read(id)).publicationLifetime, 5);
});

test('native pair CAS retains exact Follow and Unfollow receipts without letting an old retry restore a later state', async t => {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.connect() });
  const pair = { followerId: 'acct_follower', publisherId: 'acct_publisher', introductionId: introductionIdFor('acct_publisher') };
  const follow = { operation: 'follow', requestId: 'follow_attempt_1', expectedRevision: 0, publicationRevision: 1 };
  const first = await registry.changePrivateFollow(pair, follow, 1);
  assert.equal(first.revision, 1); assert.equal(first.following, true);
  assert.equal((await registry.changePrivateFollow(pair, follow, 1)).revision, 1);
  const remove = { operation: 'unfollow', requestId: 'unfollow_attempt_1', expectedRevision: 1 };
  assert.equal((await registry.changePrivateFollow(pair, remove, 1)).revision, 2);
  const retry = await registry.changePrivateFollow(pair, follow, 1);
  assert.equal(retry.revision, 2); assert.equal(retry.following, false);
  await assert.rejects(registry.changePrivateFollow(pair, { ...follow, publicationRevision: 2 }, 1), { code: 'FOLLOW_CONFLICT' });
  assert.equal((await registry.readPrivateFollow(pair.followerId, pair.introductionId)).revision, 2);
});

for (const role of ['followerId', 'publisherId']) test(`native ${role} cleanup closes the canonical pair and both bounded locators`, async t => {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.connect() }), points = new PrivateFollows({ store: f.connect() });
  const pair = { followerId: 'acct_cleanup_follower', publisherId: 'acct_cleanup_publisher', introductionId: introductionIdFor('acct_cleanup_publisher') };
  await registry.changePrivateFollow(pair, { operation: 'follow', expectedRevision: 0, publicationRevision: 1, requestId: 'cleanup_follow_1' }, 1);
  let complete = false;
  for (let step = 0; step < 12 && !complete; step++) complete = (await registry.eraseAuthor(pair[role], { limit: 1 })).erased;
  assert.equal(complete, true);
  assert.deepEqual(await points.read(pair.followerId, pair.introductionId), { state: 'closed' });
  const live = f.database.read('pod-group-registry-v1.json');
  for (const ref of privateFollowReferences(pair)) {
    const row = live[privateFollowRoot(ref.ownerId, ref.role)];
    assert.ok(!JSON.stringify(row).includes(pair.introductionId), 'Erasure must not leave relationship locators.');
  }
});

test('native paged owned export traverses the separate Follow phase and never exports an incoming follower', async t => {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.connect() });
  const pair = { followerId: 'acct_export_follower', publisherId: 'acct_export_publisher', introductionId: introductionIdFor('acct_export_publisher') };
  await registry.changePrivateFollow(pair, { operation: 'follow', expectedRevision: 0, publicationRevision: 1, requestId: 'export_follow_1' }, 1);
  async function capture(owner) {
    let cursor = null; const entries = [];
    for (let page = 0; page < 5; page++) {
      const handle = await registry.prepareOwnedExport(owner, { limit: 1, cursor });
      const result = await registry.finalizeOwnedExport(owner, handle); entries.push(...result.entries); cursor = result.nextCursor;
      if (!cursor) return entries;
    }
    assert.fail('Export did not terminate.');
  }
  assert.deepEqual(await capture(pair.followerId), [{ kind: 'private-follow', introductionId: pair.introductionId, revision: 1, following: true, publicationLifetime: 1 }]);
  assert.deepEqual(await capture(pair.publisherId), []);
});

test('completed producer-off deletion replay drains only fixed-target residual Follow data and preserves replacement B', async t => {
  const f = await fixture(t), personal = f.connect(), history = new AccountHistory({ store: personal }), raw = f.connect();
  const registry = new PodGroupRegistry({ store: raw }), competitions = new Competitions({ store: raw, podContentEraser: registry });
  const subject = 'retained-follow-subject', old = await history.ensureAccount(subject), publisher = await history.ensureAccount('retained-publisher');
  const introductionId = introductionIdFor(publisher), pair = { followerId: old, publisherId: publisher, introductionId };
  await new PublicIntroductions({ store: personal }).save(publisher, { expectedRevision: 0, ...profile });
  await registry.changePrivateFollow(pair, { operation: 'follow', expectedRevision: 0, publicationRevision: 1, requestId: 'retained_follow_A' }, 1);
  await history.closeDeletionTarget(old); await history.purgeDeletionTarget(old); await history.detachDeletionTarget(subject, old);
  const replacement = await history.ensureAccount(subject);
  await registry.changePrivateFollow({ ...pair, followerId: replacement }, { operation: 'follow', expectedRevision: 0, publicationRevision: 1, requestId: 'retained_follow_B' }, 1);
  const deletionId = '12345678-1234-1234-1234-123456789abc', fixed = { deletionId, targetAccountId: old };
  const path = 'account-history/deletions/' + createHash('sha256').update(subject).digest('hex') + '.json';
  const journal = { schemaVersion: 3, operations: { [deletionId]: { ...fixed, step: 5, createdAt: 1, completedAt: 2,
    participants: Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(participant => [participant, { participant, ...fixed, erased: true }])) } } };
  const otherId = '22345678-1234-1234-1234-123456789abc', other = { deletionId: otherId, targetAccountId: old };
  journal.operations[otherId] = { ...journal.operations[deletionId], ...other,
    participants: Object.fromEntries(['authorContent', 'trackerAccount', 'communityInbox'].map(participant => [participant, { participant, ...other, erased: true }])) };
  await personal.update(path, () => journal);
  const blocked = () => assert.fail('Completed replay recaptured B or repeated an ordinary deletion phase.');
  const existing = history.existingAccount.bind(history);
  history.closeDeletionTarget = blocked; history.purgeDeletionTarget = blocked; history.detachDeletionTarget = blocked;
  competitions.eraseAccount = blocked; registry.eraseAuthor = blocked;
  const deletion = createAccountDeletionWithCleanup({ accountHistory: history, competitionEraser: competitions, registry,
    setups: new TrackerSetupStore({ store: raw, authorize: () => false }), inbox: new CommunityInboxStore({ store: raw }) });
  const points = new PrivateFollows({ store: raw }), replacementPoint = await points.read(replacement, introductionId);
  const replacementAccountPath = 'account-history/accounts/' + replacement + '.json', replacementAccount = await personal.read(replacementAccountPath);
  const before = f.database.calls.length, pending = { ...fixed, step: 4, status: 'pending' };
  assert.deepEqual(await deletion.inspect(subject, fixed), pending);
  const beforeContext = f.database.calls.length, context = await deletion.context(subject);
  assert.deepEqual(context, { targetAccountId: replacement, available: true, pendingDeletions: [pending, { ...other, step: 4, status: 'pending' }] });
  assert.equal(f.database.calls.slice(beforeContext).filter(call => call.path.includes('/author_pf_') && call.path.endsWith('/head.json')).length, 2,
    'One context must share its two-head observation across intents for the same frozen target.');
  assert.ok(f.database.calls.slice(before).every(call => call.method === 'GET'), 'Inspection/context must not help cleanup.');
  assert.deepEqual(await personal.read(path), journal);
  history.existingAccount = blocked;
  assert.deepEqual(await deletion.delete(subject, fixed), { ...fixed, step: 5, status: 'complete' });
  history.existingAccount = existing;
  assert.deepEqual(await deletion.inspect(subject, fixed), { ...fixed, step: 5, status: 'complete' });
  assert.deepEqual((await deletion.context(subject)).pendingDeletions, []);
  assert.deepEqual(await points.read(old, introductionId), { state: 'closed' });
  assert.deepEqual(await points.read(replacement, introductionId), replacementPoint);
  assert.deepEqual(await personal.read(replacementAccountPath), replacementAccount);
  assert.deepEqual(await personal.read(path), journal, 'The already complete response/journal must stay unchanged.');
});

test('an actual lost canonical PUT acknowledgment retries exactly and never revives a later Unfollow', async t => {
  const f = await fixture(t); let lost = false;
  const store = f.connect(async (url, options) => {
    const response = await fetch(url, options);
    if (!lost && options?.method === 'PUT' && new URL(url).pathname.startsWith('/private-follows-v1/') && response.status === 200) {
      lost = true; await response.arrayBuffer(); return new Response('{}', { status: 503 });
    }
    return response;
  });
  const registry = new PodGroupRegistry({ store }), pair = { followerId: 'acct_unknown_follower', publisherId: 'acct_unknown_publisher', introductionId: introductionIdFor('acct_unknown_publisher') };
  const intent = { operation: 'follow', expectedRevision: 0, publicationRevision: 1, requestId: 'unknown_follow_1' };
  await assert.rejects(registry.changePrivateFollow(pair, intent, 1), { code: 'FOLLOW_SAVE_UNKNOWN' });
  assert.equal(lost, true);
  assert.equal((await registry.changePrivateFollow(pair, intent, 1)).revision, 1);
  await registry.changePrivateFollow(pair, { operation: 'unfollow', expectedRevision: 1, requestId: 'unknown_unfollow_1' }, 1);
  const retry = await registry.changePrivateFollow(pair, intent, 1);
  assert.equal(retry.revision, 2); assert.equal(retry.following, false);
});
