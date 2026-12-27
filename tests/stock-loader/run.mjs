// Run from the built samples/Worker. Exercise raw SDK output, including the
// native binary as bytes. The positive tests register it as a compiled module.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sdk = 'bin/Release/net10.0/publish/wwwroot/_framework';
const loader = readFileSync(join(sdk, 'dotnet.js'), 'utf8');
const { resources } = JSON.parse(loader.split('/*json-start*/')[1].split('/*json-end*/')[0]);
const scripts = ['dotnet.js', resources.jsModuleRuntime[0].name, resources.jsModuleNative[0].name];
const { name, hash } = resources.wasmNative[0];
for (const file of [...scripts, name]) assert.match(file, /^dotnet[\w.-]*\.(js|wasm)$/);
const bytes = statSync(join(sdk, name)).size;
const dir = mkdtempSync(join(tmpdir(), 'edgebridge-stock-'));

function run(compat) {
  const flags = ['new_module_registry', 'enable_request_signal'];
  if (compat) flags.push('nodejs_compat');
  const js = ['worker.mjs', ...scripts, 'assemblies.js'];
  const modules = js.map(file => `(name = "${file}", esModule = embed "${file}")`);
  modules.push('(name = "mono.wasm", data = embed "mono.wasm")');
  writeFileSync(join(dir, 'test.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "stock", worker = (compatibilityDate = "2026-01-01",
    compatibilityFlags = ${JSON.stringify(flags)},
    modules = [${modules.join(',\n      ')}]))]
);
`);
  const result = spawnSync(process.env.WORKERD ?? 'workerd', ['test', 'test.capnp'], {
    cwd: dir, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL'
  });
  if (result.error) throw result.error;
  const logs = result.stdout + '\n' + result.stderr;
  // Mono calls process.exit(1) under nodejs_compat, so check the original
  // loader error and its stack in the parent, before that secondary failure.
  const api = compat ? 'compile' : 'Module';
  const failure = `CompileError: WebAssembly.${api}(): Wasm code generation disallowed by embedder`;
  assert.equal(result.status, 1, logs);
  const inputs = [...logs.matchAll(/^STOCK_WASM=(.+)$/gm)].map(match => JSON.parse(match[1]));
  assert.deepEqual(inputs, [{ name, hash, bytes }], logs);
  assert.ok(logs.split('\n').includes('MONO_WASM: instantiate_wasm_module() failed ' + failure), logs);
  assert.match(logs, /^\s*at file:\/\/\/bundle\/dotnet\.js:\d+:\d+$/m, logs);
  console.log(`PASS stock loader (${flags.join(', ')}): ${name} (${bytes} bytes), ${failure}`);
}

try {
  copyFileSync(join(import.meta.dirname, 'worker.mjs'), join(dir, 'worker.mjs'));
  for (const file of scripts) copyFileSync(join(sdk, file), join(dir, file));
  copyFileSync(join(sdk, name), join(dir, 'mono.wasm'));
  copyFileSync('dist/server/assemblies.js', join(dir, 'assemblies.js'));
  run(false);
  run(true);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
