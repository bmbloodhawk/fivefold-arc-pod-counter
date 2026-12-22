const hour = 3_600_000;
const day = 24 * hour;
const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
// These times illustrate the week grid only. They are not scheduling rules.
const windows = new Map(weekdays.flatMap((name, weekday) =>
  ['morning', 'afternoon', 'evening'].map((period, i) =>
    [name + '-' + period, { weekday, startHour: 6 + 6 * i }])));

function clock(zone) {
  if (typeof zone !== 'string' || !zone) throw new RangeError('Missing time zone');
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', weekday: 'short', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    era: 'short',
  });
}

function validateTime(ms) {
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
    throw new RangeError('Invalid timestamp');
  }
}

function parts(formatter, ms) {
  return Object.fromEntries(formatter.formatToParts(ms).map(({ type, value }) => [type, value]));
}

// Use UTC calendar arithmetic on local fields. The result is a wall-clock
// coordinate, not an instant until resolved against the area's actual offsets.
function wallTime(formatter, ms) {
  const local = parts(formatter, ms);
  const date = new Date(0);
  date.setUTCFullYear(local.era === 'BC' ? 1 - local.year : +local.year, local.month - 1, +local.day);
  return date.setUTCHours(+local.hour, +local.minute, +local.second);
}

function boundary(formatter, wall) {
  const offsetAt = ms => wallTime(formatter, ms) - ms;
  const before = offsetAt(wall - 36 * hour);
  const after = offsetAt(wall + 36 * hour);
  if (before === after) return wall - before;

  // Prefer the first occurrence of a repeated boundary. For a skipped
  // boundary, find the first valid second after the clock jumps forward.
  let low = wall - Math.max(before, after);
  let high = wall - Math.min(before, after);
  if (wallTime(formatter, low) === wall) return low;
  if (wallTime(formatter, high) === wall) return high;
  while (high - low > 1000) {
    const middle = low + Math.floor((high - low) / 2000) * 1000;
    if (wallTime(formatter, middle) < wall) low = middle;
    else high = middle;
  }
  return high;
}

export function weeklyZonePreview(slots, areaZone, deviceZone, nowMs) {
  validateTime(nowMs);
  const area = clock(areaZone);
  clock(deviceZone);
  if (!Array.isArray(slots) || slots.length > windows.size || new Set(slots).size !== slots.length) {
    throw new RangeError('Invalid weekly selection');
  }
  const today = Math.floor(wallTime(area, nowMs) / day) * day;
  const currentDay = new Date(today).getUTCDay();
  const result = [];
  for (const slot of slots) {
    const window = windows.get(slot);
    if (!window) throw new RangeError('Invalid weekly slot');
    let wall = today + ((window.weekday - currentDay + 7) % 7) * day + window.startHour * hour;
    // Today's occurrence may have ended. A date-line shift can also skip
    // a whole calendar date, so allow another week in that case.
    for (let week = 0; week < 3; week++, wall += 7 * day) {
      const start = boundary(area, wall);
      const end = boundary(area, wall + 6 * hour);
      if (end > nowMs && start < end) {
        result.push({ slot, start, end });
        break;
      }
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatWeeklyWindow(start, end, zone) {
  validateTime(start);
  validateTime(end);
  if (end <= start) throw new RangeError('Invalid window');
  const formatter = clock(zone);
  const a = parts(formatter, start), b = parts(formatter, end);
  const label = p => p.weekday + ', ' + months[p.month - 1] + ' ' + Number(p.day) + ' ';
  const time = p => p.hour + ':' + p.minute;
  const sameDate = a.year === b.year && a.month === b.month && a.day === b.day && a.era === b.era;
  return label(a) + time(a) + '–' + (sameDate ? '' : label(b)) + time(b);
}
