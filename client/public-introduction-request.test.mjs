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
