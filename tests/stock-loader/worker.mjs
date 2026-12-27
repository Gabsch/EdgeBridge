import { dotnet } from './dotnet.js';
import bytes from './mono.wasm';
import assemblies from './assemblies.js';

export default {
  async test() {
    if (!WebAssembly.validate(bytes)) throw Error('Invalid Mono WebAssembly input');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = 'sha256-' + btoa(String.fromCharCode(...digest));
    await dotnet
      .withResourceLoader((type, name, url, integrity) => {
        if (type === 'dotnetjs') return undefined;
        if (type === 'dotnetwasm') {
          if (hash !== integrity) throw Error('Unexpected Mono WebAssembly digest');
          const response = new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } });
          console.log('STOCK_WASM=' + JSON.stringify({ name, hash, bytes: bytes.byteLength }));
          return Promise.resolve(response);
        }
        if (!Object.hasOwn(assemblies, name)) throw Error('Unexpected boot resource ' + name);
        const binary = atob(assemblies[name]);
        const data = new Uint8Array(binary.length);
        for (let i = 0; i < data.length; i++) data[i] = binary.charCodeAt(i);
        return Promise.resolve(new Response(data));
      })
      .create();
    throw Error('Stock loader unexpectedly initialized. Reassess the precompiled module adapter.');
  }
};
