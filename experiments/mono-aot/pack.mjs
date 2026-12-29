// Laboratory fixture only. Invoke from a fresh, disposable Worker build.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, copyFileSync, symlinkSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildBundle as stock } from '../../src/EdgeBridge.Sdk/pack.mjs';

// Fixed, reviewed outputs for two named applications and one workload. The raw loader
// hash binds the complete embedded boot manifest, including all WebCIL hashes.
const profiles = {
  stock: {
    loader: 'a9a38e9cddab91719859467b932e4fea009099ce2ac9d323b52c0a90a1e70730',
    wasmNative: '27d20b204f83228937660f3c9339246dccd5fedcd2ccdc807bba00ccd985bc18',
    jsModuleNative: '49d0e5bc4bbc7348871b198babcec5ef6f7f6ff655e0c5ec46260f101787ba02'
  },
  relink: {
    loader: 'b13e91391b1481fda3049c875c27230cdaa885b3a82d51080559a5fa0313cab2',
    wasmNative: '0c18872ec90f08973639b2271d1f63974bf84a99ad255be0e99ac641c537ec51',
    jsModuleNative: 'c29191c2dac4691a1cd9a3f97df3c8bc17423ed0bb59792040390b7f29dff185'
  },
  'hello-aot': {
    loader: 'b83d5097716b9f257e36447a16c038b3b464098d8b0ca0e4f08162d878de8f03',
    wasmNative: 'f87dd942a50dc4e6572b4f1e400bb9faaab8f6013932be96ba6106cd07efc761',
    jsModuleNative: '087741184ceae64d4b3e656f9318c72d4b2e5b77ab405d4e58c3cc5a1f516b15'
  },
  'hello-relink': {
    loader: 'b83c99810312063a1bfc9b7b1508e63c1770253a092c77f297b68fdb700ae47b',
    wasmNative: '2be6a5b6026434868d46724cada2529c3b6157738196b9ad46f1616894d74d0c',
    jsModuleNative: 'c29191c2dac4691a1cd9a3f97df3c8bc17423ed0bb59792040390b7f29dff185'
  },
  aot: {
    loader: '52e2e1fe131b43adad4ea5ed0ca128d0ffa6c7152e81735794f6564f734c5e98',
    wasmNative: '62676d020b6c455ddcf427807ac053b7ac11b0f4eb0a5482835026bfef6be58e',
    jsModuleNative: '4fc82abf80d58aac84f1b3b03fd77503093a104991fbfcd8d229578249907d2b'
  }
};
const [mode, sdk] = process.argv.slice(2);
const hello = mode?.startsWith('hello-');
const aot = mode === 'aot' || mode === 'hello-aot';
const targets = hello ? ['CornerStore_Api', 'CornerStore_Worker'] : ['SharedApi', 'EdgeBridge_Sample_Worker'];
const root = resolve(import.meta.dirname, '../..');
const args = hello ? [sdk, 'consumer', {
  assembly: 'CornerStore.Worker',
  runtime: join(root, 'src/EdgeBridge.Runtime.Mono'),
  provider: join(root, 'src/EdgeBridge.Cloudflare'),
  packageVersion: '0.4.0-alpha.2'
}] : [sdk, 'sample'];
assert.ok(Object.hasOwn(profiles, mode));
const profile = profiles[mode];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = name => readFileSync(join('bin/Release/net10.0/publish/wwwroot/_framework', name));
const loader = read('dotnet.js');
function checkBoot(bytes) {
  assert.equal(hash(bytes), profile.loader, 'Unreviewed app or boot configuration');
}
checkBoot(loader);
assert.throws(() => checkBoot(Buffer.concat([loader, Buffer.from(' ')])), /Unreviewed app/);
const get = name => name === 'dotnet.js' ? loader : read(name);
if (mode !== 'stock') {
  assert.throws(() => stock(get, ...args), /wasmNative does not match the pinned runtime/);
}
if (aot) {
  const gen = readFileSync('obj/Release/net10.0/wasm/for-publish/driver-gen.c', 'utf8');
  const registrations = [...gen.matchAll(/mono_aot_register_module \(mono_aot_module_(\w+)_info\);/g)].map(m => m[1]);
  assert.equal(new Set(registrations).size, 71);
  for (const name of [...targets, 'EdgeBridge_AspNetCore',
    'Microsoft_AspNetCore_Routing', 'System_Text_Json', 'System_Private_CoreLib']) {
    assert.ok(registrations.includes(name), 'Missing AOT registration for ' + name);
  }
}

// Only the disposable validator receives alternate native pins and AOT layout.
// Leave loader shell, JS runtime, resource checks and scheduler unchanged.
const temp = mkdtempSync(resolve('probe-'));
try {
  const dir = join(temp, 'src/EdgeBridge.Sdk');
  mkdirSync(dir, {recursive:true});
  for (const path of ['samples', 'src/EdgeBridge.Cloudflare', 'src/EdgeBridge.Runtime.Mono']) {
    symlinkSync(join(root, path), join(temp, path), 'dir');
  }
  copyFileSync(join(root, 'src/EdgeBridge.Sdk/pack.mjs'), join(dir, 'pack.mjs'));
  let source = readFileSync(join(root, 'src/EdgeBridge.Sdk/validate.mjs'), 'utf8');
  for (const field of ['wasmNative', 'jsModuleNative']) {
    const original = field + ": '" + profiles.stock[field] + "'";
    assert.equal(source.split(original).length, 2, 'Review changed SDK validator');
    source = source.replace(original, field + ": '" + profile[field] + "'");
  }
  if (aot) {
    // All 70 WebCIL assets, even the launcher, move into coreAssembly.
    // Preserve the original boot bytes and every per-asset integrity check.
    for (const [before, after] of [
      ['Array.isArray(list) && list.length > 0',
       "Array.isArray(list) && (group === 'assembly' ? list.length === 0 : list.length > 0)"],
      ['r.assembly.some(', 'r.coreAssembly.length === 70 && r.coreAssembly.some(']
    ]) {
      assert.equal(source.split(before).length, 2, 'Review changed assembly checks');
      source = source.replace(before, after);
    }
  }
  writeFileSync(join(dir, 'validate.mjs'), source);
  const { buildBundle } = await import(pathToFileURL(join(dir, 'pack.mjs')));
  const pack = input => buildBundle(input, ...args);
  const {resources} = JSON.parse(loader.toString().split('/*json-start*/')[1].split('/*json-end*/')[0]);
  for (const [kind, expected] of [['wasmNative', /wasmNative does not match/],
      ['jsModuleNative', /jsModuleNative does not match/], ['jsModuleRuntime', /jsModuleRuntime does not match/],
      ['coreAssembly', /WebCIL digest mismatch/]]) {
    const target = resources[kind][0].name;
    assert.throws(() => pack(name => name === target ? Buffer.from('changed') : get(name)), expected);
  }
  const { modules, manifest } = pack(get);
  assert.equal(hash(modules.get('mono.wasm')), profile.wasmNative);
  const names = new Set(WebAssembly.Module.exports(new WebAssembly.Module(modules.get('mono.wasm'))).map(x => x.name));
  assert.ok(names.has('mono_wasm_load_runtime'));
  for (const name of [...targets, 'EdgeBridge_AspNetCore']) {
    assert.equal(names.has('mono_aot_' + name + '_get_method'), aot);
  }
  mkdirSync('dist');
  mkdirSync('dist/server');
  for (const [name, bytes] of modules) writeFileSync(join('dist/server', name), bytes);
  writeFileSync('dist/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  console.log(JSON.stringify({mode, sdk, wasmBytes:modules.get('mono.wasm').length, raw:manifest.raw,
    gzipSum:manifest.gzipSum, managed:manifest.assemblies.length}));
} finally {
  rmSync(temp, {recursive:true, force:true});
}

// Exercise the runtime diagnostic independently of the uninstrumented sample.
const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
const entries = manifest.files.map(({name}) =>
  '(name = "' + name + '", ' + (name.endsWith('.wasm') ? 'wasm' : 'esModule') + ' = embed "dist/server/' + name + '")');
copyFileSync(join(import.meta.dirname, 'identity.mjs'), 'identity.mjs');
writeFileSync('identity.capnp', `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "identity", worker = (compatibilityDate = "2026-01-01",
    compatibilityFlags = ["new_module_registry","enable_request_signal"],
    modules = [(name = "identity.mjs", esModule = embed "identity.mjs"), ${entries.join(',\n')}],
    bindings = [(name = "ASSEMBLY", text = "${manifest.main}")]))]
);
`);
