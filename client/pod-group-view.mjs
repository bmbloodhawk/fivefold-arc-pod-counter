import { watchOlderBoundary, HISTORY_OPEN_SIZE, HISTORY_BATCH_SIZE, HISTORY_WINDOW_PAGES } from './pod-history-loading.mjs?v=4';
import { createPodReplies } from './pod-replies-view.mjs?v=6';
import { podReportKinds, podReportReasons } from './pod-report-values.mjs?v=3';
import { createGameStoryComposer, renderGameStory } from './pod-game-story.mjs?v=5';
import { createDeckFieldNoteComposer } from './pod-deck-note-composer.mjs?v=2';
import { createPersonalMomentComposer } from './pod-moment-composer.mjs?v=3';
import { attendanceSlots, attendanceParticipant, guestSeatReference } from './pod-attendance-values.mjs?v=3';

import { createPodFriendlyChallengesView } from './pod-friendly-challenges-view.mjs?v=8';
import { blockListFullMessage } from './public-card-request.mjs?v=6';

const mounted = new WeakMap();
let composerSequence = 0;
const places = { 'public-venue': 'Public venue or club', 'private-area': 'General area', remote: 'Remote service' };
function formatter(zone) {
  if (typeof zone !== 'string' || !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(zone)) {
    throw new Error('Enter an IANA time zone, such as America/Los_Angeles.');
  }
  try {
    return new Intl.DateTimeFormat('en', { calendar: 'iso8601', numberingSystem: 'latn', timeZone: zone,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  } catch { throw new Error('Enter a recognized IANA time zone.'); }
}
function wallFields(format, instant) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, part.value]));
  return { date: parts.year.padStart(4, '0') + '-' + parts.month + '-' + parts.day,
    time: parts.hour + ':' + parts.minute + ':' + parts.second };
}
function utcStamp(date, clock) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second] = clock.split(':').map(Number);
  const stamp = new Date(0);
  stamp.setUTCFullYear(year, month - 1, day);
  stamp.setUTCHours(hour, minute, second, 0);
  if (stamp.getUTCFullYear() !== year || stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day
    || stamp.getUTCHours() !== hour || stamp.getUTCMinutes() !== minute || stamp.getUTCSeconds() !== second) return NaN;
  return stamp.getTime();
}
// Discover the offsets on both sides of a local transition. Each candidate
// must project to the exact requested civil time in the supplied IANA zone.
export function resolveMeetupTime(date, time, timeZone, fold = '') {
  const format = formatter(timeZone);
  const clock = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(time);
  if (!/^\d{4,6}-\d{2}-\d{2}$/.test(date) || !clock || !['', 'earlier', 'later'].includes(fold)) {
    throw new Error('Enter a valid local date and time.');
  }
  const hhmmss = clock[1] + ':' + clock[2] + ':' + (clock[3] ?? '00');
  const nominal = utcStamp(date, hhmmss), ms = Number((clock[4] ?? '').padEnd(3, '0'));
  if (!Number.isFinite(nominal)) throw new Error('Enter a valid calendar date and time.');
  const offsets = new Set();
  for (let hour = -24; hour <= 24; hour++) {
    const probe = nominal + hour * 3_600_000;
    if (Math.abs(probe) > 8_640_000_000_000_000) continue;
    const wall = wallFields(format, probe);
    offsets.add(utcStamp(wall.date, wall.time) - probe);
  }
  const matches = [];
  for (const offset of offsets) {
    const instant = nominal - offset + ms;
    if (!Number.isFinite(instant) || instant < 0 || instant > 8_640_000_000_000_000) continue;
    const wall = wallFields(format, instant);
    if (wall.date === date && wall.time === hhmmss) matches.push(instant);
  }
  matches.sort((a, b) => a - b);
  if (!matches.length) throw new Error('That local time does not exist in this time zone or is outside the supported dates.');
  if (matches.length > 1 && !fold) throw new Error('That time occurs twice. Choose the earlier or later occurrence.');
  return fold === 'later' ? matches.at(-1) : matches[0];
}

export function mountPodGroupView({ root, handle, onBack, onUnavailable, showBack = true, createId = () => globalThis.crypto.randomUUID(),
  selectedCommunityMeetup,
  onAuthChange, isForeground = () => true, challengeContext, openPlannedDecks, attendanceMembers = [], discussions = false, selectedReply, selectedInvitation, selectedMeetup, selectedPost, focusEntryId, updatesRootId, mentionMembers, gameStoriesEnabled = false, podName = 'this Pod', reportsEnabled = false, friendlyChallengeMembers, playerToPodContext, podToPodContext, privateChallenges, comePlay } = {}) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const historyLabel = discussions ? 'posts' : 'messages';
  let closed = false, ready = false, reading = false, action = null, uncertain = null, edit = null;
  let entries = [], recent = [], trail = [null], nextCursor = null, physicalPages = [], unsubscribe, observer, subscription, stopOlder;
  const exactPlan = selectedCommunityMeetup && { ...selectedCommunityMeetup };
  let selectedEntryOnly = Boolean(selectedMeetup || selectedPost || exactPlan);
  let streamGeneration = 0, streamDisabled = false, noticeVersion = 0, uiEpoch = 0, physicalRead = null;
  let invitation = null, seating = null, friendlyView, friendlyTrigger, podChallengeTrigger;
  let reportForm;
  const canReport = reportsEnabled && discussions && typeof handle.report === 'function';
  let selectedReplies = null;
  const replies = new Map(), order = new Map();
  const repliesReading = () => [...replies.values()].some(value => value.reading);
  const incoming = new Map(), removedIds = new Set(), articles = new Map();
  const representedPreflights = new Map();
  const privatePreflights = new Map();
  const observedPlans = new Set(), approachingPlans = new Set();
  let planObserver;
  let privateProbe, privateCapability, planChild, privatePreflightsRunning = 0;
  let comePlayProbe, comePlayEnabled = false;
  let preflightsRunning = 0;
  function node(tag, value, className) {
    const el = doc.createElement(tag);
    if (value !== undefined) el.textContent = value;
    if (className) el.className = className;
    return el;
  }
  function button(label, click) {
    const el = node('button', label); el.type = 'button';
    el.addEventListener('click', () => { if (live()) click(); });
    return el;
  }
  const section = node('section', undefined, 'pod-group-view');
  const listPanel = discussions ? node('div', undefined, 'pod-group-list-panel') : section;
  const postPanel = discussions ? node('section', undefined, 'pod-post-compose') : null;
  const feedbackHome = discussions ? node('div', undefined, 'pod-group-feedback') : null;
  const postFeedback = discussions ? node('div', undefined, 'pod-post-compose-feedback') : null;
  let postOpen = null, postVisit = 0, postPosition = null, postHeader, postContext, postBack, messageTrigger;
  const postShortcuts = new Map();
  if (postPanel) postPanel.hidden = true;
  const status = node('p'); status.setAttribute('role', 'status');
  const streamNotice = node('p');
  const historyStatus = node('p', undefined, 'pod-group-history-status'); historyStatus.setAttribute('role', 'status');
  const delivery = node('p', '', 'pod-group-text'); delivery.hidden = true;
  const list = node('div', undefined, 'pod-group-history');
  list.tabIndex = -1; list.setAttribute('role', 'region'); list.setAttribute('aria-label', discussions ? 'Discussions history' : 'Conversation history');
  const pagination = node('div', undefined, 'pod-group-pagination');
  const editor = node('div', undefined, 'pod-group-editor');
  const historyEnd = node('p', discussions ? 'You reached the beginning of these discussions.' : 'You reached the beginning of this conversation.'); historyEnd.tabIndex = -1;
  const forms = new Set(), rowControls = [];
  let owner, paused;
  function release(callback) {
    try { callback(); } catch { /* A failed host teardown cannot keep private UI alive. */ }
  }
  function close() {
    if (closed) return;
    closed = true; selectedReply = selectedInvitation = undefined; uiEpoch++; postVisit++; postOpen = null; postPosition = null; physicalRead = null; stopStream(); release(() => stopOlder?.()); incoming.clear(); removedIds.clear(); articles.clear(); representedPreflights.clear();
    for (const thread of replies.values()) thread.close(); replies.clear(); order.clear(); selectedReplies = null;
    paused?.panel.remove(); paused = null;
    doc.removeEventListener('visibilitychange', visibility);
    win?.removeEventListener('pagehide', unavailable);
    if (mounted.get(root) === owner) mounted.delete(root);
    for (const form of forms) { form.close?.(); for (const el of Object.values(form.inputs)) el.value = ''; }
    forms.clear(); entries = []; recent = []; trail = []; physicalPages = []; edit = action = uncertain = null; rowControls.length = 0;
    invitation?.panel.replaceChildren(); invitation = null;
    closeSeating();
    closeReport();
    friendlyView?.close();
    planChild?.view?.close(); planChild = undefined; privateProbe?.close(); privatePreflights.clear();
    planObserver?.disconnect(); observedPlans.clear(); approachingPlans.clear();
    comePlayProbe?.close();
    delivery.textContent = '';
    list.replaceChildren(); editor.replaceChildren(); status.textContent = '';
    section.replaceChildren(); section.remove();
    release(() => handle.close());
    release(() => observer?.disconnect());
    if (typeof unsubscribe === 'function') release(unsubscribe);
  }
  function unavailable() {
    if (closed) return;
    const wasOwner = mounted.get(root) === owner && (paused?.panel ?? section).parentNode === root;
    close();
    if (wasOwner && !mounted.has(root) && typeof onUnavailable === 'function')
      release(exactPlan ? () => onUnavailable('MEETUP_UNAVAILABLE') : onUnavailable);
  }
  function live() {
    if (closed) return false;
    try {
      if (mounted.get(root) === owner && (paused?.panel ?? section).parentNode === root && root.isConnected !== false
        && (paused || planChild || !doc.hidden && doc.visibilityState !== 'hidden') && !root.closest?.('[hidden]')
        && isForeground() === true && handle.isCurrent() === true && !closed && mounted.get(root) === owner) return true;
    } catch { /* A failed foreground or lease observation retires the private view. */ }
    unavailable(); return false;
  }
  function stopStream() {
    streamGeneration++;
    const previous = subscription; subscription = null;
    if (previous) release(() => previous.close());
  }
  function missed() { noticeVersion++; streamNotice.textContent = 'Live updates may be missing. Choose Refresh to check this page.'; }
  function retainedRoot(row) {
    if (!discussions) return row;
    const current = entries.find(value => value.id === row.id) ?? recent.find(value => value.id === row.id);
    if (row.removed || current?.removed) rememberRemoved(row.id);
    return removedIds.has(row.id) ? { id: row.id, kind: row.kind, removed: true } : row;
  }
  function retainedPage(values) {
    const rows = values.map(retainedRoot);
    if (discussions) {
      let changed = false;
      for (const row of rows) if (row.removed && (entries.some(value => value.id === row.id) || recent.some(value => value.id === row.id))) {
        mergeEntry(row); changed = true;
      }
      if (changed) drawRows();
    }
    return rows;
  }
  function mergeEntry(saved, includeNew = true) {
    if (discussions && saved.kind === 'comment') { replies.get(saved.parentId)?.receive(saved); return; }
    if (!discussions && removedIds.has(saved.id)) return;
    saved = retainedRoot(saved);
    const current = entries.find(row => row.id === saved.id) ?? recent.find(row => row.id === saved.id);
    if (discussions && saved.removed && !current) { missed(); return; }
    if (current?.removed && !saved.removed || !saved.removed && current?.revision > saved.revision) return;
    if (entries.some(row => row.id === saved.id)) entries = entries.map(row => row.id === saved.id ? saved : row);
    else if (recent.some(row => row.id === saved.id)) recent = recent.map(row => row.id === saved.id ? saved : row);
    else if (includeNew) {
      if (recent.length === 20) {
        const discard = recent.findLastIndex(row => !protectedRow(row.id));
        missed();
        if (discard < 0) return;
        recent.splice(discard, 1);
      }
      recent = [saved, ...recent];
    }
    else missed();
  }
  function flushIncoming() {
    for (const row of incoming.values()) mergeEntry(row);
    incoming.clear();
  }
  function startStream() {
    if (!live() || paused || planChild || streamDisabled || typeof handle.subscribe !== 'function') return;
    stopStream(); const generation = streamGeneration;
    const current = () => generation === streamGeneration && live();
    const selected = selectedReplies;
    const streamMissed = () => {
      if (!current()) return;
      if (exactPlan) return unavailable();
      missed();
      if (selected && selected === selectedReplies) selected.markMissed();
    };
    try {
      const lease = handle.subscribe(selected ? { parentId: selected.parentId } : {}, {
        onEntry(row) {
          if (!current() || removedIds.has(row.id)) return;
          if (exactPlan) {
            if (row.id === exactPlan.planId && (row.removed || row.revision !== exactPlan.revision || row.content?.status !== 'scheduled')) unavailable();
            return;
          }
          if (updatesRootId && row.kind !== 'comment' && row.id !== updatesRootId) return;
          if (row.kind === 'comment' && (!discussions || selectedReplies !== selected || selected?.parentId !== row.parentId)) return;
          // Replies have their own read queue. A delayed timeline page must
          // not replay a live reply after the player has already removed it.
          if (reading || physicalRead && row.kind !== 'comment') {
            const buffered = incoming.get(row.id);
            if (!buffered?.removed && (row.removed || !buffered || row.revision >= buffered.revision)) incoming.set(row.id, row);
            if (incoming.size > 20) { incoming.delete(incoming.keys().next().value); missed(); }
          } else { mergeEntry(row); drawRows(); controls(); }
        },
        onMissed: streamMissed,
        onClosed() { if (current()) unavailable(); }
      });
      if (generation !== streamGeneration || !live()) release(() => lease?.close());
      else subscription = lease;
    } catch { streamMissed(); }
  }
  function rememberRemoved(id) {
    removedIds.add(id); incoming.delete(id);
    if (removedIds.size > 20) {
      // Stop rather than forget a removal and replay its delayed create event.
      streamDisabled = true; stopStream(); incoming.clear();
      removedIds.delete(removedIds.keys().next().value); missed();
    }
  }
  // Keep the original editors off the page, scoped to this one open view. This
  // preserves selection and pending input without writing private drafts to storage.
  function pauseDraft(restored) {
    if (closed || !discussions || !doc.hidden || planChild || friendlyView?.active() || invitation || seating || reportForm
      || selectedReply || selectedInvitation || selectedMeetup || selectedPost || updatesRootId || exactPlan) return false;
    if (paused) { paused.check = null; return true; }
    if (!hasDrafts() || !handle.isCurrent()) return false;
    const panel = node('div'), notice = node('p', 'Checking Pod access…');
    notice.setAttribute('role', 'status');
    const retry = button('Try again', resumeDraft);
    retry.hidden = true; panel.append(notice, retry);
    const host = root.closest?.('.competition-content') ?? root;
    const field = section.contains(doc.activeElement) ? doc.activeElement : null;
    paused = { panel, notice, retry, restored, host, top: host.scrollTop, field, fieldTop: field?.getBoundingClientRect?.().top,
      start: field?.selectionStart, end: field?.selectionEnd, direction: field?.selectionDirection };
    stopStream();
    // Removing a focused composing field can swallow compositionend. Let the
    // keyboard finish while the form can still receive the event.
    field?.blur?.();
    section.remove(); root.append(panel);
    return true;
  }
  function retireThread(id) {
    const thread = replies.get(id);
    if (selectedReplies === thread) selectedReplies = null;
    if (selectedReply?.parentId === id) selectedReply = undefined;
    thread?.close(); replies.delete(id); articles.delete(id); order.delete(id); incoming.delete(id);
  }
  // A new first page establishes Pod access only. A retained reply editor
  // also needs current access to its original parent and a fresh reply page.
  async function recheckDrafts(current, skipId) {
    const retained = [];
    for (const [id, thread] of replies) {
      if (id === skipId || !thread.hasDrafts && thread !== uncertain?.reply && thread !== action?.reply) {
        retireThread(id); continue;
      }
      try {
        const parent = await thread.recheck(current);
        if (!current()) return [];
        if (parent) retained.push(parent);
      } catch (error) {
        if (!current()) return [];
        if (error?.code !== 'GROUP_CONTENT_UNAVAILABLE') throw error;
        if (thread === uncertain?.reply || thread === action?.reply) { unavailable(); return []; }
        retireThread(id);
      }
    }
    return retained;
  }
  async function resumeDraft() {
    if (!paused || paused.check || doc.hidden || !live()) return;
    const saved = paused, check = {};
    saved.check = check; saved.retry.hidden = true; saved.notice.textContent = 'Checking Pod access…';
    const current = () => paused === saved && saved.check === check && !doc.hidden && live();
    try {
      // Typing can start before open finishes. Only a fresh target-bound read
      // on the original handle confirms the player can still see this Pod.
      if (!ready) await handle.opened;
      if (!current()) return;
      const result = await handle.history({ limit: HISTORY_OPEN_SIZE });
      if (!current()) return;
      uiEpoch++;
      const retained = await recheckDrafts(current);
      if (!current()) return;
      incoming.clear(); recent = []; trail = [null];
      const fresh = result.data.entries;
      // Leave the reader on the draft, even if newer items arrived while away.
      entries = retainedPage(retained.length ? retained.map(row => fresh.find(item => item.id === row.id) ?? row) : fresh);
      nextCursor = result.data.nextCursor;
      physicalPages = [{ cursor: null, ids: entries.map(row => row.id), opening: true }];
      if (nextCursor || fresh.some(row => !entries.some(item => item.id === row.id))) missed();
    } catch {
      if (!current()) return;
      saved.check = null; saved.retry.hidden = false;
      saved.notice.textContent = 'Couldn’t check Pod access. Your draft is here while you stay on this screen.';
      return;
    }
    // Scrub the detached DOM before exposing it to the host's restore callback.
    drawRows();
    if (!current()) return;
    paused = null;
    saved.panel.remove(); root.append(section); saved.restored?.();
    controls(); startStream();
    if (!live()) return;
    saved.host.scrollTop = saved.top;
    const field = saved.field;
    if (field && section.contains(field) && !field.closest?.('[hidden]')) {
      if (saved.fieldTop !== undefined) saved.host.scrollTop += field.getBoundingClientRect().top - saved.fieldTop;
      field.focus({ preventScroll: true });
      if (Number.isInteger(saved.start)) field.setSelectionRange(saved.start, saved.end, saved.direction);
    }
  }
  function visibility() {
    if (live() && paused && !doc.hidden) void resumeDraft();
  }
  const refresh = button('Refresh', () => load('latest'));
  const older = button('Load older', () => { if (nextCursor) load('older'); });
  const continuation = button('Continue to older ' + historyLabel, () => { if (nextCursor && physicalPages.length >= HISTORY_WINDOW_PAGES) load('continue'); });
  const newer = button('Newer ' + historyLabel, () => { if (trail.length > 1) load('newer'); });
  const retry = button('Retry same request', () => { if (uncertain) run(uncertain, true); });
  function disable(el, value) {
    // Native disable blurs a focused button. Its handler also checks the busy
    // state, so it can keep its place in the keyboard flow during a refresh.
    el.disabled = value && doc.activeElement !== el;
    if (value) el.setAttribute('aria-disabled', 'true'); else el.removeAttribute('aria-disabled');
  }
  function controls() {
    if (!live()) return;
    const busy = !ready || reading || repliesReading() || Boolean(action);
    if (invitation) {
      for (const el of invitation.panel.querySelectorAll('button,select')) disable(el, busy || Boolean(uncertain) && el !== invitation.retry);
      invitation.retry.hidden = !uncertain || uncertain.invitation !== invitation;
    }
    if (seating) {
      for (const el of seating.panel.querySelectorAll('button,input')) disable(el,
        busy || seating.reading || Boolean(uncertain) && seating.retry !== el);
      seating.retry.hidden = uncertain?.seating !== seating;
    }
    const focused = doc.activeElement, historyBusy = busy || Boolean(physicalRead);
    disable(refresh, historyBusy); disable(older, historyBusy || Boolean(uncertain) || !nextCursor);
    disable(continuation, historyBusy || Boolean(uncertain) || !nextCursor); disable(newer, historyBusy || Boolean(uncertain) || trail.length === 1);
    const rollingPaused = physicalPages.length >= HISTORY_WINDOW_PAGES && !canTrimNewerPage();
    older.hidden = !nextCursor;
    continuation.hidden = !nextCursor || !rollingPaused;
    if (rollingPaused && nextCursor && !physicalRead && !historyStatus.textContent) drawRows({ historyNotice: rollingPause });
    newer.hidden = trail.length === 1; historyEnd.hidden = !ready || selectedEntryOnly || nextCursor !== null;
    if (focused === older && older.hidden) (continuation.hidden ? historyEnd : continuation).focus({ preventScroll: true });
    else if (focused === continuation && continuation.hidden) (older.hidden ? historyEnd : older).focus({ preventScroll: true });
    else if (focused === newer && newer.hidden) refresh.focus({ preventScroll: true });
    if (reportForm) {
      const retrying = uncertain?.report === reportForm;
      disable(reportForm.reason, busy || retrying);
      disable(reportForm.send, busy);
      disable(reportForm.cancel, Boolean(action));
      reportForm.send.textContent = retrying ? 'Retry same request' : 'Send report';
    }
    retry.hidden = !uncertain || Boolean(uncertain.invitation || uncertain.seating === seating && seating || uncertain.report === reportForm && reportForm); disable(retry, busy);
    if (friendlyTrigger) disable(friendlyTrigger, busy || Boolean(uncertain));
    if (podChallengeTrigger) disable(podChallengeTrigger, busy || Boolean(uncertain));
    for (const el of rowControls) disable(el, busy || Boolean(uncertain));
    for (const form of forms) { disable(form.submit, busy || Boolean(uncertain)); form.controls?.(busy || Boolean(uncertain)); }
    for (const [model, trigger] of postShortcuts) disable(trigger, postBlocked(model));
    if (!discussions && messageTrigger) disable(messageTrigger, postBlocked(messageComposer));
    if (postBack) disable(postBack, deckNotePosting());
    for (const thread of replies.values()) thread.controls(busy || Boolean(uncertain));
    stopOlder?.check?.();
  }
  function field(label, el, form, name) {
    const wrap = node('label');
    wrap.append(node('span', label), el); form.append(wrap); el.name = name; return el;
  }
  function select(options) {
    const el = node('select');
    for (const [value, label] of options) { const option = node('option', label); option.value = value; el.append(option); }
    el.value = options[0][0]; return el;
  }
  function endEdit() {
    if (edit) {
      forms.delete(edit);
      for (const el of Object.values(edit.inputs)) el.value = '';
    }
    edit = null; editor.replaceChildren();
  }
  function makeForm(kind, row) {
    const textKind = kind === 'message' || kind === 'post';
    const form = node('form', undefined, textKind ? 'pod-group-composer' : 'pod-group-meetup');
    const title = row ? (textKind ? discussions ? 'Edit post' : 'Edit message' : 'Edit meetup') : (textKind ? discussions ? 'Share a post' : 'Post a message' : 'Announce a meetup');
    const heading = node('h3', title);
    form.setAttribute('aria-label', title); form.append(heading);
    const inputs = {};
    const add = (label, name, input) => { inputs[name] = field(label, input, form, name); return input; };
    const input = (label, name, type) => { const el = node('input'); el.type = type; el.required = true; return add(label, name, el); };
    if (textKind) {
      const el = add(discussions ? 'Post' : 'Message', 'text', node('textarea')); el.required = true; el.maxLength = 8192; el.value = row?.content.text ?? '';
      if (!row && kind === 'post' && mentionMembers?.length) {
        add('Mention a member (optional)', 'mentionMemberId', select([['', 'No mention'], ...mentionMembers.map(member => [member.id, member.name])]));
      }
    } else {
      input('Meetup title', 'title', 'text').maxLength = 160;
      input('Date', 'date', 'date'); input('Time', 'time', 'time').step = '0.001';
      input('Time zone', 'timeZone', 'text').maxLength = 100;
      add('Repeated time', 'fold', select([['', 'Choose if the time occurs twice'], ['earlier', 'Earlier occurrence'], ['later', 'Later occurrence']]));
      add('Place type', 'placeKind', select(Object.entries(places)));
      input('Place', 'placeLabel', 'text').maxLength = 320;
      form.append(node('p', 'Your Pod sees this place. Use a general area for a private meetup or the service name for a remote game. Put addresses and call links in Private meeting details.'));
      inputs.timeZone.value = row?.content.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
      for (const key of ['date', 'time', 'timeZone']) inputs[key].addEventListener('input', () => { inputs.fold.value = ''; });
      if (row) {
        const body = row.content, wall = wallFields(formatter(body.timeZone), body.startsAt);
        inputs.title.value = body.title; inputs.date.value = wall.date;
        inputs.time.value = wall.time + (body.startsAt % 1000 ? '.' + String(body.startsAt % 1000).padStart(3, '0') : '');
        inputs.placeKind.value = body.place.kind; inputs.placeLabel.value = body.place.label;
      }
    }
    const submit = node('button', row ? 'Save changes' : textKind ? discussions ? 'Post' : 'Post message' : 'Post meetup');
    submit.type = 'submit'; form.append(submit);
    const model = { form, heading, submit, inputs, kind, row, composing: false, version: 0,
      originalDate: inputs.date?.value, originalTime: inputs.time?.value };
    if (inputs.mentionMemberId) model.controls = locked => disable(inputs.mentionMemberId, locked);
    forms.add(model);
    form.addEventListener('input', () => { model.version++; });
    form.addEventListener('compositionstart', () => { model.composing = true; model.version++; });
    form.addEventListener('compositionend', () => { model.composing = false; model.version++; });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (live() && forms.has(model) && !model.composing) submitForm(model);
    });
    if (row) form.append(button('Discard edit', () => { if (!action && !uncertain && edit === model) endEdit(); }));
    return model;
  }
  function submittedContent(model) {
    const { inputs, row } = model;
    if (model.kind === 'message' || model.kind === 'post') return { text: inputs.text.value };
    const timeZone = inputs.timeZone.value.trim();
    const unchanged = row && row.content.timeZone === timeZone && model.originalDate === inputs.date.value
      && model.originalTime === inputs.time.value && !inputs.fold.value;
    const startsAt = unchanged ? row.content.startsAt : resolveMeetupTime(inputs.date.value, inputs.time.value, timeZone, inputs.fold.value);
    return { title: inputs.title.value, startsAt, timeZone, status: row?.content.status ?? 'scheduled',
      place: { kind: inputs.placeKind.value, label: inputs.placeLabel.value } };
  }
  const signature = model => JSON.stringify(Object.values(model.inputs).map(el => el.value));
  const ownsPostFocus = (model, startedOnSurface) => model.form.contains(doc.activeElement) || doc.activeElement === doc.body
    || !doc.activeElement || (startedOnSurface && doc.activeElement === root);
  function submitForm(model) {
    if (!ready || reading || repliesReading() || action || uncertain) return;
    let body;
    try { body = submittedContent(model); }
    catch (error) { if (live()) { uiEpoch++; status.textContent = error.message; } return; }
    const row = model.row, captured = signature(model), version = model.version;
    const visit = discussions && model === messageComposer ? postVisit : null;
    const currentVisit = () => visit === null || postOpen === model && postVisit === visit;
    const unchanged = () => model.version === version && !model.composing && captured === signature(model);
    const submittedDate = model.inputs.date?.value, submittedTime = model.inputs.time?.value;
    const mentionMemberId = model.inputs.mentionMemberId?.value;
    const send = row ? () => handle.edit(row.id, { requestId: createId(), expectedRevision: row.revision, content: body })
      : () => handle.create({ kind: model.kind, createRequestId: createId(), content: body, ...(mentionMemberId ? { mentionMemberId } : {}) });
    run({ send, operation: row ? 'edit' : 'create', composer: model, composeVisit: visit, preview: row ? undefined : (body.text ?? body.title),
      canReveal: startedOnSurface => currentVisit() && unchanged()
        && (visit === null ? model.form.contains(doc.activeElement) : ownsPostFocus(model, startedOnSurface)), done: saved => {
      if (!forms.has(model)) return;
      if (!unchanged()) {
        if (row) {
          model.row = saved;
          model.originalDate = submittedDate;
          model.originalTime = submittedTime;
        }
        return;
      }
      if (row) endEdit();
      else if (model.kind === 'message' || model.kind === 'post') {
        model.inputs.text.value = '';
        if (model.inputs.mentionMemberId) model.inputs.mentionMemberId.value = '';
      }
      else {
        for (const name of ['title', 'date', 'time', 'fold', 'placeLabel']) model.inputs[name].value = '';
      }
    } });
  }
  function beginEdit(row) {
    if (action || uncertain || !row.isMine || !row.actions.edit) return;
    endEdit(); edit = makeForm(row.kind, row); editor.append(edit.form);
    (edit.inputs.text ?? edit.inputs.title).focus(); controls();
  }
  function openInvitation(row, trigger) {
    const panel = node('fieldset', undefined, 'pod-plan-invitation');
    panel.append(node('legend', 'Private invitation'));
    invitation?.panel.remove();
    const output = node('div'), notice = node('p');
    notice.setAttribute('role', 'status');
    const selected = { row, panel, output, notice, member: null, read: 0 };
    selected.retry = button('Retry same invitation update', () => {
      if (invitation === selected && uncertain?.invitation === selected) run(uncertain, true);
    });
    selected.retry.hidden = true;
    invitation = selected;
    output.setAttribute('aria-live', 'polite'); output.tabIndex = -1;
    const here = () => live() && invitation === selected;
    function show(data) {
      if (!here()) return;
      if (data.memberId !== (row.isMine ? selected.member : challengeContext.viewerMemberId)) {
        output.replaceChildren(node('p', 'This invitation is unavailable.'));
        return;
      }
      const restoreFocus = output.contains(doc.activeElement);
      const labels = row.isMine ? {
        none: 'No invitation available.', available: 'This player allows an invitation for this meetup.',
        invited: 'Invitation sent.', interested: 'This player is interested.',
      } : {
        none: 'Allow this organizer to invite you to this version of the meetup.',
        available: 'You allow an invitation for this meetup.', invited: 'The organizer invited you to this meetup.',
        interested: 'You marked yourself interested.', declined: 'You declined the invitation.', withdrawn: 'You withdrew.',
      };
      output.replaceChildren(node('p', labels[data.state] ?? 'No invitation available.'));
      const choices = row.isMine
        ? (data.state === 'available' ? [['invite', 'Send invitation']] : [])
        : ({
          none: [['allow', 'Allow invitation']], declined: selectedInvitation ? [] : [['allow', 'Allow invitation']],
          withdrawn: selectedInvitation ? [] : [['allow', 'Allow invitation']],
          available: [['withdraw', 'Withdraw permission']], invited: [['interested', 'Interested'], ['decline', 'Decline'], ['withdraw', 'Withdraw']],
          interested: [['withdraw', 'Withdraw']],
        }[data.state] ?? []);
      for (const [operation, label] of choices) {
        const el = button(label, () => {
          if (!here() || action || uncertain || reading || !output.contains(el)) return;
          const input = { planRevision: row.revision, ...(row.isMine ? { memberId: selected.member } : {}),
            operation, expectedVersion: data.version, requestId: createId() };
          run({ operation: 'changeChallenge', invitation: selected, send: () => handle.changeChallenge(row.id, input), received: show });
        });
        output.append(el);
      }
      if (restoreFocus) output.focus({ preventScroll: true });
    }
    async function check() {
      if (!here() || action || uncertain || reading) return;
      const generation = ++selected.read;
      notice.textContent = ''; output.replaceChildren();
      if (row.isMine && !selected.member) return;
      output.textContent = 'Checking invitation…';
      try {
        const result = await handle.challengeState(row.id, { planRevision: row.revision, ...(row.isMine ? { memberId: selected.member } : {}) });
        if (here() && generation === selected.read) show(result.data);
      } catch {
        if (here() && generation === selected.read) output.textContent = 'Could not check this invitation.';
      }
    }
    if (row.isMine) {
      const label = node('label', 'Player in this Pod');
      const picker = select([['', 'Choose a player'], ...challengeContext.members.map(member => [member.id, member.name])]);
      picker.name = 'challengeMember';
      picker.addEventListener('change', () => {
        if (!here() || action || uncertain || reading) return;
        selected.member = challengeContext.members.some(member => member.id === picker.value) ? picker.value : null;
        void check();
      });
      label.append(picker); panel.append(label);
    }
    panel.append(output, notice, selected.retry, node('p', 'Interest does not reserve a place or a table seat.'), button('Check invitation', check));
    if (!row.isMine && typeof handle.blockMeetupInvitations === 'function') {
      selected.blockNotice = node('p', '', 'sr-only');
      selected.blockNotice.setAttribute('role', 'status');
      selected.blockNotice.tabIndex = -1;
      const cancelBlock = button('Cancel block', () => {
        resetBlock(); selected.blockButton.focus();
      });
      const resetBlock = () => {
        selected.blockButton.textContent = 'Block this host';
        selected.blockNotice.textContent = '';
        cancelBlock.hidden = true;
      };
      selected.blockButton = button('Block this host', () => {
        if (!here() || selected.blockButton.hidden || action || uncertain || reading) return;
        if (cancelBlock.hidden) {
          selected.blockNotice.className = '';
          selected.blockNotice.textContent = 'Stop direct contact and hide each other in discovery. You will no longer see each other’s posts, replies or plans in shared Pods. Mentions and replies between you won’t send new alerts.';
          selected.blockButton.textContent = 'Confirm block';
          cancelBlock.hidden = false;
          return;
        }
        resetBlock();
        run({ operation: 'blockMeetupInvitations', invitation: selected,
          send: () => handle.blockMeetupInvitations(row.id, { planRevision: row.revision }) });
      });
      cancelBlock.hidden = true;
      panel.append(selected.blockNotice, selected.blockButton, cancelBlock);
    }
    if (!selectedInvitation) panel.append(button('Close invitation', () => {
      if (here() && !reading && !action && !uncertain) {
        invitation = null; panel.remove();
        rowControls.find(el => el.dataset.entryId === row.id && el.textContent === trigger.textContent)?.focus();
      }
    }));
    trigger.closest('article').append(panel);
    if (row.isMine) panel.querySelector('select').focus();
    else {
      panel.tabIndex = -1; panel.focus();
      if (selectedInvitation) { trigger.hidden = true; show(selectedInvitation.participation); }
      else void check();
    }
  }

  function closeSeating() {
    if (!seating) return;
    seating.cancelDetailCheck();
    seating.retryDraft = null;
    for (const input of seating.panel.querySelectorAll('input')) input.value = '';
    seating.panel.replaceChildren(); seating.panel.remove(); seating = null;
  }

  function closeReport(restore = false) {
    if (!reportForm) return;
    const { dialog, trigger, row } = reportForm;
    reportForm = null;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (restore && live()) {
      const replacement = rowControls.find(el => el.dataset.entryId === row.id && el.textContent === 'Report');
      (trigger.isConnected ? trigger : replacement ?? list).focus({ preventScroll: true });
      controls();
    }
  }

  function openReport(row, trigger) {
    if (reportForm || !canReport || !Object.hasOwn(podReportKinds, row.kind)) return;
    const dialog = node('dialog', undefined, 'pod-report-dialog'), title = node('h3', 'Report ' + podReportKinds[row.kind]);
    title.id = 'pod-report-title-' + ++composerSequence;
    dialog.setAttribute('aria-labelledby', title.id);
    const form = node('form'), reason = node('select');
    reason.id = title.id + '-reason';
    reason.required = true;
    const placeholder = node('option', 'Choose a reason'); placeholder.value = '';
    reason.append(placeholder);
    for (const [value, name] of Object.entries(podReportReasons)) {
      const option = node('option', name); option.value = value; reason.append(option);
    }
    const notice = node('p'); notice.setAttribute('role', 'status');
    const send = node('button', 'Send report'); send.type = 'submit';
    const cancel = button('Cancel', () => { if (!action) closeReport(true); });
    const actions = node('div', undefined, 'pod-group-actions'); actions.append(cancel, send);
    form.append(title, node('p', 'Pod admins and moderators can review your report.'));
    field('Reason', reason, form, 'reason'); reason.parentNode.htmlFor = reason.id;
    form.append(actions, notice); dialog.append(form); section.append(dialog);
    const selected = { dialog, reason, send, cancel, notice, trigger, row };
    reportForm = selected;
    dialog.addEventListener('cancel', event => {
      event.preventDefault(); event.stopPropagation();
      if (!action) closeReport(true);
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!live() || reportForm !== selected || !ready || reading || action || repliesReading()) return;
      if (uncertain?.report === selected) { void run(uncertain, true); return; }
      if (uncertain || !Object.hasOwn(podReportReasons, reason.value)) return;
      const input = { requestId: createId(), reason: reason.value, observedRevision: row.revision,
        ...(row.kind === 'comment' ? { parentId: row.parentId } : {}) };
      send.focus();
      void run({ operation: 'report', report: selected, send: () => handle.report(row.id, input) });
    });
    dialog.showModal(); reason.focus();
  }

  function openSeating(row, trigger) {
    if (seating?.row === row) { seating.panel.focus(); return; }
    if (seating?.reading) return;
    closeSeating();
    const panel = node('section', undefined, 'pod-group-editor');
    panel.tabIndex = -1; panel.setAttribute('aria-label', 'Planned-game seats');
    const notice = node('p'); notice.setAttribute('role', 'status');
    const output = node('div');
    const panelRetry = button('Retry same request', () => { if (uncertain?.seating === selected) run(uncertain, true); });
    let detailTimer, privateDetail;
    const cancelDetailCheck = () => {
      if (detailTimer !== undefined) win?.clearTimeout?.(detailTimer);
      detailTimer = undefined;
    };
    const selected = { panel, row, retry: panelRetry, notice, output, reading: false, cancelDetailCheck };
    let settingsVersion;
    function settingsDraft() {
      const form = output.querySelector('form');
      return form && { version: settingsVersion, capacity: form.querySelector('[name=capacity]').value,
        logistics: form.querySelector('[name=logistics]').value };
    }
    const here = () => live() && seating === selected;
    const readyToAct = () => here() && !selected.reading && !reading && !action && !uncertain;
    function send(operation, data, expectedVersion, extra = {}) {
      if (!readyToAct()) return;
      cancelDetailCheck(); privateDetail?.remove(); privateDetail = null;
      const input = { operation, termsRevision: data.termsRevision, expectedVersion, requestId: createId(), ...extra };
      run({ operation: 'changeAttendance', seatOperation: operation, seating: selected, send: () => handle.changeAttendance(row.id, input), received: show });
    }
    function show(data, draft = settingsDraft()) {
      if (!here()) return;
      cancelDetailCheck(); privateDetail = null;
      const focused = output.contains(doc.activeElement);
      output.replaceChildren();
      if (data.planRevision !== row.revision) {
        if (exactPlan) return unavailable();
        output.append(node('p', 'Refresh Discussions to see the current time and place.'));
      } else if (data.status === 'closed') {
        output.append(node('p', 'Attendance is closed for this meetup.'));
      } else {
        if (openPlannedDecks && data.status === 'open' && (data.isHost || data.mySeat?.state === 'confirmed')) {
          const compare = button('Compare planned decks', () => {
            if (!section.contains(compare) || !readyToAct() || planChild || repliesReading() || postOpen || friendlyView?.active()) return;
            const pending = settingsDraft();
            if (pending && (pending.capacity !== String(data.capacity) || pending.logistics !== (data.logistics ?? ''))) {
              notice.textContent = 'Save your seat settings or restore the previous values first.';
              return;
            }
            closeSeating();
            const scroller = root.closest?.('.competition-content') ?? root;
            const child = { kind: 'planned-decks', row, trigger, scrollTop: scroller.scrollTop };
            planChild = child;
            if (!exactPlan) stopStream();
            section.hidden = true;
            try {
              child.view = openPlannedDecks({ root, postId: row.id, isCurrent: () => planChild === child && live(),
                onBack: () => { if (planChild === child) returnFromPlanChild(); },
                onUnavailable: () => { if (planChild === child) returnFromPlanChild('Deck comparison is unavailable.'); } });
            } catch {
              section.hidden = false; planChild = undefined;
              if (live() && !exactPlan) startStream();
              status.textContent = 'Deck comparison is unavailable.';
            }
          });
          output.append(compare);
        }
        if (data.status === 'open') output.append(node('p', data.occupied + ' of ' + data.capacity + ' seats reserved'));
        if (data.isHost) {
          const form = node('form'), capacity = node('input'), logistics = node('input');
          form.setAttribute('aria-label', 'Seat settings');
          capacity.name = 'capacity'; capacity.type = 'number'; capacity.min = '1'; capacity.max = String(attendanceSlots);
          capacity.step = '1'; capacity.required = true; capacity.value = data.capacity === null ? '' : String(data.capacity);
          logistics.name = 'logistics'; logistics.type = 'text'; logistics.maxLength = 320; logistics.value = data.logistics ?? '';
          // A roster refresh can leave the host's settings unchanged.
          settingsVersion = data.configVersion;
          if (draft && draft.version === settingsVersion) {
            capacity.value = draft.capacity;
            logistics.value = draft.logistics;
          }
          const capacityLabel = node('label', 'Player capacity'), logisticsLabel = node('label', 'Private meeting details');
          capacityLabel.append(capacity); logisticsLabel.append(logistics);
          const save = node('button', 'Save seat settings'); save.type = 'submit';
          form.append(capacityLabel, node('p', 'Seats available for players to request.'), logisticsLabel,
            node('p', 'Optional address or remote access details. Visible to you and confirmed players.'), save);
          form.addEventListener('submit', event => {
            event.preventDefault();
            if (form.reportValidity?.() === false) return;
            send('configure', data, data.configVersion, { capacity: Number(capacity.value), logistics: logistics.value });
          });
          output.append(form);
          const full = data.capacity !== null && data.occupied >= data.capacity;
          const references = data.requests.filter(row => row.externalId).map(row => guestSeatReference(row.externalId));
          if (full && data.requests.length) output.append(node('p', 'All seats are reserved. Check seats again when a spot opens.'));
          else if (references.length) output.append(node('p', 'Match the seat reference with your guest before confirming. Confirmed players can see private meeting details.'));
          for (const request of data.requests) {
            const reference = guestSeatReference(request.externalId);
            const name = reference ? 'Guest ' + reference
              : (attendanceMembers.length ? attendanceMembers : challengeContext?.members ?? []).find(member => member.id === request.memberId)?.name ?? 'Pod member';
            const item = node('div', undefined, 'pod-group-actions');
            item.append(node('span', name));
            output.append(item);
            if (full) continue;
            if (reference && references.indexOf(reference) !== references.lastIndexOf(reference)) {
              item.append(node('span', 'Two requests share this reference. Ask one guest to withdraw before confirming.'));
              continue;
            }
            const confirm = button('Confirm seat', () => send('confirm', data, request.version, attendanceParticipant(request)));
            confirm.setAttribute('aria-label', 'Confirm seat for ' + name);
            item.append(confirm);
          }
        } else if (data.status === 'unconfigured') {
          output.append(node('p', 'The host hasn’t opened seat requests.'));
        } else if (data.mySeat) {
          const { state, version } = data.mySeat;
          const labels = { requested: 'Waiting for the host to confirm your seat.', confirmed: 'Your seat is confirmed.',
            held: 'The time or place changed. Your seat is held until you decide.', stale: 'The time or place changed. Request a seat for the updated plan.' };
          if (labels[state]) output.append(node('p', labels[state]));
          if (data.logistics) {
            privateDetail = node('p', 'Private meeting details · ' + data.logistics, 'pod-group-text');
            output.append(privateDetail);
            detailTimer = win?.setTimeout?.(() => {
              if (!here()) return;
              privateDetail?.remove(); privateDetail = null;
              if (readyToAct()) void check(true);
            }, 20000);
          }
          if (['none', 'stale', 'withdrawn', 'departed'].includes(state)) output.append(button('Request a seat', () => send('request', data, version)));
          if (state === 'held') output.append(button('Reconfirm seat', () => send('reconfirm', data, version)));
          if (['requested', 'stale', 'confirmed', 'held'].includes(state)) output.append(button('Withdraw seat', () => send('withdraw', data, version)));
        }
      }
      if (focused) panel.focus({ preventScroll: true });
    }
    async function check(quiet = false) {
      if (!readyToAct()) return;
      cancelDetailCheck();
      // Keep a failed refresh's draft off screen until the same host settings are verified.
      const draft = settingsDraft() ?? selected.retryDraft;
      selected.retryDraft = null;
      const focused = output.contains(doc.activeElement);
      if (!quiet) { output.replaceChildren(); if (focused) panel.focus({ preventScroll: true }); }
      selected.reading = true; if (!quiet) notice.textContent = 'Checking seats…'; controls();
      try {
        const { data } = await handle.attendanceState(row.id);
        if (here()) { notice.textContent = ''; show(data, draft); }
      } catch (error) {
        if (here()) {
          if (exactPlan && error?.code === 'GROUP_CONTENT_UNAVAILABLE') return unavailable();
          selected.retryDraft = draft;
          notice.textContent = 'Could not check seats. Try again.';
        }
      } finally {
        if (here()) { selected.reading = false; controls(); }
      }
    }
    panel.append(node('h4', 'Planned-game seats'), notice, output, panelRetry, button('Check seats', check),
      button('Close seats', () => {
        if (!readyToAct()) return;
        closeSeating(); (rowControls.find(el => el.dataset.entryId === row.id && el.textContent === trigger.textContent) ?? list).focus();
      }));
    panelRetry.hidden = true;
    seating = selected; trigger.closest('article').append(panel); panel.focus(); void check();
  }

  function visibleRows() {
    if (!discussions) return [...recent, ...entries].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    for (const row of [...entries, ...recent]) if (!row.removed) order.set(row.id, row.createdAt);
    const compare = (left, right) => (order.get(right.id) ?? 0) - (order.get(left.id) ?? 0) || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);
    const ids = new Set(entries.map(row => row.id)), incoming = recent.filter(row => !ids.has(row.id)).sort(compare), result = [];
    for (const row of entries) {
      if (order.has(row.id)) while (incoming.length && compare(incoming[0], row) <= 0) result.push(incoming.shift());
      result.push(row);
    }
    return [...result, ...incoming];
  }

  // A read-only entry point belongs to the exact meetup row. An unrelated
  // reply can retire a history read without replacing that row. Request,
  // approval and Send each repeat authority checks on the server.
  function currentPreflight(record) {
    return live() && representedPreflights.get(record.row.id) === record
      && visibleRows().includes(record.row) && record.row.content?.status === 'scheduled' && !record.row.removed;
  }
  function queuePreflights(rows) {
    if (!podToPodContext || !friendlyView || typeof handle.podToPod?.preflight !== 'function') return;
    for (const [id, record] of representedPreflights) {
      if (!rows.includes(record.row) || !ownScheduledMeetup(record.row)) {
        record.trigger?.remove(); representedPreflights.delete(id);
        const article = articles.get(id);
        if (article) article.controls = article.controls.filter(control => control !== record.trigger);
        const index = rowControls.indexOf(record.trigger); if (index >= 0) rowControls.splice(index, 1);
      }
    }
    for (const row of rows) {
      if (!ownScheduledMeetup(row)) continue;
      let record = representedPreflights.get(row.id);
      if (!record) { record = { row, state: 'waiting' }; representedPreflights.set(row.id, record); }
      const article = articles.get(row.id), actions = article?.item.querySelector('.pod-group-actions');
      if (!actions || record.trigger?.parentNode === actions) continue;
      const trigger = button('Request a Pod-to-Pod challenge', () => {
        if (record.state === 'eligible' && currentPreflight(record) && !reading && !repliesReading() && !action && !uncertain) friendlyView.requestAsPod(row, trigger);
      });
      trigger.dataset.entryId = row.id; trigger.dataset.privateRepresentedChallengePlan = row.id;
      trigger.hidden = record.state !== 'eligible';
      record.trigger = trigger; actions.append(trigger); article.controls.push(trigger); rowControls.push(trigger);
    }
    drainPreflights();
  }
  function currentPrivatePreflight(record) {
    return !planChild && live() && privateProbe?.isCurrent() && privatePreflights.get(record.row.id) === record
      && visibleRows().includes(record.row) && record.row.content?.status === 'scheduled' && !record.row.removed;
  }
  function returnFromPlanChild(message) {
    if (!planChild) return;
    const child = planChild; planChild = undefined; child.view.close(); section.hidden = false;
    const scroller = root.closest?.('.competition-content') ?? root;
    scroller.scrollTop = child.scrollTop;
    const replacement = section.querySelector('[' + (child.kind === 'come-play' ? 'data-come-play-plan' : 'data-private-account-challenge-plan') + '="' + child.row.id + '"]');
    const focus = child.trigger?.isConnected && !child.trigger.hidden ? child.trigger : replacement;
    focus?.focus({ preventScroll: true });
    if (message) status.textContent = message;
    if (exactPlan) {
      if (live() && list.contains(child.trigger)) openSeating(child.row, child.trigger);
      return;
    }
    if (live()) { startStream(); queuePrivatePreflights(visibleRows()); drainPreflights(); offerComePlay(visibleRows()); }
  }
  function openPrivateChallenge(record) {
    if (!currentPrivatePreflight(record) || reading || repliesReading() || action || uncertain || postOpen || friendlyView?.active()) return;
    const scroller = root.closest?.('.competition-content') ?? root;
    const child = { row: record.row, trigger: record.trigger, scrollTop: scroller.scrollTop }; planChild = child;
    stopStream(); section.hidden = true;
    try {
      child.view = privateChallenges.mount({ root, source: { sourcePodId: privateChallenges.sourcePodId, planId: record.row.id, planRevision: record.row.revision },
        createId, isForeground: () => planChild === child && live(), onBack: () => returnFromPlanChild(),
        onUnavailable: reason => {
          if (['PRIVATE_CHALLENGE_AUTH', 'PRIVATE_CHALLENGE_STALE'].includes(reason)) unavailable();
          else returnFromPlanChild('Private challenges are unavailable.');
        } });
    } catch { section.hidden = false; planChild = undefined; if (live()) startStream(); status.textContent = 'Private challenges are unavailable.'; }
  }
  function openComePlay(row, trigger) {
    if (!comePlayEnabled || planChild || !live() || reading || repliesReading() || action || uncertain || postOpen || friendlyView?.active()
      || !visibleRows().includes(row) || row.removed || !row.isMine || row.content.status !== 'scheduled') return;
    const scroller = root.closest?.('.competition-content') ?? root;
    const child = { kind: 'come-play', row, trigger, scrollTop: scroller.scrollTop }; planChild = child; stopStream(); section.hidden = true;
    try {
      child.view = comePlay.mount({ root, source: { podId: comePlay.podId, planId: row.id, planRevision: row.revision },
        isCurrent: () => planChild === child && live(), onBack: () => returnFromPlanChild(), onUnavailable: reason => {
          if (['COME_PLAY_AUTH', 'COME_PLAY_STALE'].includes(reason)) unavailable(); else returnFromPlanChild('The come-play card is unavailable.');
        } });
    } catch { section.hidden = false; planChild = undefined; if (live()) startStream(); status.textContent = 'The come-play card is unavailable.'; }
  }
  const ownScheduledMeetup = row => !row.removed && row.isMine && row.kind === 'meetup' && row.content.status === 'scheduled';
  function nearPlan(row) {
    return !planObserver || approachingPlans.has(articles.get(row.id)?.item);
  }
  function observePlans(rows) {
    if (typeof win?.IntersectionObserver !== 'function' || !(privateChallenges || comePlay || podToPodContext)) return;
    const plans = new Set(rows.filter(ownScheduledMeetup).map(row => articles.get(row.id).item));
    for (const item of observedPlans) if (!plans.has(item)) {
      planObserver.unobserve(item); observedPlans.delete(item); approachingPlans.delete(item);
    }
    if (!plans.size) return;
    planObserver ??= new win.IntersectionObserver(changes => {
      if (!live()) return;
      let entered = false;
      for (const { target, isIntersecting } of changes) {
        if (!observedPlans.has(target)) continue;
        if (isIntersecting) { approachingPlans.add(target); entered = true; }
        else approachingPlans.delete(target);
      }
      if (entered && !planChild) {
        checkPlanCapabilities(visibleRows());
        drainPreflights(); drainPrivatePreflights();
      }
    }, { root: root.closest?.('.competition-content') ?? null, rootMargin: '96px 0px' });
    for (const item of plans) if (!observedPlans.has(item)) {
      observedPlans.add(item); planObserver.observe(item);
    }
  }
  let planProbesStarted = false;
  function checkPlanCapabilities(rows) {
    if (paused || planProbesStarted || !discussions || selectedReply || selectedInvitation || !live() || !rows.some(row => ownScheduledMeetup(row) && nearPlan(row))) return;
    planProbesStarted = true;
    if (typeof comePlay?.probe === 'function' && typeof comePlay?.mount === 'function') {
      try { comePlayProbe = comePlay.probe(); void comePlayProbe.opened.then(capability => {
        if (live() && comePlayProbe.isCurrent()) { comePlayEnabled = capability?.enabled === true && capability.canPublish !== false; offerComePlay(visibleRows()); }
      }, () => {}); } catch { /* Optional capability never blocks Discussions. */ }
    }
    if (typeof privateChallenges?.probe === 'function' && typeof privateChallenges?.mount === 'function') {
      try {
        privateProbe = privateChallenges.probe();
        void privateProbe.opened.then(capability => { if (live() && privateProbe.isCurrent()) { privateCapability = capability; queuePrivatePreflights(visibleRows()); } }, error => {
          if (['PRIVATE_CHALLENGE_AUTH', 'PRIVATE_CHALLENGE_STALE'].includes(error?.code)) unavailable();
        });
      } catch { /* Missing capability leaves no source entry. */ }
    }
  }
  function offerComePlay(rows) {
    if (!comePlayEnabled || !live() || planChild) return;
    for (const row of rows) {
      if (!ownScheduledMeetup(row)) continue;
      const article = articles.get(row.id), actions = article?.item.querySelector('.pod-group-actions');
      if (!actions || actions.querySelector('[data-come-play-plan]')) continue;
      const trigger = button('Public come-play card', () => openComePlay(row, trigger)); trigger.dataset.comePlayPlan = row.id; trigger.dataset.entryId = row.id;
      actions.append(trigger); article.controls.push(trigger); rowControls.push(trigger);
    }
  }
  function queuePrivatePreflights(rows) {
    if (privateCapability?.newInvitesEnabled !== true || !privateProbe?.isCurrent() || planChild) return;
    for (const [id, record] of privatePreflights) {
      if (!rows.includes(record.row) || !ownScheduledMeetup(record.row)) {
        record.trigger?.remove(); privatePreflights.delete(id);
        const article = articles.get(id); if (article) article.controls = article.controls.filter(control => control !== record.trigger);
        const index = rowControls.indexOf(record.trigger); if (index >= 0) rowControls.splice(index, 1);
      }
    }
    for (const row of rows) {
      if (!ownScheduledMeetup(row)) continue;
      let record = privatePreflights.get(row.id);
      if (!record) { record = { row, state: 'waiting' }; privatePreflights.set(row.id, record); }
      const article = articles.get(row.id), actions = article?.item.querySelector('.pod-group-actions');
      if (!actions || record.trigger?.parentNode === actions) continue;
      const trigger = button('Challenge a player as this Pod', () => { if (record.state === 'eligible') openPrivateChallenge(record); });
      trigger.dataset.entryId = row.id; trigger.dataset.privateAccountChallengePlan = row.id; trigger.hidden = record.state !== 'eligible';
      record.trigger = trigger; actions.append(trigger); article.controls.push(trigger); rowControls.push(trigger);
    }
    drainPrivatePreflights();
  }
  function drainPrivatePreflights() {
    if (!live() || paused || planChild) return;
    for (const record of privatePreflights.values()) {
      if (privatePreflightsRunning >= 1) break;
      if (record.state !== 'waiting' || !nearPlan(record.row) || !currentPrivatePreflight(record)) continue;
      record.state = 'reading'; privatePreflightsRunning++;
      void (async () => {
        try {
          await privateProbe.preflight({ sourcePodId: privateChallenges.sourcePodId, planId: record.row.id, planRevision: record.row.revision });
          if (!currentPrivatePreflight(record)) return;
          record.state = 'eligible';
          const scroller = root.closest?.('.competition-content') ?? root, focused = doc.activeElement;
          const anchor = root.contains(focused) ? focused : undefined, before = anchor?.getBoundingClientRect?.().top;
          record.trigger.hidden = false;
          if (before !== undefined) scroller.scrollTop += anchor.getBoundingClientRect().top - before;
        } catch (error) {
          if (['PRIVATE_CHALLENGE_AUTH', 'PRIVATE_CHALLENGE_STALE'].includes(error?.code)) unavailable();
          else if (currentPrivatePreflight(record)) record.state = 'denied';
        }
        finally { if (record.state === 'reading') record.state = 'waiting'; privatePreflightsRunning--; if (!closed) drainPrivatePreflights(); }
      })();
    }
  }
  function drainPreflights() {
    if (!live() || paused || planChild) return;
    for (const record of representedPreflights.values()) {
      if (preflightsRunning >= 2) break;
      if (record.state !== 'waiting' || !nearPlan(record.row) || !currentPreflight(record)) continue;
      record.state = 'reading'; preflightsRunning++;
      void (async () => {
        try {
          const { data } = await handle.podToPod.preflight({ planId: record.row.id, planRevision: record.row.revision });
          if (!currentPreflight(record)) return;
          if (data.podId !== podToPodContext.podId || data.planId !== record.row.id || data.planRevision !== record.row.revision || data.eligible !== true) return;
          record.state = 'eligible';
          const scroller = root.closest?.('.competition-content') ?? root, focused = doc.activeElement;
          const anchor = root.contains(focused) ? focused : undefined, before = anchor?.getBoundingClientRect?.().top;
          record.trigger.hidden = false;
          if (before !== undefined) scroller.scrollTop += anchor.getBoundingClientRect().top - before;
        } catch { if (currentPreflight(record)) record.state = 'denied'; }
        finally { preflightsRunning--; if (!closed) drainPreflights(); }
      })();
    }
  }
  function replyController(row) {
    let thread = replies.get(row.id);
    if (!thread) {
      const canUseReplies = () => live() && ready && !reading && !action && !uncertain && !repliesReading();
      thread = createPodReplies({ row, handle, node, button, live, createId, run,
        report: canReport ? openReport : undefined,
        initialSelection: selectedReply?.parentId === row.id ? selectedReply : undefined,
        canRead: canUseReplies, canMutate: canUseReplies,
        changed: detail => {
          if (detail?.unavailable) {
            uiEpoch++; stopStream(); retireThread(row.id);
            entries = entries.filter(item => item.id !== row.id); recent = recent.filter(item => item.id !== row.id);
            drawRows(); status.textContent = 'This discussion is no longer available.'; startStream();
          }
          if (detail?.parentRemoved) { mergeEntry({ id: row.id, kind: row.kind, removed: true }); drawRows(); }
          controls();
        }, select: value => {
          if (!value && selectedReplies !== thread) return;
          selectedReplies = value;
          for (const current of replies.values()) current.selected(current === selectedReplies);
          if (ready) startStream();
        } });
      replies.set(row.id, thread);
    }
    thread.update(row); return thread;
  }
  function drawRows({ historyNotice } = {}) {
    if (!live()) return;
    if (discussions && edit && [...entries, ...recent].some(row => row.id === edit.row.id && row.removed)) endEdit();
    const scroll = list.scrollTop, scrollRoot = root.closest?.('.competition-content') ?? root, focused = doc.activeElement;
    const viewport = scrollRoot.getBoundingClientRect?.();
    const intersectsHost = el => {
      const rect = el?.getBoundingClientRect?.();
      return rect && viewport && rect.bottom > viewport.top && rect.top < viewport.bottom;
    };
    const visible = [...list.children].find(el => el.dataset.entryId && intersectsHost(el));
    const anchorId = visible?.dataset.entryId, anchorTop = visible?.getBoundingClientRect?.().top;
    const draft = intersectsHost(focused) && ([...forms].some(model => model.form.contains(focused))
      || seating?.panel.contains(focused) || discussions && [...replies.values()].some(thread => thread.panel.contains(focused))) ? focused : null;
    const draftTop = draft?.getBoundingClientRect?.().top;
    const controlTop = intersectsHost(focused) && (focused === older || focused === continuation || invitation?.panel.contains(focused)) ? focused.getBoundingClientRect?.().top : undefined;
    const restore = rowControls.includes(focused) ? { id: focused.dataset.entryId, action: focused.textContent } : null;
    // Keep anchor priority from before status insertion, replacement or removal.
    if (historyNotice !== undefined) historyStatus.textContent = historyNotice;
    rowControls.length = 0;
    const rows = visibleRows();
    if (seating && !rows.some(row => row.id === seating.row.id && row.revision === seating.row.revision && row.content?.status === 'scheduled')) closeSeating();
    if (invitation && !rows.some(row => row.id === invitation.row.id && row.revision === invitation.row.revision && row.content.status === 'scheduled')) {
      if (uncertain?.invitation === invitation || action?.invitation === invitation) { unavailable(); return; }
      invitation.panel.remove(); invitation = null;
    }
    const panelArticle = invitation?.panel.closest('article');
    const nodes = rows.map(row => {
      const cached = articles.get(row.id);
      if (cached?.row === row) { rowControls.push(...cached.controls); return cached.item; }
      const item = node('article'); item.dataset.entryId = row.id;
      item.append(node('strong', row.removed ? 'Post removed' : row.author.label));
      if (!row.removed && discussions) { const stamp = node('time', new Date(row.createdAt).toLocaleString(undefined,
        { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })); stamp.dateTime = new Date(row.createdAt).toISOString(); item.append(stamp); }
      if (!row.removed && ['message', 'post'].includes(row.kind)) item.append(node('p', row.content.text, 'pod-group-text'));
      else if (!row.removed) {
        const body = row.content, wall = wallFields(formatter(body.timeZone), body.startsAt);
        const offset = new Intl.DateTimeFormat('en', { timeZone: body.timeZone, timeZoneName: 'shortOffset' })
          .formatToParts(body.startsAt).find(part => part.type === 'timeZoneName').value;
        const when = node('time', wall.date + ' ' + wall.time + ' ' + body.timeZone + ' (' + offset + ')');
        when.dateTime = new Date(body.startsAt).toISOString();
        item.append(node('h3', body.title), when, node('p', body.status === 'cancelled' ? 'Cancelled' : 'Scheduled'),
          node('p', places[body.place.kind] + ' · ' + body.place.label, 'pod-group-place'));
      }
      if (!row.removed && row.story) item.append(renderGameStory(doc, row.story));
      const actions = node('div', undefined, 'pod-group-actions');
      function addAction(label, operation) {
        const el = button(label, () => {
          if (!reading && !repliesReading() && !action && !uncertain && (entries.includes(row) || recent.includes(row)) && list.contains(el)) operation(el);
        });
        el.dataset.entryId = row.id; actions.append(el); rowControls.push(el); return el;
      }
      if (!exactPlan && !row.removed && challengeContext && row.kind === 'meetup' && row.content.status === 'scheduled') {
        addAction(row.isMine ? 'Invite a player' : 'Private invitation', trigger => openInvitation(row, trigger));
      }
      if (!row.removed && row.isMine && row.kind === 'meetup' && row.content.status === 'scheduled' && friendlyView) {
        addAction('Start a challenge', trigger => friendlyView.start(row, trigger)).dataset.privateChallengePlan = row.id;
        if (playerToPodContext && handle.playerToPod) addAction('Request a Pod challenge', trigger => friendlyView.requestFromMeetup(row, trigger)).dataset.privatePodChallengePlan = row.id;
      }
      if (!row.removed && discussions && !selectedReply && !selectedInvitation && row.kind === 'meetup' && row.content.status === 'scheduled'
        && typeof handle.attendanceState === 'function' && typeof handle.changeAttendance === 'function') {
        addAction(row.isMine ? 'Manage seats' : 'Planned-game seats', trigger => openSeating(row, trigger)).dataset.seatPlan = row.id;
      }
      if (!exactPlan && !row.removed && row.isMine && row.actions.edit) addAction('Edit', () => beginEdit(row));
      if (!row.removed && canReport && Object.hasOwn(podReportKinds, row.kind)) addAction('Report', trigger => openReport(row, trigger));
      if (exactPlan) {
        item.append(actions);
        articles.set(row.id, { row, item, controls: [...actions.children] });
        return item;
      }
      if (row.isMine && row.kind === 'meetup' && row.content.status === 'scheduled' && row.actions.cancel) addAction('Cancel meetup', () => run({ operation: 'cancel',
        send: () => handle.cancel(row.id, { requestId: createId(), expectedRevision: row.revision }) }));
      if (!row.removed && row.actions.remove) addAction('Remove', () => run({ operation: 'remove', send: () => handle.remove(row.id) }));
      item.append(actions);
      if (discussions) {
        const thread = replyController(row);
        thread.toggle.dataset.entryId = row.id;
        actions.append(thread.toggle);
        rowControls.push(thread.toggle);
        if (cached?.item.parentNode === list) {
          const protectedNodes = new Set([thread.panel, invitation?.row.id === row.id ? invitation.panel : null,
            seating?.row.id === row.id ? seating.panel : null]);
          for (const child of [...cached.item.children]) if (!protectedNodes.has(child)) child.remove();
          const before = [...cached.item.children].find(child => protectedNodes.has(child)) ?? null;
          for (const child of [...item.children]) cached.item.insertBefore(child, before);
          articles.set(row.id, { row, item: cached.item, controls: [...actions.children] }); return cached.item;
        }
        item.append(thread.panel);
      }
      if (invitation?.row.id === row.id && panelArticle?.parentNode === list) {
        // Keep the open picker and its focused control connected during a live update.
        for (const child of [...panelArticle.children]) if (child !== invitation.panel) child.remove();
        for (const child of [...item.children]) panelArticle.insertBefore(child, invitation.panel);
        articles.set(row.id, { row, item: panelArticle, controls: [...actions.children] }); return panelArticle;
      }
      articles.set(row.id, { row, item, controls: [...actions.children] }); return item;
    });
    if (!nodes.length) nodes.push(node('p', nextCursor ? 'Choose Load older to keep reading.' : 'No ' + historyLabel + ' in this window.'));
    for (const old of [...list.children]) if (!nodes.includes(old)) old.remove();
    const focusedNode = nodes.find(el => el.contains(doc.activeElement));
    for (let index = nodes.length - 1; index >= 0; index--) {
      const item = nodes[index], next = nodes[index + 1] ?? null;
      if (item !== focusedNode && (item.parentNode !== list || list.children[[...list.children].indexOf(item) + 1] !== next)) {
        if (item.parentNode === list && typeof list.moveBefore === 'function') list.moveBefore(item, next); else list.insertBefore(item, next);
      }
    }
    const shown = new Set(rows.map(row => row.id));
    for (const id of articles.keys()) if (!shown.has(id)) { articles.delete(id); replies.get(id)?.close(); replies.delete(id); order.delete(id); }
    if (exactPlan) return;
    observePlans(rows);
    checkPlanCapabilities(rows);
    queuePreflights(rows);
    queuePrivatePreflights(rows);
    offerComePlay(rows);
    if (restore) (rowControls.find(el => el.dataset.entryId === restore.id && el.textContent === restore.action) ?? list).focus({ preventScroll: true });
    if (live() && !postOpen) {
      list.scrollTop = scroll;
      // Native anchoring may already have compensated. Correct only the
      // remaining visible-anchor delta against the current host position.
      if (draftTop !== undefined && doc.activeElement === draft) {
        scrollRoot.scrollTop += draft.getBoundingClientRect().top - draftTop;
      } else if (controlTop !== undefined && doc.activeElement === focused && focused.isConnected) {
        scrollRoot.scrollTop += focused.getBoundingClientRect().top - controlTop;
      } else if (anchorId && anchorTop !== undefined) {
        const anchor = articles.get(anchorId)?.item; if (anchor?.isConnected) scrollRoot.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
      }
    }
  }
  function readError() { if (live()) status.textContent = 'Could not load this page. Choose Refresh to try again.'; }
  function mergePage(values) {
    const merged = new Map(entries.map(row => [row.id, row]));
    for (const row of [...values, ...recent].map(retainedRoot)) {
      if (!discussions && removedIds.has(row.id)) continue;
      const current = merged.get(row.id);
      if (!current || (discussions ? !current.removed && (row.removed || current.revision < row.revision) : current.revision < row.revision)) merged.set(row.id, row);
    }
    const received = new Set(values.map(row => row.id));
    recent = recent.filter(row => !received.has(row.id));
    // Receipt/live overlays remain separately bounded and never alter the cursor.
    for (const row of recent) if (!entries.some(value => value.id === row.id) && !received.has(row.id)) merged.delete(row.id);
    entries = discussions ? [...merged.values()] : [...merged.values()].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  }
  const rollingPause = 'Older loading paused to preserve visible or protected messages. Scroll farther, finish the edit or close the invitation, or use Continue to older messages.';
  function protectedRow(id) {
    return postOpen && postPosition?.anchor?.id === id || edit?.row.id === id || invitation?.row.id === id || seating?.row.id === id
      || replies.get(id)?.protected || articles.get(id)?.item.contains(doc.activeElement);
  }
  function canTrimNewerPage(additional = []) {
    if (physicalPages.length < HISTORY_WINDOW_PAGES) return true;
    if (action || uncertain) return false;
    const keep = new Set([...physicalPages.slice(1).flatMap(page => page.ids), ...additional, ...recent.map(row => row.id)]);
    const current = new Set(entries.map(row => row.id));
    const outgoing = physicalPages[0].ids.filter(id => current.has(id) && !keep.has(id));
    if (!outgoing.length) return true;
    const scroller = root.closest?.('.competition-content') ?? root, viewport = scroller.getBoundingClientRect?.();
    if (!viewport || !Number.isFinite(viewport.top)) return false;
    return outgoing.every(id => {
      if (protectedRow(id)) return false;
      const item = articles.get(id)?.item, rect = item?.getBoundingClientRect?.();
      return item?.isConnected && rect && Number.isFinite(rect.bottom) && rect.bottom <= viewport.top;
    });
  }
  async function load(mode, buffer = false) {
    if (!live() || paused || physicalRead || reading || repliesReading() || action || mode !== 'latest' && uncertain) return false;
    if ((mode === 'continue' || mode === 'newer') && (edit || invitation || seating || [...replies.values()].some(thread => thread.protected))) {
      status.textContent = 'Finish or discard your edit and close the invitation before changing history windows.'; return false;
    }
    const position = mode === 'latest' ? [null] : mode === 'newer' ? trail.slice(0, -1) : mode === 'continue' ? [...trail, nextCursor].slice(-20) : trail;
    const cursor = mode === 'older' ? nextCursor : position.at(-1);
    if (mode !== 'latest' && cursor === undefined || mode === 'older' && !nextCursor) return false;
    if (mode === 'older' && !canTrimNewerPage()) { drawRows({ historyNotice: rollingPause }); controls(); return false; }
    const token = { epoch: uiEpoch, mode }; physicalRead = token; reading = mode !== 'older';
    const observedNotice = noticeVersion; controls();
    if (mode === 'older') drawRows({ historyNotice: 'Loading older messages…' });
    else status.textContent = 'Loading messages…';
    try {
      // A deleted newest item can leave the opener with no readable content.
      // Keep the normal bounded window but let the server defer rows after the first body.
      const firstGap = buffer && discussions && physicalPages.length === 1 && physicalPages[0].opening && !selectedEntryOnly
        && !hasReadableRow();
      const result = await handle.history({ limit: HISTORY_BATCH_SIZE, direction: 'desc', cursor, ...(firstGap ? { firstReadable: true } : {}) });
      if (!live() || token.epoch !== uiEpoch) return false;
      const values = retainedPage(result.data.entries);
      if (mode !== 'older' && [...replies].some(([id, thread]) => thread.protected && !result.data.entries.some(row => row.id === id))) {
        status.textContent = 'Close replies and finish or clear reply drafts before changing this history window.'; return false;
      }
      const ids = [...new Set(values.map(row => row.id))];
      if (mode === 'older') {
        if (!canTrimNewerPage(ids)) { drawRows({ historyNotice: rollingPause }); return false; }
        const rolling = physicalPages.length >= HISTORY_WINDOW_PAGES;
        const keptPages = rolling ? physicalPages.slice(1) : physicalPages;
        physicalPages = [...keptPages, { cursor, ids }];
        mergePage(values);
        if (rolling) {
          const retained = new Set(physicalPages.flatMap(page => page.ids));
          entries = entries.filter(row => retained.has(row.id));
          trail = [...trail, physicalPages[0].cursor].slice(-20);
        }
      } else {
        trail = position; entries = discussions ? values : values.filter(row => !removedIds.has(row.id)); recent = [];
        physicalPages = [{ cursor, ids }];
      }
      nextCursor = result.data.nextCursor;
      selectedEntryOnly = false;
      if (mode === 'latest' && observedNotice === noticeVersion) streamNotice.textContent = ''; flushIncoming();
      delivery.hidden = true; delivery.textContent = ''; drawRows({ historyNotice: '' });
      if (mode !== 'older' && !uncertain && live()) status.textContent = '';
      return true;
    } catch {
      stopOlder?.pauseBuffer?.();
      if (live() && token.epoch === uiEpoch) {
        if (mode === 'older' || mode === 'continue') drawRows({ historyNotice: mode === 'older'
          ? 'Could not load older messages. Choose Load older to retry.' : 'Could not change windows. Choose Continue to older messages to retry.' });
        else readError();
      }
      return false;
    }
    finally {
      if (live() && physicalRead === token) {
        physicalRead = null; reading = false;
        if (token.epoch !== uiEpoch || historyStatus.textContent === 'Loading older messages…') drawRows({ historyNotice: '' });
        if (incoming.size) { flushIncoming(); drawRows(); } controls();
      }
    }
  }
  async function clearBlockedHistory(job, confirmed) {
    stopStream(); incoming.clear(); selectedReply = undefined;
    invitation?.panel.replaceChildren(); invitation = null; closeSeating(); closeReport();
    entries = []; recent = []; trail = [null]; physicalPages = []; nextCursor = null;
    list.replaceChildren(); rowControls.length = 0;
    const current = () => live() && action === job;
    try { entries = await recheckDrafts(current, job.invitation.row.id); }
    catch { unavailable(); return; }
    if (!current()) return;
    if (!selectedInvitation) { drawRows({ historyNotice: '' }); startStream(); }
    status.textContent = (confirmed ? 'Host blocked.' : 'Could not confirm the block.') +
      ' Check My profile → Settings → Blocked players and game hosts.' + (selectedInvitation ? '' : ' Refresh to see current messages.');
    status.tabIndex = -1; status.focus({ preventScroll: true });
  }
  async function run(job, again = false) {
    if (!live() || paused || !ready || action || reading || repliesReading() || (uncertain && (!again || job !== uncertain))) return;
    // A reply changes only its thread. Keep a current older page eligible,
    // without reviving a page invalidated by an earlier timeline change.
    const keepOlderPage = job.reply && physicalRead?.mode === 'older' && physicalRead.epoch === uiEpoch;
    uiEpoch++;
    if (keepOlderPage) physicalRead.epoch = uiEpoch;
    // WebKit can move focus from the textarea to the Discussions surface
    // before a Post or Retry tap. A later move there must not claim focus.
    const startedOnSurface = doc.activeElement === root;
    action = job; controls();
    if (job.invitation) job.invitation.notice.textContent = job.operation === 'blockMeetupInvitations' ? 'Blocking this host…'
      : again ? 'Retrying the same private invitation update…' : 'Updating private invitation…';
    if (job.seating) job.seating.notice.textContent = again ? 'Retrying seat update…' : 'Updating seats…';
    if (job.report === reportForm && reportForm) reportForm.notice.textContent = 'Sending report…';
    let revealId;
    if (job.operation === 'create') {
      status.textContent = again ? 'Retrying the same request…' : 'Sending…';
      job.composer.form.append(delivery);
      delivery.textContent = again ? 'Retrying the same request…' : 'Sending… ' + job.preview; delivery.hidden = false;
    }
    try {
      const result = await (again ? handle.retry() : job.send());
      if (!live() || action !== job) return;
      uncertain = null;
      if (job.report) {
        closeReport(true);
        status.textContent = ({ dismissed: 'A Pod admin or moderator reviewed your report.', removed: 'The reported source was removed.' })[result.data.report.state]
          ?? 'Report sent to Pod admins and moderators.';
        return;
      }
      if (job.reply) { job.received(result.data); if (live()) status.textContent = 'Reply saved.'; return; }
      if (job.seating) {
        if (job.seating === seating) { job.received(result.data); seating.notice.textContent = 'Seats updated.'; }
        return;
      }
      if (job.operation === 'changeChallenge') {
        if (job.invitation === invitation) job.received(result.data);
        if (live() && invitation === job.invitation) job.invitation.notice.textContent = 'Private invitation updated.';
        return;
      }
      if (job.operation === 'blockMeetupInvitations') {
        await clearBlockedHistory(job, true);
        return;
      }
      if (job.operation === 'remove') {
        if (discussions) {
          const previous = entries.find(row => row.id === result.data.id) ?? recent.find(row => row.id === result.data.id);
          if (previous) mergeEntry({ id: previous.id, kind: previous.kind, removed: true });
        } else {
          rememberRemoved(result.data.id);
          entries = entries.filter(row => row.id !== result.data.id);
          recent = recent.filter(row => row.id !== result.data.id);
        }
        if (edit?.row.id === result.data.id) endEdit();
      } else {
        const saved = result.data.entry;
        mergeEntry(saved, true);
        if (job.operation === 'create') {
          delivery.textContent = ''; delivery.hidden = true;
          if (job.canReveal(startedOnSurface)) revealId = saved.id;
        }
        job.done?.(saved);
      }
      drawRows();
      if (live()) status.textContent = job.operation === 'remove' ? 'Removed.' : 'Saved.';
      if (live() && revealId) {
        if (job.composeVisit !== null && job.composeVisit !== undefined) leavePostComposer({ restore: false });
        const item = list.querySelector(`article[data-entry-id="${revealId}"]`);
        item?.scrollIntoView({ block: job.composeVisit !== null && job.composeVisit !== undefined ? 'start' : 'nearest' });
        if (job.composeVisit !== null && job.composeVisit !== undefined && item) { item.tabIndex = -1; item.focus({ preventScroll: true }); }
      }
    } catch (error) {
      if (!live() || action !== job) return;
      delivery.textContent = ''; delivery.hidden = true;
      if (job.operation === 'blockMeetupInvitations' && error?.code === 'POD_GROUP_UNKNOWN') {
        await clearBlockedHistory(job, false); return;
      }
      if (job.operation === 'blockMeetupInvitations' && error?.code === 'GROUP_CONTENT_LIMIT') {
        const { notice, blockNotice, blockButton } = job.invitation;
        notice.textContent = '';
        blockNotice.className = '';
        blockNotice.textContent = blockListFullMessage;
        if (doc.activeElement === blockButton) blockNotice.focus({ preventScroll: true });
        blockButton.hidden = true;
        return;
      }
      if (error?.code === 'POD_GROUP_UNKNOWN' || (again && (error?.code === 'POD_GROUP_UNAVAILABLE'
        || error?.code === 'GROUP_ROUTE_UNAVAILABLE' || error?.code?.startsWith('GROUP_HTTP_')))) {
        uncertain = job;
        if (job.invitation) job.invitation.notice.textContent = 'The update may have applied. You can retry the same invitation update.';
        else if (job.seating === seating && seating) seating.notice.textContent = 'The update may have applied. You can retry the same seat update.';
        else if (job.report === reportForm && reportForm) reportForm.notice.textContent = 'Could not confirm delivery. Retry the same request.';
        else status.textContent = 'The change may have applied. Refresh to check, or retry the same request.';
      } else {
        uncertain = null;
        if (job.report === reportForm && reportForm) {
          reportForm.notice.textContent = error?.code === 'GROUP_CONTENT_UNAVAILABLE' ? 'This source is no longer available.'
            : 'Could not send the report. Try again.';
          return;
        }
        if (job.invitation && invitation === job.invitation) {
          invitation.output.replaceChildren(); invitation.notice.textContent = 'Choose Check invitation for the current response.'; return;
        }
        if (job.seating && job.seating === seating) {
          seating.notice.textContent = error?.code === 'GROUP_CONTENT_ATTENDANCE_FULL'
            ? job.seatOperation === 'confirm' ? 'All seats are reserved. Check seats for the current count.'
              : 'That capacity cannot fit the reserved seats. Check seats for the current count.'
            : error?.code === 'GROUP_CONTENT_LIMIT' ? 'This meetup reached its private participation limit.'
              : 'Choose Check seats before trying again.';
          const form = error?.code === 'GROUP_CONTENT_ATTENDANCE_FULL' && seating.output.querySelector('form');
          const focused = seating.output.contains(doc.activeElement);
          if (form) seating.output.replaceChildren(form);
          else seating.output.replaceChildren();
          if (focused) seating.panel.focus({ preventScroll: true });
          return;
        }
        if (job.failed?.(error)) { status.textContent = ''; return; }
        status.textContent = error?.code === 'GROUP_CONTENT_ABORTED' ? 'That reply wasn’t saved. Send it again.'
          : error?.code === 'POD_GROUP_INPUT' ? 'Check the fields and try again.'
          : 'Check the current conversation before making another change.';
      }
    } finally {
      if (live() && action === job) { action = null; controls(); }
    }
  }
  async function start() {
    reading = true; controls();
    try {
      const page = await handle.opened;
      if (!live()) return;
      if (exactPlan) {
        const [row] = page.data.entries;
        if (!discussions || page.data.podId !== exactPlan.podId || page.data.entries.length !== 1
          || page.data.nextCursor !== null || page.data.following || row.removed || row.kind !== 'meetup'
          || row.id !== exactPlan.planId || row.revision !== exactPlan.revision || row.content.status !== 'scheduled') return unavailable();
      }
      if (selectedMeetup && (page.data.podId !== selectedMeetup.podId || !page.data.entries.some(row =>
        !row.removed && row.kind === 'meetup' && row.content.status === 'scheduled'
        && row.id === selectedMeetup.planId && row.revision === selectedMeetup.revision))) {
        unavailable(); return;
      }
      if (selectedPost && !page.data.entries.some(row => !row.removed && row.kind === 'post' && row.id === selectedPost)) {
        unavailable(); return;
      }
      entries = retainedPage(page.data.entries); nextCursor = page.data.nextCursor;
      physicalPages = [{ cursor: null, ids: [...new Set(entries.map(row => row.id))], opening: true }];
      if (discussions && page.data.following) {
        // Preserve both physical boundaries for trimming and the Newer action.
        const olderEntries = retainedPage(page.data.following.entries);
        physicalPages.push({ cursor: nextCursor, ids: olderEntries.map(row => row.id) });
        mergePage(olderEntries);
        nextCursor = page.data.following.nextCursor;
        stopOlder?.useBufferPage?.();
      }
      drawRows();
      if (!live()) return;
      ready = true;
      if (selectedReply) replies.get(selectedReply.parentId)?.revealSelection();
      if (selectedMeetup) {
        const title = articles.get(selectedMeetup.planId)?.item.querySelector('h3');
        if (title) { title.tabIndex = -1; title.focus(); }
      }
      if (selectedPost || focusEntryId) {
        const article = articles.get(selectedPost || focusEntryId)?.item;
        if (article) { article.tabIndex = -1; article.focus(); }
      }
      if (selectedInvitation) {
        subscription = handle.subscribe?.({}, { onEntry() {}, onMissed() {}, onClosed: unavailable });
      } else startStream();
    } catch { if (selectedInvitation || selectedMeetup || selectedPost || exactPlan) unavailable(); else readError(); }
    finally { if (live()) { reading = false; if (incoming.size) { flushIncoming(); drawRows(); } controls(); } }
    if (exactPlan && live() && ready) {
      const trigger = rowControls.find(el => el.dataset.seatPlan === exactPlan.planId);
      if (!trigger) return unavailable();
      openSeating(entries[0], trigger);
    }
    if (selectedInvitation && live() && ready) rowControls.find(el => el.dataset.entryId === selectedInvitation.planId)?.click();
  }
  owner = { close };
  const previous = mounted.get(root);
  mounted.set(root, owner); previous?.close();
  if (mounted.get(root) === owner) {
    root.append(section);
    if (!exactPlan && discussions && Array.isArray(friendlyChallengeMembers) && handle.friendly && !selectedReply && !selectedInvitation) {
      friendlyView = createPodFriendlyChallengesView({ root, discussions: section, api: handle.friendly, members: friendlyChallengeMembers, live, createId,
        playerToPod: playerToPodContext && handle.playerToPod ? { ...playerToPodContext, api: handle.playerToPod } : undefined,
        podToPod: podToPodContext && handle.podToPod ? { ...podToPodContext, api: handle.podToPod } : undefined });
    }
  }
  // The request handle already started its open. Observe its settlement even
  // if the screen was retired before it could display the first page.
  if (!live()) return { close, ready: Promise.resolve(handle.opened).then(() => {}, () => {}) };
  if (selectedInvitation) {
    section.append(status, list);
    doc.addEventListener('visibilitychange', visibility); win?.addEventListener('pagehide', unavailable);
    return { close, ready: start() };
  }
  pagination.append(newer, refresh);
  const messageComposer = makeForm(discussions ? 'post' : 'message'), meetupComposer = makeForm('meetup');
  const composeShortcuts = node('div', undefined, 'pod-group-actions');
  function postBlocked(model) {
    return Boolean(model !== messageComposer && (!ready || reading)
      || action && action.composer !== model || uncertain && uncertain.composer !== model);
  }
  function enterPostComposer(model) {
    if (!live() || postOpen || postBlocked(model)) return false;
    const trigger = postShortcuts.get(model);
    const host = root.closest?.('.competition-content') ?? root, page = doc.scrollingElement;
    const scrollers = [...new Set([host, page].filter(Boolean))];
    const bounds = host.getBoundingClientRect?.(), top = Math.max(0, bounds?.top ?? 0);
    const bottom = Math.min(win?.innerHeight ?? bounds?.bottom ?? Infinity, bounds?.bottom ?? Infinity);
    const anchor = [...articles.values()].find(({ item }) => { const rect = item.getBoundingClientRect?.(); return rect && rect.bottom > top && rect.top < bottom; });
    postPosition = { host, scrolls: scrollers.map(el => ({ el, top: el.scrollTop })), listTop: list.scrollTop,
      anchor: anchor ? { id: anchor.row.id, top: anchor.item.getBoundingClientRect().top } : null };
    const input = model.inputs.text, start = input.selectionStart, end = input.selectionEnd;
    const { heading, submit } = messageComposer;
    postVisit++; postOpen = model; listPanel.hidden = true; postPanel.hidden = false; model.form.hidden = false;
    trigger.setAttribute('aria-expanded', 'true'); postFeedback.append(status, retry, delivery);
    heading.textContent = trigger.textContent;
    if (model === messageComposer) postHeader.append(submit);
    else messageComposer.form.append(submit);
    if (postHeader.parentNode !== model.form) model.form.prepend(postHeader, postContext);
    if (postFeedback.parentNode !== model.form) model.form.append(postFeedback);
    for (const el of scrollers) el.scrollTop = 0;
    postPanel.scrollIntoView({ block: 'start' });
    if (model.reveal) {
      heading.focus({ preventScroll: true });
      model.reveal();
    } else input.focus({ preventScroll: true });
    if (Number.isInteger(start) && Number.isInteger(end)) input.setSelectionRange(start, end);
    controls();
    return true;
  }
  function leavePostComposer({ restore = true } = {}) {
    if (!live() || !postOpen || restore && deckNotePosting()) return;
    const model = postOpen, trigger = postShortcuts.get(model), position = postPosition;
    postVisit++; postOpen = null; postPosition = null; model.form.hidden = true; postPanel.hidden = true; listPanel.hidden = false;
    trigger.setAttribute('aria-expanded', 'false'); feedbackHome.append(status, retry, delivery);
    if (restore && position) {
      for (const { el, top } of position.scrolls) el.scrollTop = top;
      list.scrollTop = position.listTop;
      const anchor = position.anchor && articles.get(position.anchor.id)?.item;
      if (anchor?.isConnected) {
        // New posts can make a previously short list scroll while the composer is open.
        const { host } = position;
        const scroller = host.scrollHeight > host.clientHeight ? host : doc.scrollingElement ?? host;
        scroller.scrollTop += anchor.getBoundingClientRect().top - position.anchor.top;
      }
      trigger.focus({ preventScroll: true });
    }
    controls();
  }
  function submitOwnedPost(job) {
    const model = job.composer, visit = postVisit;
    if (postOpen !== model) return;
    const currentVisit = () => postOpen === model && postVisit === visit;
    run({ ...job, composeVisit: visit,
      canReveal: startedOnSurface => currentVisit() && ownsPostFocus(model, startedOnSurface) && job.canReveal(),
    });
  }
  function composerShortcut(model, label, dedicated = false) {
    const trigger = button(label, () => {
      if (dedicated) {
        if (postOpen === model) leavePostComposer(); else enterPostComposer(model);
        return;
      }
      if (discussions) {
        const expanded = model.form.hidden;
        if (!expanded) trigger.focus();
        model.form.hidden = !expanded; trigger.setAttribute('aria-expanded', String(expanded));
        if (!expanded) return;
      }
      (model.inputs.text ?? model.inputs.title).focus(); model.form.scrollIntoView({ block: 'nearest' });
    });
    if (discussions) {
      model.form.id = 'pod-group-composer-' + ++composerSequence; model.form.hidden = true;
      trigger.setAttribute('aria-expanded', 'false'); trigger.setAttribute('aria-controls', model.form.id);
    }
    if (dedicated) postShortcuts.set(model, trigger);
    return trigger;
  }
  messageTrigger = composerShortcut(messageComposer, discussions ? 'Share a post' : 'Write message', discussions);
  composeShortcuts.append(messageTrigger,
    composerShortcut(meetupComposer, discussions ? 'Announce a meetup' : 'Announce meetup'));
  if (friendlyView) {
    friendlyTrigger = button('Private challenges', () => {
      if (ready && !reading && !repliesReading() && !action && !uncertain) friendlyView.pending(friendlyTrigger);
    });
    friendlyTrigger.dataset.privateChallenges = '';
    composeShortcuts.append(friendlyTrigger);
    if (playerToPodContext && handle.playerToPod) {
      podChallengeTrigger = button('Pod challenges', () => {
        if (ready && !reading && !repliesReading() && !action && !uncertain) friendlyView.podChallenges(podChallengeTrigger);
      });
      podChallengeTrigger.dataset.privatePodChallenges = '';
      composeShortcuts.append(podChallengeTrigger);
    }
    if (podToPodContext && handle.podToPod) {
      const representedTrigger = button('Pod-to-Pod challenges', () => {
        if (ready && !reading && !repliesReading() && !action && !uncertain) friendlyView.representedChallenges(representedTrigger);
      });
      representedTrigger.dataset.privateRepresentedChallenges = '';
      composeShortcuts.append(representedTrigger);
    }
  }
  let deckNoteComposer;
  const deckNotePosting = () => Boolean(deckNoteComposer && action?.composer === deckNoteComposer);
  if (discussions && gameStoriesEnabled === true) {
    const options = { doc, handle, podName, live, createId, submit: submitOwnedPost,
      canSubmit: () => live() && Boolean(postOpen?.reveal) && ready && !reading && !repliesReading() && !action && !uncertain };
    if (typeof handle.gameStorySources === 'function') {
      const model = createGameStoryComposer(options);
      forms.add(model); composeShortcuts.append(composerShortcut(model, 'Game story', true));
    }
    if (typeof handle.personalMomentSources === 'function') {
      const model = createPersonalMomentComposer(options);
      forms.add(model); composeShortcuts.append(composerShortcut(model, 'My moment', true));
    }
    if (typeof handle.deckFieldNoteSources === 'function') {
      deckNoteComposer = createDeckFieldNoteComposer({ ...options, composeVisit: () => postVisit });
      forms.add(deckNoteComposer); composeShortcuts.append(composerShortcut(deckNoteComposer, 'Deck field note', true));
    }
  }
  if (showBack) listPanel.append(button('Back', () => { if (!deckNotePosting()) { close(); onBack?.(); } }));
  const heading = showBack ? node('h2', discussions ? 'Discussions' : 'Conversation') : node('h3', discussions ? 'Discussions' : 'Messages');
  if (exactPlan) {
    listPanel.append(status, retry, list);
    section.append(listPanel);
  } else if (discussions) {
    postHeader = node('header', undefined, 'pod-post-compose-header');
    postBack = button('Back', () => leavePostComposer());
    postBack.className = 'pod-post-compose-back'; messageComposer.submit.className = 'primary-action';
    messageComposer.heading.id = messageComposer.form.id + '-title'; messageComposer.heading.tabIndex = -1;
    postPanel.setAttribute('aria-labelledby', messageComposer.heading.id);
    const fields = [...messageComposer.form.children].filter(el => el !== messageComposer.heading && el !== messageComposer.submit);
    postHeader.append(postBack, messageComposer.heading, messageComposer.submit);
    postContext = node('div', undefined, 'pod-post-compose-context');
    const mark = node('span', 'V', 'pod-post-compose-mark');
    mark.setAttribute('aria-hidden', 'true');
    const audience = node('div'); audience.append(node('strong', typeof podName === 'string' && podName.trim() ? podName : 'Your Pod'), node('small', 'Only members of this Pod'));
    postContext.append(mark, audience);
    messageComposer.form.replaceChildren(postHeader, postContext, ...fields, postFeedback);
    postPanel.append(...[...postShortcuts.keys()].map(model => model.form));
    feedbackHome.append(status, streamNotice, delivery, retry);
    listPanel.append(heading, feedbackHome, pagination, composeShortcuts, list, historyEnd, historyStatus, older, continuation, editor, meetupComposer.form);
    section.append(listPanel, postPanel);
  } else listPanel.append(heading, status, streamNotice, delivery, retry, pagination, composeShortcuts, list, historyEnd, historyStatus, older, continuation, editor,
    ...[...forms].map(model => model.form));
  function hasReadableRow() { return entries.some(row => !row.removed) || recent.some(row => !row.removed); }
  stopOlder = watchOlderBoundary({ root, boundary: older, buffer: true, autoReadAhead: () => !discussions || !hasReadableRow(),
    canLoad: () => live() && ready && !postOpen && !friendlyView?.active() && !planChild && !physicalRead && !reading && !repliesReading() && !action && !uncertain && Boolean(nextCursor) && canTrimNewerPage(),
    load: () => load('older', true) });
  doc.addEventListener('visibilitychange', visibility);
  win?.addEventListener('pagehide', unavailable);
  if (win?.MutationObserver) {
    observer = new win.MutationObserver(live);
    for (let el = root; el; el = el.parentElement) observer.observe(el, { childList: true, attributes: true, attributeFilter: ['hidden'] });
  }
  try { unsubscribe = onAuthChange?.(live); } catch { unavailable(); }
  if (closed && typeof unsubscribe === 'function') release(unsubscribe);
  const hasRootDraft = model => model.hasDrafts || model.composing || (model.inputs.text?.value || model.inputs.title?.value || model.inputs.mentionMemberId?.value);
  const hasDrafts = () => planChild?.view.hasDrafts() || [...forms].some(hasRootDraft) || [...replies.values()].some(thread => thread.hasDrafts);
  return { close, ready: start(), pauseDraft, hasDrafts, hasPrivateChallenge: () => Boolean(planChild && !planChild.kind), hasComePlay: () => planChild?.kind === 'come-play',
    canClose: () => planChild?.view?.canClose?.() !== false, blocksBack() {
    if (paused) return false;
    if (planChild) return planChild.view.back() === true;
    if (postOpen && live()) { leavePostComposer(); return true; }
    return friendlyView?.back() === true || deckNotePosting();
  },
    focusDraft() {
      if (paused) return;
      if (planChild?.view.hasDrafts()) { planChild.view.focusDraft(); return; }
      const pending = action?.composer ?? uncertain?.composer;
      const model = [postOpen, pending].find(value => value && hasRootDraft(value)) ?? [...forms].find(hasRootDraft);
      if (postOpen && postOpen !== model) leavePostComposer();
      if (postOpen && postOpen !== model) return;
      if (postShortcuts.has(model) && postOpen !== model && !enterPostComposer(model)) return;
      if (model?.focusDraft) model.focusDraft();
      else if (model) (model.inputs.text || model.inputs.title)?.focus();
      else [...replies.values()].find(thread => thread.hasDrafts)?.focusDraft();
    } };
}
