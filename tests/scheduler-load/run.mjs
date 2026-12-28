// Run from the published samples/Worker directory. Both variants use the
// same DLLs, external loopback inventory service and observed owner driver.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const config = 'scheduler-load-' + process.pid + '.capnp';
const {files} = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
const entry = readFileSync(new URL('./entry.mjs', import.meta.url), 'utf8');
const frequency = Number(execFileSync('getconf', ['CLK_TCK']));
const lanes = 8, iterations = 16;
const rounds = Number(process.argv[2] ?? 1);
assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 30);

function launch(flags, guarded, port) {
  const modules = files.map(({name}) => {
    const kind = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return `(name="${name}",${kind}=embed "dist/server/${name}")`;
  });
  assert.ok(files.some(f => f.name === 'dispatch.mjs'));
  writeFileSync(config, `using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[
      (name="sample", worker=(compatibilityDate="2026-01-01", compatibilityFlags=${JSON.stringify(flags)},
       modules=[(name="observe.mjs",esModule=${JSON.stringify(entry)}),
         (name="policy.json",json="${guarded}"),${modules.join(',')}],
       bindings=[(name="ORIGIN",service="origin")])),
      (name="origin",external=(address="${host}:${port}",http=()))
    ],sockets=[(name="http",address="${host}:0",http=(),service="sample")]);`);
  return spawn(process.env.WORKERD ?? 'workerd', ['serve','--control-fd=3',config],
    {stdio:['ignore','pipe','pipe','pipe'], timeout:45000, killSignal:'SIGKILL'});
}

function distribution(values) {
  const ordered = [...values].sort((a,b) => a - b);
  return [0.5, 0.95, 0.99, 1].map(q => +ordered[Math.ceil(q * ordered.length) - 1].toFixed(3));
}

// Linux process CPU includes every workerd thread. Exclude the Node client and origin.
function cpu(pid) {
  const fields = readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ')[1].split(' ');
  return (Number(fields[11]) + Number(fields[12])) * 1e6 / frequency;
}

async function trial(node, guarded, round) {
  const flags = ['new_module_registry', 'enable_request_signal'];
  if (node) flags.push('nodejs_compat');
  const log = [], expected = new Set(), called = new Set(), scopes = new Set();
  const ids = tag => log.flatMap(line => [...line.matchAll(new RegExp('SAMPLE_' + tag + '=(\\d+)', 'g'))].map(m => +m[1]));
  const held = new Map(), interrupted = new Set();
  let child, closed, base, reset, peak = 0, pending = 0;
  const origin = createServer((req, res) => {
    const name = Buffer.from(req.url.slice('/io/Stock'.length), 'hex').toString();
    if (!expected.has(name) || called.has(name) || req.method !== 'GET') return res.writeHead(500).end();
    called.add(name);
    if (name === 'Fault') return res.writeHead(503).end();
    res.writeHead(200, {'Content-Length':'2'}).write('1');
    if (['Reset','Sibling','Timeout'].includes(name)) {
      held.set(name, res);
      res.once('close', () => { if (!res.writableEnded) interrupted.add(name); });
      return;
    }
    peak = Math.max(peak, ++pending);
    setTimeout(() => { pending--; res.end('0'); }, 4);
  });

  async function stats() {
    return (await fetch(base + '/stats', {signal:AbortSignal.timeout(3000)})).json();
  }
  async function until(test) {
    for (let i = 0; i < 500; i++) {
      if (await test()) return;
      await delay(5);
    }
    throw Error('Timed out waiting for ownership evidence');
  }
  async function order(product, status = 201) {
    expected.add(product);
    const started = performance.now();
    const response = await fetch(base + '/api/orders', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({product,quantity:10}), signal:AbortSignal.timeout(10000)
    });
    const text = await response.text();
    const ms = performance.now() - started;
    assert.equal(response.status, status, product + ' ' + text);
    if (status === 504) assert.equal(text, '');
    else {
      const scope = Number(response.headers.get('x-sample-scope'));
      assert.ok(scope > 0 && !scopes.has(scope));
      scopes.add(scope);
      if (status === 502) assert.deepEqual(JSON.parse(text), {error:'inventory unavailable'});
      else {
        const {id, ...result} = JSON.parse(text);
        assert.deepEqual(result, {product,quantity:10});
        assert.ok(id && response.headers.get('location') === '/api/orders/' + id);
      }
    }
    return ms;
  }

  try {
    origin.listen(0, host);
    await once(origin, 'listening');
    child = launch(flags, guarded, origin.address().port);
    closed = once(child, 'close');
    for (const input of [child.stdout, child.stderr])
      createInterface({input}).on('line', line => log.push(line));
    const [line] = await Promise.race([once(createInterface({input:child.stdio[3]}), 'line'),
      closed.then(() => {throw Error('No listener');})]);
    base = 'http://' + host + ':' + JSON.parse(line).port;
    await order('Warm');
    await order('Fault', 502);
    const offset = expected.size;
    peak = 0;
    const before = cpu(child.pid);
    const groups = await Promise.all(Array.from({length:lanes}, async (_, lane) => {
      const samples = [];
      for (let i = 0; i < iterations; i++) samples.push(await order('Lane' + lane + 'Item' + i));
      return samples;
    }));
    const used = cpu(child.pid) - before;
    const samples = groups.flat();
    const laneTimes = groups.map(a => a.reduce((x,y) => x+y));
    const {rows, last} = await stats();
    const load = rows.slice(offset);
    assert.equal(load.length, samples.length);
    assert.ok(peak >= 2, 'Inventory calls never overlapped');
    assert.deepEqual(last, [0,0,0,0]);
    for (const row of load) {
      assert.ok(row.done && row.ticks > 0 && Number.isFinite(row.first));
      assert.ok(row.queue.every(Number.isFinite));
      assert.deepEqual(row.order, ['open','read']);
    }

    // Wait for two real body reads before breaking one client connection.
    expected.add('Reset');
    reset = createConnection({host,port:JSON.parse(line).port});
    await once(reset, 'connect');
    const body = JSON.stringify({product:'Reset',quantity:10});
    reset.write(['POST /api/orders HTTP/1.1','Host: sample.invalid','Content-Type: application/json',
      'Content-Length: ' + Buffer.byteLength(body),'',body].join('\r\n'));
    const sibling = order('Sibling');
    sibling.catch(() => {}); // Await after releasing the partial response below.
    await until(async () => held.size === 2 &&
      (await stats()).rows.filter(row => !row.done && row.order.includes('read')).length === 2);
    reset.resetAndDestroy();
    await until(() => interrupted.has('Reset') && ids('CANCELED').length === 1);
    assert.equal(held.get('Sibling').destroyed, false);
    held.get('Sibling').end('0');
    await sibling;
    await order('Timeout', 504);
    await until(() => interrupted.has('Timeout'));
    await order('Recovery');
    const final = await stats();
    assert.deepEqual(final.last, [0,0,0,0]);
    assert.equal(final.rows.length, expected.size);
    assert.ok(final.rows.every(row => row.done && !row.retire));
    for (const type of ['cancel','timeout']) assert.equal(final.rows.filter(row => row[type]).length, 1);
    assert.deepEqual(called, expected);
    await until(() => ids('DISPOSED').length >= expected.size);
    const sorted = tag => ids(tag).sort((a,b) => a-b);
    const created = sorted('CREATED');
    assert.equal(created.length, expected.size);
    assert.equal(new Set(created).size, created.length);
    assert.deepEqual(sorted('DISPOSED'), created);
    assert.deepEqual(sorted('INVENTORY_OPEN'), created);
    assert.equal(new Set(sorted('INVENTORY_READ')).size, created.length - 1); // Fault failed on open.
    assert.deepEqual(sorted('INVENTORY_CANCELED'), sorted('CANCELED'));
    assert.equal(ids('CANCELED').length, 2);
    assert.deepEqual([...scopes, ...ids('CANCELED')].sort((a,b) => a-b), created);
    console.log('SCHEDULER_LOAD=' + JSON.stringify({
      round, node, guarded, lanes, count:samples.length, peak, cpuUsPerOrder:Math.round(used / samples.length),
      latencyMs:distribution(samples), laneRangeMs:[Math.min(...laneTimes),Math.max(...laneTimes)].map(x => +x.toFixed(3)),
      ticks:distribution(load.map(r => r.ticks)), firstTurnMs:distribution(load.map(r => r.first)),
      queueMs:distribution(load.flatMap(r => r.queue)), canceled:ids('CANCELED').length,
      disposed:created.length, pending:final.last
    }));
  } catch (error) {
    console.error(log.slice(-20));
    throw error;
  } finally {
    reset?.destroy();
    origin.close();
    origin.closeAllConnections();
    child?.kill();
    await closed;
    rmSync(config, {force:true});
  }
}

for (let round = 1; round <= rounds; round++) {
  for (const node of [false,true]) {
    const first = Boolean((round + Number(node)) % 2);
    for (const guarded of [first,!first]) await trial(node, guarded, round);
  }
}
