import assert from 'node:assert/strict';
import test from 'node:test';
import { weeklyZonePreview, formatWeeklyWindow } from './weekly-zone-preview.mjs';

const ms = Date.parse;
const row = (slot, start, end) => ({ slot, start: ms(start), end: ms(end) });

test('an active slot retains its start, an ended one rolls forward and results are chronological', () => {
  const slots = Object.freeze(['tue-morning', 'mon-morning', 'mon-evening', 'mon-afternoon']);
  const at = now => weeklyZonePreview(slots, 'UTC', 'US/Eastern', ms(now));
  const current = row('mon-afternoon', '2026-01-05T12:00Z', '2026-01-05T18:00Z');
  assert.deepEqual(at('2026-01-05T12:00Z'), [
    current,
    row('mon-evening', '2026-01-05T18:00Z', '2026-01-06T00:00Z'),
    row('tue-morning', '2026-01-06T06:00Z', '2026-01-06T12:00Z'),
    row('mon-morning', '2026-01-12T06:00Z', '2026-01-12T12:00Z'),
  ]);
  assert.deepEqual(at('2026-01-05T17:59:59.999Z')[0], current);
  assert.equal(at('2026-01-05T18:00Z')[0].slot, 'mon-evening');
});

test('all 21 selections appear once, and an empty selection produces no windows', () => {
  const ids = ['mon','tue','wed','thu','fri','sat','sun'].flatMap(d =>
    ['morning','afternoon','evening'].map(p => d + '-' + p));
  const preview = slots => weeklyZonePreview(slots, 'America/New_York', 'Europe/London', ms('2025-03-06T18:00Z'));
  assert.deepEqual(preview([]), []);
  const rows = preview(ids);
  assert.equal(rows.length, 21);
  assert.deepEqual(new Set(rows.map(r => r.slot)), new Set(ids));
  assert.ok(rows.every((r, i) => i === 0 || r.start >= rows[i - 1].end));
});

test('fractional area and device offsets and a local midnight rollover', () => {
  const [result] = weeklyZonePreview(['mon-morning'], 'Asia/Kathmandu', 'America/St_Johns', ms('2026-01-05T01:00Z'));
  assert.deepEqual(result, row('mon-morning', '2026-01-05T00:15Z', '2026-01-05T06:15Z'));
  assert.equal(formatWeeklyWindow(result.start, result.end, 'Asia/Kathmandu'), 'Mon, Jan 5 06:00–12:00');
  assert.equal(formatWeeklyWindow(result.start, result.end, 'America/St_Johns'), 'Sun, Jan 4 20:45–Mon, Jan 5 02:45');
});

test('the area determines the day on opposite sides of the date line', () => {
  const preview = zone => weeklyZonePreview(['mon-evening'], 'Pacific/Kiritimati', zone, ms('2026-01-05T05:00Z'));
  const [result] = preview('Pacific/Pago_Pago');
  assert.deepEqual(result, row('mon-evening', '2026-01-05T04:00Z', '2026-01-05T10:00Z'));
  assert.deepEqual(preview('UTC'), [result]);
  assert.equal(formatWeeklyWindow(result.start, result.end, 'Pacific/Pago_Pago'), 'Sun, Jan 4 17:00–23:00');
  assert.equal(formatWeeklyWindow(result.start, result.end, 'Pacific/Kiritimati'), 'Mon, Jan 5 18:00–Tue, Jan 6 00:00');
});

test('area clock changes affect future starts while device clock changes affect both display endpoints', () => {
  for (const [date, start, end, area, label] of [
    ['2025-03-09', '10:00', '16:00', 'UTC', 'Sun, Mar 9 01:00–08:00'],
    ['2025-11-02', '11:00', '17:00', 'Europe/Paris', 'Sun, Nov 2 01:00–06:00'],
  ]) {
    const zone = 'America/New_York';
    assert.deepEqual(weeklyZonePreview(['sun-morning'], zone, 'UTC', ms(date)), [
      row('sun-morning', date + 'T' + start + 'Z', date + 'T' + end + 'Z'),
    ]);
    const [window] = weeklyZonePreview(['sun-morning'], area, zone, ms(date));
    assert.equal(formatWeeklyWindow(window.start, window.end, zone), label);
  }
});

test('a missing midnight, repeated evening hour and skipped calendar date resolve to actual instants', () => {
  const [spring] = weeklyZonePreview(['sat-evening'], 'America/Santiago', 'UTC', ms('2025-09-06'));
  assert.deepEqual(spring, row('sat-evening', '2025-09-06T22:00Z', '2025-09-07T04:00Z'));
  assert.equal(formatWeeklyWindow(spring.start, spring.end, 'America/Santiago'), 'Sat, Sep 6 18:00–Sun, Sep 7 01:00');
  assert.deepEqual(weeklyZonePreview(['thu-evening'], 'Africa/Cairo', 'UTC', ms('2025-10-30T21:30Z')), [
    row('thu-evening', '2025-10-30T15:00Z', '2025-10-30T22:00Z'),
  ]);
  assert.deepEqual(weeklyZonePreview(['fri-morning'], 'Pacific/Apia', 'UTC', ms('2011-12-29')), [
    row('fri-morning', '2012-01-05T16:00Z', '2012-01-05T22:00Z'),
  ]);
});

test('invalid inputs throw RangeError without falling back to device defaults', () => {
  for (const zone of ['', null, undefined, 'Invalid/Zone', 1]) {
    assert.throws(() => weeklyZonePreview([], zone, 'UTC', 0), RangeError);
    assert.throws(() => weeklyZonePreview([], 'UTC', zone, 0), RangeError);
    assert.throws(() => formatWeeklyWindow(0, 1, zone), RangeError);
  }
  for (const slots of [null, 'mon-morning', ['mon-night'], ['mon-evening', 'mon-evening'], new Array(1)]) {
    assert.throws(() => weeklyZonePreview(slots, 'UTC', 'UTC', 0), RangeError);
  }
  for (const time of [Infinity, NaN, null, '0', Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => weeklyZonePreview([], 'UTC', 'UTC', time), RangeError);
    assert.throws(() => formatWeeklyWindow(time, 1, 'UTC'), RangeError);
  }
  assert.throws(() => formatWeeklyWindow(1, 1, 'UTC'), RangeError);
  assert.throws(() => formatWeeklyWindow(2, 1, 'UTC'), RangeError);
});
