// Adapt Workers 0.2.0 to the default .NET 10 WebAssembly SDK layout.
// The workerd test uses a service binding rather than a listening socket.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const js = readFileSync('dist/_framework/dotnet.js', 'utf8');
const embedded = js.match(/\/\*json-start\*\/([\s\S]*?)\/\*json-end\*\//);
if (!embedded) throw new Error('Expected the .NET 10 embedded boot configuration');
const { resources } = JSON.parse(embedded[1]);
const native = resources.wasmNative[0].name;
const wasm = readFileSync('dist/_framework/' + native);
const sha256 = createHash('sha256').update(wasm).digest('hex');
// SHA-256 of dotnet.native.wasm from Microsoft.NETCore.App.Runtime.Mono.browser-wasm 10.0.16.
if (sha256 !== '27d20b204f83228937660f3c9339246dccd5fedcd2ccdc807bba00ccd985bc18') {
  throw new Error('Runtime differs from the verified Microsoft Mono 10.0.16 binary');
}
if (!WebAssembly.Module.exports(new WebAssembly.Module(wasm)).some(s => s.name === 'mono_wasm_load_runtime')) {
  throw new Error('Missing Mono runtime entry point');
}

// dotnet.js has already registered the full configuration. Supplying it a second
// time would double the native assets. The generated adapter expects a module.
writeFileSync('dist/_framework/dotnet.boot.js', 'export const config = { resources: {} };\n');

// Local workerd lacks the email implementation imported by the full adapter.
// Fail explicitly if a future test ever calls this excluded API.
const emailImport = "import { EmailMessage } from 'cloudflare:email';";
const adapter = readFileSync('dist/dotnet.js', 'utf8');
const disabled = "class EmailMessage { constructor() { throw new Error('Email is outside this probe.'); } }";
if (!adapter.includes(emailImport) && !adapter.includes(disabled)) {
  throw new Error('Unexpected Workers adapter. Check the package version.');
}
writeFileSync('dist/dotnet.js', adapter.replace(emailImport, disabled));

const types = new Map([
  ['worker.js', 'esModule'],
  ['dotnet.js', 'esModule'],
  ['_framework/dotnet.js', 'esModule'],
  ['_framework/dotnet.boot.js', 'esModule'],
  ['_framework/' + native, 'wasm']
]);
for (const { name } of [...resources.jsModuleNative, ...resources.jsModuleRuntime]) {
  types.set('_framework/' + name, 'esModule');
}
for (const { name } of [...resources.coreAssembly, ...resources.assembly]) {
  // Managed WebCIL assemblies are data, despite their .wasm extensions.
  types.set('_framework/' + name, 'data');
}
let bytes = 0, gzipBytes = 0;
const modules = Array.from(types, ([name, mode]) => {
  const blob = readFileSync('dist/' + name);
  bytes += blob.length;
  gzipBytes += gzipSync(blob).length;
  return `(name = "${name}", ${mode} = embed "dist/${name}")`;
});
console.log({ native, sha256, modules: modules.length, bytes, gzipBytes });
writeFileSync('test.capnp', `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
   (name = "probe", worker = (
      compatibilityDate = "2025-01-01",
      modules = [
        ${modules.join(",\n        ")}
      ]
   )),
   (name = "test", worker = (
      compatibilityDate = "2025-01-01",
      modules = [(name = "smoke.mjs", esModule = embed "smoke.mjs")],
      bindings = [(name = "DOTNET", service = "probe")]
   ))
  ]
);
`);
