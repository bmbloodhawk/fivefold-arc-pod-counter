const mounted = new WeakMap();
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
  onAuthChange, isForeground = () => true, challengeContext } = {}) {
  const doc = root.ownerDocument, win = doc.defaultView;
  let closed = false, ready = false, reading = false, action = null, uncertain = null, edit = null;
  let entries = [], recent = [], trail = [null], nextCursor = null, unsubscribe, observer, subscription;
  let streamGeneration = 0, streamDisabled = false, noticeVersion = 0;
  let invitation = null;
  const incoming = new Map(), removedIds = new Set();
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
  const status = node('p'); status.setAttribute('role', 'status');
  const streamNotice = node('p');
  const delivery = node('p', '', 'pod-group-text'); delivery.hidden = true;
  const list = node('div', undefined, 'pod-group-history');
  list.tabIndex = -1; list.setAttribute('role', 'region'); list.setAttribute('aria-label', 'Conversation history');
  const pagination = node('div', undefined, 'pod-group-pagination');
  const editor = node('div', undefined, 'pod-group-editor');
  const forms = new Set(), rowControls = [];
  let owner;
  function release(callback) {
    try { callback(); } catch { /* A failed host teardown cannot keep private UI alive. */ }
  }
  function close() {
    if (closed) return;
    closed = true; stopStream(); incoming.clear(); removedIds.clear();
    doc.removeEventListener('visibilitychange', visibility);
    win?.removeEventListener('pagehide', unavailable);
    if (mounted.get(root) === owner) mounted.delete(root);
    for (const form of forms) for (const el of Object.values(form.inputs)) el.value = '';
    forms.clear(); entries = []; recent = []; trail = []; edit = action = uncertain = null; rowControls.length = 0;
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
  function mergeEntry(saved, includeNew = trail.length === 1) {
    if (removedIds.has(saved.id)) return;
    const current = entries.find(row => row.id === saved.id) ?? recent.find(row => row.id === saved.id);
    if (current && current.revision > saved.revision) return;
    if (entries.some(row => row.id === saved.id)) entries = entries.map(row => row.id === saved.id ? saved : row);
    else if (recent.some(row => row.id === saved.id)) recent = recent.map(row => row.id === saved.id ? saved : row);
    else if (includeNew) { if (recent.length === 20) missed(); recent = [saved, ...recent].slice(0, 20); }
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
      const lease = handle.subscribe({}, {
        onEntry(row) {
          if (!current() || removedIds.has(row.id)) return;
          if (reading) {
            incoming.set(row.id, row);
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
  const refresh = button('Refresh', () => load(trail));
  const older = button('Older', () => { if (nextCursor) load([...trail, nextCursor]); });
  const newer = button('Newer', () => { if (trail.length > 1) load(trail.slice(0, -1)); });
  const retry = button('Retry same request', () => { if (uncertain) run(uncertain, true); });
  function disable(el, value) {
    // Native disable blurs a focused button. Its handler also checks the busy
    // state, so it can keep its place in the keyboard flow during a refresh.
    el.disabled = value && doc.activeElement !== el;
    if (value) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
  }
  function controls() {
    if (!live()) return;
    const busy = !ready || reading || Boolean(action);
    if (invitation) {
      for (const el of invitation.panel.querySelectorAll('button,select')) disable(el, busy || Boolean(uncertain) && el !== invitation.retry);
      invitation.retry.hidden = !uncertain || uncertain.invitation !== invitation;
    }
    disable(refresh, busy); disable(older, busy || !nextCursor); disable(newer, busy || trail.length === 1);
    retry.hidden = !uncertain || Boolean(uncertain.invitation); disable(retry, busy);
    for (const el of rowControls) disable(el, busy || Boolean(uncertain));
    for (const form of forms) disable(form.submit, busy || Boolean(uncertain));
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
    const form = node('form', undefined, kind === 'message' ? 'pod-group-composer' : 'pod-group-meetup');
    const title = row ? (kind === 'message' ? 'Edit message' : 'Edit meetup') : (kind === 'message' ? 'Post a message' : 'Announce a meetup');
    form.setAttribute('aria-label', title); form.append(node('h3', title));
    const inputs = {};
    const add = (label, name, input) => { inputs[name] = field(label, input, form, name); return input; };
    const input = (label, name, type) => { const el = node('input'); el.type = type; el.required = true; return add(label, name, el); };
    if (kind === 'message') {
      const el = add('Message', 'text', node('textarea')); el.required = true; el.maxLength = 8192; el.value = row?.content.text ?? '';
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
    const submit = node('button', row ? 'Save changes' : kind === 'message' ? 'Post message' : 'Post meetup');
    submit.type = 'submit'; form.append(submit);
    const model = { form, submit, inputs, kind, row, composing: false, version: 0,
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
    if (model.kind === 'message') return { text: inputs.text.value };
    const timeZone = inputs.timeZone.value.trim();
    const unchanged = row && row.content.timeZone === timeZone && model.originalDate === inputs.date.value
      && model.originalTime === inputs.time.value && !inputs.fold.value;
    const startsAt = unchanged ? row.content.startsAt : resolveMeetupTime(inputs.date.value, inputs.time.value, timeZone, inputs.fold.value);
    return { title: inputs.title.value, startsAt, timeZone, status: row?.content.status ?? 'scheduled',
      place: { kind: inputs.placeKind.value, label: inputs.placeLabel.value } };
  }
  const signature = model => JSON.stringify(Object.values(model.inputs).map(el => el.value));
  function submitForm(model) {
    if (!ready || reading || action || uncertain) return;
    let body;
    try { body = submittedContent(model); }
    catch (error) { if (live()) status.textContent = error.message; return; }
    const row = model.row, captured = signature(model), version = model.version;
    const submittedDate = model.inputs.date?.value, submittedTime = model.inputs.time?.value;
    const send = row ? () => handle.edit(row.id, { requestId: createId(), expectedRevision: row.revision, content: body })
      : () => handle.create({ kind: model.kind, createRequestId: createId(), content: body });
    run({ send, operation: row ? 'edit' : 'create', composer: model, preview: row ? undefined : (body.text ?? body.title),
      canReveal: () => model.version === version && !model.composing && model.form.contains(doc.activeElement), done: saved => {
      if (!forms.has(model)) return;
      if (model.version !== version || model.composing || captured !== signature(model)) {
        if (row) {
          model.row = saved;
          model.originalDate = submittedDate;
          model.originalTime = submittedTime;
        }
        return;
      }
      if (row) endEdit();
      else if (model.kind === 'message') model.inputs.text.value = '';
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

  function drawRows() {
    if (!live()) return;
    const scroll = list.scrollTop, hostScroll = root.scrollTop, focused = doc.activeElement;
    const draft = [...forms].some(model => model.form.contains(focused)) ? focused : null;
    const draftTop = draft?.getBoundingClientRect?.().top;
    const restore = rowControls.includes(focused) ? { id: focused.dataset.entryId, action: focused.textContent } : null;
    rowControls.length = 0;
    const rows = recent.length ? [...recent, ...entries].sort((a, b) => b.createdAt - a.createdAt
      || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)) : entries;
    if (invitation && !rows.some(row => row.id === invitation.row.id && row.revision === invitation.row.revision && row.content.status === 'scheduled')) {
      if (uncertain?.invitation === invitation || action?.invitation === invitation) { unavailable(); return; }
      invitation.panel.remove(); invitation = null;
    }
    const panelArticle = invitation?.panel.closest('article');
    const nodes = rows.map(row => {
      const item = node('article'); item.dataset.entryId = row.id;
      item.append(node('strong', row.author.label));
      if (row.kind === 'message') item.append(node('p', row.content.text, 'pod-group-text'));
      else {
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
          if (!reading && !action && !uncertain && (entries.includes(row) || recent.includes(row)) && list.contains(el)) operation(el);
        });
        el.dataset.entryId = row.id; actions.append(el); rowControls.push(el);
      }
      if (challengeContext && row.kind === 'meetup' && row.content.status === 'scheduled') {
        addAction(row.isMine ? 'Invite a player' : 'Private invitation', trigger => openInvitation(row, trigger));
      }
      if (row.isMine && row.actions.edit) addAction('Edit', () => beginEdit(row));
      if (row.isMine && row.kind === 'meetup' && row.content.status === 'scheduled' && row.actions.cancel) addAction('Cancel meetup', () => run({ operation: 'cancel',
        send: () => handle.cancel(row.id, { requestId: createId(), expectedRevision: row.revision }) }));
      if (row.actions.remove) addAction('Remove', () => run({ operation: 'remove', send: () => handle.remove(row.id) }));
      item.append(actions);
      if (invitation?.row.id === row.id && panelArticle?.parentNode === list) {
        // Keep the open picker and its focused control connected during a live update.
        for (const child of [...panelArticle.children]) if (child !== invitation.panel) child.remove();
        for (const child of [...item.children]) panelArticle.insertBefore(child, invitation.panel);
        return panelArticle;
      }
      return item;
    });
    if (panelArticle && nodes.includes(panelArticle)) {
      for (const old of [...list.children]) if (old !== panelArticle) old.remove();
      const index = nodes.indexOf(panelArticle);
      for (const item of nodes.slice(0, index)) list.insertBefore(item, panelArticle);
      list.append(...nodes.slice(index + 1));
    } else list.replaceChildren(...(nodes.length ? nodes : [node('p', 'No posts on this page.')]));
    if (restore) (rowControls.find(el => el.dataset.entryId === restore.id && el.textContent === restore.action) ?? list).focus({ preventScroll: true });
    if (live()) {
      list.scrollTop = scroll; root.scrollTop = hostScroll;
      if (draftTop !== undefined && doc.activeElement === draft) {
        root.scrollTop += draft.getBoundingClientRect().top - draftTop;
      }
    }
  }
  function readError() { if (live()) status.textContent = 'Could not load this page. Choose Refresh to try again.'; }
  async function load(position) {
    if (!live() || reading || action) return;
    reading = true; const observedNotice = noticeVersion; controls();
    try {
      const result = await handle.history({ limit: 20, direction: 'desc', cursor: position.at(-1) });
      if (!live()) return;
      trail = [...position]; entries = result.data.entries; nextCursor = result.data.nextCursor; recent = [];
      if (observedNotice === noticeVersion) streamNotice.textContent = ''; flushIncoming();
      delivery.hidden = true; delivery.textContent = '';
      drawRows();
      if (!uncertain && live()) status.textContent = '';
    } catch { readError(); }
    finally { if (live()) { reading = false; if (incoming.size) { flushIncoming(); drawRows(); } controls(); } }
  }
  async function run(job, again = false) {
    if (!live() || !ready || action || reading || (uncertain && (!again || job !== uncertain))) return;
    action = job; controls();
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
      if (job.operation === 'changeChallenge') {
        if (job.invitation === invitation) job.received(result.data);
        if (live() && invitation === job.invitation) job.invitation.notice.textContent = 'Private invitation updated.';
        return;
      }
      if (job.operation === 'remove') {
        rememberRemoved(result.data.id);
        entries = entries.filter(row => row.id !== result.data.id);
        recent = recent.filter(row => row.id !== result.data.id);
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
      if (live() && revealId) list.querySelector(`article[data-entry-id="${revealId}"]`)?.scrollIntoView({ block: 'nearest' });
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
      if (page.data.nextCursor === null) { entries = [...page.data.entries].reverse(); drawRows(); }
      else { reading = false; await load([null]); }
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
  pagination.append(newer, refresh, older);
  if (showBack) section.append(button('Back', () => { close(); onBack?.(); }));
  const heading = showBack ? node('h2', 'Conversation') : node('h3', 'Messages');
  section.append(heading, status, streamNotice, delivery, retry, pagination, list, editor,
    makeForm('message').form, makeForm('meetup').form);
  doc.addEventListener('visibilitychange', visibility);
  win?.addEventListener('pagehide', unavailable);
  if (win?.MutationObserver) {
    observer = new win.MutationObserver(visibility);
    for (let el = root; el; el = el.parentElement) observer.observe(el, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  }
  try { unsubscribe = onAuthChange?.(visibility); } catch { unavailable(); }
  if (closed && typeof unsubscribe === 'function') release(unsubscribe);
  return { close, ready: start() };
}
