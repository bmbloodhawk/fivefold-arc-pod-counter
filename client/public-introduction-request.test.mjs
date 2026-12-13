import assert from 'node:assert/strict';
import test from 'node:test';
import { createPublicIntroductionRequest, parseIntroductionFragment } from './public-introduction-request.mjs';
import { parseCompetitionFragment } from './competition-model.mjs';
const id = 'introduction_' + 'a'.repeat(64), desired = { expectedRevision: 0, published: true, displayName: 'Mira', introduction: 'Precons welcome', locationLabel: '' };
function fixture() {
  let lease = { status: 'authorized', uid: 'fixture', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 }, respond = () => new Response(JSON.stringify({ enabled: true, syntheticOnly: true }));
  const calls = [], api = createPublicIntroductionRequest({ getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture-only',
    fetchImpl: async (path, init) => { calls.push({ path, init }); return respond(); } });
  return { api, calls, respond(fn) { respond = fn; }, retire() { lease = { ...lease }; } };
}
test('introduction reference fragments are strict and grant no competition capability', () => {
  assert.equal(parseIntroductionFragment('#introduction=' + id), id);
  assert.equal(parseCompetitionFragment('#introduction=' + id + '&invite=pod.pod_123.secret'), null);
  for (const raw of ['#introduction=acct_private', '#introduction=' + id + '&invite=secret', '#introduction=' + id + '&introduction=' + id]) assert.equal(parseIntroductionFragment(raw), null);
});
test('lost introduction PUT freezes exact desired state, revision and captured account', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened; const body = { ...desired }; let lose = true;
  f.respond(() => { if (lose) { lose = false; throw new Error('lost ACK'); } const { expectedRevision, ...fields } = desired; return new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { profile: { introductionId: id, revision: 1, ...fields } } })); });
  await assert.rejects(handle.save(body), { code: 'INTRODUCTION_UNKNOWN' }); body.displayName = 'Changed'; await handle.retry();
  assert.equal(f.calls[1].init.body, f.calls[2].init.body); assert.equal(f.calls[2].init.method, 'PUT'); assert.equal(f.calls[2].init.headers['x-account-target'], 'acct_viewer');
  f.retire(); await assert.rejects(handle.profile(), { code: 'INTRODUCTION_STALE' });
});
test('public read rejects private/extra fields and account-target errors retire the handle', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { introduction: { introductionId: id, publicationRevision: 1, displayName: 'Mira', introduction: '', locationLabel: '', ownerId: 'acct_private' } } })));
  await assert.rejects(handle.read(id), { code: 'INTRODUCTION_UNAVAILABLE' });
  f.respond(() => new Response(JSON.stringify({ error: { code: 'ACCOUNT_TARGET_CHANGED', message: 'Changed' } }), { status: 409 }));
  await assert.rejects(handle.profile(), { code: 'INTRODUCTION_STALE' }); assert.equal(handle.isCurrent(), false);
});

test('Follow POST freezes the exact target, publication, revision and request ID across unknown retry', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  await handle.followCapability(); assert.equal(f.calls.at(-1).path, '/api/community/follows/capability');
  const body = { introductionId: id, expectedRevision: 0, publicationRevision: 3, requestId: 'follow_fixture_1' }; let lose = true;
  f.respond(() => { if (lose) { lose = false; throw new Error('lost ACK'); } return new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { state: { introductionId: id, revision: 1, following: false } } })); });
  await assert.rejects(handle.follow(body), { code: 'INTRODUCTION_UNKNOWN' }); body.publicationRevision = 4; body.requestId = 'different_fixture_1';
  assert.equal((await handle.retry()).state.following, false);
  assert.equal(f.calls.at(-1).path, '/api/community/follows/follow'); assert.equal(f.calls.at(-1).init.method, 'POST');
  assert.equal(f.calls.at(-1).init.body, f.calls.at(-2).init.body); assert.equal(JSON.parse(f.calls.at(-1).init.body).publicationRevision, 3);
});
test('Following accepts a bounded empty page with a cursor and rejects private or duplicate card fields', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { cards: [], nextCursor: 'fixture_opaque_cursor' } })));
  assert.deepEqual(await handle.following(), { cards: [], nextCursor: 'fixture_opaque_cursor' });
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { limit: 12, cursor: null });
  const introduction = { introductionId: id, publicationRevision: 1, displayName: 'Mira', introduction: '', locationLabel: '' };
  for (const cards of [[{ introductionId: id, revision: 1, following: true, introduction, publisherId: 'acct_private' }],
    Array(2).fill({ introductionId: id, revision: 1, following: true, introduction })]) {
    f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { cards, nextCursor: null } })));
    await assert.rejects(handle.following(), { code: 'INTRODUCTION_UNAVAILABLE' });
  }
});
test('Follow conflict is definitive and Unfollow sends no publication revision', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  f.respond(() => new Response(JSON.stringify({ error: { code: 'FOLLOW_CONFLICT', message: 'Changed' } }), { status: 409 }));
  await assert.rejects(handle.follow({ introductionId: id, expectedRevision: 0, publicationRevision: 1, requestId: 'follow_fixture_1' }), { code: 'INTRODUCTION_CONFLICT' });
  assert.equal(handle.hasUncertain(), false);
  f.respond(() => new Response(JSON.stringify({ targetAccountId: 'acct_viewer', data: { state: { introductionId: id, revision: 2, following: false } } })));
  await handle.unfollow({ introductionId: id, expectedRevision: 1, requestId: 'unfollow_fixture_1' });
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), { introductionId: id, expectedRevision: 1, requestId: 'unfollow_fixture_1' });
});

test('a full block list does not ask to reload an introduction', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  f.respond(() => Response.json({ error: { code: 'GROUP_CONTENT_LIMIT', message: 'Hidden detail' } }, { status: 409 }));
  await assert.rejects(handle.block({ introductionId: id, publicationRevision: 1, blockVersion: 2 }),
    { code: 'INTRODUCTION_BLOCK_FULL', message: /block list is full.*Blocked players and game hosts/i });
  assert.equal(handle.hasUncertain(), false);
});

test('an introduction block retries the exact choice and cannot replay after unblock', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  const input = { introductionId: id, publicationRevision: 1, blockVersion: 2 };
  await assert.rejects(handle.block({ ...input, blockVersion: null }), { code: 'INTRODUCTION_INPUT' });
  f.respond(() => { throw Error('lost reply'); });
  await assert.rejects(handle.block(input), { code: 'INTRODUCTION_UNKNOWN' });
  input.blockVersion++;
  f.respond(() => Response.json({ error: { code: 'GROUP_CONTENT_CONFLICT', message: 'Changed' } }, { status: 409 }));
  await assert.rejects(handle.retry(), { code: 'INTRODUCTION_CONFLICT' });
  assert.equal(f.calls[1].init.body, f.calls[2].init.body);
  assert.equal(handle.hasUncertain(), false);
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { introductionId: id, blocked: true } }));
  assert.deepEqual(await handle.block(input), { introductionId: id, blocked: true });
});

test('Following requests Pod support, shows mixed cards and keeps Pod IDs out of player links', async () => {
  const f = fixture(), handle = f.api.open(); await handle.opened;
  const pod = 'pod_intro_' + 'b'.repeat(64);
  const cards = [id, pod].map(introductionId => ({ introductionId, revision: 1, following: true,
    introduction: { introductionId, publicationRevision: 2, displayName: 'Friday', introduction: 'Precons', locationLabel: '' } }));
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { cards, nextCursor: null } }));
  assert.deepEqual((await handle.following()).cards, cards);
  assert.equal(f.calls.at(-1).init.headers['x-community-pod-follows'], '1');
  assert.equal(parseIntroductionFragment('#introduction=' + pod), null);
  const input = { introductionId: pod, expectedRevision: 1, requestId: 'unfollow_pod' };
  await assert.rejects(handle.follow({ ...input, publicationRevision: 2 }));
  f.respond(() => Response.json({ targetAccountId: 'acct_viewer', data: { state: { introductionId: pod, revision: 2, following: false } } }));
  assert.equal((await handle.unfollow(input)).state.following, false);
  assert.deepEqual(JSON.parse(f.calls.at(-1).init.body), input);
});
