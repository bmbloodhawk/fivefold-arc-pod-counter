export const HISTORY_OPEN_SIZE = 1;
export const HISTORY_BATCH_SIZE = 3;
export const HISTORY_WINDOW_PAGES = 5;

// Feed waits for a gesture. Buffered views paint first and fill visible space.
// Discussions waits for movement to read ahead once it has a readable post.
export function watchOlderBoundary({ root, boundary, canLoad, load, buffer = false, autoReadAhead = () => true }) {
  const scroller = root.closest?.('.competition-content');
  const win = root.ownerDocument?.defaultView;
  if (!scroller || !win?.requestAnimationFrame) return () => {};

  let disposed = false, frame, spent = true, lastWheel = -Infinity, validUntil = -Infinity, touch;
  let budget = HISTORY_WINDOW_PAGES - 1, pending = false, gestureNear = false, previousScroll = scroller.scrollTop;
  const listeners = [];
  const listen = (type, handler, target = scroller) => {
    target.addEventListener(type, handler, { passive: true });
    listeners.push([target, type, handler]);
  };
  function disarm() {
    spent = true; gestureNear = false; touch = null; validUntil = -Infinity; previousScroll = scroller.scrollTop;
  }
  function nearBoundary(automatic = false) {
    const edge = boundary.getBoundingClientRect(), viewport = scroller.getBoundingClientRect();
    if (automatic && !autoReadAhead()) return edge.bottom >= viewport.top && edge.top < viewport.bottom;
    const ahead = buffer ? Math.max(96, viewport.bottom - viewport.top) : 96;
    return edge.bottom >= viewport.top && edge.top <= viewport.bottom + ahead;
  }
  function consider(automatic = false) {
    if (disposed || pending || (automatic ? !buffer || budget <= 0 : spent)
      || boundary.hidden || !boundary.isConnected) return;
    // A deliberate scroll can arrive between the two automatic frames and
    // carry the button above the viewport before the queued check runs.
    if (!automatic && nearBoundary()) gestureNear = true;
    if (frame !== undefined) return;
    const attempt = () => {
      frame = undefined;
      const carried = gestureNear && !spent;
      gestureNear = false;
      if (disposed || pending || (automatic ? budget <= 0 : spent) || boundary.hidden || !boundary.isConnected) return;
      if (!canLoad()) { disarm(); return; }
      if (!carried && !nearBoundary(automatic)) return;
      spent = true;
      if (!buffer) { load(); return; }
      budget = Math.max(0, budget - 1); pending = true;
      Promise.resolve().then(load).then(ok => { if (ok !== true) budget = 0; }, () => { budget = 0; }).finally(() => {
        pending = false; disarm(); consider(true);
      });
    };
    // An RAF callback precedes paint; the second frame gives the first row an
    // actual paint opportunity before starting any automatic API work.
    frame = win.requestAnimationFrame(automatic ? () => { frame = win.requestAnimationFrame(attempt); } : attempt);
  }
  function usableTarget(target) {
    return (target === scroller || root.contains(target))
      && !target.closest?.('input,textarea,select,[contenteditable="true"],.pod-feed-thread');
  }
  listen('wheel', event => {
    if (event.ctrlKey || event.deltaY <= Math.abs(event.deltaX) || !usableTarget(event.target)) { disarm(); return; }
    if (event.timeStamp - lastWheel > 250) spent = false;
    lastWheel = event.timeStamp;
    validUntil = event.timeStamp + 350;
    consider();
  });
  listen('touchstart', event => {
    touch = event.touches.length === 1 && usableTarget(event.target) ? event.touches[0] : null;
    spent = true; validUntil = -Infinity;
  });
  listen('touchmove', event => {
    const point = event.touches[0];
    if (!touch || event.touches.length !== 1 || point.identifier !== touch.identifier) { disarm(); return; }
    if (touch.clientY - point.clientY <= Math.max(8, Math.abs(touch.clientX - point.clientX))) return;
    if (validUntil === -Infinity) spent = false;
    validUntil = event.timeStamp + 450;
    consider();
  });
  listen('touchend', () => { touch = null; });
  listen('touchcancel', disarm);
  listen('pointerdown', disarm);
  listen('focusin', disarm);
  listen('resize', disarm, win);
  if (win.visualViewport) listen('resize', disarm, win.visualViewport);
  listen('keydown', event => {
    if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey
      || !['PageDown', 'End', 'ArrowDown', ' '].includes(event.key) || !usableTarget(event.target)
      || event.key === ' ' && event.target.closest?.('button,a')) return;
    spent = false; validUntil = event.timeStamp + 450;
    consider();
  });
  listen('scroll', event => {
    const top = scroller.scrollTop;
    if (buffer && !pending && event.timeStamp <= validUntil && top > previousScroll) budget = HISTORY_WINDOW_PAGES - 1;
    previousScroll = top;
    if (event.timeStamp <= validUntil) { consider(); if (buffer) consider(true); }
  });
  const stop = () => {
    disposed = true;
    if (frame !== undefined) win.cancelAnimationFrame?.(frame);
    for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
  };
  if (buffer) {
    stop.useBufferPage = () => { budget = Math.max(0, budget - 1); };
    stop.check = () => { previousScroll = scroller.scrollTop; consider(true); };
    stop.pauseBuffer = () => { budget = 0; };
  }
  return stop;
}
