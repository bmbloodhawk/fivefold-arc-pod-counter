import { createPublicCardRequest, exactPublicObject as exact } from './public-card-request.mjs?v=10';
import { readPrivateSnapshot } from './community-snapshot.mjs?v=1';

const messages = {
  AUTH: 'Sign in to use reports.', STALE: 'Your account changed. Reopen Community.',
  BUSY: 'Finish the current action first.', INPUT: 'Check the report and try again.',
  CONFLICT: 'This report or item changed. Refresh to check.',
  UNKNOWN: 'The action may have worked. Retry the same action to check.',
  UNAVAILABLE: 'This report is unavailable.',
};
const reasons = { spam: 'Spam', harassment: 'Harassment', other: 'Other' };
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
const ref = value => valid(value, /^[a-f0-9]{64}$/);
const reportId = value => valid(value, /^personal_report_[a-f0-9]{64}$/);
const requestId = value => valid(value, /^[a-zA-Z0-9_-]{8,100}$/);
const reason = value => typeof value === 'string' && Object.hasOwn(reasons, value);
const time = value => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const content = row => typeof row?.text === 'string' && row.text.length <= 500 && row.text.trim()
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(row.text.replaceAll('\n', '')) && time(row.createdAt);
const source = value => ref(value?.authorRef) && valid(value.postId, /^personal_post_[a-f0-9]{64}$/);
const summaryFields = ['reportId', 'reason', 'submittedAt', 'pendingHide'];
const summary = row => reportId(row.reportId) && reason(row.reason) && time(row.submittedAt) && typeof row.pendingHide === 'boolean';
function check(ok, key = 'UNAVAILABLE') {
  if (!ok) throw Object.assign(new Error(messages[key]), { code: 'COMMUNITY_SOCIAL_' + key });
}

export function createCommunityPersonalModerationRequest(options) {
  const transport = createPublicCardRequest(options, { route: '/api/community/social', prefix: 'COMMUNITY_SOCIAL',
    messages, resolveRetryConflict: true, otherDefinitive: ['COMMUNITY_SOCIAL_LIMIT'] });
  return { close: transport.close, open() {
    const { call, ...handle } = transport.open();
    return { ...handle,
      report(body) {
        const reply = Object.hasOwn(body ?? {}, 'replyId');
        check(exact(body, ['authorRef', 'postId', ...(reply ? ['replyId'] : []), 'reason', 'requestId'])
          && source(body) && (!reply || ref(body.replyId)) && reason(body.reason) && requestId(body.requestId), 'INPUT');
        return call('report', body, data => check(exact(data, ['saved']) && data.saved === true), true);
      },
      reviewer: () => call('reviewer', {}, data => check(exact(data, ['reviewer']) && typeof data.reviewer === 'boolean')),
      queue(offset = 0) {
        check(Number.isInteger(offset) && offset >= 0 && offset <= 1194 && offset % 6 === 0, 'INPUT');
        return call('queue', { offset }, data => check(exact(data, ['items', 'more']) && typeof data.more === 'boolean'
          && Array.isArray(data.items) && data.items.length <= 6 && (!data.more || offset < 1194)
          && data.items.every(item => exact(item, summaryFields) && summary(item))
          && new Set(data.items.map(item => item.reportId)).size === data.items.length));
      },
      review(id, watch) {
        check(reportId(id) && watch?.signal && typeof watch.retire === 'function', 'INPUT');
        return call('review', { reportId: id }, data => {
          check(exact(data, [...summaryFields, 'kind', 'item', 'canHide', 'canDecline']) && summary(data)
            && data.reportId === id && ['post', 'reply'].includes(data.kind)
            && (data.item === null || exact(data.item, ['text', 'createdAt']) && content(data.item))
            && typeof data.canHide === 'boolean'
            && (data.pendingHide ? data.canDecline === !data.canHide
              : data.canDecline === true && data.canHide === (data.item !== null)));
        }, false, { signal: watch.signal, read: response => readPrivateSnapshot(response, watch) });
      },
      decide(body) {
        check(exact(body, ['reportId', 'action', 'requestId']) && reportId(body.reportId)
          && ['hide', 'decline'].includes(body.action) && requestId(body.requestId), 'INPUT');
        const state = body.action === 'hide' ? 'hidden' : 'declined';
        return call('decide', body, data => check(exact(data, ['state']) && data.state === state), true);
      },
    };
  } };
}

export function mountPersonalModeration({ root, handle, post, reply, isCurrent = () => true, onBack, onUnavailable }) {
  const doc = root.ownerDocument;
  const reporting = post !== undefined || reply !== undefined;
  let closed = false, writing = false, pending, offset = 0, watch, stepBack, generation = 0;
  const current = () => !closed && isCurrent() && handle.isCurrent();
  function node(tag, text, style) {
    const el = doc.createElement(tag);
    if (text) el.textContent = text;
    if (style) el.className = style;
    return el;
  }
  const panel = node('section', '', 'community-social'), status = node('p', '', 'social-status');
  const body = node('div', '', 'community-social');
  status.setAttribute('role', 'status'); status.tabIndex = -1;
  panel.append(status, body); root.append(panel);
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
  function reset(message = '') {
    generation++;
    const old = watch;
    watch = stepBack = undefined;
    old?.abort();
    status.textContent = message;
    body.replaceChildren();
  }
  function close() {
    if (closed) return;
    closed = true;
    reset(); pending = post = reply = undefined;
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
    status.textContent = writing ? 'Wait for the action to finish.' : 'Retry the same action or leave without checking.';
    status.focus();
    return false;
  }
  function back() {
    if (!current()) unavailable();
    else if (canClose()) {
      if (stepBack) stepBack();
      else onBack?.();
    }
    return true;
  }
  function quote(item) {
    body.append(node('p', new Date(item.createdAt).toLocaleString(), 'social-post-meta'),
      node('blockquote', item.text, 'pod-group-text'));
  }
  function form() {
    const item = reply ?? post;
    if (!source(post) || post.audience !== 'public' || item?.mine !== false || !content(item)
      || reply !== undefined && !ref(reply?.replyId)) return unavailable();
    const target = { postId: post.postId, authorRef: post.authorRef, ...(reply ? { replyId: reply.replyId } : {}) };
    body.append(node('h4', 'Report public ' + (reply ? 'reply' : 'post')));
    quote(item);
    const label = node('label', 'Reason', 'select-field'), select = node('select');
    select.autocomplete = 'off';
    for (const [key, title] of [['', 'Choose a reason'], ...Object.entries(reasons)]) {
      const option = node('option', title);
      option.value = key; select.append(option);
    }
    select.value = '';
    label.append(select);
    const send = button('Send report', () => {
      if (reason(select.value)) void write('report', { ...target, reason: select.value });
    });
    send.disabled = true;
    select.addEventListener('change', () => { send.disabled = !reason(select.value); });
    body.append(label, node('p', 'Only authorized reviewers see the report. They can check the reported item without seeing who reported it. Reporting does not hide it.'),
      send, button('Cancel', back, 'text-action'));
  }
  async function write(operation, input) {
    if (writing || !current()) return;
    writing = true;
    reset('Saving…');
    try {
      const result = pending ? await handle.retry()
        : await handle[operation]({ ...input, requestId: doc.defaultView.crypto.randomUUID() });
      pending = undefined; writing = false;
      if (!current()) return unavailable();
      if (operation === 'report') {
        status.textContent = 'Report sent privately.';
        body.append(button('Done', back));
      } else {
        offset = 0;
        await queue(result.state === 'hidden' ? 'Item hidden.' : 'Report declined.');
      }
    } catch {
      writing = false;
      if (!current()) return unavailable();
      pending = handle.hasUncertain();
      if (pending) {
        status.textContent = messages.UNKNOWN;
        body.append(button('Retry same action', () => write(operation, input)),
          button('Leave without checking', () => { pending = undefined; onBack?.(); }, 'text-action'));
      } else {
        status.textContent = operation === 'report' ? 'Could not send this report. Reopen the discussion to check the item.'
          : 'Could not confirm the decision. Refresh reports to check.';
        body.append(operation === 'report' ? button('Back to discussion', back) : button('Refresh reports', () => queue()));
      }
    }
  }
  async function queue(message = '') {
    reset('Checking reports…');
    const active = generation;
    try {
      const data = await handle.queue(offset);
      if (active !== generation) return;
      if (!current()) return unavailable();
      status.textContent = message;
      if (!data.items.length) body.append(node('p', offset || data.more ? 'No open reports on this page.' : 'No open reports.'));
      for (const row of data.items) {
        const title = reasons[row.reason] + ' · ' + new Date(row.submittedAt).toLocaleString();
        body.append(button((row.pendingHide ? 'Pending hide · ' : '') + title, () => review(row)));
      }
      if (offset) body.append(button('Previous reports', () => { offset -= 6; queue(); }));
      if (data.more) body.append(button('Next reports', () => { offset += 6; queue(); }));
      body.append(button('Refresh reports', () => queue(), 'text-action'));
    } catch {
      if (active !== generation) return;
      if (!current()) return unavailable();
      status.textContent = 'Could not check reports.';
      body.append(button('Refresh reports', () => queue()));
    }
  }
  async function review(row) {
    reset('Checking reported item…');
    stepBack = () => queue();
    const controller = watch = new AbortController();
    function retire() {
      if (watch !== controller) return;
      if (!current()) return unavailable();
      reset('The item changed or disconnected. Reopen it to check access.');
      stepBack = () => queue();
      body.append(button('Back to reports', back));
    }
    try {
      const data = await handle.review(row.reportId, { signal: controller.signal, retire });
      if (watch !== controller) return;
      if (!current()) return unavailable();
      if (data.reportId !== row.reportId || data.reason !== row.reason || data.submittedAt !== row.submittedAt) return retire();
      status.textContent = '';
      const hide = data.pendingHide ? 'Finish hide' : 'Hide ' + data.kind;
      function show(confirm) {
        body.replaceChildren(node('h4', 'Reported public ' + data.kind), node('p', reasons[data.reason]));
        stepBack = confirm ? () => show() : () => queue();
        if (data.item) quote(data.item);
        else body.append(node('p', data.pendingHide && data.canHide ? 'Already hidden. Finish recording the decision.' : 'Item no longer available.'));
        if (data.canHide) body.append(node('p', data.kind === 'post'
          ? 'Hiding this post also hides its discussion.' : 'Hiding this reply also hides replies beneath it. The original post stays visible.'));
        if (confirm) {
          const cancel = button('Cancel', () => show());
          body.append(node('p', confirm === 'hide' ? 'Confirm this action for the item above?' : 'Close this report without hiding anything?'),
            cancel, button(confirm === 'hide' ? 'Confirm ' + hide.toLowerCase() : 'Confirm decline',
              () => write('decide', { reportId: data.reportId, action: confirm }), 'primary-action'));
          cancel.focus();
        } else {
          if (data.canHide) body.append(button(hide, () => show('hide')));
          if (data.canDecline) body.append(button('Decline report', () => show('decline')));
          body.append(button('Back to reports', back, 'text-action'));
        }
      }
      show();
    } catch { retire(); }
  }
  const ready = (async () => {
    try {
      if (!await handle.opened || !current()) return unavailable();
      if (reporting) return form();
      const result = await handle.reviewer();
      if (!current() || !result.reviewer) return unavailable();
      await queue();
    } catch { unavailable(); }
  })();
  return { ready, close, back, canClose };
}
