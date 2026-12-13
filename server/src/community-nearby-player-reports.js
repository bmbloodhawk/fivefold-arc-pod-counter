import { createHash } from 'node:crypto';
import { NearbyProfiles } from './community-nearby-profiles.js';
import { createBoundedPublicReportRepository } from './public-introduction-reports.js';

export const nearbyPlayerReportId = value => typeof value === 'string' && /^nearby_player_report_[a-f0-9]{64}$/.test(value);
export const nearbyPlayerListingId = value => typeof value === 'string' && /^nl_[A-Za-z0-9_-]{1,64}$/.test(value);
export const nearbyPlayerReportIdFor = (reporter, source, revision) =>
  'nearby_player_report_' + createHash('sha256').update(JSON.stringify([reporter, source, revision])).digest('hex');
export const nearbyPlayerReportFailure = (suffix, status = 503) => Object.assign(new Error('Nearby player report is unavailable.'),
  { code: 'NEARBY_PLAYER_REPORT_' + suffix, status });

const Repository = createBoundedPublicReportRepository({
  base: 'account-history/nearby-player-report', scope: 'nearby-player-listing', sourceField: 'listingId',
  idFor: nearbyPlayerReportIdFor, validId: nearbyPlayerReportId, validSource: nearbyPlayerListingId, fail: nearbyPlayerReportFailure,
});

export class NearbyPlayerReports extends Repository {
  constructor(store) {
    const profiles = new NearbyProfiles({ store });
    super(store, (point, id) => profiles.settleModeration(point.authorId, point.listingId, id,
      point.pendingHide ? point.publicationRevision : undefined),
      async (point, id) => (await profiles.read(point.authorId))?.moderationReceipt === id);
  }
}
