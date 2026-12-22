const audiences = { public: 'Public', friends: 'Friends', 'only-me': 'Only me' };

export function mountPersonalDiscussion({ root, handle, source, focusReplyId, openReport, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument;
  const target = { postId: source.postId, authorRef: source.authorRef };
  let closed = false, writing = false, confirmingBlock = false, report, watch, pending, draft = '', parentId;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function node(tag, text, className) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  const panel = node('section', '', 'community-social');
  const status = node('p', '', 'social-status'), body = node('div', '', 'community-social');
  status.setAttribute('role', 'status');
  panel.append(status, body);
  root.append(panel);
  function button(label, action, style = 'secondary-action') {
    const el = node('button', label, style);
    el.type = 'button';
    el.addEventListener('click', () => {
      if (el.disabled || !root.contains(el) || writing) return;
      if (!current()) return unavailable();
      action();
    });
    return el;
  }
  function actions(...controls) {
    const bar = node('div', '', 'social-actions');
    bar.append(...controls);
    return bar;
  }
  function clear() {
    const previous = watch;
    watch = undefined;
    previous?.abort();
    report?.close();
    report = undefined;
    confirmingBlock = false;
    body.replaceChildren();
  }
  function resetDraft() { draft = ''; parentId = undefined; }
  function close() {
    if (closed) return;
    closed = true;
    clear();
    resetDraft();
    pending = undefined;
    handle.close();
    panel.remove();
  }
  function unavailable() {
    if (closed) return;
    close();
    if (isCurrent()) onUnavailable?.();
  }
  function canClose() {
    if (report) return report.canClose();
    if (writing) status.textContent = 'Wait for this action to finish.';
    else if (pending) status.textContent = 'Retry this action or leave without checking.';
    else if (draft.trim()) status.textContent = 'Send or discard your reply before leaving.';
    else return true;
    status.tabIndex = -1;
    status.focus();
    return false;
  }
  function back() {
    if (!current()) unavailable();
    else if (report) report.back();
    else if (confirmingBlock) void load();
    else if (canClose()) onBack?.();
    return true;
  }
  function refresh(message) {
    clear();
    status.textContent = message;
    body.append(button('Refresh discussion', () => load()));
    if (draft.trim()) body.append(button('Discard reply', () => {
      resetDraft();
      refresh('Draft discarded.');
    }, 'text-action'));
  }
  async function load(message = '') {
    clear();
    const controller = new AbortController();
    watch = controller;
    status.textContent = 'Checking discussion…';
    function retire() {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      refresh('The discussion changed or disconnected. Refresh to check access.');
    }
    try {
      if (!await handle.opened || !current()) return unavailable();
      if (watch !== controller) return;
      const snapshot = await handle.thread(target, { signal: controller.signal, retire });
      if (watch !== controller) return;
      if (!current()) return unavailable();
      status.textContent = message;
      render(snapshot);
    } catch (error) {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      refresh(error.message || 'The discussion could not be opened.');
    }
  }
  async function block(replyId) {
    if (!current() || !confirmingBlock || !watch || writing || pending) return;
    writing = true;
    clear();
    resetDraft();
    status.textContent = 'Blocking player…';
    try {
      await handle.block({ ...target, ...(replyId ? { replyId } : {}) });
      if (!current()) return unavailable();
      status.textContent = 'Player blocked.';
    } catch (error) {
      if (!current()) return unavailable();
      status.textContent = error.code === 'COMMUNITY_SOCIAL_BLOCK_FULL' ? error.message
        : 'Could not confirm the block. Check My profile → Settings → Blocked players and game hosts.';
    } finally { writing = false; }
    body.append(button('Back to feed', back));
    status.tabIndex = -1;
    status.focus();
  }
  async function write(change) {
    if (!current() || writing || (pending && change)) return;
    writing = true;
    clear();
    status.textContent = 'Saving…';
    try {
      if (!change) await handle.retry();
      else await handle.discuss({ ...target, ...change, requestId: doc.defaultView.crypto.randomUUID() });
    } catch (error) {
      writing = false;
      if (!current()) return unavailable();
      if (handle.hasUncertain()) {
        pending = change?.action ?? pending;
        status.textContent = 'This may have been saved. Retry to check.';
        body.append(actions(button('Retry same action', () => write()), button('Leave without checking', () => {
          pending = undefined;
          resetDraft();
          onBack?.();
        }, 'text-action')));
      } else {
        pending = undefined;
        refresh(error.message || 'The change could not be saved.');
      }
      return;
    }
    writing = false;
    if (!current()) return unavailable();
    const action = change?.action ?? pending;
    pending = undefined;
    if (action === 'reply') resetDraft();
    await load(action === 'reply' ? 'Reply posted.' : action === 'remove' ? 'Reply deleted.' : 'Updated.');
  }
  function render({ post, replies, likes, liked, reactions: counts, reaction }) {
    function article(row, detail) {
      const card = node('article', '', 'community-card social-post');
      card.append(node('strong', row.author),
        node('p', detail + ' · ' + new Date(row.createdAt).toLocaleString(), 'social-post-meta'),
        node('p', row.text, 'pod-group-text'));
      return card;
    }
    function safetyActions(bar, reply) {
      const author = reply ?? post;
      if (author.mine || !['public', 'friends'].includes(post.audience)) return;
      const trigger = button('Block player', () => {
        if (report || !watch || pending) return;
        confirmingBlock = true;
        status.textContent = '';
        const cancel = button('Cancel', back);
        body.replaceChildren(node('h4', 'Block ' + author.author + '?'),
          node('p', 'Stop direct contact and hide each other in discovery. You will no longer see each other’s posts, replies or plans in shared Pods. Mentions and replies between you won’t send new alerts.'),
          node('p', 'You can still share a Pod or play at the same table.'));
        if (draft.trim()) body.append(node('p', 'Blocking will discard your unsent reply.'));
        body.append(actions(cancel, button('Confirm block', () => block(reply?.replyId))));
        cancel.focus();
      }, 'text-action');
      trigger.setAttribute('aria-label', 'Block ' + author.author);
      bar.append(trigger);
      if (!openReport || post.audience !== 'public') return;
      bar.append(button(reply ? 'Report reply' : 'Report post', () => {
        if (!canClose() || report || !watch) return;
        const session = watch;
        body.replaceChildren();
        status.textContent = '';
        const active = () => current() && session === watch;
        const onBack = () => { if (active()) void load(); };
        report = openReport({ root: body, post, reply, isCurrent: active, onBack, onUnavailable: onBack });
      }, 'text-action'));
    }
    const original = article(post, audiences[post.audience]);
    const custom = liked && reaction && reaction !== 'like';
    const like = button(custom ? 'Remove reaction' : liked ? 'Unlike' : 'Like', () => write({ action: liked ? 'unlike' : 'like' }));
    like.setAttribute('aria-pressed', String(liked));
    const unit = counts ? 'reaction' : 'like';
    const reactions = actions(like, node('span', likes + ' ' + unit + (likes === 1 ? '' : 's')));
    safetyActions(reactions);
    const more = node('details');
    const labels = { mana: 'Nice ramp', combo: 'Great combo', gg: 'Good game' };
    const choices = actions();
    const breakdown = [];
    let plain = likes;
    for (const [kind, label] of Object.entries(labels)) {
      const count = counts?.[kind] ?? 0;
      plain -= count;
      if (count) breakdown.push(label + ' ' + count);
      const option = button(label, () => write({ action: 'react', reaction: kind }));
      option.disabled = reaction === kind;
      option.setAttribute('aria-pressed', String(option.disabled));
      choices.append(option);
    }
    if (plain) breakdown.unshift('Like ' + plain);
    if (custom) choices.append(button('Switch to Like', () => write({ action: 'react', reaction: 'like' })));
    more.append(node('summary', custom ? 'Your reaction · ' + labels[reaction] : 'More reactions'));
    if (counts) more.append(node('p', breakdown.join(' · ')));
    more.append(choices);
    original.append(reactions, more);
    body.append(original);
    const editor = node('div'), field = node('textarea');
    field.rows = 3; field.maxLength = 500; field.autocomplete = 'off'; field.required = true;
    const full = replies.filter(reply => reply.mine).length >= 4 || replies.length >= 200;
    const parents = new Map(replies.filter(row => !row.parentId).map(row => [row.replyId, row]));
    function compose() {
      const parent = parents.get(parentId);
      if (!parent && !draft.trim()) parentId = undefined;
      const missing = parentId && !parent;
      if (missing || full) {
        editor.replaceChildren(node('p', missing ? 'The reply you selected is no longer available.' : 'The reply limit for this discussion has been reached.'));
        if (draft) editor.append(button('Discard reply', () => { resetDraft(); compose(); }));
        return;
      }
      const form = node('form', '', 'social-compose');
      const label = node('label', parent ? 'Reply to ' + parent.author : 'Reply to the post');
      const count = node('small');
      // Consent belongs to the current form, never to a restored draft or another reply target.
      const toParent = post.mine && parent?.mine === false;
      const canMention = (!post.mine || toParent) && ['public', 'friends'].includes(post.audience);
      let mention = false, toggle;
      const submit = node('button', 'Post reply', 'primary-action');
      submit.type = 'submit';
      field.value = draft;
      function update() {
        if (!current() || !root.contains(form)) return;
        draft = field.value;
        if (mention && !draft.trim()) {
          mention = false;
          toggle.checked = false;
        }
        count.textContent = draft.length + ' / 500';
        submit.disabled = !draft.trim() || draft.length > 500;
      }
      field.oninput = update;
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (!current() || !root.contains(form) || submit.disabled) return;
        write({ action: 'reply', text: draft.trim(), ...(parent ? { parentId: parent.replyId } : {}),
          ...(mention && toggle.checked ? { [toParent ? 'mentionParent' : 'mentionAuthor']: true } : {}) });
      });
      label.append(field);
      const discard = button('Discard reply', () => { resetDraft(); compose(); field.focus(); }, 'text-action');
      form.append(label, node('small', 'Visible to the same audience as the post · ' + audiences[post.audience]), count);
      if (canMention) {
        const option = node('label', '', 'nearby-check');
        toggle = node('input');
        toggle.type = 'checkbox'; toggle.checked = mention; toggle.autocomplete = 'off';
        toggle.addEventListener('change', () => {
          if (current() && root.contains(form)) mention = toggle.checked;
        });
        option.append(toggle, node('span', toParent ? 'Mention the reply author · ' + parent.author
          : 'Mention the post author' + (parent ? ' · ' + post.author : '')));
        form.append(option, node('small', (toParent ? 'The reply author' : parent ? 'Only the original post author' : 'The post author')
          + ' may see a private link to this reply if you’re friends and they’ve enabled mentions.'));
      }
      form.append(actions(submit, discard));
      editor.replaceChildren(form);
      update();
    }
    body.append(editor, node('h4', replies.length === 1 ? '1 reply' : replies.length + ' replies'));
    compose();
    let thread, selectedReply;
    for (const reply of replies) {
      const parent = parents.get(reply.parentId);
      const selected = focusReplyId && reply.replyId === focusReplyId;
      const card = article(reply, parent ? 'Reply to ' + parent.author : 'Reply');
      if (selected) {
        selectedReply = card;
        card.tabIndex = -1;
        card.setAttribute('aria-current', 'true');
        card.append(node('mark', 'Selected reply'));
      }
      if (parent) thread.append(card);
      else {
        thread = node('section', '', 'social-friend');
        thread.append(card);
        body.append(thread);
      }
      const bar = actions();
      function controls() {
        bar.replaceChildren();
        if (!parent && !full) bar.append(button('Reply', () => {
          if (draft.trim() && parentId !== reply.replyId) {
            status.textContent = 'Finish or discard the current reply first.';
          } else {
            parentId = reply.replyId;
            compose();
          }
          field.focus();
        }));
        safetyActions(bar, reply);
        if (reply.mine) bar.append(button('Delete reply', () => {
          const cancel = button('Cancel', controls);
          bar.replaceChildren(node('p', parent ? 'Delete your reply?' : 'Delete your reply? Replies beneath it will also be hidden.'),
            cancel, button('Confirm delete', () => write({ action: 'remove', replyId: reply.replyId })));
          cancel.focus();
        }, 'text-action'));
      }
      controls();
      card.append(bar);
    }
    body.append(button('Refresh discussion', () => load(), 'text-action'));
    if (focusReplyId) {
      focusReplyId = undefined;
      if (selectedReply) selectedReply.focus();
      else status.textContent = 'The selected reply is no longer available.';
    }
  }
  return { ready: load(), close, back, canClose };
}
