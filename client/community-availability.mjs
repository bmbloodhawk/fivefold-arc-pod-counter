import { weeklyZonePreview, formatWeeklyWindow } from './weekly-zone-preview.mjs?v=1';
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

const ordered = values => availabilityIds.filter(id => values.includes(id));

// Device overrides and account copies are independent of the public listing
// and temporary status. Account reads never write times to device storage.
export function mountCommunityAvailability({ root, handle, scheduleHandle, accountId, isCurrent, onChange = () => {}, listingAvailability = [] }) {
  if (!account(accountId) || !isCurrent() || !handle.isCurrent()) throw fail('STALE');
  const doc = root.ownerDocument, win = doc.defaultView;
  let closed = false, busy = false, writing = false, pending = false, point, deadline, timer, availability = null, storageError = false;
  let week, readingWeek = false, writingWeek = false, pendingWeek, listingOnly = false;
  const active = () => !closed && isCurrent() && handle.isCurrent() && (!scheduleHandle || scheduleHandle.isCurrent());
  const autoWeek = () => scheduleHandle && availability === null && !listingOnly;
  const searchWeek = () => autoWeek() ? week ? week.slots : [] : availability;
  const current = () => !active() ? { availability: [], mode: 'unavailable' } : {
    availability: searchWeek()?.slice() ?? null,
    ...(autoWeek() && !week ? { scheduleUnavailable: true } : {}),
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
  const clocks = node('details'), zoneLabel = node('label', 'Playing area time zone', 'select-field');
  const zone = node('select'), preview = node('div');
  zone.autocomplete = 'off';
  zoneLabel.append(zone);
  clocks.append(node('summary', 'Compare with device time'),
    node('p', 'Choose the time zone where you plan to play. This private preview leaves your schedule and search unchanged.', 'nearby-help'),
    node('p', 'Preview windows · Morning 06:00–12:00 · Afternoon 12:00–18:00 · Evening 18:00–midnight.', 'nearby-help'),
    zoneLabel, preview);
  clocks.addEventListener('toggle', previewTimes);
  zone.addEventListener('change', previewTimes);
  const accountPanel = node('div'), accountNotice = node('p', '', 'nearby-help');
  accountNotice.setAttribute('role', 'status');
  const notice = node('p', '', 'nearby-help'), status = node('p', '', 'nearby-help'), controls = node('div');
  status.setAttribute('role', 'status');
  notice.setAttribute('role', 'status');
  panel.append(node('h4', 'Private weekly schedule'),
    node('p', 'Nearby uses these times to search. Saving them on this device does not change your public listing.', 'nearby-help'),
    node('p', 'Search uses local times in the area you’re browsing. You can compare them with your device time below.', 'nearby-help'),
    weekly, notice, clocks, ...(scheduleHandle ? [accountNotice, accountPanel] : []), node('h4', 'Temporary status'), status, controls);
  root.append(panel);
  try {
    const saved = win.localStorage.getItem(key(accountId));
    if (saved != null) {
      const value = JSON.parse(saved);
      if (!slots(value)) throw fail('INPUT');
      availability = value;
    }
  } catch { availability = scheduleHandle ? null : []; storageError = true; }
  function previewTimes() {
    preview.replaceChildren();
    if (!active() || doc.hidden || !clocks.open) return;
    try {
      const device = new Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (!zone.children.length) {
        const zones = new Set(['', device, 'UTC', 'America/Los_Angeles', 'America/Denver', 'America/Phoenix',
          'America/Chicago', 'America/New_York', 'America/Anchorage', 'Pacific/Honolulu',
          ...(Intl.supportedValuesOf?.('timeZone') ?? [])]);
        for (const id of zones) {
          const option = node('option', id ? id.replaceAll('_', ' ') : 'Choose a time zone');
          option.value = id;
          zone.append(option);
        }
        zone.value = '';
      }
      if (!zone.value) return;
      if (autoWeek() && !week) {
        preview.append(node('p', 'Choose weekly times or refresh the account schedule first.'));
        return;
      }
      const windows = weeklyZonePreview(visibleSlots(), zone.value, device, Date.now());
      if (!windows.length) {
        preview.append(node('p', 'Any time selected. Choose weekly times above to compare.'));
        return;
      }
      preview.append(node('p', 'Area · ' + zone.value, 'pod-group-text'),
        node('p', 'Device · ' + device, 'pod-group-text'),
        node('p', 'Current or next time for each selection. Check dates again when clocks change.', 'nearby-help'));
      for (const { start, end } of windows) {
        const item = node('div', '', 'social-post');
        item.append(node('strong', 'Area · ' + formatWeeklyWindow(start, end, zone.value)),
          node('p', 'Device · ' + formatWeeklyWindow(start, end, device)));
        preview.append(item);
      }
    } catch {
      preview.replaceChildren(node('p', 'Cannot compare these times on this device. Your weekly choices are unchanged.'));
    }
  }
  function describeWeek() {
    previewTimes();
    if (autoWeek() && !week) {
      notice.textContent = 'Suggestions are paused until a weekly schedule is available or you choose times here.';
      return;
    }
    if (autoWeek() && week.slots !== null) {
      notice.textContent = (week.slots.length ? 'Using your private account schedule.' : 'Your private account schedule allows any time.')
        + (storageError ? ' Could not verify device storage.' : '');
      return;
    }
    if (listingOnly) {
      notice.textContent = 'Using listing times for this visit.';
      return;
    }
    notice.textContent = storageError ? 'Could not verify device storage. Changes may only last on this screen.'
      : availability === null ? 'Using your listing preferences for searches.'
      : availability.length ? 'Weekly search times saved on this device.' : 'No weekly time preference.';
  }
  function saveWeek(next, useListing = false) {
    if (!active()) return close();
    listingOnly = useListing;
    availability = next;
    try {
      if (next === null) win.localStorage.removeItem(key(accountId));
      else win.localStorage.setItem(key(accountId), JSON.stringify(next));
      storageError = false;
    } catch { storageError = true; }
    describeWeek();
    if (scheduleHandle) weekControls();
    onChange(current());
  }
  const visibleSlots = () => searchWeek() ?? (slots(listingAvailability) ? listingAvailability : []);
  function grid() {
    const container = node('div'), prefs = { availability: [...visibleSlots()] };
    appendNearbyPreferences(container, prefs, () => {
      if (weekly.contains(container)) saveWeek([...prefs.availability]);
    }, ['availability']);
    weekly.replaceChildren(container, button('Use listing times', () => {
      saveWeek(null, !!scheduleHandle && week?.slots !== null);
      if (active()) grid();
    }));
    if (scheduleHandle) weekly.append(button('Use any time', () => { saveWeek([]); if (active()) grid(); }));
    describeWeek();
  }
  function weekControls(message = '') {
    accountPanel.replaceChildren();
    const actions = node('div', '', 'nearby-actions');
    accountPanel.append(actions);
    accountNotice.textContent = message;
    if (readingWeek || writingWeek) {
      accountNotice.textContent = writingWeek ? 'Saving account schedule…' : 'Checking account schedule…';
      return;
    }
    if (pendingWeek) {
      accountNotice.textContent = 'The account copy may have changed. Retry to check the same change.';
      actions.append(button('Retry schedule change', () => syncWeek(pendingWeek)));
      return;
    }
    if (week) {
      const revision = week.revision;
      const hasCopy = week.slots !== null;
      if (!message && (!hasCopy || !autoWeek())) accountNotice.textContent = hasCopy
        ? 'A private account copy is available. Saving replaces that copy.'
        : 'Save these search times privately to use them on other devices.';
      if (hasCopy && !autoWeek()) {
        accountPanel.append(node('p', 'Using your account schedule removes this device’s override.', 'nearby-help'));
        actions.append(button('Use account schedule', () => { saveWeek(null); if (active()) grid(); }));
      }
      if (!hasCopy || !autoWeek()) actions.append(button('Save to account',
        () => syncWeek({ revision, slots: ordered(visibleSlots()) }), 'secondary-action'));
      if (hasCopy) actions.append(button('Clear account copy', () => {
        accountNotice.textContent = 'Clear your private account schedule? Devices without their own choices will use listing times. Device choices stay saved.';
        actions.replaceChildren(button('Cancel', () => weekControls()),
          button('Confirm clear', () => syncWeek({ revision, slots: null })));
      }));
    }
    actions.append(button('Refresh account schedule', () => syncWeek()));
  }
  async function syncWeek(change, initial = false) {
    if (!active()) return close();
    if (readingWeek || writingWeek || pendingWeek && pendingWeek !== change) return;
    readingWeek = !change;
    writingWeek = !!change;
    weekControls();
    let message = '';
    // Edits can happen while a request is in flight. Compare the active
    // search immediately before applying the result, never its old grid.
    let result;
    try {
      result = await (pendingWeek ? scheduleHandle.retry() : change ? scheduleHandle.setWeek(change) : scheduleHandle.week());
      if (!active()) return close();
      if (!exact(result, ['revision', 'slots']) || !revision(result.revision)
        || result.slots !== null && (!result.revision || !slots(result.slots) || !ordered(result.slots).every((id, i) => result.slots[i] === id))
        || change && (result.revision !== change.revision + 1 || JSON.stringify(result.slots) !== JSON.stringify(change.slots))) throw fail('UNAVAILABLE');
      pendingWeek = undefined;
      if (change) message = result.slots === null ? 'Account schedule cleared.' : 'Account schedule saved.';
    } catch (error) {
      if (!active()) return close();
      result = undefined;
      pendingWeek = change && scheduleHandle.hasUncertain() ? change : undefined;
      message = error?.code === 'COMMUNITY_SOCIAL_CONFLICT' || error?.status === 409
        ? 'Your account schedule changed elsewhere. Refresh it before saving again.'
        : 'Could not verify your account schedule. Refresh to try again.';
    } finally { writingWeek = readingWeek = false; }
    const before = current();
    week = result;
    grid();
    weekControls(message);
    if (!initial && JSON.stringify(before) !== JSON.stringify(current())) onChange(current());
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
  function foreground() {
    previewTimes();
    expire();
    if (scheduleHandle && !doc.hidden && !pendingWeek && active()) void syncWeek();
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    doc.removeEventListener('visibilitychange', foreground);
    scheduleHandle?.close();
    handle.close();
    panel.remove();
  }
  grid();
  doc.addEventListener('visibilitychange', foreground);
  const ready = scheduleHandle ? Promise.all([sync(null, true), syncWeek(null, true)]) : sync(null, true);
  return { ready, current, close, canClose: () => !writing && !writingWeek };
}
