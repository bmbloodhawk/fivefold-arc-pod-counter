// Read on demand. Each link is useful only while the private snapshot is live.
// Opening a link asks the discussion to check current access independently.
export function mountPersonalMentions({ root, handle, onBack, onUnavailable, isCurrent = () => true, onOpen }) {
  const doc = root.ownerDocument;
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  const panel = node('section', '', 'community-social');
  const status = node('p', '', 'social-status'), body = node('div', '', 'community-social');
  status.setAttribute('role', 'status'); status.tabIndex = -1;
  panel.append(status, body);
  root.append(panel);
  let closed = false, writing = false, pending = false, confirming = false, watch;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function button(label, action, primary = false) {
    const el = node('button', label, primary ? 'primary-action' : 'secondary-action');
    el.type = 'button';
    el.addEventListener('click', () => {
      if (!body.contains(el) || writing) return;
      if (!current()) return unavailable();
      action();
    });
    return el;
  }
  function clear() {
    const old = watch;
    watch = undefined;
    confirming = false;
    body.replaceChildren();
    old?.abort();
  }
  function close() {
    if (closed) return;
    closed = true;
    clear();
    handle.close();
    panel.remove();
  }
  function unavailable() {
    if (closed) return;
    close();
    if (isCurrent()) onUnavailable?.();
  }
  function canClose() {
    if (!writing && !pending) return true;
    status.textContent = writing ? 'Wait for this change to finish.' : 'Retry or leave without checking.';
    status.focus();
    return false;
  }
  function back() {
    if (!current()) unavailable();
    else if (confirming) void load();
    else if (canClose()) onBack?.();
    return true;
  }
  function refresh(message) {
    clear();
    status.textContent = message;
    body.append(button('Refresh mentions', () => load()));
  }
  async function load() {
    clear();
    const controller = watch = new AbortController();
    status.textContent = 'Checking mentions…';
    const retire = () => {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      refresh('Mentions changed or disconnected. Refresh to check access.');
    };
    try {
      if (!await handle.opened || !current()) return unavailable();
      if (watch !== controller) return;
      const result = await handle.mentions({}, { signal: controller.signal, retire });
      if (watch !== controller) return;
      if (!current()) return unavailable();
      status.textContent = '';
      render(result);
    } catch {
      if (watch === controller) retire();
    }
  }
  async function save(change) {
    if (!current() || writing || pending && change) return;
    writing = true;
    clear();
    status.textContent = 'Saving mention settings…';
    try {
      if (pending) await handle.retry();
      else await handle.setMentions(change);
    } catch (error) {
      writing = false;
      if (!current()) return unavailable();
      pending = handle.hasUncertain();
      if (!pending) return refresh(error.message || 'Refresh to check your settings.');
      status.textContent = 'Your setting may have changed. Retry to check.';
      body.append(button('Retry same change', () => save()), button('Leave without checking', () => {
        pending = false;
        onBack?.();
      }));
      return;
    }
    writing = pending = false;
    if (!current()) return unavailable();
    await load();
  }
  function render({ enabled, revision, mentions, includeReplies = false }) {
    body.append(node('h3', 'Mentions on my posts'),
      node('p', 'Only you see these links. Friends can mention you in a reply to your personal post or to a comment on it. Replies keep the post’s audience.'));
    if (!enabled) {
      body.append(node('p', 'Mentions are off. Enable them to see new mentions here.'),
        button('Enable mentions', () => save({ enabled: true, revision }), true));
      return;
    }
    body.append(node('h3', 'Replies to my comments'),
      node('p', 'Friends who wrote a post can also mention you when they answer your comment on it.'));
    if (!includeReplies) {
      body.append(button('Allow comment mentions', () => save({ enabled: true, revision, includeReplies: true })));
    } else {
      body.append(button('Stop comment mentions', () => {
        confirming = true;
        const cancel = button('Keep comment mentions', () => load());
        body.replaceChildren(node('h3', 'Stop comment mentions?'),
          node('p', 'This clears links to replies on friends’ posts. Links on your own posts stay. Turning this back on won’t restore cleared links.'),
          cancel, button('Clear comment links and stop', () => save({ enabled: true, revision })));
        cancel.focus();
      }));
    }
    body.append(button('Turn off mentions', () => {
      confirming = true;
      const cancel = button('Keep mentions on', () => load());
      body.replaceChildren(node('h3', 'Turn off mentions?'),
        node('p', 'This clears all current mention links. Turning mentions back on won’t restore them. Replies will stay on their posts.'),
        cancel, button('Turn off and clear links', () => save({ enabled: false, revision })));
      cancel.focus();
    }));
    body.append(node('p', mentions.length ? 'Up to 50 recent mentions, newest first.' : 'No mentions to show.'));
    for (const { postId, authorRef, replyId, author, createdAt } of mentions) {
      const card = node('article', '', 'social-post');
      const open = button('Open reply', () => onOpen({ postId, authorRef, replyId }));
      open.setAttribute('aria-label', 'Open reply from ' + author + ' · ' + new Date(createdAt).toLocaleString());
      card.append(node('strong', author), node('p', new Date(createdAt).toLocaleString(), 'social-post-meta'), open);
      body.append(card);
    }
    body.append(button('Refresh mentions', () => load()));
  }
  return { ready: load(), close, back, canClose };
}
