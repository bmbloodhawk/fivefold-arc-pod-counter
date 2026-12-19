import { updateWithInvalidation, watchPendingRead } from './pending-read.js';

// A receipt-only change keeps the same public revision. Replacing the card
// must suppress the old revision even while the write acknowledgement waits.
const key = (path, revision) => path + '/' + revision;
export function updatePublication(store, path, change, options) {
  return updateWithInvalidation(store, path, (before, after) =>
    before?.revision && before.revision !== after?.revision ? [key(path, before.revision)] : [], change, options);
}

export function watchPublication(store, path, revision, blocks, viewer, owner) {
  const finishPoint = watchPendingRead(store, [key(path, revision)]);
  const finishAccounts = watchPendingRead(blocks.store, [viewer, owner]);
  const finishBlocks = viewer !== owner && blocks.watchBetween(viewer, owner);
  return () => {
    const changed = finishPoint(), retired = finishAccounts(), blocked = finishBlocks && finishBlocks();
    return changed || retired || blocked;
  };
}

// Hold each check through the slower candidates and the final viewer check.
// Filter before ranking so the visible count and paging flag stay consistent.
export async function currentListings(read) {
  const checks = new Map();
  let result;
  try {
    result = await read((point, finish) => checks.set(point, finish));
  } finally {
    for (const [point, finish] of checks) if (finish()) checks.delete(point);
  }
  return { accountId: result.accountId, data: result.data.filter(row => checks.has(row.point)) };
}
