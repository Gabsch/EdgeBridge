import { createDispatcher } from './dispatch.mjs';
import { createFetchHost } from './worker-host.mjs';
import { loadRuntime } from './load.mjs';
import { version } from './assemblies.js';

// Keep the awaited task on the managed side. Its result crosses JS interop
// synchronously from the same invocation that advances the request context.
function ownerDriver({ SampleWorker }) {
  return {
    begin(id, request) {
      SampleWorker.Start(id, JSON.stringify(request));
      const completion = Promise.withResolvers();
      return {
        response: completion.promise,
        pump() {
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
    cancel: id => SampleWorker.Cancel(id),
    activeCount: () => SampleWorker.ActiveCount()
  };
}

// The binding and response never leave the originating fetch invocation.
function originOperations(env) {
  let response;
  return async (op, value, signal) => {
    signal.throwIfAborted();
    if (op === 'open') {
      if (response || !/^[A-Za-z0-9]{1,40}$/.test(value)) throw Error('Invalid origin request');
      response = await env.ORIGIN.fetch('https://origin.invalid/io/' + value, { signal });
      if (response.status !== 200) {
        await response.body?.cancel();
        throw Error('Origin HTTP ' + response.status);
      }
      return String(response.status);
    }
    if (op !== 'read' || !response) throw Error('No open origin response');
    const current = response;
    response = null;
    return current.text();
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
    stage = 'aspnet';
    SampleWorker.StartHost();
    while (!SampleWorker.HostReady()) {
      signal.throwIfAborted();
      await scheduler.wait(1);
    }
    stage = 'driver';
    return driver({ runtime, SampleWorker });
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
