import { existsSync, lstatSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { inspect, requireCheck, version, wakeNames } from './validate.mjs';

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

export function buildBundle(read, sdk, mode, consumer) {
  requireCheck(['sample', 'mono', 'integrated', 'consumer'].includes(mode), 'Unknown bundle mode ' + mode);
  const { main, resources: r, assets, loader } = inspect(read, sdk);
  const app = mode === 'consumer';
  const sample = mode === 'sample';
  const bodyTransport = consumer?.bodyTransport ?? 'base64-v1';
  requireCheck(bodyTransport === 'base64-v1' || (app && bodyTransport === 'binary-v2'),
    'Expected base64-v1 or binary-v2 body transport');
  const expected = app ? consumer?.assembly : sample ? 'EdgeBridge.Sample.Worker' : 'MonoLab';
  requireCheck(main === expected, 'Wrong entry assembly for ' + mode + '. Expected ' + expected + ', got ' + main);
  if (app) requireCheck(consumer.runtime && consumer.provider && consumer.packageVersion,
    'Missing runtime, provider or version. Restore matching EdgeBridge packages.');
  const managed = [...r.coreAssembly, ...r.assembly];
  const aspNet = managed.some(item => item.virtualPath === 'Microsoft.AspNetCore.Hosting.Server.Abstractions.wasm');
  requireCheck(aspNet === (mode !== 'mono'), 'Wrong ASP.NET Core assembly set for ' + mode);
  requireCheck(!managed.some(item => /^Microsoft\.AspNetCore\.Server\.Kestrel\./i.test(item.virtualPath)),
    'Worker retained Kestrel');
  if (app) requireCheck(managed.some(item => item.virtualPath === 'EdgeBridge.AspNetCore.wasm'),
    'Missing EdgeBridge.AspNetCore. Check the launcher package Publish metadata and WorkerHost.Configure registration.');
  const native = r.wasmNative[0].name;
  const encoded = Object.fromEntries(managed.map(({ name }) => [name, assets.get(name).toString('base64')]));
  const modules = new Map();
  function add(name, bytes) {
    requireCheck(!modules.has(name), 'Duplicate Worker module ' + name);
    modules.set(name, bytes);
  }
  const runtime = app ? consumer.runtime : join(root, 'src/EdgeBridge.Runtime.Mono');
  const provider = app ? consumer.provider : join(root, 'src/EdgeBridge.Cloudflare');
  const entry = app ? join(provider, 'index.js') :
    join(root, sample ? 'samples/Worker/worker.mjs' : 'tests/loader-modes/probe.mjs');
  if (app && consumer.httpClient) {
    add('index.js', readFileSync(join(provider, 'http-entry.mjs')));
    add('app.mjs', readFileSync(entry));
    add('outbound.mjs', readFileSync(join(provider, 'outbound.mjs')));
  } else add('index.js', readFileSync(entry));
  add('dotnet.js', adapt(loader));
  for (const { name } of [...r.jsModuleRuntime, ...r.jsModuleNative]) add(name, assets.get(name));
  add('mono.wasm', assets.get(native));
  const wakes = sample || app ? wakeNames(assets.get(r.jsModuleRuntime[0].name).toString()) : null;
  add('assemblies.js', Buffer.from('export const version = ' + JSON.stringify(version) +
    (app ? ';\nexport const mainAssembly = ' + JSON.stringify(main) : '') +
    (bodyTransport === 'binary-v2' ? ';\nexport const bodyTransport = "binary-v2"' : '') +
    (wakes ? ';\nexport const wakeCallbacks = ' + JSON.stringify(wakes) : '') +
    ';\nexport const nativeName = ' + JSON.stringify(native) +
    ';\nexport default ' + JSON.stringify(encoded) + ';\n'));
  for (const name of ['load.mjs', 'precompiled.mjs', ...(sample || app ? ['dispatch.mjs', 'startup.mjs', 'mono-wakes.mjs'] : [])]) {
    add(name, readFileSync(join(runtime, name)));
  }
  if (sample || app) {
    for (const name of ['http.mjs', 'worker-host.mjs']) add(name, readFileSync(join(provider, name)));
  }

  const files = [...modules].map(([name, data]) => ({
    name, bytes: data.length, gzip: gzipSync(data).length, sha256: sha256(data)
  }));
  const manifest = {
    version, mode, main, native,
    ...(bodyTransport === 'binary-v2' ? {bodyTransport} : {}),
    ...(app ? { packageVersion: consumer.packageVersion, entry: 'index.js',
      compatibilityDate: '2026-01-01', compatibilityFlags: ['new_module_registry', 'enable_request_signal'] } : {}),
    assemblies: Object.keys(encoded),
    loader: { originalSha256: sha256(loader), prefixBytes: prefix.length, importsAdded: 1, replacements: 0 },
    raw: files.reduce((total, f) => total + f.bytes, 0),
    gzipSum: files.reduce((total, f) => total + f.gzip, 0), files
  };
  return { manifest, modules };
}

// The CLI may replace its own unmodified consumer bundle. Keep the fixture
// modes create-only and refuse to remove user additions or modified modules.
function checkPrevious(dir, main) {
  const clean = ok => requireCheck(ok,
    'Output is not an unmodified EdgeBridge bundle for this assembly. Set EdgeBridgeOutput to a fresh directory.');
  const directory = path => clean(lstatSync(path).isDirectory());
  const file = path => {
    clean(lstatSync(path).isFile());
    return readFileSync(path);
  };
  directory(dir);
  const top = readdirSync(dir).sort();
  clean(top.length === 2 && top[0] === 'manifest.json' && top[1] === 'server');
  const previous = JSON.parse(file(join(dir, 'manifest.json')));
  clean(previous.mode === 'consumer' && previous.main === main &&
    previous.packageVersion && Array.isArray(previous.files) && previous.files.length > 0);
  const server = join(dir, 'server');
  directory(server);
  const entries = new Map(previous.files.map(f => [f.name, f.sha256]));
  const names = readdirSync(server);
  clean(names.length === entries.size && entries.has('index.js') && entries.has('mono.wasm'));
  for (const name of names) clean(sha256(file(join(server, name))) === entries.get(name));
}

export function pack(framework, sdk, mode, destination, consumer) {
  const { modules, manifest } = buildBundle(name => readFileSync(join(framework, name)), sdk, mode, consumer);
  const output = resolve(destination);
  const replace = existsSync(output);
  if (replace) {
    requireCheck(mode === 'consumer', 'Bundle destination already exists. Choose a fresh directory.');
    checkPrevious(output, manifest.main);
  }
  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const stage = mkdtempSync(join(parent, '.' + basename(output) + '-'));
  const next = join(stage, 'next'), previous = join(stage, 'previous');
  let saved = false;
  try {
    mkdirSync(join(next, 'server'), {recursive:true});
    for (const [name, data] of modules) writeFileSync(join(next, 'server', name), data);
    writeFileSync(join(next, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    if (replace) {
      renameSync(output, previous);
      saved = true;
    }
    try {
      if (saved) checkPrevious(previous, manifest.main);
      renameSync(next, output);
    } catch (error) {
      if (saved) renameSync(previous, output);
      throw error;
    }
    saved = false;
    return manifest;
  } finally {
    // Preserve the backup if a concurrent publish prevented rollback.
    if (!saved || !existsSync(previous)) rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [framework, sdk, mode, output, assembly, runtime, provider, packageVersion, httpClient, bodyTransport] = process.argv.slice(2);
  if (!output) throw Error('Usage: node pack.mjs <_framework> <sdk> <mode> <directory> [assembly runtime provider version]');
  const manifest = pack(framework, sdk, mode, output, {assembly, runtime, provider, packageVersion, bodyTransport, httpClient: httpClient?.toLowerCase() === 'true'});
  console.log('Verified ' + version + ', packaged ' + manifest.main + ' (' + mode + '), ' +
    manifest.files.length + ' modules, one local import and zero replacements.');
}
