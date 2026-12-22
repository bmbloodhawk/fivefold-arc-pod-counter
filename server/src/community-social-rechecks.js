// Same-process invalidations stay immediate. This second check reads current
// storage for sensitive, single-view social snapshots in the synthetic pilot.
// Only a generic close can reach the client. No replacement data is pushed.
export function createSocialRechecks({ interval = 15000, deadline = 5000, concurrency = 6 } = {}) {
  if (![interval, deadline, concurrency].every(n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647)) {
    throw new RangeError('Invalid Community snapshot schedule.');
  }
  const waiting = new Set();
  let running = 0;
  function pump() {
    while (running < concurrency && waiting.size) {
      const [run] = waiting;
      waiting.delete(run);
      running++;
      void run().finally(() => { running--; pump(); });
    }
  }
  return (check, retire) => {
    let stopped = false, timer;
    function stop() {
      stopped = true;
      clearTimeout(timer);
      waiting.delete(run);
    }
    function expire() {
      if (stopped) return;
      stop();
      retire();
    }
    function schedule() {
      timer = setTimeout(() => {
        // Include queue time in the deadline. A hung read keeps its slot
        // until settlement, so failures cannot spawn unbounded retries.
        timer = setTimeout(expire, deadline);
        timer.unref?.();
        waiting.add(run);
        pump();
      }, interval);
      timer.unref?.();
    }
    async function run() {
      let current = false;
      try { current = await check(); } catch { /* A failed read cannot sustain access. */ }
      if (stopped) return;
      clearTimeout(timer);
      if (current !== true) expire();
      else schedule();
    }
    schedule();
    return stop;
  };
}
