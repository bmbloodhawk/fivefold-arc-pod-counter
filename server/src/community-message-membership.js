import { cleanText, digest } from './competition-values.js';
import { watchPendingRead } from './pending-read.js';

const memberIdValid = id => typeof id === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(id);

function seat(scope, id) {
  if (!memberIdValid(id)) return null;
  const row = scope.members[id];
  if (row?.id !== id || row.kind !== 'member' || row.status !== 'active' || !row.identityId) return null;
  const revision = Object.hasOwn(row, 'membershipRevision') ? row.membershipRevision : 0;
  if (!Number.isSafeInteger(revision) || revision < 0 || revision > scope.version) return null;
  return [id, row.identityId, revision];
}

function alias(directory, podId, [id, identity]) {
  const row = directory.aliases[podId + '_' + id];
  if (!directory.identities[identity] || row?.identityId !== identity) return null;
  return cleanText(row.name, 'Pod alias');
}

// Server-only witness. The caller checks block and message consent separately,
// and compares the token again before acting on a saved request.
export async function resolveMessageMembership(discovery, competitions, { viewer, track, watchAccess }, target) {
  const { podId, memberId } = target ?? {};
  const accounts = discovery.manifest?.accounts;
  if (!competitions || !accounts?.has(viewer) || typeof podId !== 'string' || !/^pod_[A-Za-z0-9_-]{1,96}$/.test(podId)
    || !memberIdValid(memberId) || (discovery.socialScope !== undefined
      && discovery.socialScope?.allowsPod?.(podId) !== true)) return null;
  const { history } = discovery;
  const observers = [];
  function watch(store, keys) {
    track(watchPendingRead(store, keys));
    observers.push([store, keys]);
  }
  try {
    watch(competitions.store, [viewer, podId, podId + '/' + memberId]);
    const identity = await competitions.identity(viewer);
    watch(competitions.store, [podId + '/' + identity]);
    const scope = await competitions.observeScope('pod', podId);
    const viewerMemberId = competitions.member(scope, identity).id;
    if (memberId === viewerMemberId) return null;
    const me = seat(scope, viewerMemberId), other = seat(scope, memberId);
    if (!me || !other || me[1] !== identity || other[1] === identity) return null;
    const directory = await competitions.participantDirectory(scope, null, [viewerMemberId, memberId]);
    const profile = competitions.identityStore ? await competitions.identityStore.profile(other[1]) : directory.identities[other[1]];
    const peer = [...accounts].find(account => digest(account) === profile?.accountKey);
    if (!peer || peer === viewer) return null;
    watch(competitions.store, [peer, podId + '/' + viewerMemberId]);
    watch(history.store, [viewer, peer]);
    if (await competitions.identity(peer) !== other[1] || await history.isAccountAvailable(viewer) !== true
      || await history.isAccountAvailable(peer) !== true) return null;
    const current = await competitions.observeScope('pod', podId);
    const binding = (a, b) => digest(['message-membership-v1', podId, ...(viewerMemberId < memberId ? [a, b] : [b, a])]);
    const token = binding(me, other);
    if (current.version !== scope.version || token !== binding(seat(current, viewerMemberId), seat(current, memberId))) return null;
    const displayName = alias(directory, podId, other), viewerName = alias(directory, podId, me);
    if (!displayName || !viewerName) return null;
    const podName = cleanText(current.name, 'Pod name');
    // Unavailable contacts must not leave live observers on private activity.
    for (const [store, keys] of observers) watchAccess?.(store, keys);
    return { peer, version: current.version, viewerMemberId, displayName, viewerName, podName, token };
  } catch (error) {
    if ([400, 403, 404].includes(error?.status)) return null;
    throw error;
  }
}
