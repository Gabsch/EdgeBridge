// Only dotnet.js imports this binding as WebAssembly. Do not patch globalThis.
// The SDK asks for a WebAssembly response. The Worker already has its Module.
import mono from './mono.wasm';
import { nativeName } from './assemblies.js';

const issued = new WeakSet();

export async function nativeResponse(name) {
  if (name !== nativeName) throw Error('Unexpected native WebAssembly asset');
  const response = new Response(null, { headers: { 'Content-Type': 'application/wasm' } });
  issued.add(response);
  return response;
}

export const WebAssembly = Object.create(globalThis.WebAssembly, {
  compileStreaming: {
    async value(response) {
      if (!issued.delete(response)) throw TypeError('Expected an unused Mono response');
      return mono;
    }
  }
});
