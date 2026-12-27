import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import corpus from './corpus.json' with { type: 'json' };
import { collect } from './collect.mjs';

async function runKestrel() {
  const dll = '../Kestrel/bin/Release/net10.0/EdgeBridge.Sample.Kestrel.dll';
  const child = spawn('dotnet', [dll, '--test'], {
    stdio: ['pipe', 'pipe', 'inherit'], timeout: 60000, killSignal: 'SIGKILL'
  });
  const closed = once(child, 'close');
  const output = createInterface({ input: child.stdout });
  const lines = [];
  output.on('line', line => lines.push(line));
  let rows;
  try {
    const [line] = await Promise.race([
      once(output, 'line'),
      closed.then(() => { throw Error('Kestrel failed to start'); })
    ]);
    const match = /^SAMPLE_LISTENING=(http:\/\/127\.0\.0\.1:\d+)$/.exec(line);
    assert.ok(match, 'Expected a loopback Kestrel endpoint: ' + line);
    rows = await collect(corpus, (method, path) => fetch(match[1] + path, {
      method, signal: AbortSignal.timeout(10000), redirect: 'manual'
    }));
  } finally {
    child.stdin.end('\n');
    const [status, signal] = await closed;
    assert.equal(status, 0, 'Kestrel failed to shut down: ' + (signal ?? status));
  }
  return { rows, logs: lines.join('\n') };
}

function runWorker() {
  const proc = spawnSync(process.env.WORKERD ?? 'workerd', ['test', 'parity.capnp'],
    { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
  if (proc.error) throw proc.error;
  const logs = proc.stdout + '\n' + proc.stderr;
  assert.equal(proc.status, 0, logs);
  const rows = [...logs.matchAll(/SAMPLE_RESULT=(.+)/g)].map(match => JSON.parse(match[1]));
  assert.equal(rows.length, corpus.length, logs);
  return { rows, logs };
}

function validate(name, { rows, logs }) {
  assert.equal(rows.length, corpus.length);
  const scopes = rows.map(r => Number(r.scope));
  assert.equal(new Set(scopes).size, corpus.length, name + ' reused a request scope');
  assert.ok(scopes.every(id => Number.isSafeInteger(id) && id > 0));
  const disposals = [...logs.matchAll(/SAMPLE_DISPOSED=(\d+)/g)].map(match => Number(match[1]));
  const numeric = (a, b) => a - b;
  assert.deepEqual(disposals.sort(numeric), [...scopes].sort(numeric), name + ' disposal mismatch: ' + logs);
  console.log(name, 'distinct scopes with one disposal each:', disposals.length);
  return rows.map(({ method, path, status, type, allow, body }, i) => {
    const expected = corpus[i];
    const label = name + ' ' + method + ' ' + path;
    assert.equal(method, expected.method, label);
    assert.equal(path, expected.path, label);
    assert.equal(status, expected.status, label);
    assert.equal(allow, expected.allow ?? null, label);
    if (expected.body === null) {
      assert.equal(body, '', label);
      assert.equal(type, null, label);
      return { status, type, allow, body: null };
    }
    assert.equal(type, 'application/json; charset=utf-8', label);
    const json = JSON.parse(body);
    if (status === 200) {
      assert.equal(json.scope, scopes[i], label + ' middleware and endpoint scope');
      delete json.scope; // Identity is local to each server.
    }
    assert.deepEqual(json, expected.body, label);
    return { status, type, allow, body: json };
  });
}

const kestrel = validate('Kestrel', await runKestrel());
const worker = validate('workerd', runWorker());
assert.deepEqual(worker, kestrel);
for (const { method, path, status } of corpus) console.log('PASS', status, method, path);
console.log('PASS', corpus.length, 'Kestrel/workerd parity cases');

// Emit one machine-readable line only after both hosts and all lifecycle checks pass.
console.log('PARITY_MATRIX=' + JSON.stringify({
  schema: 1,
  environment: 'local',
  cases: corpus.map(({method, path}, index) => ({
    method, path, kestrel: kestrel[index], workerd: worker[index], match: true
  })),
  unsupported: ['request bodies', 'query strings', 'client disconnects', 'streaming']
}));
