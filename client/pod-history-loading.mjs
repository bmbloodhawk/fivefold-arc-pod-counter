export const HISTORY_OPEN_SIZE = 1;
export const HISTORY_BATCH_SIZE = 3;
export const HISTORY_WINDOW_PAGES = 5;

// Load on deliberate movement toward the boundary. Layout, focus and a short
// page can all put the button on screen without the user asking for more.
export function watchOlderBoundary({ root, boundary, canLoad, load }) {
  const scroller = root.closest?.('.competition-content');
  const win = root.ownerDocument?.defaultView;
  if (!scroller || !win?.requestAnimationFrame) return () => {};

  let disposed = false, frame, spent = true, lastWheel = -Infinity, validUntil = -Infinity, touch;
  const listeners = [];
  const listen = (type, handler, target = scroller) => {
    target.addEventListener(type, handler, { passive: true });
    listeners.push([target, type, handler]);
  };
  function disarm() {
    spent = true; touch = null; validUntil = -Infinity;
  }
  function nearBoundary() {
    const edge = boundary.getBoundingClientRect(), viewport = scroller.getBoundingClientRect();
    return edge.bottom >= viewport.top && edge.top <= viewport.bottom + 96;
  }
  function consider() {
    if (disposed || spent || frame !== undefined || boundary.hidden || !boundary.isConnected) return;
    // A large wheel step can carry an already visible button above the viewport in one frame.
    const startedNear = nearBoundary();
    frame = win.requestAnimationFrame(() => {
      frame = undefined;
      if (disposed || spent || boundary.hidden || !boundary.isConnected) return;
      if (!canLoad()) { disarm(); return; }
      if (!startedNear && !nearBoundary()) return;
      spent = true;
      load();
    });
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
  listen('scroll', event => { if (event.timeStamp <= validUntil) consider(); });
  return () => {
    disposed = true;
    if (frame !== undefined) win.cancelAnimationFrame?.(frame);
    for (const [target, type, handler] of listeners) target.removeEventListener(type, handler);
  };
}
