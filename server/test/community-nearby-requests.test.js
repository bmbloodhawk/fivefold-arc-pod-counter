import assert from 'node:assert/strict';
import test from 'node:test';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { NearbyRequests } from '../src/community-nearby-request-store.js';
import { PodGroupRegistry } from '../src/pod-group-registry.js';
import { createNearbyRequestPoint, decodeNearbyRequest, captureNearbyHost, nearbyRequestPath, nearbyRequestReferences, nearbyRequestView, nearbyRequestAuthorRoot, nearbyRequestPodRoot } from '../src/community-nearby-request-values.js';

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
