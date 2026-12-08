import { watchOlderBoundary, HISTORY_BATCH_SIZE, HISTORY_WINDOW_PAGES } from './pod-history-loading.mjs?v=2';
import { createPodReplies } from './pod-replies-view.mjs?v=1';

const mounted = new WeakMap();
let composerSequence = 0;
const places = { 'public-venue': 'Public venue', 'private-area': 'General area', remote: 'Remote service' };
function formatter(zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
    throw new Error('Enter an IANA time zone, such as America/Los_Angeles.');
  }
  try {
    return new Intl.DateTimeFormat('en', { calendar: 'iso8601', numberingSystem: 'latn', timeZone: zone,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  } catch { throw new Error('Enter a recognized IANA time zone.'); }
}
function wallFields(format, instant) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: parts.year.padStart(4, '0') + '-' + parts.month + '-' + parts.day,
    time: parts.hour + ':' + parts.minute + ':' + parts.second };
}
function utcStamp(date, clock) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second] = clock.split(':').map(Number);
  const stamp = new Date(0);
  stamp.setUTCFullYear(year, month - 1, day);
  stamp.setUTCHours(hour, minute, second, 0);
  if (stamp.getUTCFullYear() !== year || stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day
    || stamp.getUTCHours() !== hour || stamp.getUTCMinutes() !== minute || stamp.getUTCSeconds() !== second) return NaN;
  return stamp.getTime();
}
// Discover the offsets on both sides of a local transition. Each candidate
// must project to the exact requested civil time in the supplied IANA zone.
export function resolveMeetupTime(date, time, timeZone, fold = '') {
  const format = formatter(timeZone);
  const clock = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(time);
  if (!/^\d{4,6}-\d{2}-\d{2}$/.test(date) || !clock || !['', 'earlier', 'later'].includes(fold)) {
    throw new Error('Enter a valid local date and time.');
  }
  const hhmmss = clock[1] + ':' + clock[2] + ':' + (clock[3] ?? '00');
  const nominal = utcStamp(date, hhmmss), ms = Number((clock[4] ?? '').padEnd(3, '0'));
  if (!Number.isFinite(nominal)) throw new Error('Enter a valid calendar date and time.');
  const offsets = new Set();
  for (let hour = -24; hour <= 24; hour++) {
    const probe = nominal + hour * 3_600_000;
    if (Math.abs(probe) > 8_640_000_000_000_000) continue;
    const wall = wallFields(format, probe);
    offsets.add(utcStamp(wall.date, wall.time) - probe);
  }
  const matches = [];
  for (const offset of offsets) {
    const instant = nominal - offset + ms;
    if (!Number.isFinite(instant) || instant < 0 || instant > 8_640_000_000_000_000) continue;
    const wall = wallFields(format, instant);
    if (wall.date === date && wall.time === hhmmss) matches.push(instant);
  }
  matches.sort((a, b) => a - b);
  if (!matches.length) throw new Error('That local time does not exist in this time zone or is outside the supported dates.');
  if (matches.length > 1 && !fold) throw new Error('That time occurs twice. Choose the earlier or later occurrence.');
  return fold === 'later' ? matches.at(-1) : matches[0];
}

export function mountPodGroupView({ root, handle, onBack, onUnavailable, showBack = true, createId = () => globalThis.crypto.randomUUID(),
  onAuthChange, isForeground = () => true, challengeContext, discussions = false, podName = '' } = {}) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const historyLabel = discussions ? 'posts' : 'messages';
  let closed = false, ready = false, reading = false, action = null, uncertain = null, edit = null;
  let entries = [], recent = [], trail = [null], nextCursor = null, physicalPages = [], unsubscribe, observer, subscription, stopOlder;
  let streamGeneration = 0, streamDisabled = false, noticeVersion = 0, uiEpoch = 0, physicalRead = null;
  let invitation = null;
  let selectedReplies = null;
  const replies = new Map(), order = new Map();
  const repliesReading = () => [...replies.values()].some(value => value.reading);
  const incoming = new Map(), removedIds = new Set(), articles = new Map();
  function node(tag, value, className) {
    const el = doc.createElement(tag);
    if (value !== undefined) el.textContent = value;
    if (className) el.className = className;
    return el;
  }
  function button(label, click) {
    const el = node('button', label); el.type = 'button';
    el.addEventListener('click', () => { if (live()) click(); });
    return el;
  }
  const section = node('section', undefined, 'pod-group-view');
  const listPanel = discussions ? node('div', undefined, 'pod-group-list-panel') : section;
  const postPanel = discussions ? node('section', undefined, 'pod-post-compose') : null;
  const feedbackHome = discussions ? node('div', undefined, 'pod-group-feedback') : null;
  const postFeedback = discussions ? node('div', undefined, 'pod-post-compose-feedback') : null;
  let postOpen = false, postVisit = 0, postPosition = null, postTrigger;
  if (postPanel) postPanel.hidden = true;
  const status = node('p'); status.setAttribute('role', 'status');
  const streamNotice = node('p');
  const historyStatus = node('p', undefined, 'pod-group-history-status'); historyStatus.setAttribute('role', 'status');
  const delivery = node('p', '', 'pod-group-text'); delivery.hidden = true;
  const list = node('div', undefined, 'pod-group-history');
  list.tabIndex = -1; list.setAttribute('role', 'region'); list.setAttribute('aria-label', discussions ? 'Discussions history' : 'Conversation history');
  const pagination = node('div', undefined, 'pod-group-pagination');
  const editor = node('div', undefined, 'pod-group-editor');
  const historyEnd = node('p', discussions ? 'You reached the beginning of these discussions.' : 'You reached the beginning of this conversation.'); historyEnd.tabIndex = -1;
  const forms = new Set(), rowControls = [];
  let owner;
  function release(callback) {
    try { callback(); } catch { /* A failed host teardown cannot keep private UI alive. */ }
  }
  function close() {
    if (closed) return;
    closed = true; uiEpoch++; postVisit++; postOpen = false; postPosition = null; physicalRead = null; stopStream(); release(() => stopOlder?.()); incoming.clear(); removedIds.clear(); articles.clear();
    for (const thread of replies.values()) thread.close(); replies.clear(); order.clear(); selectedReplies = null;
    doc.removeEventListener('visibilitychange', visibility);
    win?.removeEventListener('pagehide', unavailable);
    if (mounted.get(root) === owner) mounted.delete(root);
    for (const form of forms) for (const el of Object.values(form.inputs)) el.value = '';
    forms.clear(); entries = []; recent = []; trail = []; physicalPages = []; edit = action = uncertain = null; rowControls.length = 0;
    invitation?.panel.replaceChildren(); invitation = null;
    delivery.textContent = '';
    list.replaceChildren(); editor.replaceChildren(); status.textContent = '';
    section.replaceChildren(); section.remove();
    release(() => handle.close());
    release(() => observer?.disconnect());
    if (typeof unsubscribe === 'function') release(unsubscribe);
  }
  function unavailable() {
    if (closed) return;
    const wasOwner = mounted.get(root) === owner && section.parentNode === root;
    close();
    if (wasOwner && !mounted.has(root) && typeof onUnavailable === 'function') release(onUnavailable);
  }
  function live() {
    if (closed) return false;
    try {
      if (mounted.get(root) === owner && section.parentNode === root && root.isConnected !== false
        && !doc.hidden && doc.visibilityState !== 'hidden' && !root.closest?.('[hidden]')
        && isForeground() === true && handle.isCurrent() === true && !closed && mounted.get(root) === owner) return true;
    } catch { /* A failed foreground or lease observation retires the private view. */ }
    unavailable(); return false;
  }
  function stopStream() {
    streamGeneration++;
    const previous = subscription; subscription = null;
    if (previous) release(() => previous.close());
  }
  function missed() { noticeVersion++; streamNotice.textContent = 'Live updates may be missing. Choose Refresh to check this page.'; }
  function retainedRoot(row) {
    if (!discussions) return row;
    const current = entries.find(value => value.id === row.id) ?? recent.find(value => value.id === row.id);
    if (row.removed || current?.removed) rememberRemoved(row.id);
    return removedIds.has(row.id) ? { id: row.id, kind: row.kind, removed: true } : row;
  }
  function retainedPage(values) {
    const rows = values.map(retainedRoot);
    if (discussions) {
      let changed = false;
      for (const row of rows) if (row.removed && (entries.some(value => value.id === row.id) || recent.some(value => value.id === row.id))) {
        mergeEntry(row); changed = true;
      }
      if (changed) drawRows();
    }
    return rows;
  }
  function mergeEntry(saved, includeNew = true) {
    if (discussions && saved.kind === 'comment') { replies.get(saved.parentId)?.receive(saved); return; }
    if (!discussions && removedIds.has(saved.id)) return;
    saved = retainedRoot(saved);
    const current = entries.find(row => row.id === saved.id) ?? recent.find(row => row.id === saved.id);
    if (discussions && saved.removed && !current) { missed(); return; }
    if (current?.removed && !saved.removed || !saved.removed && current?.revision > saved.revision) return;
    if (entries.some(row => row.id === saved.id)) entries = entries.map(row => row.id === saved.id ? saved : row);
    else if (recent.some(row => row.id === saved.id)) recent = recent.map(row => row.id === saved.id ? saved : row);
    else if (includeNew) {
      if (recent.length === 20) {
        const discard = recent.findLastIndex(row => !protectedRow(row.id));
        missed();
        if (discard < 0) return;
        recent.splice(discard, 1);
      }
      recent = [saved, ...recent];
    }
    else missed();
  }
  function flushIncoming() {
    for (const row of incoming.values()) mergeEntry(row);
    incoming.clear();
  }
  function startStream() {
    if (!live() || streamDisabled || typeof handle.subscribe !== 'function') return;
    stopStream(); const generation = streamGeneration;
    const current = () => live() && generation === streamGeneration;
    try {
      const selected = selectedReplies;
      const lease = handle.subscribe(selected ? { parentId: selected.parentId } : {}, {
        onEntry(row) {
          if (!current() || removedIds.has(row.id)) return;
          if (row.kind === 'comment' && (!discussions || selectedReplies !== selected || selected?.parentId !== row.parentId)) return;
          if (physicalRead || reading) {
            const buffered = incoming.get(row.id);
            if (!buffered?.removed && (row.removed || !buffered || row.revision >= buffered.revision)) incoming.set(row.id, row);
            if (incoming.size > 20) { incoming.delete(incoming.keys().next().value); missed(); }
          } else { mergeEntry(row); drawRows(); controls(); }
        },
        onMissed() { if (current()) missed(); },
        onClosed() { if (current()) unavailable(); }
      });
      if (generation !== streamGeneration || !live()) release(() => lease?.close());
      else subscription = lease;
    } catch { if (current()) missed(); }
  }
  function rememberRemoved(id) {
    removedIds.add(id); incoming.delete(id);
    if (removedIds.size > 20) {
      // Stop rather than forget a removal and replay its delayed create event.
      streamDisabled = true; stopStream(); incoming.clear();
      removedIds.delete(removedIds.keys().next().value); missed();
    }
  }
  function visibility() { live(); }
  const refresh = button('Refresh', () => load('latest'));
  const older = button('Load older', () => { if (nextCursor) load('older'); });
  const continuation = button('Continue to older ' + historyLabel, () => { if (nextCursor && physicalPages.length >= HISTORY_WINDOW_PAGES) load('continue'); });
  const newer = button('Newer ' + historyLabel, () => { if (trail.length > 1) load('newer'); });
  const retry = button('Retry same request', () => { if (uncertain) run(uncertain, true); });
  function disable(el, value) {
    // Native disable blurs a focused button. Its handler also checks the busy
    // state, so it can keep its place in the keyboard flow during a refresh.
    el.disabled = value && doc.activeElement !== el;
    if (value) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
  }
  function controls() {
    if (!live()) return;
    const busy = !ready || reading || repliesReading() || Boolean(action);
    if (invitation) {
      for (const el of invitation.panel.querySelectorAll('button,select')) disable(el, busy || Boolean(uncertain) && el !== invitation.retry);
      invitation.retry.hidden = !uncertain || uncertain.invitation !== invitation;
    }
    const focused = doc.activeElement, historyBusy = busy || Boolean(physicalRead);
    disable(refresh, historyBusy); disable(older, historyBusy || Boolean(uncertain) || !nextCursor);
    disable(continuation, historyBusy || Boolean(uncertain) || !nextCursor); disable(newer, historyBusy || Boolean(uncertain) || trail.length === 1);
    const rollingPaused = physicalPages.length >= HISTORY_WINDOW_PAGES && !canTrimNewerPage();
    older.hidden = !nextCursor;
    continuation.hidden = !nextCursor || !rollingPaused;
    if (rollingPaused && nextCursor && !physicalRead && !historyStatus.textContent) drawRows({ historyNotice: rollingPause });
    newer.hidden = trail.length === 1; historyEnd.hidden = !ready || nextCursor !== null;
    if (focused === older && older.hidden) (continuation.hidden ? historyEnd : continuation).focus({ preventScroll: true });
    else if (focused === continuation && continuation.hidden) (older.hidden ? historyEnd : older).focus({ preventScroll: true });
    else if (focused === newer && newer.hidden) refresh.focus({ preventScroll: true });
    retry.hidden = !uncertain || Boolean(uncertain.invitation); disable(retry, busy);
    for (const el of rowControls) disable(el, busy || Boolean(uncertain));
    for (const form of forms) disable(form.submit, busy || Boolean(uncertain));
    if (postTrigger) disable(postTrigger, Boolean(action && action.composer !== messageComposer || uncertain && uncertain.composer !== messageComposer));
    for (const thread of replies.values()) thread.controls(busy || Boolean(uncertain) || Boolean(physicalRead));
    stopOlder?.check?.();
  }
  function field(label, el, form, name) {
    const wrap = node('label');
    wrap.append(node('span', label), el); form.append(wrap); el.name = name; return el;
  }
  function select(options) {
    const el = node('select');
    for (const [value, label] of options) { const option = node('option', label); option.value = value; el.append(option); }
    el.value = options[0][0]; return el;
  }
  function endEdit() {
    if (edit) {
      forms.delete(edit);
      for (const el of Object.values(edit.inputs)) el.value = '';
    }
    edit = null; editor.replaceChildren();
  }
  function makeForm(kind, row) {
    const textKind = kind === 'message' || kind === 'post';
    const form = node('form', undefined, textKind ? 'pod-group-composer' : 'pod-group-meetup');
    const title = row ? (textKind ? discussions ? 'Edit post' : 'Edit message' : 'Edit meetup') : (textKind ? discussions ? 'Share a post' : 'Post a message' : 'Announce a meetup');
    const heading = node('h3', title);
    form.setAttribute('aria-label', title); form.append(heading);
    const inputs = {};
    const add = (label, name, input) => { inputs[name] = field(label, input, form, name); return input; };
    const input = (label, name, type) => { const el = node('input'); el.type = type; el.required = true; return add(label, name, el); };
    if (textKind) {
      const el = add(discussions ? 'Post' : 'Message', 'text', node('textarea')); el.required = true; el.maxLength = 8192; el.value = row?.content.text ?? '';
    } else {
      input('Meetup title', 'title', 'text').maxLength = 160;
      input('Date', 'date', 'date'); input('Time', 'time', 'time').step = '0.001';
      input('Time zone', 'timeZone', 'text').maxLength = 100;
      add('Repeated time', 'fold', select([['', 'Choose if the time occurs twice'], ['earlier', 'Earlier occurrence'], ['later', 'Later occurrence']]));
      add('Place type', 'placeKind', select(Object.entries(places)));
      input('Place', 'placeLabel', 'text').maxLength = 320;
      form.append(node('p', 'For a private meetup, give a general area. For a remote meetup, give the service name.'));
      inputs.timeZone.value = row?.content.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
      for (const key of ['date', 'time', 'timeZone']) inputs[key].addEventListener('input', () => { inputs.fold.value = ''; });
      if (row) {
        const body = row.content, wall = wallFields(formatter(body.timeZone), body.startsAt);
        inputs.title.value = body.title; inputs.date.value = wall.date;
        inputs.time.value = wall.time + (body.startsAt % 1000 ? '.' + String(body.startsAt % 1000).padStart(3, '0') : '');
        inputs.placeKind.value = body.place.kind; inputs.placeLabel.value = body.place.label;
      }
    }
    const submit = node('button', row ? 'Save changes' : textKind ? discussions ? 'Post' : 'Post message' : 'Post meetup');
    submit.type = 'submit'; form.append(submit);
    const model = { form, heading, submit, inputs, kind, row, composing: false, version: 0,
      originalDate: inputs.date?.value, originalTime: inputs.time?.value };
    forms.add(model);
    form.addEventListener('input', () => { model.version++; });
    form.addEventListener('compositionstart', () => { model.composing = true; model.version++; });
    form.addEventListener('compositionend', () => { model.composing = false; model.version++; });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (live() && forms.has(model) && !model.composing) submitForm(model);
    });
    if (row) form.append(button('Discard edit', () => { if (!action && !uncertain && edit === model) endEdit(); }));
    return model;
  }
  function submittedContent(model) {
    const { inputs, row } = model;
    if (model.kind === 'message' || model.kind === 'post') return { text: inputs.text.value };
    const timeZone = inputs.timeZone.value.trim();
    const unchanged = row && row.content.timeZone === timeZone && model.originalDate === inputs.date.value
      && model.originalTime === inputs.time.value && !inputs.fold.value;
    const startsAt = unchanged ? row.content.startsAt : resolveMeetupTime(inputs.date.value, inputs.time.value, timeZone, inputs.fold.value);
    return { title: inputs.title.value, startsAt, timeZone, status: row?.content.status ?? 'scheduled',
      place: { kind: inputs.placeKind.value, label: inputs.placeLabel.value } };
  }
  const signature = model => JSON.stringify(Object.values(model.inputs).map(el => el.value));
  function submitForm(model) {
    if (!ready || reading || repliesReading() || action || uncertain) return;
    let body;
    try { body = submittedContent(model); }
    catch (error) { if (live()) { uiEpoch++; status.textContent = error.message; } return; }
    const row = model.row, captured = signature(model), version = model.version;
    const visit = discussions && model === messageComposer ? postVisit : null;
    const currentVisit = () => visit === null || postOpen && postVisit === visit;
    const unchanged = () => model.version === version && !model.composing && captured === signature(model);
    const submittedDate = model.inputs.date?.value, submittedTime = model.inputs.time?.value;
    const send = row ? () => handle.edit(row.id, { requestId: createId(), expectedRevision: row.revision, content: body })
      : () => handle.create({ kind: model.kind, createRequestId: createId(), content: body });
    run({ send, operation: row ? 'edit' : 'create', composer: model, composeVisit: visit, preview: row ? undefined : (body.text ?? body.title),
      canReveal: () => currentVisit() && unchanged() && (model.form.contains(doc.activeElement)
        || visit !== null && (doc.activeElement === doc.body || !doc.activeElement)), done: saved => {
      if (!forms.has(model)) return;
      if (!currentVisit() || !unchanged()) {
        if (row) {
          model.row = saved;
          model.originalDate = submittedDate;
          model.originalTime = submittedTime;
        }
        return;
      }
      if (row) endEdit();
      else if (model.kind === 'message' || model.kind === 'post') model.inputs.text.value = '';
      else {
        for (const name of ['title', 'date', 'time', 'fold', 'placeLabel']) model.inputs[name].value = '';
      }
    } });
  }
  function beginEdit(row) {
    if (action || uncertain || !row.isMine || !row.actions.edit) return;
    endEdit(); edit = makeForm(row.kind, row); editor.append(edit.form);
    (edit.inputs.text ?? edit.inputs.title).focus(); controls();
  }
  function openInvitation(row, trigger) {
    const panel = node('fieldset', undefined, 'pod-plan-invitation');
    panel.append(node('legend', 'Private invitation'));
    invitation?.panel.remove();
    const output = node('div'), notice = node('p');
    notice.setAttribute('role', 'status');
    const selected = { row, panel, output, notice, member: null, read: 0 };
    selected.retry = button('Retry same invitation update', () => {
      if (invitation === selected && uncertain?.invitation === selected) run(uncertain, true);
    });
    selected.retry.hidden = true;
    invitation = selected;
    output.setAttribute('aria-live', 'polite'); output.tabIndex = -1;
    const here = () => live() && invitation === selected;
    function show(data) {
      if (!here()) return;
      if (data.memberId !== (row.isMine ? selected.member : challengeContext.viewerMemberId)) {
        output.replaceChildren(node('p', 'This invitation is unavailable.'));
        return;
      }
      const restoreFocus = output.contains(doc.activeElement);
      const labels = row.isMine ? {
        none: 'No invitation available.', available: 'This player allows an invitation for this meetup.',
        invited: 'Invitation sent.', interested: 'This player is interested.',
      } : {
        none: 'Allow this organizer to invite you to this version of the meetup.',
        available: 'You allow an invitation for this meetup.', invited: 'The organizer invited you to this meetup.',
        interested: 'You marked yourself interested.', declined: 'You declined the invitation.', withdrawn: 'You withdrew.',
      };
      output.replaceChildren(node('p', labels[data.state] ?? 'No invitation available.'));
      const choices = row.isMine
        ? (data.state === 'available' ? [['invite', 'Send invitation']] : [])
        : ({
          none: [['allow', 'Allow invitation']], declined: [['allow', 'Allow invitation']], withdrawn: [['allow', 'Allow invitation']],
          available: [['withdraw', 'Withdraw permission']], invited: [['interested', 'Interested'], ['decline', 'Decline'], ['withdraw', 'Withdraw']],
          interested: [['withdraw', 'Withdraw']],
        }[data.state] ?? []);
      for (const [operation, label] of choices) {
        const el = button(label, () => {
          if (!here() || action || uncertain || reading || !output.contains(el)) return;
          const input = { planRevision: row.revision, ...(row.isMine ? { memberId: selected.member } : {}),
            operation, expectedVersion: data.version, requestId: createId() };
          run({ operation: 'changeChallenge', invitation: selected, send: () => handle.changeChallenge(row.id, input), received: show });
        });
        output.append(el);
      }
      if (restoreFocus) output.focus({ preventScroll: true });
    }
    async function check() {
      if (!here() || action || uncertain || reading) return;
      const generation = ++selected.read;
      notice.textContent = ''; output.replaceChildren();
      if (row.isMine && !selected.member) return;
      output.textContent = 'Checking invitation…';
      try {
        const result = await handle.challengeState(row.id, { planRevision: row.revision, ...(row.isMine ? { memberId: selected.member } : {}) });
        if (here() && generation === selected.read) show(result.data);
      } catch {
        if (here() && generation === selected.read) output.textContent = 'Could not check this invitation.';
      }
    }
    if (row.isMine) {
      const label = node('label', 'Player in this Pod');
      const picker = select([['', 'Choose a player'], ...challengeContext.members.map(member => [member.id, member.name])]);
      picker.name = 'challengeMember';
      picker.addEventListener('change', () => {
        if (!here() || action || uncertain || reading) return;
        selected.member = challengeContext.members.some(member => member.id === picker.value) ? picker.value : null;
        void check();
      });
      label.append(picker); panel.append(label);
    }
    panel.append(output, notice, selected.retry, node('p', 'Interest does not reserve a place or a table seat.'), button('Check invitation', check),
      button('Close invitation', () => {
        if (here() && !reading && !action && !uncertain) {
          invitation = null; panel.remove();
          rowControls.find(el => el.dataset.entryId === row.id && el.textContent === trigger.textContent)?.focus();
        }
      }));
    trigger.closest('article').append(panel);
    if (row.isMine) panel.querySelector('select').focus();
    else { panel.tabIndex = -1; panel.focus(); void check(); }
  }

  function visibleRows() {
    if (!discussions) return [...recent, ...entries].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    for (const row of [...entries, ...recent]) if (!row.removed) order.set(row.id, row.createdAt);
    const compare = (left, right) => (order.get(right.id) ?? 0) - (order.get(left.id) ?? 0) || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);
    const ids = new Set(entries.map(row => row.id)), incoming = recent.filter(row => !ids.has(row.id)).sort(compare), result = [];
    for (const row of entries) {
      if (order.has(row.id)) while (incoming.length && compare(incoming[0], row) <= 0) result.push(incoming.shift());
      result.push(row);
    }
    return [...result, ...incoming];
  }
  function replyController(row) {
    let thread = replies.get(row.id);
    if (!thread) {
      thread = createPodReplies({ row, handle, node, button, live, createId, run,
        canRead: () => live() && ready && !physicalRead && !reading && !action && !uncertain && !repliesReading(),
        canMutate: () => live() && ready && !reading && !action && !uncertain && !repliesReading(),
        changed: detail => {
          if (detail?.parentRemoved) { mergeEntry({ id: row.id, kind: row.kind, removed: true }); drawRows(); }
          controls();
        }, select: value => {
          if (value) selectedReplies = value; else if (selectedReplies === thread) selectedReplies = null;
          for (const current of replies.values()) current.selected(current === selectedReplies);
          startStream();
        } });
      replies.set(row.id, thread);
    }
    thread.update(row); return thread;
  }
  function drawRows({ historyNotice } = {}) {
    if (!live()) return;
    if (discussions && edit && [...entries, ...recent].some(row => row.id === edit.row.id && row.removed)) endEdit();
    const scroll = list.scrollTop, scrollRoot = root.closest?.('.competition-content') ?? root, focused = doc.activeElement;
    const viewport = scrollRoot.getBoundingClientRect?.();
    const intersectsHost = el => {
      const rect = el?.getBoundingClientRect?.();
      return rect && viewport && rect.bottom > viewport.top && rect.top < viewport.bottom;
    };
    const visible = [...list.children].find(el => el.dataset.entryId && intersectsHost(el));
    const anchorId = visible?.dataset.entryId, anchorTop = visible?.getBoundingClientRect?.().top;
    const draft = intersectsHost(focused) && ([...forms].some(model => model.form.contains(focused))
      || discussions && [...replies.values()].some(thread => thread.panel.contains(focused))) ? focused : null;
    const draftTop = draft?.getBoundingClientRect?.().top;
    const controlTop = intersectsHost(focused) && (focused === older || focused === continuation || invitation?.panel.contains(focused)) ? focused.getBoundingClientRect?.().top : undefined;
    const restore = rowControls.includes(focused) ? { id: focused.dataset.entryId, action: focused.textContent } : null;
    // Keep anchor priority from before status insertion, replacement or removal.
    if (historyNotice !== undefined) historyStatus.textContent = historyNotice;
    rowControls.length = 0;
    const rows = visibleRows();
    if (invitation && !rows.some(row => row.id === invitation.row.id && row.revision === invitation.row.revision && row.content.status === 'scheduled')) {
      if (uncertain?.invitation === invitation || action?.invitation === invitation) { unavailable(); return; }
      invitation.panel.remove(); invitation = null;
    }
    const panelArticle = invitation?.panel.closest('article');
    const nodes = rows.map(row => {
      const cached = articles.get(row.id);
      if (cached?.row === row) { rowControls.push(...cached.controls); return cached.item; }
      const item = node('article'); item.dataset.entryId = row.id;
      item.append(node('strong', row.removed ? 'Post removed' : row.author.label));
      if (!row.removed && discussions) { const stamp = node('time', new Date(row.createdAt).toLocaleString(undefined,
        { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })); stamp.dateTime = new Date(row.createdAt).toISOString(); item.append(stamp); }
      if (!row.removed && ['message', 'post'].includes(row.kind)) item.append(node('p', row.content.text, 'pod-group-text'));
      else if (!row.removed) {
        const body = row.content, wall = wallFields(formatter(body.timeZone), body.startsAt);
        const offset = new Intl.DateTimeFormat('en', { timeZone: body.timeZone, timeZoneName: 'shortOffset' })
          .formatToParts(body.startsAt).find(part => part.type === 'timeZoneName').value;
        const when = node('time', wall.date + ' ' + wall.time + ' ' + body.timeZone + ' (' + offset + ')');
        when.dateTime = new Date(body.startsAt).toISOString();
        item.append(node('h3', body.title), when, node('p', body.status === 'cancelled' ? 'Cancelled' : 'Scheduled'),
          node('p', places[body.place.kind] + ' · ' + body.place.label, 'pod-group-place'));
      }
      const actions = node('div', undefined, 'pod-group-actions');
      function addAction(label, operation) {
        const el = button(label, () => {
          if (!reading && !repliesReading() && !action && !uncertain && (entries.includes(row) || recent.includes(row)) && list.contains(el)) operation(el);
        });
        el.dataset.entryId = row.id; actions.append(el); rowControls.push(el);
      }
      if (!row.removed && challengeContext && row.kind === 'meetup' && row.content.status === 'scheduled') {
        addAction(row.isMine ? 'Invite a player' : 'Private invitation', trigger => openInvitation(row, trigger));
      }
      if (!row.removed && row.isMine && row.actions.edit) addAction('Edit', () => beginEdit(row));
      if (row.isMine && row.kind === 'meetup' && row.content.status === 'scheduled' && row.actions.cancel) addAction('Cancel meetup', () => run({ operation: 'cancel',
        send: () => handle.cancel(row.id, { requestId: createId(), expectedRevision: row.revision }) }));
      if (!row.removed && row.actions.remove) addAction('Remove', () => run({ operation: 'remove', send: () => handle.remove(row.id) }));
      item.append(actions);
      if (discussions) {
        const thread = replyController(row); actions.append(thread.toggle);
        if (cached?.item.parentNode === list) {
          const protectedNodes = new Set([thread.panel, invitation?.row.id === row.id ? invitation.panel : null]);
          for (const child of [...cached.item.children]) if (!protectedNodes.has(child)) child.remove();
          const before = [...cached.item.children].find(child => protectedNodes.has(child)) ?? null;
          for (const child of [...item.children]) cached.item.insertBefore(child, before);
          articles.set(row.id, { row, item: cached.item, controls: [...actions.children] }); return cached.item;
        }
        item.append(thread.panel);
      }
      if (invitation?.row.id === row.id && panelArticle?.parentNode === list) {
        // Keep the open picker and its focused control connected during a live update.
        for (const child of [...panelArticle.children]) if (child !== invitation.panel) child.remove();
        for (const child of [...item.children]) panelArticle.insertBefore(child, invitation.panel);
        articles.set(row.id, { row, item: panelArticle, controls: [...actions.children] }); return panelArticle;
      }
      articles.set(row.id, { row, item, controls: [...actions.children] }); return item;
    });
    if (!nodes.length) nodes.push(node('p', 'No ' + historyLabel + ' in this window.'));
    for (const old of [...list.children]) if (!nodes.includes(old)) old.remove();
    const focusedNode = nodes.find(el => el.contains(doc.activeElement));
    for (let index = nodes.length - 1; index >= 0; index--) {
      const item = nodes[index], next = nodes[index + 1] ?? null;
      if (item !== focusedNode && (item.parentNode !== list || list.children[[...list.children].indexOf(item) + 1] !== next)) {
        if (item.parentNode === list && typeof list.moveBefore === 'function') list.moveBefore(item, next); else list.insertBefore(item, next);
      }
    }
    const shown = new Set(rows.map(row => row.id));
    for (const id of articles.keys()) if (!shown.has(id)) { articles.delete(id); replies.get(id)?.close(); replies.delete(id); order.delete(id); }
    if (restore) (rowControls.find(el => el.dataset.entryId === restore.id && el.textContent === restore.action) ?? list).focus({ preventScroll: true });
    if (live() && !postOpen) {
      list.scrollTop = scroll;
      // Native anchoring may already have compensated. Correct only the
      // remaining visible-anchor delta against the current host position.
      if (draftTop !== undefined && doc.activeElement === draft) {
        scrollRoot.scrollTop += draft.getBoundingClientRect().top - draftTop;
      } else if (controlTop !== undefined && doc.activeElement === focused && focused.isConnected) {
        scrollRoot.scrollTop += focused.getBoundingClientRect().top - controlTop;
      } else if (anchorId && anchorTop !== undefined) {
        const anchor = articles.get(anchorId)?.item; if (anchor?.isConnected) scrollRoot.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
      }
    }
  }
  function readError() { if (live()) status.textContent = 'Could not load this page. Choose Refresh to try again.'; }
  function mergePage(values) {
    const merged = new Map(entries.map(row => [row.id, row]));
    for (const row of [...values, ...recent].map(retainedRoot)) {
      if (!discussions && removedIds.has(row.id)) continue;
      const current = merged.get(row.id);
      if (!current || (discussions ? !current.removed && (row.removed || current.revision < row.revision) : current.revision < row.revision)) merged.set(row.id, row);
    }
    const received = new Set(values.map(row => row.id));
    recent = recent.filter(row => !received.has(row.id));
    // Receipt/live overlays remain separately bounded and never alter the cursor.
    for (const row of recent) if (!entries.some(value => value.id === row.id) && !received.has(row.id)) merged.delete(row.id);
    entries = discussions ? [...merged.values()] : [...merged.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }
  const rollingPause = 'Older loading paused to preserve visible or protected messages. Scroll farther, finish the edit or close the invitation, or use Continue to older messages.';
  function protectedRow(id) {
    return postOpen && postPosition?.anchor?.id === id || edit?.row.id === id || invitation?.row.id === id || replies.get(id)?.protected || articles.get(id)?.item.contains(doc.activeElement);
  }
  function canTrimNewerPage(additional = []) {
    if (physicalPages.length < HISTORY_WINDOW_PAGES) return true;
    if (action || uncertain) return false;
    const keep = new Set([...physicalPages.slice(1).flatMap(page => page.ids), ...additional, ...recent.map(row => row.id)]);
    const current = new Set(entries.map(row => row.id));
    const outgoing = physicalPages[0].ids.filter(id => current.has(id) && !keep.has(id));
    const scroller = root.closest?.('.competition-content') ?? root, viewport = scroller.getBoundingClientRect?.();
    if (!viewport || !Number.isFinite(viewport.top)) return false;
    return outgoing.every(id => {
      if (protectedRow(id)) return false;
      const item = articles.get(id)?.item, rect = item?.getBoundingClientRect?.();
      return item?.isConnected && rect && Number.isFinite(rect.bottom) && rect.bottom <= viewport.top;
    });
  }
  async function load(mode) {
    if (!live() || physicalRead || reading || repliesReading() || action || mode !== 'latest' && uncertain) return false;
    if ((mode === 'continue' || mode === 'newer') && (edit || invitation || [...replies.values()].some(thread => thread.protected))) {
      status.textContent = 'Finish or discard your edit and close the invitation before changing history windows.'; return false;
    }
    const position = mode === 'latest' ? [null] : mode === 'newer' ? trail.slice(0, -1) : mode === 'continue' ? [...trail, nextCursor].slice(-20) : trail;
    const cursor = mode === 'older' ? nextCursor : position.at(-1);
    if (mode !== 'latest' && cursor === undefined || mode === 'older' && !nextCursor) return false;
    if (mode === 'older' && !canTrimNewerPage()) { drawRows({ historyNotice: rollingPause }); controls(); return false; }
    const token = { epoch: uiEpoch, mode }; physicalRead = token; reading = mode !== 'older';
    const observedNotice = noticeVersion; controls();
    if (mode === 'older') drawRows({ historyNotice: 'Loading older messages…' });
    else status.textContent = 'Loading messages…';
    try {
      const result = await handle.history({ limit: HISTORY_BATCH_SIZE, direction: 'desc', cursor });
      if (!live() || token.epoch !== uiEpoch) return false;
      const values = retainedPage(result.data.entries);
      if (mode !== 'older' && [...replies].some(([id, thread]) => thread.protected && !result.data.entries.some(row => row.id === id))) {
        status.textContent = 'Close replies and finish or clear reply drafts before changing this history window.'; return false;
      }
      const ids = [...new Set(values.map(row => row.id))];
      if (mode === 'older') {
        if (!canTrimNewerPage(ids)) { drawRows({ historyNotice: rollingPause }); return false; }
        const rolling = physicalPages.length >= HISTORY_WINDOW_PAGES;
        const keptPages = rolling ? physicalPages.slice(1) : physicalPages;
        physicalPages = [...keptPages, { cursor, ids }];
        mergePage(values);
        if (rolling) {
          const retained = new Set(physicalPages.flatMap(page => page.ids));
          entries = entries.filter(row => retained.has(row.id));
          trail = [...trail, physicalPages[0].cursor].slice(-20);
        }
      } else {
        trail = position; entries = discussions ? values : values.filter(row => !removedIds.has(row.id)); recent = [];
        physicalPages = [{ cursor, ids }];
      }
      nextCursor = result.data.nextCursor;
      if (mode === 'latest' && observedNotice === noticeVersion) streamNotice.textContent = ''; flushIncoming();
      delivery.hidden = true; delivery.textContent = ''; drawRows({ historyNotice: '' });
      if (mode !== 'older' && !uncertain && live()) status.textContent = '';
      return true;
    } catch {
      stopOlder?.pauseBuffer?.();
      if (live() && token.epoch === uiEpoch) {
        if (mode === 'older' || mode === 'continue') drawRows({ historyNotice: mode === 'older'
          ? 'Could not load older messages. Choose Load older to retry.' : 'Could not change windows. Choose Continue to older messages to retry.' });
        else readError();
      }
      return false;
    }
    finally {
      if (live() && physicalRead === token) {
        physicalRead = null; reading = false;
        if (token.epoch !== uiEpoch || historyStatus.textContent === 'Loading older messages…') drawRows({ historyNotice: '' });
        if (incoming.size) { flushIncoming(); drawRows(); } controls();
      }
    }
  }
  async function run(job, again = false) {
    if (!live() || !ready || action || reading || repliesReading() || (uncertain && (!again || job !== uncertain))) return;
    uiEpoch++; action = job; controls();
    if (job.invitation) job.invitation.notice.textContent = again ? 'Retrying the same private invitation update…' : 'Updating private invitation…';
    let revealId;
    if (job.operation === 'create') {
      status.textContent = again ? 'Retrying the same request…' : 'Sending…';
      job.composer.form.append(delivery);
      delivery.textContent = again ? 'Retrying the same request…' : 'Sending… ' + job.preview; delivery.hidden = false;
    }
    try {
      const result = await (again ? handle.retry() : job.send());
      if (!live() || action !== job) return;
      uncertain = null;
      if (job.reply) { job.received(result.data); if (live()) status.textContent = 'Reply saved.'; return; }
      if (job.operation === 'changeChallenge') {
        if (job.invitation === invitation) job.received(result.data);
        if (live() && invitation === job.invitation) job.invitation.notice.textContent = 'Private invitation updated.';
        return;
      }
      if (job.operation === 'remove') {
        if (discussions) {
          const previous = entries.find(row => row.id === result.data.id) ?? recent.find(row => row.id === result.data.id);
          if (previous) mergeEntry({ id: previous.id, kind: previous.kind, removed: true });
        } else {
          rememberRemoved(result.data.id);
          entries = entries.filter(row => row.id !== result.data.id);
          recent = recent.filter(row => row.id !== result.data.id);
        }
        if (edit?.row.id === result.data.id) endEdit();
      } else {
        const saved = result.data.entry;
        mergeEntry(saved, true);
        if (job.operation === 'create') {
          delivery.textContent = ''; delivery.hidden = true;
          if (job.canReveal()) revealId = saved.id;
        }
        job.done?.(saved);
      }
      drawRows();
      if (live()) status.textContent = job.operation === 'remove' ? 'Removed.' : 'Saved.';
      if (live() && revealId) {
        if (job.composeVisit !== null && job.composeVisit !== undefined) leavePostComposer({ restore: false });
        const item = list.querySelector(`article[data-entry-id="${revealId}"]`);
        item?.scrollIntoView({ block: job.composeVisit !== null && job.composeVisit !== undefined ? 'start' : 'nearest' });
        if (job.composeVisit !== null && job.composeVisit !== undefined && item) { item.tabIndex = -1; item.focus({ preventScroll: true }); }
      }
    } catch (error) {
      if (!live() || action !== job) return;
      delivery.textContent = ''; delivery.hidden = true;
      if (error?.code === 'POD_GROUP_UNKNOWN' || (again && (error?.code === 'POD_GROUP_UNAVAILABLE'
        || error?.code === 'GROUP_ROUTE_UNAVAILABLE' || error?.code?.startsWith('GROUP_HTTP_')))) {
        uncertain = job;
        if (job.invitation) job.invitation.notice.textContent = 'The update may have applied. You can retry the same invitation update.';
        else status.textContent = 'The change may have applied. Refresh to check, or retry the same request.';
      } else {
        uncertain = null;
        if (job.invitation && invitation === job.invitation) {
          invitation.output.replaceChildren(); invitation.notice.textContent = 'Choose Check invitation for the current response.'; return;
        }
        status.textContent = error?.code === 'POD_GROUP_INPUT' ? 'Check the fields and try again.'
          : 'Check the current conversation before making another change.';
      }
    } finally {
      if (live() && action === job) { action = null; controls(); }
    }
  }
  async function start() {
    reading = true; controls();
    try {
      const page = await handle.opened;
      if (!live()) return;
      entries = retainedPage(page.data.entries); nextCursor = page.data.nextCursor; physicalPages = [{ cursor: null, ids: [...new Set(entries.map(row => row.id))] }]; drawRows();
      if (!live()) return;
      ready = true;
      startStream();
    } catch { readError(); }
    finally { if (live()) { reading = false; if (incoming.size) { flushIncoming(); drawRows(); } controls(); } }
  }
  owner = { close };
  const previous = mounted.get(root);
  mounted.set(root, owner); previous?.close();
  if (mounted.get(root) === owner) root.append(section);
  // The request handle already started its open. Observe its settlement even
  // if the screen was retired before it could display the first page.
  if (!live()) return { close, ready: Promise.resolve(handle.opened).then(() => {}, () => {}) };
  pagination.append(newer, refresh);
  const messageComposer = makeForm(discussions ? 'post' : 'message'), meetupComposer = makeForm('meetup');
  const composeShortcuts = node('div', undefined, 'pod-group-actions');
  function enterPostComposer() {
    if (!live() || postOpen || action && action.composer !== messageComposer || uncertain && uncertain.composer !== messageComposer) return;
    const host = root.closest?.('.competition-content') ?? root, page = doc.scrollingElement;
    const scrollers = [...new Set([host, page].filter(Boolean))];
    const bounds = host.getBoundingClientRect?.(), top = Math.max(0, bounds?.top ?? 0);
    const bottom = Math.min(win?.innerHeight ?? bounds?.bottom ?? Infinity, bounds?.bottom ?? Infinity);
    const anchor = [...articles.values()].find(({ item }) => { const rect = item.getBoundingClientRect?.(); return rect && rect.bottom > top && rect.top < bottom; });
    postPosition = { scrolls: scrollers.map(el => ({ el, top: el.scrollTop })), listTop: list.scrollTop,
      anchor: anchor ? { id: anchor.row.id, top: anchor.item.getBoundingClientRect().top } : null,
      anchorScroller: host.scrollHeight > host.clientHeight ? host : page ?? host };
    const input = messageComposer.inputs.text, start = input.selectionStart, end = input.selectionEnd;
    postVisit++; postOpen = true; listPanel.hidden = true; postPanel.hidden = false; messageComposer.form.hidden = false;
    postTrigger.setAttribute('aria-expanded', 'true'); postFeedback.append(status, retry, delivery);
    for (const el of scrollers) el.scrollTop = 0;
    postPanel.scrollIntoView({ block: 'start' }); input.focus({ preventScroll: true });
    if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
    controls();
  }
  function leavePostComposer({ restore = true } = {}) {
    if (!live() || !postOpen) return;
    const position = postPosition;
    postVisit++; postOpen = false; postPosition = null; messageComposer.form.hidden = true; postPanel.hidden = true; listPanel.hidden = false;
    postTrigger.setAttribute('aria-expanded', 'false'); feedbackHome.append(status, retry, delivery);
    if (restore && position) {
      for (const { el, top } of position.scrolls) el.scrollTop = top;
      list.scrollTop = position.listTop;
      const anchor = position.anchor && articles.get(position.anchor.id)?.item;
      if (anchor?.isConnected) position.anchorScroller.scrollTop += anchor.getBoundingClientRect().top - position.anchor.top;
      postTrigger.focus({ preventScroll: true });
    }
    controls();
  }
  function composerShortcut(model, label) {
    const trigger = button(label, () => {
      if (discussions && model === messageComposer) {
        if (postOpen) leavePostComposer(); else enterPostComposer();
        return;
      }
      if (discussions) {
        const expanded = model.form.hidden;
        if (!expanded) trigger.focus();
        model.form.hidden = !expanded; trigger.setAttribute('aria-expanded', String(expanded));
        if (!expanded) return;
      }
      (model.inputs.text ?? model.inputs.title).focus(); model.form.scrollIntoView({ block: 'nearest' });
    });
    if (discussions) {
      model.form.id = 'pod-group-composer-' + ++composerSequence; model.form.hidden = true;
      trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', model.form.id);
    }
    return trigger;
  }
  postTrigger = composerShortcut(messageComposer, discussions ? 'Share a post' : 'Write message');
  composeShortcuts.append(postTrigger,
    composerShortcut(meetupComposer, discussions ? 'Announce a meetup' : 'Announce meetup'));
  if (showBack) listPanel.append(button('Back', () => { close(); onBack?.(); }));
  const heading = showBack ? node('h2', discussions ? 'Discussions' : 'Conversation') : node('h3', discussions ? 'Discussions' : 'Messages');
  if (discussions) {
    const header = node('header', undefined, 'pod-post-compose-header'), back = button('Back', () => leavePostComposer());
    back.className = 'pod-post-compose-back'; messageComposer.submit.className = 'primary-action';
    messageComposer.heading.id = messageComposer.form.id + '-title'; postPanel.setAttribute('aria-labelledby', messageComposer.heading.id);
    const fields = [...messageComposer.form.children].filter(el => el !== messageComposer.heading && el !== messageComposer.submit);
    header.append(back, messageComposer.heading, messageComposer.submit);
    const context = node('div', undefined, 'pod-post-compose-context'), mark = node('span', 'V', 'pod-post-compose-mark');
    mark.setAttribute('aria-hidden', 'true');
    const audience = node('div'); audience.append(node('strong', typeof podName === 'string' && podName.trim() ? podName : 'Your Pod'), node('small', 'Only members of this Pod'));
    context.append(mark, audience);
    messageComposer.form.replaceChildren(header, context, ...fields, postFeedback);
    postPanel.append(messageComposer.form);
    feedbackHome.append(status, streamNotice, delivery, retry);
    listPanel.append(heading, feedbackHome, pagination, composeShortcuts, list, historyEnd, historyStatus, older, continuation, editor, meetupComposer.form);
    section.append(listPanel, postPanel);
  } else listPanel.append(heading, status, streamNotice, delivery, retry, pagination, composeShortcuts, list, historyEnd, historyStatus, older, continuation, editor,
    messageComposer.form, meetupComposer.form);
  stopOlder = watchOlderBoundary({ root, boundary: older, buffer: true,
    canLoad: () => live() && ready && !postOpen && !physicalRead && !reading && !repliesReading() && !action && !uncertain && Boolean(nextCursor) && canTrimNewerPage(),
    load: () => load('older') });
  doc.addEventListener('visibilitychange', visibility);
  win?.addEventListener('pagehide', unavailable);
  if (win?.MutationObserver) {
    observer = new win.MutationObserver(visibility);
    for (let el = root; el; el = el.parentElement) observer.observe(el, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  }
  try { unsubscribe = onAuthChange?.(visibility); } catch { unavailable(); }
  if (closed && typeof unsubscribe === 'function') release(unsubscribe);
  return { close, ready: start(), blocksBack() {
    if (!postOpen || !live()) return false;
    leavePostComposer(); return true;
  } };
}
