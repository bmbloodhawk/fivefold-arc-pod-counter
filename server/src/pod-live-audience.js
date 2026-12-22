import { digest } from './competition-values.js';

export function podLiveSeat(account, podId, member) {
  return digest(['pod-live-seat-v1', account, podId, member.id, member.identityId, member.membershipRevision ?? 0,
    member.role, member.moderator === true, Object.hasOwn(member, 'historyFromVersion'), member.historyFromVersion ?? null]);
}

// A page is usually served just before its event stream opens. Keep only
// server-observed author IDs for this viewer and Pod. Never trust client
// labels or retain messages here. Other workers may serve different pages.
// Bind the opaque header to the exact service result without changing its
// public shape. Only the HTTP and live adapters read this ephemeral metadata.
const receipts = new WeakMap();
export const podAudienceToken = result => receipts.get(result);

export function forwardPodAudience(source, result) {
  if (receipts.has(source)) receipts.set(result, receipts.get(source));
  return result;
}

export function createPodLiveAudience(blocks, codec) {
  function capture(result, viewer, pod, seat, authors) {
    if (codec) receipts.set(result, codec.seal(viewer, pod, seat, authors));
    delivered(viewer, pod, authors);
  }
  function restore(viewer, pod, seat, tokens) {
    if (!codec) throw new Error('Pod audience unavailable.');
    const authors = new Set();
    for (const token of tokens) {
      for (const id of codec.open(viewer, pod, seat, token)) authors.add(id);
      if (authors.size > 256) throw new Error('Pod audience unavailable.');
    }
    delivered(viewer, pod, authors);
  }
  const active = new Map(), recent = new Map();
  const key = (viewer, pod) => JSON.stringify([viewer, pod]);
  function remove(row) {
    if (recent.get(row.key) === row) recent.delete(row.key);
    if (active.get(row.key) === row) active.delete(row.key);
    clearTimeout(row.timer);
    row.retired = true;
    row.authors.clear();
  }
  function remember(row) {
    recent.delete(row.key);
    if (!row.authors.size && !row.full) return;
    if (recent.size >= 64) remove(recent.values().next().value);
    recent.set(row.key, row);
    clearTimeout(row.timer);
    row.timer = setTimeout(() => remove(row), 60000);
    row.timer.unref?.();
  }
  function lookup(viewer, pod) {
    const id = key(viewer, pod);
    return active.get(id) ?? recent.get(id) ?? { key: id, viewer, authors: new Set(), readers: 0 };
  }
  function delivered(viewer, pod, authors) {
    const row = lookup(viewer, pod);
    for (const author of authors) {
      if (!author || author === viewer || row.authors.has(author)) continue;
      if (row.authors.size >= 256) { row.full = true; break; }
      row.authors.add(author);
    }
    if (!row.readers) remember(row);
  }
  function open(viewer, pod) {
    const row = lookup(viewer, pod);
    recent.delete(row.key);
    clearTimeout(row.timer);
    active.set(row.key, row);
    row.readers++;
    let closed = false;
    return {
      close() {
        if (closed) return;
        closed = true;
        if (--row.readers || row.retired) return;
        active.delete(row.key);
        remember(row);
      },
      async current() {
        if (closed || row.retired) return false;
        if (row.full) { remove(row); return false; }
        const authors = [...row.authors];
        for (let i = 0; i < authors.length; i += 16) {
          const hidden = await blocks.blockedAmong(viewer, authors.slice(i, i + 16));
          if (closed || row.retired) return false;
          if (hidden.length) { remove(row); return false; }
        }
        return true;
      },
    };
  }
  function retirePair(a, b) {
    // Keep the short handoff window if the page arrived before the
    // subscription. Otherwise a local block during that gap goes unseen.
    for (const row of active.values()) {
      if (row.viewer === a || row.viewer === b) remove(row);
    }
  }
  return { enabled: !!codec, capture, restore, delivered, open, retirePair };
}
