const owners = new WeakMap();
let nextId = 0;
export function mountPodFeedView({ root, handle, onUnavailable, onAuthChange, isForeground = () => true,
  createId = () => globalThis.crypto.randomUUID() } = {}) {
  owners.get(root)?.close();
  const doc = root.ownerDocument, win = doc.defaultView;
  const opening = Promise.resolve(handle.opened);
  void opening.catch(() => {});
  let closed = false, ready = false, reading = null, action = null, uncertain = null, unsubscribe, observer, activeThread;
  let subscription, streamState, streamGeneration = 0, streamDisabled = false, noticeVersion = 0;
  const pageSize = 5;
  const forms = new Set(), controlsSet = new Set(), cards = new Map(), states = new Set();
  const node = (tag, text, css) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; if (css) el.className = css; return el; };
  const section = node('section', undefined, 'pod-feed-view'), status = node('p'), streamNotice = node('p'); status.setAttribute('role', 'status');
  const feed = scope('post');
  const owner = { close };
  owners.set(root, owner); root.append(section);
  function live() {
    if (closed) return false;
    try {
      if (owners.get(root) === owner && section.parentNode === root && root.isConnected !== false
        && !doc.hidden && doc.visibilityState !== 'hidden' && !root.closest?.('[hidden]') && isForeground() && handle.isCurrent() === true) return true;
    } catch { /* A failing host observation cannot retain a private view. */ }
    close(true); return false;
  }
  function close(notify = false) {
    if (closed) return; closed = true;
    for (const cleanup of [() => stopStream(), () => doc.removeEventListener('visibilitychange', visibility),
      () => win?.removeEventListener('pagehide', pagehide), () => observer?.disconnect(), () => unsubscribe?.(), () => handle.close()]) {
      try { cleanup(); } catch { /* Finish every private cleanup after one dependency fails. */ }
    }
    for (const form of forms) form.input.value = '';
    for (const state of states) { state.alive = false; state.entries = []; state.recent.clear(); state.incoming.clear(); state.removed.clear(); }
    forms.clear(); controlsSet.clear(); cards.clear(); states.clear(); action = uncertain = null;
    section.replaceChildren(); section.remove(); if (owners.get(root) === owner) owners.delete(root);
    if (notify) { try { onUnavailable?.(); } catch { /* The view is already cleared. */ } }
  }
  function stopStream() {
    streamGeneration++; streamState = null;
    const previous = subscription; subscription = null;
    try { previous?.close(); } catch { /* Continue private teardown. */ }
  }
  function missed() { noticeVersion++; streamNotice.textContent = 'Live updates may be missing. Refresh this page to check.'; }
  function receive(state, saved) {
    if (state.removed.has(saved.id) || saved.kind !== state.kind || state.kind === 'comment' && saved.parentId !== state.parentId) return;
    if (state.trail.length > 1 && !state.entries.some(row => row.id === saved.id) && !state.recent.has(saved.id)) { missed(); return; }
    reconcile(state, saved);
  }
  function flushIncoming(state) {
    for (const row of state.incoming.values()) receive(state, row);
    state.incoming.clear();
  }
  function selectStream(state) {
    if (!live() || !ready || streamDisabled || !state.alive || typeof handle.subscribe !== 'function' || streamState === state) return;
    stopStream(); streamState = state; const generation = streamGeneration;
    const current = () => live() && generation === streamGeneration && streamState === state && state.alive;
    try {
      const lease = handle.subscribe(state.kind === 'comment' ? { parentId: state.parentId } : {}, {
        onEntry(row) {
          if (!current()) return;
          // A selected comments subscription also carries new top-level posts.
          const target = row.kind === 'post' ? feed : state;
          if (target.removed.has(row.id) || row.kind !== target.kind || target.kind === 'comment' && row.parentId !== target.parentId) return;
          if (reading === target || !target.loaded) {
            target.incoming.set(row.id, row);
            if (target.incoming.size > 20) { target.incoming.delete(target.incoming.keys().next().value); missed(); }
          } else { receive(target, row); draw(target); controls(); }
        },
        onMissed() { if (current()) missed(); },
        onClosed() { if (current()) close(true); }
      });
      if (generation !== streamGeneration || !live()) { try { lease?.close(); } catch { /* Already retired. */ } }
      else subscription = lease;
    } catch { if (current()) missed(); }
  }
  function rememberRemoved(state, id) {
    state.removed.add(id); state.incoming.delete(id);
    if (state.removed.size > 20) {
      streamDisabled = true; stopStream(); state.incoming.clear();
      state.removed.delete(state.removed.values().next().value); missed();
    }
  }
  function visibility() { live(); }
  function pagehide() { close(true); }
  function discardControls(container) { for (const el of container.querySelectorAll('button')) controlsSet.delete(el); }
  function clearEditor(id) {
    for (const model of forms) if (model.row?.id === id) { model.input.value = ''; discardControls(model.form); model.form.remove(); forms.delete(model); }
  }
  function button(text, callback, guarded = true) {
    const el = node('button', text, 'secondary-action'); el.type = 'button';
    el.addEventListener('click', () => { if (live() && el.isConnected !== false && !el.disabled) callback(); });
    if (guarded) controlsSet.add(el); return el;
  }
  function scope(kind, parentId) {
    const state = { kind, parentId, alive: true, entries: [], recent: new Map(), incoming: new Map(), removed: new Set(), trail: [null], nextCursor: null, parentRemoved: false,
      expanded: kind === 'post', loaded: kind === 'post', pendingRead: null, list: node(kind === 'post' ? 'ul' : 'ol', undefined, 'pod-feed-list'), pending: node('div', undefined, 'pod-feed-pending'), editor: node('div', undefined, 'pod-feed-editor') };
    state.list.setAttribute('aria-label', kind === 'post' ? 'Pod feed' : 'Comments'); states.add(state); return state;
  }
  function visibleRows(state) {
    const ids = new Set(state.entries.map(row => row.id)), recent = [...state.recent.values()].filter(row => !ids.has(row.id));
    return state.kind === 'post' ? [...recent.reverse(), ...state.entries] : [...state.entries, ...recent];
  }
  function controls() {
    if (!live()) return; const busy = !ready || Boolean(reading || action || uncertain);
    for (const el of controlsSet) el.disabled = busy;
    for (const state of states) {
      if (state.older) { state.older.disabled = busy || !state.nextCursor; state.older.hidden = !state.nextCursor; }
      if (state.newer) { state.newer.disabled = busy || state.trail.length === 1; state.newer.hidden = state.trail.length === 1; }
    }
    for (const model of forms) {
      model.submit.disabled = busy || !model.row && model.state.kind === 'comment' && (!model.state.loaded || model.state.parentRemoved);
      model.input.disabled = !model.row && model.state.parentRemoved;
    }
    retry.hidden = !uncertain; retry.disabled = !ready || Boolean(reading || action);
  }
  function pager(state, refreshLabel) {
    const nav = node('div', undefined, 'pod-feed-actions pod-feed-pager');
    state.newer = button('Newer', () => load(state, state.trail.slice(0, -1)));
    state.older = button('Older', () => load(state, [...state.trail, state.nextCursor]));
    nav.append(state.newer, button(refreshLabel, () => load(state, state.trail)), state.older); return nav;
  }
  function makeForm(state, row) {
    const form = node('form', undefined, 'pod-feed-form'), label = node('label', row ? 'Edit text' : state.kind === 'post' ? 'Post' : 'Comment');
    const input = node('textarea'); input.name = 'text'; input.required = true; input.maxLength = 8192; input.rows = state.kind === 'post' ? 3 : 2;
    input.id = 'pod-feed-text-' + ++nextId; label.htmlFor = input.id; label.setAttribute('for', input.id); input.value = row?.content.text ?? '';
    const submit = node('button', row ? 'Save changes' : state.kind === 'post' ? 'Post' : 'Post comment', 'primary-action'); submit.type = 'submit';
    form.setAttribute('aria-label', row ? 'Edit ' + state.kind : state.kind === 'post' ? 'Share a post' : 'Write a comment'); form.append(label, input, submit);
    const model = { state, row, form, input, submit, composing: false, version: 0 }; forms.add(model);
    input.addEventListener('input', () => { model.version++; input.removeAttribute('aria-invalid'); });
    form.addEventListener('compositionstart', () => { model.composing = true; model.version++; });
    form.addEventListener('compositionend', () => { model.composing = false; model.version++; });
    form.addEventListener('submit', event => {
      event.preventDefault(); if (!live() || !ready || reading || action || uncertain || model.composing || !state.alive || !row && state.parentRemoved) return;
      const text = input.value; if (!text.trim()) { input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
      const content = { text }, requestId = createId(), version = model.version;
      const send = row ? () => state.kind === 'comment' ? handle.editComment(state.parentId, model.row.id, { requestId, expectedRevision: model.row.revision, content })
        : handle.edit(model.row.id, { requestId, expectedRevision: model.row.revision, content })
        : () => state.kind === 'comment' ? handle.createComment(state.parentId, { createRequestId: requestId, content }) : handle.create({ createRequestId: requestId, content });
      run({ state, operation: row ? 'edit' : 'create', text, send,
        follow: () => forms.has(model) && model.version === version && !model.composing && input.value === text && form.contains(doc.activeElement), done: saved => {
        if (!forms.has(model)) return;
        if (model.version !== version || model.composing || input.value !== text) { if (row) model.row = saved; return; }
        input.value = '';
        if (row) { forms.delete(model); discardControls(state.editor); state.editor.replaceChildren(); }
        else if (state.kind === 'post') { compose.hidden = true; share.setAttribute('aria-expanded', 'false'); }
      } });
    });
    if (row) form.append(button('Discard edit', () => { if (!reading && !action && !uncertain) { forms.delete(model); discardControls(state.editor); state.editor.replaceChildren(); } }));
    return model;
  }
  function actionButtons(state, row, container) {
    if (row.isMine && row.actions.edit) {
      const edit = button('Edit', () => {
        if (reading || action || uncertain || !state.alive) return;
        for (const model of forms) if (model.row && model.state === state) forms.delete(model);
        discardControls(state.editor); const model = makeForm(state, row); state.editor.replaceChildren(model.form); model.input.focus(); controls();
      }); edit.setAttribute('aria-label', 'Edit ' + row.kind + ' by ' + row.author.label); container.append(edit);
    }
    if (row.actions.remove) {
      const remove = button('Remove', () => run({ state, operation: 'remove', id: row.id,
        send: () => state.kind === 'comment' ? handle.removeComment(state.parentId, row.id) : handle.remove(row.id) }));
      remove.setAttribute('aria-label', 'Remove ' + row.kind + ' by ' + row.author.label); container.append(remove);
    }
  }
  function commentRow(state, row) {
    const li = node('li'), article = node('article', undefined, 'pod-feed-comment'); article.dataset.entryId = row.id;
    const actions = node('div', undefined, 'pod-feed-actions'), meta = node('div', undefined, 'pod-feed-meta'); meta.append(node('strong', row.author.label), timestamp(row));
    article.append(meta, node('p', row.content.text, 'pod-feed-text'));
    actionButtons(state, row, actions); article.append(actions); li.append(article); return li;
  }
  function timestamp(row) {
    const stamp = node('time', new Date(row.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
    stamp.dateTime = new Date(row.createdAt).toISOString(); return stamp;
  }
  function postCard(row) {
    let card = cards.get(row.id);
    if (!card) {
      const li = node('li'), article = node('article', undefined, 'pod-feed-card'), author = node('strong'), text = node('p', undefined, 'pod-feed-text'), actions = node('div', undefined, 'pod-feed-actions'), stamp = node('time');
      const meta = node('div', undefined, 'pod-feed-meta'); meta.append(author, stamp);
      article.dataset.entryId = row.id; const thread = scope('comment', row.id), panel = node('section', undefined, 'pod-feed-thread'); panel.hidden = true; panel.id = 'pod-feed-comments-' + ++nextId;
      const toggle = button('Comments', () => {
        thread.expanded = !thread.expanded; panel.hidden = !thread.expanded; toggle.setAttribute('aria-expanded', String(thread.expanded));
        activeThread = thread.expanded ? thread : activeThread === thread ? null : activeThread;
        selectStream(activeThread ?? feed);
        if (thread.expanded) void load(thread, thread.trail);
      }, false);
      toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-controls', panel.id);
      thread.form = makeForm(thread); panel.append(pager(thread, 'Refresh comments'), thread.list, thread.editor, thread.pending, thread.form.form);
      article.append(meta, text, actions, toggle, panel); li.append(article);
      card = { li, article, author, text, actions, thread, stamp }; cards.set(row.id, card);
    }
    card.row = row; card.author.textContent = row.removed ? 'Post removed' : row.author.label; card.text.textContent = row.removed ? '' : row.content.text;
    card.stamp.hidden = row.removed === true;
    if (row.removed) { card.stamp.textContent = ''; card.stamp.dateTime = ''; card.stamp.removeAttribute('datetime'); }
    else { const stamp = timestamp(row); card.stamp.textContent = stamp.textContent; card.stamp.dateTime = stamp.dateTime; }
    discardControls(card.actions); card.actions.replaceChildren(); if (!row.removed) actionButtons(feed, row, card.actions);
    if (row.removed) { clearEditor(row.id); card.thread.parentRemoved = true; card.thread.form.input.value = ''; }
    return card.li;
  }
  function draw(state) {
    if (!live() || !state.alive) return; const scroll = state.list.scrollTop;
    const visible = visibleRows(state);
    if (state.kind === 'comment') discardControls(state.list);
    const empty = state.kind === 'post' ? state.nextCursor || state.trail.length > 1 ? 'No posts on this page.' : 'No posts yet.' : 'No comments on this page.';
    const nodes = visible.length ? visible.map(row => state.kind === 'post' ? postCard(row) : commentRow(state, row)) : [node('li', empty)];
    // Keep retained cards connected: an ordinary refresh must not interrupt a
    // focused comment composer, its caret, or an active IME composition.
    for (const child of [...state.list.children]) if (!nodes.includes(child)) child.remove();
    for (let index = 0; index < nodes.length; index++) if (state.list.children[index] !== nodes[index]) state.list.insertBefore(nodes[index], state.list.children[index] ?? null);
    state.list.scrollTop = scroll;
    if (state.kind === 'post') {
      const shown = new Set(visible.map(row => row.id));
      for (const [id, card] of cards) if (!shown.has(id)) { discardControls(card.li); card.thread.alive = false; states.delete(card.thread); for (const model of forms) if (model.state === card.thread) { model.input.value = ''; forms.delete(model); } cards.delete(id); }
      if (activeThread && !activeThread.alive) { activeThread = null; selectStream(feed); }
    }
  }
  function pendingDisplay(job, sending) {
    if (!job.text) return;
    const article = node('article', undefined, 'pod-feed-provisional'); article.setAttribute('aria-label', 'Your unconfirmed ' + job.state.kind);
    article.append(node('strong', 'You'), node('p', job.text, 'pod-feed-text'), node('small', sending ? 'Sending' : 'Not confirmed'));
    job.state.pending.replaceChildren(article); return article;
  }
  function reconcile(state, saved) {
    const current = state.entries.find(row => row.id === saved.id) ?? state.recent.get(saved.id);
    if (state.removed.has(saved.id) && !saved.removed || current?.removed && !saved.removed || !saved.removed && current?.revision > saved.revision) return;
    const found = state.entries.findIndex(row => row.id === saved.id);
    if (found >= 0) { state.entries[found] = saved; state.recent.delete(saved.id); } else state.recent.set(saved.id, saved);
    while (state.recent.size > 20) {
      const oldest = [...state.recent.keys()].find(id => state !== feed || id !== activeThread?.parentId);
      state.recent.delete(oldest); missed();
    }
  }
  function queuedRead() {
    const state = [...states].find(value => value.pendingRead && value.alive && value.expanded);
    if (state && !reading && !action && !uncertain) { const position = state.pendingRead; state.pendingRead = null; void load(state, position); }
  }
  async function load(state, position) {
    if (!live() || !state.alive || !ready || action || uncertain) return;
    if (reading) { if (reading !== state) state.pendingRead = position; return; }
    reading = state; const observedNotice = noticeVersion; controls();
    try {
      const result = await (state.kind === 'post' ? handle.history({ limit: pageSize, cursor: position.at(-1) }) : handle.comments(state.parentId, { limit: pageSize, cursor: position.at(-1) }));
      if (!live() || !state.alive) return;
      state.entries = result.data.entries; state.nextCursor = result.data.nextCursor; state.trail = [...position]; state.loaded = true;
      const available = new Set(state.entries.filter(row => !row.removed).map(row => row.id));
      for (const model of [...forms]) if (model.state === state && model.row && !available.has(model.row.id)) clearEditor(model.row.id);
      // A new canonical page replaces every request-local receipt overlay,
      // including one erased before it was ever present in a returned page.
      state.recent.clear(); if (observedNotice === noticeVersion) streamNotice.textContent = ''; flushIncoming(state);
      if (state.kind === 'comment' && result.data.parentRemoved) {
        state.parentRemoved = true; state.form.input.value = ''; const card = cards.get(state.parentId);
        if (card) { card.row = { id: state.parentId, kind: 'post', removed: true }; feed.entries = feed.entries.map(row => row.id === state.parentId ? card.row : row); if (feed.recent.has(state.parentId)) feed.recent.set(state.parentId, card.row); draw(feed); }
      }
      draw(state); status.textContent = '';
    } catch { if (live()) status.textContent = 'Could not load this page. Refresh to try again.'; }
    finally { if (live() && reading === state) { reading = null; if (state.incoming.size) { flushIncoming(state); draw(state); } controls(); queuedRead(); } }
  }
  async function run(job, again = false) {
    if (!live() || !ready || reading || action || uncertain && (!again || job !== uncertain) || !job.state.alive) return;
    action = job; const provisional = pendingDisplay(job, true); status.textContent = job.operation === 'create' ? 'Posting…' : job.operation === 'remove' ? 'Removing…' : 'Saving…'; controls();
    if (!again && provisional && live()) {
      provisional.scrollIntoView({ block: 'nearest' });
      job.scrollRoot = root.closest?.('.competition-content') ?? root;
      job.scrollPosition = job.scrollRoot.scrollTop;
    }
    try {
      const result = await (again ? handle.retry() : job.send());
      if (!live() || action !== job || !job.state.alive) return;
      const follow = job.follow?.() && job.scrollRoot?.scrollTop === job.scrollPosition;
      uncertain = null; job.state.pending.replaceChildren();
      if (job.operation === 'remove') {
        rememberRemoved(job.state, result.data.id);
        clearEditor(result.data.id);
        if (job.state.kind === 'post') reconcile(feed, { id: result.data.id, kind: 'post', removed: true });
        else { job.state.entries = job.state.entries.filter(row => row.id !== result.data.id); job.state.recent.delete(result.data.id); }
      } else { reconcile(job.state, result.data.entry); job.done?.(result.data.entry); }
      draw(job.state); status.textContent = job.operation === 'remove' ? 'Removed.' : 'Saved.';
      if (follow && result.data.entry && live()) {
        const saved = job.state.kind === 'post' ? cards.get(result.data.entry.id)?.article : job.state.list.querySelector(`[data-entry-id="${result.data.entry.id}"]`);
        saved?.scrollIntoView({ block: 'nearest' });
      }
    } catch (error) {
      if (!live() || action !== job) return;
      if (error?.code === 'POD_GROUP_UNKNOWN' || again && (error?.code === 'POD_GROUP_UNAVAILABLE' || error?.code === 'GROUP_ROUTE_UNAVAILABLE' || error?.code?.startsWith('GROUP_HTTP_'))) {
        uncertain = job; pendingDisplay(job, false); status.textContent = 'Not confirmed. Retry the same request to check its result.';
      } else { uncertain = null; job.state.pending.replaceChildren(); status.textContent = 'Check the feed before trying that change again.'; }
    } finally { if (live() && action === job) { action = null; controls(); queuedRead(); } }
  }
  const share = button('Share something with your Pod', () => { compose.hidden = !compose.hidden; share.setAttribute('aria-expanded', String(!compose.hidden)); if (!compose.hidden) composer.input.focus(); }, false);
  const compose = node('div'); compose.hidden = true; compose.id = 'pod-feed-compose-' + ++nextId;
  share.setAttribute('aria-expanded', 'false'); share.setAttribute('aria-controls', compose.id);
  const composer = makeForm(feed); compose.append(composer.form);
  const retry = button('Retry same request', () => { if (uncertain) run(uncertain, true); }, false); retry.hidden = true;
  const heading = node('div', undefined, 'pod-feed-heading'); heading.append(node('h3', 'Feed'), pager(feed, 'Refresh feed'));
  section.append(heading, share, compose, feed.pending, status, streamNotice, retry, feed.list, feed.editor);
  try {
    doc.addEventListener('visibilitychange', visibility); win?.addEventListener('pagehide', pagehide);
    if (win?.MutationObserver) { observer = new win.MutationObserver(visibility); for (let el = root; el; el = el.parentElement) observer.observe(el, { childList: true, attributes: true, attributeFilter: ['hidden'] }); }
    const release = onAuthChange?.(visibility);
    if (closed) { try { release?.(); } catch { /* It retired synchronously during registration. */ } }
    else unsubscribe = release;
  } catch { close(true); }
  return { close, ready: (async () => {
    try { const page = await opening; if (!live()) return; feed.entries = page.data.entries; feed.nextCursor = page.data.nextCursor; ready = true; draw(feed); controls();
      selectStream(feed);
    } catch { if (live()) status.textContent = 'Feed is unavailable. Reopen this Pod to try again.'; }
  })() };
}
