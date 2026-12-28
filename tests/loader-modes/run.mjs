import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [output, mode] = process.argv.slice(2);
if (!output || !['mono', 'integrated'].includes(mode)) {
  throw Error('Usage: node run.mjs <SDK output directory> <mono|integrated>');
}
const server = join(output, 'server');
assert.deepEqual(readFileSync(join(server, 'index.js')), readFileSync(join(import.meta.dirname, 'probe.mjs')),
  'The SDK must preserve the test entry point');
const dir = mkdtempSync(join(tmpdir(), 'edgebridge-loader-'));
try {
  // workerd treats module zero as the main entry. Use only SDK output.
  const names = ['index.js', ...readdirSync(server).filter(name => name !== 'index.js')];
  const modules = names.map(name => {
    assert.match(name, /^[\w.-]+\.(?:m?js|wasm)$/);
    copyFileSync(join(server, name), join(dir, name));
    const type = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return `(name = "${name}", ${type} = embed "${name}")`;
  });
  for (const decoder of ['native', 'fallback']) for (const node of [false, true]) {
    const flags = ['new_module_registry'];
    if (node) flags.push('nodejs_compat');
    writeFileSync(join(dir, 'test.capnp'), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "probe", worker = (compatibilityDate = "2026-01-01",
    compatibilityFlags = ${JSON.stringify(flags)},
    modules = [${modules.join(',\n      ')}],
    bindings = [(name = "MODE", text = "${mode}"), (name = "DECODER", text = "${decoder}")] ))]
);
`);
    const result = spawnSync(process.env.WORKERD ?? 'workerd', ['test', 'test.capnp'], {
      cwd: dir, timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8'
    });
    if (result.error) throw result.error;
    const logs = result.stdout + '\n' + result.stderr;
    assert.equal(result.status, 0, logs);
    assert.deepEqual(logs.match(/^SDK_LOADER_PASS=.+$/gm), ['SDK_LOADER_PASS=' + mode], logs);
    console.log('PASS SDK loader (' + mode + ', ' + decoder + ', ' + flags.join(', ') + ')');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
