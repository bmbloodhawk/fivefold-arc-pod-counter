import assert from 'node:assert/strict';
import test from 'node:test';
import { createIntroductionReportRequest, createComePlayReportRequest, createNearbyPlayerReportRequest,
  createNearbyPodReportRequest } from './public-introduction-report-request.mjs';

const digest = 'a'.repeat(64);
const listing = { areaId: 'fixture-salem', listingId: 'nl_peer' };
for (const [prefix, create, source] of [
  ['INTRODUCTION_REPORT', createIntroductionReportRequest, { introductionId: 'introduction_' + digest }],
  ['COME_PLAY_REPORT', createComePlayReportRequest, { comePlayId: 'come_play_' + digest }],
  ['NEARBY_PLAYER_REPORT', createNearbyPlayerReportRequest, listing],
  ['NEARBY_POD_REPORT', createNearbyPodReportRequest, listing],
]) test(prefix + ' distinguishes a full report list from changed content and lost replies', async () => {
  const lease = { status: 'authorized', uid: 'fixture', targetAccountId: 'acct_viewer', sessionKey: {}, hostEpoch: 1, profileEpoch: 1, viewGeneration: 1 };
  const payload = { ...source, publicationRevision: 1, reason: 'spam', requestId: 'report_fixture' };
  let result = 'LIMIT';
  const attempts = [];
  const handle = create({
    getAccountAccess: () => lease, isAccountAccessCurrent: value => value === lease, getAccountToken: async () => 'fixture',
    async fetchImpl(path, init) {
      if (path.endsWith('/capability')) return Response.json({ enabled: true, syntheticOnly: true });
      attempts.push(init.body);
      if (!result) throw new Error('Lost response');
      return Response.json({ error: { code: prefix + '_' + result, message: 'Private details' } }, { status: 409 });
    },
  }).open();
  try {
    await assert.rejects(handle.submit(payload), { code: prefix + '_LIMIT', status: 409,
      message: 'Report limit reached. This report was not submitted.' });
    assert.equal(handle.hasUncertain(), false);
    result = 'CONFLICT';
    await assert.rejects(handle.submit(payload), { code: prefix + '_CONFLICT', status: 409 });
    result = null;
    await assert.rejects(handle.submit(payload), { code: prefix + '_UNKNOWN' });
    result = 'LIMIT';
    await assert.rejects(handle.retry(), { code: prefix + '_UNKNOWN' });
    assert.equal(handle.hasUncertain(), true);
    assert.equal(attempts[3], attempts[2]);
  } finally { handle.close(); }
});
