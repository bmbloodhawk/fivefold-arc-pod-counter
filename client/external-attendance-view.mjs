const unavailable = 'This meetup invitation is unavailable.';
const labels = { requested: 'Waiting for the host to confirm your seat.', confirmed: 'Your seat is confirmed.',
  held: 'The time or place changed. Your seat is held until you decide.', stale: 'The time or place changed. Request a seat for the updated plan.' };
const retired = error => ['EXTERNAL_ATTENDANCE_AUTH', 'EXTERNAL_ATTENDANCE_STALE'].includes(error?.code);

export function mountExternalAttendance({ root, handle, reference, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (label, action) => { const el = node('button', label); el.type = 'button'; el.addEventListener('click', action); return el; };
  const panel = node('section'), status = node('p', 'Opening invitation…'), body = node('div');
  panel.className = 'nearby-view'; status.setAttribute('role', 'status'); status.tabIndex = -1;
  panel.append(status, body); root.append(panel);
  let closed = false, busy = false, writing = false, available = false, pending, data, timer;
  const attached = () => !closed && isCurrent(), current = () => attached() && handle.isCurrent();
  const focus = target => { if (!doc.hidden) target?.focus({ preventScroll: true }); };
  const canClose = () => {
    if (!writing && !pending) return true;
    status.textContent = writing ? 'Wait for the current action to finish.' : 'Retry the same action or leave without checking.';
    focus(body.querySelector('button') ?? status);
    return false;
  };
  const back = () => { if (canClose()) onBack?.(); return true; };
  const close = () => {
    if (closed) return;
    closed = true; win.clearTimeout(timer); doc.removeEventListener('visibilitychange', onVisibility);
    handle.close(); panel.remove();
  };
  function onVisibility() {
    if (!attached() || !data?.logistics) return;
    if (doc.hidden) { data = { ...data, logistics: null }; render(); }
  }
  doc.addEventListener('visibilitychange', onVisibility);
  function render() {
    win.clearTimeout(timer); body.replaceChildren();
    const actions = node('div'); actions.className = 'nearby-actions';
    if (data?.status === 'withdraw-only') {
      if (data.seat.state !== 'withdrawn') {
        body.append(node('p', 'The listing changed or is unavailable. You can withdraw your seat here.'));
        actions.append(button('Withdraw seat', () => change('withdraw')));
      }
    } else if (data) {
      const { meetup, seat, logistics } = data;
      const title = node('h3', meetup.title); title.className = 'pod-group-text';
      const time = node('time', new Intl.DateTimeFormat(undefined, { timeZone: meetup.timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(meetup.startsAt));
      time.dateTime = new Date(meetup.startsAt).toISOString();
      body.append(title, time, node('p', meetup.timeZone));
      if (!seat) body.append(node('p', 'The host hasn’t opened seat requests.'));
      if (labels[seat?.state]) body.append(node('p', labels[seat.state]));
      if (logistics && !doc.hidden) {
        const detail = node('p', 'Private meeting details · ' + logistics); detail.className = 'pod-group-text'; body.append(detail);
        timer = win.setTimeout(() => { if (current()) void load(); }, 20000);
      }
      if (['none', 'stale', 'withdrawn', 'departed'].includes(seat?.state)) actions.append(button('Request a seat', () => change('request')));
      if (seat?.state === 'held') actions.append(button('Reconfirm seat', () => change('reconfirm')));
      if (['requested', 'stale', 'confirmed', 'held'].includes(seat?.state)) actions.append(button('Withdraw seat', () => change('withdraw')));
    }
    if (pending && !busy) {
      actions.append(button('Retry same action', () => void write(pending, true)),
        button('Leave without checking', () => { pending = undefined; onBack?.(); }));
    } else if (available && !busy) actions.append(button('Check seats', () => void load()));
    if (actions.childElementCount) body.append(actions);
  }
  function fail(error) {
    if (!attached()) return;
    if (retired(error)) { close(); onUnavailable?.(); return; }
    status.textContent = error?.message || unavailable;
  }
  async function load() {
    if (!current() || !available || busy || pending) return;
    busy = true; data = undefined; status.textContent = 'Checking seats…'; render();
    try {
      const result = await handle.read(reference.inviteId);
      if (current()) { data = result; status.textContent = ''; }
    } catch (error) { fail(error); }
    finally { busy = false; if (current()) render(); }
  }
  function change(operation) {
    if (!data?.seat || !current() || busy || pending) return;
    void write(Object.freeze({ operation, expectedVersion: data.seat.version, termsRevision: data.termsRevision, requestId: win.crypto.randomUUID() }));
  }
  async function write(input, retry = false) {
    if (!current() || busy || pending && !retry) return;
    busy = writing = true; data = undefined; status.textContent = 'Saving seat…'; render();
    try {
      const result = await (retry ? handle.retry() : handle.change(reference.inviteId, input));
      if (current()) {
        data = result; pending = undefined;
        status.textContent = result.status === 'withdraw-only' && result.seat.state === 'withdrawn' ? 'Earlier seat request withdrawn.' : '';
      }
    } catch (error) {
      pending = error?.code === 'EXTERNAL_ATTENDANCE_UNKNOWN' ? input : undefined;
      fail(error);
    } finally { busy = writing = false; if (current()) { render(); focus(status); } }
  }
  const ready = (async () => {
    try {
      available = !!await handle.opened;
      if (!current()) return;
      if (available) await load();
      else status.textContent = unavailable;
    } catch (error) { fail(error); }
  })();
  return { ready, close, canClose, back };
}
