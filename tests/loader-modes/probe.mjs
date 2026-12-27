import { loadRuntime } from './load.mjs';
import { WebAssembly as scoped, nativeResponse } from './precompiled.mjs';
import { nativeName } from './assemblies.js';
import mono from './mono.wasm';

async function rejects(callback, pattern) {
  try { await callback(); }
  catch (error) { if (pattern.test(error.message)) return; throw error; }
  throw Error('Unexpected successful compilation');
}

// Use the same entry point for both SDK packages. The frozen lab separately
// exercises asynchronous exports and the ASP.NET Core request lifecycle.
export default {
  async test(controller, env) {
    if (scoped === globalThis.WebAssembly || scoped.compileStreaming === globalThis.WebAssembly.compileStreaming)
      throw Error('Host WebAssembly API was replaced');
    const marker = await nativeResponse(nativeName);
    await rejects(() => nativeResponse('different.wasm'), /Unexpected native/);
    await rejects(() => scoped.compileStreaming(marker.clone()), /unused Mono response/);
    if (await scoped.compileStreaming(marker) !== mono) throw Error('Unexpected WebAssembly module');
    await rejects(() => scoped.compileStreaming(marker), /unused Mono response/);
    const runtime = await loadRuntime({ async roundTrip(input) { return input + '7'; } });
    const { Probe } = await runtime.getAssemblyExports('MonoLab');
    const description = Probe.Describe();
    if (!/^\.NET 10\.0\.16\|browser-wasm\|Wasm\|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(description)) {
      throw Error('Unexpected MonoLab runtime or assembly identity: ' + description);
    }
    if (Probe.Transform('Loader42') !== '1|24REDAOL' || Probe.Transform('Hello7') !== '2|7OLLEH') {
      throw Error('Unexpected managed transformation or sequence');
    }
    const dispatch = typeof Probe.Dispatch;
    if (dispatch !== (env.MODE === 'integrated' ? 'function' : 'undefined')) {
      throw Error('Unexpected Probe.Dispatch type for ' + env.MODE + ': ' + dispatch);
    }
    console.log('SDK_LOADER_PASS=' + env.MODE);
  }
};
