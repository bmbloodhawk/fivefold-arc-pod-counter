const reactions = { like: 'Like', mana: 'Nice ramp', combo: 'Great combo', gg: 'Good game' };
const reactionHelp = 'Original posts and authors aren’t shown. Identical reactions can look the same. To remove one from a specific post, use that post if you can still open it.';

// The account handle validates each private page and owns the exact retry payload.
export function mountMyResponses({ root, handle, isCurrent = () => true, onBack, onUnavailable }) {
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
  let closed = false, saving = false, offset = 0, page, reviewing;
  function close() {
    if (closed) return;
    closed = true;
    doc.removeEventListener('visibilitychange', visibility);
    doc.defaultView?.removeEventListener?.('pagehide', unavailable);
    page = reviewing = undefined;
    body.replaceChildren();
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
    if (!doc.hidden && isCurrent() && handle.isCurrent() && error?.status !== 403
      && !['COMMUNITY_SOCIAL_AUTH', 'COMMUNITY_SOCIAL_STALE'].includes(error?.code)) return true;
    unavailable();
    return false;
  }
  function visibility() { if (doc.hidden) unavailable(); }
  doc.addEventListener('visibilitychange', visibility);
  doc.defaultView?.addEventListener?.('pagehide', unavailable);
  function button(text, action, style = 'secondary-action') {
    const el = node('button', text, style);
    el.type = 'button';
    el.addEventListener('click', () => {
      if (!saving && body.contains(el) && current()) action();
    });
    return el;
  }
  function canClose() {
    if (saving) status.focus();
    return !saving;
  }
  function back() {
    if (current() && canClose()) {
      if (reviewing !== undefined) showPage('', reviewing);
      else onBack?.();
    }
    return true;
  }
  function preview(row, index) {
    const article = node('article', '', 'social-friend social-post');
    article.append(node('small', 'Item ' + (offset + index + 1), 'social-post-meta'));
    if (row.kind === 'reply') {
      article.append(node('strong', 'Reply'), node('p', new Date(row.createdAt).toLocaleString(), 'social-post-meta'),
        node('p', row.text, 'pod-group-text'));
    } else article.append(node('strong', 'Reaction · ' + reactions[row.reaction]));
    return article;
  }
  function review(row, index) {
    reviewing = index;
    status.textContent = '';
    const title = node('h3', 'Remove this ' + row.kind + '?');
    title.tabIndex = -1;
    body.replaceChildren(title, preview(row, index), node('p', row.kind === 'reply'
      ? 'This permanently removes your reply. Any replies beneath it will also be hidden.' : reactionHelp),
      button('Cancel', back), button('Remove my ' + row.kind, () => remove(row.kind, row.token)));
    title.focus();
  }
  const refresh = () => button('Refresh', () => load(0));
  async function remove(kind, token) {
    saving = true;
    page = reviewing = undefined;
    body.replaceChildren();
    status.textContent = 'Removing your ' + kind + '…';
    status.focus();
    try {
      const receipt = token === undefined ? await handle.retry()
        : await handle.withdrawResponse({ token, requestId: doc.defaultView.crypto.randomUUID() });
      if (receipt?.saved !== true) throw new Error();
    } catch (error) {
      if (!current(error)) return;
      saving = false;
      if (handle.hasUncertain()) {
        status.textContent = 'Removal is unconfirmed. Retry the same removal to check.';
        body.append(button('Retry same removal', () => remove(kind)));
      } else {
        status.textContent = error?.code === 'COMMUNITY_SOCIAL_CONFLICT'
          ? 'This response changed or is already gone. Refresh before choosing again.'
          : 'Could not verify removal. Refresh to check your responses.';
        body.append(refresh());
      }
      return;
    }
    if (!current()) return;
    saving = false;
    await load(offset, kind === 'reply' ? 'Reply removed.' : 'Reaction removed.');
  }
  function showPage(message = '', focus) {
    reviewing = undefined;
    status.textContent = message;
    body.replaceChildren(node('p', 'Only you can see this list, even when a discussion is no longer available. Newest replies first, then reactions.'));
    const actions = node('div', '', 'social-actions');
    actions.append(refresh());
    if (offset) actions.append(button('Previous page', () => load(offset - 20)));
    body.append(actions);
    if (!page.items.length) body.append(node('p', offset || page.hasMore ? 'No responses on this page.' : 'No replies or reactions to show.'));
    let explained = false;
    page.items.forEach((row, index) => {
      if (row.kind === 'reaction' && !explained) {
        explained = true;
        body.append(node('p', reactionHelp + ' Item numbers can change after a refresh.'));
      }
      const article = preview(row, index), trigger = button('Review removal', () => review(row, index), 'text-action');
      trigger.setAttribute('aria-label', 'Review removal of ' + row.kind + ' · Item ' + (offset + index + 1));
      article.append(trigger);
      body.append(article);
      if (index === focus) trigger.focus();
    });
    if (page.hasMore) body.append(button('Next page', () => load(offset + 20)));
  }
  async function load(position, message = '') {
    if (!current()) return;
    page = reviewing = undefined;
    body.replaceChildren();
    status.textContent = 'Checking your responses…';
    offset = position;
    try {
      const result = await handle.myResponses({ offset });
      if (!current()) return;
      if (!Array.isArray(result?.items) || result.items.length > 20 || typeof result.hasMore !== 'boolean') throw new Error();
      page = result;
      showPage(message);
    } catch (error) {
      if (!current(error)) return;
      status.textContent = (message ? message + ' ' : '') + 'Could not load responses. Refresh to try again.';
      body.replaceChildren(refresh());
    }
  }
  const ready = (async () => {
    try {
      const capability = await handle.opened;
      if (capability?.enabled !== true || capability.syntheticOnly !== true) return unavailable();
      await load(0);
    } catch { unavailable(); }
  })();
  return { ready, close, canClose, back };
}
