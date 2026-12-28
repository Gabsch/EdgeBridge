// Single-threaded browser-wasm. The two callbacks belong to Mono's shared
// queues. A setTimeout handle, in contrast, belongs to one Fetch invocation.
// Keep only the SDK callbacks and due time here. The owner loop supplies turns.
export function installMonoWakes(runtime, names, now = () => performance.now()) {
  const module = runtime.Module;
  const schedule = module?.safeSetTimeout;
  if (typeof schedule !== 'function' || !names?.timer || !names.background ||
      names.timer === names.background) throw Error('Unsupported Mono scheduling contract');

  let deadline, background;
  module.safeSetTimeout = function (callback, delay, ...args) {
    if (callback.name === names.timer) {
      // The pinned SDK replaces its single timer on every schedule. Returning
      // undefined leaves no invocation-bound handle for it to clear next time.
      if (!Number.isFinite(delay) || delay < 0) throw RangeError('Invalid Mono delay');
      deadline = { due: now() + delay, callback };
      return undefined;
    }
    if (callback.name === names.background && delay === 0) {
      // A truthy token coalesces requests until Mono clears its pending flag
      // at entry to the callback. Expiring timers can queue ThreadPool work.
      background = callback;
      return true;
    }
    return schedule.call(this, callback, delay, ...args);
  };

  function advance() {
    // Snapshot before invoking either callback. Rescheduling (including zero
    // delay) must wait for another turn. Never recurse or drain without bound.
    const job = background;
    background = undefined;
    if (deadline && now() >= deadline.due) {
      const wake = deadline.callback;
      deadline = undefined;
      wake();
    }
    job?.();
  }

  // An asynchronous Main can use timers before any request driver exists.
  // Stop polling on shared startup cancellation, even if Main never settles.
  async function duringStartup(pending, signal, wait = () => scheduler.wait(1)) {
    let settled = false;
    const mark = () => { settled = true; };
    pending.then(mark, mark);
    await Promise.resolve();
    while (!settled) {
      signal.throwIfAborted();
      await wait();
      signal.throwIfAborted();
      advance();
    }
    signal.throwIfAborted();
    return pending;
  }
  return { advance, duringStartup };
}
