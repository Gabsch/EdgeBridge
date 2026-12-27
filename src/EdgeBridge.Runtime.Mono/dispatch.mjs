import { createStartup } from './startup.mjs';

// The Mono scheduler is isolate-wide. A managed continuation can re-enter JS
// on a different request's stack. Imports must only post data to a mailbox.
// Only the original dispatch loop has access to execute(), its signal and I/O.
export function createDispatcher(initialize, {
  prepare, timeoutMs = 10000, graceMs = 1000,
  maxActive = 64, allowPump = () => true, onEvent,
  wait = () => scheduler.wait(1)
} = {}) {
  const owners = new Map();
  for (const limit of [maxActive, timeoutMs, graceMs]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid dispatcher limit');
  }
  let pumping = null;
  let retired = false;
  let queued = 0, running = 0;
  let managed;
  function observe(type, id, op) {
    if (!onEvent) return;
    onEvent({ type, id, op, pump: pumping, active: owners.size, queued, running,
      managed: type === 'finish' ? managed?.activeCount() ?? 0 : undefined });
  }

  function post(id, op, value) {
    const box = owners.get(id);
    if (!box || box.closed) return Promise.reject(Error('Inactive invocation'));
    // The sample protocol is sequential. Refuse parallel or re-entrant imports.
    if (box.job) return Promise.reject(Error('Invocation already has a pending operation'));
    return new Promise((resolve, reject) => {
      box.job = { op, value, resolve, reject, started: false };
      queued++;
      observe('enqueue', id, op);
    });
  }

  const imports = Object.freeze({
    open: (id, value) => post(id, 'open', value),
    read: id => post(id, 'read')
  });
  const acquire = createStartup(() => initialize(imports), prepare);

  // Only startup can outlive its first caller. Give a shared cold start its own
  // deadline so a disconnect cannot cancel another waiter's initialization or
  // keep an abandoned waitUntil alive indefinitely.
  let starting;
  function start(keepAlive) {
    if (managed) return managed;
    if (starting) return starting;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        retired = true;
        reject(Error('Shared startup deadline exceeded'));
      }, timeoutMs);
    });
    starting = Promise.race([acquire(), deadline])
      .then(instance => managed = instance)
      .finally(() => {
        clearTimeout(timer);
        starting = undefined;
      });
    keepAlive?.(starting.then(() => {}, () => {}));
    return starting;
  }

  function run(id, box, execute, signal) {
    const job = box.job;
    job.started = true;
    queued--;
    running++;
    observe('run', id, job.op);
    function finish(complete, result) {
      running--;
      box.job = null;
      if (!box.closed) complete(result);
    }
    // Never block this owner's scheduler on an outbound request. Another
    // managed request may need this turn while the origin is suspended.
    Promise.resolve().then(() => execute(job.op, job.value, signal)).then(
      result => finish(job.resolve, result),
      error => finish(job.reject, error));
  }

  return async function dispatch({ method, path, signal, execute, keepAlive }) {
    if (signal.aborted) return { status: 499 };
    if (retired || owners.size >= maxActive) return { status: 503 };
    const id = crypto.randomUUID();
    if (owners.has(id)) return { status: 503 };
    const box = { job: null, closed: false };
    owners.set(id, box);
    const io = new AbortController();
    const interrupted = Promise.withResolvers();
    let status, cancelAt;
    let started = false, settled = false;
    let reply, failure;

    function stop(code) {
      if (box.closed) return;
      box.closed = true;
      status = code;
      cancelAt = Date.now();
      observe(code === 504 ? 'timeout' : 'cancel', id);
      if (started && !settled) {
        try { managed.cancel(id); }
        catch {
          // A throwing cancellation callback must not bypass host cleanup.
          retired = true;
          observe('retire', id);
        }
      }
      io.abort();
      if (box.job) {
        box.job.reject(Error('Invocation canceled'));
        if (!box.job.started) {
          queued--;
          box.job = null;
        }
      }
      interrupted.resolve(null);
    }
    const disconnect = () => stop(499);
    signal.addEventListener('abort', disconnect, { once: true });
    const timer = setTimeout(() => stop(504), timeoutMs);
    try {
      observe('start', id);
      const host = await Promise.race([start(keepAlive), interrupted.promise]);
      if (!host || box.closed) return { status };
      started = true;
      observe('dispatch', id);
      const invocation = host.begin(id, method, path);
      invocation.response.then(
        result => { settled = true; reply = result; },
        error => { settled = true; failure = error; });

      while (!settled || box.job) {
        await wait();
        if (box.closed && Date.now() - cancelAt >= graceMs && (!settled || box.job)) {
          // A timeout cannot stop arbitrary managed code. Fail closed instead
          // of reusing an instance whose request failed to drain.
          retired = true;
          observe('retire', id);
          break;
        }
        if (!box.closed && box.job && !box.job.started) run(id, box, execute, io.signal);
        if (!settled && invocation.pump && allowPump(id)) {
          pumping = id;
          try {
            observe('pump', id);
            invocation.pump();
          } finally { pumping = null; }
        }
      }
      if (status) return { status };
      if (failure) throw failure;
      return reply;
    } catch {
      if (started && !settled) {
        retired = true;
        stop(500);
        observe('retire', id);
      }
      return { status: status ?? (started ? 500 : 503) };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', disconnect);
      box.closed = true;
      io.abort();
      owners.delete(id);
      observe('finish', id);
    }
  };
}
