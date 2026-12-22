// A notification can only invalidate a pending read. It never supplies data
// or grants access. Other processes still need fresh storage observations.
const readers = new WeakMap();
const writes = new WeakMap();

export function watchPendingRead(store, keys, onInvalidate) {
  let pending = readers.get(store);
  if (!pending) {
    pending = new Set();
    readers.set(store, pending);
  }
  const watched = new Set(keys);
  const active = writes.get(store);
  if (active?.size) for (const key of watched) if (active.has(key)) watched.clear();
  const reader = { watched, onInvalidate };
  pending.add(reader);
  if (!watched.size) onInvalidate?.();
  return () => {
    pending.delete(reader);
    return watched.size === 0;
  };
}

export function invalidatePendingRead(store, key) {
  for (const { watched, onInvalidate } of readers.get(store) ?? []) {
    if (!watched.has(key)) continue;
    watched.clear();
    // A disconnected reader cannot interrupt revocation or another reader.
    try { onInvalidate?.(); } catch { /* The invalidation remains effective. */ }
  }
}

// A reader can start after a conditional write was prepared, sample the old
// value, then return before the write acknowledgement. Cover that interval
// even when more than one writer is replacing the same value.
export function beginReadInvalidation(store, key) {
  let active = writes.get(store);
  if (!active) writes.set(store, active = new Map());
  active.set(key, (active.get(key) ?? 0) + 1);
  invalidatePendingRead(store, key);
  return () => {
    const remaining = active.get(key) - 1;
    if (remaining) active.set(key, remaining);
    else active.delete(key);
  };
}

// An update may retry its synchronous callback against different snapshots.
// Keep each affected key guarded until that writer settles, including errors.
export async function updateWithInvalidation(store, path, affected, change, options) {
  const pending = new Map();
  try {
    return await store.update(path, raw => {
      const value = change(raw);
      if (value !== raw) for (const key of affected(raw, value)) {
        if (!pending.has(key)) pending.set(key, beginReadInvalidation(store, key));
      }
      return value;
    }, options);
  } finally {
    for (const finish of pending.values()) finish();
  }
}
