// A notification can only invalidate a pending read. It never supplies data
// or grants access. Other processes still need fresh storage observations.
const readers = new WeakMap();

export function watchPendingRead(store, keys) {
  let pending = readers.get(store);
  if (!pending) {
    pending = new Set();
    readers.set(store, pending);
  }
  const watched = new Set(keys);
  pending.add(watched);
  return () => {
    pending.delete(watched);
    return watched.size === 0;
  };
}

export function invalidatePendingRead(store, key) {
  for (const keys of readers.get(store) ?? []) if (keys.has(key)) keys.clear();
}
