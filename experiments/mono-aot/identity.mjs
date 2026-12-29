import { loadRuntime } from './load.mjs';
import mono from './mono.wasm';

// Disposable workerd probe only. No timing run or application uses this entry.
export default {
  async test(controller, env) {
    if (!(mono instanceof WebAssembly.Module)) throw Error('Expected a precompiled module');
    const runtime = await loadRuntime({});
    const info = runtime.runtimeBuildInfo;
    if (info?.productVersion !== '10.0.16' ||
        info.gitHash !== '70751fcf866e05a69b085a8d9e233b5da81aef80' ||
        info.buildConfiguration !== 'Release' || info.wasmEnableThreads !== false) {
      throw Error('Unexpected Mono runtime build');
    }
    await runtime.getAssemblyExports(env.ASSEMBLY);
    console.log('MONO_IDENTITY_PASS=' + env.ASSEMBLY);
  }
};
