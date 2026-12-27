import { createStartup } from './startup.mjs';
import { dotnet } from './loader.js';
import assemblies from './assemblies.js';
import mono from './mono.wasm';

async function start() {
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
  const { SampleWorker } = await runtime.getAssemblyExports('EdgeBridge.Sample.Worker');
  return { runtime, SampleWorker };
}

const acquire = createStartup(start);

// Same experimental continuation pump as the original runtime lab.
async function settle(runtime, pending) {
  let settled = false;
  pending.then(() => { settled = true; }, () => { settled = true; });
  for (let i = 0; !settled && i < 128; i++) {
    await scheduler.wait(1);
    if (!settled) runtime.Module._mono_background_exec();
  }
  if (!settled) throw Error('Continuation budget exceeded');
  return pending;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.body !== null || url.search) return new Response(null, { status: 501 });
    const { runtime, SampleWorker } = await acquire();
    const wire = await settle(runtime, SampleWorker.Dispatch(request.method, url.pathname));
    const { status, headers: fields, body } = JSON.parse(wire);
    const headers = new Headers();
    for (const [name, values] of Object.entries(fields)) {
      for (const value of values) headers.append(name, value);
    }
    return new Response(body === '' ? null : body, { status, headers });
  }
};
