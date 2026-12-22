import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { FirebasePlaytestLedger, MemoryPlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { NearbyRequests } from '../src/community-nearby-request-store.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { AccountHistory } from '../src/account-history.js';
import { Competitions } from '../src/competitions.js';
import { PodScopedChallengeAccess } from '../src/pod-scoped-challenge-access.js';
import { NearbyProfiles } from '../src/community-nearby-profiles.js';
import { MeetupInvitationBlocks } from '../src/meetup-invitation-blocks.js';
import { createNearbyDiscovery } from '../src/community-nearby-service.js';
import { createNearbyPodDiscovery } from '../src/community-nearby-pod-service.js';
import { TrackerSetupStore } from '../src/tracker-setup-store.js';
import { externalAttendanceId } from '../src/pod-plan-participation.js';
import { capturePodStoryExportEntries } from '../../client/pod-game-story.mjs';
import { ACCOUNT_EXPORT_ACCEPT, COMMUNITY_UPDATES_REPRESENTATION } from '../../client/account-export-contract.mjs';
import { createNearbyRequestPoint, decodeNearbyRequest, captureNearbyHost, nearbyRequestPath, nearbyRequestIdFor, nearbyRequestReferences, nearbyRequestView, nearbyRequestAuthorRoot, nearbyRequestPodRoot } from '../src/community-nearby-request-values.js';

const sender = { kind: 'self', accountId: 'acct_request_sender' };
const recipient = { kind: 'self', accountId: 'acct_request_recipient' };
const input = { requestId: 'request_native_001', sender: { kind: 'self' },
  target: { kind: 'player', areaId: 'fixture-salem', listingId: 'nl_recipient', publicationRevision: 1 },
  mode: 'arrange', privateLabel: 'Private sender', text: 'Would you like to play?' };
const point = (overrides = {}) => createNearbyRequestPoint({ input, sender, recipient, recipientLabel: 'Public recipient', now: 1000, ...overrides });
const gate = () => Promise.withResolvers();
async function fixture(t, options) {
  const db = await startCompetitionRestFixture(options);
  const store = new FirebasePlaytestLedger({ databaseUrl: db.url, clientEmail: 'fixture', privateKey: 'fixture',
    fetchImpl: (url, init) => { assert.equal(new URL(url).origin, db.url); return fetch(url, init); } });
  store.accessToken = async () => 'local-fixture-only';
  t.after(() => db.close());
  return { db, store, requests: new NearbyRequests({ store }) };
}

test('native request point commits one private initial request with author-only role references', async t => {
  const f = await fixture(t), original = point();
  const attempt = await f.requests.prepareSend(original);
  const saved = await f.requests.commit(original.id, attempt);
  assert.equal(saved.revision, 1); assert.equal(saved.status, 'pending');
  assert.deepEqual(nearbyRequestReferences(saved).map(ref => [ref.purpose, ref.role, ref.podId ?? null]), [['actor', 'sender', null], ['actor', 'recipient', null]]);
  const view = nearbyRequestView(saved, 'recipient');
  assert.equal(view.initial.text, input.text); assert.equal(view.senderLabel, 'Private sender');
  assert.equal(JSON.stringify(view).includes('acct_'), false);
  const writes = f.db.calls.filter(call => call.method === 'PUT').length;
  assert.deepEqual(await f.requests.commit(original.id, await f.requests.prepareSend(point())), saved);
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, writes);
  await assert.rejects(f.requests.prepareSend(point({ input: { ...input, text: 'Different intent' } })), { code: 'NEARBY_REQUEST_CONFLICT' });
});

test('held native first request CAS loses to an absent-point role erasure fence', async t => {
  const entered = gate(), released = gate(), original = point(); let held = false;
  t.after(() => released.resolve());
  const f = await fixture(t, { beforeConditionalPut: async call => {
    if (!held && call.path === '/' + nearbyRequestPath(original.id)) { held = true; entered.resolve(); await released.promise; }
  } });
  const creating = f.requests.commit(original.id, await f.requests.prepareSend(original));
  const denied = assert.rejects(creating, { code: 'NEARBY_REQUEST_CONFLICT' });
  await entered.promise;
  assert.deepEqual(await f.requests.erase(nearbyRequestReferences(original)[1]), { erased: true });
  released.resolve(); await denied;
  assert.deepEqual(await f.requests.read(original.id), { state: 'closed' });
  assert.ok(f.db.conflicts > 0);
});

test('native accepted/declined/reply receipts acknowledge later states without reopening', async t => {
  const f = await fixture(t), original = point();
  let saved = await f.requests.commit(original.id, await f.requests.prepareSend(original));
  const accept = { operation: 'accept', expectedRevision: 1, operationId: 'accept_native_001' };
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', accept, 1001));
  const reply = { operation: 'reply', expectedRevision: 2, operationId: 'reply_native_001', text: 'Yes, Saturday.' };
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', reply, 1002));
  const decline = { operation: 'decline', expectedRevision: 3, operationId: 'decline_native_001' };
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', decline, 1003));
  assert.equal(saved.status, 'declined'); assert.equal(saved.revision, 4);
  for (const operation of [accept, reply, decline]) {
    const retry = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', operation, 9999));
    assert.deepEqual(retry, saved);
  }
  await assert.rejects(async () => f.requests.prepareChange(saved, 'recipient', { ...reply, text: 'Different reply' }, 1004), { code: 'NEARBY_REQUEST_CONFLICT' });
});

test('native losing-intent cleanup preserves the winner exactly and matching cleanup retains only survivor contributions', async t => {
  const f = await fixture(t), original = point(), loser = point({ recipient: { kind: 'self', accountId: 'acct_other_target' }, recipientLabel: 'Other target',
    input: { ...input, target: { ...input.target, listingId: 'nl_other' } } });
  let saved = await f.requests.commit(original.id, await f.requests.prepareSend(original));
  assert.deepEqual(await f.requests.erase(nearbyRequestReferences(loser)[1]), { erased: true });
  assert.deepEqual(await f.requests.read(original.id), saved);
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'accept', expectedRevision: 1, operationId: 'accept_native_001' }, 1001));
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'reply', expectedRevision: 2, operationId: 'reply_native_001', text: 'My retained reply.' }, 1002));
  await f.requests.erase(nearbyRequestReferences(original)[0]);
  const survivor = await f.requests.read(original.id);
  assert.equal(survivor.state, 'survivor'); assert.equal(survivor.status, 'unavailable');
  assert.equal(survivor.initial, null); assert.equal(survivor.actors.sender, null);
  assert.equal(survivor.replies[0].text, 'My retained reply.');
  assert.equal(JSON.stringify(survivor).includes('Private sender'), false);
  assert.deepEqual(await f.requests.erase(nearbyRequestReferences(original)[0]), { erased: true });
});

test('native request registry uses isolated author roots and closes them before ordinary cleanup can finish', async t => {
  const f = await fixture(t), original = point(), registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const refs = nearbyRequestReferences(original);
  await registry.saveNearbyRequest(refs, await f.requests.prepareSend(original), async () => true);
  assert.equal(f.db.read('pod-group-registry-v1/' + nearbyRequestAuthorRoot(sender.accountId) + '/head.json').state, 'active');
  const page = await registry.listNearbyRequests(recipient.accountId, { limit: 8, cursor: null });
  assert.equal(page.items.length, 1); assert.deepEqual(page.items[0], refs[1]);
  let cleanup;
  for (let tries = 0; tries < 10; tries++) { cleanup = await registry.eraseAuthor(sender.accountId, { limit: 1 }); if (cleanup.erased) break; }
  assert.equal(cleanup.erased, true);
  assert.equal(f.db.read('pod-group-registry-v1/' + nearbyRequestAuthorRoot(sender.accountId) + '/head.json').state, 'closed');
  assert.equal((await f.requests.read(original.id)).state, 'survivor');
  assert.equal((await registry.listNearbyRequests(recipient.accountId, { limit: 8 })).items.length, 1);
  await assert.rejects(registry.saveNearbyRequest(refs, await f.requests.prepareSend(original), async () => true));
});

test('native represented Pod request refs use actual Pod IDs and isolated lifecycle roots', async t => {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const binding = { accountId: recipient.accountId, memberId: 'member_recipient', identityId: 'identity_recipient', membershipEpoch: 0,
    adminOrder: 1, adminSince: 1000, restrictionGeneration: null };
  const original = point({ input: { ...input, target: { ...input.target, kind: 'pod' } }, recipient: { kind: 'pod', accountId: recipient.accountId, podId: 'pod_recipient', ownerBinding: binding } });
  const refs = nearbyRequestReferences(original);
  await registry.saveNearbyRequest(refs, await f.requests.prepareSend(original), async () => true);
  assert.equal(refs[1].actor.podId, 'pod_recipient');
  assert.equal(f.db.read('pod-group-registry-v1/' + nearbyRequestPodRoot('pod_recipient') + '/head.json').state, 'active');
  for (let tries = 0; tries < 10; tries++) if ((await registry.erasePod('pod_recipient', { limit: 1 })).erased) break;
  assert.equal((await f.requests.read(original.id)).actors.recipient, null);
  assert.equal(f.db.read('pod-group-registry-v1/' + nearbyRequestPodRoot('pod_recipient') + '/head.json').state, 'closed');
  assert.equal((await registry.listNearbyRequests(sender.accountId, { limit: 8 })).items.length, 1);
});

function representedPlan(requestId) {
  const podId = 'pod_host';
  const hostBinding = { accountId: sender.accountId, memberId: 'member_host', identityId: 'identity_host', membershipEpoch: 0, restrictionGeneration: null };
  const link = { podId, planId: 'plan_' + 'a'.repeat(64), planRevision: 1 };
  return point({
    input: { ...input, requestId, mode: 'planned', plan: link, sender: { kind: 'pod', podId }, representationLabel: 'Host Pod' },
    sender: { kind: 'pod', accountId: sender.accountId, podId, ownerBinding: { ...hostBinding, adminOrder: 1, adminSince: 1000 } },
    plan: { ...link, hostBinding, summary: { title: 'Table', startsAt: 2000, timeZone: 'America/Los_Angeles', status: 'scheduled' } },
  });
}

async function representedFixture(requestId) {
  const rows = new Map(), reads = [];
  const store = {
    async page() { assert.fail('Expected only exact reads'); },
    async read(path) { reads.push(path); return structuredClone(rows.get(path) ?? null); },
    async update(path, change) {
      const value = change(structuredClone(rows.get(path) ?? null));
      rows.set(path, structuredClone(value));
      return value;
    },
  };
  const registry = new PodGroupRegistry({ store }), refs = nearbyRequestReferences(representedPlan(requestId));
  for (const ref of refs) await registry.register(ref);
  reads.length = 0;
  return { registry, refs, store, rows, reads };
}

test('request list skips cleanup-only buckets within its scan limit and resumes at the next actor', async t => {
  const { store, db } = await fixture(t), registry = new PodGroupRegistry({ store });
  // For this owner the two plan-source buckets sort before both actor buckets.
  const points = [3, 0].map(i => representedPlan('planned_list_order_' + i));
  for (const point of points) {
    for (const ref of nearbyRequestReferences(point)) if (ref.ownerId === sender.accountId) await registry.register(ref);
  }
  const list = (limit, cursor = null) => registry.listNearbyRequests(sender.accountId, { limit, cursor });
  const start = db.calls.length;
  const first = await list(8);
  assert.deepEqual(first.items.map(row => [row.purpose, row.id]), [['actor', points[0].id]]);
  assert.ok(first.nextCursor);
  const last = await list(8, first.nextCursor);
  assert.deepEqual(last.items.map(row => [row.purpose, row.id]), [['actor', points[1].id]]);
  assert.equal(last.nextCursor, null);
  const bounded = await list(2);
  assert.ok(bounded.nextCursor);
  assert.ok(!bounded.items.some(row => row.purpose === 'actor'));
  assert.deepEqual(await list(8, bounded.nextCursor), first);
  await assert.rejects(registry.listNearbyRequests(recipient.accountId, { limit: 8, cursor: first.nextCursor }), { code: 'GROUP_REGISTRY_INPUT' });
  assert.ok(db.calls.slice(start).every(call => call.method === 'GET'));
});

test('request pages resume inside a bucket and skip a trailing cleanup record', async t => {
  const { store, db } = await fixture(t), registry = new PodGroupRegistry({ store });
  const refs = number => nearbyRequestReferences(representedPlan('planned_list_order_' + number));
  // The first three references sort into b_00 in this order. The last is in b_67.
  const first = refs(26)[0], last = refs(1885)[0];
  for (const ref of [first, refs(730)[2], last, refs(1)[2]]) await registry.register(ref);
  const start = db.calls.length, list = cursor => registry.listNearbyRequests(sender.accountId, { limit: 2, cursor });
  const page = await list(null);
  assert.deepEqual(page.items, [first]);
  assert.ok(page.nextCursor);
  const next = await list(page.nextCursor);
  assert.deepEqual(next, { items: [last], nextCursor: null });
  const calls = db.calls.slice(start);
  assert.equal(calls.filter(call => call.path.includes('/buckets/')).length, 3);
  assert.ok(calls.every(call => call.method === 'GET' && !call.path.endsWith('/refs.json')));
});

test('planned sends check each preflight path once and catch a host Pod closing during the other account read', async () => {
  const requestId = 'planned_last_availability', original = representedPlan(requestId);
  const { registry, refs, store, reads } = await representedFixture(requestId);
  const attempt = await new NearbyRequests({ store }).prepareSend(original);
  const read = store.read, other = nearbyRequestAuthorRoot(recipient.accountId);
  reads.length = 0;
  let closed = false;
  store.read = async path => {
    const value = await read(path);
    if (!closed && path.includes('/' + other + '/')) {
      closed = true;
      await registry.closePod('pod_host');
    }
    return value;
  };
  await assert.rejects(registry.saveNearbyRequest(refs, attempt, () => assert.fail('closed before registration')), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.ok(closed);
  assert.equal(reads.length, new Set(reads).size);
});

for (const loss of ['source', 'host']) test('initial request write requires the final plan registration and live host after loss of ' + loss, async () => {
  const requestId = 'planned_last_' + loss, original = representedPlan(requestId);
  const { registry, refs, store, rows } = await representedFixture(requestId);
  const attempt = await new NearbyRequests({ store }).prepareSend(original);
  const update = store.update;
  rows.clear();
  let changed = false, writes = 0;
  store.update = async (path, change) => {
    if (path === nearbyRequestPath(original.id)) writes++;
    const saved = await update(path, change);
    if (!changed && path.includes('/' + nearbyRequestPodRoot('pod_host') + '/buckets/')
      && Object.values(saved.refs).some(ref => ref.purpose === 'plan-source')) {
      changed = true;
      if (loss === 'source') rows.delete(path);
      else await registry.closeAuthor(sender.accountId);
    }
    return saved;
  };
  await assert.rejects(registry.saveNearbyRequest(refs, attempt, async () => true), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.ok(changed);
  assert.equal(writes, 0);
});

test('planned Pod request shares only simultaneous reads and rechecks both ordinary lifetimes', async () => {
  const { registry, refs, store, reads } = await representedFixture('planned_shared_roots');
  await registry.confirmNearbyRequest(refs);
  assert.equal(reads.length, 17);
  assert.equal(reads.filter(path => path.includes('/buckets/')).length, 5);
  const authorHead = 'pod-group-registry-v1/author_' + createHash('sha256').update(JSON.stringify(sender.accountId)).digest('hex') + '/head.json';
  const read = store.read, entered = gate(), release = gate();
  let visits = 0;
  store.read = async path => {
    const value = await read(path);
    if (path === authorHead && ++visits === 2) { entered.resolve(); await release.promise; }
    return value;
  };
  const pending = registry.confirmNearbyRequest(refs);
  await Promise.race([entered.promise, pending.then(() => assert.fail('Missing late host check'))]);
  try { await registry.closePod('pod_host'); } finally { release.resolve(); }
  await assert.rejects(pending, { code: 'GROUP_REGISTRY_CLOSED' });
});

test('a closed represented Pod wins over an unavailable enrollment before any bucket access', async () => {
  const { registry, rows, refs, reads } = await representedFixture('planned_closed_first');
  const root = 'pod-group-registry-v1/';
  rows.set(root + 'pod_host/head.json', { schemaVersion: 1, state: 'closed' });
  rows.set(root + nearbyRequestAuthorRoot(sender.accountId) + '/head.json', { malformed: true });
  await assert.rejects(registry.confirmNearbyRequest(refs), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.ok(!reads.some(path => path.includes('/buckets/') || path.includes('/author_nr_')));
});

test('one bucket shared by actor and plan must contain both exact references on every pass', async () => {
  const { registry, refs, rows, reads } = await representedFixture('planned_shared_bucket_866');
  const path = [...rows.keys()].find(key => key.includes('/' + nearbyRequestAuthorRoot(sender.accountId) + '/buckets/'));
  const record = rows.get(path);
  assert.equal(Object.keys(record.refs).length, 2);
  await registry.confirmNearbyRequest(refs);
  assert.equal(reads.length, 15);
  for (const id of Object.keys(record.refs)) {
    const partial = structuredClone(record);
    delete partial.refs[id];
    rows.set(path, partial);
    await assert.rejects(registry.confirmNearbyRequest(refs), { code: 'GROUP_REGISTRY_CLOSED' });
  }
});

test('grouped request checks reject duplicate roles and mixed intents before storage', async () => {
  const { registry, refs, reads } = await representedFixture('planned_mixed_actors');
  for (const group of [[refs[0], refs[0], refs[2]], [refs[0], refs[1], refs[1]],
    [refs[0], { ...refs[1], intentDigest: 'c'.repeat(64) }, refs[2]]]) {
    await assert.rejects(registry.confirmNearbyRequest(group), { code: 'GROUP_REGISTRY_INPUT' });
  }
  assert.equal(reads.length, 0);
});

async function plannedPoint(t) {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const source = { kind: 'meetup', podId: 'pod_actual_plan', ownerId: sender.accountId, createRequestId: 'native_real_plan_1' };
  const content = { title: 'Canonical Friday game', startsAt: 2000, timeZone: 'America/Los_Angeles', place: { kind: 'private-area', label: 'Private address' }, status: 'scheduled' };
  const staged = await registry.stage(source, content); await registry.publish(source, staged.revision);
  const published = await registry.resolvePublished(source.podId, staged.id);
  const { title, startsAt, timeZone, status } = published.entry.content;
  const plan = { podId: source.podId, planId: staged.id, planRevision: published.entry.revision,
    hostBinding: { accountId: sender.accountId, memberId: 'member_host', identityId: 'identity_host', membershipEpoch: 0, restrictionGeneration: null },
    summary: { title, startsAt, timeZone, status } };
  const original = point({ input: { ...input, mode: 'planned', plan: { podId: plan.podId, planId: plan.planId, planRevision: plan.planRevision } }, plan });
  return { ...f, registry, original, plan };
}

test('native planned request preserves the actual canonical numeric timestamp and excludes logistics', async t => {
  const f = await plannedPoint(t);
  const saved = await f.requests.commit(f.original.id, await f.requests.prepareSend(f.original));
  assert.equal(saved.plan.summary.startsAt, 2000);
  assert.equal(JSON.stringify(nearbyRequestView(saved, 'recipient')).includes('Private address'), false);
});

test('native retired plan stops new accept/reply but permits historical receipts and decline', async t => {
  const f = await plannedPoint(t);
  let saved = await f.requests.commit(f.original.id, await f.requests.prepareSend(f.original));
  const accept = { operation: 'accept', expectedRevision: 1, operationId: 'native_accept_plan_1' };
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', accept, 1001));
  await f.requests.erase(nearbyRequestReferences(f.original).find(ref => ref.purpose === 'plan-source'));
  saved = await f.requests.read(saved.id);
  assert.throws(() => f.requests.prepareChange(saved, 'sender', { operation: 'reply', expectedRevision: saved.revision, operationId: 'native_new_reply_1', text: 'Cannot revive plan' }, 1002), { code: 'NEARBY_REQUEST_CONFLICT' });
  assert.deepEqual(await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', accept, 1003)), saved);
  assert.equal((await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'decline', expectedRevision: saved.revision, operationId: 'native_plan_decline_1' }, 1004))).status, 'declined');
});

test('strict request decoder rejects altered reply receipts and impossible states', async t => {
  const f = await fixture(t), original = point();
  let saved = await f.requests.commit(original.id, await f.requests.prepareSend(original));
  const pending = structuredClone(saved);
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'accept', expectedRevision: 1, operationId: 'strict_accept_001' }, 1001));
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'reply', expectedRevision: 2, operationId: 'strict_reply_001', text: 'Original body' }, 1002));
  const altered = structuredClone(saved); altered.replies[0].text = 'Altered body';
  assert.throws(() => decodeNearbyRequest(altered), { code: 'NEARBY_REQUEST_STORAGE' });
  const badRole = structuredClone(saved); badRole.replies[0].role = ['recipient'];
  assert.throws(() => decodeNearbyRequest(badRole), { code: 'NEARBY_REQUEST_STORAGE' });
  assert.throws(() => decodeNearbyRequest({ ...pending, status: 'accepted' }), { code: 'NEARBY_REQUEST_STORAGE' });
  assert.throws(() => decodeNearbyRequest({ ...saved, status: 'pending' }), { code: 'NEARBY_REQUEST_STORAGE' });
});

test('strict request boundaries reject coerced host generation and mismatched point addresses', async t => {
  assert.throws(() => captureNearbyHost({ accountId: sender.accountId, memberId: 'member_sender', identityId: 'identity_sender', membershipEpoch: 0, restrictionGeneration: ['a'.repeat(32)] }), { code: 'NEARBY_REQUEST_STORAGE' });
  const f = await fixture(t), original = point(), other = point({ input: { ...input, requestId: 'native_other_address' } });
  await f.store.write(nearbyRequestPath(other.id), original);
  await assert.rejects(f.requests.read(other.id), { code: 'NEARBY_REQUEST_STORAGE' });
  const attempt = await f.requests.prepareSend(original), before = f.db.calls.length;
  await assert.rejects(f.requests.commit(other.id, attempt), { code: 'NEARBY_REQUEST_STORAGE' });
  assert.equal(f.db.calls.length, before);
});

test('native concurrent represented Pod and author erasers converge without reclaiming a closing peer bucket', async t => {
  const entered = gate(), released = gate(); let armed = false, held = false, path;
  t.after(() => released.resolve());
  const f = await fixture(t, { beforeConditionalPut: async call => { if (armed && !held && call.path === path) { held = true; entered.resolve(); await released.promise; } } });
  const registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const ownerBinding = { accountId: recipient.accountId, memberId: 'member_peer', identityId: 'identity_peer', membershipEpoch: 0, adminOrder: 1, adminSince: 1000, restrictionGeneration: null };
  const original = point({ input: { ...input, target: { ...input.target, kind: 'pod' } }, recipient: { kind: 'pod', accountId: recipient.accountId, podId: 'pod_peer_cleanup', ownerBinding } });
  await registry.saveNearbyRequest(nearbyRequestReferences(original), await f.requests.prepareSend(original), async () => true);
  path = '/' + nearbyRequestPath(original.id); armed = true;
  const podResult = registry.erasePod('pod_peer_cleanup', { limit: 20 }).then(value => ({ value }), error => ({ error }));
  await entered.promise;
  assert.deepEqual(await registry.eraseAuthor(recipient.accountId, { limit: 20 }), { erased: true });
  released.resolve();
  const completed = await podResult;
  assert.equal(completed.error, undefined);
  assert.deepEqual(completed.value, { erased: true });
  assert.equal((await f.requests.read(original.id)).state, 'survivor');
  assert.ok(f.db.conflicts > 0);
});

test('request registry rejects incomplete or duplicate lifecycle sets before storage effects', async t => {
  const f = await fixture(t), original = point(), registry = new PodGroupRegistry({ store: f.store }), refs = nearbyRequestReferences(original);
  const attempt = await f.requests.prepareSend(original), before = f.db.calls.length;
  await assert.rejects(registry.saveNearbyRequest([refs[0], refs[0]], attempt, async () => true), { code: 'GROUP_REGISTRY_INPUT' });
  assert.equal(f.db.calls.length, before);
});

async function ownedEntries(registry, owner) {
  let cursor = null; const entries = [];
  do { const page = await registry.finalizeOwnedExport(owner, await registry.prepareOwnedExport(owner, { limit: 8, cursor })); entries.push(...page.entries); cursor = page.nextCursor; } while (cursor);
  return entries;
}

test('native third owned export phase returns only owned contributions and survives peer erasure', async t => {
  const f = await fixture(t), original = point(), registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  await registry.saveNearbyRequest(nearbyRequestReferences(original), await f.requests.prepareSend(original), async () => true);
  let saved = await f.requests.read(original.id);
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'accept', expectedRevision: 1, operationId: 'export_accept_001' }, 1001));
  saved = await f.requests.commit(saved.id, f.requests.prepareChange(saved, 'recipient', { operation: 'reply', expectedRevision: 2, operationId: 'export_reply_001', text: 'Keep my own reply.' }, 1002));
  const initial = await ownedEntries(registry, recipient.accountId);
  assert.equal(initial.length, 1); assert.equal(initial[0].kind, 'nearby-request'); assert.equal(initial[0].role, 'recipient');
  assert.equal(initial[0].initial, null); assert.equal(initial[0].replies[0].text, 'Keep my own reply.');
  assert.equal(JSON.stringify(initial).includes('Private sender'), false);
  const cursorPage = await registry.finalizeOwnedExport(recipient.accountId, await registry.prepareOwnedExport(recipient.accountId, { limit: 8 }));
  assert.ok(cursorPage.nextCursor);
  const prepared = await registry.prepareOwnedExport(recipient.accountId, { limit: 8, cursor: cursorPage.nextCursor });
  for (let tries = 0; tries < 10; tries++) if ((await registry.eraseAuthor(sender.accountId, { limit: 20 })).erased) break;
  assert.deepEqual((await registry.finalizeOwnedExport(recipient.accountId, prepared)).entries, []);
  const retained = await ownedEntries(registry, recipient.accountId);
  assert.equal(retained.length, 1); assert.equal(retained[0].status, 'unavailable');
  assert.equal(retained[0].replies[0].text, 'Keep my own reply.');
});

const publicState = { discoverable: true, acceptChallenges: true, areaId: 'fixture-salem', displayName: 'Bob public', introduction: 'Precons welcome.', deckExpectations: ['precon'], availability: ['sat-afternoon'] };
async function appFixture(t, options) {
  const f = await fixture(t, options), history = new AccountHistory({ store: f.store }), accounts = {};
  for (const name of ['alice', 'bob', 'carol', 'dave']) accounts[name] = await history.ensureAccount('nearby-' + name);
  const registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const competitions = new Competitions({ store: f.store, podContentEraser: registry, podOwnershipEnabled: true, now: () => 1000 });
  const pods = { alice: await competitions.createPod(accounts.alice, { name: 'Private Alice Pod', displayName: 'Alice private' }),
    bob: await competitions.createPod(accounts.bob, { name: 'Private Bob Pod', displayName: 'Bob private' }) };
  const manifest = { accounts: Object.entries(accounts).map(([name, accountId]) => ({ providerSubject: 'nearby-' + name, accountId })),
    pods: Object.values(pods).map(pod => pod.id), areas: ['fixture-salem'] };
  const player = createNearbyDiscovery({ appEnv: 'test', manifest: { accounts: manifest.accounts, areas: manifest.areas }, accountHistory: history, now: () => 1000 });
  const pod = createNearbyPodDiscovery({ appEnv: 'test', manifest, podPrivacyReady: true, accountHistory: history, competitions, registry, now: () => 1000 });
  const profiles = new NearbyProfiles({ store: f.store });
  await profiles.save(accounts.bob, { expectedRevision: 0, ...publicState });
  await profiles.save(accounts.carol, { expectedRevision: 0, ...publicState, displayName: 'Carol public' });
  for (const name of ['alice', 'bob']) await pod.save('nearby-' + name, accounts[name], { podId: pods[name].id, expectedRevision: 0, ...publicState, displayName: name + ' public Pod' });
  const plans = {};
  for (const name of ['alice', 'bob']) {
    const raw = await competitions.observeScope('pod', pods[name].id), member = raw.members[raw.ownerId];
    const scope = { kind: 'meetup', podId: pods[name].id, ownerId: accounts[name], createRequestId: 'nearby_plan_' + name };
    const staged = await registry.stage(scope, { title: name + ' existing game', startsAt: 20000, timeZone: 'America/Los_Angeles', place: { kind: 'private-area', label: 'Secret home address' }, status: 'scheduled' }, { id: member.id, epoch: 0 });
    await registry.publish(scope, staged.revision);
    plans[name] = { podId: pods[name].id, planId: staged.id, planRevision: staged.revision };
  }
  const requestManifest = { ...manifest, plans: Object.values(plans).map(({ podId, planId }) => ({ podId, planId })) };
  return { ...f, history, accounts, registry, competitions, pods, plans, manifest, requestManifest, player, pod, profiles };
}

test('native public card revisions resolve one current player or Pod and reject withdrawn or stale cards', async t => {
  const f = await appFixture(t), browse = { areaId: 'fixture-salem', preferences: { deckExpectations: ['precon'], availability: ['sat-afternoon'] } };
  const players = (await f.player.browse('nearby-alice', f.accounts.alice, browse)).data.players;
  const pods = (await f.pod.browse('nearby-alice', f.accounts.alice, browse)).data.pods;
  assert.equal(players[0].publicationRevision, 1); assert.equal(pods[0].publicationRevision, 1);
  const playerTarget = { kind: 'player', areaId: 'fixture-salem', listingId: players.find(row => row.displayName === 'Bob public').listingId, publicationRevision: 1 };
  const podTarget = { kind: 'pod', areaId: 'fixture-salem', listingId: pods[0].listingId, publicationRevision: 1 };
  assert.equal((await f.player.resolveForRequest(f.accounts.alice, playerTarget)).accountId, f.accounts.bob);
  assert.equal((await f.pod.resolveForRequest(f.accounts.alice, podTarget)).accountId, f.accounts.bob);
  await f.profiles.save(f.accounts.bob, { expectedRevision: 1, ...publicState, acceptChallenges: false });
  await assert.rejects(f.player.resolveForRequest(f.accounts.alice, playerTarget));
  await f.pod.save('nearby-bob', f.accounts.bob, { podId: f.pods.bob.id, expectedRevision: 1, ...publicState, displayName: 'Changed public Pod' });
  await assert.rejects(f.pod.resolveForRequest(f.accounts.alice, podTarget));
  assert.equal(await f.profiles.read(f.accounts.alice), null);
});

test('native request service completes all four directions and both settled paths without membership or seat writes', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const publicPlayer = await f.profiles.read(f.accounts.bob), publicPod = await f.pod.listings.read(f.pods.bob.id);
  let number = 0;
  for (const senderKind of ['self', 'pod']) for (const targetKind of ['player', 'pod']) for (const mode of ['arrange', 'planned']) {
    const body = { requestId: 'complete_flow_' + ++number, sender: senderKind === 'self' ? { kind: 'self' } : { kind: 'pod', podId: f.pods.alice.id },
      target: { kind: targetKind, areaId: 'fixture-salem', listingId: (targetKind === 'player' ? publicPlayer : publicPod).listingId, publicationRevision: 1 },
      mode, privateLabel: 'Alice private', text: 'Would you like to play?', ...(senderKind === 'pod' ? { representationLabel: 'Alice chosen Pod' } : {}), ...(mode === 'planned' ? { plan: f.plans.alice } : {}) };
    const beforePreview = f.db.calls.length;
    const preview = await service.preview('nearby-alice', f.accounts.alice, body);
    assert.equal(preview.data.preview.mode, mode); assert.ok(f.db.calls.slice(beforePreview).every(call => call.method === 'GET'));
    // Count the complete storage cost, including enrollment and the response.
    // These are regression ceilings on a fresh fixture, not latency goals.
    const measured = senderKind === 'pod' && targetKind === 'pod' && mode === 'planned';
    const start = f.db.calls.length;
    const sent = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
    const afterSend = f.db.calls.length;
    if (measured) assert.ok(afterSend - start <= 339, 'planned Pod send used ' + (afterSend - start) + ' storage calls');
    assert.equal(sent.status, 'pending'); assert.equal(sent.canReply, false);
    assert.equal(JSON.stringify(sent).includes('Secret home address'), false);
    let opened = (await service.accept('nearby-bob', f.accounts.bob, { id: sent.id, expectedRevision: 1, operationId: 'accept_flow_' + number })).data.request;
    const afterAccept = f.db.calls.length;
    if (measured) assert.ok(afterAccept - afterSend <= 286, 'planned Pod accept used ' + (afterAccept - afterSend) + ' storage calls');
    assert.equal(opened.status, 'accepted'); assert.equal(opened.canReply, true);
    opened = (await service.reply('nearby-alice', f.accounts.alice, { id: sent.id, expectedRevision: 2, operationId: 'reply_flow_' + number, text: 'My sender reply.' })).data.request;
    if (measured) assert.ok(f.db.calls.length - afterAccept <= 286, 'planned Pod reply used ' + (f.db.calls.length - afterAccept) + ' storage calls');
    assert.equal(opened.replies[0].text, 'My sender reply.');
    opened = (await service.decline('nearby-bob', f.accounts.bob, { id: sent.id, expectedRevision: 3, operationId: 'decline_flow_' + number })).data.request;
    assert.equal(opened.status, 'declined'); assert.equal(opened.canReply, false);
    assert.deepEqual((await service.send('nearby-alice', f.accounts.alice, body)).data.request, (await service.open('nearby-alice', f.accounts.alice, { id: sent.id })).data.request);
  }
  assert.equal(await f.profiles.read(f.accounts.alice), null);
  const source = await f.registry.resolvePublished(f.plans.alice.podId, f.plans.alice.planId, undefined, true);
  assert.equal(source.entry.revision, 1); assert.equal(source.entry.attendance, undefined);
});

test('a personal planned send hides the plan if its host identity closes after saving', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob);
  const body = { ...input, requestId: 'late_plan_identity', mode: 'planned', plan: f.plans.alice,
    target: { ...input.target, listingId: target.listingId, publicationRevision: target.revision } };
  const save = f.registry.saveNearbyRequest.bind(f.registry);
  f.registry.saveNearbyRequest = async (...args) => {
    const saved = await save(...args);
    await f.competitions.eraseAccount(f.accounts.alice);
    return saved;
  };
  const view = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
  assert.equal(view.status, 'unavailable');
  assert.equal(view.plan, null);
  assert.equal(view.recipientLabel, null);
  assert.equal(view.initial.text, body.text);
});

test('exact send, accept and reply still check late Pod changes and blocks before returning private data', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.pod.listings.read(f.pods.bob.id);
  const body = { ...input, requestId: 'late_response_checks', mode: 'planned', plan: f.plans.alice,
    sender: { kind: 'pod', podId: f.pods.alice.id }, representationLabel: 'Alice chosen Pod',
    target: { kind: 'pod', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: 1 } };
  const id = nearbyRequestIdFor(f.accounts.alice, body.requestId);
  const existing = f.history.existingAccount.bind(f.history), read = f.store.read.bind(f.store);
  const blocks = new MeetupInvitationBlocks(f.store);
  const a = ['nearby-alice', f.accounts.alice], b = ['nearby-bob', f.accounts.bob];
  const send = () => service.send(...a, body);
  const accept = () => service.accept(...b, { id, expectedRevision: 1, operationId: 'late_response_accept' });
  const reply = () => service.reply(...a, { id, expectedRevision: 2, operationId: 'late_response_reply', text: 'A single reply' });
  for (const [act, changed, revision] of [[send, 'alice', 1], [accept, 'bob', 2], [reply, null, 3]]) {
    let visits = 0, late = false;
    f.history.existingAccount = async subject => {
      const account = await existing(subject);
      if (++visits === 3) {
        late = true;
        if (!changed) await blocks.block(f.accounts.bob, f.accounts.alice, 'Blocked');
      }
      return account;
    };
    f.store.read = async path => {
      const value = await read(path);
      return late && changed && path === 'competitions/pods/' + f.pods[changed].id + '/version.json' ? value + 1 : value;
    };
    await assert.rejects(act(), { code: 'NEARBY_REQUEST_UNAVAILABLE' });
    assert.ok(late);
    f.history.existingAccount = existing;
    f.store.read = read;
    assert.equal((await f.requests.read(id)).revision, revision);
    const retried = (await act()).data.request;
    assert.equal(retried.revision, revision);
    if (!changed) {
      assert.equal(retried.status, 'unavailable');
      assert.equal(retried.plan, null);
      assert.deepEqual(retried.replies.map(row => row.text), ['A single reply']);
    }
  }
});

test('a send returning a later receipt checks its current state before showing the conversation', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob);
  const body = { ...input, requestId: 'later_send_receipt', target: { ...input.target,
    listingId: target.listingId, publicationRevision: target.revision } };
  const save = f.registry.saveNearbyRequest.bind(f.registry);
  f.registry.saveNearbyRequest = async (...args) => {
    const sent = await save(...args);
    const accepted = await f.requests.commit(sent.id, f.requests.prepareChange(sent, 'recipient',
      { operation: 'accept', operationId: 'concurrent_accept', expectedRevision: 1 }, 1001));
    await f.registry.closeAuthor(f.accounts.bob);
    return accepted;
  };
  const view = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
  assert.equal(view.revision, 2);
  assert.equal(view.status, 'unavailable');
  assert.equal(view.canReply, false);
  assert.equal(view.recipientLabel, null);
});

test('native final account wait cannot release cached peer messages after peer erasure', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob), body = { ...input, requestId: 'late_final_account_001', privateLabel: 'Alice private',
    target: { kind: 'player', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } };
  const sent = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
  await service.accept('nearby-bob', f.accounts.bob, { id: sent.id, expectedRevision: 1, operationId: 'late_account_accept_1' });
  const entered = gate(), released = gate(), original = f.history.existingAccount.bind(f.history); let count = 0;
  t.after(() => released.resolve());
  f.history.existingAccount = async subject => { const account = await original(subject); if (subject === 'nearby-bob' && ++count === 3) { entered.resolve(); await released.promise; } return account; };
  const opening = service.open('nearby-bob', f.accounts.bob, { id: sent.id }), rejected = assert.rejects(opening);
  await entered.promise;
  for (let tries = 0; tries < 12; tries++) if ((await f.registry.eraseAuthor(f.accounts.alice, { limit: 20 })).erased) break;
  released.resolve(); await rejected;
});

for (const blocker of ['alice', 'bob']) test(`native final account wait rejects cached shared messages after ${blocker} blocks the peer`, async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob), body = { ...input, requestId: 'late_block_account_' + blocker, privateLabel: 'Alice private',
    target: { kind: 'player', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } };
  const sent = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
  await service.accept('nearby-bob', f.accounts.bob, { id: sent.id, expectedRevision: 1, operationId: 'late_block_accept_1' });
  const entered = gate(), released = gate(), original = f.history.existingAccount.bind(f.history); let count = 0;
  t.after(() => released.resolve());
  f.history.existingAccount = async subject => { const account = await original(subject); if (subject === 'nearby-bob' && ++count === 3) { entered.resolve(); await released.promise; } return account; };
  const opening = service.open('nearby-bob', f.accounts.bob, { id: sent.id }), rejected = assert.rejects(opening, { code: 'NEARBY_REQUEST_UNAVAILABLE' });
  await entered.promise;
  await service.block('nearby-' + blocker, f.accounts[blocker], { id: sent.id });
  released.resolve(); await rejected;
  const fresh = (await service.open('nearby-bob', f.accounts.bob, { id: sent.id })).data.request;
  assert.equal(fresh.status, 'unavailable'); assert.equal(fresh.initial, null);
});

test('plan confirmation catches author closure after taking the first post-revision snapshot', async t => {
  const { store } = await fixture(t), registry = new PodGroupRegistry({ store, now: () => 1000 });
  const scope = { kind: 'meetup', podId: 'pod_host', ownerId: sender.accountId, createRequestId: 'closing_plan_author' };
  const staged = await registry.stage(scope, { title: 'Planned', startsAt: 20000, timeZone: 'America/Los_Angeles',
    place: { kind: 'private-area', label: 'Private' }, status: 'scheduled' }, { id: 'member_host', epoch: 0 });
  await registry.publish(scope, staged.revision);
  const { placement } = await registry.resolvePublished(scope.podId, staged.id, undefined, true);
  const read = store.read.bind(store);
  let revised = false, closed = false;
  store.read = async path => {
    const value = await read(path);
    if (path.endsWith('/revision.json')) revised = true;
    if (revised && !closed && path.startsWith('pod-group-registry-v1/author_') && path.endsWith('/head.json')) {
      closed = true;
      await registry.closeAuthor(scope.ownerId);
    }
    return value;
  };
  await assert.rejects(registry.confirmNearbyPlan({ scope, placement, revision: staged.revision }), { code: 'GROUP_REGISTRY_CLOSED' });
  assert.equal(closed, true);
});

test('planned requests read the full meetup once per action and reject a revision change before retry', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const plan = f.plans.alice, target = await f.pod.listings.read(f.pods.bob.id);
  const body = { ...input, requestId: 'planned_single_read', mode: 'planned', plan,
    sender: { kind: 'pod', podId: plan.podId }, representationLabel: 'Alice chosen Pod',
    target: { kind: 'pod', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } };
  const source = await f.registry.resolvePublished(plan.podId, plan.planId, undefined, true);
  const entry = '/pod-group-v1/' + plan.podId + '/entries/' + source.placement.key + '.json';
  const id = nearbyRequestIdFor(f.accounts.alice, body.requestId), original = f.store.fetch;
  let reads = 0, writes = 0;
  f.store.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    if (path === entry && options.method !== 'PUT' && !options.headers?.['x-firebase-etag']) reads++;
    if (path === '/' + nearbyRequestPath(id) && options.method === 'PUT' && ++writes === 2) {
      await f.registry.revise(source.scope, { requestId: 'planned_cancel_retry', expectedRevision: plan.planRevision,
        content: { ...source.entry.content, status: 'cancelled' } }, source.placement);
      return new Response(null, { status: 412 });
    }
    return original(url, options);
  };
  assert.equal((await service.send('nearby-alice', f.accounts.alice, body)).data.request.status, 'pending');
  assert.equal(reads, 1);
  await assert.rejects(service.accept('nearby-bob', f.accounts.bob, { id, expectedRevision: 1, operationId: 'accept_plan_retry' }),
    { code: 'NEARBY_REQUEST_UNAVAILABLE' });
  assert.equal(writes, 2);
  assert.equal(reads, 2);
  assert.equal((await f.requests.read(id)).status, 'pending');
  const opened = (await service.open('nearby-bob', f.accounts.bob, { id })).data.request;
  assert.equal(opened.status, 'unavailable');
  assert.equal(opened.plan, null);
  assert.equal(reads, 3);
});

test('inbox authorizes a compact card once at release and never exposes a withdrawn peer', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.pod.listings.read(f.pods.bob.id), plan = f.plans.alice;
  const body = { ...input, requestId: 'private_inbox_card', mode: 'planned', plan,
    sender: { kind: 'pod', podId: plan.podId }, representationLabel: 'Private host label',
    target: { kind: 'pod', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } };
  const { id } = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
  const list = () => service.pending('nearby-bob', f.accounts.bob, { limit: 8 });
  const start = f.db.calls.length;
  const page = (await list()).data;
  assert.deepEqual(page.requests, [{ id, revision: 1, role: 'recipient', status: 'pending', mode: 'planned',
    senderLabel: body.representationLabel, recipientLabel: target.displayName, createdAt: 1000 }]);
  const calls = f.db.calls.slice(start);
  assert.ok(calls.every(call => call.method === 'GET'));
  assert.ok(calls.length <= 99, 'one planned request summary used ' + calls.length + ' storage calls');

  // A block may land while the final plan read is in flight, in either direction.
  const confirm = f.registry.confirmNearbyPlan.bind(f.registry), blocks = new MeetupInvitationBlocks(f.store);
  for (const [owner, peer] of [[f.accounts.alice, f.accounts.bob], [f.accounts.bob, f.accounts.alice]]) {
    f.registry.confirmNearbyPlan = async witness => {
      const result = await confirm(witness);
      await blocks.block(owner, peer, 'Private block');
      return result;
    };
    await assert.rejects(list(), { code: 'NEARBY_REQUEST_UNAVAILABLE' });
    const [block] = await blocks.list(owner);
    await blocks.unblock(owner, block.id);
  }
  f.registry.confirmNearbyPlan = confirm;

  // A change in the host Pod during the other Pod's read cannot reuse old ownership.
  const observe = f.competitions.observeScope.bind(f.competitions);
  let changed = false;
  const read = f.store.read.bind(f.store);
  f.store.read = async path => {
    const value = await read(path);
    if (path === 'competitions/pods/' + f.pods.bob.id + '/version.json') changed = true;
    if (changed && path === 'competitions/pods/' + plan.podId + '/version.json') return value + 1;
    return value;
  };
  f.competitions.observeScope = async (kind, podId) => {
    const value = await observe(kind, podId);
    return changed && podId === plan.podId ? { ...value, version: value.version + 1 } : value;
  };
  const stale = (await list()).data.requests[0];
  assert.equal(changed, true);
  assert.equal(stale.status, 'unavailable');
  assert.equal(stale.senderLabel, null);
  f.store.read = read;
  f.competitions.observeScope = observe;

  // Close the sender after the page is prepared, during the viewer's final account check.
  const existing = f.history.existingAccount.bind(f.history);
  let visits = 0;
  f.history.existingAccount = async subject => {
    const current = await existing(subject);
    if (subject === 'nearby-bob' && ++visits === 3) await f.registry.closeAuthor(f.accounts.alice);
    return current;
  };
  const hidden = (await list()).data;
  assert.equal(visits, 4);
  assert.deepEqual(hidden.requests, [{ ...page.requests[0], status: 'unavailable', senderLabel: null }]);
  assert.ok(!JSON.stringify(hidden).includes(body.representationLabel));
  await f.registry.closeAuthor(f.accounts.bob);
  await assert.rejects(list(), { code: 'GROUP_REGISTRY_CLOSED' });
});

test('an ordinary request list rechecks the peer registration after the last block read', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob);
  await service.send('nearby-alice', f.accounts.alice, { ...input,
    target: { ...input.target, listingId: target.listingId, publicationRevision: target.revision } });
  const between = service.blocks.between.bind(service.blocks);
  let visits = 0;
  service.blocks.between = async (...args) => {
    const blocked = await between(...args);
    if (++visits === 2) await f.registry.closeAuthor(f.accounts.alice);
    return blocked;
  };
  const result = await service.pending('nearby-bob', f.accounts.bob, { limit: 8 });
  assert.equal(visits, 2);
  assert.equal(result.data.requests[0].status, 'unavailable');
  assert.equal(result.data.requests[0].senderLabel, null);
});

test('one inbox page shares a matching meetup but rechecks publication for every request', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob), items = [];
  for (const requestId of ['same_plan_first', 'same_plan_second']) {
    const body = { ...input, requestId, mode: 'planned', plan: f.plans.alice,
      target: { ...input.target, listingId: target.listingId, publicationRevision: target.revision } };
    const { id } = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
    items.push(nearbyRequestReferences(await f.requests.read(id)).find(ref => ref.role === 'recipient'));
  }
  // Put both real references on one page regardless of their random bucket keys.
  f.registry.listNearbyRequests = async owner => {
    assert.equal(owner, f.accounts.bob);
    return { items, nextCursor: null };
  };
  const list = () => service.pending('nearby-bob', f.accounts.bob, { limit: 8 });
  const resolve = f.registry.resolvePublished.bind(f.registry), confirm = f.registry.confirmNearbyPlan.bind(f.registry);
  let reads = 0, checks = 0;
  f.registry.resolvePublished = (...args) => { reads++; return resolve(...args); };
  f.registry.confirmNearbyPlan = witness => ++checks === 2 ? false : confirm(witness);
  const result = (await list()).data.requests;
  assert.deepEqual(result.map(value => value.status), ['pending', 'unavailable']);
  assert.equal(result[1].senderLabel, null);
  assert.equal(reads, 1);
  assert.deepEqual((await list()).data.requests.map(value => value.status), ['pending', 'pending']);
  assert.equal(reads, 2);

  // The request revision does not change when its linked meetup is cancelled.
  const source = await resolve(f.plans.alice.podId, f.plans.alice.planId, undefined, true);
  const between = service.blocks.between.bind(service.blocks);
  let visits = 0;
  service.blocks.between = async (...args) => {
    const blocked = await between(...args);
    if (++visits === 3) await f.registry.revise(source.scope, { requestId: 'cancel_during_final_block',
      expectedRevision: source.entry.revision, content: { ...source.entry.content, status: 'cancelled' } }, source.placement);
    return blocked;
  };
  await assert.rejects(list(), { code: 'NEARBY_REQUEST_UNAVAILABLE' });
  assert.equal(visits, 3);
});

test('represented host version is checked after the recipient and a different earlier version still denies access', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const host = f.pods.alice.id, recipient = f.pods.bob.id, target = await f.pod.listings.read(recipient);
  const body = { ...input, requestId: 'check_host_last', mode: 'planned', plan: f.plans.alice,
    sender: { kind: 'pod', podId: host }, representationLabel: 'Alice chosen Pod',
    target: { kind: 'pod', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } };
  const { id } = (await service.send('nearby-alice', f.accounts.alice, body)).data.request;
  const open = () => service.open('nearby-bob', f.accounts.bob, { id });
  const read = f.store.read.bind(f.store), visited = [];
  let changed = false;
  f.store.read = async path => {
    const value = await read(path);
    if (path.endsWith('/id.json') && path.startsWith('competitions/pods/')) visited.push(path.split('/')[2]);
    if (path === 'competitions/pods/' + host + '/version.json' && changed) return value + 1;
    if (path === 'competitions/pods/' + recipient + '/version.json') changed = true;
    return value;
  };
  await assert.rejects(open(), { code: 'NEARBY_REQUEST_UNAVAILABLE' });
  assert.deepEqual(visited, [recipient, host]);
  f.store.read = read;
  const owner = service.pods.ownerWitness.bind(service.pods);
  service.pods.ownerWitness = async (...args) => {
    const result = await owner(...args);
    return result.podId === host ? { ...result, version: result.version + 1 } : result;
  };
  await assert.rejects(open(), { code: 'NEARBY_REQUEST_UNAVAILABLE' });
});

test('planned Pod preview shares adjacent directory reads but checks the host again after plan I/O', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const target = await f.profiles.read(f.accounts.bob);
  const preview = () => service.preview('nearby-alice', f.accounts.alice, { ...input, requestId: 'planned_directory_001',
    sender: { kind: 'pod', podId: f.pods.alice.id }, representationLabel: 'Alice chosen Pod', mode: 'planned', plan: f.plans.alice,
    target: { kind: 'player', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } });
  const directory = f.competitions.directory.bind(f.competitions);
  let reads = 0, closed = false;
  f.competitions.directory = async () => {
    reads++;
    const value = await directory();
    if (closed) value.deletedScopes[f.pods.alice.id] = true;
    return value;
  };
  assert.equal((await preview()).data.preview.mode, 'planned');
  // Only the first observation reads the body. Both still check the owner and current host.
  assert.equal(reads, 5);
  const resolve = f.registry.resolvePublished.bind(f.registry);
  f.registry.resolvePublished = async (...args) => { const result = await resolve(...args); closed = true; return result; };
  reads = 0;
  await assert.rejects(preview(), { status: 404 });
  assert.equal(reads, 3);
});

test('native planned preview rechecks original host after an awaited canonical plan read', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const invitation = await f.competitions.invite(f.accounts.alice, 'pod', f.pods.alice.id);
  const joined = await f.competitions.joinPod(f.accounts.bob, invitation.token, { displayName: 'Bob successor' });
  const member = joined.members.find(row => row.name === 'Bob successor');
  await f.competitions.podMemberAction(f.accounts.alice, f.pods.alice.id, { action: 'admin', targetId: member.id, enabled: true });
  const entered = gate(), released = gate(), original = f.registry.resolvePublished.bind(f.registry); let held = false;
  t.after(() => released.resolve());
  f.registry.resolvePublished = async (...args) => { const plan = await original(...args); if (!held && args[1] === f.plans.alice.planId) { held = true; entered.resolve(); await released.promise; } return plan; };
  const target = await f.profiles.read(f.accounts.bob);
  const previewing = service.preview('nearby-alice', f.accounts.alice, { ...input, requestId: 'late_plan_host_001', privateLabel: 'Alice private', mode: 'planned', plan: f.plans.alice,
    target: { kind: 'player', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: target.revision } });
  const rejected = assert.rejects(previewing);
  await entered.promise;
  await f.competitions.podMemberAction(f.accounts.alice, f.pods.alice.id, { action: 'leave' });
  released.resolve(); await rejected;
});

for (const action of ['send', 'open', 'accept', 'accept retry']) test('planned ' + action + ' honors a restriction applied during its last checks', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), podId = f.pods.alice.id;
  const invitation = await f.competitions.invite(f.accounts.alice, 'pod', podId);
  const joined = await f.competitions.joinPod(f.accounts.dave, invitation.token, { displayName: 'Host' });
  const memberId = joined.members.find(row => row.name === 'Host').id;
  const scope = { kind: 'meetup', podId, ownerId: f.accounts.dave, createRequestId: 'late_restriction_plan' };
  const staged = await f.registry.stage(scope, { title: 'Scheduled', startsAt: 20000, timeZone: 'America/Los_Angeles',
    place: { kind: 'private-area', label: 'Restricted' }, status: 'scheduled' }, { id: memberId, epoch: 0 });
  await f.registry.publish(scope, staged.revision);
  const plan = { podId, planId: staged.id, planRevision: staged.revision };
  const options = { accountHistory: f.history, competitions: f.competitions, registry: f.registry };
  const service = createNearbyRequestService({ ...options, appEnv: 'test', podPrivacyReady: true, now: () => 1000,
    manifest: { ...f.requestManifest, plans: [{ podId, planId: staged.id }] } });
  const access = new PodScopedChallengeAccess(options);
  const policy = (await access.restriction('nearby-alice', f.accounts.alice, { podId, memberId })).data;
  const target = await f.profiles.read(f.accounts.bob);
  const body = { ...input, mode: 'planned', plan, target: { ...input.target, listingId: target.listingId, publicationRevision: target.revision } };
  const id = nearbyRequestIdFor(f.accounts.dave, body.requestId);
  const send = () => service.send('nearby-dave', f.accounts.dave, body);
  const open = () => service.open('nearby-bob', f.accounts.bob, { id });
  const accept = () => service.accept('nearby-bob', f.accounts.bob, { id, expectedRevision: 1, operationId: 'late_accept_001' });
  if (action !== 'send') await send();
  const before = await f.competitions.observeScope('pod', podId);
  const prior = await f.store.read(nearbyRequestPath(id));
  let restricted = false, writes = 0;
  const restrict = async () => {
    await access.restriction('nearby-alice', f.accounts.alice, { podId, memberId, enabled: true, expectedRevision: policy.revision });
    restricted = true;
  };
  if (action === 'accept retry') {
    const original = f.store.fetch;
    f.store.fetch = async (url, options) => {
      if (new URL(url).pathname !== '/' + nearbyRequestPath(id)) return original(url, options);
      if (options.method === 'PUT' && ++writes === 1) return new Response(null, { status: 412 });
      const response = await original(url, options);
      if (writes === 1 && !restricted && options.headers['x-firebase-etag']) await restrict();
      return response;
    };
  } else {
    const original = f.registry.confirmNearbyPlan.bind(f.registry);
    let calls = 0;
    f.registry.confirmNearbyPlan = async witness => {
      const confirmed = await original(witness);
      // Send also checks the plan before registering either side.
      if (++calls === (action === 'send' ? 3 : 2)) await restrict();
      return confirmed;
    };
  }
  const perform = { send, open, accept, 'accept retry': accept }[action];
  await assert.rejects(perform(), { code: 'NEARBY_REQUEST_UNAVAILABLE' });
  assert.equal(restricted, true);
  if (action === 'accept retry') assert.equal(writes, 1);
  const after = await f.competitions.observeScope('pod', podId);
  assert.equal(after.version, before.version);
  assert.equal(after.members[memberId].status, 'active');
  assert.deepEqual(await f.store.read(nearbyRequestPath(id)), prior);
  if (action !== 'send') {
    const view = (await open()).data.request;
    assert.equal(view.initial, null);
    assert.equal(view.canAccept, false);
    assert.equal(view.plan, null);
  }
});

async function mounted(t, f, overrides = {}, omitManifest = false, requestOnly = false) {
  const { createRealtimeServer } = await import('../src/app.js');
  let verifications = 0;
  const options = { appEnv: 'test', now: () => 1000, autoRecoverRooms: false, durableRecoveryEnabled: false, ledger: new MemoryPlaytestLedger(),
    accountHistory: f.history, competitions: f.competitions, competitionEraser: f.competitions,
    podContentPrivacy: { registry: f.registry, setups: new TrackerSetupStore({ store: f.store, authorize: () => false }) },
    accountVerifier: { verify: async subject => { verifications++; return { providerSubject: subject }; } },
    nearbyTestManifest: { accounts: f.manifest.accounts, areas: f.manifest.areas }, nearbyPodTestManifest: f.manifest,
    nearbyRequestTestManifest: f.requestManifest, ...overrides };
  if (omitManifest) delete options.nearbyRequestTestManifest;
  if (requestOnly) { delete options.nearbyTestManifest; delete options.nearbyPodTestManifest; }
  const app = createRealtimeServer(options); await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { app.closePrivateChallengeLive(); app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); });
  const call = async (path, { method, subject = 'alice', body, headers = {}, contentType = 'application/json' } = {}) => {
    const response = await fetch('http://127.0.0.1:' + app.server.address().port + path, { method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: { authorization: 'Bearer nearby-' + subject, 'x-account-target': f.accounts[subject], ...(body === undefined ? {} : { 'content-type': contentType }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text(); return { status: response.status, text, data: text ? JSON.parse(text) : null, headers: response.headers };
  };
  return { call, verifications: () => verifications };
}

test('Nearby participants can open one saved request after storage reorders the role hashes', async t => {
  const f = await appFixture(t), app = await mounted(t, f), base = '/api/community/nearby/requests';
  const profile = await f.profiles.read(f.accounts.bob);
  const body = { ...input, target: { ...input.target, listingId: profile.listingId, publicationRevision: profile.revision } };
  const sent = await app.call(base + '/send', { body });
  assert.equal(sent.status, 200);
  const { id } = sent.data.data.request, path = nearbyRequestPath(id);
  // A JSON object can be returned recipient-first even though sender was
  // serialized first when the original intent was committed.
  await f.store.update(path, row => ({ ...row, fingerprints: {
    recipient: row.fingerprints.recipient, sender: row.fingerprints.sender,
  } }));
  assert.deepEqual(Object.keys(f.db.read(path).fingerprints), ['recipient', 'sender']);
  const before = f.db.calls.length;
  for (const subject of ['alice', 'bob', 'carol', 'dave']) {
    const list = await app.call(base + '/pending', { subject, body: { limit: 8, cursor: null } });
    assert.equal(list.status, 200, list.text);
    const actor = subject === 'alice' || subject === 'bob';
    assert.deepEqual(list.data.data.requests.map(row => row.id), actor ? [id] : []);
    if (!actor) continue;
    const opened = await app.call(base + '/open', { subject, body: { id } });
    assert.equal(opened.status, 200);
    assert.equal(opened.data.data.request.initial.text, input.text);
    assert.equal(opened.data.data.request.plan, null);
  }
  assert.ok(f.db.calls.slice(before).every(call => call.method === 'GET'));
});

test('a reordered Nearby record still rejects a changed fingerprint after sender erasure', async t => {
  const f = await fixture(t), original = point();
  await f.requests.commit(original.id, await f.requests.prepareSend(original));
  await f.requests.erase(nearbyRequestReferences(original)[0]);
  const row = f.db.read(nearbyRequestPath(original.id));
  row.fingerprints = { recipient: row.fingerprints.recipient, sender: row.fingerprints.sender };
  const survivor = decodeNearbyRequest(row);
  assert.equal(survivor.actors.sender, null);
  assert.equal(survivor.initial, null);
  assert.deepEqual(Object.keys(survivor.fingerprints), ['sender', 'recipient']);
  row.fingerprints.sender = '0'.repeat(64);
  assert.throws(() => decodeNearbyRequest(row), { code: 'NEARBY_REQUEST_STORAGE' });
});

test('mounted request capability, preview, send, pending, accept, reply, decline and block form a complete private path', async t => {
  const f = await appFixture(t), app = await mounted(t, f), base = '/api/community/nearby/requests';
  assert.equal((await app.call(base + '/capability')).status, 200);
  const profile = await f.profiles.read(f.accounts.bob), body = { ...input, requestId: 'mounted_complete_001', privateLabel: 'Alice private',
    target: { kind: 'player', areaId: 'fixture-salem', listingId: profile.listingId, publicationRevision: profile.revision } };
  const preview = await app.call(base + '/preview', { body }); assert.equal(preview.status, 200, preview.text);
  const sent = await app.call(base + '/send', { body }); assert.equal(sent.status, 200, sent.text);
  const request = sent.data.data.request; assert.equal(sent.headers.get('cache-control'), 'no-store');
  assert.equal((await app.call(base + '/pending', { subject: 'bob', body: { limit: 8, cursor: null } })).status, 200);
  assert.equal((await app.call(base + '/open', { subject: 'bob', body: { id: request.id } })).status, 200);
  const accepted = await app.call(base + '/accept', { subject: 'bob', body: { id: request.id, expectedRevision: 1, operationId: 'mounted_accept_001' } }); assert.equal(accepted.status, 200, accepted.text);
  const replied = await app.call(base + '/reply', { body: { id: request.id, expectedRevision: 2, operationId: 'mounted_reply_001', text: 'My private reply.' } }); assert.equal(replied.status, 200, replied.text);
  const declined = await app.call(base + '/decline', { subject: 'bob', body: { id: request.id, expectedRevision: 3, operationId: 'mounted_decline_001' } }); assert.equal(declined.status, 200, declined.text);
  const blocked = await app.call(base + '/block', { subject: 'bob', body: { id: request.id } }); assert.equal(blocked.status, 200, blocked.text);
  assert.equal(JSON.stringify(replied.data).includes('acct_'), true); // only the existing own target envelope
  assert.equal(JSON.stringify(replied.data.data).includes('acct_'), false);
  assert.equal(JSON.stringify(replied.data.data).includes('Secret home address'), false);
});

test('personal and Pod-host invitations to individual guests share capacity and revoke only pending admission', async t => {
  const f = await appFixture(t), nearby = '/api/community/nearby/requests', seats = '/api/community/external-attendance';
  const options = { podConversationEnabled: true, externalAttendanceTestManifest: { accounts: f.manifest.accounts } };
  const disabled = await mounted(t, f, options);
  const app = await mounted(t, f, { ...options, nearbyPlannedAttendanceTestEnabled: true });
  const plan = f.plans.alice, discussions = '/api/competitions/pods/' + plan.podId + '/conversation';
  const hostPath = discussions + '/plans/' + plan.planId + '/attendance/';
  const post = (path, subject, body, server = app) => server.call(path, { subject, body });
  const success = response => {
    assert.equal(response.status, 200, response.text);
    return response.data.data;
  };
  const host = (path, body) => post(hostPath + path, 'alice', { targetAccountId: f.accounts.alice, externalAttendance: true, ...body });
  const guest = (path, subject, inviteId, body) => post(seats + '/' + path, subject, { inviteId, ...body });
  const logistics = 'Private room directions';
  success(await host('change', { operation: 'configure', termsRevision: 0, expectedVersion: 0, requestId: 'bridge_configure', capacity: 1, logistics }));
  const representingPod = { sender: { kind: 'pod', podId: plan.podId }, representationLabel: 'Alice as Pod' };
  const targetPod = await f.pod.listings.read(f.pods.bob.id);
  const podInvite = success(await post(nearby + '/send', 'alice', { ...input, ...representingPod, requestId: 'bridge_send_to_pod',
    mode: 'planned', plan, target: { ...input.target, kind: 'pod', listingId: targetPod.listingId, publicationRevision: targetPod.revision } })).request;
  const podAccept = success(await post(nearby + '/accept', 'bob', {
    id: podInvite.id, expectedRevision: podInvite.revision, operationId: 'bridge_accept_target_pod',
  })).request;
  assert.equal(podAccept.status, 'accepted');
  assert.equal(podAccept.canCheckGameSeats, undefined);
  assert.equal((await guest('open', 'bob', podInvite.id)).status, 404);
  const recipients = [], references = new Set();
  for (const subject of ['bob', 'carol']) {
    const profile = await f.profiles.read(f.accounts[subject]);
    const sent = success(await post(nearby + '/send', 'alice', { ...input, ...(subject === 'carol' ? representingPod : {}), requestId: 'bridge_send_' + subject,
      mode: 'planned', plan, target: { ...input.target, listingId: profile.listingId, publicationRevision: profile.revision } })).request;
    assert.equal(sent.canCheckGameSeats, undefined);
    assert.equal((await guest('open', subject, sent.id)).status, 404);
    const accepted = success(await post(nearby + '/accept', subject, { id: sent.id, expectedRevision: sent.revision, operationId: 'bridge_accept_' + subject })).request;
    assert.equal(accepted.canCheckGameSeats, true);
    assert.equal((await post(seats + '/open', subject, { inviteId: sent.id }, disabled)).status, 404);
    const denied = await guest('open', 'dave', sent.id);
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get('x-guest-seat-reference'), null);
    const initial = await guest('open', subject, sent.id);
    assert.equal(initial.headers.get('x-guest-seat-reference'), null);
    const open = success(initial);
    assert.deepEqual(open.seat, { state: 'none', version: 0 });
    assert.equal(open.logistics, null);
    assert.deepEqual(Object.keys(open.meetup).sort(), ['revision', 'startsAt', 'timeZone', 'title']);
    assert.equal((await app.call('/api/competitions/pod/' + plan.podId, { subject })).status, 403);
    const asked = await guest('change', subject, sent.id, { operation: 'request', termsRevision: open.termsRevision,
      expectedVersion: 0, requestId: 'bridge_ask_' + subject });
    const pending = success(asked);
    const reference = asked.headers.get('x-guest-seat-reference');
    assert.match(reference, /^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/);
    assert.equal(asked.headers.get('cache-control'), 'no-store');
    assert.equal((await guest('open', subject, sent.id)).headers.get('x-guest-seat-reference'), reference);
    assert.deepEqual(Object.keys(pending).sort(), ['logistics', 'meetup', 'seat', 'status', 'termsRevision']);
    assert.equal(asked.text.includes('external_'), false);
    references.add(reference);
    assert.equal(pending.seat.state, 'requested'); assert.equal(pending.logistics, null);
    recipients.push(accepted);
  }
  const hostState = success(await host('state', {}));
  assert.equal(hostState.occupied, 0);
  assert.equal(hostState.requests.length, 2);
  assert.equal(references.size, 2);
  for (const row of hostState.requests) assert.ok(references.has(row.externalId.slice(-12).toUpperCase().match(/.{4}/g).join('-')));
  const first = hostState.requests.find(seat => seat.externalId === externalAttendanceId(f.accounts.carol, plan.planId));
  const second = hostState.requests.find(seat => seat.externalId === externalAttendanceId(f.accounts.bob, plan.planId));
  assert.ok(first && second);
  const confirm = seat => host('change', { operation: 'confirm', termsRevision: hostState.termsRevision,
    expectedVersion: seat.version, externalId: seat.externalId, requestId: 'bridge_confirm_' + seat.externalId.slice(-12) });
  const confirmed = success(await confirm(first));
  assert.equal(confirmed.occupied, 1);
  assert.deepEqual(success(await confirm(first)), confirmed);
  const full = await confirm(second);
  assert.equal(full.data.error?.code, 'GROUP_CONTENT_ATTENDANCE_FULL', full.text);
  const state = await Promise.all(recipients.map((request, index) => guest('open', ['bob', 'carol'][index], request.id).then(success)));
  let waiting;
  for (let index = 0; index < recipients.length; index++) {
    const request = recipients[index], subject = ['bob', 'carol'][index];
    const declined = success(await post(nearby + '/decline', subject, { id: request.id, expectedRevision: request.revision, operationId: 'bridge_decline_' + subject })).request;
    assert.equal(declined.canCheckGameSeats, true);
    if (state[index].seat.state === 'confirmed') {
      const seated = await guest('open', subject, request.id);
      assert.equal(seated.headers.get('x-guest-seat-reference'), null);
      assert.equal(success(seated).logistics, logistics);
      const exit = { operation: 'withdraw', termsRevision: state[index].termsRevision,
        expectedVersion: state[index].seat.version, requestId: 'bridge_withdraw_' + subject };
      const withdrawn = success(await guest('change', subject, request.id, exit));
      assert.deepEqual(withdrawn, { status: 'withdraw-only', meetup: null, logistics: null,
        termsRevision: exit.termsRevision, seat: { state: 'withdrawn', version: exit.expectedVersion + 1 } });
      assert.deepEqual(success(await guest('change', subject, request.id, exit)), withdrawn);
      assert.equal((await guest('open', subject, request.id)).status, 404);
    } else {
      waiting = { subject, id: request.id };
      assert.deepEqual(success(await guest('open', subject, request.id)), { status: 'withdraw-only',
        meetup: null, logistics: null, termsRevision: state[index].termsRevision, seat: state[index].seat });
    }
  }
  assert.equal((await confirm(second)).status, 409);
  const stopped = success(await host('state', {}));
  assert.equal(stopped.occupied, 0);
  assert.deepEqual(stopped.requests, []);

  const beforeEdit = await f.registry.resolvePublished(plan.podId, plan.planId, undefined, true);
  const edited = await app.call(discussions + '/entries/' + plan.planId, { method: 'PATCH', body: {
    targetAccountId: f.accounts.alice, expectedRevision: plan.planRevision, requestId: 'bridge_edit_title',
    content: { ...beforeEdit.entry.content, title: 'Updated title, same seat terms' },
  } });
  assert.equal(edited.status, 200, edited.text);
  const pod = await f.competitions.observeScope('pod', plan.podId);
  const currentHost = pod.members[beforeEdit.attendanceHost.id];
  const authority = { version: pod.version, hostId: currentHost.id, hostIdentity: currentHost.identityId, viewerId: currentHost.id,
    members: new Map([[currentHost.id, beforeEdit.attendanceHost.epoch]]), externalEnabled: true };
  // A consent observation from before the title edit must still fail inside the canonical write.
  await assert.rejects(f.registry.changePlanAttendance(beforeEdit, authority, { operation: 'confirm', termsRevision: hostState.termsRevision,
    expectedVersion: second.version, externalId: second.externalId, requestId: 'bridge_late_confirm' }, f.accounts.alice, async () => true),
  { code: 'GROUP_CONTENT_CONFLICT' });
  assert.equal(success(await host('state', {})).occupied, 0);
  const profile = await f.profiles.read(f.accounts[waiting.subject]);
  const sent = success(await post(nearby + '/send', 'alice', { ...input, requestId: 'bridge_resend_fresh',
    mode: 'planned', plan: { ...plan, planRevision: edited.data.data.entry.revision },
    target: { ...input.target, listingId: profile.listingId, publicationRevision: profile.revision } })).request;
  success(await post(nearby + '/accept', waiting.subject, { id: sent.id, expectedRevision: sent.revision, operationId: 'bridge_accept_fresh' }));
  const recovery = success(await guest('open', waiting.subject, sent.id));
  assert.deepEqual(recovery, { status: 'withdraw-only', meetup: null, logistics: null, termsRevision: hostState.termsRevision,
    seat: { state: 'requested', version: second.version } });
  const attempt = { termsRevision: recovery.termsRevision, expectedVersion: recovery.seat.version };
  assert.equal((await guest('change', waiting.subject, sent.id, { ...attempt, operation: 'request', requestId: 'bridge_early_request' })).status, 404);
  const withdraw = { ...attempt, operation: 'withdraw', requestId: 'bridge_clear_earlier' };
  const stale = await guest('change', waiting.subject, sent.id, { ...withdraw, expectedVersion: recovery.seat.version + 1 });
  assert.equal(stale.status, 409, stale.text);
  assert.equal(stale.data.error?.code, 'EXTERNAL_ATTENDANCE_CONFLICT');
  const cleared = success(await guest('change', waiting.subject, sent.id, withdraw));
  assert.deepEqual(cleared, { ...recovery, seat: { state: 'withdrawn', version: second.version + 1 } });
  assert.deepEqual(success(await guest('change', waiting.subject, sent.id, withdraw)), cleared);
  const fresh = success(await guest('open', waiting.subject, sent.id));
  assert.equal(fresh.meetup.title, 'Updated title, same seat terms');
  assert.equal(fresh.logistics, null);
  const pending = success(await guest('change', waiting.subject, sent.id, { operation: 'request', termsRevision: fresh.termsRevision,
    expectedVersion: fresh.seat.version, requestId: 'bridge_new_request' }));
  assert.equal(pending.seat.state, 'requested');
  const old = await guest('change', waiting.subject, waiting.id, { operation: 'withdraw', termsRevision: pending.termsRevision,
    expectedVersion: pending.seat.version, requestId: 'bridge_old_link_withdraw' });
  assert.equal(old.status, 404);
  const live = success(await host('state', {}));
  assert.equal(live.occupied, 0);
  assert.deepEqual(live.requests, [{ externalId: second.externalId, version: pending.seat.version }]);
  const available = success(await guest('change', waiting.subject, sent.id, { operation: 'withdraw', termsRevision: pending.termsRevision,
    expectedVersion: pending.seat.version, requestId: 'bridge_exit_active' }));
  assert.equal(available.status, 'open');
  assert.equal(available.seat.state, 'withdrawn');
  assert.equal(available.logistics, null);
  const again = success(await guest('change', waiting.subject, sent.id, { operation: 'request', termsRevision: available.termsRevision,
    expectedVersion: available.seat.version, requestId: 'bridge_request_again' }));
  assert.equal(again.seat.state, 'requested');
  assert.equal(again.logistics, null);
});

test('mounted block from a player card works before first contact and retries a lost acknowledgement without another write', async t => {
  const f = await appFixture(t), app = await mounted(t, f), base = '/api/community/nearby/requests';
  const settings = '/api/account/meetup-invitation-blocks';
  const browse = { areaId: 'fixture-salem', preferences: { deckExpectations: ['precon'], availability: ['sat-afternoon'] } };
  const list = async subject => {
    const result = await app.call('/api/community/nearby/browse', { subject, body: browse });
    assert.equal(result.status, 200, result.text);
    return result.data.data.players.map(player => player.listingId);
  };
  const dave = await f.profiles.save(f.accounts.dave, { expectedRevision: 0, ...publicState, displayName: 'Dave public' });
  const carol = await f.profiles.read(f.accounts.carol);
  const card = row => ({ kind: 'player', areaId: browse.areaId, listingId: row.listingId, publicationRevision: row.revision });
  const body = { target: card(carol) };
  assert.ok((await list('dave')).includes(carol.listingId));
  assert.ok((await list('carol')).includes(dave.listingId));
  for (const subject of ['carol', 'dave']) {
    const pending = await app.call(base + '/pending', { subject, body: { limit: 8, cursor: null } });
    assert.deepEqual(pending.data.data.requests, []);
  }

  const originalFetch = f.store.fetch, blockPath = '/account-history/meetup-invitation-blocks/' + f.accounts.dave + '.json';
  let lose = true;
  f.store.fetch = async (url, options) => {
    const response = await originalFetch(url, options);
    if (lose && options?.method === 'PUT' && new URL(url).pathname === blockPath) {
      lose = false;
      await response.arrayBuffer();
      throw new Error('Synthetic lost block ACK');
    }
    return response;
  };
  const before = f.db.calls.filter(call => call.method === 'PUT').length;
  const unknown = await app.call(base + '/block', { subject: 'dave', body });
  assert.equal(unknown.status, 503, unknown.text);
  assert.equal(lose, false);
  const privateBlocks = await app.call(settings, { subject: 'dave' });
  assert.equal(privateBlocks.status, 200, privateBlocks.text);
  assert.equal(privateBlocks.data.data.blocks.length, 1);
  const [block] = privateBlocks.data.data.blocks;
  assert.deepEqual(block, { id: block.id, label: 'Carol public' });

  const retry = await app.call(base + '/block', { subject: 'dave', body });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.headers.get('cache-control'), 'no-store');
  assert.deepEqual(retry.data, { targetAccountId: f.accounts.dave, data: { blocked: true, id: carol.listingId } });
  assert.equal((await list('dave')).includes(carol.listingId), false);
  assert.equal((await list('carol')).includes(dave.listingId), false);
  for (const [subject, peer] of [['dave', carol], ['carol', dave]]) {
    const denied = await app.call(base + '/send', { subject, body: { ...input, target: card(peer) } });
    assert.equal(denied.status, 409, denied.text);
  }
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, before + 1);

  // Both blocks can already exist when old independent requests crossed.
  const blocks = new MeetupInvitationBlocks(f.store);
  await blocks.block(f.accounts.carol, f.accounts.dave, 'Dave public');
  const mutualWrites = f.db.calls.filter(call => call.method === 'PUT').length;
  const mutual = await app.call(base + '/block', { subject: 'dave', body });
  assert.equal(mutual.status, 409, mutual.text);
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, mutualWrites);
  const [otherBlock] = await blocks.list(f.accounts.carol);
  await blocks.unblock(f.accounts.carol, otherBlock.id);

  const undone = await app.call(settings + '/' + block.id, { subject: 'dave', method: 'DELETE' });
  assert.equal(undone.status, 200, undone.text);
  assert.deepEqual(undone.data.data.blocks, []);
  assert.ok((await list('dave')).includes(carol.listingId));
  assert.ok((await list('carol')).includes(dave.listingId));

  const opposite = await app.call(base + '/block', { subject: 'carol', body: { target: card(dave) } });
  assert.equal(opposite.status, 200, opposite.text);
  const writes = f.db.calls.filter(call => call.method === 'PUT').length;
  const forbidden = await app.call(base + '/block', { subject: 'dave', body });
  assert.equal(forbidden.status, 409, forbidden.text);
  const bob = card(await f.profiles.read(f.accounts.bob));
  for (const [invalidTarget, status] of [[{ ...bob, publicationRevision: 2 }, 409], [card(dave), 409],
    [{ ...bob, kind: 'pod' }, 400], [{ ...bob, accountId: f.accounts.bob }, 400]]) {
    const result = await app.call(base + '/block', { subject: 'dave', body: { target: invalidTarget } });
    assert.equal(result.status, status, result.text);
  }
  const disabled = await mounted(t, f, {}, true), verifications = disabled.verifications();
  assert.equal((await disabled.call(base + '/block', { subject: 'dave', body })).status, 404);
  assert.equal(disabled.verifications(), verifications);
  assert.deepEqual((await app.call(settings, { subject: 'dave' })).data.data.blocks, []);
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, writes);
});

test('mounted request lookalike paths are refused before auth or storage', async t => {
  const f = await appFixture(t), app = await mounted(t, f), before = f.db.calls.length, auth = app.verifications();
  for (const path of ['/api/community/nearby/requestsXsend', '/api/community/nearby/requestsXopen', '/api/community/nearby/requests/send?next=1']) {
    const response = await app.call(path, { body: {} }); assert.equal(response.status, 404, response.text);
  }
  assert.equal(f.db.calls.length, before); assert.equal(app.verifications(), auth);
});

test('mounted request default invalid non-test and incomplete nominal privacy deny before effects', async t => {
  const f = await appFixture(t), base = '/api/community/nearby/requests';
  for (const [overrides, omitted] of [[{}, true], [{ nearbyRequestTestManifest: null }], [{ nearbyRequestTestManifest: { ...f.requestManifest, accounts: [] } }], [{ appEnv: 'staging' }], [{ appEnv: 'production' }]]) {
    const app = await mounted(t, f, overrides, omitted, true), before = f.db.calls.length;
    assert.equal((await app.call(base + '/capability')).status, 404);
    assert.equal((await app.call(base + '/send', { body: {} })).status, 404);
    assert.equal(app.verifications(), 0); assert.equal(f.db.calls.length, before);
  }
  const incomplete = await mounted(t, f, { podContentPrivacy: undefined }, false, true), before = f.db.calls.length;
  assert.equal((await incomplete.call(base + '/capability')).status, 404);
  assert.equal((await incomplete.call('/api/account/export', { headers: { accept: ACCOUNT_EXPORT_ACCEPT, 'x-community-updates-representation': COMMUNITY_UPDATES_REPRESENTATION } })).status, 503);
  assert.equal((await incomplete.call('/api/account', { method: 'DELETE', body: { deletionId: '82345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.alice } })).status, 503);
  assert.equal(incomplete.verifications(), 0); assert.equal(f.db.calls.length, before);
});

test('mounted zero-Pod Unicode request retries a lost Send ACK and retains private consent after withdrawal', async t => {
  const f = await appFixture(t), app = await mounted(t, f), base = '/api/community/nearby/requests';
  await f.profiles.save(f.accounts.carol, { expectedRevision: 1, ...publicState, displayName: 'C'.repeat(64) });
  const target = await f.profiles.read(f.accounts.carol), text = '🧙'.repeat(2048);
  assert.equal(Buffer.byteLength(text), 8192);
  const body = { ...input, requestId: 'maximum_unknown_001', privateLabel: 'Dave private', text,
    target: { kind: 'player', areaId: 'fixture-salem', listingId: target.listingId, publicationRevision: 2 } };
  const identity = f.competitions.identity.bind(f.competitions);
  f.competitions.identity = (account, ...args) => { assert.notEqual(account, f.accounts.dave); assert.notEqual(account, f.accounts.carol); return identity(account, ...args); };
  const originalFetch = f.store.fetch, id = nearbyRequestIdFor(f.accounts.dave, body.requestId); let lose = true;
  f.store.fetch = async (url, options) => { const response = await originalFetch(url, options);
    if (lose && options?.method === 'PUT' && new URL(url).pathname === '/' + nearbyRequestPath(id)) { lose = false; await response.arrayBuffer(); throw new Error('Synthetic lost Send ACK'); } return response; };
  const unknown = await app.call(base + '/send', { subject: 'dave', body }); assert.equal(unknown.status, 503, unknown.text);
  const before = f.db.calls.filter(call => call.method === 'PUT').length;
  const retry = await app.call(base + '/send', { subject: 'dave', body }); assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.data.data.request.initial.text, text); assert.equal(retry.data.data.request.recipientLabel, 'C'.repeat(64));
  assert.equal(f.db.calls.filter(call => call.method === 'PUT').length, before);
  await f.profiles.save(f.accounts.carol, { expectedRevision: 2, ...publicState, displayName: 'C'.repeat(64), acceptChallenges: false });
  const accepted = await app.call(base + '/accept', { subject: 'carol', body: { id, expectedRevision: 1, operationId: 'unicode_accept_001' } }); assert.equal(accepted.status, 200, accepted.text);
  const blocked = await app.call(base + '/block', { subject: 'carol', body: { id } }); assert.equal(blocked.status, 200, blocked.text);
  const denied = await app.call(base + '/reply', { subject: 'dave', body: { id, expectedRevision: 2, operationId: 'unicode_reply_001', text: 'Must remain blocked' } }); assert.equal(denied.status, 404, denied.text);
  assert.equal(await f.profiles.read(f.accounts.dave), null);
});

test('mounted producer-off export and complete account erasure preserve independent recipient history', async t => {
  const f = await appFixture(t), app = await mounted(t, f), base = '/api/community/nearby/requests', profile = await f.profiles.read(f.accounts.bob);
  const body = { ...input, requestId: 'mounted_export_001', privateLabel: 'Alice private', target: { kind: 'player', areaId: 'fixture-salem', listingId: profile.listingId, publicationRevision: 1 } };
  const sent = await app.call(base + '/send', { body }); assert.equal(sent.status, 200, sent.text); const id = sent.data.data.request.id;
  assert.equal((await app.call(base + '/accept', { subject: 'bob', body: { id, expectedRevision: 1, operationId: 'owned_accept_001' } })).status, 200);
  assert.equal((await app.call(base + '/reply', { subject: 'bob', body: { id, expectedRevision: 2, operationId: 'owned_reply_001', text: 'Keep my independent reply.' } })).status, 200);
  const off = await mounted(t, f, {}, true), invalid = await mounted(t, f, { nearbyRequestTestManifest: { ...f.requestManifest, accounts: [] } });
  assert.equal((await off.call(base + '/capability')).status, 404); assert.equal((await invalid.call(base + '/capability')).status, 404);
  const exportAll = async (server, subject) => { let cursor = null; const rows = []; do {
    const page = await server.call('/api/account/export/pod-content', { subject, body: { targetAccountId: f.accounts[subject], cursor, limit: 20 } });
    assert.equal(page.status, 200, page.text); rows.push(...page.data.data.entries); cursor = page.data.data.nextCursor;
  } while (cursor); return rows; };
  const owned = (await exportAll(invalid, 'alice')).filter(row => row.kind === 'nearby-request');
  assert.equal(owned.length, 1); assert.equal(owned[0].initial.text, body.text); assert.deepEqual(capturePodStoryExportEntries(owned), owned);
  const deletion = { deletionId: '92345678-1234-1234-1234-123456789abc', targetAccountId: f.accounts.alice }; let receipt;
  for (let attempt = 0; attempt < 24; attempt++) { receipt = await off.call('/api/account', { method: 'DELETE', body: deletion }); if (receipt.status === 204) break; assert.equal(receipt.status, 503, receipt.text); }
  assert.equal(receipt.status, 204, receipt.text);
  const retained = (await exportAll(off, 'bob')).filter(row => row.kind === 'nearby-request');
  assert.equal(retained.length, 1); assert.equal(retained[0].initial, null); assert.equal(retained[0].replies[0].text, 'Keep my independent reply.');
  assert.equal(JSON.stringify(retained).includes('Alice private'), false);
  const incomplete = await mounted(t, f, { podContentPrivacy: undefined }, false, true), before = f.db.calls.length;
  assert.equal((await incomplete.call('/api/account', { method: 'DELETE', body: deletion })).status, 503);
  assert.equal(incomplete.verifications(), 0); assert.equal(f.db.calls.length, before);
});

test('native full Nearby author and receiving Pod buckets leave ordinary post capacity usable', async t => {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const binding = { accountId: recipient.accountId, memberId: 'member_capacity', identityId: 'identity_capacity', membershipEpoch: 0, adminOrder: 1, adminSince: 1000, restrictionGeneration: null };
  const original = point({ input: { ...input, target: { ...input.target, kind: 'pod' } }, recipient: { kind: 'pod', accountId: recipient.accountId, podId: 'pod_capacity', ownerBinding: binding } });
  const refs = nearbyRequestReferences(original), hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const saturate = async (root, ref) => {
    const target = hash(ref).slice(0, 2), rows = {};
    for (let n = 0; Object.keys(rows).length < 128; n++) {
      const seed = { ...ref, id: 'nearby_request_' + hash(['seed', n]), intentDigest: hash(['intent', n]) }, key = 'ref_' + hash(seed);
      if (key.slice(4, 6) === target) rows[key] = seed;
    }
    await f.store.write('pod-group-registry-v1/' + root + '/head.json', { schemaVersion: 1, state: 'active', buckets: { ['b_' + target]: true } });
    await f.store.write('pod-group-registry-v1/' + root + '/buckets/b_' + target + '.json', { schemaVersion: 1, state: 'active', refs: rows });
  };
  await saturate(nearbyRequestPodRoot('pod_capacity'), refs[1]);
  await assert.rejects(registry.register(refs[1]), { code: 'GROUP_REGISTRY_LIMIT' });
  await saturate(nearbyRequestAuthorRoot(recipient.accountId), refs[1]);
  await assert.rejects(registry.register(refs[1]), { code: 'GROUP_REGISTRY_LIMIT' });
  await saturate(nearbyRequestAuthorRoot(sender.accountId), refs[0]);
  await assert.rejects(registry.saveNearbyRequest(refs, await f.requests.prepareSend(original), async () => true), { code: 'GROUP_REGISTRY_LIMIT' });
  assert.equal(await f.requests.read(original.id), null);
  const scope = { kind: 'message', podId: 'pod_capacity', ownerId: recipient.accountId, createRequestId: 'ordinary_after_capacity' };
  const staged = await registry.stage(scope, { text: 'Ordinary posts still work.' }); await registry.publish(scope, staged.revision);
  assert.equal((await registry.resolvePublished(scope.podId, staged.id)).entry.content.text, 'Ordinary posts still work.');
});

test('native lost peer-ref removal ACK resumes after canonical role erasure without losing survivor content', async t => {
  const f = await fixture(t), registry = new PodGroupRegistry({ store: f.store, now: () => 1000 });
  const binding = { accountId: recipient.accountId, memberId: 'member_ack', identityId: 'identity_ack', membershipEpoch: 0, adminOrder: 1, adminSince: 1000, restrictionGeneration: null };
  const original = point({ input: { ...input, target: { ...input.target, kind: 'pod' } }, recipient: { kind: 'pod', accountId: recipient.accountId, podId: 'pod_peer_ack', ownerBinding: binding } });
  await registry.saveNearbyRequest(nearbyRequestReferences(original), await f.requests.prepareSend(original), async () => true);
  const fetchOriginal = f.store.fetch; let lost = false;
  f.store.fetch = async (url, options) => { const response = await fetchOriginal(url, options);
    if (!lost && options?.method === 'PUT' && options.body === 'null' && new URL(url).pathname.startsWith('/pod-group-registry-v1/' + nearbyRequestPodRoot('pod_peer_ack') + '/buckets/')) {
      lost = true; await response.arrayBuffer(); throw new Error('Synthetic lost peer retirement ACK');
    } return response; };
  await assert.rejects(registry.eraseAuthor(recipient.accountId, { limit: 20 }), { code: 'GROUP_REGISTRY_STORAGE' });
  assert.equal(lost, true); const retained = await f.requests.read(original.id);
  assert.equal(retained.actors.recipient, null); assert.equal(retained.initial.text, input.text);
  assert.deepEqual(await registry.eraseAuthor(recipient.accountId, { limit: 20 }), { erased: true });
  assert.deepEqual(await f.requests.read(original.id), retained);
});

test('mutual-only matching keeps choices private, requires both current opt-ins and never sends automatically', async t => {
  const { createNearbyRequestService } = await import('../src/community-nearby-request-service.js');
  const f = await appFixture(t), service = createNearbyRequestService({ appEnv: 'test', manifest: f.requestManifest, podPrivacyReady: true,
    accountHistory: f.history, competitions: f.competitions, registry: f.registry, now: () => 1000 });
  const matching = { bracket: 0, pace: 0, consistency: 'unknown' };
  const state = { ...publicState, matching, acceptChallenges: false };
  const alice = await f.profiles.save(f.accounts.alice, { expectedRevision: 0, ...state, displayName: 'Alice' });
  const bob = await f.profiles.save(f.accounts.bob, { expectedRevision: 1, ...state, matching: { bracket: 3, pace: 8, consistency: 'medium' } });
  const target = card => ({ kind: 'player', listingId: card.listingId, areaId: card.areaId, publicationRevision: card.revision });
  const choose = (name, own, other, choiceVersion, interested = true) => f.player.interest('nearby-' + name, f.accounts[name],
    { revision: own.revision, target: target(other), choiceVersion, interested });
  const browse = async name => (await f.player.browse('nearby-' + name, f.accounts[name],
    { areaId: 'fixture-salem', preferences: { deckExpectations: [], availability: [] } })).data.players.find(card => card.matching);
  const before = await browse('bob');
  assert.equal(before.choice.state, 'available');
  assert.equal(before.direct, false);
  assert.equal((await browse('carol')).choice, undefined);
  const aliceToken = (await browse('alice')).choice.choiceVersion;
  const start = f.db.calls.length, at = performance.now();
  await choose('alice', alice, bob, aliceToken);
  t.diagnostic('Interest on local database fixture: ' + (f.db.calls.length - start) + ' calls in ' + Math.round(performance.now() - at) + ' ms');
  assert.deepEqual(await browse('bob'), before);
  assert.equal((await browse('alice')).choice.state, 'interested');
  assert.equal((await f.profiles.export(f.accounts.alice)).interests.length, 1);
  const body = { ...input, target: target(bob) };
  const send = () => service.send('nearby-alice', f.accounts.alice, body);
  await assert.rejects(send, { code: 'NEARBY_REQUEST_CONFLICT' });
  await choose('bob', bob, alice, before.choice.choiceVersion);
  assert.equal((await browse('alice')).choice.state, 'matched');
  assert.equal((await browse('bob')).choice.state, 'matched');
  assert.equal((await service.preview('nearby-alice', f.accounts.alice, body)).data.preview.mode, 'arrange');
  await choose('bob', bob, alice, (await browse('bob')).choice.choiceVersion, false);
  await assert.rejects(send, { code: 'NEARBY_REQUEST_CONFLICT' });
  await assert.rejects(choose('bob', bob, alice, before.choice.choiceVersion), { code: 'NEARBY_CONFLICT' });
  assert.equal((await browse('alice')).choice.state, 'interested');
  const priorToken = (await browse('bob')).choice.choiceVersion;
  await choose('bob', bob, alice, priorToken);
  assert.equal((await send()).data.request.status, 'pending');
  const blocks = new MeetupInvitationBlocks(f.store);
  await blocks.block(f.accounts.bob, f.accounts.alice, 'Alice');
  assert.equal(await browse('bob'), undefined);
  const invite = () => service.send('nearby-alice', f.accounts.alice, { ...body, requestId: 'new_after_block' });
  await assert.rejects(invite, { code: 'NEARBY_REQUEST_CONFLICT' });
  await blocks.unblock(f.accounts.bob, (await blocks.list(f.accounts.bob))[0].id);
  assert.equal((await browse('alice')).choice.state, 'available');
  assert.equal((await browse('bob')).choice.state, 'available');
  await assert.rejects(choose('bob', bob, alice, priorToken), { code: 'NEARBY_CONFLICT' });
  await assert.rejects(choose('alice', alice, bob, aliceToken), { code: 'NEARBY_CONFLICT' });
  await assert.rejects(invite, { code: 'NEARBY_REQUEST_CONFLICT' });
  await choose('bob', bob, alice, (await browse('bob')).choice.choiceVersion);
  assert.equal((await browse('bob')).choice.state, 'interested');
  await assert.rejects(invite, { code: 'NEARBY_REQUEST_CONFLICT' });
  await choose('alice', alice, bob, (await browse('alice')).choice.choiceVersion);
  assert.equal((await browse('alice')).choice.state, 'matched');
  assert.equal((await invite()).data.request.status, 'pending');
  await f.profiles.save(f.accounts.alice, { expectedRevision: 1, ...state, displayName: 'Alice', discoverable: false });
  assert.equal((await f.profiles.export(f.accounts.alice)).interests, undefined);
  assert.equal(await browse('bob'), undefined);
});
