import { digest } from './competition-values.js';
import { scopePath } from './competitions.js';
import { capturePodPublisherBinding, exactPodListingShape, podListingId, PodPublicListings } from './community-nearby-pod-listings.js';
import { createBoundedPublicReportRepository } from './public-introduction-reports.js';

export const nearbyPodReportId = value => typeof value === 'string' && /^nearby_pod_report_[a-f0-9]{64}$/.test(value);
export const validPostRef = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const nearbyPodReportIdFor = (reporter, listingId, revision, postRef) =>
  'nearby_pod_report_' + digest([reporter, listingId, revision, ...(postRef === undefined ? [] : [postRef])]);
export const nearbyPodReportFailure = (suffix, status = 503) => Object.assign(new Error('Nearby Pod report is unavailable.'),
  { code: 'NEARBY_POD_REPORT_' + suffix, status });
// All reports under one owner tenure share the erasure index, including
// separate reports about individual posts on the same listing revision.
const sourceTag = ({ podId, ownerBinding }) => digest({ podId, ownerBinding });
const bindingFields = ['podId', 'ownerBinding'];

const Repository = createBoundedPublicReportRepository({
  base: 'nearby-pod-report', scope: 'nearby-pod-listing', sourceField: 'listingId',
  idFor: (reporter, listing, revision, binding) => nearbyPodReportIdFor(reporter, listing, revision, binding.postRef),
  validId: nearbyPodReportId, validSource: id => typeof id === 'string' && /^nl_[A-Za-z0-9_-]{1,64}$/.test(id),
  fail: nearbyPodReportFailure,
  sourceBinding: {
    tag: sourceTag,
    capture(binding, author) {
      const post = Object.hasOwn(binding ?? {}, 'postRef');
      const direct = post && Object.hasOwn(binding, 'postId');
      if (!exactPodListingShape(binding, [...bindingFields, ...(post ? ['postRef'] : []), ...(direct ? ['postId'] : [])])
        || post && !validPostRef(binding.postRef)
        || direct && (typeof binding.postId !== 'string' || !/^post_[a-f0-9]{64}$/.test(binding.postId))
        || !podListingId(binding.podId)) throw nearbyPodReportFailure('STORAGE');
      const ownerBinding = capturePodPublisherBinding(binding.ownerBinding);
      if (author !== ownerBinding.accountId) throw nearbyPodReportFailure('STORAGE');
      return { podId: binding.podId, ownerBinding, ...(post ? { postRef: binding.postRef } : {}),
        ...(direct ? { postId: binding.postId } : {}) };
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
