// Throttle only opt-in automatic visits in this document. Never cache counts.
const lastChecks = new WeakMap();
const unsaved = new WeakMap();

function rememberFailure(win, key, failed) {
  if (failed) {
    if (!unsaved.has(win)) unsaved.set(win, new Set());
    unsaved.get(win).add(key);
  } else unsaved.get(win)?.delete(key);
  try {
    if (failed) win.sessionStorage.setItem(key + ':muted', '1');
    else win.sessionStorage.removeItem(key + ':muted');
  } catch { /* The current document still remembers a failed save. */ }
}

function muted(win, key) {
  if (unsaved.get(win)?.has(key)) return true;
  try { return win.sessionStorage?.getItem(key + ':muted') != null; }
  catch { return true; }
}

function mayCheck(doc, key, now) {
  let recent = lastChecks.get(doc);
  if (!recent) lastChecks.set(doc, recent = new Map());
  for (const [account, at] of recent) if (now < at || now - at >= 60000) recent.delete(account);
  if (recent.has(key)) return false;
  recent.set(key, now);
  return true;
}
const labels = { friends: 'Friend requests', requests: 'Pod message requests', permissions: 'Chat invitations' };
const kinds = Object.keys(labels);
const validAccount = id => typeof id === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(id);
const keyFor = id => 'fivefold-arc:request-activity:v1:' + id;
const time = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const validHours = hours => hours && time(hours.start) && time(hours.end) && hours.start !== hours.end;
function quiet(hours, now) {
  if (!hours) return false;
  const clock = new Date(now);
  const local = String(clock.getHours()).padStart(2, '0') + ':' + String(clock.getMinutes()).padStart(2, '0');
  const { start, end } = hours;
  return start < end ? local >= start && local < end : local >= start || local < end;
}

export function forgetRequestActivity(win, accountId) {
  if (!validAccount(accountId)) return false;
  const key = keyFor(accountId);
  try { win.localStorage.removeItem(key); }
  catch { rememberFailure(win, key, true); return false; }
  rememberFailure(win, key, false);
  lastChecks.get(win.document)?.delete(key);
  return true;
}

export function mountRequestActivity({ root, accountId, openSocial, canShow, isCurrent, onOpen }) {
  if (!validAccount(accountId)) throw new TypeError('Request activity requires a current account.');
  const doc = root.ownerDocument, win = doc.defaultView, key = keyFor(accountId);
  const panel = node('details'), settings = node('div', undefined, 'community-social');
  const options = node('div', undefined, 'community-update-pod');
  const notice = node('p', '', 'social-status'), status = node('p', '', 'social-status');
  notice.setAttribute('role', 'status');
  status.setAttribute('role', 'status');
  const results = node('div', undefined, 'social-actions');
  const choices = kinds.map(kind => input(options, labels[kind], 'checkbox'));
  const useHours = input(options, 'Quiet hours', 'checkbox');
  const hours = node('div', undefined, 'social-actions');
  const start = input(hours, 'Start', 'time'), end = input(hours, 'End', 'time');
  const check = node('button', 'Check activity', 'secondary-action');
  check.type = 'button';
  const title = node('summary', 'Request activity');
  const auto = input(options, 'Check when I open Community', 'checkbox');
  panel.append(title, settings);
  settings.append(node('p', 'Choose pending counts to check on this device. Unchecked categories stay muted here. Requests still arrive. Automatic checks run at most once a minute in this tab, only when you open Community.', 'competition-help'),
    options, hours, notice, check, status, results);
  root.append(panel);

  let closed = false, timer, attempt, expires = 0;
  const current = () => !closed && root.contains(panel) && isCurrent();
  const visible = () => current() && panel.open && !doc.hidden;
  const selected = () => kinds.filter((_, i) => choices[i].checked);
  const schedule = () => useHours.checked ? { start: start.value, end: end.value } : null;
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  function input(parent, title, type) {
    const label = node('label'), el = node('input');
    el.type = type;
    el.autocomplete = 'off';
    label.append(el, node('span', title));
    parent.append(label);
    el.addEventListener('change', change);
    return el;
  }
  function release() {
    const active = attempt;
    attempt = undefined;
    if (active) {
      active.controller.abort();
      active.handle.close();
    }
  }
  function clear() {
    clearTimeout(timer);
    title.textContent = 'Request activity';
    expires = 0;
    results.replaceChildren();
    status.textContent = '';
    release();
    check.disabled = false;
  }
  function close() {
    if (closed) return;
    closed = true;
    clear();
    doc.removeEventListener('visibilitychange', clear);
    win.removeEventListener('pagehide', clear);
    win.removeEventListener('storage', storage);
    panel.remove();
  }
  function restore() {
    clear();
    if (!current()) return;
    notice.textContent = '';
    let saved;
    if (muted(win, key)) notice.textContent = 'Activity checks are muted here. Choose settings again to replace an unsaved change.';
    else try { saved = JSON.parse(win.localStorage.getItem(key)); } catch { /* Start muted. */ }
    const valid = Array.isArray(saved?.kinds) && saved.kinds.every(kind => kinds.includes(kind))
      && (saved.hours === null || validHours(saved.hours));
    choices.forEach((el, i) => { el.checked = valid && saved.kinds.includes(kinds[i]); });
    auto.checked = valid && saved.auto === true;
    useHours.checked = valid && !!saved.hours;
    hours.hidden = !useHours.checked;
    start.value = useHours.checked ? saved.hours.start : '22:00';
    end.value = useHours.checked ? saved.hours.end : '08:00';
  }
  function storage(event) {
    if (event.key === null || event.key === key) restore();
  }
  function change() {
    clear();
    if (!visible()) return;
    hours.hidden = !useHours.checked;
    const value = { kinds: selected(), hours: schedule(), ...(auto.checked ? { auto: true } : {}) };
    if (value.hours && !validHours(value.hours)) {
      rememberFailure(win, key, true);
      notice.textContent = 'Choose different start and end times in device time.';
      return;
    }
    try {
      if (!value.kinds.length && !value.hours && !value.auto) win.localStorage.removeItem(key);
      else win.localStorage.setItem(key, JSON.stringify(value));
      rememberFailure(win, key, false);
      notice.textContent = '';
    } catch {
      rememberFailure(win, key, true);
      notice.textContent = 'Could not save these choices. They apply only on this screen. Check settings after reloading.';
    }
  }
  function paused() {
    if (!canShow()) return 'Counts pause during play and reconnecting.';
    const hours = schedule();
    if (hours && !validHours(hours)) return 'Check the quiet hours first.';
    if (quiet(hours, Date.now())) return 'Counts are paused during quiet hours on this device.';
    return '';
  }
  const fresh = automatic => current() && !doc.hidden && (panel.open || automatic && auto.checked)
    && Date.now() < expires && !paused();
  async function read(automatic = false) {
    if (attempt || !current() || doc.hidden) return;
    if (automatic) {
      if (!auto.checked || !selected().length || paused()) return;
      if (muted(win, key) || !mayCheck(doc, key, Date.now())) return;
    } else if (!visible()) return;
    clear();
    const requested = selected();
    status.textContent = paused() || (!requested.length ? 'Choose at least one category to check.' : '');
    if (status.textContent) return;
    const now = Date.now();
    // At most one minute boundary can occur within a snapshot's lifetime.
    const ttl = quiet(schedule(), now + 30000) ? 60000 - now % 60000 : 30000;
    expires = now + ttl;
    timer = setTimeout(clear, ttl);
    status.textContent = 'Checking activity…';
    check.disabled = true;
    const controller = new AbortController();
    try {
      const handle = openSocial();
      attempt = { controller, handle };
      const { counts } = await handle.pending({ kinds: requested }, controller.signal);
      if (attempt?.controller !== controller) return;
      if (!fresh(automatic) || !handle.isCurrent()) return clear();
      if (!requested.every(kind => Number.isSafeInteger(counts[kind]) && counts[kind] >= 0 && counts[kind] <= 49)) throw Error();
      const total = requested.reduce((n, kind) => n + counts[kind], 0);
      if (automatic && total) title.textContent = 'Request activity · ' + total + ' pending';
      status.textContent = 'Pending now. Counts clear within 30 seconds.';
      for (const kind of requested) {
        const open = node('button', labels[kind] + ' · ' + counts[kind], 'secondary-action');
        open.type = 'button';
        open.addEventListener('click', () => {
          if (!results.contains(open)) return;
          if (!fresh()) return clear();
          clear();
          onOpen(kind);
        });
        results.append(open);
      }
    } catch {
      if (!controller.signal.aborted) {
        clear();
        if (visible()) status.textContent = 'Could not check activity. Try again.';
      }
    } finally {
      if (attempt?.controller === controller) { release(); check.disabled = false; }
    }
  }
  check.addEventListener('click', () => read());
  panel.addEventListener('toggle', () => { if (!panel.open) clear(); });
  doc.addEventListener('visibilitychange', clear);
  win.addEventListener('pagehide', clear);
  win.addEventListener('storage', storage);
  restore();
  return { clear, close, checkOnOpen: () => read(true) };
}
