import assert from 'node:assert/strict';
import test from 'node:test';
import { FirebasePlaytestLedger } from '../src/playtest-ledger.js';
import { startCompetitionRestFixture } from '../../qa/competition-rest-fixture.mjs';
import { NearbyRequests } from '../src/community-nearby-request-store.js';
import { createNearbyRequestPoint, nearbyRequestPath, nearbyRequestReferences, nearbyRequestView } from '../src/community-nearby-request-values.js';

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
