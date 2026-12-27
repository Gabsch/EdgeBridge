// One instance per Worker isolate. Never store a request or I/O object here.
// Only a side-effect-free preflight can be retried. Once Mono creation begins,
// partial initialization may have mutated module state. Retire that instance.
export function createStartup(initialize, prepare, { timeoutMs = 10000, onFailure } = {}) {
  let phase = 'idle';
  let attempts = 0;
  let flight;
  let instance;
  let failure;

  async function boot() {
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(Error('Shared startup deadline exceeded'));
      }, timeoutMs);
    });
    async function launch() {
      if (prepare) await prepare(signal);
      signal.throwIfAborted();
      phase = 'initializing';
      return initialize(signal);
    }
    try {
      instance = await Promise.race([launch(), deadline]);
      phase = 'ready';
      return instance;
    } catch (cause) {
      const retryable = !signal.aborted && phase === 'preparing' && attempts === 1;
      const message = retryable
        ? 'Preflight failed. One retry is available on the next request.'
        : 'Startup failed. A fresh Worker isolate is required.';
      const error = new Error(message, { cause });
      phase = retryable ? 'idle' : 'retired';
      if (!retryable) failure = message;
      onFailure?.({ attempt: attempts, retryable, timedOut: signal.aborted });
      throw error;
    } finally {
      clearTimeout(timer);
      flight = undefined;
    }
  }

  return function acquire(keepAlive) {
    if (phase === 'ready') return Promise.resolve(instance);
    if (phase === 'retired') return Promise.reject(new Error(failure));
    if (phase === 'idle') {
      attempts++;
      phase = 'preparing';
      // Publish the in-flight promise before any user code runs, even if it throws.
      flight = Promise.resolve().then(boot);
      // The first caller can disconnect before another waiter completes boot.
      if (typeof keepAlive === 'function') keepAlive(flight.then(() => {}, () => {}));
    }
    return flight;
  };
}
