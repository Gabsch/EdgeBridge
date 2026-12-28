import {createHash} from 'node:crypto';
import {lstatSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {inspect, version} from '../../src/EdgeBridge.Sdk/validate.mjs';
import {parseProfile} from '../../src/EdgeBridge.Sdk/capabilities.mjs';

export const MiB = 1024 * 1024;
const hash = data => createHash('sha256').update(data).digest('hex');
export function check(value) {
  if (!value) throw Error('Unsupported or invalid artifact.');
}

function read(path, max) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size <= max);
  const bytes = readFileSync(path);
  check(bytes.length === stat.size);
  return bytes;
}

export const readText = (path, max) => new TextDecoder('utf-8', {fatal:true}).decode(read(path, max));

function fingerprint(images) {
  return hash(images.map(hash).sort().join('\n'));
}

export function assemblies(paths) {
  check(paths.length > 0 && paths.length <= 64 && paths.every(p => /\.dll$/i.test(p)));
  let remaining = 64 * MiB;
  const images = paths.map(p => {
    const bytes = read(p, remaining);
    check(bytes.subarray(0, 2).toString() === 'MZ');
    remaining -= bytes.length;
    return bytes;
  });
  check(new Set(images.map(hash)).size === images.length);
  return {images, artifact:{kind:'dll', sha256:fingerprint(images), runtime:null,
    reflectionDefault:null, httpTransport:null}};
}

// Only accept the SDK's data literal. Never import, eval or execute an application's JS.
function assemblyMap(bytes) {
  const text = bytes.toString('utf8');
  const marker = '\nexport default ';
  const parts = text.split(marker);
  check(parts.length === 2 && parts[1].endsWith(';\n'));
  const json = parts[1].slice(0, -2);
  const entries = JSON.parse(json);
  check(entries && !Array.isArray(entries) && JSON.stringify(entries) === json);
  return entries;
}

export function bundle(path, include) {
  const manifestBytes = read(join(path, 'manifest.json'), MiB);
  const m = parseProfile(new TextDecoder('utf-8', {fatal:true}).decode(manifestBytes));
  check(m.mode === 'consumer' && m.version === version && m.entry === 'index.js' &&
    Array.isArray(m.files) && m.files.length > 0 && m.files.length <= 128);
  const server = join(path, 'server');
  check(lstatSync(server).isDirectory());
  const modules = new Map();
  let total = 0;
  for (const f of m.files) {
    check(typeof f.name === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.(m?js|wasm)$/.test(f.name) &&
      !modules.has(f.name));
    const data = read(join(server, f.name), 64 * MiB - total);
    check(data.length === f.bytes && hash(data) === f.sha256);
    modules.set(f.name, data);
    total += data.length;
  }
  check(total === m.raw && modules.has(m.entry));
  const map = assemblyMap(modules.get('assemblies.js'));
  check(JSON.stringify(Object.keys(map)) === JSON.stringify(m.assemblies));
  const prefix = Buffer.from("import { WebAssembly } from './precompiled.mjs';\n");
  const loader = modules.get('dotnet.js');
  check(loader.subarray(0, prefix.length).equals(prefix));
  const original = loader.subarray(prefix.length);
  check(hash(original) === m.loader.originalSha256);
  const checked = inspect(name => {
    if (name === 'dotnet.js') return original;
    if (name === m.native) return modules.get('mono.wasm');
    if (!Object.hasOwn(map, name)) return modules.get(name);
    const bytes = Buffer.from(map[name], 'base64');
    check(bytes.toString('base64') === map[name]);
    return bytes;
  }, '10.0.405');
  const group = [...checked.resources.coreAssembly, ...checked.resources.assembly];
  check(checked.main === m.main && group.length === m.assemblies.length &&
    group.every((item,i) => item.name === m.assemblies[i]));
  const boot = JSON.parse(original.toString().split('/*json-start*/')[1].split('/*json-end*/')[0]);
  const reflection = boot.runtimeConfig?.runtimeOptions?.configProperties?.['System.Text.Json.JsonSerializer.IsReflectionEnabledByDefault'];
  const names = new Set(include);
  const images = [];
  for (const item of group) {
    const simple = item.virtualPath.slice(0, -5);
    const explicit = names.delete(simple);
    if (explicit || simple === m.main || !/^(?:System(?:\.|$)|Microsoft\.|netstandard$|EdgeBridge\.AspNetCore$)/.test(simple))
      images.push(checked.assets.get(item.name));
  }
  check(!names.size && images.length > 0 && images.length <= 128);
  return {images, artifact:{kind:'worker', sha256:hash(manifestBytes), runtime:version, trimmed:true,
    files:modules.size, availableImages:group.length, reflectionDefault:typeof reflection === 'boolean' ? reflection : null,
    httpTransport:modules.has('outbound.mjs') && modules.has('app.mjs')}};
}
