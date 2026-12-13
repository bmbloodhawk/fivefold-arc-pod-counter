import assert from 'node:assert/strict';
import test from 'node:test';
import { watchOlderBoundary } from './pod-history-loading.mjs';

function fixture(options = {}) {
  const listeners = new Map(), frames = new Map();
  let nextFrame = 0, loads = 0, allowed = true, boundaryTop = 430;
  const scroller = {
    scrollTop: 0,
    getBoundingClientRect: () => ({ top: 20, bottom: 520 }),
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  const viewportListeners = new Map();
  const win = { addEventListener(type, fn) { viewportListeners.set(type, fn); }, removeEventListener(type) { viewportListeners.delete(type); },
    requestAnimationFrame(fn) { frames.set(++nextFrame, fn); return nextFrame; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const root = { closest: selector => selector === '.competition-content' ? scroller : null, contains: target => target === root, ownerDocument: { defaultView: win } };
  const boundary = { hidden: false, isConnected: true, getBoundingClientRect: () => ({ top: boundaryTop, bottom: boundaryTop + 44 }) };
  const dispose = watchOlderBoundary({ root, boundary, canLoad: () => allowed, load: () => { loads++; return options.load?.(); }, buffer: options.buffer });
  return { root, dispose, get loads() { return loads; }, setTop(top) { boundaryTop = top; }, allow(value) { allowed = value; },
    scrollTo(top, stamp) { scroller.scrollTop = top; this.event('scroll', stamp); }, check() { dispose.check?.(); },
    event(type, timeStamp, fields = {}) { (listeners.get(type) ?? viewportListeners.get(type))?.({ target: root, timeStamp, deltaX: 0, ...fields }); },
    paint() { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn()); } };
}

test('mount, layout scrolls and focusing controls alone never request older entries', () => {
  const f = fixture(); f.paint(); f.event('scroll', 1); f.paint();
  f.event('wheel', 10, { deltaY: -1 }); f.event('scroll', 15); f.paint();
  f.event('wheel', 20, { deltaY: 4, deltaX: 100 }); f.paint();
  assert.equal(f.loads, 0); f.dispose();
});

const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const paintBuffer = async f => { f.paint(); await settle(); f.paint(); await settle(); };

test('opt-in buffer gives the first row a paint opportunity then fills only two actual screens', async () => {
  const f = fixture({ buffer: true, load: () => { f.setTop(1200); return true; } });
  f.check(); f.paint(); await settle(); assert.equal(f.loads, 0, 'first RAF must leave a paint opportunity');
  f.paint(); await settle(); assert.equal(f.loads, 1);
  await paintBuffer(f); assert.equal(f.loads, 1, 'boundary beyond viewport plus one viewport must stop');
  f.dispose();
});

test('automatic history rechecks the distance after paint while deliberate overscroll still loads', async () => {
  const f = fixture({ buffer: true, load: () => true });
  f.check(); f.paint(); f.setTop(1300); f.paint(); await settle();
  assert.equal(f.loads, 0);
  f.setTop(700); f.event('wheel', 200, { deltaY: 80 }); f.setTop(-180);
  f.paint(); await settle(); assert.equal(f.loads, 1);
  f.dispose();
});

test('a gesture during the automatic paint wait still loads when the boundary passes above the screen', async () => {
  const f = fixture({ buffer: true, load: () => true });
  f.check(); f.paint();
  f.event('wheel', 200, { deltaY: 610 });
  f.setTop(-180); f.scrollTo(610, 210);
  f.paint(); await settle();
  assert.equal(f.loads, 1);
  f.dispose();
});

test('opt-in sparse pages stop after four physical reads without fresh downward progress', async () => {
  const f = fixture({ buffer: true, load: () => true }); f.check();
  for (let i = 0; i < 12; i++) await paintBuffer(f);
  assert.equal(f.loads, 4);
  f.check(); f.event('resize', 100); f.scrollTo(100, 120); f.event('focusin', 130); f.check();
  for (let i = 0; i < 5; i++) await paintBuffer(f);
  assert.equal(f.loads, 4, 'layout and focus cannot renew a spent budget');
  f.event('wheel', 1000, { deltaY: 30 }); f.scrollTo(130, 1010);
  for (let i = 0; i < 10; i++) await paintBuffer(f);
  assert.equal(f.loads, 8, 'real downward progress renews exactly one bounded budget'); f.dispose();
});

test('opt-in buffer has one in-flight read and ignores anchor compensation while it settles', async () => {
  let resolve; const held = new Promise(done => { resolve = done; });
  const f = fixture({ buffer: true, load: () => held }); f.check(); await paintBuffer(f);
  assert.equal(f.loads, 1);
  f.event('wheel', 1000, { deltaY: 30 }); f.scrollTo(130, 1010); f.check(); await paintBuffer(f);
  assert.equal(f.loads, 1);
  resolve(false); await settle(); f.scrollTo(130, 1020);
  for (let i = 0; i < 5; i++) await paintBuffer(f);
  assert.equal(f.loads, 1, 'failed reads must not automatically retry'); f.dispose();
});

test('opt-in buffer checks foreground authority at delivery and cancels queued work on disposal', async () => {
  const f = fixture({ buffer: true, load: () => true }); f.check(); f.paint(); f.allow(false); f.paint(); await settle();
  assert.equal(f.loads, 0); f.allow(true); f.check(); f.paint(); f.dispose(); f.paint(); await settle(); assert.equal(f.loads, 0);
});

test('one wheel gesture loads one page even if the newly appended boundary is still visible', () => {
  const f = fixture();
  for (const stamp of [20, 30, 65, 80]) { f.event('wheel', stamp, { deltaY: 120 }); f.event('scroll', stamp + 2); f.paint(); }
  assert.equal(f.loads, 1);
  f.event('wheel', 500, { deltaY: 50 }); f.paint(); assert.equal(f.loads, 2);
  f.event('wheel', 900, { deltaY: 50 }); f.dispose(); f.paint(); assert.equal(f.loads, 2);
});

test('a guarded or distant boundary needs deliberate scrolling before it loads', () => {
  const f = fixture(); f.allow(false); f.event('keydown', 25, { key: 'PageDown' }); f.paint();
  f.setTop(1050); f.allow(true); f.event('wheel', 500, { deltaY: 170 }); f.paint(); assert.equal(f.loads, 0);
  f.setTop(505); f.event('scroll', 545); f.paint(); assert.equal(f.loads, 1);
  f.event('scroll', 1700); f.paint(); assert.equal(f.loads, 1);
  f.event('keydown', 1800, { key: 'End' }); f.paint(); assert.equal(f.loads, 2);
  f.dispose();
});

test('a touch tap or pinch never loads history and an upward swipe loads once', () => {
  const f = fixture(), touch = y => [{ identifier: 7, clientY: y, clientX: 85 }];
  f.event('touchstart', 0, { touches: touch(170) }); f.event('touchend', 15); f.paint();
  f.event('touchstart', 20, { touches: touch(200) }); f.event('touchmove', 30, { touches: [...touch(155), ...touch(140)] }); f.paint(); assert.equal(f.loads, 0);
  f.event('touchstart', 300, { touches: touch(340) }); f.event('touchmove', 320, { touches: touch(270) }); f.paint();
  f.event('touchmove', 335, { touches: touch(150) }); f.event('scroll', 339); f.paint(); assert.equal(f.loads, 1);
  f.dispose();
});

test('a programmatic focus jump or viewport resize cancels an unused scroll gesture', () => {
  for (const change of ['focusin', 'resize']) {
    const f = fixture(); f.setTop(1200); f.event('wheel', 10, { deltaY: 20 }); f.paint();
    f.event(change, 21); f.setTop(460); f.event('scroll', 25); f.paint();
    assert.equal(f.loads, 0, change);
    f.event('wheel', 530, { deltaY: 20 }); f.paint(); assert.equal(f.loads, 1); f.dispose();
  }
});

test('a downward gesture on a visible older boundary still loads if the wheel carries it past the viewport before paint', () => {
  const f = fixture(); f.setTop(32); f.event('wheel', 100, { deltaY: 180 });
  f.setTop(-148); f.event('scroll', 104); f.paint();
  assert.equal(f.loads, 1); f.dispose();
});
