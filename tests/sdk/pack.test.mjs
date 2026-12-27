import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildBundle, pack } from '../../src/EdgeBridge.Sdk/pack.mjs';

const root = process.env.PUBLISHED_FRAMEWORK;
const read = name => readFileSync(join(root, name));
const sdk = '10.0.405';
const expected = 'SDK 10.0.405 / Mono 10.0.16';
const loader = read('dotnet.js').toString();
const start = loader.indexOf('/*json-start*/') + '/*json-start*/'.length;
const end = loader.indexOf('/*json-end*/');
const config = () => JSON.parse(loader.slice(start, end));
const r = config().resources;

function changeConfig(change) {
  const c = config();
  change(c);
  const bytes = Buffer.from(loader.slice(0, start) + JSON.stringify(c) + loader.slice(end));
  return name => name === 'dotnet.js' ? bytes : read(name);
}

function rejected(fn, pattern) {
  assert.throws(fn, error => {
    assert.ok(error.message.includes(expected), error.message);
    assert.match(error.message, pattern);
    return true;
  });
}

test('the entry must exist under its exact virtual name', () => {
  const reader = changeConfig(c => { c.mainAssemblyName = 'System'; });
  rejected(() => buildBundle(reader, sdk, 'integrated'), /Entry assembly missing/);
});

test('reject duplicate resources, bad virtual names, native metadata and unsupported groups', () => {
  for (const [change, check] of [
    [c => { c.assets = []; }, /Unsupported boot configuration fields/],
    [c => { c.appsettings = ['settings.json']; }, /Unsupported boot configuration fields/],
    [c => { c.resources.jsModuleRuntime[0].resolvedUrl = 'old.js'; }, /Unsupported jsModuleRuntime asset fields/],
    [c => { c.resources.coreAssembly.shift(); }, /Missing core assembly/],
    [c => { c.runtimeOptions = []; }, /Unexpected runtime options/],
    [c => { c.linkerEnabled = false; }, /trimmed, invariant Release build/],
    [c => c.resources.assembly.push(c.resources.assembly[0]), /Duplicate resource/],
    [c => { c.resources.assembly[0].virtualPath = 'Other.wasm'; }, /Invalid WebCIL virtual path/],
    [c => { c.resources.wasmNative[0].hash = 'bad'; }, /Invalid native WebAssembly metadata/],
    [c => { c.resources.newGroup = []; }, /unsupported resource groups/]
  ]) rejected(() => buildBundle(changeConfig(change), sdk, 'integrated'), check);
});

test('wrong target mode or SDK fails before packaging', () => {
  rejected(() => buildBundle(read, sdk, 'mono'), /Wrong ASP.NET Core/);
  rejected(() => buildBundle(read, sdk, 'sample'), /Wrong entry assembly/);
  rejected(() => buildBundle(read, '10.0.406', 'integrated'), /Unexpected dotnet version/);
});

test('reject the ASP.NET Core Kestrel server and its transports', () => {
  const asset = r.assembly[0];
  for (const suffix of ['', '.Core', '.Transport.Sockets']) {
    const id = 'Microsoft.AspNetCore.Server.Kestrel' + suffix;
    const name = id + '.abc.wasm';
    const reader = changeConfig(c => c.resources.assembly.push({...asset, name, virtualPath:id + '.wasm'}));
    rejected(() => buildBundle(file => reader(file === name ? asset.name : file), sdk, 'integrated'),
      /Worker retained Kestrel/);
  }
});

test('one scoped loader import, zero internal rewrites, all three original payloads identical', () => {
  const seen = new Set();
  const { modules, manifest } = buildBundle(name => {
    assert.ok(!seen.has(name), 'Resource read twice: ' + name);
    seen.add(name);
    return read(name);
  }, sdk, 'integrated');
  const prefix = Buffer.from("import { WebAssembly } from './precompiled.mjs';\n");
  assert.ok(modules.get('dotnet.js').equals(Buffer.concat([prefix, read('dotnet.js')])));
  assert.equal(manifest.loader.importsAdded, 1);
  assert.equal(manifest.loader.replacements, 0);
  assert.equal(manifest.loader.prefixBytes, prefix.length);
  for (const { name } of [...r.jsModuleRuntime, ...r.jsModuleNative]) {
    assert.ok(modules.get(name).equals(read(name)), name);
  }
  assert.ok(modules.get('mono.wasm').equals(read(r.wasmNative[0].name)));
});

test('changed or missing SDK assets leave no partial output and keep previous output intact', t => {
  const dir = mkdtempSync(join(tmpdir(), 'edgebridge-invalid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = ['dotnet.js', ...['wasmNative', 'jsModuleRuntime', 'jsModuleNative', 'coreAssembly', 'assembly']
    .flatMap(group => r[group].map(item => item.name))];
  for (const name of files) writeFileSync(join(dir, name), read(name));
  const output = join(dir, 'bundle');
  for (const [name, pattern, remove] of [
    ['dotnet.js', /loader changed/],
    [r.jsModuleNative[0].name, /jsModuleNative does not match/],
    [r.jsModuleRuntime[0].name, /jsModuleRuntime does not match/],
    [r.wasmNative[0].name, /wasmNative does not match/],
    [r.assembly.find(a => a.virtualPath === 'MonoLab.wasm').name, /Missing SDK resource MonoLab/, true]
  ]) {
    const path = join(dir, name);
    if (remove) rmSync(path);
    else writeFileSync(path, Buffer.concat([read(name), Buffer.from('!')]));
    rejected(() => pack(dir, sdk, 'integrated', output), pattern);
    writeFileSync(path, read(name));
    assert.deepEqual(readdirSync(dir).sort(), [...files].sort());
  }
  pack(dir, sdk, 'integrated', output);
  const previous = readFileSync(join(output, 'manifest.json'));
  rejected(() => pack(dir, sdk, 'integrated', output), /already exists/);
  assert.ok(previous.equals(readFileSync(join(output, 'manifest.json'))));
});
