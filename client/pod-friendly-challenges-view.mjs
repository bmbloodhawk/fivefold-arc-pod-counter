let sharedCodeSequence = 0;

export function createPodFriendlyChallengesView({ root, discussions, api, members, live, createId, showBack = true, playerToPod, podToPod }) {
  const doc = root.ownerDocument;
  const panel = node('section', undefined, 'pod-group-view pod-private-challenges');
  const scroller = root.closest?.('.competition-content') ?? root;
  panel.hidden = true;
  root.append(panel);
  let open = false, closed = false, epoch = 0, origin, returnScroll, screen, busy = false, uncertain;
  const replyDrafts = new Map();
  const date = value => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value);
  const name = id => members.find(member => member.id === id)?.name ?? 'Pod member';
  const status = () => {
    const output = node('p', '', 'pod-group-text');
    output.setAttribute('role', 'status');
    return output;
  };

  function node(tag, value, className) {
    const el = doc.createElement(tag);
    if (value !== undefined) el.textContent = value;
    if (className) el.className = className;
    return el;
  }
  function button(label, action, type = 'button') {
    const el = node('button', label);
    el.type = type;
    if (action) el.addEventListener('click', action);
    return el;
  }
  const current = view => !closed && open && screen === view && view.epoch === epoch && live();
  const errorText = error => error?.code === 'GROUP_CONTENT_UNAVAILABLE' || error?.code === 'GROUP_ROUTE_UNAVAILABLE'
    ? 'This challenge is unavailable.' : error?.code === 'GROUP_CONTENT_CONFLICT'
      ? 'Things changed. Check again before trying another change.' : 'Could not complete the request. Try again.';

  function show(title, backLabel, onBack) {
    screen?.stopLive?.();
    const view = { epoch: ++epoch, onBack, status: status() };
    const back = button(backLabel, backFromView);
    const heading = node('h3', title);
    heading.tabIndex = -1;
    view.heading = heading;
    view.content = node('div');
    view.retry = button('Retry same request', () => {
      if (uncertain?.view === view && current(view)) void write(view, uncertain.job, true);
    });
    view.retry.hidden = true;
    screen = view;
    panel.replaceChildren(...(showBack ? [back] : []), heading, view.status, view.retry, view.content);
    heading.focus({ preventScroll: true });
    // The view is usually entered from a meetup far down the existing scroller.
    panel.scrollIntoView?.({ block: 'start' });
    return view;
  }

  function showPanel(trigger) {
    if (closed || !live()) return false;
    if (!open) {
      origin = trigger;
      returnScroll = scroller.scrollTop;
      open = true;
      discussions.hidden = true;
      panel.hidden = false;
    }
    return true;
  }
  function returnToDiscussions() {
    const focus = origin;
    screen?.stopLive?.();
    epoch++; screen = origin = undefined; open = false;
    panel.hidden = true; panel.replaceChildren();
    discussions.hidden = false;
    const represented = focus?.dataset.privateRepresentedChallengePlan;
    const cross = represented ?? focus?.dataset.privatePodChallengePlan;
    const planId = cross ?? focus?.dataset.privateChallengePlan;
    const replacement = planId ? discussions.querySelector((represented ? '[data-private-represented-challenge-plan="' : cross ? '[data-private-pod-challenge-plan="' : '[data-private-challenge-plan="') + planId + '"]') : null;
    const visible = element => element?.isConnected && !element.hidden && !element.closest?.('[hidden]');
    const anchor = visible(focus) ? focus : visible(replacement) ? replacement :
      discussions.querySelector(represented ? '[data-private-represented-challenges]' : cross ? '[data-private-pod-challenges]' : '[data-private-challenges]');
    if (Number.isFinite(returnScroll)) scroller.scrollTop = returnScroll;
    if (visible(anchor)) anchor.focus({ preventScroll: true });
  }
  function backFromView() {
    const view = screen;
    if (!view || !current(view)) return false;
    if (busy || uncertain) {
      view.status.textContent = 'Finish or retry the current change first.';
      return true;
    }
    view.onBack();
    return true;
  }
  function disable(view, value) {
    view.content.querySelectorAll('button,select,textarea,input').forEach(control => {
      // Remember existing disabled state of controls awaiting a selection.
      if (value) {
        if (!Object.hasOwn(control.dataset, 'challengePreviouslyDisabled')) control.dataset.challengePreviouslyDisabled = control.disabled ? 'yes' : 'no';
        control.disabled = true;
      } else if (Object.hasOwn(control.dataset, 'challengePreviouslyDisabled')) {
        control.disabled = control.dataset.challengePreviouslyDisabled === 'yes';
        delete control.dataset.challengePreviouslyDisabled;
      }
    });
  }

  async function write(view, job, retrying = false) {
    if (!current(view) || busy || (uncertain && !retrying)) return;
    const running = { view };
    const transport = job.transport ?? api;
    busy = running;
    disable(view, true);
    view.retry.disabled = true;
    view.status.textContent = retrying ? 'Checking the same request…' : job.progress;
    try {
      const result = await (retrying ? transport.retry() : job.send());
      if (!current(view)) return;
      if (view.closedThread) { job.completeAfterClose?.(); return; }
      busy = false; uncertain = undefined;
      disable(view, false); view.retry.hidden = true;
      job.complete(result.data);
    } catch (error) {
      if (!current(view) || view.closedThread) return;
      if (error?.code === 'POD_GROUP_UNKNOWN' || retrying && transport.hasUncertain?.() === true) {
        uncertain = { view, job };
        view.retry.hidden = false;
        view.status.textContent = 'The request may have worked. Retry the same request to check.';
      } else {
        uncertain = undefined;
        disable(view, false); view.retry.hidden = true;
        view.status.textContent = errorText(error);
        job.failed?.(error);
      }
    } finally {
      if (busy === running) busy = false;
      if (current(view) && !view.closedThread) view.retry.disabled = false;
    }
  }

  function picker(form, choices = members) {
    const label = node('label', 'Choose a player');
    const select = node('select');
    select.name = 'memberId'; select.required = true;
    const initial = node('option', 'Choose a player');
    initial.value = '';
    select.append(initial);
    for (const member of choices) {
      const option = node('option', member.name);
      option.value = member.id;
      select.append(option);
    }
    label.append(select); form.append(label);
    return select;
  }

  function showRestrictions(choices) {
    const names = new Set(), duplicates = new Set();
    for (const { name } of choices) {
      if (names.has(name)) duplicates.add(name);
      names.add(name);
    }
    choices = choices.map(({ id, name, role }) => ({ id, name: name + (role === 'admin' ? ' (admin)' : '')
      + (duplicates.has(name) ? ' · ' + id.slice(-6) : '') }));
    const view = show('Manage challenge restrictions', 'Back to Private challenges', () => showPending());
    const form = node('div', undefined, 'pod-private-challenge-form');
    const select = picker(form, choices);
    const actions = node('div', undefined, 'pod-group-actions');
    view.content.append(node('p', 'This affects private challenges in this Pod only. Membership, discussions and game seats stay the same.'), form, actions);
    let read = 0;
    const selected = () => choices.find(member => member.id === select.value);
    function recheck() {
      actions.replaceChildren(button('Check restriction', load));
      if (!doc.hidden) actions.firstChild.focus();
    }
    async function load() {
      if (busy || uncertain || !current(view)) return;
      const member = selected(), ticket = ++read;
      actions.replaceChildren();
      view.status.textContent = member ? 'Checking restriction…' : '';
      if (!member) return;
      try {
        const { data } = await api.restriction(member.id);
        if (current(view) && ticket === read) display(member, data);
      } catch (error) {
        if (current(view) && ticket === read) { view.status.textContent = errorText(error); recheck(); }
      }
    }
    function display(member, policy, saved = false) {
      const enabled = !policy.enabled;
      const lift = 'Players must give permission again before challenges can resume.';
      view.status.textContent = member.name + (policy.enabled ? ' is restricted from private challenges in this Pod.'
        : saved ? ' is no longer restricted. ' + lift : ' has no challenge restriction in this Pod.');
      const review = button(enabled ? 'Restrict challenges' : 'Lift restriction', () => {
        if (!current(view) || busy || uncertain || selected() !== member) return;
        view.status.textContent = enabled ? 'Stop ' + member.name + ' from sending or receiving private challenges in this Pod?'
          : 'Lift the restriction for ' + member.name + '? ' + lift;
        const confirm = button(enabled ? 'Confirm restriction' : 'Confirm lift', () => {
          if (selected() !== member) return;
          void write(view, { progress: 'Saving restriction…',
            send: () => api.setRestriction(member.id, { enabled, expectedRevision: policy.revision }),
            complete: data => display(member, data, true), failed: recheck });
        });
        actions.replaceChildren(confirm, button('Cancel', () => { display(member, policy); actions.firstChild.focus(); }));
        confirm.focus();
      });
      actions.replaceChildren(review);
      if (saved && !doc.hidden) review.focus();
    }
    select.addEventListener('change', load);
  }

  function showPermissions() {
    const view = show('Challenge permissions', 'Back to Private challenges', () => showPending());
    const form = node('form', undefined, 'pod-private-challenge-form');
    const pickerControl = picker(form);
    const action = button('Allow challenges', undefined, 'submit');
    const stop = button('Stop allowing challenges', () => save(false));
    const check = button('Check permission', load);
    const actions = node('div', undefined, 'pod-group-actions');
    action.hidden = stop.hidden = check.hidden = true;
    actions.append(action, stop, check); form.append(actions);
    view.content.append(form);
    let selected, permission, read = 0;
    function display(data, saved = false) {
      permission = data;
      action.hidden = false; check.hidden = true;
      stop.hidden = data.needsConfirmation !== true;
      action.textContent = data.needsConfirmation ? 'Confirm permission' : data.enabled ? 'Stop allowing challenges' : 'Allow challenges';
      view.status.textContent = data.needsConfirmation ? 'Confirm again to let this player send you private challenges.'
        : data.enabled ? name(selected) + ' can send you private challenges.'
          : saved ? name(selected) + ' can no longer send you private challenges.' : 'Permission is off for this player.';
    }
    async function load() {
      const value = pickerControl.value;
      selected = members.some(member => member.id === value) ? value : null;
      permission = undefined;
      action.hidden = stop.hidden = check.hidden = true;
      const ticket = ++read;
      if (!selected) { view.status.textContent = ''; return; }
      view.status.textContent = 'Checking permission…';
      try {
        const result = await api.contact(selected);
        if (current(view) && ticket === read) display(result.data);
      } catch (error) {
        if (current(view) && ticket === read) { check.hidden = false; view.status.textContent = errorText(error); }
      }
    }
    function save(enabled) {
      if (!selected || !permission) return;
      const id = selected, expectedRevision = permission.revision;
      void write(view, { progress: 'Saving permission…', send: () => api.setContact(id, { enabled, expectedRevision }),
        complete: data => display(data, true), failed: error => {
          const full = enabled && error?.code === 'GROUP_CONTENT_LIMIT';
          if (full || error?.code === 'GROUP_CONTENT_CONFLICT') {
            action.hidden = stop.hidden = true; check.hidden = false; permission = undefined;
            if (full) view.status.textContent = 'Challenge permissions are full for you or this Pod. A permission must be removed before another can be added.';
          }
        } });
    }
    pickerControl.addEventListener('change', load);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (permission) save(!permission.enabled || permission.needsConfirmation === true);
    });
  }

  function crossThread(sourcePodId, context = playerToPod) {
    const cross = context.api;
    return { open: id => cross.open(id, sourcePodId), reply: (id, input) => cross.reply(id, sourcePodId, input),
      decline: (id, input) => cross.decline(id, sourcePodId, input), retry: cross.retry, hasUncertain: cross.hasUncertain, discardClosed: cross.discardClosed,
      ...(context === podToPod ? { represented: true, draftKey: id => 'pod-to-pod:' + sourcePodId + ':' + id } : {}) };
  }

  function shareCode(view, label, value) {
    const container = node('div', undefined, 'pod-private-challenge-form');
    const field = node('input'); field.type = 'text'; field.readOnly = true; field.value = value;
    field.setAttribute('aria-label', label); field.id = 'pod-private-code-' + ++sharedCodeSequence;
    const feedback = status();
    let lastFeedback = '';
    const report = text => { feedback.textContent = text === lastFeedback ? text + '\u00a0' : text; lastFeedback = feedback.textContent; };
    const copyText = async () => {
      if (!current(view)) return;
      try {
        await doc.defaultView.navigator.clipboard.writeText(field.value);
        if (current(view)) report('Copied.');
      } catch {
        if (!current(view)) return;
        field.focus(); field.select();
        report('Use your device’s Copy action to copy the selected code.');
      }
    };
    const copy = button('Copy ' + label.toLowerCase());
    copy.setAttribute('command', '--copy'); copy.setAttribute('commandfor', field.id);
    if ('CommandEvent' in doc.defaultView) field.addEventListener('command', event => { if (event.command === '--copy') void copyText(); });
    else copy.addEventListener('click', copyText);
    container.append(field, copy, feedback);
    return container;
  }

  function codeForm(labelText, action) {
    const form = node('form', undefined, 'pod-private-challenge-form');
    const label = node('label', labelText), field = node('input');
    field.type = 'text'; field.required = true; field.maxLength = 174; field.autocomplete = 'off'; field.spellcheck = false;
    field.setAttribute('autocapitalize', 'off'); field.setAttribute('aria-invalid', 'false');
    const submit = button(action, undefined, 'submit');
    label.append(field); form.append(label, submit);
    return { form, field, submit };
  }

  function meetupDate(meetup) {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: meetup.timeZone }).format(meetup.startsAt) + ' · ' + meetup.timeZone;
  }

  function representedPreview(representation) {
    return node('p', 'Representing ' + representation.source.name + (representation.destination ? ' → ' + representation.destination.name : ''), 'pod-group-text');
  }

  function showRequestReview(view, context = playerToPod) {
    const represented = context === podToPod;
    const transport = context.api, { form, field, submit } = codeForm(represented ? 'Pod request code' : 'Request code', 'Review request');
    const result = node('div'), notice = status();
    form.setAttribute('aria-describedby', 'pod-request-feedback');
    notice.id = 'pod-request-feedback';
    view.content.append(form, notice, result);
    field.addEventListener('input', () => {
      result.replaceChildren(); notice.textContent = ''; field.setAttribute('aria-invalid', 'false');
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!current(view) || busy || uncertain || submit.disabled) return;
      const code = field.value.trim();
      if (!(represented ? /^gc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/ : /^pc1\.[a-f0-9]{64}\.[a-f0-9]{32}$/).test(code)) {
        field.setAttribute('aria-invalid', 'true'); notice.textContent = 'Enter a private request code.'; field.focus(); return;
      }
      result.replaceChildren(); submit.disabled = true; notice.textContent = 'Checking request…';
      try {
        const { data } = await transport.reviewRequest(code);
        if (!current(view) || field.value.trim() !== code) return;
        const plan = data.plan.content, actions = node('div', undefined, 'pod-group-actions');
        const shared = node('div');
        let revision = data.revision;
        const approve = button(represented ? 'Approve Pod-to-Pod request' : 'Approve request', () => save(true));
        const revoke = button(represented ? 'Revoke Pod approval' : 'Revoke approval', () => save(false));
        revoke.hidden = !data.enabled;
        function save(enabled) {
          if (field.value.trim() !== code) return;
          void write(view, { transport, progress: enabled ? 'Approving request…' : 'Revoking approval…',
            send: () => enabled ? transport.approve(code, revision) : transport.revoke(code, revision), complete: saved => {
              revision = saved.revision; revoke.hidden = !saved.enabled;
              shared.replaceChildren(...(saved.enabled ? [shareCode(view, represented ? 'Pod approval code' : 'Approval code', saved.approvalCode)] : []));
              view.status.textContent = saved.enabled ? 'Approved. Copy the approval code for the host.' : 'Approval revoked.';
              (saved.enabled ? shared.querySelector('button') : approve)?.focus();
            } });
        }
        actions.append(approve, revoke);
        notice.textContent = data.enabled ? 'Your Pod has approved this request.' : '';
        result.append(...(represented ? [representedPreview(data.representation)] : []), node('h4', plan.title), node('p', meetupDate(plan), 'pod-group-text'), actions, shared);
        approve.focus();
      } catch (error) {
        if (!current(view) || field.value.trim() !== code) return;
        notice.textContent = errorText(error);
      } finally { if (current(view)) submit.disabled = false; }
    });
  }

  function requestFromMeetup(meetup, trigger, context = playerToPod) {
    if (!showPanel(trigger)) return;
    const represented = context === podToPod;
    const view = show(represented ? 'Request a Pod-to-Pod challenge' : 'Request a Pod challenge', 'Back to Discussions', returnToDiscussions), transport = context.api;
    const plan = { planId: meetup.id, planRevision: meetup.revision };
    view.content.append(node('h4', meetup.content.title), node('p', meetupDate(meetup.content), 'pod-group-text'));
    void write(view, { transport, progress: 'Making private request…', send: () => transport.request(plan), complete: saved => {
      const { form, field, submit } = codeForm(represented ? 'Pod approval code' : 'Approval code', 'Review approval');
      const result = node('div'), notice = status();
      notice.id = 'pod-approval-feedback'; field.setAttribute('aria-describedby', notice.id);
      view.content.append(...(represented ? [representedPreview(saved.representation), node('p', 'This request represents your Pod. A challenge does not reserve a seat or grant Pod access.', 'pod-group-text')] : []),
        shareCode(view, represented ? 'Pod request code' : 'Request code', saved.requestCode), form, notice, result);
      view.status.textContent = 'Share the request code privately with the owner of the other Pod.';
      field.addEventListener('input', () => {
        result.replaceChildren(); notice.textContent = ''; field.setAttribute('aria-invalid', 'false');
      });
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!current(view) || busy || uncertain || submit.disabled) return;
        const code = field.value.trim();
        if (!(represented ? /^ga1\.pod_[A-Za-z0-9_-]{1,100}\.[a-f0-9]{64}$/ : /^pa1\.pod_[A-Za-z0-9_-]{1,100}\.[a-f0-9]{64}$/).test(code)) {
          field.setAttribute('aria-invalid', 'true'); notice.textContent = 'Enter a private approval code.'; field.focus(); return;
        }
        result.replaceChildren(); submit.disabled = true; notice.textContent = 'Checking approval…';
        try {
          const input = { ...plan, approvalCode: code }, { data } = await transport.reviewApproval(input);
          if (!current(view) || field.value.trim() !== code) return;
          notice.textContent = '';
          const send = button(represented ? 'Send Pod-to-Pod challenge' : 'Send challenge', () => {
            if (field.value.trim() !== code) return;
            const intent = { ...input, requestId: createId() };
            void write(view, { transport, progress: 'Sending challenge…', send: () => transport.send(intent),
              complete: receipt => openThread(receipt.id, 'Back to Discussions', returnToDiscussions, crossThread(context.podId, context)) });
          });
          result.append(...(represented ? [representedPreview(data.representation)] : []), node('h4', data.destination.name), send);
          send.focus();
        } catch (error) {
          if (current(view) && field.value.trim() === code) notice.textContent = errorText(error);
        } finally { if (current(view)) submit.disabled = false; }
      });
    } });
  }

  function showPending(cursor = null, previous = [], focusId, crossMode = false) {
    const represented = crossMode === 'pod-to-pod', context = represented ? podToPod : playerToPod;
    const label = represented ? 'Pod-to-Pod challenges' : crossMode ? 'Pod challenges' : 'Private challenges';
    const pending = crossMode ? context.api : api;
    const view = show(label, 'Back to Discussions', returnToDiscussions);
    if (represented) view.content.append(node('p', 'Acting for ' + context.podName + '. To choose another Pod you own, open its Discussions.', 'pod-group-text'));
    if (crossMode && (represented || context.canApprove)) showRequestReview(view, context);
    if (!crossMode) {
      const permissions = button('Challenge permissions', showPermissions);
      const eligible = members.filter(member => member.canRestrict === true);
      if (eligible.length) {
        const settings = node('div', undefined, 'competition-list');
        settings.append(permissions, button('Manage challenge restrictions', () => showRestrictions(eligible)));
        view.content.append(settings);
      } else view.content.append(permissions);
    }
    const list = node('div');
    const pagination = node('div', undefined, 'pod-group-actions');
    view.content.append(list, pagination);
    view.status.textContent = 'Checking private challenges…';
    void (async () => {
      try {
        const { data } = await pending.pending(cursor);
        if (!current(view)) return;
        view.status.textContent = data.items.length ? '' : data.nextCursor ? 'No challenges on this page.' : 'No pending private challenges.';
        let focus;
        for (const [role, groupLabel] of [['recipient', 'Received'], ['sender', 'Sent']]) {
          const items = data.items.filter(item => item.role === role);
          if (!items.length) continue;
          const rows = node('ul', undefined, 'pod-private-challenge-list');
          for (const item of items) {
            const row = node('li', undefined, 'pod-group-entry');
            const trigger = button(item.title, () => openThread(item.id, 'Back to ' + label,
              () => showPending(cursor, previous, item.id, crossMode), crossMode ? crossThread(item.sourcePodId, context) : api));
            row.append(trigger, node('p', crossMode ? date(item.startsAt) : name(item.memberId) + ' · ' + date(item.startsAt), 'pod-group-text'));
            rows.append(row);
            if (item.id === focusId) focus = trigger;
          }
          list.append(node('h4', groupLabel), rows);
        }
        if (previous.length) pagination.append(button('Previous challenges', () => showPending(previous.at(-1), previous.slice(0, -1), undefined, crossMode)));
        if (data.nextCursor) pagination.append(button('More challenges', () => showPending(data.nextCursor, [...previous, cursor], undefined, crossMode)));
        focus?.focus({ preventScroll: true });
      } catch (error) {
        if (!current(view)) return;
        view.status.textContent = errorText(error);
        pagination.append(button('Check private challenges again', () => showPending(cursor, previous, undefined, crossMode)));
      }
    })();
  }

  function start(meetup, trigger) {
    if (!showPanel(trigger)) return;
    const view = show('Start a challenge', 'Back to Discussions', returnToDiscussions);
    const form = node('form', undefined, 'pod-private-challenge-form');
    const player = picker(form);
    const send = button('Send challenge', undefined, 'submit');
    form.append(send);
    view.content.append(node('h4', meetup.content.title), node('p', 'A challenge does not reserve a seat.', 'pod-group-text'), form);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!members.some(member => member.id === player.value)) return;
      const input = { planId: meetup.id, planRevision: meetup.revision, memberId: player.value, requestId: createId() };
      void write(view, { progress: 'Sending challenge…', send: () => api.create(input),
        complete: receipt => openThread(receipt.id, 'Back to Discussions', returnToDiscussions) });
    });
  }

  function openThread(id, backLabel, onBack, transport = api) {
    const view = show('Private challenge', backLabel, onBack);
    const draftKey = transport.draftKey?.(id) ?? id;
    const alive = () => current(view) && !view.closedThread;
    const replies = node('ol', undefined, 'pod-private-challenge-list');
    const liveStatus = status(), rows = new Map();
    let stream, reading = false, refreshQueued = false, manualQueued = false, updateComposer;
    view.stopLive = () => { stream?.close(); stream = undefined; };
    view.status.textContent = 'Opening private challenge…';

    function add(reply) {
      if (rows.has(reply.id)) return rows.get(reply.id);
      const row = node('li', undefined, 'pod-group-entry');
      row.append(node('strong', reply.isMine ? 'You' : 'Other player'), node('p', reply.text, 'pod-group-text'));
      rows.set(reply.id, row);
      return row;
    }
    function replaceReplies(page) {
      const ordered = page.map(add), included = new Set(ordered);
      // A local send may finish while a fetch was already reading an older
      // snapshot. Preserve its acknowledged row until the next exact fetch.
      const extra = [...rows.values()].filter(row => !included.has(row));
      if (ordered.length + extra.length === replies.children.length
        && [...ordered, ...extra].every((row, index) => row === replies.children[index])) return;
      replies.replaceChildren(...ordered, ...extra);
    }
    function liveUnavailable() {
      stream = undefined;
      if (alive()) liveStatus.textContent = 'Live replies paused. Refresh the thread to check for replies.';
    }
    function startLive() {
      if (!alive() || stream || typeof transport.subscribe !== 'function') return;
      try {
        stream = transport.subscribe(id, {
          onReady() { if (alive()) { liveStatus.textContent = ''; void refresh(); } },
          onRefresh() { void refresh(); },
          onClosed: closeUnavailable,
          onUnavailable: liveUnavailable,
        });
      } catch { liveUnavailable(); }
    }
    async function refresh(manual = false) {
      if (!alive()) return;
      if (reading) { refreshQueued = true; manualQueued ||= manual; return; }
      reading = true;
      if (manual) liveStatus.textContent = 'Checking for replies…';
      try {
        const { data } = await transport.open(id);
        if (!alive()) return;
        replaceReplies(data.replies);
        updateComposer();
        if (manual) {
          liveStatus.textContent = 'Challenge refreshed.';
          startLive();
        }
      } catch (error) {
        if (!alive()) return;
        if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') closeUnavailable();
        else liveStatus.textContent = 'Could not refresh this challenge. Try Refresh thread again.';
      } finally {
        reading = false;
        if (refreshQueued && alive()) {
          const retryManual = manualQueued;
          refreshQueued = manualQueued = false;
          void refresh(retryManual);
        }
      }
    }

    function render(data) {
      const meetup = data.plan.content;
      const form = node('form', undefined, 'pod-private-challenge-form');
      const label = node('label', 'Reply');
      const message = node('textarea'); message.required = true; message.maxLength = 8192; message.name = 'reply'; message.rows = 3;
      message.value = replyDrafts.get(draftKey) ?? '';
      const send = button('Send reply', undefined, 'submit'), limit = status();
      let composing = false, finishing = false, full = false;
      limit.tabIndex = -1;
      const discard = button('Discard reply draft', () => {
        if (!alive() || !full || composing || busy || uncertain) return;
        message.value = ''; replyDrafts.delete(draftKey); updateComposer(true);
      });
      discard.hidden = limit.hidden = true;
      updateComposer = (submitted = false) => {
        if (!full && rows.size < 40) return;
        full = true;
        const focused = doc.activeElement;
        send.remove();
        if (limit.hidden) {
          limit.hidden = false;
          limit.textContent = 'This challenge has reached its 40-reply limit. Existing replies remain available.';
        }
        if (composing || finishing) return;
        message.readOnly = true;
        form.hidden = discard.hidden = !message.value;
        if (focused === send || form.hidden && form.contains(focused)
          || submitted && (focused === view.retry || focused === doc.body)) limit.focus({ preventScroll: true });
      };
      message.addEventListener('compositionstart', () => { composing = true; });
      message.addEventListener('compositionend', () => {
        composing = false;
        if (!full) return;
        // Some keyboards deliver the last input after compositionend.
        finishing = true;
        setTimeout(() => {
          if (!alive()) return;
          finishing = false; rememberDraft(); updateComposer();
        }, 0);
      });
      function rememberDraft() {
        if (!alive()) return;
        replyDrafts.delete(draftKey);
        if (message.value) replyDrafts.set(draftKey, message.value);
        if (replyDrafts.size > 8) replyDrafts.delete(replyDrafts.keys().next().value);
      }
      message.addEventListener('input', () => { rememberDraft(); if (alive() && full) updateComposer(); });
      label.append(message);
      form.append(label, send, discard);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (!alive() || full || composing || !message.value.trim()) return;
        if (new TextEncoder().encode(message.value).length > 8192) { view.status.textContent = 'Reply is too long.'; return; }
        const input = { requestId: createId(), text: message.value };
        void write(view, { transport, progress: 'Sending reply…', send: () => transport.reply(id, input), complete: result => {
          message.value = ''; replyDrafts.delete(draftKey);
          const row = add(result.reply);
          if (row.parentNode !== replies) replies.append(row);
          updateComposer(true);
          view.status.textContent = 'Reply sent.';
          if (!full) message.focus();
        }, failed: error => {
          if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') closeUnavailable();
          else if (error?.code === 'GROUP_CONTENT_LIMIT') {
            full = true; view.status.textContent = ''; updateComposer(true); void refresh();
          }
        } });
      });
      const actions = node('div', undefined, 'pod-group-actions');
      actions.append(button('Refresh thread', () => { if (!busy && !uncertain) void refresh(true); }));
      if (data.role === 'recipient') actions.append(button('Decline challenge', () => {
        const requestId = createId();
        void write(view, { transport, progress: 'Declining challenge…', send: () => transport.decline(id, { requestId }),
          complete: () => { replyDrafts.delete(draftKey); onBack(); }, completeAfterClose: onBack,
          failed: error => { if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') closeUnavailable(); } });
      }));
      replaceReplies(data.replies);
      updateComposer();
      view.content.append(...(transport.represented ? [representedPreview(data.representation)] : []), node('h4', meetup.title), node('p', transport === api ? date(meetup.startsAt) : meetupDate(meetup), 'pod-group-text'), replies, limit, form, actions, liveStatus);
      startLive();
    }

    void (async () => {
      try {
        const { data } = await transport.open(id);
        if (!alive()) return;
        view.status.textContent = '';
        render(data);
      } catch (error) {
        if (!alive()) return;
        view.status.textContent = errorText(error);
        if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') closeUnavailable();
        else view.content.append(button('Try opening again', () => openThread(id, backLabel, onBack, transport)));
      }
    })();

    function closeUnavailable() {
      if (!alive()) return;
      view.closedThread = true;
      view.stopLive();
      if (uncertain?.view === view) uncertain = undefined;
      if (busy?.view === view) busy = false;
      transport.discardClosed?.(id);
      view.retry.hidden = true;
      replyDrafts.delete(draftKey);
      const lostFocus = view.content.contains(doc.activeElement);
      rows.clear(); replies.replaceChildren(); view.content.replaceChildren();
      view.status.textContent = 'This challenge is unavailable.';
      if (lostFocus) view.heading.focus({ preventScroll: true });
    }
  }

  return {
    pending(trigger) { if (showPanel(trigger)) showPending(); }, start, back: backFromView, active: () => open,
    podChallenges(trigger) { if (playerToPod && showPanel(trigger)) showPending(null, [], undefined, true); }, requestFromMeetup,
    representedChallenges(trigger) { if (podToPod && showPanel(trigger)) showPending(null, [], undefined, 'pod-to-pod'); },
    requestAsPod(meetup, trigger) { if (podToPod) requestFromMeetup(meetup, trigger, podToPod); },
    openFromUpdate(id, onBack, trigger) { if (showPanel(trigger)) openThread(id, 'Back to Updates', onBack); },
    hasDrafts: () => [...replyDrafts.values()].some(value => value.length > 0),
    focusDraft: () => panel.querySelector('textarea')?.focus(),
    close() {
      screen?.stopLive?.();
      closed = true; open = false; epoch++; screen = origin = uncertain = undefined;
      replyDrafts.clear(); panel.replaceChildren(); panel.remove();
    },
  };
}
