// A history boundary belongs to one membership. Evidence always comes from
// the original discussion root, never from a later edit or reply.
export async function canReadPodRoot(registry, member, podId, rootId) {
  if (!member) return false;
  if (!Object.hasOwn(member, 'historyFromVersion')) return true;
  const floor = member.historyFromVersion;
  if (!Number.isSafeInteger(floor) || floor < 1 || !rootId) return false;
  const version = await registry.discussionRootVersion(podId, rootId);
  return Number.isSafeInteger(version) && version >= floor;
}
