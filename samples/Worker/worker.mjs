import { createDispatcher } from './dispatch.mjs';
import { createFetchHost } from './worker-host.mjs';
import { loadRuntime } from './load.mjs';
import { installMonoWakes } from './mono-wakes.mjs';
import { version, wakeCallbacks } from './assemblies.js';

// Keep the awaited task on the managed side. Its result crosses JS interop
// synchronously from the same invocation that advances the request context.
function ownerDriver({ SampleWorker, advance }) {
  return {
    begin(id, request) {
      advance();
      SampleWorker.Start(id, JSON.stringify(request));
      const completion = Promise.withResolvers();
      return {
        response: completion.promise,
        pump() {
          advance();
          let wire;
          try { wire = SampleWorker.Tick(id); }
          catch (error) {
            // A faulted request has already run managed disposal.
            completion.reject(error);
            return;
          }
          if (wire === null) return;
          if (wire === '') throw Error('Managed scheduler failed');
          completion.resolve(JSON.parse(wire));
        }
      };
    },
    release: (id, retired) => SampleWorker.ReleaseTransfer(id, retired),
    cancel: id => SampleWorker.Cancel(id),
    activeCount: () => SampleWorker.ActiveCount()
  };
}

// Only a sample default. The integration tests replace this with a service
// binding to an independent HTTP listener that can suspend headers or a body.
export async function demoOrigin(target, {signal}) {
  const key = new URL(target).pathname.slice('/io/'.length);
  await scheduler.wait(1, {signal});
  if (!/^Stock(?:[0-9A-F]{2})+$/.test(key)) return new Response('origin-' + key);
  const bytes = Uint8Array.from(key.slice(5).match(/../g), hex => parseInt(hex,16));
  // The first code point belongs to the product name, even if it is U+FEFF.
  const product = new TextDecoder('utf-8', {ignoreBOM:true}).decode(bytes);
  if (product === 'Unavailable') return new Response(null, {status:503});
  return new Response(product === 'Limited' ? '2' : product === 'SoldOut' ? '0' :
    product === 'Malformed' ? '?' : '1000');
}

// The binding and response never leave the originating fetch invocation.
function originOperations(env) {
  let response;
  return async (op, value, signal) => {
    signal.throwIfAborted();
    if (op === 'open') {
      if (response || !/^(?:[A-Za-z0-9]{1,40}|Stock[0-9A-F]{2,720})$/.test(value)) throw Error('Invalid origin request');
      const origin = env.ORIGIN ?? {fetch:demoOrigin};
      response = await origin.fetch('https://origin.invalid/io/' + value, { signal });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw Error('Origin HTTP ' + response.status);
      }
      return String(response.status);
    }
    if (op !== 'read' || !response) throw Error('No open origin response');
    const current = response;
    response = null;
    // Bound the trusted sample origin too. Preserve cancellation while the
    // last chunk is outstanding, including for a local ReadableStream.
    if (!current.body) return '';
    const reader = current.body.getReader();
    const cancel = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener('abort',cancel,{once:true});
    try {
      const bytes = new Uint8Array(1024);
      let used = 0;
      for (;;) {
        const {done, value: chunk} = await reader.read();
        signal.throwIfAborted();
        if (done) return new TextDecoder().decode(bytes.subarray(0,used));
        if (chunk.byteLength > bytes.length - used) {
          cancel();
          throw Error('Origin response exceeds 1024 bytes');
        }
        bytes.set(chunk, used);
        used += chunk.byteLength;
      }
    } finally {
      signal.removeEventListener('abort',cancel);
      reader.releaseLock();
    }
  };
}

export function createWorker({ driver = ownerDriver, hostStarted = () => {}, prepare, ...options } = {}) {
  let stage;
  async function preflight(signal) {
    stage = 'module-registry';
    if (!import.meta.url) throw Error('The Worker needs new_module_registry');
    stage = 'preflight';
    if (prepare) await prepare(signal);
  }
  async function initialize(imports, signal) {
    stage = 'mono';
    const runtime = await loadRuntime({ ...imports, hostStarted });
    signal.throwIfAborted();
    stage = 'exports';
    const { SampleWorker } = await runtime.getAssemblyExports('EdgeBridge.Sample.Worker');
    signal.throwIfAborted();
    // The test-only legacy drivers intentionally use the unmodified SDK.
    const advance = driver === ownerDriver ? installMonoWakes(runtime, wakeCallbacks).advance : undefined;
    stage = 'aspnet';
    SampleWorker.StartHost();
    while (!SampleWorker.HostReady()) {
      signal.throwIfAborted();
      await scheduler.wait(1);
      signal.throwIfAborted();
      advance?.();
    }
    stage = 'driver';
    return driver({ runtime, SampleWorker, advance });
  }
  const dispatch = createDispatcher(initialize, {
    ...options,
    prepare: preflight,
    onStartupFailure({ attempt, retryable, timedOut }) {
      // One diagnostic per failed attempt. Never echo user input or exception data.
      console.error('EDGEBRIDGE_STARTUP=' + JSON.stringify({ version, stage, attempt, retryable, timedOut }));
    }
  });
  return createFetchHost(dispatch, originOperations, options);
}

export default createWorker();
