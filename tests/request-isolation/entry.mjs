// Wrap the built Worker through its public factory. Never patch the published files.
import { createWorker } from './index.js';

const trace = [];
const live = new Set();
const blocked = new Set();
let denied = 0;
let pumps = 0;
let warmed = false;
let worker;
let legacyDriver = false;

function onEvent(event) {
  const { type, id, op } = event;
  if (type === 'pump') {
    pumps++;
    return;
  }
  trace.push({ ...event });
  if (type === 'start') {
    if (live.size === 1) blocked.add(id);
    live.add(id);
  }
  if (type === 'enqueue' && op === 'read') blocked.delete(id);
  if (type === 'finish') {
    warmed = true;
    live.delete(id);
    blocked.delete(id);
  }
}

function createObservedWorker(mode) {
  // Exercise the product's owner driver unchanged. The fixture never intervenes
  // in its scheduling and requests no access to the underlying Mono runtime.
  if (mode === 'owner') return createWorker({ onEvent });
  if (mode !== 'mono' && mode !== 'public') throw Error('Unknown control: ' + mode);

  // The legacy asynchronous export and private pump exist for comparison only.
  const driver = ({ runtime, SampleWorker }) => {
    legacyDriver = true;
    if (mode === 'mono') {
      // This comparison needs the private executor as its only pump. The
      // SDK can also queue a zero-delay background tick during warm-up.
      // Test at delivery so an already queued tick cannot advance B.
      const schedule = runtime.Module.safeSetTimeout.bind(runtime.Module);
      runtime.Module.safeSetTimeout = (callback, delay) => schedule(() => {
        if (!warmed || delay !== 0) callback();
      }, delay);
    }
    return {
      begin(id, request) {
        return {
          response: SampleWorker.Dispatch(id, JSON.stringify(request)).then(JSON.parse),
          pump: mode === 'mono' ? () => runtime.Module._mono_background_exec() : null
        };
      },
      cancel: id => SampleWorker.Cancel(id),
      activeCount: () => SampleWorker.ActiveCount()
    };
  };
  if (mode === 'public') return createWorker({ driver, onEvent, timeoutMs: 1500 });
  return createWorker({
    driver, onEvent, timeoutMs: 1500,
    // Force A to advance B until B queues its own read. B still runs its own I/O.
    allowPump(id) {
      // Warm both legacy drivers on the same natural scheduling path. An
      // earlier private tick can otherwise race the SDK's own startup timer.
      if (!warmed) return false;
      if (!blocked.has(id)) return true;
      denied++;
      return false;
    }
  });
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/trace') {
      return Response.json({ trace, denied, pumps, live: live.size, blocked: blocked.size, legacyDriver });
    }
    worker ??= createObservedWorker(env.SCHEDULER);
    return worker.fetch(request, env, ctx);
  }
};
