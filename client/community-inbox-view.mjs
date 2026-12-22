import { changeBrowserSubscription, signalDeviceChange, subscriptionDigest } from './game-alert-pause.mjs?v=3';

const mounted = new WeakMap();

export function mountCommunityInboxView({ root, handle, isForeground = () => true, onUnavailable, onOpenNotice, podNames = new Map(), loadPodNames } = {}) {
  mounted.get(root)?.close();
  const doc = root.ownerDocument, win = doc.defaultView;
  let closed = false, suspended = false, busy = false, items = [], nextCursor = null, trail = [null];
  const controls = [], preferenceControls = []; let preferences, privateInvitationsAvailable = false, meetupAnnouncementsAvailable = false, friendlyChallengesAvailable = false;
  let pushDevice, mentionsAvailable = false, podRepliesAvailable = false;
  let podLookupFailed = false;
  const section = doc.createElement('section'), status = doc.createElement('p'); status.setAttribute('role', 'status');
  const toolbar = doc.createElement('div'), list = doc.createElement('ol'), pagination = doc.createElement('div');
  toolbar.className = pagination.className = 'competition-actions'; list.className = 'community-updates-list'; list.setAttribute('role', 'list');
  const help = doc.createElement('p'); help.className = 'competition-help'; help.textContent = 'Quiet updates stay here without interrupting your game.';
  const settings = doc.createElement('details'), settingsBody = doc.createElement('div'); settings.className = 'community-update-settings';
  const summary = doc.createElement('summary'); summary.textContent = 'Update settings'; settings.append(summary, settingsBody);
  section.append(help, toolbar, ...(typeof handle.preferences === 'function' ? [settings] : []), status, list, pagination); root.replaceChildren(section);
  const owner = { close, ready: null, refresh, suspend, resume }; mounted.set(root, owner);
  function live() { return !closed && !suspended && mounted.get(root) === owner && isForeground() && handle.isCurrent(); }
  function close() {
    if (closed) return; closed = true; items = []; trail = []; nextCursor = null; preferences = pushDevice = undefined;
    doc.removeEventListener('visibilitychange', visibility); win?.removeEventListener('pagehide', unavailable);
    if (mounted.get(root) === owner) { mounted.delete(root); root.replaceChildren(); }
    handle.close();
  }
  function unavailable() { if (closed) return; close(); onUnavailable?.(); }
  function visibility() { if (doc.hidden) unavailable(); }
  async function refresh() { const page = await handle.history({ cursor: trail.at(-1), limit: 20 }); if (live()) apply(page); }
  function suspend(noticeId) {
    if (!live()) return null;
    const scroller = root.closest?.('.competition-content') ?? root;
    const origin = { noticeId, scrollTop: scroller.scrollTop || 0 }; suspended = true; root.replaceChildren(); return origin;
  }
  async function resume(origin, message) {
    if (closed || !handle.isCurrent() || !isForeground()) { unavailable(); return; }
    const page = await handle.history({ cursor: trail.at(-1), limit: 20 });
    if (closed || !handle.isCurrent() || !isForeground()) { unavailable(); return; }
    items = page.data.items; nextCursor = page.data.nextCursor;
    suspended = false;
    for (const control of preferenceControls) control.disabled = busy;
    root.replaceChildren(section); render(origin?.noticeId);
    status.textContent = message ?? '';
    const scroller = root.closest?.('.competition-content') ?? root; scroller.scrollTop = origin?.scrollTop ?? 0;
  }
  function node(tag, text) { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; }
  function button(label, action, collection = controls) {
    const el = node('button', label); el.type = 'button'; el.className = 'secondary-action'; el.disabled = busy;
    collection.push(el); el.addEventListener('click', () => { if (live() && !busy) void run(action, { element: el, focused: doc.activeElement === el }); }); return el;
  }
  async function checkMemberships() {
    let names;
    try { names = await loadPodNames(); }
    catch { /* Keep global settings available and allow a separate retry. */ }
    if (closed) return;
    if (!handle.isCurrent()) return unavailable();
    if (!live()) return;
    podLookupFailed = !names;
    podNames = names ?? new Map();
    render();
  }
  async function loadPreferences(context) {
    const saved = await handle.preferences();
    if (!live()) return;
    if (context && loadPodNames) {
      await checkMemberships();
      if (!live()) return;
    }
    preferences = saved.data.preferences;
    privateInvitationsAvailable = saved.data.privateInvitationsAvailable === true;
    meetupAnnouncementsAvailable = saved.data.meetupAnnouncementsAvailable === true;
    friendlyChallengesAvailable = saved.data.friendlyChallengesAvailable === true;
    mentionsAvailable = saved.data.mentionsAvailable === true;
    podRepliesAvailable = saved.data.podRepliesAvailable === true;
    drawPreferences();
    if (context) {
      context.restore = () => preferenceControls[0];
      if (typeof handle.pushState === 'function') {
        const device = await handle.pushState();
        if (live()) { pushDevice = device; drawPreferences(); }
      }
    }
  }
  async function changePreferences(change, index, context) {
    await handle.setPreferences(change); if (!live()) return; await loadPreferences();
    if (live()) { status.textContent = 'Update setting saved. Your past updates stay here.'; context.restore = () => preferenceControls[index]; }
  }
  async function saveOnBrowser(categories) {
    if (!win.Notification || !win.PushManager || !win.navigator.serviceWorker) {
      status.textContent = 'Device alerts are unavailable here. Updates still work in the app.'; return;
    }
    const permission = await win.Notification.requestPermission();
    if (!live()) return;
    if (permission !== 'granted') { status.textContent = 'Alerts were not enabled. You can still check Updates.'; return; }
    return changeBrowserSubscription(win, () => enroll(categories));
  }
  async function enroll(categories) {
    if (!live()) return;
    const worker = await win.navigator.serviceWorker.getRegistration();
    if (!live()) return;
    const previous = await worker.pushManager.getSubscription();
    if (!live()) return;
    if (previous) {
      if (pushDevice.enabled) {
        // Leave the subscription and all game pauses intact on the enrolled browser.
        const digest = await subscriptionDigest(win.crypto, previous.endpoint);
        if (!live()) return;
        const edited = await handle.setPushCategories(pushDevice.generation, digest, categories);
        if (!live() || edited !== null) return edited;
      } else {
        // A second tab may have enrolled this browser since settings opened.
        const latest = await handle.pushState();
        if (!live()) return;
        if (!latest || latest.enabled || latest.generation !== pushDevice.generation) {
          pushDevice = latest; drawPreferences();
          status.textContent = 'Device alerts changed. Review the current setting.'; return;
        }
      }
      const current = await worker.pushManager.getSubscription();
      if (!live()) return;
      if (current?.endpoint !== previous.endpoint) throw new Error('Subscription changed.');
      // Never reuse another browser account's subscription for a new enrollment.
      await previous.unsubscribe();
      if (await worker.pushManager.getSubscription()) throw new Error('Previous registration is still active.');
      if (!live()) return;
    }
    const key = win.atob(pushDevice.publicKey.replaceAll('-', '+').replaceAll('_', '/') + '=');
    const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(key, char => char.charCodeAt(0)) });
    if (!live()) { await subscription.unsubscribe(); return; }
    // A lost acknowledgement or closed settings screen can still leave the
    // device enrolled. Give games a chance to pause it in every case.
    try {
      return await handle.setPush(true, pushDevice.generation, { endpoint: subscription.endpoint, categories, syncGames: true });
    } finally { signalDeviceChange(win); }
  }
  async function saveAlerts(context, categories) {
    try {
      const saved = categories.length ? await saveOnBrowser(categories) : await handle.setPush(false, pushDevice.generation);
      if (!saved || !live()) return;
      pushDevice = saved;
      if (!saved.enabled) signalDeviceChange(win);
      status.textContent = saved.enabled ? 'Device alerts saved.' : 'Device alerts are off.';
    } catch (cause) {
      if (typeof cause?.code !== 'string' || !cause.code.startsWith('UPDATES_')) {
        if (live()) status.textContent = 'Could not connect device alerts. Check Updates in the app.';
        return;
      }
      if (cause?.code !== 'UPDATES_PUSH_CHANGED') throw cause;
      const current = await handle.pushState(); if (!live()) return;
      pushDevice = current; status.textContent = cause.message;
    }
    drawPreferences(); context.restore = () => preferenceControls.find(el => el.textContent === 'Save alerts on this device') ?? preferenceControls[0];
  }
  function quietHours() {
    const saved = pushDevice.quietHours;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
    const group = node('fieldset'); group.className = 'community-update-pod community-device-alerts';
    const note = node('p'); note.setAttribute('role', 'status');
    const zone = node('p');
    group.append(node('legend', 'Quiet hours'), note, zone, node('p', 'During quiet hours, updates go to your inbox only.'));
    const time = (title, value) => {
      const label = node('label', title), input = node('input');
      input.type = 'time'; input.value = value; input.disabled = busy;
      label.append(input); group.append(label); preferenceControls.push(input); return input;
    };
    const start = time('Start', saved?.start ?? '22:00'), end = time('End', saved?.end ?? '08:00');
    async function change(hours, context) {
      try {
        const next = await handle.setQuietHours(pushDevice.generation, hours);
        if (!live()) return;
        pushDevice = next;
        refreshHours();
        context.restore = () => save;
      } catch (cause) {
        if (cause?.code !== 'UPDATES_PUSH_CHANGED') throw cause;
        const current = await handle.pushState();
        if (!live()) return;
        pushDevice = current; drawPreferences(); status.textContent = cause.message;
        context.restore = () => preferenceControls.at(-1);
      }
    }
    const save = button('Save quiet hours', context => {
      if (!start.value || !end.value || start.value === end.value) {
        note.textContent = 'Choose different start and end times.';
        context.restore = () => !start.value ? start : end; return;
      }
      return change({ start: start.value, end: end.value, timeZone }, context);
    }, preferenceControls);
    const clear = button('Turn off quiet hours', context => change(null, context), preferenceControls);
    function refreshHours() {
      const hours = pushDevice.quietHours;
      clear.hidden = !hours;
      const label = name => name.replaceAll('_', ' ');
      const clock = value => new Date('2000-01-01T' + value + ':00Z').toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
      note.textContent = hours ? 'Every day from ' + clock(hours.start) + ' to ' + clock(hours.end) + '.' : 'Quiet hours are off.';
      zone.textContent = hours && hours.timeZone !== timeZone
        ? 'Saved in ' + label(hours.timeZone) + '. Saving here switches to ' + label(timeZone) + '.'
        : 'Time zone: ' + label(timeZone) + '.';
    }
    refreshHours(); group.append(save, clear); settingsBody.append(group);
  }
  function deviceChoices() {
    const group = node('fieldset'), choices = []; group.className = 'community-update-pod community-device-alerts';
    group.append(node('legend', 'Device alerts'), node('p', 'Alerts say “You have an update.” New devices stay quiet for the first minute while games reconnect. Alerts pause during games on this device and while you share Playing Now. You can still read Updates.'));
    if (pushDevice.enabled) group.append(node('p', 'Alerts are on for one device. Saving here replaces the previous device.'));
    const unmuted = [...podNames.keys()].map(id => preferences.pods[id] ?? {}).filter(pod => !pod.muted);
    const eligible = new Set();
    for (const [kind, text, ready] of [
      ['pod-friendly-challenge', 'Challenges', friendlyChallengesAvailable && unmuted.some(pod => pod.friendlyChallenges)],
      ['pod-invitation', 'Game invitations', privateInvitationsAvailable && unmuted.some(pod => pod.privateInvitations)],
      ['pod-mention', 'Mentions', mentionsAvailable && unmuted.some(pod => pod.mentions)],
      ['pod-reply', 'Replies to my posts', preferences.ownPostReplies && unmuted.some(pod => pod.ownPostReplies !== false)],
    ]) {
      if (ready) eligible.add(kind);
      const label = node('label'), input = node('input');
      input.type = 'checkbox'; input.value = kind; input.checked = pushDevice.categories.includes(kind);
      input.disabled = busy; choices.push(input); preferenceControls.push(input);
      label.append(input, node('span', text)); group.append(label);
      if (!ready) group.append(node('small', 'No active Pod updates for ' + text.toLowerCase() + '.'));
    }
    group.append(button('Save alerts on this device', context => {
      const selected = choices.filter(input => input.checked).map(input => input.value);
      if (!selected.length) { status.textContent = 'Choose at least one type of alert.'; return; }
      if (preferences.mode === 'off') { status.textContent = 'Turn Updates on before enabling alerts.'; return; }
      if (!selected.some(kind => eligible.has(kind))) {
        status.textContent = podNames.size ? 'Enable a selected update in an unmuted Pod first.'
          : podLookupFailed ? 'Retry Pod settings before saving device alerts.'
          : 'Open your Pods and check your update settings first.';
        status.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      return saveAlerts(context, selected);
    }, preferenceControls));
    if (pushDevice.enabled) group.append(button('Turn off device alerts', context => saveAlerts(context, []), preferenceControls));
    settingsBody.append(group);
    if (pushDevice.enabled && typeof handle.setQuietHours === 'function') quietHours();
  }
  async function changePush(context) {
    try {
      const next = await handle.setPush(!pushDevice.enabled, pushDevice.generation);
      if (!live()) return;
      pushDevice = next;
      status.textContent = next.enabled ? 'Test push enabled.' : 'Test push disabled.';
    } catch (cause) {
      if (cause?.code !== 'UPDATES_PUSH_CHANGED') throw cause;
      const current = await handle.pushState();
      if (!live()) return;
      pushDevice = current;
      status.textContent = cause.message;
    }
    drawPreferences();
    context.restore = () => pushDevice ? preferenceControls.at(-1) : preferenceControls[0];
  }
  function drawPreferences() {
    preferenceControls.length = 0; settingsBody.replaceChildren();
    if (!preferences) { settingsBody.append(button('Load update settings', loadPreferences, preferenceControls)); return; }
    settingsBody.append(node('p', 'Updates: ' + (preferences.mode === 'off' ? 'Off' : 'Quiet')),
      node('p', 'Settings affect future updates. Past updates stay here.'));
    const actions = node('div'); actions.className = 'competition-actions';
    actions.append(button(preferences.mode === 'off' ? 'Turn quiet Updates on' : 'Turn Updates off', context => changePreferences({ mode: preferences.mode === 'off' ? 'quiet' : 'off' }, 0, context), preferenceControls),
      button(preferences.ownPostReplies ? 'Stop replies to my posts' : 'Allow replies to my posts', context => changePreferences({ ownPostReplies: !preferences.ownPostReplies }, 1, context), preferenceControls));
    settingsBody.append(actions);
    if (podLookupFailed) {
      settingsBody.append(node('p', 'Could not check your Pods. Your general update settings are still available.'),
        button('Retry Pod settings', async context => {
          if (!podLookupFailed) return;
          await checkMemberships();
          if (!live()) return;
          drawPreferences();
          context.restore = () => preferenceControls[podLookupFailed || podNames.size ? 2 : 0];
        }, preferenceControls));
    }
    if (podNames.size) {
      settingsBody.append(node('h3', 'Pod updates'));
      if (privateInvitationsAvailable) settingsBody.append(node('p', 'Choose which Pods can send private invitation updates here. You still allow the host to invite you for each meetup.'));
      for (const [podId, name] of podNames) {
        const group = node('div'); group.className = 'community-update-pod';
        const index = preferenceControls.length;
        group.append(button((preferences.pods[podId]?.muted ? 'Unmute ' : 'Mute ') + name,
          context => changePreferences({ podId, muted: !preferences.pods[podId]?.muted }, index, context), preferenceControls));
        function addPreferenceCheckbox(key, text, defaultValue = false) {
          const label = node('label'), check = node('input'), position = preferenceControls.length;
          check.type = 'checkbox'; check.checked = preferences.pods[podId]?.[key] ?? defaultValue; check.disabled = busy;
          label.append(check, node('span', text + ' from ' + name)); group.append(label); preferenceControls.push(check);
          check.addEventListener('change', () => {
            if (!live() || busy) return;
            const enabled = check.checked;
            check.checked = preferences.pods[podId]?.[key] ?? defaultValue;
            void run(context => changePreferences({ podId, [key]: enabled }, position, context), { element: check, focused: doc.activeElement === check });
          });
        }
        if (podRepliesAvailable) addPreferenceCheckbox('ownPostReplies', 'Replies to my posts', true);
        if (privateInvitationsAvailable) addPreferenceCheckbox('privateInvitations', 'Private invitation updates');
        if (meetupAnnouncementsAvailable) addPreferenceCheckbox('meetupAnnouncements', 'Meetup announcement updates');
        if (friendlyChallengesAvailable) addPreferenceCheckbox('friendlyChallenges', 'Friendly challenge updates');
        if (mentionsAvailable) addPreferenceCheckbox('mentions', 'Mentions');
        settingsBody.append(group);
      }
    }
    if (pushDevice?.publicKey) deviceChoices();
    else if (pushDevice) settingsBody.append(node('p', pushDevice.enabled ? 'Test push is on.' : 'Test push is off.'),
      button(pushDevice.enabled ? 'Disable test push' : 'Enable test push', changePush, preferenceControls));
  }
  function render(focusId) {
    controls.length = 0;
    toolbar.replaceChildren(button('Refresh updates', async () => { const page = await handle.history({ cursor: trail.at(-1), limit: 20 }); if (live()) apply(page); }));
    if (typeof handle.markAllRead === 'function') toolbar.append(button('Mark all as read', async context => {
      const scroller = root.closest?.('.competition-content') ?? root, top = scroller.scrollTop || 0;
      await handle.markAllRead(); if (!live()) return;
      const page = await handle.history({ cursor: trail.at(-1), limit: 20 }); if (!live()) return;
      apply(page); scroller.scrollTop = top; status.textContent = 'Updates marked as read. New updates stay unread.';
      context.restore = () => controls.find(el => el.textContent === 'Mark all as read');
    }));
    list.replaceChildren(); pagination.replaceChildren(); let focus;
    for (const item of items) {
      const invitation = item.kind === 'pod-invitation', announcement = item.kind === 'pod-meetup-announcement', challenge = item.kind === 'pod-friendly-challenge';
      const mention = item.kind === 'pod-mention';
      const row = node('li'), title = node('h3', invitation ? 'Private invitation' : announcement ? 'Meetup announcement'
        : challenge ? 'Private challenge' : mention ? 'Mention in a Pod' : 'Reply to your post');
      row.className = 'community-update';
      if (podNames.has(item.podId)) row.append(node('strong', podNames.get(item.podId)));
      const date = node('time', new Date(item.createdAt).toLocaleString()); date.dateTime = new Date(item.createdAt).toISOString();
      const read = node('p', item.read ? 'Read' : 'Unread'), actions = node('div'); actions.className = 'competition-actions';
      if (onOpenNotice) actions.append(button(invitation ? 'Open invitation' : announcement ? 'Open meetup' : challenge ? 'Open challenge' : mention ? 'Open post' : 'Open reply', () => onOpenNotice(item.id)));
      if (!item.read) actions.append(button('Mark as read', async () => {
        await handle.markRead(item.id); if (!live()) return;
        items = items.map(row => row.id === item.id ? { ...row, read: true } : row); status.textContent = 'Marked as read.'; render(item.id);
      }));
      row.tabIndex = -1; row.append(title, date, read, actions); list.append(row); if (item.id === focusId) focus = row;
    }
    if (!items.length) list.append(node('li', 'No updates on this page.'));
    if (trail.length > 1) pagination.append(button('Newer updates', async () => {
      const page = await handle.history({ cursor: trail.at(-2), limit: 20 }); if (!live()) return; trail.pop(); apply(page);
    }));
    if (nextCursor !== null) pagination.append(button('Older updates', async () => {
      const cursor = nextCursor, page = await handle.history({ cursor, limit: 20 }); if (!live()) return; trail.push(cursor); apply(page);
    }));
    focus?.focus({ preventScroll: true });
  }
  function apply(page) { items = page.data.items; nextCursor = page.data.nextCursor; render(); }
  async function run(action, context = {}) {
    if (!live() || busy) return; busy = true; for (const el of [...controls, ...preferenceControls]) el.disabled = true;
    section.setAttribute('aria-busy', 'true'); status.textContent = '';
    try { await action(context); }
    catch (cause) { if (!closed && ['UPDATES_STALE', 'UPDATES_AUTH'].includes(cause?.code)) { unavailable(); return; }
      if (live()) status.textContent = cause?.code === 'UPDATES_TARGET_UNAVAILABLE' ? 'That update is unavailable. Your Updates list was refreshed.'
        : cause?.code === 'UPDATES_SETTING_LIMIT' ? 'You have reached the limit for this Update setting.' : 'That request did not finish. Try again.'; }
    finally {
      busy = false; section.removeAttribute('aria-busy');
      if (live()) {
        for (const el of [...controls, ...preferenceControls]) el.disabled = false;
        if (context.focused && (doc.activeElement === context.element || doc.activeElement === doc.body || !doc.activeElement?.isConnected)) {
          (context.restore?.() ?? context.element)?.focus({ preventScroll: true });
        }
      }
    }
  }
  drawPreferences();
  doc.addEventListener('visibilitychange', visibility); win?.addEventListener('pagehide', unavailable);
  owner.ready = (async () => {
    try { const page = await handle.opened; if (live()) apply(page); }
    catch (cause) { if (closed) return; if (['UPDATES_STALE', 'UPDATES_AUTH'].includes(cause?.code)) { unavailable(); return; }
      if (live()) { render(); status.textContent = 'Updates could not load. Try Refresh updates.'; } }
  })();
  return owner;
}
