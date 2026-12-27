import { dotnet } from './dotnet.js';
import assemblies from './assemblies.js';
import { nativeResponse } from './precompiled.mjs';

export async function loadRuntime(imports) {
  const runtime = await dotnet
    .withResourceLoader((type, name) => {
      if (type === 'dotnetwasm') return nativeResponse(name);
      // The SDK resolves its original, fingerprinted module names directly.
      if (type === 'dotnetjs') return undefined;
      if (!Object.hasOwn(assemblies, name)) throw Error('Unknown managed assembly: ' + name);
      const data = atob(assemblies[name]);
      const bytes = new Uint8Array(data.length);
      for (let i = 0; i < bytes.length; i++) bytes[i] = data.charCodeAt(i);
      return Promise.resolve(new Response(bytes));
    })
    .create();
  runtime.setModuleImports('edgebridge', imports);
  return runtime;
}
