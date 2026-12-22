let sequence = 0;

export function mountPlayingNow({ root, handle, reference, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, clock = doc.defaultView, own = !reference;
  const panel = doc.createElement('section');
  panel.className = 'nearby-view';
  root.append(panel);
  const suffix = ++sequence;
  let closed = false, busy = false, writing = false, allowClose = false, available = false, refreshOnReturn = false;
  let point, pending, notice, timer, deadline = null;
  let blockTarget, confirming = false, blocked = false;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const attached = () => !closed && isCurrent();
  const current = () => attached() && handle.isCurrent();
  const status = node('p', 'Opening Playing Now…');
  status.id = 'playing-now-status-' + suffix;
  status.setAttribute('role', 'status');
  const expiry = node('p', 'Ends ');
  const time = node('time');
  expiry.append(time);
  const share = node('label', 'Playing Now link');
  const link = node('input');
  share.className = 'select-field';
  link.id = 'playing-now-link-' + suffix;
  share.htmlFor = link.id;
  link.readOnly = true;
  link.addEventListener('focus', () => link.select());
  share.append(link);
  const start = button('Start playing now', () => change('declare'));
  const withdraw = button('Withdraw status', () => change('withdraw'));
  const refresh = button('Refresh status', () => void load());
  const block = button('Block player', () => {
    if (!blockTarget || !current() || busy || pending || !isActive()) return;
    if (confirming) void save({ operation: 'block', body: blockTarget });
    else { confirming = true; render(); }
  });
  const cancel = button('Cancel', () => { confirming = false; render(); block.focus({ preventScroll: true }); });
  const retry = button('Retry same change', () => void save(pending, true));
  const discard = button('Discard pending change and close', () => { allowClose = true; onBack?.(); });
  discard.hidden = true;
  discard.setAttribute('aria-describedby', status.id);
  const actions = node('div');
  actions.className = 'nearby-actions';
  actions.append(start, withdraw, refresh, block, cancel, retry, discard);
  if (own) panel.append(node('p', 'Share for two hours with signed-in testers who have the link. No name or location is shown. Renew to replace the link or stop at any time. Device alerts pause while this status is active. You can still read Updates.'));
  panel.append(status, expiry, share, actions);

  const remaining = () => deadline === null ? 0 : deadline - clock.performance.now();
  const isActive = () => !!point && (!own || point.active) && remaining() > 0;
  const timingUnknown = () => own && point?.active === true && deadline === null;
  const canWithdraw = () => isActive() || timingUnknown();
  function render() {
    clock.clearTimeout(timer);
    const active = isActive(), canShare = own && active && !busy && !pending;
    const focused = doc.activeElement;
    expiry.hidden = !active || !!pending;
    if (!expiry.hidden) {
      time.dateTime = new Date(point.expiresAt).toISOString();
      time.textContent = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(point.expiresAt);
      timer = clock.setTimeout(onExpiry, Math.min(remaining(), 2_147_483_647));
    } else {
      time.removeAttribute('datetime');
      time.textContent = '';
    }
    share.hidden = !canShare;
    link.value = canShare ? clock.location.origin + clock.location.pathname + '#playing-now=' + point.id + '&revision=' + point.revision : '';
    start.hidden = !own || !point || timingUnknown();
    start.textContent = active ? 'Renew for two hours' : 'Start playing now';
    withdraw.hidden = !own || !canWithdraw();
    if (!active || pending) confirming = false;
    refresh.hidden = !available || confirming || blocked;
    block.hidden = !active || !blockTarget || !!pending;
    block.textContent = confirming ? 'Confirm block' : 'Block player';
    cancel.hidden = !confirming;
    for (const action of [start, withdraw, refresh, block, cancel]) action.disabled = busy || !!pending;
    retry.hidden = !pending;
    retry.disabled = busy;
    if (!writing && !pending) discard.hidden = true;
    status.textContent = notice || (confirming ? 'Block the player who shared this status? This stops direct contact and hides discovery. You will no longer see each other’s posts, replies or plans in shared Pods.'
      : timingUnknown() ? 'Refresh status to check when Playing Now ends.'
      : active ? own ? 'You’re playing now.' : 'Playing now.'
      : own && point ? 'Your Playing Now status is off.' : 'This Playing Now status is unavailable.');
    if (!doc.hidden && [start, withdraw, refresh, block, cancel, retry, link].includes(focused) && (focused.hidden || focused === link && share.hidden)) {
      [start, withdraw, refresh, block, cancel, retry].find(action => !action.hidden && !action.disabled)?.focus({ preventScroll: true });
    }
  }
  function onExpiry() { if (!doc.hidden && current()) render(); }
  function onVisibility() {
    if (doc.hidden || !current() || blocked) return;
    if (busy) refreshOnReturn = true;
    else if (!pending && (own || refreshOnReturn || isActive())) void load();
    else render();
  }
  doc.addEventListener('visibilitychange', onVisibility);
  function fail(error) {
    if (!attached()) return;
    if (['PLAYING_NOW_AUTH', 'PLAYING_NOW_STALE'].includes(error?.code) || !handle.isCurrent()) { close(); onUnavailable?.(); return; }
    point = undefined;
    deadline = null;
    notice = error?.message || 'This Playing Now status is unavailable.';
  }
  async function load() {
    if (!available || !current() || busy || pending) return;
    busy = true;
    refreshOnReturn = false;
    point = undefined;
    deadline = null;
    blockTarget = undefined; confirming = false;
    notice = 'Opening Playing Now…';
    render();
    try {
      const data = await (own ? handle.state() : handle.read(reference));
      if (!current() || refreshOnReturn) return;
      point = data.declaration;
      if (!own && handle.block && data.canBlock !== false) {
        blockTarget = Object.freeze({ id: point.id, revision: point.revision, blockVersion: data.blockVersion ?? 0 });
      }
      deadline = data.deadline;
      notice = undefined;
    } catch (error) { fail(error); }
    finally {
      busy = false;
      if (current() && refreshOnReturn && !doc.hidden) void load();
      else if (current()) render();
    }
  }
  function change(operation) {
    if (!own || !point || !current() || busy || pending || (operation === 'withdraw' ? !canWithdraw() : timingUnknown())) return;
    const job = { operation, id: point.id, body: Object.freeze({ expectedRevision: point.revision, requestId: clock.crypto.randomUUID() }) };
    void save(job);
  }
  async function save(job, retrying = false) {
    if (!job || !current() || busy) return;
    busy = writing = true;
    notice = job.operation === 'block' ? 'Blocking player…' : 'Updating Playing Now…';
    render();
    try {
      const data = await (retrying ? handle.retry() : handle[job.operation](job.body, job.id));
      if (!current()) return;
      pending = undefined;
      if (job.operation === 'block') {
        blocked = true; blockTarget = point = undefined; deadline = null;
        notice = 'Player blocked. You can unblock Playing Now ' + job.body.id.slice(-8) + ' in your account settings.';
        return;
      }
      point = data.declaration;
      deadline = data.deadline;
      notice = undefined;
    } catch (error) {
      if (!attached()) return;
      if (error?.code === 'PLAYING_NOW_UNKNOWN') { pending = job; notice = error.message; }
      else { pending = undefined; fail(error); }
    } finally {
      busy = writing = false;
      if (current() && refreshOnReturn && !doc.hidden && !pending && !blocked) void load();
      else if (current()) render();
    }
  }
  function canClose() {
    if (allowClose || !writing && !pending) return true;
    notice = 'This change may have worked. Retry the same change, or discard the pending local change and close.';
    render();
    discard.hidden = false;
    discard.focus({ preventScroll: true });
    return false;
  }
  function close() {
    if (closed) return;
    closed = true;
    clock.clearTimeout(timer);
    doc.removeEventListener('visibilitychange', onVisibility);
    handle.close();
    panel.remove();
  }
  expiry.hidden = share.hidden = start.hidden = withdraw.hidden = refresh.hidden = block.hidden = cancel.hidden = retry.hidden = true;
  const ready = (async () => {
    try {
      const capability = await handle.opened;
      if (!current()) return;
      available = !!capability;
      if (available) await load();
      else render();
    } catch (error) { fail(error); if (current()) render(); }
  })();
  return { ready, close, canClose, back() { if (canClose()) onBack?.(); return true; } };
}
