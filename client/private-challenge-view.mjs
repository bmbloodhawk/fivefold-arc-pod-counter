let fieldSequence = 0;

export function mountPrivateChallengeView({ root, handle, source, isForeground = () => true, onBack, onUnavailable,
  showBack = true, createId = () => crypto.randomUUID() } = {}) {
  const doc = root.ownerDocument, panel = doc.createElement('section');
  panel.className = 'pod-group-view pod-private-challenges'; root.append(panel);
  let closed = false, screen, generation = 0, busy = false, uncertain, capability;
  let requestDraft = '', approvalDraft = '';
  const drafts = new Map(), permissions = new Map();
  const current = view => !closed && handle.isCurrent() && isForeground() && (!view || screen === view && view.generation === generation);
  function node(tag, text, className) {
    const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; if (className) el.className = className; return el;
  }
  function button(text, action) {
    const el = node('button', text); el.type = 'button'; el.addEventListener('click', action); return el;
  }
  function field(form, title, { multiline = false, code = false, value = '', maxLength, required = true } = {}) {
    const id = 'private-challenge-field-' + ++fieldSequence, label = node('label', title), input = node(multiline ? 'textarea' : 'input');
    label.htmlFor = id; input.id = id; input.name = id; input.value = value; input.required = required;
    if (maxLength) input.maxLength = maxLength;
    if (code) { input.autocapitalize = 'none'; input.autocomplete = 'off'; input.spellcheck = false; input.setAttribute('autocorrect', 'off'); }
    const group = node('div', undefined, 'select-field'); group.append(label, input); form.append(group); return input;
  }
  function form(view, title, submitLabel, action) {
    const form = node('form'); form.method = 'post'; form.setAttribute('aria-label', title);
    const submit = node('button', submitLabel); submit.type = 'submit';
    let composing = false;
    form.addEventListener('compositionstart', () => { composing = true; });
    form.addEventListener('compositionend', () => { composing = false; });
    form.addEventListener('submit', event => { event.preventDefault(); if (!composing && current(view) && !busy && !uncertain) action(); });
    view.content.append(form); return { form, submit };
  }
  function preview(parent, value, privateLabel) {
    parent.append(node('strong', value.source.name), node('h4', value.meetup.title),
      node('p', new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: value.meetup.timeZone }).format(value.meetup.startsAt) + ' · ' + value.meetup.timeZone));
    if (privateLabel) parent.append(node('p', 'Name shown to this Pod: ' + privateLabel));
  }
  function show(title, backTo) {
    screen?.release?.();
    const view = { generation: ++generation, backTo, title, status: node('p', '', 'pod-group-text'), content: node('div') };
    view.status.setAttribute('role', 'status');
    const heading = node('h3', title); heading.tabIndex = -1;
    view.retry = button('Retry same request', () => { if (uncertain?.view === view) void run(view, uncertain.job, true); }); view.retry.hidden = true;
    screen = view; panel.replaceChildren(...(showBack ? [button('Back', back)] : []), heading, view.status, view.retry, view.content);
    heading.focus({ preventScroll: true }); panel.scrollIntoView?.({ block: 'start' }); return view;
  }
  function controls(view) {
    const locked = busy || !!uncertain;
    for (const el of view.content.querySelectorAll('button,input,textarea')) {
      if (el.tagName === 'BUTTON') el.disabled = busy || locked && !el.dataset.privateReduction && !el.dataset.privateRecovery;
      else if (!el.dataset.privateCode) el.readOnly = locked;
    }
    view.retry.disabled = busy;
  }
  function unavailable(reason = 'PRIVATE_CHALLENGE_UNAVAILABLE') { close(); onUnavailable?.(reason); }
  async function run(view, job, retrying = false, reducing = false) {
    if (!current(view) || busy || uncertain && !retrying && !reducing) return;
    busy = true; controls(view); view.status.textContent = retrying ? 'Checking the same request…' : 'Checking…';
    try {
      const result = await (retrying ? handle.retry() : job.send());
      if (!current(view)) return;
      uncertain = undefined; view.retry.hidden = true; busy = false; controls(view); view.status.textContent = '';
      job.complete(result.data);
    } catch (error) {
      if (closed) return;
      if (!handle.isCurrent() || ['PRIVATE_CHALLENGE_AUTH', 'PRIVATE_CHALLENGE_STALE'].includes(error?.code)) {
        unavailable(error?.code === 'PRIVATE_CHALLENGE_AUTH' ? error.code : 'PRIVATE_CHALLENGE_STALE'); return;
      }
      if (!current(view)) return;
      if (error?.code === 'PRIVATE_CHALLENGE_NOT_FOUND' || error?.observedUnavailable === true) view.onDenied?.();
      if (error?.code === 'PRIVATE_CHALLENGE_FULL') view.onFull?.();
      view.onFailure?.();
      if (error?.code === 'PRIVATE_CHALLENGE_UNKNOWN') {
        uncertain = { view, job }; view.retry.hidden = false;
        view.status.textContent = 'The change may have worked. Retry the same request to check.';
      } else {
        if (!handle.hasUncertain()) { uncertain = undefined; view.retry.hidden = true; }
        view.status.textContent = error?.code === 'PRIVATE_CHALLENGE_FULL' ? 'This challenge has reached its 40-reply limit.'
          : error?.code === 'PRIVATE_CHALLENGE_NOT_FOUND' ? 'This private challenge is unavailable.'
          : error?.code === 'PRIVATE_CHALLENGE_CONFLICT' ? 'The details changed. Go Back and review them again.' : 'Could not complete the request. Try again.';
      }
    } finally { busy = false; if (current(view)) controls(view); }
  }
  function back() {
    if (!current()) return false;
    if (busy || uncertain) { screen.status.textContent = 'Finish or retry the current request first.'; if (uncertain) screen.retry.focus(); return true; }
    screen.backTo?.(); return true;
  }
  function code(parent, title, value, help) {
    parent.append(node('p', help));
    const holder = node('div'), input = field(holder, title, { multiline: true, code: true, value, required: false });
    input.readOnly = true; input.rows = 4; input.dataset.privateCode = 'yes'; parent.append(holder);
    parent.append(button('Select code', () => { input.focus(); input.setSelectionRange?.(0, input.value.length); }));
  }
  function rememberPermission(reference, name) {
    const key = reference.sourcePodId + ':' + reference.contactId;
    if (!permissions.has(key) && permissions.size >= 20) return;
    permissions.set(key, { reference: { ...reference }, name });
  }
  function reduction(parent, view, reference, name) {
    const stop = button('Stop allowing ' + name, () => {
      const job = { send: async () => {
        const prepared = await handle.prepareDisable(reference);
        if (!current(view)) throw new Error('Closed view');
        return handle.commitDisable({ preparedAction: prepared.data.preparedAction });
      }, complete: () => { permissions.delete(reference.sourcePodId + ':' + reference.contactId); showHome(); } };
      void run(view, job, false, true);
    });
    stop.dataset.privateReduction = 'yes'; parent.append(stop); return stop;
  }
  function showHome() {
    const view = show('Private challenges', () => {
      if ([...drafts.values()].some(Boolean)) { view.status.textContent = 'A reply draft is still here. Open its challenge or use Discard reply drafts and leave.'; return; }
      onBack?.();
    });
    if ([...drafts.values()].some(Boolean)) view.content.append(button('Discard reply drafts and leave', () => { drafts.clear(); onBack?.(); }));
    if (capability.newInvitesEnabled) {
      const entry = form(view, 'Review a private challenge request', 'Review request', () => {
        requestDraft = input.value.trim();
        void run(view, { send: () => handle.reviewRequest({ requestCode: requestDraft }), complete: data => showPermission(requestDraft, data.preview) });
      });
      const input = field(entry.form, 'Request code', { code: true, value: requestDraft, maxLength: 160 });
      input.addEventListener('input', () => { requestDraft = input.value; }); entry.form.append(entry.submit);
    } else view.content.append(node('p', 'New private challenges are paused. Existing challenges and permission controls remain available.'));
    const pending = node('div'), paging = node('div'); view.content.append(pending, paging);
    const items = new Map(), cursors = new Set(); let next = null;
    function render() {
      pending.replaceChildren();
      for (const item of items.values()) {
        const article = node('article'); preview(article, item.preview, item.privateLabel);
        const open = button('Open challenge', () => void run(view, { send: () => handle.openThread({ sourcePodId: item.sourcePodId, id: item.id }), complete: showThread }));
        open.setAttribute('aria-label', 'Open challenge: ' + item.preview.meetup.title); article.append(open); pending.append(article);
      }
      if (!items.size) pending.append(node('p', 'No open private challenges on this page.'));
      paging.replaceChildren(button('Refresh challenges', () => load(true)));
      if (next && items.size < 64) paging.append(button('More challenges', () => load(false)));
    }
    function load(reset) {
      const cursor = reset ? null : next;
      if (!reset && (!cursor || cursors.has(cursor) || items.size >= 64)) return;
      void run(view, { send: () => handle.pending({ limit: Math.min(8, 64 - (reset ? 0 : items.size)), cursor }), complete: data => {
        if (reset) { items.clear(); cursors.clear(); }
        if (cursor) cursors.add(cursor);
        for (const item of data.items) items.set(item.sourcePodId + ':' + item.id, item);
        next = data.nextCursor; render();
      } });
    }
    for (const { reference, name } of permissions.values()) reduction(view.content, view, reference, name);
    render(); load(true);
  }
  function showPermission(requestCode, safePreview) {
    const view = show('Allow this Pod to invite you to a game?', showHome); preview(view.content, safePreview);
    view.content.append(node('p', 'Allow this Pod to send private challenges to your account using the name you choose. This does not join the Pod, reserve a seat or share your saved profile. Notifications stay unchanged.'));
    const entry = form(view, 'Choose your private name', 'Review permission', () => {
      const privateLabel = input.value.normalize('NFC').trim().replace(/\s+/gu, ' ');
      void run(view, { send: () => handle.prepareApproval({ requestCode, privateLabel, enabled: true }), complete: data => {
        const confirm = show('Allow this Pod to invite you to a game?', () => showPermission(requestCode, safePreview));
        preview(confirm.content, data.preview, privateLabel);
        confirm.content.append(node('p', 'This does not join the Pod, reserve a seat or send a challenge.'));
        confirm.content.append(button('Allow this Pod', () => void run(confirm, { send: () => handle.commitApproval({ preparedAction: data.preparedAction }), complete: result => {
          rememberPermission(result.ownReference, result.preview.source.name);
          const done = show('Permission saved', showHome); preview(done.content, result.preview, privateLabel);
          code(done.content, 'Approval code', result.approvalCode, 'Give this approval code to the Pod organizer. They must review it and tap Send before a challenge appears.');
          reduction(done.content, done, result.ownReference, result.preview.source.name);
        } })));
        const stop = reduction(confirm.content, confirm, data.ownReference, data.preview.source.name); stop.hidden = true;
        confirm.onFailure = () => { rememberPermission(data.ownReference, data.preview.source.name); stop.hidden = false; };
      } });
    });
    const input = field(entry.form, 'Name this Pod will see', { maxLength: 48 }); entry.form.append(entry.submit);
  }
  function showSource(context) {
    const view = show('Challenge a player as this Pod', () => {
      if ([...drafts.values()].some(Boolean)) { view.status.textContent = 'A reply draft is still here.';
        if (!view.discard) { view.discard = button('Discard reply drafts and leave', () => { drafts.clear(); onBack?.(); }); view.content.append(view.discard); } return; }
      onBack?.();
    });
    void run(view, { send: () => handle.preflight(context), complete: data => {
      preview(view.content, data.preview);
      if (!capability.newInvitesEnabled) { view.content.append(node('p', 'New private challenges are paused.')); return; }
      view.content.append(button('Prepare request code', () => void run(view, { send: () => handle.prepareRequest(context), complete: prepared => {
        const confirm = show('Review request', () => showSource(context)); preview(confirm.content, prepared.preview);
        confirm.content.append(button('Create request code', () => void run(confirm, { send: () => handle.commitRequest({ preparedAction: prepared.preparedAction }), complete: result => {
          const done = show('Request code', () => showSource(context)); preview(done.content, result.preview);
          code(done.content, 'Request code', result.requestCode, 'Give this request code to the player you want to challenge. They can review it and choose whether to allow this Pod.');
        } })));
      } })));
      const entry = form(view, 'Review a player approval', 'Review approval', () => {
        approvalDraft = input.value.trim(); const approvalCode = approvalDraft;
        void run(view, { send: async () => {
          const reviewed = await handle.reviewApproval({ ...context, approvalCode });
          if (!current(view)) throw new Error('Closed view');
          const prepared = await handle.prepareSend({ ...context, approvalCode, requestId: createId() });
          if (JSON.stringify(reviewed.data.preview) !== JSON.stringify(prepared.data.preview) || reviewed.data.privateLabel !== prepared.data.privateLabel) throw new Error('Changed preview');
          return prepared;
        }, complete: prepared => {
          const confirm = show('Review private challenge', () => showSource(context)); preview(confirm.content, prepared.preview, prepared.privateLabel);
          confirm.content.append(node('p', 'Send this challenge using the Pod shown above. This does not reserve a seat.'));
          confirm.content.append(button('Send challenge', () => void run(confirm, { send: () => handle.commitSend({ preparedAction: prepared.preparedAction }), complete: result => {
            if (result.sourcePodId !== context.sourcePodId) { confirm.status.textContent = 'Could not confirm this challenge.'; return; }
            const done = show('Challenge sent', () => showSource(context));
            done.content.append(button('Open challenge', () => void run(done, { send: () => handle.openThread(result), complete: showThread })));
          } })));
        } });
      });
      const input = field(entry.form, 'Approval code', { code: true, value: approvalDraft, maxLength: 160 });
      input.addEventListener('input', () => { approvalDraft = input.value; }); entry.form.append(entry.submit);
    } });
  }
  function showThread(data) {
    const pointer = { sourcePodId: data.sourcePodId, id: data.id }, key = pointer.sourcePodId + ':' + pointer.id;
    const view = show('Private challenge', source ? () => showSource(source) : showHome); preview(view.content, data.preview, data.privateLabel);
    view.onDenied = () => {
      if (view.denied) return; view.denied = true;
      // Revoke the cached audience as well as the DOM. A later own-write ACK
      // cannot restore peer text; only a new authorized open may do that.
      data = { replies: [] }; view.content.replaceChildren(node('p', 'This private challenge is unavailable.'));
      const own = drafts.get(key);
      if (own) {
        const holder = node('div'), saved = field(holder, 'Your unsent draft', { multiline: true, value: own, required: false });
        saved.readOnly = true; saved.dataset.privateCode = 'yes'; view.content.append(holder);
      }
      view.content.append(node('p', 'Leaving clears only this device’s draft and retry state. An earlier change may already have worked.'));
      const leave = button('Discard draft and leave', () => { drafts.delete(key); close(); onBack?.(); });
      leave.dataset.privateRecovery = 'yes'; view.content.append(leave);
    };
    const replies = node('div'); view.content.append(replies);
    function drawReplies(rows) {
      replies.replaceChildren();
      for (const reply of rows) {
        const article = node('article'); article.append(node('strong', reply.isMine ? 'You' : data.role === 'recipient' ? data.preview.source.name : data.privateLabel), node('p', reply.text, 'pod-group-text')); replies.append(article);
      }
      if (!rows.length) replies.append(node('p', 'No replies yet.'));
    }
    drawReplies(data.replies);
    const actions = node('div', undefined, 'pod-group-actions'); view.content.insertBefore(actions, replies);
    actions.append(button('Refresh replies', () => void run(view, { send: () => handle.openThread(pointer), complete: fresh => { data = fresh; drawReplies(fresh.replies); if (data.replies.length >= 40) view.onFull(); } })));
    if (data.role === 'recipient') actions.append(button('Decline challenge', () => void run(view, { send: () => handle.decline({ ...pointer, requestId: createId() }), complete: () => { drafts.delete(key); showHome(); } })));
    view.onFull = () => {
      if (view.denied) return;
      view.release?.(); view.release = undefined; view.replyForm?.remove();
      if (view.fullPanel) return;
      const full = node('div'); full.append(node('p', 'This challenge has reached its 40-reply limit. Existing replies remain available.'));
      const own = drafts.get(key);
      if (own) {
        const holder = node('div'), saved = field(holder, 'Your unsent draft', { multiline: true, value: own, required: false });
        saved.readOnly = true; saved.dataset.privateCode = 'yes'; full.append(holder);
        const discard = button('Discard reply draft', () => { drafts.delete(key); holder.remove(); discard.remove(); }); full.append(discard);
      }
      view.fullPanel = full; view.content.insertBefore(full, actions);
      full.tabIndex = -1; full.focus({ preventScroll: true }); full.scrollIntoView?.({ block: 'start', inline: 'nearest' });
    };
    if (data.replies.length >= 40) { view.onFull(); return; }
    if (!capability.newInvitesEnabled) { view.content.append(node('p', 'New replies are paused.')); return; }
    const entry = form(view, 'Reply privately', 'Post reply', () => {
      const text = input.value; if (!text.trim()) return;
      const body = { ...pointer, requestId: createId(), text };
      void run(view, { send: () => handle.reply(body), complete: result => {
        if (view.denied) { drafts.delete(key); view.status.textContent = 'Your reply was confirmed. Reopen the challenge to check access.'; return; }
        if (!data.replies.some(row => row.id === result.reply.id)) data.replies.push(result.reply);
        input.value = ''; drafts.delete(key); drawReplies(data.replies);
        if (data.replies.length >= 40) view.onFull(); else input.focus({ preventScroll: true });
      } });
    });
    const input = field(entry.form, 'Reply', { multiline: true, value: drafts.get(key) ?? '', maxLength: 8192 }); input.rows = 4;
    view.replyForm = entry.form;
    input.addEventListener('input', () => { drafts.set(key, input.value); }); entry.form.append(entry.submit);
    const win = doc.defaultView, viewport = win?.visualViewport, scroller = root.closest?.('.competition-content') ?? root;
    const keepActionsVisible = () => {
      if (!current(view) || doc.activeElement !== input) return;
      const viewportBottom = viewport ? viewport.offsetTop + viewport.height : win?.innerHeight;
      if (!Number.isFinite(viewportBottom)) return;
      const clipBottom = scroller.getBoundingClientRect?.().bottom;
      const bottom = Math.min(viewportBottom, Number.isFinite(clipBottom) ? clipBottom : viewportBottom);
      const overflow = entry.submit.getBoundingClientRect().bottom - bottom + 16;
      if (overflow > 0) scroller.scrollTop += overflow;
    };
    const scheduleAnchor = () => { if (win?.requestAnimationFrame) win.requestAnimationFrame(keepActionsVisible); else keepActionsVisible(); };
    input.addEventListener('focus', scheduleAnchor); viewport?.addEventListener('resize', scheduleAnchor);
    view.release = () => { input.removeEventListener('focus', scheduleAnchor); viewport?.removeEventListener('resize', scheduleAnchor); };
  }
  function close() {
    if (closed) return; closed = true; screen?.release?.(); generation++; drafts.clear(); permissions.clear(); requestDraft = approvalDraft = '';
    uncertain = undefined; screen = undefined; handle.close(); panel.remove();
  }
  const ready = (async () => {
    try { capability = await handle.opened; if (!current()) return;
      if (!capability) { unavailable('PRIVATE_CHALLENGE_NOT_FOUND'); return; }
      if (source) showSource(Object.freeze({ ...source })); else showHome();
    } catch (error) { if (!closed) unavailable(error?.code); }
  })();
  return { ready, close, back, hasDrafts: () => [...drafts.values()].some(Boolean),
    focusDraft() { panel.querySelector('textarea:not([readonly])')?.focus(); } };
}
