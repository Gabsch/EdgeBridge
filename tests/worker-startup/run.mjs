// Run in a freshly packaged samples/Worker directory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temp = mkdtempSync(join(tmpdir(), 'edgebridge-startup-'));

function run(modules, scenario, compat) {
  const flags = ['new_module_registry', 'enable_request_signal'];
  if (compat) flags.push('nodejs_compat');
  const binding = '(name = "SCENARIO", text = "' + scenario + '")';
  const config = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "lab", worker = (compatibilityDate = "2026-01-01", compatibilityFlags = ${JSON.stringify(flags)},
      modules = [(name = "entry.mjs", esModule = embed "entry.mjs"), ${modules.join(',\n        ')}],
      bindings = [${binding}])),
    (name = "runner", worker = (compatibilityDate = "2026-01-01",
      modules = [(name = "runner.mjs", esModule = embed "runner.mjs")],
      bindings = [(name = "LAB", service = "lab"), ${binding}]))
  ]
);
`;
  writeFileSync(join(temp, 'test.capnp'), config);
  // Each scenario gets a fresh process. All its waves share the same isolate.
  const test = spawnSync(process.env.WORKERD ?? 'workerd', ['test', 'test.capnp'], {
    cwd: temp, timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8'
  });
  if (test.error) throw test.error;
  const logs = test.stdout + '\n' + test.stderr;
  assert.equal(test.status, 0, scenario + ' ' + flags + '\n' + logs);
  const reports = [...logs.matchAll(/WORKER_STARTUP=(.+)/g)];
  assert.equal(reports.length, 1, logs);
  const result = JSON.parse(reports[0][1]);
  assert.equal(result.scenario, scenario);
  const releasedHosts = [...logs.matchAll(/^SAMPLE_HOST_DISPOSED=1$/gm)].length;
  assert.equal(releasedHosts, scenario === 'managed' ? 1 : 0, logs);
  const diagnostics = [...logs.matchAll(/^EDGEBRIDGE_STARTUP=(.+)$/gm)].map(m => JSON.parse(m[1]));
  const version = 'SDK 10.0.405 / Mono 10.0.16';
  const first = { version, stage: 'preflight', attempt: 1, retryable: true, timedOut: false };
  const expected = {
    success: [],
    transient: [first],
    persistent: [first, { ...first, attempt: 2, retryable: false }],
    managed: [{ version, stage: 'aspnet', attempt: 1, retryable: false, timedOut: false }]
  };
  assert.deepEqual(diagnostics, expected[scenario], logs);
  const numeric = (a, b) => a - b;
  const scopes = result.scopes.sort(numeric);
  assert.equal(scopes.length, ['success', 'transient'].includes(scenario) ? 9 : 0, logs);
  for (const marker of ['CREATED', 'DISPOSED']) {
    const actual = [...logs.matchAll(new RegExp('SAMPLE_' + marker + '=(\\d+)', 'g'))];
    assert.deepEqual(actual.map(match => Number(match[1])).sort(numeric), scopes, logs);
  }
  console.log('WORKER_STARTUP=' + JSON.stringify({ flags, ...result }));
}

try {
  const files = readdirSync('dist/server').filter(name => /\.m?js$/.test(name) || name === 'mono.wasm');
  assert.ok(files.includes('index.js') && files.includes('mono.wasm'), 'Package the Worker first');
  const modules = files.map(name => {
    assert.match(name, /^[\w.-]+\.(?:m?js|wasm)$/);
    copyFileSync(join('dist/server', name), join(temp, name));
    return `(name = "${name}", ${name.endsWith('.wasm') ? 'wasm' : 'esModule'} = embed "${name}")`;
  });
  for (const name of ['entry.mjs', 'runner.mjs']) {
    assert.ok(!files.includes(name), 'Fixture module collision: ' + name);
    copyFileSync(join(import.meta.dirname, name), join(temp, name));
  }
  for (const scenario of ['success', 'transient', 'persistent', 'managed']) {
    for (const compat of [false, true]) run(modules, scenario, compat);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
