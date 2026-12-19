export async function subscriptionDigest(crypto, endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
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
  timers.addEventListener('pagehide', event => {
    if (id && !event.persisted) {
      try { tab?.()?.setItem(tabKey, id); } catch { /* The pause will expire. */ }
    }
  });
  function later(ms) {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(sync, ms);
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
      if (!sub?.endpoint) { if (id) id = null; return; }
      const subscription = await subscriptionDigest(crypto, sub.endpoint);
      const fresh = getAccess();
      if (fresh?.status !== 'authorized' || fresh.targetAccountId !== access.targetAccountId || fresh.sessionKey !== access.sessionKey) return;
      handle = openDevice();
      timeout = timers.setTimeout(() => handle.close(), 15000);
      const device = await handle.opened;
      if (!device?.enabled || !device.publicKey) { if (id) id = null; return; }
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
      retries = 0;
      void sync();
    },
    reconnect() { if (active || id) void sync(); },
  };
}
