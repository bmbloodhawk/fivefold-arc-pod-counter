import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicReviewRequest } from './public-introduction-report-request.mjs';

const review = () => {
  const account = { status: 'authorized', uid: 'reviewer', targetAccountId: 'acct_review', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const calls = [];
  const fixture = { current: true, scopes: ['introduction'], page: { items: [], more: false, scope: 'introduction', offset: 0 } };
  const handle = createPublicReviewRequest({
    getAccountAccess: () => account, isAccountAccessCurrent: () => fixture.current, getAccountToken: async () => 'local-fixture',
    fetchImpl: async (path, init) => {
      calls.push({ path, init });
      if (!init.body) return Response.json({ enabled: true, syntheticOnly: false, scopes: fixture.scopes });
      return Response.json({ targetAccountId: account.targetAccountId, data: fixture.page });
    },
  }).open();
  return { fixture, handle, calls };
};

test('reviewer reads are scoped, bounded and retired with the signed-in profile', async () => {
  const { fixture, handle, calls } = review();
  await handle.opened;
  for (const [scope, offset] of [['nearby-pod', 0], ['introduction', 1], ['introduction', 192]]) {
    await assert.rejects(handle.list(scope, offset));
  }
  assert.equal(calls.length, 1);
  fixture.page.more = true;
  assert.deepEqual(await handle.list('introduction'), fixture.page);
  assert.equal(calls[1].init.headers['x-account-target'], 'acct_review');
  assert.equal(calls[1].init.cache, 'no-store');
  const item = { reportId: 'introduction_report_' + 'a'.repeat(64), submittedAt: 1234, reason: 'spam', pendingHide: false };
  fixture.page = { items: [item], more: false, scope: 'introduction', offset: 6 };
  assert.deepEqual(await handle.list('introduction', 6), fixture.page);
  for (const items of [[item, item], [{ ...item, reporter: 'other' }], [{ ...item, reason: 'toString' }],
    [{ ...item, reportId: 'come_play_report_' + 'a'.repeat(64) }], Array(7).fill(item)]) {
    fixture.page.items = items;
    await assert.rejects(handle.list('introduction', 6), { code: 'REPORT_REVIEW_UNAVAILABLE' });
  }
  fixture.current = false;
  await assert.rejects(handle.list('introduction'), { code: 'REPORT_REVIEW_STALE' });
});

test('a review capability cannot inject unexpected, duplicate or private scopes', async () => {
  for (const scopes of [['nearby-pod', 'nearby-pod'], ['private-pod'], ['constructor'], []]) {
    const { handle, fixture } = review();
    fixture.scopes = scopes;
    await assert.rejects(handle.opened, { code: 'REPORT_REVIEW_UNAVAILABLE' });
  }
});
