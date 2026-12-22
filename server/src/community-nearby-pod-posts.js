import { digest } from './competition-values.js';
import { isDeepStrictEqual } from 'node:util';
import { watchPendingRead } from './pending-read.js';
import { watchPublication } from './pending-publication.js';
import { captureNearbyTarget } from './community-nearby-request-values.js';
import { exactPodListingShape as shape, podListingFailure as failure, podListingPath, podListingKind } from './community-nearby-pod-listings.js';

const conflict = () => failure('NEARBY_CONFLICT', 409);
const version = value => Number.isSafeInteger(value) && value > 0;
const audience = (point, publicFromVersion) => ({ publicFromVersion, listingLifetime: point.publicationLifetime ?? point.revision });

function watch(discovery, viewer, id, point, track, watchAccess, listingWrite = false) {
  const { accountId: owner, memberId } = point.ownerBinding;
  const keys = [owner, id, id + '/' + memberId, id + '/visibility'];
  const path = podListingPath(id);
  // Moderation can hold the exact listing CAS while confirming the source.
  // Its own pending update invalidates that revision, never the account guard.
  if (listingWrite) track(watchPendingRead(discovery.blocks.store, [viewer, owner]));
  else track(watchPublication(discovery.registry.store, path, point.revision, discovery.blocks, viewer, owner));
  track(discovery.registry.watchPublicPodListing(id, owner));
  track(watchPendingRead(discovery.competitions.store, keys));
  if (!listingWrite) watchAccess?.(discovery.registry.store, [path + '/' + point.revision]);
  watchAccess?.(discovery.blocks.store, [viewer, owner]);
  watchAccess?.(discovery.competitions.store, keys);
}

// The caller authorizes the reporter or reviewer. Re-resolve the exact post
// against current owner, listing and audience before returning any text.
export async function resolveNearbyPodPost(discovery, podId, point, postRef, track, watchAccess,
  { listingWrite = false, viewer, postId, onResolved, onAudience } = {}) {
  if (typeof postRef !== 'string' || !/^[a-f0-9]{64}$/.test(postRef) || !point?.ownerBinding || !point.browseAreaId
    || !discovery.manifest.pods.has(podId) || !discovery.manifest.areas.has(point.browseAreaId)) return null;
  const owner = point.ownerBinding.accountId;
  if (!discovery.manifest.accounts.has(owner)
    || viewer !== undefined && (!discovery.manifest.accounts.has(viewer) || viewer === owner)) return null;
  const guards = [];
  const bind = track ?? (finish => guards.push(finish));
  let changed = false, result;
  try {
    watch(discovery, viewer ?? owner, podId, point, bind, watchAccess, listingWrite);
    if (viewer && listingWrite) bind(discovery.blocks.watchBetween(viewer, owner));
    const current = await discovery.ownerWitness(owner, podId);
    if (!version(current.publicFromVersion) || !isDeepStrictEqual(current.binding, point.ownerBinding)) return null;
    const [row] = await discovery.registry.publicPodTexts(podId, owner, audience(point, current.publicFromVersion),
      bind, watchAccess, { references: true, postRef, postId, onResolved });
    if (row?.postRef !== postRef || !isDeepStrictEqual(await discovery.listings.read(podId), point)) return null;
    await discovery.registry.confirmPublicPodListing({ kind: podListingKind, podId, ownerId: owner, ownerBinding: current.binding });
    if (viewer && (await discovery.blocks.blocks(viewer, owner) || await discovery.blocks.blocks(owner, viewer))) return null;
    const final = await discovery.ownerWitness(owner, podId);
    if (final.publicFromVersion !== current.publicFromVersion || !isDeepStrictEqual(final.binding, point.ownerBinding)
      || await discovery.history.isAccountAvailable(owner) !== true) return null;
    onAudience?.(audience(point, final.publicFromVersion));
    result = { text: row.text, createdAt: row.createdAt, postRef };
  } catch (error) {
    if (![403, 404, 409].includes(error?.status)) throw error;
  } finally {
    for (const finish of guards) if (finish()) changed = true;
  }
  return changed ? null : result ?? null;
}

export function createNearbyPodPosts(discovery, groups, notify) {
  // Hold the listing, membership and selected post guards through the final
  // account check. An optional snapshot keeps its own guards until disconnect.
  async function guarded(subject, target, operation) {
    const guards = [];
    let result, changed = false;
    try {
      result = await discovery.runForPosts(subject, target, viewer => operation(viewer, finish => guards.push(finish)));
    } finally {
      for (const finish of guards) if (finish()) changed = true;
    }
    if (changed) throw conflict();
    return result;
  }

  async function read(subject, target, input, watchAccess, references = false, captureAudience) {
    const selected = captureNearbyTarget(input);
    return guarded(subject, target, async (viewer, track) => {
      const witness = await discovery.resolveForRequest(viewer, selected);
      const { id, accountId: owner, point } = witness;
      watch(discovery, viewer, id, point, track, watchAccess);
      const current = await discovery.ownerWitness(owner, id);
      if (!isDeepStrictEqual(current.binding, point.ownerBinding)) throw conflict();
      const posts = current.publicFromVersion === undefined ? []
        : await discovery.registry.publicPodTexts(id, owner, audience(point, current.publicFromVersion), track, watchAccess, { references: references || !!captureAudience });
      await discovery.confirmForRequest(viewer, witness);
      const final = await discovery.ownerWitness(owner, id);
      if (!isDeepStrictEqual(final.binding, point.ownerBinding) || current.publicFromVersion !== final.publicFromVersion) throw conflict();
      captureAudience?.(digest([id, owner, audience(point, current.publicFromVersion), posts.slice(0, 3).map(row => row.postRef)]));
      return { posts: posts.slice(0, 3).map(({ text, createdAt, postRef }) => ({ text, createdAt, ...(references ? { postRef } : {}) })) };
    });
  }

  async function publish(subject, target, input) {
    if (!shape(input, ['podId', 'publicationRevision', 'publicFromVersion', 'createRequestId', 'text'])
      || !discovery.manifest.pods.has(input.podId) || !version(input.publicationRevision) || !version(input.publicFromVersion)
      || typeof input.text !== 'string' || !input.text.trim() || input.text.length > 500) throw failure('NEARBY_INPUT', 400);
    const { podId, publicationRevision, publicFromVersion, createRequestId, text } = input;
    const result = await guarded(subject, target, async (owner, track) => {
      const point = await discovery.listings.read(podId);
      if (!point?.browseAreaId || !discovery.manifest.areas.has(point.browseAreaId)
        || point.ownerBinding.accountId !== owner || point.revision !== publicationRevision) throw conflict();
      watch(discovery, owner, podId, point, track);
      const confirm = async () => {
        const current = await discovery.ownerWitness(owner, podId);
        if (current.publicFromVersion !== publicFromVersion || !isDeepStrictEqual(current.binding, point.ownerBinding)
          || !isDeepStrictEqual(await discovery.listings.read(podId), point)) throw conflict();
        await discovery.registry.confirmPublicPodListing({ kind: podListingKind, podId, ownerId: owner, ownerBinding: current.binding });
        await discovery.authority.confirm(subject, owner);
      };
      await confirm();
      const saved = await groups.create(subject, owner, { podId, kind: 'post', createRequestId, content: { text } },
        { audience: audience(point, publicFromVersion), confirm });
      await confirm();
      return saved.data.entry.id;
    });
    notify({ podId, id: result.data, kind: 'post' });
    return { accountId: result.accountId, data: { published: true } };
  }
  return { read, publish };
}
