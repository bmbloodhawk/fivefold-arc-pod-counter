import { CommunityFriendshipStore, friendId, friendFailure, hex, exact, relationship } from './community-friendship-store.js';
import { captureNearbyTarget } from './community-nearby-request-values.js';
import { digest } from './competition-values.js';
import { watchPendingRead } from './pending-read.js';

export { CommunityFriendshipStore, friendId };

const current = row => row?.state === 'pending' || row?.state === 'friends';
const same = (a, b) => a.every((item, i) => item === b[i]);
const ordered = (viewer, from, pair) => viewer === from ? pair : pair.reverse();

async function guarded(operation) {
  const guards = [];
  let result, changed = false;
  try { result = await operation(finish => guards.push(finish)); }
  finally { for (const finish of guards) if (finish()) changed = true; }
  if (changed) throw friendFailure();
  return result;
}
function capture(input) {
  const offer = input?.action === 'offer';
  if (!exact(input, ['action', 'requestId', ...(offer ? ['target', 'choiceToken'] : ['friendId', 'revision'])])
    || typeof input.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)) throw friendFailure(400);
  if (offer) {
    const target = captureNearbyTarget(input.target);
    if (target.kind !== 'player' || !hex(input.choiceToken)) throw friendFailure(400);
    return { action: input.action, requestId: input.requestId, target, choiceToken: input.choiceToken };
  }
  if (!['accept', 'cancel', 'decline', 'unfriend'].includes(input.action) || !hex(input.friendId)
    || !Number.isSafeInteger(input.revision) || input.revision < 1) throw friendFailure(400);
  return { action: input.action, requestId: input.requestId, friendId: input.friendId, revision: input.revision };
}

export function createCommunityFriendships(discovery) {
  if (!discovery?.currentFriendMatch || !discovery.manifest?.accounts) return null;
  const { history, blocks, authority, manifest } = discovery;
  const repository = new CommunityFriendshipStore(history.store);
  const enrolled = (viewer, peer) => viewer !== peer && manifest.accounts.has(viewer) && manifest.accounts.has(peer);
  function run(subject, target, operation) {
    if (!discovery.allowsSubject(subject)) throw friendFailure(403);
    return guarded(track => authority.run(subject, target, {}, async viewer => {
      if (!discovery.allowsPair(subject, viewer)) throw friendFailure(403);
      track(watchPendingRead(history.store, [viewer]));
      return operation(viewer, track);
    }));
  }
  function watch(viewer, peer, track, watchAccess) {
    track(blocks.watchBetween(viewer, peer));
    track(watchPendingRead(history.store, [viewer, peer]));
    watchAccess?.(history.store, [viewer, peer, digest(viewer + ':' + peer), digest(peer + ':' + viewer)]);
  }
  async function allowed(viewer, peer, row) {
    return current(row) && enrolled(viewer, peer) && await history.isAccountAvailable(peer) === true
      && await repository.current(row) && await repository.retained(viewer, peer);
  }
  // Friendship survives unmatching, but the previous match does not grant
  // permanent access to a player's old Nearby name.
  async function alias(viewer, peer, track, watchAccess) {
    const match = await discovery.currentFriendMatch(viewer, peer, undefined, track, watchAccess);
    // Use the same viewer-specific label as discussion replies and public posts.
    return match?.other.displayName ?? 'Player ' + friendId(viewer, peer).slice(0, 8);
  }
  async function accepted(viewer, peer, track, watchAccess) {
    if (!track) return guarded(bind => accepted(viewer, peer, bind, watchAccess));
    if (!enrolled(viewer, peer)) return false;
    watch(viewer, peer, track, watchAccess);
    const row = await repository.read(viewer, peer, track, watchAccess);
    return row?.state === 'friends' && await history.isAccountAvailable(viewer) === true && await allowed(viewer, peer, row);
  }
  async function friendAlias(viewer, peer, track, watchAccess) {
    if (!track) return guarded(bind => friendAlias(viewer, peer, bind, watchAccess));
    return await accepted(viewer, peer, track, watchAccess) ? alias(viewer, peer, track, watchAccess) : null;
  }
  function feedCandidates(viewer, track) {
    if (typeof track !== 'function' || !manifest.accounts.has(viewer)) throw friendFailure(403);
    return repository.indexedPeers(viewer, track);
  }
  function feedAliases(viewer, track, watchAccess, index) {
    if (typeof track !== 'function' || !manifest.accounts.has(viewer)) throw friendFailure(403);
    // Share only this read's index lookup, even if authors resolve concurrently.
    // Every indexed peer still requires the complete current friendship proof.
    let lookup = index;
    return async peer => {
      if (!enrolled(viewer, peer)) return null;
      const indexed = await (lookup ??= repository.indexedPeers(viewer, track));
      return indexed(peer) ? friendAlias(viewer, peer, track, watchAccess) : null;
    };
  }
  // The caller already checked both block epochs for this exact mutual
  // match and holds its publication, account and choice guards.
  async function matchStatus(viewer, peer, versions, track) {
    if (!enrolled(viewer, peer)) return null;
    const row = await repository.read(viewer, peer, track);
    if (!current(row) || !same(row.versions, ordered(viewer, row.from, versions))
      || !await repository.retained(viewer, peer)) return null;
    return relationship(row, viewer).status;
  }
  // The pending summary shares its caller's guards across all requested
  // categories. No match or display alias is needed to count an offer.
  async function incomingCount({ viewer, track }, peers, visible) {
    let count = 0;
    for (const row of await repository.rows(viewer, track, undefined, peers)) {
      if (row.state !== 'pending' || row.to !== viewer || !enrolled(viewer, row.from)) continue;
      watch(viewer, row.from, track);
      if (await allowed(viewer, row.from, row)) { visible?.push(row.from); count++; }
    }
    return count;
  }

  async function list(subject, target, input, subscribe, { captureContributors, contributors } = {}) {
    const watchAccess = contributors === undefined ? subscribe : undefined;
    if (!exact(input, [])) throw friendFailure(400);
    return run(subject, target, async (viewer, track) => {
      if (!manifest.accounts.has(viewer) || contributors !== undefined && (!Array.isArray(contributors)
        || contributors.length >= manifest.accounts.size || new Set(contributors).size !== contributors.length
        || contributors.some(peer => !enrolled(viewer, peer)))) throw friendFailure();
      // Scope only pair lookups. The current index and both retention
      // records remain authoritative even for a previously displayed peer.
      const rows = await repository.rows(viewer, track, watchAccess, contributors);
      const byPeer = new Map(rows.map(row => [row.from === viewer ? row.to : row.from, row]));
      const friendships = [], visible = [];
      for (const peer of manifest.accounts) {
        const row = byPeer.get(peer);
        if (!row || !enrolled(viewer, peer)) continue;
        watch(viewer, peer, track, watchAccess);
        if (!await allowed(viewer, peer, row)) continue;
        const displayName = await alias(viewer, peer, track, watchAccess);
        friendships.push({ ...relationship(row, viewer), displayName });
        visible.push(peer);
      }
      captureContributors?.(Object.freeze(visible));
      return { friendships };
    });
  }

  async function change(subject, target, input) {
    const action = capture(input);
    return run(subject, target, async (viewer, track) => {
      const offer = action.action === 'offer', accept = action.action === 'accept';
      const peer = offer ? (await discovery.resolveForRequest(viewer, action.target)).accountId
        : [...manifest.accounts].find(id => friendId(viewer, id) === action.friendId);
      if (!enrolled(viewer, peer)) throw friendFailure();
      watch(viewer, peer, track);
      const row = await repository.read(viewer, peer);
      const last = digest(['friend-action-v1', viewer, action]);
      if (row?.last === last) {
        if (current(row) && !await allowed(viewer, peer, row)) throw friendFailure();
        return { saved: true };
      }
      if (row?.state === 'closed' || !offer && (!current(row) || row.revision !== action.revision)) throw friendFailure();
      const revision = (row?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) throw friendFailure();
      let next;
      async function confirm() {
        await authority.confirm(subject, viewer);
        if (await history.isAccountAvailable(peer) !== true) throw friendFailure();
        if (!offer && !await allowed(viewer, peer, row)) throw friendFailure();
        if (offer || accept) {
          const match = await discovery.currentFriendMatch(viewer, peer, action.choiceToken, track);
          if (!match) throw friendFailure();
          const { own, other, versions } = match;
          const profiles = [own.revision, other.revision];
          if (offer && (other.listingId !== action.target.listingId || other.revision !== action.target.publicationRevision
            || other.browseAreaId !== action.target.areaId)) throw friendFailure();
          const expected = next ?? (offer ? null : row);
          if (expected && (!same(expected.versions, ordered(viewer, expected.from, versions))
            || !same(expected.profiles, ordered(viewer, expected.from, profiles)))) throw friendFailure();
          return { profiles, versions };
        }
      }
      if (offer) {
        if (current(row) && await repository.current(row)) throw friendFailure();
        const { profiles, versions } = await confirm();
        const offers = row?.offers ?? [];
        if (offers.includes(last) || offers.length >= 128) throw friendFailure();
        next = { state: 'pending', from: viewer, to: peer, profiles, versions, last, revision, offers: [...offers, last] };
        await repository.register(viewer, peer);
      } else {
        const direction = relationship(row, viewer).status;
        if (direction !== ({ accept: 'incoming', decline: 'incoming', cancel: 'outgoing', unfriend: 'friends' })[action.action]) throw friendFailure();
        next = accept ? { ...row, state: 'friends', revision, last } : { state: 'ended', revision, last, offers: row.offers };
      }
      await repository.save(viewer, peer, row, next, async () => {
        await confirm();
        if (offer && !await repository.retained(viewer, peer)) throw friendFailure();
      });
      const saved = await repository.read(viewer, peer, track);
      if (saved?.last !== last || current(saved) && !await allowed(viewer, peer, saved)) throw friendFailure();
      return { saved: true };
    });
  }
  return { allowsSubject: subject => discovery.allowsSubject(subject), friendId, accepted, friendAlias, feedAliases, feedCandidates, matchStatus, incomingCount, list, change };
}
