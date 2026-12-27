// One instance per Worker isolate. Never store a request or I/O object here.
// Only a side-effect-free preflight can be retried. Once Mono creation begins,
// partial initialization may have mutated module state. Retire that instance.
export function createStartup(initialize, prepare) {
  let phase = 'idle';
  let attempts = 0;
  let flight;
  let instance;
  let failure;

  async function boot() {
    try {
      if (prepare) await prepare();
      phase = 'initializing';
      instance = await initialize();
      phase = 'ready';
      return instance;
    } catch (cause) {
      const retryable = phase === 'preparing' && attempts === 1;
      const message = retryable
        ? 'Preflight failed. One retry is available on the next request.'
        : 'Startup failed. A fresh Worker isolate is required.';
      const error = new Error(message, { cause });
      phase = retryable ? 'idle' : 'retired';
      if (!retryable) failure = message;
      throw error;
    } finally {
      flight = undefined;
    }
  }

  return function acquire() {
    if (phase === 'ready') return Promise.resolve(instance);
    if (phase === 'retired') return Promise.reject(new Error(failure));
    if (phase === 'idle') {
      attempts++;
      phase = 'preparing';
      // Publish the in-flight promise before any user code runs, even if it throws.
      flight = Promise.resolve().then(boot);
    }
    return flight;
  };
}
