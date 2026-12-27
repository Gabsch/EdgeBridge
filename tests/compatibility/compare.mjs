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
    rows = await collect(corpus, (path, init) => fetch(match[1] + path, {
      ...init, signal: AbortSignal.timeout(10000), redirect: 'manual'
    }));
  } finally {
    child.stdin.end('\n');
    const [status, signal] = await closed;
    assert.equal(status, 0, 'Kestrel failed to shut down: ' + (signal ?? status));
  }
  return { rows, logs: lines.join('\n') };
}

function runWorker(config) {
  const proc = spawnSync(process.env.WORKERD ?? 'workerd', ['test', config],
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
  const invocations = corpus.flatMap((c,i) =>
    c.path === '/api/orders' && [201,409,502].includes(c.status) ? [scopes[i]] : []);
  const reads = invocations.filter(scope => {
    const row = corpus[scopes.indexOf(scope)];
    return JSON.parse(row.request).product !== 'Unavailable';
  });
  const inventory = tag => [...logs.matchAll(new RegExp('SAMPLE_INVENTORY_' + tag + '=(\\d+)', 'g'))]
    .map(match => Number(match[1]));
  assert.deepEqual(inventory('OPEN'), invocations, name + ' inventory requests');
  assert.deepEqual(inventory('READ'), reads, name + ' inventory reads');
  assert.deepEqual(inventory('CANCELED'), []);
  const ids = new Set();
  return rows.map(({ method, path, status, type, allow, cookies, headLength, location, body }, i) => {
    const expected = corpus[i];
    const label = name + ' ' + method + ' ' + path;
    assert.equal(method, expected.method, label);
    assert.equal(path, expected.path, label);
    assert.equal(status, expected.status, label);
    assert.equal(allow, expected.allow ?? null, label);
    assert.deepEqual(cookies, expected.cookies ?? [], label);
    assert.equal(headLength, expected.headLength ?? null, label);
    if (status !== 201) assert.equal(location, null, label);
    if (Array.isArray(expected.body)) {
      assert.equal(type, 'application/octet-stream', label);
      assert.deepEqual(body, expected.body, label);
      return { status, type, headLength, body };
    }
    if (expected.body === null) {
      assert.equal(body, '', label);
      assert.equal(type, null, label);
      return { status, type, allow, body: null };
    }
    assert.equal(type, 'application/json; charset=utf-8', label);
    const json = JSON.parse(body);
    if (status === 201) {
      // The service issues a different receipt for each request. Compare the
      // identifier to Location before normalizing it across independent hosts.
      assert.match(json.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, label);
      assert.ok(!ids.has(json.id), label + ' reused an order ID');
      ids.add(json.id);
      assert.equal(location, '/api/orders/' + json.id, label);
      location = '/api/orders/{id}';
      delete json.id;
    }
    if (status === 200 && (path.startsWith('/api/reverse/') || path.startsWith('/api/io/'))) {
      assert.equal(json.scope, scopes[i], label + ' middleware and endpoint scope');
      delete json.scope; // Identity is local to each server.
    }
    assert.deepEqual(json, expected.body, label);
    return { status, type, allow, location, cookies, body: json };
  });
}

const kestrel = validate('Kestrel', await runKestrel());
const worker = validate('workerd', runWorker('parity.capnp'));
const nodeCompat = validate('workerd/nodejs_compat', runWorker('parity-node.capnp'));
assert.deepEqual(worker, kestrel);
assert.deepEqual(nodeCompat, kestrel);
for (const { method, path, status } of corpus) console.log('PASS', status, method, path);
console.log('PASS', corpus.length, 'Kestrel/workerd parity cases');

// Emit one machine-readable line only after both hosts and all lifecycle checks pass.
console.log('PARITY_MATRIX=' + JSON.stringify({
  schema: 2,
  environment: 'local',
  cases: corpus.map(({method, path}, index) => ({
    method, path, kestrel: kestrel[index], workerd: worker[index], nodeCompat: nodeCompat[index], match: true
  })),
  unsupported: ['streaming responses', 'upgrades', 'trailers']
}));
