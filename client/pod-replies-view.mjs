let nextId = 0;
const replyOrder = (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// A retained card controller; the enclosing Discussions view owns the lease,
// mutation/retry, live subscription, scroll window and all teardown.
export function createPodReplies({ row, handle, node, button, live, canRead, canMutate, run, createId, changed, select, initialSelection, report } = {}) {
  let closed = false, expanded = false, reading = false, selected = false, missed = false, generation = 0, parent = row, entries = [], trail = [null], nextCursor = null, edit = null;
  const doc = node('div').ownerDocument, forms = new Set(), rowButtons = new Set(), cards = new Map(), incoming = new Map();
  const panel = node('section', undefined, 'pod-replies'), notice = node('p'), list = node('ol', undefined, 'pod-feed-list'), editor = node('div');
  panel.id = 'pod-replies-' + ++nextId; panel.hidden = true; panel.setAttribute('aria-label', 'Replies'); notice.setAttribute('role', 'status');
  const here = () => !closed && live();
  function control(label, action) { const el = button(label, () => { if (here() && !el.disabled && el.getAttribute('aria-disabled') !== 'true') action(); }); return el; }
  const toggle = control('Replies', () => {
    if (reading || !canRead()) return;
    expanded = !expanded; panel.hidden = !expanded; toggle.setAttribute('aria-expanded', String(expanded));
    select(expanded ? owner : null); changed(); if (expanded) void load(trail);
  });
  toggle.setAttribute('aria-controls', panel.id); toggle.setAttribute('aria-expanded', 'false');
  // Replies are paged from oldest to newest, unlike the Discussions list.
  const older = control('Older replies', () => { if (trail.length > 1) void load(trail.slice(0, -1)); });
  const newer = control('Newer replies', () => { if (nextCursor) void load([...trail, nextCursor].slice(-20)); });
  const refresh = control('Refresh replies', () => { void load(trail); });
  const nav = node('div', undefined, 'pod-feed-actions'); nav.append(older, refresh, newer);
  function disabled(el, value) { el.disabled = value && doc.activeElement !== el; if (value) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled'); }
  function controls(blocked = false) {
    if (closed) return;
    const busy = blocked || reading;
    for (const el of [toggle, refresh, ...rowButtons]) disabled(el, busy);
    disabled(older, busy || trail.length === 1); disabled(newer, busy || !nextCursor);
    if (!reading) {
      const focused = doc.activeElement;
      older.hidden = trail.length === 1; newer.hidden = !nextCursor;
      if ((focused === older || focused === newer) && focused.hidden) refresh.focus({ preventScroll: true });
    }
    for (const model of forms) {
      const removedParent = !model.row && parent.removed === true;
      disabled(model.submit, busy || removedParent);
      model.input.readOnly = removedParent;
      model.input.disabled = removedParent && doc.activeElement !== model.input;
    }
  }
  function clearEdit() { if (edit) { edit.input.value = ''; forms.delete(edit); } edit = null; editor.replaceChildren(); }
  function form(saved) {
    const el = node('form', undefined, 'pod-feed-form'), label = node('label', saved ? 'Edit reply' : 'Reply'), input = node('textarea');
    input.id = 'pod-reply-text-' + ++nextId; input.name = 'text'; input.rows = 2; input.required = true; input.maxLength = 8192; input.value = saved?.content.text ?? '';
    label.htmlFor = input.id; label.setAttribute('for', input.id);
    const submit = node('button', saved ? 'Save reply' : 'Post reply', 'primary-action'); submit.type = 'submit';
    el.setAttribute('aria-label', saved ? 'Edit reply' : 'Write a reply'); el.append(label, input, submit);
    const model = { form: el, input, submit, row: saved, version: 0, composing: false }; forms.add(model);
    input.addEventListener('input', () => { model.version++; input.removeAttribute('aria-invalid'); });
    el.addEventListener('compositionstart', () => { model.version++; model.composing = true; });
    el.addEventListener('compositionend', () => { model.version++; model.composing = false; });
    el.addEventListener('submit', event => {
      event.preventDefault(); if (!here() || reading || !canMutate() || model.composing || !model.row && parent.removed) return;
      const text = input.value; if (!text.trim()) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      const version = model.version, content = { text }, requestId = createId();
      run({ operation: 'reply', reply: owner, send: () => model.row
        ? handle.editComment(parent.id, model.row.id, { requestId, expectedRevision: model.row.revision, content })
        : handle.createComment(parent.id, { createRequestId: requestId, content }), received: data => {
        receive(data.entry);
        if (!forms.has(model)) return;
        if (version !== model.version || model.composing || input.value !== text) { if (model.row) model.row = data.entry; return; }
        if (model.row) clearEdit(); else input.value = '';
      } });
    });
    if (saved) el.append(control('Discard reply edit', () => { if (canMutate()) clearEdit(); }));
    return model;
  }
  const composer = form();
  function keepPosition() {
    const scroller = panel.closest?.('.competition-content'), active = doc.activeElement, viewport = scroller?.getBoundingClientRect();
    // A reply or a reconnect notice can move the field above the keyboard.
    const field = viewport && active && (active === composer.input || active === edit?.input) && active.getBoundingClientRect();
    const anchor = field && field.bottom > viewport.top && field.top < viewport.bottom ? active
      : viewport && [...list.children].find(item => {
        const rect = item.getBoundingClientRect();
        return rect.bottom > viewport.top && rect.top < viewport.bottom;
      });
    const anchorTop = anchor?.getBoundingClientRect().top;
    return () => {
      if (scroller && anchor?.isConnected && anchorTop !== undefined) scroller.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
    };
  }
  function setNotice(text) {
    if (notice.textContent === text) return;
    const restore = keepPosition();
    notice.textContent = text;
    restore();
  }
  function draw() {
    const restore = keepPosition(), active = doc.activeElement;
    const activeAction = list.contains(active) ? active.getAttribute('aria-label') : null;
    const activeId = activeAction ? active.closest('article')?.dataset.replyId : null;
    rowButtons.clear();
    const nodes = entries.map(saved => {
      const cached = cards.get(saved.id);
      if (cached?.row === saved) { for (const el of cached.buttons) rowButtons.add(el); return cached.item; }
      const item = node('li'), article = node('article', undefined, 'pod-feed-comment'); article.dataset.replyId = saved.id;
      if (saved.id === initialSelection?.selectedReplyId) {
        article.dataset.selectedReply = 'true'; article.tabIndex = -1; article.setAttribute('aria-current', 'true'); article.append(node('p', 'Selected reply', 'pod-selected-reply-label'));
      }
      const meta = node('div', undefined, 'pod-feed-meta'), stamp = node('time', new Date(saved.createdAt).toLocaleString(undefined,
        { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })); stamp.dateTime = new Date(saved.createdAt).toISOString();
      meta.append(node('strong', saved.author.label), stamp); article.append(meta, node('p', saved.content.text, 'pod-feed-text'));
      const actions = node('div', undefined, 'pod-feed-actions');
      if (report) {
        const trigger = control('Report', () => { if (canMutate()) report(saved, trigger); });
        trigger.setAttribute('aria-label', 'Report reply by ' + saved.author.label);
        actions.append(trigger); rowButtons.add(trigger);
      }
      if (saved.isMine && saved.actions.edit) {
        const editButton = control('Edit reply', () => { if (!canMutate()) return; clearEdit(); edit = form(saved); editor.append(edit.form); edit.input.focus(); controls(); });
        editButton.setAttribute('aria-label', 'Edit reply by ' + saved.author.label); actions.append(editButton); rowButtons.add(editButton);
      }
      if (saved.actions.remove) {
        const remove = control('Remove reply', () => { if (!canMutate()) return;
          run({ operation: 'reply', reply: owner, send: () => handle.removeComment(parent.id, saved.id), received: () => {
            entries = entries.filter(value => value.id !== saved.id); if (edit?.row.id === saved.id) clearEdit(); draw();
          } });
        });
        remove.setAttribute('aria-label', 'Remove reply by ' + saved.author.label); actions.append(remove); rowButtons.add(remove);
      }
      article.append(actions); item.append(article); cards.set(saved.id, { row: saved, item, buttons: [...actions.children] }); return item;
    });
    if (!nodes.length) nodes.push(node('li', nextCursor ? 'Choose Newer replies to keep reading.' : 'No replies on this page.'));
    for (const item of [...list.children]) if (!nodes.includes(item)) item.remove();
    const focused = nodes.find(item => item.contains(doc.activeElement));
    for (let index = nodes.length - 1; index >= 0; index--) {
      const item = nodes[index], next = nodes[index + 1] ?? null;
      if (item !== focused && (item.parentNode !== list || list.children[[...list.children].indexOf(item) + 1] !== next)) {
        if (item.parentNode === list && typeof list.moveBefore === 'function') list.moveBefore(item, next); else list.insertBefore(item, next);
      }
    }
    for (const id of cards.keys()) if (!entries.some(saved => saved.id === id)) cards.delete(id);
    if (activeAction && !active.isConnected) cards.get(activeId)?.buttons.find(el => el.getAttribute('aria-label') === activeAction)?.focus({ preventScroll: true });
    restore();
    controls();
  }
  function replyNotice() {
    if (parent.removed) return 'This item was removed. Existing replies remain available.';
    if (!selected) return 'Live replies follow the last opened thread. Refresh replies to check this thread.';
    if (!missed) return '';
    return nextCursor ? 'Choose Newer replies to see later replies.' : 'More replies may be available. Refresh replies to check.';
  }
  function markMissed() {
    if (closed || !expanded) return;
    missed = true;
    setNotice(replyNotice());
  }
  function receive(saved) {
    if (!here() || saved.parentId !== parent.id || saved.kind !== 'comment') return;
    if (reading) {
      const current = incoming.get(saved.id); if (!current || current.revision < saved.revision) incoming.set(saved.id, saved);
      if (incoming.size > 20) { incoming.delete(incoming.keys().next().value); markMissed(); }
      return;
    }
    const current = entries.find(value => value.id === saved.id); if (current?.revision > saved.revision) return;
    if (current) entries = entries.map(value => value.id === saved.id ? saved : value);
    else {
      // Live events can be edits or delayed creates. Never splice a prior
      // page into this one, or jump past replies the reader has yet to see.
      if (trail.at(-1) || initialSelection) {
        if (!entries.length) { markMissed(); return; }
        if (replyOrder(saved, entries[0]) < 0) return;
      }
      if (nextCursor || entries.length >= 20) { markMissed(); return; }
      entries = [...entries, saved].sort(replyOrder);
    }
    draw();
  }
  async function load(position) {
    if (!here() || reading || !canRead()) return;
    const token = ++generation; reading = true; missed = false; changed(); controls(); setNotice('Loading replies…');
    try {
      const result = await handle.comments(parent.id, { limit: 5, cursor: position.at(-1) });
      if (!here() || token !== generation) return;
      entries = result.data.entries; trail = position; nextCursor = result.data.nextCursor;
      if (result.data.parentRemoved) { update({ id: parent.id, kind: parent.kind, removed: true }); changed({ parentRemoved: parent.id }); }
      draw(); setNotice(replyNotice());
    } catch (error) {
      if (!here() || token !== generation) return;
      if (error?.code === 'GROUP_CONTENT_UNAVAILABLE') { changed({ unavailable: parent.id }); return; }
      setNotice('Could not load replies. Choose Refresh replies to try again.');
    }
    finally { if (here() && token === generation) {
      reading = false; const queued = [...incoming.values()]; incoming.clear(); for (const saved of queued) receive(saved);
      controls(); changed();
    } }
  }
  // Recheck the parent and replace cached replies before restoring a detached
  // draft. An earlier in-flight page cannot restore pre-switch messages.
  async function recheck(current) {
    const token = ++generation;
    incoming.clear(); reading = false;
    const result = await handle.comments(parent.id, { limit: 5, cursor: trail.at(-1) });
    if (!current() || closed || token !== generation) return;
    entries = result.data.entries; nextCursor = result.data.nextCursor;
    if (result.data.parentRemoved) update({ id: parent.id, kind: parent.kind, removed: true });
    draw(); markMissed();
    return parent;
  }
  function update(value) {
    parent = value;
    if (parent.removed) setNotice(replyNotice());
    controls();
  }
  function close() {
    if (closed) return; closed = true; initialSelection = undefined; generation++; entries = [];
    for (const model of forms) model.input.value = ''; forms.clear(); rowButtons.clear(); cards.clear(); incoming.clear(); panel.replaceChildren(); panel.remove();
  }
  panel.append(nav, notice, list, editor, composer.form);
  const owner = { panel, toggle, close, controls, receive, markMissed, update, recheck, get parentId() { return parent.id; }, get reading() { return reading; },
    get hasDrafts() { return [...forms].some(model => model.composing || model.input.value); },
    focusDraft() { [...forms].find(model => model.composing || model.input.value)?.input.focus(); },
    revealSelection() { const article = cards.get(initialSelection?.selectedReplyId)?.item.querySelector('article'); article?.focus({ preventScroll: true }); article?.scrollIntoView({ block: 'nearest' }); },
    get expanded() { return expanded; }, get protected() { return expanded || [...forms].some(model => model.input.value || model.composing || model.form.contains(doc.activeElement)); },
    selected(value) { selected = value; if (expanded && !value) setNotice(replyNotice()); } };
  if (initialSelection) {
    entries = initialSelection.entries; nextCursor = initialSelection.nextCursor; expanded = true; selected = true;
    panel.hidden = false; toggle.setAttribute('aria-expanded', 'true'); draw(); select(owner);
  }
  return owner;
}
