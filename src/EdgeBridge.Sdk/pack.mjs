import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { inspect, requireCheck, version } from './validate.mjs';

const root = resolve(import.meta.dirname, '../..');
const prefix = Buffer.from("import { WebAssembly } from './precompiled.mjs';\n");
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// The generated loader is opaque except for its delimited boot manifest.
// Add one lexical import. Keep every byte of the SDK-supplied implementation.
function adapt(loader) {
  requireCheck(!loader.includes(prefix), 'Loader already has a precompiled module import');
  const output = Buffer.concat([prefix, loader]);
  requireCheck(output.lastIndexOf(prefix) === 0 && output.subarray(prefix.length).equals(loader),
    'Expected one precompiled module import and an intact loader');
  return output;
}

export function buildBundle(read, sdk, mode) {
  requireCheck(['sample', 'mono', 'integrated'].includes(mode), 'Unknown bundle mode ' + mode);
  const { main, resources: r, assets, loader } = inspect(read, sdk);
  const sample = mode === 'sample';
  requireCheck(main === (sample ? 'EdgeBridge.Sample.Worker' : 'MonoLab'), 'Wrong entry assembly for ' + mode);
  const managed = [...r.coreAssembly, ...r.assembly];
  const aspNet = managed.some(item => item.virtualPath === 'Microsoft.AspNetCore.Hosting.Server.Abstractions.wasm');
  requireCheck(aspNet === (mode !== 'mono'), 'Wrong ASP.NET Core assembly set for ' + mode);
  requireCheck(!managed.some(item => /kestrel/i.test(item.virtualPath)), 'Worker retained Kestrel');
  const native = r.wasmNative[0].name;
  const encoded = Object.fromEntries(managed.map(({ name }) => [name, assets.get(name).toString('base64')]));
  const modules = new Map();
  function add(name, bytes) {
    requireCheck(!modules.has(name), 'Duplicate Worker module ' + name);
    modules.set(name, bytes);
  }
  const source = path => readFileSync(join(root, path));
  add('index.js', source(sample ? 'samples/Worker/worker.mjs' : 'tests/loader-modes/probe.mjs'));
  add('dotnet.js', adapt(loader));
  for (const { name } of [...r.jsModuleRuntime, ...r.jsModuleNative]) add(name, assets.get(name));
  add('mono.wasm', assets.get(native));
  add('assemblies.js', Buffer.from('export const version = ' + JSON.stringify(version) +
    ';\nexport const nativeName = ' + JSON.stringify(native) +
    ';\nexport default ' + JSON.stringify(encoded) + ';\n'));
  for (const name of ['load.mjs', 'precompiled.mjs', ...(sample ? ['dispatch.mjs', 'startup.mjs'] : [])]) {
    add(name, source('src/EdgeBridge.Runtime.Mono/' + name));
  }
  if (sample) {
    for (const name of ['http.mjs', 'worker-host.mjs']) add(name, source('src/EdgeBridge.Cloudflare/' + name));
  }

  const files = [...modules].map(([name, data]) => ({
    name, bytes: data.length, gzip: gzipSync(data).length, sha256: sha256(data)
  }));
  const manifest = {
    version, mode, main, native, assemblies: Object.keys(encoded),
    loader: { originalSha256: sha256(loader), prefixBytes: prefix.length, importsAdded: 1, replacements: 0 },
    raw: files.reduce((total, f) => total + f.bytes, 0),
    gzipSum: files.reduce((total, f) => total + f.gzip, 0), files
  };
  return { manifest, modules };
}

// Use a fresh destination. Never erase a known-good bundle on a failed build.
export function pack(framework, sdk, mode, destination) {
  const { modules, manifest } = buildBundle(name => readFileSync(join(framework, name)), sdk, mode);
  const output = resolve(destination);
  requireCheck(!existsSync(output), 'Bundle destination already exists. Choose a fresh directory.');
  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, '.' + basename(output) + '-'));
  try {
    mkdirSync(join(stage, 'server'));
    for (const [name, data] of modules) writeFileSync(join(stage, 'server', name), data);
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    renameSync(stage, output);
    return manifest;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [framework, sdk, mode, output] = process.argv.slice(2);
  if (!output) throw Error('Usage: node pack.mjs <_framework> <sdk> <sample|mono|integrated> <fresh-directory>');
  const manifest = pack(framework, sdk, mode, output);
  console.log('Verified ' + version + ', packaged ' + manifest.main + ' (' + mode + '), ' +
    manifest.files.length + ' modules, one local import and zero replacements.');
}
