import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=7';
import { appendNearbyPreferences, availabilityIds } from './nearby-preferences.mjs?v=2';

const labels = { normal: 'No temporary status', ready: 'Ready now', planning: 'Planning',
  connections: 'Open to connections', unavailable: 'Unavailable' };
const durations = [60, 120, 180, 360, 1440];
const messages = {
  AUTH: 'Sign in to check availability.', STALE: 'Your account changed. Reopen Nearby.',
  BUSY: 'Finish the current change first.', INPUT: 'Check your status and duration.',
  CONFLICT: 'Your status changed. Refresh before trying again.',
  UNKNOWN: 'Your status may have changed. Retry the same change to check.',
  UNAVAILABLE: 'Could not check your availability.',
};
const fail = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
const revision = value => Number.isSafeInteger(value) && value >= 0;
const time = value => revision(value) && value <= 8_640_000_000_000_000;
const mode = value => typeof value === 'string' && Object.hasOwn(labels, value);
function verify(row) {
  if (!exact(row, ['mode', 'revision', 'expiresAt', 'now']) || !mode(row.mode) || !revision(row.revision)
    || !time(row.now) || (row.mode === 'normal' ? row.expiresAt !== null
      : !row.revision || !time(row.expiresAt) || row.expiresAt <= row.now || row.expiresAt - row.now > 86_400_000)) throw fail('UNAVAILABLE');
}

export function createCommunityAvailabilityRequest(options) {
  const transport = createPublicCardRequest(options, { route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL',
    messages, resolveRetryConflict: true });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    return { ...handle,
      availability: () => call('availability', {}, verify),
      setAvailability(input) {
        if (!exact(input, ['mode', 'revision', 'durationMinutes']) || !mode(input.mode)
          || !revision(input.revision) || input.revision >= Number.MAX_SAFE_INTEGER
          || (input.mode === 'normal' ? input.durationMinutes !== 0 : !durations.includes(input.durationMinutes))) throw fail('INPUT');
        const { mode: desired, revision: previous, durationMinutes } = input;
        return call('set-availability', input, data => {
          verify(data);
          if (data.revision !== previous + 1 || data.mode !== 'normal'
            && (data.mode !== desired || data.expiresAt - data.now > durationMinutes * 60_000)) throw fail('UNAVAILABLE');
        }, true);
      },
    };
  } };
}

const account = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const key = accountId => 'fivefold-arc:nearby-week:v1:' + accountId;
export function clearCommunityAvailability(accountId, win = window) {
  if (!account(accountId)) return;
  try { win.localStorage.removeItem(key(accountId)); } catch { /* Device storage unavailable. */ }
}
const slots = value => Array.isArray(value) && value.length <= availabilityIds.length
  && new Set(value).size === value.length && value.every(id => availabilityIds.includes(id));

// Weekly slots remain search preferences. Only a deliberately applied
// temporary status goes to the status endpoint.
export function mountCommunityAvailability({ root, handle, accountId, isCurrent, onChange = () => {}, listingAvailability = [] }) {
  if (!account(accountId) || !isCurrent() || !handle.isCurrent()) throw fail('STALE');
  const doc = root.ownerDocument, win = doc.defaultView;
  let closed = false, busy = false, writing = false, pending = false, point, deadline, timer, availability = null, storageError = false;
  const active = () => !closed && isCurrent() && handle.isCurrent();
  const current = () => !active() ? { availability: [], mode: 'unavailable' } : {
    availability: availability === null ? null : [...availability],
    mode: !point || deadline && deadline <= Date.now() ? 'unavailable' : point.mode === 'normal' ? null : point.mode,
  };
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  function button(title, action, style = 'text-action') {
    const el = node('button', title, style);
    el.type = 'button';
    el.addEventListener('click', () => {
      if (!active()) return close();
      if (!el.disabled && root.contains(el)) action();
    });
    return el;
  }
  const panel = node('section', '', 'community-availability'), weekly = node('div', '', 'nearby-filters');
  const notice = node('p', '', 'nearby-help'), status = node('p', '', 'nearby-help'), controls = node('div');
  status.setAttribute('role', 'status');
  notice.setAttribute('role', 'status');
  panel.append(node('h4', 'Private weekly schedule'),
    node('p', 'Nearby uses these times to search. Saving them on this device does not change your public listing.', 'nearby-help'),
    node('p', 'Choose local times in the area you’re browsing. Weekly slots do not convert between time zones.', 'nearby-help'),
    weekly, notice, node('h4', 'Temporary status'), status, controls);
  root.append(panel);
  try {
    const saved = win.localStorage.getItem(key(accountId));
    if (saved != null) {
      const value = JSON.parse(saved);
      if (!slots(value)) throw fail('INPUT');
      availability = value;
    }
  } catch { availability = []; storageError = true; }
  function describeWeek() {
    notice.textContent = storageError ? 'Could not verify device storage. Changes may only last on this screen.'
      : availability === null ? 'Using your listing preferences for searches.'
      : availability.length ? 'Weekly search times saved on this device.' : 'No weekly time preference.';
  }
  function saveWeek(next) {
    if (!active()) return close();
    availability = next;
    try {
      if (next === null) win.localStorage.removeItem(key(accountId));
      else win.localStorage.setItem(key(accountId), JSON.stringify(next));
      storageError = false;
    } catch { storageError = true; }
    describeWeek();
    onChange(current());
  }
  function grid() {
    const container = node('div'), prefs = { availability: [...(availability ?? (slots(listingAvailability) ? listingAvailability : []))] };
    appendNearbyPreferences(container, prefs, () => {
      if (weekly.contains(container)) saveWeek([...prefs.availability]);
    }, ['availability']);
    weekly.replaceChildren(container, button('Use listing times', () => { saveWeek(null); if (active()) grid(); }));
    describeWeek();
  }
  function select(label, choices, value) {
    const wrapper = node('label', label, 'select-field'), field = node('select');
    field.autocomplete = 'off';
    for (const [id, title] of choices) {
      const option = node('option', title);
      option.value = String(id);
      field.append(option);
    }
    field.value = String(value);
    wrapper.append(field); controls.append(wrapper);
    return field;
  }
  function render() {
    controls.replaceChildren();
    const expiry = point.expiresAt === null ? '' : ' until ' + new Date(point.expiresAt).toLocaleString() + ' (device time)';
    status.textContent = labels[point.mode] + expiry + '.';
    controls.append(node('p', 'Players who can see your Nearby listing can see your status. This status does not share your weekly search times or its end time.', 'nearby-help'),
      node('p', 'Unavailable pauses new introductions and game invites. Existing matches and conversations stay available.', 'nearby-help'));
    const choice = select('Status', Object.entries(labels).filter(([id]) => id !== 'normal'), point.mode === 'normal' ? 'ready' : point.mode);
    const duration = select('Duration', durations.map(n => [n, n === 60 ? '1 hour' : n / 60 + ' hours']), 120);
    const actions = node('div', '', 'nearby-actions');
    actions.append(button('Set temporary status', () => sync({ mode: choice.value, revision: point.revision, durationMinutes: Number(duration.value) }), 'secondary-action'));
    if (point.mode !== 'normal') actions.append(button('Clear status', () => sync({ mode: 'normal', revision: point.revision, durationMinutes: 0 })));
    controls.append(actions);
  }
  async function sync(change, initial = false) {
    if (!active()) return close();
    if (busy) return;
    busy = true;
    writing = !!change || pending;
    const before = point?.mode === 'normal' ? null : point?.mode ?? 'unavailable';
    clearTimeout(timer);
    controls.replaceChildren();
    status.textContent = change ? 'Saving status…' : 'Checking status…';
    const started = Date.now();
    try {
      const next = await (pending ? handle.retry() : change ? handle.setAvailability(change) : handle.availability());
      if (!active()) return close();
      pending = false;
      point = next;
      deadline = point.expiresAt === null ? null : started + point.expiresAt - point.now;
      if (deadline !== null) {
        if (deadline <= Date.now()) throw fail('UNAVAILABLE');
        timer = setTimeout(expire, deadline - Date.now());
      }
      render();
    } catch {
      if (!active()) return close();
      point = undefined;
      pending = handle.hasUncertain();
      status.textContent = pending ? messages.UNKNOWN : 'Could not verify status. New contact is paused here until you refresh.';
      controls.replaceChildren(button(pending ? 'Retry same change' : 'Refresh status', () => sync(change && pending ? change : null)));
    } finally { busy = writing = false; }
    if (!initial && active() && (change || before !== current().mode)) onChange(current());
  }
  function expire() {
    if (!active()) return close();
    if (!doc.hidden && !pending && !busy) void sync();
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    doc.removeEventListener('visibilitychange', expire);
    handle.close();
    panel.remove();
  }
  grid();
  doc.addEventListener('visibilitychange', expire);
  const ready = sync(null, true);
  return { ready, current, close, canClose: () => !writing };
}
