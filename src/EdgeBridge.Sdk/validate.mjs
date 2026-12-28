// Validation runs against raw Microsoft SDK output before creating any bundle files.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const version = 'SDK 10.0.405 / Mono 10.0.16';
const pins = {
  loader: '8149fd3866d899fb773a93db7fc3b1c7118f6124e288d91891d37436434bf0b7',
  wasmNative: '27d20b204f83228937660f3c9339246dccd5fedcd2ccdc807bba00ccd985bc18',
  jsModuleRuntime: '095f75b34aab81e457e98409b5931cdd302395950760916f5cf126bf69c88231',
  jsModuleNative: '49d0e5bc4bbc7348871b198babcec5ef6f7f6ff655e0c5ec46260f101787ba02'
};
const hash = (bytes, format = 'hex') => createHash('sha256').update(bytes).digest(format);

export function requireCheck(ok, message) {
  if (!ok) throw new Error('EdgeBridge requires ' + version + '. ' + message);
}

// Inspect the already hash-checked runtime once during packaging. The
// background function's local name is minified. Never guess its name at
// runtime or route every zero-delay operation to the managed scheduler.
export function wakeNames(source) {
  const uses = [...source.matchAll(/[.]safeSetTimeout[(]([\w$]+),([\w$]+)[)]/g)];
  const timer = uses.find(m => m[1] === 'mono_wasm_schedule_timer_tick')?.[1];
  const background = uses.find(m => m[2] === '0')?.[1];
  const calls = (name, method) => {
    const start = source.indexOf('function ' + name + '(){');
    return start >= 0 && source.slice(start, source.indexOf('}', start)).includes('.' + method + '()');
  };
  requireCheck(uses.length === 2 && timer && background && timer !== background &&
    calls(timer, 'mono_wasm_execute_timer') && calls(background, 'mono_background_exec'),
    'Unexpected managed timer or background callback. Review the pinned scheduler.');
  return { timer, background };
}

export function inspect(read, sdk) {
  requireCheck(sdk === '10.0.405', 'Unexpected dotnet version ' + sdk);
  function checkedRead(name) {
    requireCheck(typeof name === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(name),
      'Invalid resource file name');
    try { return read(name); }
    catch (cause) { throw new Error('Missing SDK resource ' + name + ' for ' + version, {cause}); }
  }
  const bytes = Buffer.from(checkedRead('dotnet.js'));
  const loader = bytes.toString();
  requireCheck(Buffer.from(loader).equals(bytes), 'Generated JavaScript loader is not valid UTF-8');
  const start = '/*json-start*/', end = '/*json-end*/';
  for (const token of [start, end]) {
    requireCheck(loader.split(token).length === 2, 'Expected one loader marker ' + token);
  }
  const begin = loader.indexOf(start), finish = loader.indexOf(end);
  requireCheck(begin < finish, 'Unexpected boot config order');
  requireCheck(hash(loader.slice(0, begin) + loader.slice(finish + end.length)) === pins.loader,
    'Generated JavaScript loader changed. Review the adapter before updating its pins.');
  let config;
  try { config = JSON.parse(loader.slice(begin + start.length, finish)); }
  catch (cause) { throw new Error('Invalid boot configuration for ' + version, {cause}); }
  const supported = ['mainAssemblyName', 'resources', 'debugLevel', 'linkerEnabled',
    'globalizationMode', 'runtimeOptions', 'runtimeConfig'];
  requireCheck(config && Object.keys(config).every(key => supported.includes(key)),
    'Unsupported boot configuration fields');
  requireCheck(config.globalizationMode === 'invariant' && config.linkerEnabled === true &&
    config.debugLevel === 0, 'Expected a trimmed, invariant Release build');
  const runtimeOptions = ['--no-jiterpreter-traces-enabled', '--no-jiterpreter-interp-entry-enabled',
    '--no-jiterpreter-jit-call-enabled'];
  requireCheck(JSON.stringify(config.runtimeOptions) === JSON.stringify(runtimeOptions),
    'Unexpected runtime options. Publish with BlazorWebAssemblyJiterpreter disabled.');
  const r = config.resources;
  const assets = new Map(), virtualPaths = new Set();
  const groups = ['wasmNative', 'jsModuleRuntime', 'jsModuleNative', 'coreAssembly', 'assembly'];
  requireCheck(r && Object.keys(r).every(key => key === 'hash' || groups.includes(key)),
    'Missing or unsupported resource groups');
  for (const group of groups) {
    const list = r[group];
    requireCheck(Array.isArray(list) && list.length > 0, 'Missing ' + group);
    if (pins[group]) requireCheck(list.length === 1, 'Expected exactly one ' + group);
    for (const item of list) {
      // Alternative sources (such as resolvedUrl or moduleExports) would
      // let the runtime consume a different asset from the one checked here.
      const fields = group.startsWith('jsModule') ? ['name'] :
        group === 'wasmNative' ? ['name', 'hash', 'cache'] : ['name', 'hash', 'cache', 'virtualPath'];
      requireCheck(item && Object.keys(item).every(key => fields.includes(key)),
        'Unsupported ' + group + ' asset fields');
      const name = item.name;
      requireCheck(!assets.has(name), 'Duplicate resource ' + name);
      const data = checkedRead(name);
      if (pins[group]) {
        requireCheck(hash(data) === pins[group], group + ' does not match the pinned runtime');
        if (group === 'wasmNative') {
          requireCheck(/^dotnet[.]native[.][a-z0-9]+[.]wasm$/.test(name) &&
            'sha256-' + hash(data, 'base64') === item.hash, 'Invalid native WebAssembly metadata');
        } else {
          const kind = group === 'jsModuleRuntime' ? 'runtime' : 'native';
          requireCheck(name.startsWith('dotnet.' + kind + '.') && name.endsWith('.js'),
            'Unexpected ' + group + ' filename');
        }
      } else {
        const path = item.virtualPath;
        requireCheck(typeof path === 'string' && path.endsWith('.wasm') &&
          name.replace(/[.][a-z0-9]+[.]wasm$/, '.wasm') === path, 'Invalid WebCIL virtual path for ' + name);
        requireCheck(!virtualPaths.has(path), 'Duplicate WebCIL virtual path ' + path);
        virtualPaths.add(path);
        requireCheck('sha256-' + hash(data, 'base64') === item.hash, 'WebCIL digest mismatch for ' + name);
      }
      assets.set(name, data);
    }
  }
  for (const core of ['System.Private.CoreLib.wasm', 'System.Runtime.InteropServices.JavaScript.wasm']) {
    requireCheck(r.coreAssembly.some(item => item.virtualPath === core), 'Missing core assembly ' + core);
  }
  requireCheck(typeof config.mainAssemblyName === 'string' && r.assembly.some(
    item => item.virtualPath === config.mainAssemblyName + '.wasm'), 'Entry assembly missing from boot configuration');
  // Return the checked bytes. Packaging must never re-read a changed resource.
  return { main: config.mainAssemblyName, resources: r, assets, loader: bytes };
}

export function validate(read, sdk) {
  return inspect(read, sdk).main;
}

if (import.meta.main) {
  const [dir, sdk] = process.argv.slice(2);
  if (!dir || !sdk) throw Error('Usage: node validate.mjs <published _framework directory> <SDK version>');
  const app = validate(name => readFileSync(join(dir, name)), sdk);
  console.log('Verified loader, runtime and managed assets for ' + app + ' (' + version + ').');
}
