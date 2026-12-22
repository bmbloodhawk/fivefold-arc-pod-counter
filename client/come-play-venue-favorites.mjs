import { validNearbyAreaId } from './nearby-areas.mjs?v=3';

const validAccount = value => typeof value === 'string' && /^acct_[A-Za-z0-9_-]{1,100}$/.test(value);
const opaque = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keyFor = accountId => 'fivefold-arc:come-play-venue-favorites:v1:' + accountId;
const limit = 64;
const noop = () => {};

export function forgetVenueFavorites(win, accountId) {
  if (!validAccount(accountId)) return false;
  try { win.localStorage.removeItem(keyFor(accountId)); return true; }
  catch { return false; }
}

export function createVenueFavorites(win, accountId, isCurrent) {
  const key = validAccount(accountId) ? keyFor(accountId) : null;
  function current() {
    try { return key !== null && isCurrent() === true; }
    catch { return false; }
  }

  // Minimize stored data, not a secret. The same public caption in another
  // area or on another account must not identify the same favorite.
  async function identify(areaId, caption) {
    if (!current() || !validNearbyAreaId(areaId) || typeof caption !== 'string' || !caption.length
      || caption.length > 160 || Array.from(caption).length > 80 || /[\p{Cc}\p{Cf}\p{Cs}<>]/u.test(caption)
      || caption !== caption.normalize('NFC').trim().replace(/\s+/gu, ' ')) return null;
    try {
      const input = JSON.stringify(['come-play-venue-v1', accountId, areaId, caption]);
      const bytes = new Uint8Array(await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
      if (!current() || bytes.length !== 32) return null;
      return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    } catch { return null; }
  }

  function load() {
    if (!current()) return null;
    try {
      const raw = win.localStorage.getItem(key);
      if (raw == null) return new Set();
      if (typeof raw !== 'string' || raw.length > 1 + limit * 67) return null;
      const rows = JSON.parse(raw);
      if (!current() || !Array.isArray(rows) || rows.length > limit || !rows.every(opaque)) return null;
      const ids = new Set(rows);
      return ids.size === rows.length ? ids : null;
    } catch { return null; }
  }
  const read = () => load() ?? new Set();
  const clear = () => current() && forgetVenueFavorites(win, accountId);
  function set(id, enabled) {
    if (!opaque(id) || typeof enabled !== 'boolean') return false;
    const ids = load();
    if (!ids || !current()) return false;
    if (ids.has(id) === enabled) return true;
    if (enabled && ids.size >= limit) return false;
    if (enabled) ids.add(id);
    else ids.delete(id);
    if (!ids.size) return clear();
    try { win.localStorage.setItem(key, JSON.stringify([...ids])); return true; }
    catch { return false; }
  }
  function onChange(fn) {
    if (!current() || typeof fn !== 'function') return noop;
    let listening = true;
    function changed(event) {
      if (!listening || !current() || event.key !== null && event.key !== key) return;
      try { if (event.storageArea !== win.localStorage) return; }
      catch { return; }
      const ids = read();
      if (current()) fn(ids);
    }
    try { win.addEventListener('storage', changed); }
    catch { return noop; }
    return () => {
      listening = false;
      win.removeEventListener?.('storage', changed);
    };
  }
  return { identify, read, set, clear, onChange };
}
