// Manual definitions only. Runtime values and explicit Clear mana belong to a later UI/runtime slice.
// Provisional, measured engineering guards for an unexposed module; these are not tier allowances.
export const TRACKER_PROFILE_LIMITS = Object.freeze({ rows: 64, bytes: 32 * 1024 });
const invalid = () => Object.assign(new Error('Choose valid manual tracker labels, types and starting amounts.'), {
  status: 400, code: 'INVALID_TRACKER_PROFILE',
});

function fields(value, keys) {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || keys.some(key => !Object.hasOwn(value, key)
    || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))) throw invalid();
}
function label(value, max) {
  if (typeof value !== 'string' || value.length > max * 4 || !value.isWellFormed()
    || /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) throw invalid();
  const clean = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!clean || [...clean].length > max) throw invalid();
  return clean;
}
function amounts(value, keys, min = 0) {
  fields(value, keys);
  return Object.fromEntries(keys.map(key => {
    const amount = value[key];
    if (!Number.isSafeInteger(amount) || amount < min) throw invalid();
    return [key, amount === 0 ? 0 : amount];
  }));
}

export function normalizeTrackerProfile(input) {
  fields(input, ['name', 'trackers']);
  const rows = input.trackers;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > TRACKER_PROFILE_LIMITS.rows
    || Reflect.ownKeys(rows).length !== rows.length + 1) throw invalid();
  const ids = new Set(); let hasMana = false; const trackers = [];
  for (let index = 0; index < rows.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(rows, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw invalid();
    const row = descriptor.value;
    // Inspect fields before reading any values; input accessors are not a JSON definition.
    if (!row || typeof row !== 'object') throw invalid();
    const kind = Object.getOwnPropertyDescriptor(row, 'kind')?.value;
    if (!['count', 'token', 'mana'].includes(kind)) throw invalid();
    fields(row, kind === 'token' ? ['id', 'kind', 'label', 'splitTapped', 'defaults'] : ['id', 'kind', 'label', 'defaults']);
    if (typeof row.id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]{0,47}$/.test(row.id) || ids.has(row.id)) throw invalid();
    ids.add(row.id);
    let defaults;
    if (kind === 'mana') {
      if (hasMana) throw invalid();
      hasMana = true;
      defaults = amounts(row.defaults, ['W', 'U', 'B', 'R', 'G', 'C']);
    } else if (kind === 'token') {
      if (typeof row.splitTapped !== 'boolean') throw invalid();
      defaults = amounts(row.defaults, row.splitTapped ? ['ready', 'tapped'] : ['count']);
    } else defaults = amounts(row.defaults, ['count'], Number.MIN_SAFE_INTEGER);
    trackers.push({ id: row.id, kind, label: label(row.label, 60),
      ...(kind === 'token' ? { splitTapped: row.splitTapped } : {}), defaults });
  }
  const profile = { name: label(input.name, 80), trackers };
  if (Buffer.byteLength(JSON.stringify(profile), 'utf8') > TRACKER_PROFILE_LIMITS.bytes) throw invalid();
  return profile;
}

export function trackerDefaults(profile) {
  const normalized = normalizeTrackerProfile(profile);
  return Object.fromEntries(normalized.trackers.map(row => [row.id, { ...row.defaults }]));
}