import { createFetchHost } from './worker-host.mjs';
import { dotnet } from './loader.js';
import assemblies from './assemblies.js';
import mono from './mono.wasm';

async function start(imports) {
  const runtime = await dotnet.withConfig({ disableNoCacheFetch: true })
    .withResourceLoader((type, name) => {
      if (type === 'dotnetwasm') return Promise.resolve({ ok: true, compiledModule: mono });
      if (type === 'dotnetjs') return './' + name;
      if (!Object.hasOwn(assemblies, name)) throw Error('Unknown managed assembly: ' + name);
      const data = atob(assemblies[name]);
      const bytes = new Uint8Array(data.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
      return Promise.resolve(new Response(bytes));
    })
    .withRuntimeOptions(['--no-jiterpreter-traces-enabled'])
    .create();
  runtime.setModuleImports('edgebridge', imports);
  const { SampleWorker } = await runtime.getAssemblyExports('EdgeBridge.Sample.Worker');
  return { runtime, SampleWorker };
}

// Keep the awaited task on the managed side. Its result crosses JS interop
// synchronously from the same invocation that advances the request context.
function ownerDriver({ SampleWorker }) {
  return {
    begin(id, method, path) {
      SampleWorker.Start(id, method, path);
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

export function createWorker({ driver = ownerDriver, ...options } = {}) {
  return createFetchHost(async imports => driver(await start(imports)), originOperations, options);
}

export default createWorker();
