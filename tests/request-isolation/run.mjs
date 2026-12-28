// Run from the published samples/Worker directory, after compatibility/setup.mjs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const temp = mkdtempSync(join(tmpdir(), 'edgebridge-overlap-'));
const workerd = process.env.WORKERD ?? 'workerd';
const now = () => performance.now();

function run(compat, scheduling, modules) {
  const name = (compat ? 'nodejs_compat' : 'default') + '/' + scheduling;
  const flags = compat ? '["new_module_registry","enable_request_signal","nodejs_compat"]' : '["new_module_registry","enable_request_signal"]';
  const direct = scheduling === 'burst';
  const entries = direct ? modules : ['(name = "entry.mjs", esModule = embed "entry.mjs")', ...modules];
  const selection = direct ? '' : ', (name = "SCHEDULER", text = "' + scheduling + '")';
  const config = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
   (name = "lab", worker = (compatibilityDate = "2026-01-01", compatibilityFlags = ${flags},
     modules = [${entries.join(',\n         ')}],
     bindings = [(name = "ORIGIN", service = "origin")${selection}])),
   (name = "origin", worker = (compatibilityDate = "2026-01-01",
     modules = [(name = "origin.mjs", esModule = embed "origin.mjs")])),
   (name = "runner", worker = (compatibilityDate = "2026-01-01",
     modules = [(name = "runner.mjs", esModule = embed "${direct ? 'burst' : 'runner'}.mjs")],
     bindings = [(name = "LAB", service = "lab"), (name = "ORIGIN", service = "origin"),
                 (name = "SCHEDULER", text = "${scheduling}")]))
  ]
);
`;
  writeFileSync(join(temp, 'test.capnp'), config);
  const started = now();
  const test = spawnSync(workerd, ['test', 'test.capnp'], {
    cwd: temp, timeout: 30000, killSignal: 'SIGKILL', encoding: 'utf8'
  });
  const elapsedMs = Math.round(now() - started);
  if (test.error) throw test.error;
  const logs = test.stdout + '\n' + test.stderr;
  const reports = [...logs.matchAll(/ISOLATION=(.+)/g)];
  assert.equal(test.status, 0, name + '\n' + logs);
  assert.equal(reports.length, 1, logs);
  const result = JSON.parse(reports[0][1]);
  const ids = label => [...logs.matchAll(new RegExp('SAMPLE_' + label + '=(\\d+)', 'g'))]
    .map(match => Number(match[1])).sort((a,b) => a - b);
  const created = ids('CREATED');
  const disposed = ids('DISPOSED');
  assert.equal(new Set(created).size, created.length, logs);
  assert.equal(new Set(disposed).size, disposed.length, logs);
  assert.ok(disposed.every(id => created.includes(id)), logs);
  assert.ok(result.scopes.every(id => disposed.includes(id)), logs);
  if (result.outcome === 'pass') {
    assert.equal(created.length, result.count, logs);
    assert.deepEqual(disposed, created, logs);
  } else {
    assert.equal(scheduling, 'public', logs);
    assert.equal(result.outcome, 'timeout', logs);
    assert.equal(result.timeouts, 1, logs);
    assert.equal(created.length, result.count, logs);
    assert.deepEqual(disposed, created.slice(0, -1), logs);
  }
  console.log('REQUEST_ISOLATION=' + JSON.stringify({
    name, elapsedMs, created: created.length, disposed: disposed.length, ...result
  }));
}

try {
  const files = readdirSync('dist/server').filter(name => name !== 'page.js');
  assert.ok(files.includes('index.js') && files.includes('mono.wasm'), 'Build the sample first');
  // workerd treats module zero as the main entry. Force index.js to the front.
  const modules = ['index.js', ...files.filter(f => f !== 'index.js')].map(name => {
    assert.match(name, /^[\w.-]+\.(?:m?js|wasm)$/);
    copyFileSync(join('dist/server', name), join(temp, name));
    return `(name = "${name}", ${name.endsWith('.wasm') ? 'wasm' : 'esModule'} = embed "${name}")`;
  });
  for (const name of ['entry.mjs', 'origin.mjs', 'runner.mjs', 'burst.mjs']) {
    assert.ok(!files.includes(name), 'Unexpected collision with fixture ' + name);
    copyFileSync(join(import.meta.dirname, name), join(temp, name));
  }
  for (const scheduling of ['burst', 'owner', 'mono', 'public']) {
    for (const compat of [false, true]) run(compat, scheduling, modules);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
