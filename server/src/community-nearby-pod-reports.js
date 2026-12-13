import { digest } from './competition-values.js';
import { scopePath } from './competitions.js';
import { capturePodPublisherBinding, exactPodListingShape, podListingId, PodPublicListings } from './community-nearby-pod-listings.js';
import { createBoundedPublicReportRepository } from './public-introduction-reports.js';

export const nearbyPodReportId = value => typeof value === 'string' && /^nearby_pod_report_[a-f0-9]{64}$/.test(value);
export const nearbyPodReportIdFor = (reporter, listingId, revision) => 'nearby_pod_report_' + digest([reporter, listingId, revision]);
export const nearbyPodReportFailure = (suffix, status = 503) => Object.assign(new Error('Nearby Pod report is unavailable.'),
  { code: 'NEARBY_POD_REPORT_' + suffix, status });
const sourceTag = binding => digest(binding);
const bindingFields = ['podId', 'ownerBinding'];

const Repository = createBoundedPublicReportRepository({
  base: 'nearby-pod-report', scope: 'nearby-pod-listing', sourceField: 'listingId',
  idFor: nearbyPodReportIdFor, validId: nearbyPodReportId, validSource: id => typeof id === 'string' && /^nl_[A-Za-z0-9_-]{1,64}$/.test(id),
  fail: nearbyPodReportFailure,
  sourceBinding: {
    tag: sourceTag,
    capture(binding, author) {
      if (!exactPodListingShape(binding, bindingFields) || !podListingId(binding.podId)) throw nearbyPodReportFailure('STORAGE');
      const ownerBinding = capturePodPublisherBinding(binding.ownerBinding);
      if (author !== ownerBinding.accountId) throw nearbyPodReportFailure('STORAGE');
      return { podId: binding.podId, ownerBinding };
    },
  },
});

export class NearbyPodReports extends Repository {
  constructor(store) {
    const listings = new PodPublicListings({ store });
    super(store, (point, reportId) => listings.settleModeration(point.sourceBinding.podId, point.sourceBinding.ownerBinding,
      point.listingId, reportId, point.pendingHide ? point.publicationRevision : undefined),
      async (point, id) => (await listings.read(point.sourceBinding.podId))?.moderationReceipt === id,
      async point => {
        const { podId } = point.sourceBinding, base = scopePath('pod', podId).slice(0, -5);
        const [id, kind, deleted] = await Promise.all([
          store.read(base + '/id.json'), store.read(base + '/kind.json'), store.read(base + '/deleted.json'),
        ]);
        if (id !== null && (id !== podId || kind !== 'pod') || deleted !== null && typeof deleted !== 'boolean') throw nearbyPodReportFailure('STORAGE');
        return id === podId && deleted !== true;
      });
  }

  eraseListingTenure({ podId, ownerId, ownerBinding }) {
    return this.eraseSource(ownerId, sourceTag({ podId, ownerBinding }));
  }
}
