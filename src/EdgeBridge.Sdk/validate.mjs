// Validation runs against raw Microsoft SDK output before the lab packer rewrites it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const version = 'SDK 10.0.405 / Mono 10.0.16';
const pins = {
  loader: '8149fd3866d899fb773a93db7fc3b1c7118f6124e288d91891d37436434bf0b7',
  wasmNative: '27d20b204f83228937660f3c9339246dccd5fedcd2ccdc807bba00ccd985bc18',
  jsModuleRuntime: '095f75b34aab81e457e98409b5931cdd302395950760916f5cf126bf69c88231',
  jsModuleNative: '49d0e5bc4bbc7348871b198babcec5ef6f7f6ff655e0c5ec46260f101787ba02'
};
const hash = (bytes, format = 'hex') => createHash('sha256').update(bytes).digest(format);

function requireCheck(ok, message) {
  if (!ok) throw new Error('EdgeBridge requires ' + version + '. ' + message);
}

export function validate(read, sdk) {
  requireCheck(sdk === '10.0.405', 'Unexpected dotnet version ' + sdk);
  function checkedRead(name) {
    requireCheck(typeof name === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name),
      'Invalid resource file name');
    try { return read(name); }
    catch (cause) { throw new Error('Missing SDK resource ' + name + ' for ' + version, {cause}); }
  }
  const loader = checkedRead('dotnet.js').toString();
  const start = '/*json-start*/', end = '/*json-end*/';
  for (const token of [start, end, 'const t=await e.pendingDownloadInternal.response,o=t.headers',
    'import(/*! webpackIgnore: true */e.resolvedUrl)', 'import(/*! webpackIgnore: true */t.resolvedUrl)']) {
    requireCheck(loader.split(token).length === 2, 'Expected one loader marker ' + token);
  }
  const begin = loader.indexOf(start), finish = loader.indexOf(end);
  requireCheck(begin < finish, 'Unexpected boot config order');
  requireCheck(hash(loader.slice(0, begin) + loader.slice(finish + end.length)) === pins.loader,
    'Generated JavaScript loader changed. Review the adapter before updating its pins.');
  let config;
  try { config = JSON.parse(loader.slice(begin + start.length, finish)); }
  catch (cause) { throw new Error('Invalid boot configuration for ' + version, {cause}); }
  const r = config?.resources;
  const seen = new Set();
  for (const group of ['wasmNative', 'jsModuleRuntime', 'jsModuleNative', 'coreAssembly', 'assembly']) {
    const list = r?.[group];
    requireCheck(Array.isArray(list) && list.length > 0, 'Missing ' + group);
    if (pins[group]) requireCheck(list.length === 1, 'Expected exactly one ' + group);
    for (const item of list) {
      const name = item?.name;
      requireCheck(!seen.has(name), 'Duplicate resource ' + name);
      seen.add(name);
      const data = checkedRead(name);
      if (pins[group]) requireCheck(hash(data) === pins[group], group + ' does not match the pinned runtime');
      else requireCheck(name.endsWith('.wasm') && 'sha256-' + hash(data, 'base64') === item.hash,
        'WebCIL digest mismatch for ' + name);
    }
  }
  requireCheck(typeof config.mainAssemblyName === 'string' && r.assembly.some(
    item => item.name.startsWith(config.mainAssemblyName + '.')), 'Entry assembly missing from boot configuration');
  return config.mainAssemblyName;
}

if (import.meta.main) {
  const [dir, sdk] = process.argv.slice(2);
  if (!dir || !sdk) throw Error('Usage: node validate.mjs <published _framework directory> <SDK version>');
  const app = validate(name => readFileSync(join(dir, name)), sdk);
  console.log('Verified loader, runtime and managed assets for ' + app + ' (' + version + ').');
}
