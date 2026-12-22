export function formatter(zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
    throw new Error('Enter an IANA time zone, such as America/Los_Angeles.');
  }
  try {
    return new Intl.DateTimeFormat('en', { calendar: 'iso8601', numberingSystem: 'latn', timeZone: zone,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  } catch { throw new Error('Enter a recognized IANA time zone.'); }
}
export function wallFields(format, instant) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: parts.year.padStart(4, '0') + '-' + parts.month + '-' + parts.day,
    time: parts.hour + ':' + parts.minute + ':' + parts.second };
}

export function meetupTimes({ startsAt, timeZone }, device = new Intl.DateTimeFormat().resolvedOptions().timeZone) {
  function at(zone) {
    const wall = wallFields(formatter(zone), startsAt);
    const offset = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(startsAt).find(part => part.type === 'timeZoneName').value;
    return { wall, label: wall.date + ' ' + wall.time + ' ' + zone + ' (' + offset + ')' };
  }
  const event = at(timeZone);
  const times = ['Meetup · ' + event.label];
  if (device && device !== timeZone) {
    try {
      const local = at(device);
      if (local.wall.date !== event.wall.date || local.wall.time !== event.wall.time) times.push('Device · ' + local.label);
    } catch { /* Keep the meetup time if this browser cannot identify its own zone. */ }
  }
  return times;
}
