const audiences = { friends: 'Friends', 'only-me': 'Only me', public: 'Public' };
const topics = {
  deck: ['Deck', 'Describe the deck in your own words. No deck list is attached.'],
  result: ['Game result', 'Share the outcome without naming other players unless they agree.'],
  moment: ['Game moment', 'Tell the story without revealing another player’s private information.'],
  achievement: ['Achievement', 'Share your milestone. No game records are attached.'],
  game: ['Looking for a game', 'Include the format and time. Keep exact locations private.'],
  invitation: ['Invitation', 'Describe the invitation without sharing private links or access codes.'],
  advice: ['Advice', 'Describe the question or tip. Leave out private table details.'],
  event: ['Event', 'Share public event details. Leave out home addresses.'],
};
const help = {
  friends: 'Only your friends can see this post.',
  'only-me': 'Only you can see this post.',
  public: 'Players outside your friends list can see this post. Leave out private details.',
};
function elements(root) {
  const doc = root.ownerDocument;
  const make = (tag, value, style) => {
    const node = doc.createElement(tag);
    if (value !== undefined) node.textContent = value;
    if (style) node.className = style;
    return node;
  };
  const button = (label, run, style = 'secondary-action') => {
    const node = make('button', label, style);
    node.type = 'button';
    node.addEventListener('click', () => { if (!node.disabled && root.contains(node)) run(); });
    return node;
  };
  const status = make('p', '', 'social-status');
  status.setAttribute('role', 'status');
  return { make, button, status, requestId: () => doc.defaultView.crypto.randomUUID() };
}

export function mountCommunitySocial({ root, handle, mode, shareSource, friendFavorites, onBack, onChange, onMessage, onPosts, onUnavailable, isCurrent = () => true }) {
  if (!['compose', 'friends', 'following'].includes(mode)) throw new TypeError('Unknown Community screen.');
  const { make, button, status, requestId } = elements(root);
  // Retain only the reference while composing. Source access and attribution
  // are rechecked independently for the writer and each later reader.
  let sharedPostId = mode === 'compose' ? shareSource?.postId : undefined;
  let shareConflict = false, checkMine = false;
  const following = mode === 'following';
  const refreshLabel = following ? 'Refresh following' : 'Refresh friends';
  const panel = make('section', undefined, 'community-social'), body = make('div');
  panel.append(status, body);
  root.append(panel);
  let closed = false, writing = false, controller, pending, draft, confirmation;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function stopList() {
    const old = controller;
    controller = undefined;
    old?.abort();
  }
  function close() {
    if (closed) return;
    closed = true;
    stopList();
    handle.close();
    draft = pending = confirmation = undefined;
    panel.remove();
  }
  function unavailable() {
    if (closed) return;
    close();
    if (isCurrent()) onUnavailable?.();
  }
  function canClose() {
    if (writing || pending) {
      status.textContent = writing ? 'Wait for this action to finish.' : 'Retry this action or leave without checking.'
        + (sharedPostId ? ' Check Mine before posting again.' : '');
      return false;
    }
    if (mode !== 'compose' || !draft?.text.trim() || !current()) return true;
    status.textContent = '';
    confirmation = compose;
    const keep = button('Keep editing', compose);
    body.replaceChildren(make('h3', 'Discard this draft?'), make('p', checkMine
      ? 'Your share may already be posted. Check Mine before posting again.' : 'Your post hasn’t been sent.'),
      actions(keep, button('Discard draft', () => {
        if (!current()) return;
        draft = confirmation = undefined;
        body.replaceChildren();
        onBack?.();
      })));
    keep.focus();
    return false;
  }
  function back() {
    if (!current()) return true;
    if (confirmation) confirmation();
    else if (canClose()) onBack?.();
    return true;
  }
  function actions(...buttons) {
    const row = make('div', undefined, 'social-actions');
    row.append(...buttons);
    return row;
  }
  async function save(operation, input, retry = false) {
    if (!current() || writing || pending && !retry) return;
    stopList();
    confirmation = undefined;
    writing = true;
    body.replaceChildren();
    status.textContent = operation === 'publish' ? 'Posting…' : 'Saving…';
    try {
      await (retry ? handle.retry() : handle[operation](input));
    } catch (error) {
      writing = false;
      if (!current()) return unavailable();
      status.textContent = error.message || 'That action did not finish.';
      if (handle.hasUncertain()) {
        pending = true;
        if (sharedPostId) {
          checkMine = true;
          status.textContent += ' Check Mine before posting again.';
        }
        body.append(actions(button('Retry same action', () => save(operation, input, true)), button('Leave without checking', () => {
          pending = false;
          draft = undefined;
          onBack?.();
        }, 'text-action')));
      } else {
        pending = false;
        if (operation === 'publish') {
          shareConflict = !!sharedPostId && error.code === 'COMMUNITY_SOCIAL_CONFLICT';
          if (shareConflict) status.textContent = checkMine ? 'Couldn’t confirm the share.' : 'Couldn’t share this link.';
          if (error.code === 'COMMUNITY_SOCIAL_LIMIT') status.textContent = 'You’ve reached the post limit. Your draft is still here. Review your posts in Mine.';
          compose();
        } else body.append(button(refreshLabel, () => list()));
      }
      return;
    }
    writing = pending = false;
    if (!current()) return;
    if (operation === 'publish') {
      draft = undefined;
      status.textContent = 'Posted · ' + audiences[input.audience];
      onChange?.();
    } else await list('Saved.');
  }
  function compose(focusDraft = false) {
    confirmation = undefined;
    const form = make('form', undefined, 'social-compose');
    if (checkMine) form.append(make('p', 'Your earlier share may already be posted. Check Mine before posting again.', 'competition-help'));
    if (shareConflict) form.append(button('Keep draft without link', () => {
      if (!current()) return;
      sharedPostId = undefined;
      shareConflict = false;
      if (draft.audience === 'public') draft.audience = 'friends';
      status.textContent = 'Link removed. Review your draft and audience before posting.';
      compose(true);
    }));
    if (sharedPostId) form.append(make('p', 'Sharing a link to a public post. The original stays separate and may become unavailable.', 'competition-help'));
    const label = make('label', sharedPostId ? 'Add your own words' : 'Your post'), field = make('textarea');
    field.maxLength = 500; field.rows = 5; field.required = true; field.autocomplete = 'off';
    field.value = draft?.text ?? '';
    label.append(field);
    const count = make('small'), audienceLabel = make('label', 'Who can see this?');
    const select = make('select', undefined, 'social-audience');
    for (const [key, title] of Object.entries(audiences)) {
      const option = make('option', title); option.value = key; select.append(option);
    }
    select.autocomplete = 'off';
    select.value = draft?.audience ?? 'friends';
    audienceLabel.append(select);
    const topicLabel = make('label', 'Post type'), topic = make('select');
    topic.autocomplete = 'off';
    const ordinary = make('option', 'Text post');
    ordinary.value = '';
    topic.append(ordinary);
    for (const [key, [title]] of Object.entries(topics)) {
      const option = make('option', title); option.value = key; topic.append(option);
    }
    topic.value = draft?.topic ?? '';
    topicLabel.append(topic);
    const reminder = make('small');
    reminder.setAttribute('aria-live', 'polite');
    const hint = make('p', '', 'competition-help');
    const submit = make('button', 'Post', 'primary-action'); submit.type = 'submit';
    function update() {
      if (!current() || !body.contains(form)) return;
      draft = { text: field.value, audience: select.value, ...(topic.value ? { topic: topic.value } : {}) };
      reminder.textContent = topics[topic.value]?.[1] ?? '';
      reminder.hidden = !topic.value;
      count.textContent = field.value.length + ' / 500';
      hint.textContent = help[select.value];
      submit.textContent = select.value === 'public' ? 'Review public post' : 'Post';
      submit.disabled = !field.value.trim() || field.value.length > 500;
    }
    field.addEventListener('input', update);
    select.addEventListener('change', update);
    topic.addEventListener('change', update);
    form.append(label, count, audienceLabel, hint, topicLabel, reminder, actions(submit));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!current() || !body.contains(form) || writing || !Object.hasOwn(audiences, select.value)
        || topic.value && !Object.hasOwn(topics, topic.value) || !field.value.trim() || field.value.length > 500) return;
      update();
      const input = { ...draft, text: draft.text.trim(), createRequestId: requestId(),
        ...(sharedPostId ? { sharedPostId } : {}) };
      if (input.audience !== 'public') return void save('publish', input);
      status.textContent = '';
      confirmation = compose;
      const cancel = button('Keep editing', compose);
      body.replaceChildren(make('h3', 'Post publicly?'), make('p', help.public),
        ...(sharedPostId ? [make('p', 'Your words and a link to the original public post will be public.')] : []),
        ...(input.topic ? [make('strong', topics[input.topic][0]), make('small', topics[input.topic][1])] : []),
        make('blockquote', input.text, 'pod-group-text'),
        actions(cancel, button('Post publicly', () => save('publish', input), 'primary-action')));
      cancel.focus();
    });
    body.replaceChildren(form);
    update();
    if (focusDraft) field.focus();
  }
  function favoriteControl(article, row, friendId, displayName) {
    const error = make('p', '', 'social-status');
    error.setAttribute('role', 'alert');
    let selected = friendFavorites.has(friendId);
    const toggle = button('', () => {
      if (!current() || writing || pending) return;
      let saved = false;
      try { saved = friendFavorites.set(friendId, !selected) === true; }
      catch { /* Device storage may be unavailable. */ }
      if (!current() || !body.contains(toggle)) return;
      error.textContent = saved ? '' : 'Could not save this favorite on this device. Try again.';
      if (!saved) return;
      selected = !selected;
      update();
    }, 'text-action');
    function update() {
      toggle.textContent = selected ? '★ Favorite' : '☆ Favorite friend';
      toggle.setAttribute('aria-pressed', String(selected));
    }
    toggle.setAttribute('aria-label', 'Favorite friend ' + displayName);
    update();
    row.append(toggle);
    article.append(error);
  }
  function postsButton(filter, authorRef, name) {
    const title = filter === 'Friends' ? 'View posts' : 'View public posts';
    const open = button(title, () => {
      if (current() && controller && !writing && !pending) onPosts({ filter, authorRef });
    });
    open.setAttribute('aria-label', title + ' by ' + name);
    return open;
  }
  function renderFriends(friendships) {
    confirmation = undefined;
    body.replaceChildren();
    body.append(make('p', 'A match is separate from a friendship. Accept a request to share Friends posts.', 'competition-help'));
    const groups = [['incoming', 'Requests'], ['friends', 'Friends'], ['outgoing', 'Sent requests']];
    for (const [state, title] of groups) {
      const rows = friendships.filter(row => row.status === state);
      if (!rows.length) continue;
      body.append(make('h3', title + ' (' + rows.length + ')'));
      if (state === 'friends' && friendFavorites) body.append(make('small',
        'Favorites get priority only in Recommended on this device.'));
      for (const { displayName, friendId, revision } of rows) {
        const article = make('article', undefined, 'social-friend');
        const change = action => save('change', { action, friendId, revision, requestId: requestId() });
        article.append(make('strong', displayName));
        if (state === 'incoming') article.append(actions(button('Accept', () => change('accept'), 'primary-action'),
          button('Decline', () => change('decline'))));
        if (state === 'outgoing') article.append(actions(button('Cancel request', () => change('cancel'))));
        if (state === 'friends' && (onMessage || onPosts || friendFavorites)) {
          const row = actions();
          article.append(row);
          if (onMessage) row.append(button('Message', () => {
            if (current() && !writing && !pending) onMessage({ friendId });
          }));
          if (onPosts) row.append(postsButton('Friends', friendId, displayName));
          if (friendFavorites) favoriteControl(article, row, friendId, displayName);
        }
        if (state === 'friends') article.append(actions(button('Remove friend', () => {
          confirmation = () => renderFriends(friendships);
          const cancel = button('Keep friend', confirmation);
          body.replaceChildren(make('h3', 'Remove ' + displayName + '?'),
            make('p', 'You’ll stop seeing each other’s Friends posts. Your match and shared Pods stay unchanged.'),
            actions(cancel, button('Remove friend', () => change('unfriend'))));
          cancel.focus();
        }, 'text-action')));
        body.append(article);
      }
    }
    if (!friendships.length) body.append(make('p', 'No friends or requests yet. You can send a friend request to a match in Nearby.'));
    body.append(button(refreshLabel, () => list(), 'text-action'));
  }
  function renderFollowing(rows) {
    body.replaceChildren(make('p', 'Only you can see who you follow. Following shows public posts. It does not make you friends or give messaging access.', 'competition-help'));
    if (!rows.length) body.append(make('p', 'You are not following anyone yet. Tap Follow on a public post to start.'));
    for (const { author, authorRef } of rows) {
      const article = make('article', undefined, 'social-friend');
      const unfollow = button('Unfollow', () => save('follow', { action: 'unfollow', authorRef, requestId: requestId() }));
      unfollow.setAttribute('aria-label', 'Unfollow ' + author);
      const row = actions();
      if (onPosts) row.append(postsButton('Following', authorRef, author));
      row.append(unfollow);
      article.append(make('strong', author), row);
      body.append(article);
    }
    body.append(button(refreshLabel, () => list(), 'text-action'));
  }
  async function list(message = '') {
    if (!current() || writing || pending) return;
    stopList();
    body.replaceChildren();
    confirmation = undefined;
    const session = controller = new AbortController();
    status.textContent = following ? 'Checking who you follow…' : 'Checking friends…';
    const retire = () => {
      if (session !== controller) return;
      stopList();
      body.replaceChildren();
      confirmation = undefined;
      if (!current()) return unavailable();
      status.textContent = following ? 'Your following list changed or disconnected.' : 'Your friends list changed or disconnected.';
      body.append(button(refreshLabel, () => list()));
    };
    try {
      const data = await handle[following ? 'following' : 'list']({ signal: session.signal, retire });
      if (controller !== session) return;
      if (!current()) return unavailable();
      status.textContent = message;
      if (following) renderFollowing(data.following);
      else renderFriends(data.friendships);
    } catch { retire(); }
  }
  status.textContent = 'Opening…';
  const ready = (async () => {
    let enabled;
    try { enabled = await handle.opened; } catch { return unavailable(); }
    if (!enabled || !current()) return unavailable();
    status.textContent = '';
    if (mode === 'compose') compose();
    else await list();
  })();
  return { ready, close, canClose, back };
}

// Cards share one request handle and one live feed. Only the active card
// should suspend refresh while its request settles.
const changing = new WeakSet();
export function renderPersonalPost({ root, entry, handle, onInvite, onShare, onOpenOriginal, isCurrent = () => true, onBeforeRemove, onChange, onUnavailable }) {
  const { make, button, status, requestId } = elements(root);
  const article = make('article', undefined, 'community-card social-post');
  const controls = make('div', undefined, 'social-actions');
  article.append(make('strong', entry.mine ? 'You' : entry.author),
    make('p', [audiences[entry.audience], topics[entry.topic]?.[0], new Date(entry.createdAt).toLocaleString()]
      .filter(Boolean).join(' · '), 'social-post-meta'),
    make('p', entry.text, 'pod-group-text'));
  root.append(article);
  const current = () => root.contains(article) && isCurrent() && handle.isCurrent();
  const attributed = Object.hasOwn(entry, 'sharedFrom');
  function navigate(open, source) {
    if (!current()) return;
    if (changing.has(handle) || handle.hasUncertain()) {
      status.textContent = 'Finish the current action first.';
      return;
    }
    open(source);
  }
  if (attributed) {
    const original = entry.sharedFrom;
    if (!original) article.append(make('small', 'Original unavailable'));
    else if (onOpenOriginal) article.append(button('Original post by ' + original.author,
      () => navigate(onOpenOriginal, original), 'text-action'));
    else article.append(make('small', 'Shared from ' + original.author));
  }
  function show() {
    const save = button(entry.saved ? 'Unsave' : 'Save', () => submit('save'));
    save.setAttribute('aria-label', entry.saved ? 'Unsave post' : 'Save post privately');
    controls.replaceChildren(save);
    if (onShare && entry.audience === 'public' && !attributed) {
      controls.append(button('Share', () => navigate(onShare, entry), 'text-action'));
    }
    if (!entry.mine && entry.audience === 'public') {
      const label = entry.following ? 'Unfollow' : 'Follow';
      const toggle = button(label, () => submit('follow'));
      toggle.setAttribute('aria-label', label + ' ' + entry.author);
      controls.append(toggle);
      if (onInvite && !attributed) {
        const invite = button('Invite to chat', () => navigate(onInvite, { authorRef: entry.authorRef, postId: entry.postId }), 'text-action');
        invite.setAttribute('aria-label', 'Invite ' + entry.author + ' to chat');
        controls.append(invite);
      }
    }
    if (entry.mine && ['friends', 'public'].includes(entry.audience) && handle.makePrivate) {
      controls.append(button('Make private', () => {
        if (!current()) return;
        const cancel = button('Cancel', show);
        controls.replaceChildren(make('p', 'Replace this post with an Only me copy? This closes the original discussion permanently.'),
          make('p', 'Replies, reactions and saves stay behind. Other people may still have copies or their own share notes.'),
          cancel, button('Replace with private copy', () => submit('make-private')));
        cancel.focus();
      }, 'text-action'));
    }
    if (entry.mine) controls.append(button('Delete post', () => {
      if (!current()) return;
      const cancel = button('Cancel', show);
      controls.replaceChildren(make('p', 'Delete this post for everyone who can see it?'), cancel,
        button('Confirm delete', () => submit('remove')));
      cancel.focus();
    }, 'text-action'));
  }
  async function submit(operation, retry = false) {
    if (!current()) return;
    if (changing.has(handle) || !retry && handle.hasUncertain()) {
      status.textContent = 'Finish the current action first.';
      return;
    }
    const deleting = operation === 'remove', replacing = operation === 'make-private';
    controls.replaceChildren();
    status.textContent = deleting ? 'Deleting…' : 'Saving…';
    changing.add(handle);
    let settled;
    try {
      settled = onBeforeRemove?.(operation);
      if (retry) await handle.retry();
      else if (replacing) await handle.makePrivate({ postId: entry.postId });
      else if (deleting) await handle.remove({ postId: entry.postId });
      else if (operation === 'save') await handle.save({ action: entry.saved ? 'unsave' : 'save',
        authorRef: entry.authorRef, postId: entry.postId, requestId: requestId() });
      else await handle.follow({ action: entry.following ? 'unfollow' : 'follow', authorRef: entry.authorRef,
        ...(!entry.following ? { postId: entry.postId } : {}), requestId: requestId() });
    } catch (error) {
      if (!current()) { if (!handle.isCurrent() && isCurrent()) onUnavailable?.(); return; }
      status.textContent = replacing && error.code === 'COMMUNITY_SOCIAL_LIMIT'
        ? 'No space for a private copy. Your audience has not changed. You can still delete this post.'
        : error.message || 'Could not save this change.';
      if (handle.hasUncertain() && error.code === 'COMMUNITY_SOCIAL_UNKNOWN') {
        controls.append(button(deleting ? 'Retry delete' : 'Retry same action', () => submit(operation, true)));
      } else show();
      return;
    } finally {
      changing.delete(handle);
      if (typeof settled === 'function') settled();
    }
    if (!current()) return;
    if (deleting || replacing) article.remove();
    else if (operation === 'save') status.textContent = entry.saved ? 'Removed from Saved.' : 'Saved privately.';
    else status.textContent = entry.following ? 'Unfollowed.' : 'Following public posts.';
    onChange?.(operation);
  }
  show();
  article.append(status, controls);
  return article;
}
