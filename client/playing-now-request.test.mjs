import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlayingNowRequest, parsePlayingNowFragment } from './playing-now-request.mjs';

const id = 'playing_now_' + 'a'.repeat(64);
const target = 'acct_current';
const intent = { expectedRevision: 0, requestId: 'playing-now-first-1' };
const active = { id, revision: 1, active: true, declaredAt: 1000, expiresAt: 301000 };
const enabled = { enabled: true, syntheticOnly: true };
const receipt = declaration => ({ targetAccountId: target, data: { declaration } });
const timed = (declaration, observedAt) => Response.json(receipt(declaration), {
  headers: observedAt === null ? undefined : { 'x-playing-now-observed-at': String(observedAt) },
});
function fixture(...responses) {
  const requests = [];
  const lease = { status: 'authorized', uid: 'fixture', targetAccountId: target, sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const request = createPlayingNowRequest({
    getAccountAccess: () => lease, isAccountAccessCurrent: () => true, getAccountToken: async () => 'fixture-provider',
    fetchImpl: async (path, init) => {
      requests.push({ path, ...init });
      const next = responses.shift();
      if (typeof next === 'function') return next();
      return Response.json(next?.error ? { error: next.error } : next, next?.error ? { status: next.status } : {});
    },
  });
  return { handle: request.open(), requests, lease };
}

test('Playing Now links bind the exact opaque ID and positive canonical revision', () => {
  const hash = '#playing-now=' + id + '&revision=1';
  assert.deepEqual(parsePlayingNowFragment(hash), { id, revision: 1 });
  for (const bad of [hash + '&revision=1', hash + '&preview=1', hash.replace('=1', '=01'), hash.replace('=1', '=9007199254740992'),
    '#playing-now=' + id, '#playing-now=acct_current&revision=1', '#come-play=' + id + '&revision=1']) assert.equal(parsePlayingNowFragment(bad), null);
});

test('disabled Playing Now capability prevents every dependent request', async () => {
  const { handle, requests } = fixture({ status: 404, error: { code: 'PLAYING_NOW_DISABLED', message: 'Unavailable.' } });
  assert.equal(await handle.opened, null);
  await assert.rejects(handle.state(), { code: 'PLAYING_NOW_UNAVAILABLE' });
  await assert.rejects(handle.declare(intent, id), { code: 'PLAYING_NOW_UNAVAILABLE' });
  assert.equal(requests.length, 1);
});

test('lost Declare reply retries the same body, account and revision, even when the receipt has expired', async () => {
  const { handle, requests } = fixture(enabled, () => Promise.reject(new Error('Lost response')), receipt({ ...active, active: false }));
  await assert.rejects(handle.declare(intent, id), { code: 'PLAYING_NOW_UNKNOWN' });
  await assert.rejects(handle.withdraw({ ...intent, requestId: 'different-action-1' }, id), { code: 'PLAYING_NOW_BUSY' });
  assert.deepEqual(await handle.retry(), { declaration: { ...active, active: false }, deadline: null });
  assert.equal(handle.hasUncertain(), false);
  assert.equal(requests[1].body, requests[2].body);
  assert.deepEqual(JSON.parse(requests[2].body), intent);
  assert.equal(requests[2].headers['x-account-target'], target);
  assert.equal(requests[2].cache, 'no-store');
});

test('definitive conflict after an uncertain Playing Now change permits an explicit refresh', async () => {
  const conflict = { status: 409, error: { code: 'PLAYING_NOW_CONFLICT', message: 'Conflict.' } };
  const { handle, requests } = fixture(enabled, () => Promise.reject(new Error('Lost response')), conflict, receipt(active));
  await assert.rejects(handle.declare(intent, id), { code: 'PLAYING_NOW_UNKNOWN' });
  await assert.rejects(handle.retry(), { code: 'PLAYING_NOW_CONFLICT' });
  assert.equal(handle.hasUncertain(), false);
  assert.deepEqual(await handle.state(), { declaration: active, deadline: null });
  assert.equal(requests.length, 4);
});

test('Playing Now exact read rejects mismatched revision, extra identity data and retired leases', async () => {
  const card = { id, revision: 1, expiresAt: active.expiresAt };
  const { handle, lease, requests } = fixture(enabled, receipt({ ...card, revision: 2 }), receipt({ ...card, ownerId: target }), receipt(card));
  const link = { id, revision: 1 };
  await assert.rejects(handle.read(link), { code: 'PLAYING_NOW_UNAVAILABLE' });
  await assert.rejects(handle.read(link), { code: 'PLAYING_NOW_UNAVAILABLE' });
  assert.deepEqual(await handle.read(link), { declaration: card, deadline: null });
  lease.viewGeneration++;
  await assert.rejects(handle.read(link), { code: 'PLAYING_NOW_STALE' });
  assert.equal(requests.length, 4);
});

test('the Playing Now deadline spends delayed response time and rejects missing or inconsistent observations', async () => {
  const card = { id, revision: 1, expiresAt: 1001 }, link = { id, revision: 1 };
  const responseBegan = Promise.withResolvers(), release = Promise.withResolvers();
  const { handle } = fixture(enabled, async () => {
    responseBegan.resolve(performance.now());
    await release.promise;
    return timed(card, 1000);
  }, () => timed(card, null), () => timed(card, 'not-a-time'), () => timed(card, 1002), () => timed(active, 999));
  await handle.opened;
  const opening = handle.read(link), heldAt = await responseBegan.promise;
  // Wait through the deadline before giving the local request its response.
  await new Promise(resolve => setTimeout(resolve, 16));
  release.resolve();
  const held = await opening;
  assert.deepEqual(held.declaration, card);
  assert.ok(Number.isFinite(held.deadline) && held.deadline <= heldAt + 1 && held.deadline < performance.now());
  for (let i = 0; i < 3; i++) assert.deepEqual(await handle.read(link), { declaration: card, deadline: null });
  assert.deepEqual(await handle.state(), { declaration: active, deadline: null });
});

test('a full block list does not say the Playing Now status changed', async () => {
  const { handle } = fixture(enabled, { error: { code: 'GROUP_CONTENT_LIMIT', message: 'Hidden detail' }, status: 409 });
  await handle.opened;
  await assert.rejects(handle.block({ id, revision: 1, blockVersion: 2 }),
    { code: 'PLAYING_NOW_BLOCK_FULL', message: /block list is full.*Blocked players and game hosts/i });
  assert.equal(handle.hasUncertain(), false);
});

test('a Playing Now block pins the viewer revision and stops retrying after an intervening unblock', async () => {
  const input = { id, revision: 1, blockVersion: 2 };
  const { handle, requests } = fixture(enabled, () => { throw Error('lost reply'); },
    { error: { code: 'GROUP_CONTENT_CONFLICT', message: 'Changed' }, status: 409 },
    { targetAccountId: target, data: { id, blocked: true } });
  await handle.opened;
  await assert.rejects(handle.block({ ...input, owner: 'acct_else' }), { code: 'PLAYING_NOW_INPUT' });
  await assert.rejects(handle.block(input), { code: 'PLAYING_NOW_UNKNOWN' });
  input.blockVersion++;
  await assert.rejects(handle.retry(), { code: 'PLAYING_NOW_CONFLICT' });
  assert.equal(requests[1].body, requests[2].body);
  assert.equal(handle.hasUncertain(), false);
  assert.deepEqual(await handle.block(input), { id, blocked: true });
});
