import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeTrackerProfile, trackerDefaults, TRACKER_PROFILE_LIMITS } from '../src/tracker-profile.js';

const profile = () => ({ name: '  Deck tools  ', trackers: [
  { id: 'constructor', kind: 'count', label: '<spell tally>', defaults: { count: -2 } },
  { id: 'tokens', kind: 'token', label: 'Soldiers', splitTapped: true, defaults: { ready: 3, tapped: 1 } },
  { id: 'other', kind: 'token', label: 'Treasure', splitTapped: false, defaults: { count: 0 } },
  { id: 'mana', kind: 'mana', label: 'Mana', defaults: { W: 1, U: 2, B: 3, R: 4, G: 5, C: 6 } },
] });

test('complete manual profile preserves row order, literal labels and independent defaults', () => {
  const input = profile(); const saved = normalizeTrackerProfile(input);
  assert.equal(saved.name, 'Deck tools');
  assert.deepEqual(saved.trackers.map(row => row.id), ['constructor', 'tokens', 'other', 'mana']);
  assert.equal(saved.trackers[0].label, '<spell tally>');
  assert.deepEqual(saved.trackers[3].defaults, { W: 1, U: 2, B: 3, R: 4, G: 5, C: 6 });
  const a = trackerDefaults(saved); const b = trackerDefaults(saved);
  assert.equal(Object.hasOwn(a, 'constructor'), true);
  a.constructor.count = 99; a.mana.W = 0;
  assert.equal(b.constructor.count, -2); assert.equal(b.mana.W, 1);
  assert.equal(saved.trackers[3].defaults.W, 1);
  input.trackers[0].defaults.count = 100;
  assert.equal(saved.trackers[0].defaults.count, -2);
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), saved);
});

test('normalizes Unicode without rejecting joined emoji and treats markup as literal text', () => {
  const input = profile(); input.name = ' Cafe\u0301 👩‍🔬 '; input.trackers[0].label = 'علی‌رضا <x> "\\';
  const saved = normalizeTrackerProfile(input);
  assert.equal(saved.name, 'Café 👩‍🔬'); assert.equal(saved.trackers[0].label, input.trackers[0].label);
});

for (const [name, edit] of [
  ['duplicate row IDs', p => { p.trackers[1].id = p.trackers[0].id; }],
  ['duplicate Mana pools', p => { p.trackers.push({ ...p.trackers[3], id: 'mana2' }); }],
  ['sparse arrays', p => { delete p.trackers[1]; }],
  ['unknown kind', p => { p.trackers[0].kind = 'automatic'; }],
  ['wrong token fields', p => { p.trackers[1].defaults = { count: 4 }; }],
  ['missing color', p => { delete p.trackers[3].defaults.C; }],
  ['extra color', p => { p.trackers[3].defaults.generic = 1; }],
  ['negative token', p => { p.trackers[1].defaults.ready = -1; }],
  ['negative Mana', p => { p.trackers[3].defaults.C = -1; }],
  ['numeric strings', p => { p.trackers[0].defaults.count = '1'; }],
  ['unsafe integer', p => { p.trackers[0].defaults.count = Number.MAX_SAFE_INTEGER + 1; }],
  ['fraction', p => { p.trackers[0].defaults.count = 0.5; }],
  ['nonfinite', p => { p.trackers[0].defaults.count = Infinity; }],
  ['control characters', p => { p.name = 'a\nb'; }],
  ['bidi override', p => { p.name = 'a\u202eb'; }],
  ['unpaired surrogate', p => { p.name = '\ud800'; }],
  ['extra eligibility field', p => { p.paid = true; }],
  ['symbol fields', p => { p[Symbol('extra')] = 1; }],
  ['accessors', p => { Object.defineProperty(p, 'name', { get() { throw new Error('getter executed'); }, enumerable: true }); }],
]) test(`rejects ${name}`, () => {
  const input = profile(); edit(input);
  assert.throws(() => normalizeTrackerProfile(input), error => error.code === 'INVALID_TRACKER_PROFILE');
});

test('JSON-stable safe integer values and negative zero normalize deliberately', () => {
  const input = profile(); input.trackers[0].defaults.count = Number.MIN_SAFE_INTEGER;
  input.trackers[1].defaults.ready = Number.MAX_SAFE_INTEGER; input.trackers[3].defaults.W = -0;
  const saved = normalizeTrackerProfile(input);
  assert.equal(saved.trackers[0].defaults.count, Number.MIN_SAFE_INTEGER);
  assert.equal(saved.trackers[1].defaults.ready, Number.MAX_SAFE_INTEGER);
  assert.equal(Object.is(saved.trackers[3].defaults.W, -0), false);
});

test('measured local guards reject excess rows/labels and bound UTF-8 serialization without truncation', t => {
  const input = profile(); input.name = '😀'.repeat(80);
  input.trackers = Array.from({ length: TRACKER_PROFILE_LIMITS.rows }, (_, i) => ({
    id: 't' + i.toString().padStart(46, '0'), kind: 'token', label: '😀'.repeat(60), splitTapped: true,
    defaults: { ready: Number.MAX_SAFE_INTEGER, tapped: Number.MAX_SAFE_INTEGER },
  }));
  const normalized = normalizeTrackerProfile(input); const bytes = Buffer.byteLength(JSON.stringify(normalized));
  t.diagnostic(`64 worst-width fixture rows serialize to ${bytes} UTF-8 bytes; guard ${TRACKER_PROFILE_LIMITS.bytes}. Engineering measurement, not a marketed limit.`);
  assert.equal(normalized.trackers.length, TRACKER_PROFILE_LIMITS.rows); assert.ok(bytes <= TRACKER_PROFILE_LIMITS.bytes);
  input.trackers.push({ ...input.trackers[0], id: 'excess' });
  assert.throws(() => normalizeTrackerProfile(input));
  const tooLong = profile(); tooLong.trackers[0].label = '😀'.repeat(61);
  assert.throws(() => normalizeTrackerProfile(tooLong));
});
for (const flag of ['yes', 1, null, undefined]) test(`token split flag must be boolean: ${String(flag)}`, () => {
  const input = profile();
  if (flag === undefined) delete input.trackers[1].splitTapped; else input.trackers[1].splitTapped = flag;
  assert.throws(() => normalizeTrackerProfile(input), error => error.code === 'INVALID_TRACKER_PROFILE');
});

test('nested accessors and unknown fields reject without invoking executable input', () => {
  let executed = false; const accessor = profile();
  Object.defineProperty(accessor.trackers[0].defaults, 'count', { get() { executed = true; return 1; }, enumerable: true });
  assert.throws(() => normalizeTrackerProfile(accessor)); assert.equal(executed, false);
  const unknown = profile(); unknown.trackers[1].inferred = true;
  assert.throws(() => normalizeTrackerProfile(unknown));
});
test('row label accessor is rejected without execution', () => {
  const input = profile(); let executed = false;
  Object.defineProperty(input.trackers[0], 'label', { enumerable: true, get() { executed = true; return 'Executable'; } });
  assert.throws(() => normalizeTrackerProfile(input), error => error.code === 'INVALID_TRACKER_PROFILE');
  assert.equal(executed, false);
});

test('nonplain tracker row prototypes reject instead of accepting inherited behavior', () => {
  const input = profile(); Object.setPrototypeOf(input.trackers[0], { hidden: true });
  assert.throws(() => normalizeTrackerProfile(input), error => error.code === 'INVALID_TRACKER_PROFILE');
});