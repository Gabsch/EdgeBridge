import { createStartup } from './startup.mjs';

// The Mono scheduler is isolate-wide. A managed continuation can re-enter JS
// on a different request's stack. Imports must only post data to a mailbox.
// Only the original dispatch loop has access to execute(), its signal and I/O.
export function createDispatcher(initialize, {
  prepare, onStartupFailure, timeoutMs = 10000, graceMs = 1000,
  maxActive = 64, guardedDispatch = false, allowPump = () => true, onEvent,
  wait = () => scheduler.wait(1)
} = {}) {
  if (typeof guardedDispatch !== 'boolean') throw TypeError('Expected boolean guardedDispatch');
  const owners = new Map();
  for (const limit of [maxActive, timeoutMs, graceMs]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid dispatcher limit');
  }
  let pumping = null;
  let retired = false;
  let queued = 0, running = 0;
  let exchanges = 0;
  const track = onEvent && (delta => { exchanges += delta; });
  let managed;
  function observe(type, id, op) {
    if (!onEvent) return;
    onEvent({ type, id, op, pump: pumping, active: owners.size, queued, running,
      ...(type === 'finish' ? { exchanges } : {}),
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
    read: id => post(id, 'read'),
    http(id, key, op, value) {
      const box = owners.get(id);
      if (!box || box.closed || !box.createClient) throw Error('Inactive HTTP owner');
      box.client ??= box.createClient(track);
      box.replies ??= [];
      box.client.post(key, op, value, result => box.replies.push({ key, result }));
    },
    httpCancel(id, key) { owners.get(id)?.client?.cancel(key); },
    abort(id) {
      // Only signal the mailbox. Cancel I/O back on the owner's turn, never
      // re-enter managed code or another invocation from this import.
      const box = owners.get(id);
      if (box && !box.closed) box.aborted = true;
    }
  });
  const acquire = createStartup(signal => initialize(imports, signal), prepare, {
    timeoutMs, onFailure: onStartupFailure
  });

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

  return async function dispatch({ readRequest, signal, execute, keepAlive, createClient, retainTransfer }) {
    if (signal.aborted) return { status: 499 };
    if (retired || owners.size >= maxActive) return { status: 503 };
    const id = crypto.randomUUID();
    if (owners.has(id)) return { status: 503 };
    const box = { job: null, closed: false, aborted: false, createClient };
    owners.set(id, box);
    const io = new AbortController();
    const interrupted = Promise.withResolvers();
    let status, cancelAt;
    let reading = false, started = false, settled = false;
    let reply, failure;

    function deliver() {
      if (!box.replies?.length) return;
      // Deliver only from this owner's loop. A managed continuation can post
      // more work, which must wait for the next turn.
      const ready = box.replies;
      box.replies = [];
      for (const { key, result } of ready) managed.httpReply(id, key, box.closed ? null : result);
    }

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
      box.client?.close();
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
      reading = true;
      const request = readRequest
        ? await Promise.race([readRequest(io.signal), interrupted.promise])
        : undefined;
      reading = false;
      if (box.closed) return { status };
      const host = await Promise.race([acquire(keepAlive), interrupted.promise]);
      if (!host || box.closed) return { status };
      managed = host;
      started = true;
      observe('dispatch', id);
      const invocation = host.begin(id, request);
      invocation.response.then(
        result => { settled = true; reply = result; },
        error => { settled = true; failure = error; });

      // Only a first tick without pending I/O may run immediately. Let
      // cancellation reach a queued import and yield on every later turn.
      let first = guardedDispatch;
      while (!settled || box.job) {
        if (!first || box.job || box.client) await wait();
        first = false;
        if (box.aborted) stop(499);
        if (box.closed && Date.now() - cancelAt >= graceMs && (!settled || box.job)) {
          // A timeout cannot stop arbitrary managed code. Fail closed instead
          // of reusing an instance whose request failed to drain.
          retired = true;
          observe('retire', id);
          break;
        }
        if (!box.closed && box.job && !box.job.started) run(id, box, execute, io.signal);
        if (box.client) {
          deliver();
          if (!box.closed) box.client.advance();
        }
        if (!settled && invocation.pump && allowPump(id)) {
          pumping = id;
          try {
            observe('pump', id);
            invocation.pump();
          } finally { pumping = null; }
          if (guardedDispatch) await Promise.resolve(); // Observe response.then before scheduling another timer.
          if (box.aborted) stop(499);
        }
      }
      if (status) return { status };
      if (failure) throw failure;
      return reply;
    } catch (error) {
      // The transport maps request validation errors. The finally block still
      // releases the owner, even when the request never starts Mono.
      if (reading && !status) throw error;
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
      box.client?.close();
      owners.delete(id);
      if (started && managed.release) {
        const abandoned = !settled;
        const release = () => managed.release(id, abandoned);
        if (retainTransfer) retainTransfer(release);
        else release();
      }
      deliver();
      observe('finish', id);
    }
  };
}
