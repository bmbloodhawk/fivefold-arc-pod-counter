import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=7';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';
import { validNearbyAreaId } from './nearby-areas.mjs?v=2';

const messages = {
  AUTH: 'Sign in to open your messages.', STALE: 'Your account changed. Reopen your messages.',
  BUSY: 'Finish the current action first.', INPUT: 'Check the message and try again.',
  CONFLICT: 'This conversation changed. Check it again before continuing.',
  UNKNOWN: 'The change may have been saved. Retry the same action to check.',
  UNAVAILABLE: 'Messages are unavailable. Please try again.',
};
const failure = key => Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
const policies = { matches: 'Friends and mutual matches', friends: 'Friends only', off: 'No one' };
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const actor = row => hex(row.friendId) && typeof row.displayName === 'string' && row.displayName.trim()
  && row.displayName.length <= 64 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(row.displayName);
const messageText = text => typeof text === 'string' && !!text && text.trim() === text && text.length <= 500
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text.replaceAll('\n', ''));
const policy = body => typeof body.receive === 'string' && Object.hasOwn(policies, body.receive)
  && Number.isSafeInteger(body.revision) && body.revision >= 0;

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
      messages(body, watch) {
        if (!sourceValid(body)) throw failure('INPUT');
        const { friendId } = body;
        return snapshot('messages', body, watch, data => historyValid(data, friendId));
      },
      send(body) {
        if (!exact(body, ['friendId', 'sendToken', 'requestId', 'text']) || !hex(body.friendId) || !hex(body.sendToken)
          || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(body.requestId)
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

export function mountPersonalMessages({ root, handle, isCurrent = () => true, onBack, onUnavailable, source }) {
  const doc = root.ownerDocument;
  const panel = node('section', '', 'community-social');
  const status = node('p', '', 'social-status'), body = node('div', '', 'community-social');
  status.setAttribute('role', 'status');
  panel.append(status, body);
  root.append(panel);
  let selected = source ? structuredClone(source) : null;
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
      if (!source && selected) { selected = null; void load(); }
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
      const result = await (selected ? handle.messages(selected, options) : handle.inbox(options));
      if (watch !== controller) return;
      if (!current()) return unavailable();
      status.textContent = notice;
      if (selected) {
        selected = { friendId: result.friendId };
        conversation(result);
      } else inbox(result);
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
        await load(error.message || messages.UNAVAILABLE);
      }
      return;
    }
    writing = false;
    pending = undefined;
    draft = '';
    if (!current()) return unavailable();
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
    settings.append(label, update);
    body.append(settings, node('h4', 'Conversations'));
    if (!conversations.length) body.append(node('p', 'Start a conversation from Friends or a mutual match in Nearby.'));
    for (const { friendId, displayName, updatedAt } of conversations) {
      const open = button(displayName, () => { selected = { friendId }; void load(); });
      open.append(node('small', new Date(updatedAt).toLocaleString()));
      body.append(open);
    }
    body.append(button('Refresh messages', () => load(), 'text-action'));
  }
  function conversation({ friendId, displayName, canSend, sendToken, messages: rows }) {
    const header = node('div', '', 'social-actions');
    function controls() {
      confirmation = undefined;
      header.replaceChildren(node('strong', displayName), button('Refresh messages', () => load(), 'text-action'));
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
