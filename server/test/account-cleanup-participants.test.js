import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { AccountHistory } from '../src/account-history.js';
import { AccountDeletion } from '../src/account-deletion.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { PodGroupStore } from '../src/pod-group-store.js';
import { TrackerSetupStore, trackerSetupPath } from '../src/tracker-setup-store.js';
import { Competitions } from '../src/competitions.js';
import { TrackerSetupLifecycle } from '../src/tracker-owned-service.js';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { createAccountDeletionWithCleanup } from '../src/account-cleanup-participants.js';
import { CommunityInboxStore } from '../src/community-inbox-store.js';

const subject = 'cleanup-fixture-subject', otherSubject = 'other-cleanup-fixture-subject';
const journalPath = () => `account-history/deletions/${createHash('sha256').update(subject).digest('hex')}.json`;
const historyPath = (kind, account) => `account-history/${kind}/${account}.json`;
const unavailable = { code: 'ACCOUNT_DELETION_UNAVAILABLE', status: 503 };
const definition = name => ({ name, trackers: [{ id: 'count', kind: 'count', label: 'Owned count', defaults: { count: 7 } }] });
const scope = (ownerId, request, podId = 'pod_current') => ({ ownerId, podId, createRequestId: request, kind: 'message' });

async function fixture(t) {
  const rest = await startCompetitionRestFixture(); t.after(() => rest.close());
  const store = new FirebasePlaytestLedger({ databaseUrl: rest.url, clientEmail: 'fixture', privateKey: 'fixture' }); store.accessToken = async () => 'local-fixture-only';
  let serial = 0;
  const history = new AccountHistory({ store, now: () => 1000, createId: () => 'cleanup-' + ++serial });
  const a = await history.ensureAccount(subject), other = await history.ensureAccount(otherSubject);
  const decks = [];
  for (const name of ['Original A first', 'Original A selected']) decks.push(await history.createDeck(a, { commanderName: name, colors: ['R'] }));
  const otherDeck = await history.createDeck(other, { commanderName: 'Other owner', colors: ['G'] });
  const setups = new TrackerSetupStore({ store, now: () => 1000, eligibility: async () => ({ paidThrough: 9000 }), coordinateSelection: () => true,
    authorize: async (account, source) => await history.isAccountAvailable(account)
      && (!source || (await history.decks(account, { includeArchived: true })).some(deck => deck.deckId === source)),
  });
  await setups.save(a, decks[0].deckId, { revision: 0, definition: definition('PRIVATE A first') });
  await setups.save(a, decks[1].deckId, { revision: 1, definition: definition('PRIVATE A selected') });
  await setups.select(a, decks[1].deckId, 2);
  await setups.save(other, otherDeck.deckId, { revision: 0, definition: definition('KEEP other owner') });
  const registry = new PodGroupRegistry({ store, now: () => 1000 }), point = new PodGroupStore({ store, now: () => 1000 });
  const inbox = new CommunityInboxStore({ store, now: () => 1000 });
  const competition = new Competitions({ store, now: () => 1000 });
  const intent = { deletionId: randomUUID(), targetAccountId: a };
  const open = (overrides = {}) => createAccountDeletionWithCleanup({ accountHistory: history, competitionEraser: competition, registry, setups, inbox, now: () => 1000, ...overrides });
  const publish = async (target, text) => { await registry.stage(target, { text }); await registry.publish(target, 1); };
  return { rest, store, history, a, other, decks, setups, registry, point, competition, inbox, intent, open, publish };
}

test('cleanup backfills an actual completed v1 deletion and keeps the original timestamp and another owner', async t => {
  const f = await fixture(t), own = scope(f.a, 'create_cleanup_A'), other = scope(f.other, 'create_cleanup_other');
  await f.publish(own, 'PRIVATE author A'); await f.publish(other, 'KEEP other author');
  const beforeOther = await f.store.read(trackerSetupPath(f.other));
  const legacy = new AccountDeletion({ accountHistory: f.history, competitionEraser: f.competition, now: () => 900 });
  const complete = { ...f.intent, step: 5, status: 'complete' };
  assert.deepEqual(await legacy.delete(subject, f.intent), complete);
  const original = (await f.store.read(journalPath())).operations[f.intent.deletionId];
  assert.equal(original.completedAt, 900);
  assert.equal((await f.store.read(trackerSetupPath(f.a))).freeDeckId, f.decks[1].deckId);
  assert.equal((await f.point.readPublished(own)).content.text, 'PRIVATE author A');

  const service = f.open();
  assert.ok(service instanceof AccountDeletion);
  assert.deepEqual(await service.inspect(subject, f.intent), { ...f.intent, step: 4, status: 'pending' });
  assert.deepEqual(await service.delete(subject, f.intent), complete);
  const { participants, ...retained } = (await f.store.read(journalPath())).operations[f.intent.deletionId];
  assert.deepEqual(retained, original);
  for (const name of ['authorContent', 'trackerAccount', 'communityInbox']) {
    assert.deepEqual(participants[name], { participant: name, ...f.intent, erased: true });
  }
  const erased = await f.store.read(trackerSetupPath(f.a));
  assert.equal(erased.erased, true); assert.equal(erased.closed, true); assert.equal(erased.freeDeckId ?? null, null);
  assert.deepEqual(erased.profiles ?? {}, {});
  assert.equal(await f.point.readPublished(own), null);
  assert.equal((await f.registry.readPublished(other)).content.text, 'KEEP other author');
  assert.deepEqual(await f.store.read(trackerSetupPath(f.other)), beforeOther);
});

test('cleanup waits for actual lease closure and keeps the captured account despite caller retargeting', { timeout: 10000 }, async t => {
  const f = await fixture(t), own = scope(f.a, 'create_ordered_A'); await f.publish(own, 'PRIVATE ordered A');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), effects = [], close = f.history.closeDeletionTarget.bind(f.history);
  f.history.closeDeletionTarget = async account => { entered.resolve(); await release.promise; return close(account); };
  const eraseAuthor = f.registry.eraseAuthor.bind(f.registry), eraseTracker = f.setups.eraseAccount.bind(f.setups), eraseCompetition = f.competition.eraseAccount.bind(f.competition);
  f.registry.eraseAuthor = async (account, options) => {
    effects.push('author'); assert.equal(account, f.a); assert.equal(options?.limit ?? 5, 5);
    for (const kind of ['verified-progress', 'exploration-enrollments']) assert.deepEqual(await f.store.read(historyPath(kind, f.a)), { closed: true });
    const row = (await f.store.read(journalPath())).operations[f.intent.deletionId]; assert.equal(row.step, 1);
    return eraseAuthor(account, options);
  };
  f.setups.eraseAccount = async account => {
    effects.push('tracker'); assert.equal(account, f.a);
    assert.equal((await f.store.read(journalPath())).operations[f.intent.deletionId].participants.authorContent.erased, true);
    return eraseTracker(account);
  };
  f.competition.eraseAccount = async account => {
    effects.push('competition'); assert.equal(account, f.a);
    assert.equal((await f.store.read(journalPath())).operations[f.intent.deletionId].participants.trackerAccount.erased, true);
    return eraseCompetition(account);
  };
  const request = { ...f.intent }, pending = f.open().delete(subject, request).then(value => ({ value }), error => ({ error }));
  try {
    assert.equal(await Promise.race([entered.promise.then(() => true), pending.then(() => false)]), true, 'Deletion must reach the actual held lease closure');
    request.targetAccountId = f.other; request.deletionId = randomUUID();
    assert.deepEqual(effects, []); assert.equal((await f.store.read(trackerSetupPath(f.a))).erased ?? false, false);
    assert.equal((await f.point.readPublished(own)).content.text, 'PRIVATE ordered A');
    release.resolve(); const result = await pending; assert.equal(result.error, undefined);
    assert.deepEqual(result.value, { ...f.intent, step: 5, status: 'complete' });
    assert.deepEqual(effects, ['author', 'tracker', 'competition']);
  } finally { release.resolve(); await pending; }
});

async function explicitDrain(f, service, max = 12) {
  for (let attempt = 0; attempt < max; attempt++) {
    try { const result = await service.delete(subject, f.intent); assert.equal(result.status, 'complete'); return; }
    catch (error) { assert.equal(error.code, 'ACCOUNT_DELETION_UNAVAILABLE'); }
  }
  assert.fail('Explicit bounded fixture retries did not finish');
}

test('cleanup runs one default-size author batch per explicit delete and never drains in a hidden loop', async t => {
  const f = await fixture(t), targets = Array.from({ length: 6 }, (_, index) => scope(f.a, 'create_batch_' + index));
  for (const [index, target] of targets.entries()) await f.publish(target, 'PRIVATE batch ' + index);
  const erase = f.registry.eraseAuthor.bind(f.registry); let calls = 0;
  f.registry.eraseAuthor = async (account, options) => { calls++; assert.equal(account, f.a); assert.equal(options?.limit ?? 5, 5); return erase(account, options); };
  const service = f.open(); await assert.rejects(service.delete(subject, f.intent), unavailable);
  assert.equal(calls, 1); assert.equal((await f.store.read(trackerSetupPath(f.a))).erased ?? false, false);
  let erased = 0; for (const target of targets) if (await f.point.readPublished(target) === null) erased++;
  assert.ok(erased >= 1 && erased <= 5); assert.ok(erased < targets.length);
  const row = (await f.store.read(journalPath())).operations[f.intent.deletionId];
  assert.equal(row.step, 1); assert.equal(Object.hasOwn(row.participants ?? {}, 'authorContent'), false);
  for (let retry = 0; retry < 12; retry++) {
    const before = calls;
    try { await service.delete(subject, f.intent); assert.equal(calls - before, 1); break; }
    catch (error) { assert.equal(error.code, 'ACCOUNT_DELETION_UNAVAILABLE'); assert.equal(calls - before, 1); }
  }
  assert.equal((await service.inspect(subject, f.intent)).status, 'complete');
});

test('cleanup erases old A content after an actual Pod leave while retaining other authors and Pods', async t => {
  const f = await fixture(t), left = await f.competition.createPod(f.other, { name: 'Left Pod', displayName: 'Other owner' });
  const invite = await f.competition.invite(f.other, 'pod', left.id);
  await f.competition.joinPod(f.a, invite.token, { displayName: 'Original A' });
  const departed = scope(f.a, 'create_departed_A', left.id), current = scope(f.a, 'create_current_A');
  const peer = scope(f.other, 'create_left_peer', left.id), separate = scope(f.other, 'create_separate_peer', 'pod_separate');
  for (const [target, text] of [[departed, 'PRIVATE departed A'], [current, 'PRIVATE current A'], [peer, 'KEEP left peer'], [separate, 'KEEP separate Pod']]) await f.publish(target, text);
  assert.deepEqual(await f.competition.podMemberAction(f.a, left.id, { action: 'leave' }), { left: true });
  await explicitDrain(f, f.open());
  for (const target of [departed, current]) assert.equal(await f.point.readPublished(target), null);
  assert.equal((await f.registry.readPublished(peer)).content.text, 'KEEP left peer');
  assert.equal((await f.registry.readPublished(separate)).content.text, 'KEEP separate Pod');
});

function freshService(f) {
  const history = new AccountHistory({ store: f.store }); history.existingAccount = () => assert.fail('Durable cleanup recaptured current mapping');
  return createAccountDeletionWithCleanup({ accountHistory: history, competitionEraser: new Competitions({ store: f.store }),
    inbox: new CommunityInboxStore({ store: f.store }),
    registry: new PodGroupRegistry({ store: f.store }), setups: new TrackerSetupStore({ store: f.store,
      authorize: () => assert.fail('Terminal cleanup used ordinary source authority'),
    }), now: () => 1000 });
}

for (const phase of ['author', 'tracker']) test(`cleanup actual committed ${phase} ACK loss resumes only old A with fresh components after B recreation`, async t => {
  const f = await fixture(t), own = scope(f.a, 'create_lost_A'); await f.publish(own, 'PRIVATE lost A');
  const authorHead = `pod-group-registry-v1/author_${createHash('sha256').update(JSON.stringify(f.a)).digest('hex')}/head.json`;
  const update = f.store.update.bind(f.store); let lost = false;
  f.store.update = async (path, change) => {
    const result = await update(path, change);
    if (!lost && (phase === 'author' ? path === authorHead && result.state === 'closed' : path === trackerSetupPath(f.a) && result.erased === true)) {
      lost = true; throw new Error('Committed local fixture ACK lost');
    }
    return result;
  };
  await assert.rejects(f.open().delete(subject, f.intent), unavailable); assert.equal(lost, true); f.store.update = update;
  const row = (await f.store.read(journalPath())).operations[f.intent.deletionId]; assert.equal(row.step, 1);
  assert.equal(Object.hasOwn(row.participants ?? {}, phase === 'author' ? 'authorContent' : 'trackerAccount'), false);
  assert.equal(await f.point.readPublished(own), null);
  if (phase === 'tracker') assert.equal((await f.store.read(trackerSetupPath(f.a))).erased, true);
  await f.history.detachDeletionTarget(subject, f.a); const b = await f.history.ensureAccount(subject);
  const deck = await f.history.createDeck(b, { commanderName: 'Replacement B', colors: ['G'] });
  await f.setups.save(b, deck.deckId, { revision: 0, definition: definition('KEEP replacement B') });
  const replacement = scope(b, 'create_replacement_B'); await f.publish(replacement, 'KEEP B content');
  const before = await f.store.read(trackerSetupPath(b));
  assert.deepEqual(await freshService(f).delete(subject, f.intent), { ...f.intent, step: 5, status: 'complete' }, 'One explicit resume must finish the single already-erased author scope');
  assert.deepEqual(await f.store.read(trackerSetupPath(b)), before); assert.equal(await f.history.existingAccount(subject), b);
  assert.equal((await f.registry.readPublished(replacement)).content.text, 'KEEP B content');
  const erased = await f.store.read(trackerSetupPath(f.a)); assert.equal(erased.erased, true); assert.equal(erased.freeDeckId ?? null, null);
});

test('cleanup rejects unknown or extra registry completion receipts before tracker or personal purge', async t => {
  const f = await fixture(t), before = await f.store.read(trackerSetupPath(f.a));
  for (const result of [undefined, null, {}, { erased: true, extra: true }, { erased: 'true' }, { erased: false }]) {
    f.registry.eraseAuthor = async () => result;
    await assert.rejects(f.open().delete(subject, f.intent), unavailable);
    assert.deepEqual(await f.store.read(trackerSetupPath(f.a)), before);
    const row = (await f.store.read(journalPath())).operations[f.intent.deletionId];
    assert.equal(row.step, 1); assert.equal(Object.hasOwn(row.participants ?? {}, 'authorContent'), false);
    assert.equal((await f.store.read(historyPath('accounts', f.a))).accountId, f.a);
  }
});

test('cleanup rejects actual tracker lifecycle wrong-kind wrong-ID or wrong-account completion before receipt checkpoint', async t => {
  for (const wrong of ['kind', 'intentId', 'accountId']) {
    const f = await fixture(t), erase = TrackerSetupLifecycle.prototype.erase;
    TrackerSetupLifecycle.prototype.erase = async function(request) { const result = await erase.call(this, request); return { ...result, [wrong]: wrong === 'kind' ? 'deck' : wrong === 'accountId' ? f.other : 'wrong-intent' }; };
    try {
      await assert.rejects(f.open().delete(subject, f.intent), unavailable);
      assert.equal((await f.store.read(trackerSetupPath(f.a))).erased, true, 'Actual terminal write must have reached its fixture');
      const row = (await f.store.read(journalPath())).operations[f.intent.deletionId];
      assert.equal(row.participants.authorContent.erased, true); assert.equal(Object.hasOwn(row.participants, 'trackerAccount'), false);
      assert.equal(row.step, 1); assert.equal((await f.store.read(historyPath('accounts', f.a))).accountId, f.a);
    } finally { TrackerSetupLifecycle.prototype.erase = erase; }
  }
});

const inboxEvent = n => ({ kind: 'pod-reply', podId: 'pod_current', postId: 'post_' + 'a'.repeat(64),
  replyId: 'comment_' + n.toString(16).padStart(64, '0'), attention: 'quiet' });

test('inbox cleanup factory requires a real inbox on the exact privacy store', async t => {
  const f = await fixture(t);
  assert.throws(() => f.open({ inbox: undefined }), TypeError);
  assert.throws(() => f.open({ inbox: { eraseAccount: async () => ({ erased: true }) } }), TypeError);
  const otherStore = { read: async () => null, update: async () => null, page: async () => ({ items: [], nextCursor: null }) };
  assert.throws(() => f.open({ inbox: new CommunityInboxStore({ store: otherStore }) }), TypeError);
});

test('inbox cleanup runs one real bounded batch and retains A mapping until fresh-service completion', { timeout: 15000 }, async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.store, now: () => 1000 });
  for (let n = 1; n <= 23; n++) await inbox.append(f.a, inboxEvent(n));
  const other = await inbox.append(f.other, inboxEvent(1)), erase = inbox.eraseAccount.bind(inbox); let calls = 0;
  inbox.eraseAccount = async account => { calls++; assert.equal(account, f.a); return erase(account); };
  await assert.rejects(f.open({ inbox }).delete(subject, f.intent), unavailable);
  assert.equal(calls, 1);
  const row = (await f.store.read(journalPath())).operations[f.intent.deletionId];
  assert.equal(row.step, 1); assert.equal(row.participants.trackerAccount.erased, true);
  assert.equal(Object.hasOwn(row.participants, 'communityInbox'), false);
  assert.equal(await f.history.existingAccount(subject), f.a);
  assert.equal((await f.store.read(historyPath('accounts', f.a))).accountId, f.a);
  await assert.rejects(inbox.list(f.a), { code: 'INBOX_CLOSED' });
  assert.deepEqual(await freshService(f).delete(subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  assert.equal(await f.history.existingAccount(subject), null);
  assert.equal((await inbox.get(f.other, other.id)).read, false);
});

test('inbox cleanup rejects incomplete and extra acknowledgements before purge or mapping detach', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.store });
  for (const result of [undefined, null, false, {}, { erased: false }, { erased: true, extra: true }]) {
    inbox.eraseAccount = async () => result;
    await assert.rejects(f.open({ inbox }).delete(subject, f.intent), unavailable);
    const row = (await f.store.read(journalPath())).operations[f.intent.deletionId];
    assert.equal(row.step, 1); assert.equal(row.participants.trackerAccount.erased, true);
    assert.equal(Object.hasOwn(row.participants, 'communityInbox'), false);
    assert.equal(await f.history.existingAccount(subject), f.a);
    assert.equal((await f.store.read(historyPath('accounts', f.a))).accountId, f.a);
  }
});

test('inbox cleanup resumes a completed v2 fixed-A journal beside a fresh B without repeating old owners', async t => {
  const f = await fixture(t), inbox = new CommunityInboxStore({ store: f.store }), notice = await inbox.append(f.a, inboxEvent(1));
  const legacy = new AccountDeletion({ accountHistory: f.history, competitionEraser: f.competition, now: () => 900 });
  await legacy.delete(subject, f.intent);
  assert.deepEqual(await f.registry.eraseAuthor(f.a), { erased: true });
  await f.setups.eraseAccount(f.a);
  const original = (await f.store.read(journalPath())).operations[f.intent.deletionId];
  const prior = Object.fromEntries(['authorContent', 'trackerAccount'].map(participant => [participant, { participant, ...f.intent, erased: true }]));
  await f.store.update(journalPath(), current => ({ ...current, schemaVersion: 2, operations: {
    ...current.operations, [f.intent.deletionId]: { ...original, participants: prior },
  } }));
  const b = await f.history.ensureAccount(subject), bNotice = await inbox.append(b, inboxEvent(1));
  const profileB = await f.store.read(historyPath('accounts', b));
  f.registry.eraseAuthor = f.setups.eraseAccount = () => assert.fail('Acknowledged old cleanup repeated');
  assert.deepEqual(await f.open({ inbox }).delete(subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  const saved = await f.store.read(journalPath()); assert.equal(saved.schemaVersion, 3);
  assert.deepEqual(saved.operations[f.intent.deletionId], { ...original, participants: { ...prior, communityInbox: { participant: 'communityInbox', ...f.intent, erased: true } } });
  await assert.rejects(inbox.get(f.a, notice.id), { code: 'INBOX_CLOSED' });
  assert.equal((await inbox.get(b, bNotice.id)).read, false);
  assert.equal(await f.history.existingAccount(subject), b);
  assert.deepEqual(await f.store.read(historyPath('accounts', b)), profileB);
});

for (const phase of ['erase', 'receipt']) test(`inbox cleanup recovers a real lost ${phase} ACK before personal purge`, async t => {
  const f = await fixture(t), notice = await f.inbox.append(f.a, inboxEvent(1));
  const erase = f.inbox.eraseAccount.bind(f.inbox), update = f.store.update.bind(f.store); let lost = false;
  if (phase === 'erase') f.inbox.eraseAccount = async account => {
    const result = await erase(account);
    if (!lost) { lost = true; throw new Error('Lost inbox erase ACK'); }
    return result;
  };
  else f.store.update = async (path, change) => {
    const result = await update(path, change);
    if (!lost && path === journalPath() && result.operations[f.intent.deletionId].participants?.communityInbox) {
      lost = true; throw new Error('Lost inbox participant ACK');
    }
    return result;
  };
  await assert.rejects(f.open().delete(subject, f.intent), unavailable);
  assert.equal(lost, true);
  const row = (await f.store.read(journalPath())).operations[f.intent.deletionId];
  assert.equal(row.step, 1); assert.equal(Boolean(row.participants.communityInbox), phase === 'receipt');
  assert.equal(await f.history.existingAccount(subject), f.a);
  assert.equal((await f.store.read(historyPath('accounts', f.a))).accountId, f.a);
  await assert.rejects(f.inbox.get(f.a, notice.id), { code: 'INBOX_CLOSED' });
  f.store.update = update;
  assert.deepEqual(await freshService(f).delete(subject, f.intent), { ...f.intent, step: 5, status: 'complete' });
  assert.equal(await f.history.existingAccount(subject), null);
});
