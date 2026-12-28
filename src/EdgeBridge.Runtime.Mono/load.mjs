import { dotnet } from './dotnet.js';
import assemblies from './assemblies.js';
import { nativeResponse } from './precompiled.mjs';

// The packer supplies canonical Base64 for these local, verified assets.
function assemblyBytes(encoded) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(encoded);
  const data = atob(encoded);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}

export async function loadRuntime(imports) {
  const runtime = await dotnet
    .withResourceLoader((type, name) => {
      if (type === 'dotnetwasm') return nativeResponse(name);
      // The SDK resolves its original, fingerprinted module names directly.
      if (type === 'dotnetjs') return undefined;
      if (!Object.hasOwn(assemblies, name)) throw Error('Unknown managed assembly: ' + name);
      return Promise.resolve(new Response(assemblyBytes(assemblies[name])));
    })
    .create();
  runtime.setModuleImports('edgebridge', imports);
  return runtime;
}
