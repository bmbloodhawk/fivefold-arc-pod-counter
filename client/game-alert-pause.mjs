export async function subscriptionDigest(crypto, endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Serialize subscription replacement and sign-out cleanup across tabs.
// Without Web Locks, still order changes made by this document.
let subscriptionTail = Promise.resolve();
export async function changeBrowserSubscription(win, action) {
  let started = false;
  try {
    const locks = win.navigator?.locks;
    if (locks?.request) return await locks.request('fivefold-arc:device-alerts', () => {
      started = true;
      return action();
    });
  } catch (error) {
    // Only fall back on unavailable locks. Never replay an attempted change.
    if (started) throw error;
  }
  const result = subscriptionTail.then(action);
  subscriptionTail = result.catch(() => {});
  return result;
}
export function retireBrowserSubscription(win) {
  return changeBrowserSubscription(win, async () => {
    const worker = await win.navigator?.serviceWorker?.getRegistration?.();
    const subscription = await worker?.pushManager?.getSubscription();
    await subscription?.unsubscribe();
  });
}

const changeKey = 'fivefold-arc:alert-change';
export function signalDeviceChange(win) {
  // Send a wake-up only. Each tab rechecks its own account and endpoint.
  win.dispatchEvent?.(new Event('community-device-changed'));
  try { win.localStorage.setItem(changeKey, win.crypto.randomUUID()); }
  catch {
    try {
      const channel = new win.BroadcastChannel(changeKey);
      channel.postMessage('changed');
      channel.close();
    } catch { /* A foreground check can still recover. */ }
  }
}

// Only the random pause ID survives a reload. The device generation and
// subscription are checked again before each pause, renewal or release.
const tabKey = 'fivefold-arc:alert-pause';
export function createGameAlertPause({ openDevice, getAccess, getSubscription, crypto, timers, tab }) {
  let active = false, busy = false, pending = false, timer, id, retries = 0;
  // An open tab keeps its ID in memory. Only hand it off during navigation,
  // since duplicating a live tab copies the contents of sessionStorage.
  try {
    const saved = tab?.()?.getItem(tabKey);
    if (saved) tab().removeItem(tabKey);
    if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(saved)) id = saved;
  } catch { /* Optional session storage. */ }
  // Sign-in and table recovery run in parallel. Do not interpret the initial
  // landing screen as an ended game while its seat is being restored.
  let restoring = Boolean(id);
  let channel, enrollmentChecks = 0, endpoint, browserTimer;
  const reconnect = () => { if (active || id) void sync(); };
  function deviceChanged() {
    // A cancelled settings request may reach the server after its first hint.
    if (active) enrollmentChecks = 3;
    reconnect();
  }
  function listen() {
    if (channel) return;
    try {
      if (!timers.BroadcastChannel) return;
      channel = new timers.BroadcastChannel(changeKey);
      channel.onmessage = event => { if (event.data === 'changed') deviceChanged(); };
    } catch { /* Storage events and foreground checks remain available. */ }
  }
  listen();
  timers.addEventListener('online', reconnect);
  timers.addEventListener('community-device-changed', deviceChanged);
  timers.addEventListener('storage', event => { if (event.key === changeKey) deviceChanged(); });
  timers.addEventListener('pageshow', event => { listen(); if (event.persisted) reconnect(); });
  timers.document?.addEventListener('visibilitychange', () => { if (!timers.document.hidden) reconnect(); });
  timers.addEventListener('pagehide', event => {
    channel?.close(); channel = undefined;
    if (id && !event.persisted) {
      try { tab?.()?.setItem(tabKey, id); } catch { /* The pause will expire. */ }
    }
  });
  function later(ms) {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(sync, ms);
  }
  // A browser can suppress both cross-tab signals. During a game, check
  // only the browser subscription unless it changes. Server renewals keep
  // their separate 30-minute cadence. Never persist or broadcast endpoints.
  async function checkBrowser() {
    try {
      if (!active || busy || timers.Notification?.permission !== 'granted' || getAccess()?.status !== 'authorized') return;
      const current = await getSubscription();
      if (active && !busy && current?.endpoint !== endpoint) deviceChanged();
    } catch { /* A later check or foreground event can recover. */ }
    finally { scheduleBrowserCheck(); }
  }
  function scheduleBrowserCheck() {
    timers.clearTimeout(browserTimer);
    if (active && timers.PushManager) browserTimer = timers.setTimeout(checkBrowser, 30000);
  }
  async function sync() {
    if (busy) { pending = true; return; }
    timers.clearTimeout(timer);
    if (!active && (restoring || !id)) return;
    busy = true;
    let handle, timeout;
    try {
      const access = getAccess();
      if (access?.status !== 'authorized') return;
      const sub = await getSubscription();
      if (active && timers.PushManager && sub?.endpoint && sub.endpoint !== endpoint) enrollmentChecks = 3;
      endpoint = active ? sub?.endpoint : undefined;
      if (!sub?.endpoint) { id = null; return; }
      const subscription = await subscriptionDigest(crypto, sub.endpoint);
      const fresh = getAccess();
      if (fresh?.status !== 'authorized' || fresh.targetAccountId !== access.targetAccountId || fresh.sessionKey !== access.sessionKey) return;
      handle = openDevice();
      timeout = timers.setTimeout(() => handle.close(), 15000);
      const device = await handle.opened;
      if (!device?.enabled || !device.publicKey) {
        id = null;
        if (active && device?.publicKey && enrollmentChecks > 0) {
          enrollmentChecks--;
          later(15000);
        }
        return;
      }
      enrollmentChecks = 0;
      if (!active && !id) return;
      if (!id) id = crypto.randomUUID();
      const paused = active;
      await handle.quiet(device.generation, { id, subscription, paused });
      if (!paused) id = null;
      retries = 0;
      if (paused) later(30 * 60 * 1000);
    } catch {
      // Never wait for alert settings to play a turn. Crashed tabs expire on the server.
      if ((active || id) && ++retries <= 3) later(15000);
      else if (active) later(30 * 60 * 1000);
    } finally {
      timers.clearTimeout(timeout);
      handle?.close();
      busy = false;
      if (pending) { pending = false; void sync(); }
    }
  }
  return {
    tableReady() {
      if (!restoring) return;
      restoring = false;
      if (!active) void sync();
    },
    update(playing) {
      if (playing) restoring = false;
      if (active === playing) return;
      active = playing;
      if (!active) { enrollmentChecks = 0; endpoint = undefined; }
      scheduleBrowserCheck();
      retries = 0;
      void sync();
    },
    reconnect,
  };
}
