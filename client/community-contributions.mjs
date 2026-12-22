const kinds = { post: 'Post', comment: 'Comment', message: 'Message' };

// Private, author-only previews. The caller supplies a lease-bound pilot handle.
export function mountContributions({ root, handle, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument;
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  const panel = node('section', '', 'community-social');
  const status = node('p', '', 'social-status'), body = node('div', '', 'community-social');
  status.setAttribute('role', 'status');
  status.tabIndex = -1;
  panel.append(status, body);
  root.append(panel);
  let closed = false, saving = false, page, selected;
  const cursors = [null];

  function close() {
    if (closed) return;
    closed = true;
    doc.removeEventListener('visibilitychange', visibility);
    page = selected = undefined;
    cursors.length = 0;
    panel.replaceChildren();
    panel.remove();
    handle.close();
  }
  function unavailable() {
    if (closed) return;
    close();
    if (isCurrent()) onUnavailable?.();
  }
  function current(error) {
    if (closed) return false;
    if (!doc.hidden && isCurrent() && handle.isCurrent()
      && !['COMMUNITY_SOCIAL_AUTH', 'COMMUNITY_SOCIAL_STALE'].includes(error?.code)) return true;
    unavailable();
    return false;
  }
  function visibility() { if (doc.hidden) unavailable(); }
  doc.addEventListener('visibilitychange', visibility);
  function button(text, act, style = 'secondary-action') {
    const el = node('button', text, style);
    el.type = 'button';
    el.addEventListener('click', () => {
      if (!saving && body.contains(el) && current()) act();
    });
    return el;
  }
  function canClose() {
    if (saving) status.focus();
    return !saving;
  }
  function back() {
    if (current() && canClose()) {
      if (selected) showPage();
      else onBack?.();
    }
    return true;
  }
  function preview(row) {
    const article = node('article', '', 'social-friend social-post');
    const stamp = new Date(row.createdAt).toLocaleString();
    article.append(node('strong', kinds[row.kind]),
      node('p', stamp + ' · Ref ' + row.id.slice(-8), 'social-post-meta'),
      node('p', row.text, 'pod-group-text'));
    if (row.truncated) article.append(node('small', 'Preview only · Longer text is cut off.'));
    return article;
  }
  function review(row) {
    selected = row;
    status.textContent = '';
    const title = node('h3', 'Remove this ' + row.kind + '?');
    title.tabIndex = -1;
    body.replaceChildren(title, preview(row),
      node('p', 'This permanently removes only your ' + row.kind + '. Replies and game history stay.'),
      button('Cancel', () => showPage()), button('Remove my ' + row.kind, () => remove(row)));
    title.focus();
  }
  async function remove(row) {
    const { kind, id, podId, revision } = row;
    const target = { kind, id, podId, ...(kind === 'comment' ? { parentId: row.parentId } : {}), revision };
    saving = true;
    selected = page = undefined;
    body.replaceChildren();
    status.textContent = 'Removing your ' + kind + '…';
    status.focus();
    try {
      const result = await handle.withdrawContribution(target);
      if (result?.removed !== true) throw new Error();
    } catch (error) {
      if (!current(error)) return;
      saving = false;
      const conflict = error?.code === 'COMMUNITY_SOCIAL_CONFLICT';
      status.textContent = conflict ? 'This item changed or is no longer available. Refresh to check.'
        : 'Removal is unconfirmed. Refresh to verify before taking another action.';
      body.append(button(conflict ? 'Refresh' : 'Refresh to verify', () => load()));
      return;
    }
    if (!current()) return;
    saving = false;
    await load(kinds[kind] + ' removed.');
  }
  function showPage(message = '') {
    selected = undefined;
    const { entries, nextCursor } = page;
    status.textContent = message;
    body.replaceChildren(node('p', 'Only you can see this list of your Pod posts, comments and messages, including items from Pods you left.'));
    const actions = node('div', '', 'social-actions');
    actions.append(button('Refresh', () => { cursors.length = 1; void load(); }));
    if (cursors.length > 1) actions.append(button('Previous page', () => { cursors.pop(); void load(); }));
    body.append(actions);
    const locked = handle.hasUncertain?.();
    if (locked) body.append(node('p', 'Reopen this screen before removing another item.'));
    if (!entries.length) body.append(node('p', nextCursor ? 'No items on this page. More pages are available.'
      : cursors.length > 1 ? 'No more items on this page.' : 'No Pod contributions to show.'));
    for (const row of entries) {
      const article = preview(row);
      if (!locked) article.append(button('Review removal', () => review(row)));
      body.append(article);
    }
    if (nextCursor) body.append(button('Next page', () => { cursors.push(nextCursor); void load(); }));
  }
  async function load(message = '') {
    if (!current()) return;
    selected = page = undefined;
    body.replaceChildren();
    status.textContent = 'Checking your Pod contributions…';
    try {
      const result = await handle.contributions({ cursor: cursors.at(-1) });
      if (!current()) return;
      page = result;
      showPage(message);
    } catch (error) {
      if (!current(error)) return;
      status.textContent = (message ? message + ' ' : '') + 'Could not load contributions. Refresh to start again.';
      body.replaceChildren(button('Refresh', () => { cursors.length = 1; void load(); }));
    }
  }
  const ready = (async () => {
    try {
      const capability = await handle.opened;
      if (capability?.enabled !== true || capability.syntheticOnly !== true) return unavailable();
      await load();
    } catch { unavailable(); }
  })();
  return { ready, close, canClose, back };
}
