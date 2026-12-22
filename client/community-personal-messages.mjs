import { normalizePrivateDeckList } from './community-private-deck-values.mjs?v=2';
import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { validNearbyAreaId } from './nearby-areas.mjs?v=3';

const messages = {
  AUTH: 'Sign in to open your messages.', STALE: 'Your account changed. Reopen your messages.',
  BUSY: 'Finish the current action first.', INPUT: 'Check the message and try again.',
  CONFLICT: 'This conversation changed. Check it again before continuing.',
  UNKNOWN: 'The change may have been saved. Retry the same action to check.',
  UNAVAILABLE: 'Messages are unavailable. Please try again.',
};
const failure = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
const policies = { matches: 'Friends, matches & approved chats', friends: 'Friends only', off: 'No one' };
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const messageText = text => typeof text === 'string' && !!text && text.trim() === text && text.length <= 500
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replaceAll('\n', ''));
const policy = body => typeof body.receive === 'string' && Object.hasOwn(policies, body.receive)
  && Number.isSafeInteger(body.revision) && body.revision >= 0;

const reasons = { spam: 'Spam', harassment: 'Harassment', other: 'Other' };
const reason = value => typeof value === 'string' && Object.hasOwn(reasons, value);
const messageReportId = value => typeof value === 'string' && /^message_report_[a-f0-9]{64}$/.test(value);
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);

const podKey = value => typeof value === 'string' && /^pod_[A-Za-z0-9_-]{1,96}$/.test(value);
const memberKey = value => typeof value === 'string' && /^member_[A-Za-z0-9_-]{1,93}$/.test(value);
const podLabel = value => typeof value === 'string' && value.trim() && value.length <= 160
  && [...value].length <= 80 && !/[\p{Cc}\p{Cs}\u202A-\u202E\u2066-\u2069]/u.test(value);
const actor = row => hex(row.friendId) && podLabel(row.displayName);
const revision = value => Number.isSafeInteger(value) && value > 0;
function messageRequestsValid(data) {
  return exact(data, ['requests']) && Array.isArray(data.requests) && data.requests.length <= 49
    && data.requests.every(row => exact(row, ['friendId', 'displayName', 'podName', 'status', 'revision'])
      && hex(row.friendId) && podLabel(row.displayName) && podLabel(row.podName)
      && ['incoming', 'outgoing', 'accepted'].includes(row.status) && revision(row.revision))
    && new Set(data.requests.map(row => row.friendId)).size === data.requests.length;
}
function messageRequestValid(body) {
  if (!requestId(body?.requestId)) return false;
  if (body.action === 'request') return exact(body, ['action', 'podId', 'memberId', 'version', 'requestId'])
    && podKey(body.podId) && memberKey(body.memberId) && revision(body.version);
  return exact(body, ['action', 'friendId', 'revision', 'requestId']) && hex(body.friendId)
    && revision(body.revision) && ['accept', 'decline', 'cancel', 'disconnect', 'block'].includes(body.action);
}

const personalPostId = value => typeof value === 'string' && /^personal_post_[a-f0-9]{64}$/.test(value);
function permissionsValid(data) {
  return exact(data, ['permissions']) && Array.isArray(data.permissions) && data.permissions.length <= 49
    && data.permissions.every(row => exact(row, ['friendId', 'status', 'revision']) && hex(row.friendId)
      && ['incoming', 'outgoing', 'accepted'].includes(row.status) && revision(row.revision))
    && new Set(data.permissions.map(row => row.friendId)).size === data.permissions.length;
}
function permissionValid(body) {
  if (!requestId(body?.requestId) || !hex(body.friendId)) return false;
  if (body.action === 'invite') return exact(body, ['action', 'friendId', 'postId', 'requestId']) && personalPostId(body.postId);
  return exact(body, ['action', 'friendId', 'revision', 'requestId']) && revision(body.revision)
    && ['accept', 'remove', 'block'].includes(body.action);
}

function sourceValid(body) {
  if (exact(body, ['friendId'])) return hex(body.friendId);
  if (!exact(body, ['target', 'choiceToken']) || !hex(body.choiceToken)) return false;
  const target = body.target;
  return exact(target, ['kind', 'areaId', 'listingId', 'publicationRevision']) && target.kind === 'player'
    && validNearbyAreaId(target.areaId) && typeof target.listingId === 'string' && /^nl_[A-Za-z0-9_-]{1,64}$/.test(target.listingId)
    && Number.isSafeInteger(target.publicationRevision) && target.publicationRevision > 0;
}
function inboxValid(data) {
  return exact(data, ['receive', 'revision', 'conversations']) && policy(data)
    && Array.isArray(data.conversations) && data.conversations.length <= 49
    && data.conversations.every((row, i) => exact(row, ['friendId', 'displayName', 'updatedAt']) && actor(row) && time(row.updatedAt)
      && (!i || row.updatedAt <= data.conversations[i - 1].updatedAt))
    && new Set(data.conversations.map(row => row.friendId)).size === data.conversations.length;
}
function historyValid(data, expected) {
  if (!exact(data, ['friendId', 'displayName', 'canSend', 'sendToken', 'messages']) || !actor(data)
    || expected && expected !== data.friendId || typeof data.canSend !== 'boolean'
    || !(hex(data.sendToken) || data.sendToken === null && !data.canSend)
    || !Array.isArray(data.messages) || data.messages.length > 128 || data.messages.length === 128 && data.canSend) return false;
  return data.messages.every((row, i) => exact(row, ['messageId', 'mine', 'text', 'createdAt']) && hex(row.messageId)
    && typeof row.mine === 'boolean' && messageText(row.text) && time(row.createdAt)
    && (!i || row.createdAt >= data.messages[i - 1].createdAt))
    && new Set(data.messages.map(row => row.messageId)).size === data.messages.length;
}

const deckKey = id => typeof id === 'string' && /^deck_[A-Za-z0-9-]{1,80}$/.test(id);
const versioned = row => deckKey(row.deckId) && Number.isSafeInteger(row.revision) && row.revision > 0;
function canonical(text) {
  try { return normalizePrivateDeckList(text) === text; } catch { return false; }
}
function grants(data, friendId) {
  return exact(data, ['friendId', 'canShare', 'shareToken', 'incoming', 'outgoing']) && data.friendId === friendId
    && typeof data.canShare === 'boolean' && (data.canShare ? hex(data.shareToken) : data.shareToken === null)
    && (data.outgoing === null || exact(data.outgoing, ['shareId', 'deckId', 'revision'])
      && versioned(data.outgoing) && hex(data.outgoing.shareId))
    && (data.incoming === null || data.canShare && exact(data.incoming, ['shareId', 'text'])
      && hex(data.incoming.shareId) && canonical(data.incoming.text));
}

export function createPersonalMessagesRequest(options) {
  const transport = createPublicCardRequest(options, {
    route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL', messages,
    otherDefinitive: ['COMMUNITY_SOCIAL_LIMIT', 'GROUP_CONTENT_LIMIT'], resolveRetryConflict: true,
  });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    function snapshot(operation, body, watch, validate) {
      if (!watch?.signal || typeof watch.retire !== 'function') throw failure('INPUT');
      return call(operation, body, data => {
        if (!validate(data)) throw failure('UNAVAILABLE');
      }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
    }
    const write = (operation, body, field = 'saved') => call(operation, body, data => {
      if (!exact(data, [field]) || data[field] !== true) throw failure('UNAVAILABLE');
    }, true);
    return { ...handle,
      inbox: watch => snapshot('inbox', {}, watch, inboxValid),
      receiveSettings: watch => snapshot('inbox', { settingsOnly: true }, watch,
        data => inboxValid(data) && data.conversations.length === 0),
      messages(body, watch) {
        if (!sourceValid(body)) throw failure('INPUT');
        const { friendId } = body;
        return snapshot('messages', body, watch, data => historyValid(data, friendId));
      },
      messagePermissions: watch => snapshot('message-permissions', {}, watch, permissionsValid),
      messagePermission(body) {
        if (!permissionValid(body)) throw failure('INPUT');
        return write('message-permission', body);
      },
      messageRequests: watch => snapshot('message-requests', {}, watch, messageRequestsValid),
      messageRequest(body) {
        if (!messageRequestValid(body)) throw failure('INPUT');
        return write('message-request', body);
      },
      reportMessage(body) {
        if (!exact(body, ['friendId', 'messageId', 'reason', 'requestId']) || !hex(body.friendId)
          || !hex(body.messageId) || !reason(body.reason) || !requestId(body.requestId)) throw failure('INPUT');
        return write('message-report', body);
      },
      messageReviewer: () => call('message-reviewer', {}, data => {
        if (!exact(data, ['reviewer']) || typeof data.reviewer !== 'boolean') throw failure('UNAVAILABLE');
      }),
      messageQueue(offset) {
        if (!Number.isInteger(offset) || offset < 0 || offset > 6396 || offset % 6) throw failure('INPUT');
        return call('message-queue', { offset }, data => {
          if (!exact(data, ['items', 'more']) || !Array.isArray(data.items) || data.items.length > 6
            || typeof data.more !== 'boolean' || (data.more && offset === 6396)
            || !data.items.every(row => exact(row, ['reportId', 'reason']) && messageReportId(row.reportId) && reason(row.reason))
            || new Set(data.items.map(row => row.reportId)).size !== data.items.length) throw failure('UNAVAILABLE');
        });
      },
      messageReview(reportId, watch) {
        if (!messageReportId(reportId)) throw failure('INPUT');
        return snapshot('message-review', { reportId }, watch, data =>
          exact(data, ['reportId', 'reason', 'item']) && data.reportId === reportId && reason(data.reason)
          && exact(data.item, ['text', 'createdAt']) && messageText(data.item.text) && time(data.item.createdAt));
      },
      messageReviewed(body) {
        if (!exact(body, ['reportId', 'requestId']) || !messageReportId(body.reportId)
          || !requestId(body.requestId)) throw failure('INPUT');
        return call('message-reviewed', body, data => {
          if (!exact(data, ['state']) || data.state !== 'reviewed') throw failure('UNAVAILABLE');
        }, true);
      },
      sharedDecks: watch => snapshot('shared-decks', {}, watch, data => exact(data, ['shares'])
        && Array.isArray(data.shares) && data.shares.length <= 49
        && data.shares.every(row => exact(row, ['friendId', 'shareId', 'deckId', 'revision'])
          && hex(row.friendId) && hex(row.shareId) && versioned(row))
        && new Set(data.shares.map(row => row.friendId)).size === data.shares.length),
      deckShares(friendId, watch) {
        if (!hex(friendId)) throw failure('INPUT');
        return snapshot('deck-shares', { friendId }, watch, data => grants(data, friendId));
      },
      deckPreview(deckId, watch) {
        if (!deckKey(deckId)) throw failure('INPUT');
        return snapshot('deck-list', { deckId }, watch, data => exact(data, ['deckId', 'revision', 'text'])
          && data.deckId === deckId && versioned(data) && canonical(data.text));
      },
      shareDeck(body) {
        if (!hex(body?.friendId) || !(body.action === 'revoke'
          ? exact(body, ['action', 'friendId', 'shareId']) && hex(body.shareId)
          : body.action === 'share' && exact(body, ['action', 'friendId', 'shareToken', 'deckId', 'revision', 'requestId'])
            && hex(body.shareToken) && versioned(body) && typeof body.requestId === 'string'
            && /^[A-Za-z0-9_-]{8,100}$/.test(body.requestId))) throw failure('INPUT');
        return write('share-deck', body);
      },
      send(body) {
        if (!exact(body, ['friendId', 'sendToken', 'requestId', 'text']) || !hex(body.friendId) || !hex(body.sendToken)
          || !requestId(body.requestId)
          || !messageText(body.text)) throw failure('INPUT');
        return write('send', body);
      },
      receive(body) {
        if (!exact(body, ['receive', 'revision']) || !policy(body)) throw failure('INPUT');
        return write('receive', body);
      },
      block(body) {
        if (!exact(body, ['friendId', 'sendToken']) || !hex(body.friendId) || !hex(body.sendToken)) throw failure('INPUT');
        return write('block', body, 'blocked');
      },
    };
  } };
}

export function mountPersonalMessages({ root, handle, isCurrent = () => true, onBack, onUnavailable, source, loadDecks, podContacts, initialPage }) {
  const doc = root.ownerDocument;
  const panel = node('section', '', 'community-social');
  const status = node('p', '', 'social-status'), body = node('div', '', 'community-social');
  status.setAttribute('role', 'status');
  panel.append(status, body);
  root.append(panel);
  const invitation = exact(source, ['authorRef', 'postId']) && hex(source.authorRef) && personalPostId(source.postId)
    ? { friendId: source.authorRef, postId: source.postId } : null;
  let page = invitation ? 'invite' : podContacts && !source ? 'picker'
    : !source && ['requests', 'permissions'].includes(initialPage) ? initialPage : 'inbox';
  let selected = source && !invitation ? structuredClone(source) : null;
  let closed = false, writing = false, pending, watch, reconnectTimer, confirmation, draft = '', lastReconnect = 0;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  function button(label, run, style = 'secondary-action') {
    const el = node('button', label, style);
    el.type = 'button';
    el.addEventListener('click', () => {
      if (root.contains(el) && current() && !el.disabled && !writing) run();
    });
    return el;
  }
  function actions(...elements) {
    const row = node('div', '', 'social-actions');
    row.append(...elements);
    return row;
  }
  function clear() {
    clearTimeout(reconnectTimer);
    const old = watch;
    watch = confirmation = undefined;
    old?.abort();
    body.replaceChildren();
  }
  function close() {
    if (closed) return;
    closed = true;
    clear();
    draft = '';
    selected = pending = undefined;
    handle.close();
    panel.remove();
  }
  function unavailable() {
    if (closed) return;
    close();
    if (isCurrent()) onUnavailable?.();
  }
  function canClose() {
    if (writing) status.textContent = 'Wait for this action to finish.';
    else if (pending) status.textContent = 'Retry the action or leave without checking.';
    else if (draft.trim()) status.textContent = 'Send or discard the draft before leaving.';
    else return true;
    status.tabIndex = -1;
    status.focus();
    return false;
  }
  function back() {
    if (!current()) unavailable();
    else if (confirmation) confirmation();
    else if (canClose()) {
      if ((!source || invitation) && selected) { selected = null; void load(); }
      else if (page === 'requests' || page === 'permissions') { page = 'inbox'; void load(); }
      else onBack?.();
    }
    return true;
  }
  function discard() {
    return button('Discard draft', () => { draft = ''; void load('Draft discarded.'); }, 'text-action');
  }
  function disconnected(message) {
    clear();
    status.textContent = message;
    body.append(button('Refresh messages', () => load()));
    if (draft.trim()) body.append(discard());
  }
  // Revocation can precede the writer's commit. Remove the previous
  // snapshot now and retry once if the fresh read still races that commit.
  function reconnect(attempt) {
    clear();
    status.textContent = 'Checking messages…';
    reconnectTimer = setTimeout(() => {
      if (!current()) return unavailable();
      if (doc.hidden) return disconnected('Refresh to check access.');
      void load('', attempt);
    }, attempt * 100);
  }
  async function load(notice = '', attempt = 0) {
    clear();
    status.textContent = 'Checking messages…';
    const controller = new AbortController();
    watch = controller;
    let displayed = false;
    const retire = () => {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      // Clear immediately on any revocation. A failed or repeatedly closed
      // stream must not trigger an unlimited reconnect loop.
      const now = Date.now();
      if (displayed && !doc.hidden && now - lastReconnect > 1000) {
        lastReconnect = now;
        reconnect(1);
      } else disconnected('Messages changed or disconnected. Refresh to check access.');
    };
    try {
      if (!await handle.opened || !current()) return unavailable();
      if (watch !== controller) return;
      const options = { signal: controller.signal, retire };
      let result;
      if (selected) result = await handle.messages(selected, options);
      else if (page === 'requests') result = await handle.messageRequests(options);
      else if (page === 'permissions' || page === 'invite') {
        result = await handle.messagePermissions(options);
        if (page === 'invite' && watch === controller && current()) {
          const { receive } = await handle.receiveSettings(options);
          result = { ...result, receive };
        }
      } else result = page === 'picker' ? await handle.receiveSettings(options) : await handle.inbox(options);
      if (watch !== controller) return;
      if (!current()) return unavailable();
      status.textContent = notice;
      if (selected) {
        selected = { friendId: result.friendId };
        conversation(result);
      } else if (page === 'picker') picker(result.receive);
      else if (page === 'requests') requests(result.requests);
      else if (page === 'permissions' || page === 'invite') permissions(result);
      else inbox(result);
      displayed = true;
    } catch (error) {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      if (attempt === 1 && error.status === 409 && !doc.hidden) return reconnect(2);
      disconnected(error.message || messages.UNAVAILABLE);
    }
  }
  async function save(operation, input) {
    if (!current() || writing || pending && input) return;
    writing = true;
    clear();
    status.textContent = operation === 'send' ? 'Sending…' : 'Saving…';
    try {
      if (pending) await handle.retry();
      else await handle[operation](input);
    } catch (error) {
      writing = false;
      if (!current()) return unavailable();
      if (handle.hasUncertain()) {
        pending = operation;
        status.textContent = messages.UNKNOWN;
        body.append(actions(button('Retry same action', () => save(operation)), button('Leave without checking', () => {
          close();
          onBack?.();
        }, 'text-action')));
      } else {
        pending = undefined;
        await load(error.code === 'COMMUNITY_SOCIAL_BLOCK_FULL' ? error.message
          : operation === 'messagePermission' ? 'Could not change message permission. Check your messages and settings.'
          : operation === 'messageRequest' ? 'That change wasn’t saved. Check your message requests and settings.'
          : error.message || messages.UNAVAILABLE);
      }
      return;
    }
    writing = false;
    pending = undefined;
    if (!current()) return unavailable();
    if (operation === 'messagePermission') return load(input?.action === 'block' ? 'Player blocked.' : 'Message permissions updated.');
    if (operation === 'messageRequest') {
      if (page === 'picker') { page = 'inbox'; return load('Message request sent.'); }
      return load('Message requests updated.');
    }
    if (operation === 'reportMessage') return load('Message reported.');
    if (operation === 'messageReviewed') return load('Report marked reviewed.');
    if (operation === 'shareDeck') return load('Deck sharing updated.');
    draft = '';
    await load(operation === 'send' ? 'Sent.' : operation === 'block' ? 'Player blocked.' : 'Message preference saved.');
  }
  function inbox({ conversations, receive, revision }) {
    const settings = node('form', '', 'social-compose');
    const label = node('label', 'Who can message you?'), select = node('select');
    select.autocomplete = 'off';
    for (const [value, title] of Object.entries(policies)) {
      const option = node('option', title); option.value = value; select.append(option);
    }
    select.value = receive;
    label.append(select);
    const update = node('button', 'Save preference', 'secondary-action');
    update.type = 'submit'; update.disabled = true;
    select.addEventListener('change', () => { update.disabled = select.value === receive; });
    settings.addEventListener('submit', event => {
      event.preventDefault();
      if (root.contains(settings) && !update.disabled) void save('receive', { receive: select.value, revision });
    });
    settings.append(label, node('small', 'Pod requests and invitations from public posts require your acceptance. Stricter settings end both kinds of permission.'), update);
    body.append(settings);
    body.append(actions(button('Message requests', () => { page = 'requests'; void load(); }),
      button('Message permissions', () => { page = 'permissions'; void load(); })));
    if (loadDecks) body.append(button('Manage shared decks', () => deckAccess()));
    // An unavailable reviewer check never delays a player's private inbox.
    const controller = watch;
    handle.messageReviewer().then(({ reviewer }) => {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      if (reviewer) settings.append(button('Review message reports', () => reviews(0)));
    }).catch(() => { if (watch === controller && !current()) unavailable(); });
    body.append(node('h4', 'Conversations'));
    if (!conversations.length) body.append(node('p', 'Start a conversation from Friends or a mutual match in Nearby.'));
    for (const { friendId, displayName, updatedAt } of conversations) {
      const open = button(displayName, () => { selected = { friendId }; void load(); });
      open.append(node('small', new Date(updatedAt).toLocaleString()));
      body.append(open);
    }
    body.append(button('Refresh messages', () => load(), 'text-action'));
  }
  function permissions({ permissions, receive }) {
    const fromPost = page === 'invite';
    const rows = fromPost ? permissions.filter(row => row.friendId === invitation.friendId) : permissions;
    const name = friendId => 'Player ' + friendId.slice(0, 8);
    const change = (action, target) => save('messagePermission', { action, ...target, requestId: doc.defaultView.crypto.randomUUID() });
    if (fromPost && !rows.length) {
      body.append(node('h4', 'Invite ' + name(invitation.friendId) + ' to chat?'));
      if (receive !== 'matches') {
        body.append(node('p', 'Your message settings turn off invitations.'), button('Go back', back));
        return;
      }
      body.append(node('p', 'This sends an invitation without a message. If the author accepts, either of you can start a private chat.'),
        node('p', 'This permission lasts even if the post is deleted. You can remove it in Message permissions.'),
        actions(button('Cancel', back), button('Send invitation', () => change('invite', invitation), 'primary-action')));
      return;
    }
    body.append(actions(node('h4', 'Message permissions'), button(fromPost ? 'Go back' : 'Back to messages', back, 'text-action')),
      node('p', 'These invitations started from public posts. Acceptance lets either player message the other. Friendship and Pod requests are separate.'));
    if (!rows.length) body.append(node('p', 'No invitations or approved chats.'));
    for (const { friendId, status, revision } of rows) {
      const card = node('article', '', 'social-post'), controls = actions();
      const target = { friendId, revision };
      card.append(node('strong', name(friendId)), node('small', { incoming: 'Received', outgoing: 'Sent', accepted: 'Accepted' }[status]), controls);
      if (status === 'incoming') controls.append(button('Accept', () => change('accept', target)));
      if (status === 'accepted') controls.append(button('Message', () => { selected = { friendId }; void load(); }));
      const label = { incoming: 'Decline', outgoing: 'Cancel invitation', accepted: 'Remove permission' }[status];
      controls.append(button(label, () => {
        confirmation = () => load();
        const detail = status === 'incoming' ? 'This player won’t be able to invite you again.'
          : status === 'outgoing' ? 'The player will no longer be able to accept this invitation.'
          : 'Past messages remain available. Friends, mutual matches and approved Pod contacts may still message each other.';
        body.replaceChildren(node('h4', label + ' · ' + name(friendId) + '?'), node('p', detail),
          actions(button('Go back', confirmation), button('Confirm', () => change('remove', target))));
      }));
      if (status === 'incoming') controls.append(button('Block player', () => {
        confirmation = () => load();
        body.replaceChildren(node('h4', 'Block ' + name(friendId) + '?'),
          node('p', 'This stops contact and matching in both directions. Past messages stay available for reporting.'),
          actions(button('Go back', confirmation), button('Confirm block', () => change('block', target))));
      }, 'text-action'));
      body.append(card);
    }
  }
  function changeRequest(action, target) {
    void save('messageRequest', { action, ...target, requestId: doc.defaultView.crypto.randomUUID() });
  }
  function picker(receive) {
    const { podId, name, members, version } = podContacts;
    if (!podKey(podId) || !revision(version) || !podLabel(name) || !Array.isArray(members)
      || !members.every(row => memberKey(row?.id) && podLabel(row.name))
      || new Set(members.map(row => row.id)).size !== members.length) return unavailable();
    body.append(node('h4', 'Request to message · ' + name));
    if (receive !== 'matches') {
      body.append(node('p', 'Your message settings turn off Pod requests.'),
        button('Message settings', () => { page = 'inbox'; void load(); }));
      return;
    }
    if (!members.length) {
      body.append(node('p', 'No other active members in this Pod.'));
      return;
    }
    const group = node('div', '', 'social-compose'), label = node('label', 'Pod member'), select = node('select');
    const blank = node('option', 'Choose a member');
    blank.value = '';
    select.autocomplete = 'off';
    select.append(blank);
    const key = text => text.normalize('NFKC').trim().toLowerCase();
    const labels = members.map(row => {
      const duplicate = members.some(other => other.id !== row.id && key(other.name) === key(row.name));
      if (!duplicate) return row.name;
      return revision(row.rank) ? row.name + ' · #' + row.rank + ' in Pod' : null;
    });
    const choices = new Set();
    members.forEach((row, index) => {
      const title = labels[index];
      if (!title || labels.some((other, i) => i !== index && other && key(title) === key(other))) return;
      choices.add(row.id);
      const option = node('option', title); option.value = row.id; select.append(option);
    });
    if (choices.size < members.length) group.append(node('p', 'Members with indistinguishable names are hidden. Check Pod standings before requesting.'));
    label.append(select);
    const send = button('Send message request', () => {
      if (choices.has(select.value)) changeRequest('request', { podId, version, memberId: select.value });
    }, 'primary-action');
    send.disabled = true;
    select.addEventListener('change', () => { send.disabled = !choices.has(select.value); });
    group.append(label, node('p', 'They will see your member name and the Pod name. You can write a message after they accept.'), send);
    body.append(group);
  }
  function requests(rows) {
    body.append(actions(node('h4', 'Message requests'), button('Back to messages', back, 'text-action')),
      node('p', 'Accept to allow private messages through this Pod. Friendship and deck sharing are separate.'));
    if (!rows.length) body.append(node('p', 'No current requests or accepted Pod contacts.'));
    for (const row of rows) {
      const { friendId, revision, displayName, podName } = row;
      const change = action => changeRequest(action, { friendId, revision });
      const card = node('article', '', 'social-post');
      const controls = actions();
      const title = { incoming: 'Received', outgoing: 'Sent', accepted: 'Accepted' }[row.status];
      card.append(node('strong', displayName), node('small', podName + ' · ' + title), controls);
      if (row.status === 'incoming') controls.append(button('Accept', () => change('accept')), button('Decline', () => change('decline')));
      if (row.status === 'outgoing') controls.append(button('Cancel request', () => change('cancel')));
      if (row.status === 'accepted') controls.append(button('Message', () => { selected = { friendId }; void load(); }),
        button('Disconnect', () => confirm('disconnect', 'End this Pod permission? Existing messages stay available. Friends and matches may still message you.')));
      function confirm(action, text) {
        confirmation = () => load();
        body.replaceChildren(node('strong', displayName), node('p', text),
          actions(button('Cancel', confirmation), button(action === 'block' ? 'Confirm block' : 'Confirm disconnect', () => change(action))));
      }
      controls.append(button('Block player', () => confirm('block', 'Block contact both ways? Past messages remain available.'), 'text-action'));
      body.append(card);
    }
  }
  function report(friendId, message) {
    const form = node('div', '', 'social-compose');
    const label = node('label', 'Reason'), select = node('select');
    for (const [value, title] of Object.entries({ '': 'Choose a reason', ...reasons })) {
      const option = node('option', title); option.value = value; select.append(option);
    }
    select.autocomplete = 'off';
    label.append(select);
    const confirm = button('Confirm report', () => {
      if (!reason(select.value)) return;
      void save('reportMessage', { friendId, messageId: message.messageId, reason: select.value,
        requestId: doc.defaultView.crypto.randomUUID() });
    }, 'primary-action');
    confirm.disabled = true;
    select.addEventListener('change', () => { confirm.disabled = !reason(select.value); });
    const excerpt = node('article', '', 'social-post');
    excerpt.append(node('small', new Date(message.createdAt).toLocaleString()), node('p', message.text, 'pod-group-text'));
    confirmation = () => load();
    form.append(node('h4', 'Report this message?'), excerpt, label,
      node('p', 'Private message reviewers can see this message, its time and your reason. They won’t see the rest of the conversation.'),
      actions(button('Cancel', () => load()), confirm));
    status.textContent = '';
    body.replaceChildren(form);
    select.focus();
  }
  async function reviews(offset, entry) {
    clear();
    const controller = new AbortController();
    watch = controller;
    confirmation = entry ? () => reviews(offset) : () => load();
    const retire = () => {
      if (watch === controller) disconnected('Message reports changed. Refresh to check access.');
    };
    status.textContent = 'Checking reports…';
    body.append(button(entry ? 'Back to reports' : 'Back to messages', confirmation, 'text-action'));
    try {
      if (entry) {
        const { item, reason } = await handle.messageReview(entry.reportId, { signal: controller.signal, retire });
        if (watch !== controller) return;
        if (!current()) return unavailable();
        if (entry.reason !== reason) return retire();
        const excerpt = node('article', '', 'social-post');
        excerpt.append(node('strong', reasons[reason]), node('small', new Date(item.createdAt).toLocaleString()),
          node('p', item.text, 'pod-group-text'));
        body.append(excerpt, node('p', 'Marking reviewed closes this report. The message stays in the conversation.'),
          button('Mark reviewed', () => save('messageReviewed', { reportId: entry.reportId,
            requestId: doc.defaultView.crypto.randomUUID() })));
      } else {
        const { items, more } = await handle.messageQueue(offset);
        if (watch !== controller) return;
        if (!current()) return unavailable();
        body.append(node('h4', 'Private message reports'));
        if (!items.length) body.append(node('p', 'No pending reports here.'));
        items.forEach((row, index) => body.append(button('Open report ' + (offset + index + 1) + ' · ' + reasons[row.reason],
          () => reviews(offset, row))));
        if (offset) body.append(button('Previous reports', () => reviews(offset - 6)));
        if (more) body.append(button('Next reports', () => reviews(offset + 6)));
      }
      status.textContent = '';
    } catch { retire(); }
  }
  // Use the conversation's watch for every child read. Losing any one
  // permission removes the list, its preview and all action buttons together.
  async function deckAccess(peer) {
    const controller = watch;
    const active = () => controller === watch && current();
    const retire = () => {
      if (watch === controller) disconnected('Deck access changed. Refresh to check again.');
    };
    const options = { signal: controller.signal, retire };
    confirmation = () => load();
    const heading = peer ? 'Deck lists with ' + peer.displayName : 'Manage shared decks';
    function show(...items) {
      body.replaceChildren(actions(node('strong', heading), button('Back to messages', () => load(), 'text-action')), ...items);
    }
    function list(text) {
      const article = node('article', '', 'social-post');
      article.append(node('p', text, 'pod-group-text'));
      return article;
    }
    function revoke(friendId, { shareId, revision }, name) {
      return actions(node('span', name + ' · Version ' + revision),
        button('Revoke access', () => save('shareDeck', { action: 'revoke', friendId, shareId })));
    }
    async function preview({ deckId, listRevision, name }, shareToken, library) {
      show(node('p', 'Checking saved list…'));
      try {
        const { revision, text } = await handle.deckPreview(deckId, options);
        if (!active()) return;
        if (revision !== listRevision || !library.isCurrent()) return retire();
        show(node('h4', name + ' · Version ' + revision), node('p', 'Only the card list below will be shared.'), list(text),
          node('p', 'Share this version with ' + peer.displayName + '? Editing the list or ending the match stops access. They may keep a copy.'),
          actions(button('Cancel', () => load()), button('Confirm share', () => {
            if (!library.isCurrent()) return retire();
            void save('shareDeck', { action: 'share', friendId: peer.friendId, shareToken, deckId, revision,
              requestId: doc.defaultView.crypto.randomUUID() });
          }, 'primary-action')));
      } catch { retire(); }
    }
    async function choose(token) {
      show(node('p', 'Checking My Decks…'));
      try {
        const library = await loadDecks(options);
        if (!active()) return;
        if (!library.isCurrent()) return retire();
        const saved = library.decks.filter(row => !row.archived && row.hasList === true && row.listRevision > 0 && deckKey(row.deckId))
          .map(row => ({ ...row, name: row.name?.trim() || row.commanderName?.trim() || 'Deck' }));
        show(node('p', saved.length ? 'Choose a list to preview before sharing.' : 'Save a private deck list first.'),
          ...saved.map(row => button('Preview ' + row.name, () => preview(row, token, library))));
      } catch { retire(); }
    }
    status.textContent = '';
    show(node('p', 'Checking deck access…'));
    try {
      if (!peer) {
        const { shares } = await handle.sharedDecks(options);
        if (!active()) return;
        show(node('p', shares.length ? 'Previous permissions may remain after access ends. Revoking cannot remove copies.' : 'No shared decks.'),
          ...shares.map(row => revoke(row.friendId, row, 'Player ' + row.friendId.slice(0, 8))));
        return;
      }
      const { canShare, shareToken, outgoing, incoming } = await handle.deckShares(peer.friendId, options);
      if (!active()) return;
      show();
      if (!canShare) body.append(node('p', 'Full deck lists require a current mutual match.'));
      if (outgoing) body.append(node('p', 'Previous permission may no longer give access. Revoke before sharing a new version. Players may keep copies.'),
        revoke(peer.friendId, outgoing, 'Your list'));
      else if (canShare) body.append(button('Choose a deck list', () => choose(shareToken)));
      if (incoming) {
        const details = node('details');
        details.append(node('summary', 'View list from ' + peer.displayName), list(incoming.text));
        body.append(details);
      }
    } catch { retire(); }
  }
  function conversation({ friendId, displayName, canSend, sendToken, messages: rows }) {
    const header = node('div', '', 'social-actions');
    function controls() {
      confirmation = undefined;
      header.replaceChildren(node('strong', displayName), button('Refresh messages', () => load(), 'text-action'));
      if (loadDecks) header.append(button('Deck lists', () => deckAccess({ friendId, displayName })));
      if (sendToken) header.append(button('Block player', () => {
        confirmation = controls;
        const cancel = button('Cancel', controls);
        header.replaceChildren(node('p', 'Block ' + displayName + '? Contact stops both ways. Past messages remain available.'
          + (draft.trim() ? ' Your unsent draft will be discarded.' : '')), cancel,
        button('Confirm block', () => save('block', { friendId, sendToken })));
        cancel.focus();
      }, 'text-action'));
    }
    controls();
    body.append(header);
    const history = node('div', '', 'nearby-messages social-post');
    for (const message of rows) {
      const article = node('article');
      article.append(node('strong', message.mine ? 'You' : displayName),
        node('small', new Date(message.createdAt).toLocaleString()), node('p', message.text, 'pod-group-text'));
      if (!message.mine) article.append(button('Report', () => report(friendId, message), 'text-action'));
      history.append(article);
    }
    if (!rows.length) history.append(node('p', 'No messages yet.'));
    body.append(history);
    if (!canSend) {
      body.append(node('p', rows.length >= 128 ? 'This conversation has reached its 128-message limit.' :
        'Sending is unavailable. You can still read past messages.'));
      if (!draft.trim()) return;
    }
    const form = node('form', '', 'social-compose');
    const label = node('label', canSend ? 'Private message' : 'Your unsent draft'), field = node('textarea');
    field.readOnly = !canSend; field.rows = 3; field.maxLength = 500;
    field.autocomplete = 'off'; field.value = draft;
    label.append(field);
    const count = node('small'), submit = node('button', 'Send', 'primary-action');
    submit.type = 'submit';
    const remove = discard();
    function update() {
      draft = field.value;
      count.textContent = draft.length + ' / 500';
      remove.hidden = !draft;
      submit.disabled = !canSend || draft.length > 500 || !messageText(draft.trim());
      if (canSend && draft.trim() && submit.disabled) count.textContent += ' · Use plain text up to 500 characters.';
    }
    field.addEventListener('input', () => { if (current() && root.contains(form)) update(); });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!current() || !root.contains(form) || !canSend || confirmation) return;
      update();
      if (!submit.disabled) void save('send', { friendId, sendToken, text: draft.trim(), requestId: doc.defaultView.crypto.randomUUID() });
    });
    update();
    form.append(label, count, canSend ? actions(submit, remove) : remove);
    body.append(form);
  }
  return { ready: load(), close, back, canClose };
}
