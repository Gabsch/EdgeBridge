import { loadRuntime } from './load.mjs';
import { WebAssembly as scoped, nativeResponse } from './precompiled.mjs';
import assemblies, { nativeName } from './assemblies.js';
import mono from './mono.wasm';

async function rejects(callback, pattern) {
  try { await callback(); }
  catch (error) { if (pattern.test(error.message)) return; throw error; }
  throw Error('Unexpected successful compilation');
}

// Only this probe modifies the feature in a disposable isolate. A successful
// boot alone cannot tell us whether the loader ever called the fast path.
async function start(decoder) {
  const from = Uint8Array.fromBase64;
  const assets = new Set(Object.values(assemblies));
  let seen = false;
  try {
    Uint8Array.fromBase64 = decoder === 'fallback' ? undefined : (input, options) => {
      const bytes = from(input, options);
      if (assets.has(input)) {
        const expected = atob(input);
        if (bytes.length !== expected.length || bytes.some((b,i) => b !== expected.charCodeAt(i)))
          throw Error('Assembly bytes changed');
        seen = true;
      }
      return bytes;
    };
    const runtime = await loadRuntime({ async roundTrip(input) { return input + '7'; } });
    if (decoder === 'native' && !seen) throw Error('No assembly decoded with native Base64');
    return runtime;
  } finally { Uint8Array.fromBase64 = from; }
}

// The local SDK pin and the application MVID answer different questions.
// Only the disposable test Worker checks this Microsoft diagnostic surface.
function verifyRuntime(info) {
  if (info?.productVersion !== '10.0.16' ||
      info.gitHash !== '70751fcf866e05a69b085a8d9e233b5da81aef80' ||
      info.buildConfiguration !== 'Release' || info.wasmEnableThreads !== false)
    throw Error('Unexpected Mono runtime build');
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
    const runtime = await start(env.DECODER);
    const info = runtime.runtimeBuildInfo;
    verifyRuntime(info);
    for (const change of [{ productVersion: '0' }, { gitHash: '' }, { buildConfiguration: 'Debug' },
                          { wasmEnableThreads: true }]) {
      await rejects(() => verifyRuntime({ ...info, ...change }), /Unexpected Mono runtime build/);
    }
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
