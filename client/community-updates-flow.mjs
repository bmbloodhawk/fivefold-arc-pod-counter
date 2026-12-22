import { mountCommunityInboxView } from './community-inbox-view.mjs?v=17';
import { mountPodGroupView } from './pod-group-view.mjs?v=64';

import { createPodFriendlyChallengesView } from './pod-friendly-challenges-view.mjs?v=8';

const mounted = new WeakMap();

// One parent lease owns the list, selected child and Back restoration together.
export function mountCommunityUpdatesFlow({ root, inboxRequests, discussionsRequests, invitationRequests, isForeground = () => true,
  onUnavailable, podNames, loadPodNames, mountDiscussion = mountPodGroupView } = {}) {
  mounted.get(root)?.close();
  const handle = inboxRequests.open(); let closed = false, child = null, childMode = false, origin, returning = false, childStatus, childGeneration = 0;
  const owner = { close, back, ready: null }; mounted.set(root, owner);
  const current = () => !closed && mounted.get(root) === owner && isForeground() && handle.isCurrent();
  function close() {
    if (closed) return; closed = true; childGeneration++; child?.close(); child = null; view.close();
    if (mounted.get(root) === owner) { mounted.delete(root); root.replaceChildren(); }
  }
  function unavailable() { if (closed) return; close(); onUnavailable?.(); }
  async function restore(force = false, message) {
    if (returning || !current()) { if (!current()) unavailable(); return; }
    if (!force && child?.hasDrafts?.()) {
      childStatus.textContent = 'Your draft is still here. Post it or clear the text before going back.'; child.focusDraft?.(); return;
    }
    returning = true; childGeneration++; child?.close(); child = null; childMode = false;
    try { await view.resume(origin, message); }
    catch { if (current()) unavailable(); }
    finally { returning = false; }
  }
  function back() { if (!childMode) return false; void restore(); return true; }
  async function openNotice(id) {
    const lease = handle.pinnedLease(); let selection;
    try { selection = await handle.openNotice(id); }
    catch (cause) { if (current()) await view.refresh(); throw cause; }
    if (!current()) return;
    const invitation = selection.data.kind === 'pod-invitation', announcement = selection.data.kind === 'pod-meetup-announcement';
    const friendly = selection.data.kind === 'pod-friendly-challenge', mention = selection.data.kind === 'pod-mention';
    const source = invitation ? invitationRequests.fromInvitation(lease, selection)
      : announcement ? discussionsRequests.fromMeetupAnnouncement(lease, selection)
        : friendly ? discussionsRequests.fromFriendlyChallenge(lease, selection)
          : mention ? discussionsRequests.fromMention(lease, selection) : discussionsRequests.fromSelection(lease, selection);
    origin = view.suspend(id); childMode = true; const generation = ++childGeneration;
    const doc = root.ownerDocument, backButton = doc.createElement('button'), surface = doc.createElement('div');
    childStatus = doc.createElement('p'); childStatus.setAttribute('role', 'status');
    backButton.type = 'button'; backButton.className = 'secondary-action'; backButton.textContent = 'Back to Updates';
    backButton.addEventListener('click', back); root.replaceChildren(backButton, childStatus, surface);
    const childCurrent = () => childMode && generation === childGeneration && current();
    if (friendly) {
      child = { close: source.close };
      try {
        await source.opened;
        if (!childCurrent()) { source.close(); return; }
        const challenge = createPodFriendlyChallengesView({
          root: surface, discussions: doc.createElement('section'), api: source.friendly, members: [],
          live: () => childCurrent() && source.isCurrent(), createId: () => globalThis.crypto.randomUUID(), showBack: false,
        });
        child = { close() { challenge.close(); source.close(); }, hasDrafts: challenge.hasDrafts, focusDraft: challenge.focusDraft };
        challenge.openFromUpdate(selection.data.challengeId, () => restore(true), backButton);
      } catch {
        if (childCurrent()) await restore(true, 'This challenge is unavailable.');
        else source.close();
      }
      return;
    }
    async function recheck() {
      if (!childCurrent()) throw new Error('Updates closed.');
      let fresh;
      try { fresh = await handle.openNotice(id); }
      catch (cause) { if (cause?.code === 'UPDATES_TARGET_UNAVAILABLE' && childCurrent())
        await restore(true, invitation ? 'That invitation is unavailable.' : announcement ? 'That meetup is unavailable.' : mention ? 'That post is unavailable.' : undefined); throw cause; }
      if (!childCurrent()) throw new Error('Updates closed.');
      source.trackSelection?.(fresh);
      return fresh;
    }
    const selectedHandle = invitation ? { ...source, async challengeState() {
      const fresh = await recheck();
      return { targetAccountId: fresh.targetAccountId, data: fresh.data.participation };
    } } : announcement || mention ? { ...source, async history() {
      const fresh = await recheck();
      const { podId, entry } = fresh.data;
      return { targetAccountId: fresh.targetAccountId, data: { podId, entries: [entry], nextCursor: null } };
    } } : { ...source, comments: async (parentId, page = {}) => {
      if (!childCurrent()) throw new Error('Updates closed.');
      if (parentId === selection.data.parentId && (page.cursor ?? null) === null) {
        const fresh = await recheck();
        const { podId, parentRemoved, entries, nextCursor } = fresh.data;
        return { targetAccountId: fresh.targetAccountId, data: { podId, parentId, parentRemoved, entries, nextCursor } };
      }
      return source.comments(parentId, page);
    } };
    try {
      const { planId, postId, parentId } = selection.data;
      const candidate = mountDiscussion({ root: surface, handle: selectedHandle, discussions: !invitation, showBack: false,
        updatesRootId: announcement ? planId : mention ? postId : parentId,
        ...(invitation ? { selectedInvitation: selection.data, challengeContext: { viewerMemberId: selection.data.participation.memberId } }
          : announcement ? {} : mention ? { selectedPost: selection.data.postId } : { selectedReply: selection.data }),
        isForeground: childCurrent, onUnavailable: () => {
          if (generation !== childGeneration || !childMode) return; if (current()) void restore(true); else unavailable();
        } });
      if (!childMode || generation !== childGeneration || !current()) { candidate.close(); source.close(); return; }
      child = candidate;
      if (announcement) backButton.focus();
      await candidate.ready;
      if (generation === childGeneration && !current()) unavailable();
    } catch { source.close(); if (current()) { childMode = false; await view.resume(origin); } else unavailable(); }
  }
  const view = mountCommunityInboxView({ root, handle, podNames, loadPodNames, isForeground: () => !childMode && current(), onUnavailable: unavailable, onOpenNotice: openNotice });
  owner.ready = view.ready; return owner;
}
