import { isDeepStrictEqual } from 'node:util';
import { digest } from './competition-values.js';
import { exact, hex } from './community-friendship-store.js';
import { beginReadInvalidation } from './pending-read.js';

const failure = (status = 503) => Object.assign(new Error('Moderation unavailable.'), { status,
  code: status === 409 ? 'COMMUNITY_SOCIAL_CONFLICT' : 'COMMUNITY_SOCIAL_STORAGE' });

// Marks live in the same CAS record as immutable content. An interrupted
// decision needs either a durable receipt or a fence against its delayed PUT.
export function moderationFields(row, validId, max) {
  if (!Object.hasOwn(row ?? {}, 'moderation')) return [];
  const marks = row.moderation;
  if (!marks || !exact(marks, Object.keys(marks)) || Object.keys(marks).length > max) throw failure();
  for (const [id, mark] of Object.entries(marks)) {
    if (!validId(id) || !(exact(mark, ['receipt']) && hex(mark.receipt)
      || exact(mark, ['fences']) && Array.isArray(mark.fences) && mark.fences.length <= 50 && mark.fences.every(hex))) throw failure();
  }
  return ['moderation'];
}

export function hidden(row, id) {
  return Boolean(row?.moderation?.[id]?.receipt);
}

export async function moderateItem(store, { path, decode, exists, keys, id }, reportId, mode, confirm) {
  const token = digest(['personal-moderation-v1', reportId]);
  const status = row => {
    const mark = row?.moderation?.[id];
    if (mark?.receipt === token) return 'committed';
    if (mark?.receipt || mark?.fences?.includes(token) || !row || !exists(row)) return 'retired';
    return 'available';
  };
  if (mode === 'inspect') return status(decode(await store.read(path)));
  const releases = [];
  try {
    let expected;
    const saved = await store.update(path, raw => {
      const row = decode(raw);
      if (status(row) !== 'available') return (expected = raw);
      const fences = row.moderation?.[id]?.fences ?? [];
      const mark = mode === 'hide' ? { receipt: token } : { fences: [...fences, token] };
      expected = decode({ ...row, moderation: { ...row.moderation, [id]: mark } });
      return expected;
    }, { beforeWrite: async () => {
      await confirm?.();
      if (mode === 'hide' && !releases.length) for (const key of keys) releases.push(beginReadInvalidation(store, key));
    } });
    if (expected === undefined || !isDeepStrictEqual(saved, expected)) throw failure();
    const result = status(decode(saved));
    if (mode === 'hide' && result !== 'committed') throw failure(409);
    return result;
  } finally { for (const finish of releases) finish(); }
}
