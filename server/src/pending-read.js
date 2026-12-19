// A notification can only invalidate a pending read. It never supplies data
// or grants access. Other processes still need fresh storage observations.
const readers = new WeakMap();
const writes = new WeakMap();

export function watchPendingRead(store, keys) {
  let pending = readers.get(store);
  if (!pending) {
    pending = new Set();
    readers.set(store, pending);
  }
  const watched = new Set(keys);
  const active = writes.get(store);
  if (active?.size) for (const key of watched) if (active.has(key)) watched.clear();
  pending.add(watched);
  return () => {
    pending.delete(watched);
    return watched.size === 0;
  };
}

export function invalidatePendingRead(store, key) {
  for (const keys of readers.get(store) ?? []) if (keys.has(key)) keys.clear();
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
