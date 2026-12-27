// Run beside compare.mjs after publishing. Both listeners and the inventory
// origin use real loopback sockets. No launcher receives a synthetic abort.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const config = 'cancel-' + process.pid + '.capnp';
const dll = '../Kestrel/bin/Release/net10.0/EdgeBridge.Sample.Kestrel.dll';
const path = product => '/io/Stock' + Buffer.from(product).toString('hex').toUpperCase();
const order = (product, quantity) => JSON.stringify({product, quantity});

function launch(flags, originPort) {
  const options = { timeout:45000, killSignal:'SIGKILL', stdio:['pipe','pipe','pipe','pipe'] };
  const address = host + ':' + originPort;
  if (!flags) return spawn('dotnet', [dll,'--test','--origin=http://' + address + '/'], options);

  // Observe the product scheduler without changing its driver, timing or I/O.
  const observer = `import { createWorker } from './index.js';
    export default createWorker({onEvent(e) {
      if (['start','cancel','timeout','retire','finish'].includes(e.type) ||
          (e.type === 'run' && e.op === 'read'))
        console.log('ORDER_EVENT=' + JSON.stringify(e));
    }});`;
  const files = JSON.parse(readFileSync('dist/manifest.json','utf8')).files;
  const modules = files.map(({name}) =>
    `(name="${name}", ${name.endsWith('.wasm')?'wasm':'esModule'}=embed "dist/server/${name}")`);
  writeFileSync(config, `using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[
      (name="sample", worker=(compatibilityDate="2026-01-01", compatibilityFlags=${JSON.stringify(flags)},
        modules=[(name="observe.mjs", esModule=${JSON.stringify(observer)}),${modules.join(',')}],
        bindings=[(name="ORIGIN",service="origin")])),
      (name="origin",external=(address="${address}",http=()))
    ],sockets=[(name="http",address="${host}:0",http=(),service="sample")]);`);
  return spawn(process.env.WORKERD ?? 'workerd', ['serve','--control-fd=3',config], options);
}

async function run(name, flags) {
  const logs = [], events = [], cases = [], ids = new Set();
  const lifecycle = new Map();
  const scopes = tag => lifecycle.get(tag) ?? [];
  const trace = type => events.filter(e => e.type === type);
  const eventIds = type => trace(type).map(e => e.id);
  let child, closed, port, fault, socket, stage;
  const fail = err => { fault ??= err; };
  const origin = createServer((req, res) => {
    const gate = stage?.get(req.url);
    if (req.method !== 'GET' || !gate || gate.response) {
      fail(Error('Unexpected inventory call ' + req.method + ' ' + req.url));
      res.writeHead(500).end();
      return;
    }
    gate.response = res;
    res.once('close', () => { gate.interrupted = !res.writableEnded; });
    if (gate.mode === 'headers') return; // Hold even the status line.
    if (gate.mode === 'recovery') return res.end('10');
    res.writeHead(200, {'Content-Type':'text/plain', 'Content-Length':'2'});
    res.write('1', err => { if (err) fail(err); else gate.flushed = true; });
  });
  async function until(label, ready) {
    const deadline = performance.now() + 8000;
    for (;;) {
      if (fault) throw fault;
      if (ready()) return;
      if (performance.now() > deadline) throw Error(name + ' timed out waiting for ' + label);
      await delay(5); // Poll the barriers, never use a sleep as evidence.
    }
  }

  async function success(product) {
    // The first byte '1' alone cannot satisfy an order of ten units.
    const response = await fetch(`http://${host}:${port}/api/orders`, {
      method:'POST', headers:{'content-type':'application/json'}, body:order(product,10),
      signal:AbortSignal.timeout(15000), redirect:'error'
    });
    const text = await response.text();
    assert.equal(response.status,201,product + ': ' + text);
    const {id, ...data} = JSON.parse(text);
    assert.deepEqual(data,{product,quantity:10});
    assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.ok(!ids.has(id));
    ids.add(id);
    assert.equal(response.headers.get('location'),'/api/orders/' + id);
    return Number(response.headers.get('x-sample-scope'));
  }

  async function exercise(phase) {
    const first = {mode:phase}, sibling = {mode:'body'}, recovery = {mode:'recovery'};
    stage = new Map([[path('CancelA'),first],[path('SurvivorB'),sibling],[path('Recover'),recovery]]);
    const offset = cases.length * 3;
    const readOffset = scopes('INVENTORY_READ').length;
    const created = () => scopes('CREATED').slice(offset);
    const reading = index => scopes('INVENTORY_READ').includes(created()[index]) &&
      (!flags || eventIds('run').includes(eventIds('start')[offset + index]));

    socket = createConnection({host,port});
    socket.setTimeout(15000, () => socket.destroy(Error('Client socket timed out')));
    socket.on('error', fail);
    socket.on('data', () => fail(Error('A returned before the reset')));
    await once(socket,'connect');
    const body = order('CancelA',1);
    socket.write(['POST /api/orders HTTP/1.1','Host: sample.invalid','Content-Type: application/json',
      'Content-Length: ' + Buffer.byteLength(body),'',body].join('\r\n'));
    await until('A blocked on ' + phase, () => created().length === 1 && first.response &&
      (phase === 'headers' || (first.flushed && reading(0))));

    const survivor = success('SurvivorB');
    survivor.catch(fail);
    await until('B reading partial inventory', () => created().length === 2 && sibling.flushed && reading(1));
    const [a,b] = created();
    assert.equal(first.response.destroyed,false);
    assert.equal(socket.destroyed,false);
    assert.equal(scopes('DISPOSED').length,offset);
    assert.equal(scopes('INVENTORY_CANCELED').length,cases.length);
    assert.equal(scopes('CANCELED').length,cases.length);
    socket.resetAndDestroy();
    await until('upstream close, cancellation and disposal of A', () =>
      first.interrupted && scopes('INVENTORY_CANCELED').includes(a) && scopes('CANCELED').includes(a) &&
      scopes('DISPOSED').includes(a) && (!flags || trace('finish').length === offset + 1));
    assert.equal(sibling.response.destroyed,false);
    assert.ok(!scopes('DISPOSED').includes(b));
    sibling.response.end('0');
    assert.equal(await survivor,b);
    await until('B disposal', () => scopes('DISPOSED').includes(b));
    const c = await success('Recover');
    await until('recovery disposal', () => scopes('DISPOSED').includes(c) &&
      (!flags || trace('finish').length === offset + 3));
    assert.ok(recovery.response);
    assert.deepEqual(created(),[a,b,c]);
    assert.deepEqual(scopes('INVENTORY_OPEN').slice(offset),[a,b,c]);
    assert.deepEqual(scopes('DISPOSED').slice(offset),[a,b,c]);
    assert.deepEqual(scopes('CANCELED').slice(cases.length),[a]);
    assert.deepEqual(scopes('INVENTORY_CANCELED').slice(cases.length),[a]);
    const reads = phase === 'headers' ? [b,c] : [a,b,c];
    assert.deepEqual(scopes('INVENTORY_READ').slice(readOffset),reads);
    if (flags) {
      const starts = eventIds('start').slice(offset);
      assert.equal(new Set(starts).size,3);
      assert.deepEqual(eventIds('cancel').slice(cases.length),[starts[0]]);
      assert.deepEqual(eventIds('finish').slice(offset),starts);
      assert.deepEqual(eventIds('run').slice(readOffset),starts.slice(-reads.length));
      for (const [i,e] of trace('finish').slice(offset).entries()) {
        assert.deepEqual([e.active,e.queued,e.running,e.managed],i === 0 ? [1,0,1,1] : [0,0,0,0]);
      }
    }
    cases.push({phase, reset:'tcp-rst', upstreamClosed:first.interrupted,
      canceledScope:a, inventoryCanceled:true, middlewareCanceled:true,
      reads:scopes('INVENTORY_READ').slice(readOffset), disposed:scopes('DISPOSED').slice(offset),
      sibling:{status:201,scope:b}, recovery:{status:201,scope:c}});
  }

  try {
    origin.listen(0,host);
    await once(origin,'listening');
    child = launch(flags,origin.address().port);
    closed = once(child,'close');
    closed.then(([code,signal]) => fail(Error('Unexpected exit: ' + (signal ?? code))),fail);
    for (const input of [child.stdout,child.stderr,child.stdio[3]]) {
      createInterface({input}).on('line', line => {
        logs.push(line);
        for (const [,tag,id] of line.matchAll(/SAMPLE_([A-Z_]+)=(\d+)/g)) {
          if (!lifecycle.has(tag)) lifecycle.set(tag,[]);
          lifecycle.get(tag).push(Number(id));
        }
        const match = /^SAMPLE_LISTENING=http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
        if (match) port = Number(match[1]);
        if (line.includes('ORDER_EVENT=')) events.push(JSON.parse(line.split('ORDER_EVENT=')[1]));
        if (input === child.stdio[3] && flags) {
          const event = JSON.parse(line);
          if (event.event === 'listen' && event.socket === 'http') port = event.port;
        }
      });
    }
    await until('HTTP listener', () => port);
    await exercise('headers');
    await exercise('body');
    assert.equal(new Set(scopes('CREATED')).size,6);
    if (flags) assert.equal(new Set(eventIds('start')).size,6);
    assert.deepEqual(eventIds('retire'),[]);
    assert.deepEqual(eventIds('timeout'),[]);
    if (!flags) {
      // ResponseHeadersRead ends HttpClient's own timeout when headers arrive.
      // Keep the caller connected and leave the last inventory byte outstanding.
      const stalled = {mode:'body'};
      stage = new Map([[path('Stalled'), stalled]]);
      const reply = await fetch(`http://${host}:${port}/api/orders`, {
        method:'POST', headers:{'content-type':'application/json'}, body:order('Stalled',1),
        signal:AbortSignal.timeout(16000)
      });
      assert.equal(reply.status,502);
      assert.deepEqual(await reply.json(), {error:'inventory unavailable'});
      const scope = Number(reply.headers.get('x-sample-scope'));
      await until('body deadline and disposal', () => stalled.interrupted && scopes('DISPOSED').includes(scope));
      assert.ok(stalled.flushed && scopes('INVENTORY_READ').includes(scope));
      assert.ok(!scopes('CANCELED').includes(scope), 'An origin deadline is not a client disconnect');
      console.log('PASS Kestrel inventory timeout during a stalled partial read');
    }
    if (fault) throw fault;
    console.log('PASS', name, 'inventory cancellation before headers and during body read');
    return {name, cases};
  } catch (error) {
    console.error(name,logs);
    throw error;
  } finally {
    socket?.destroy();
    origin.close();
    origin.closeAllConnections();
    try {
      child?.kill('SIGKILL');
      await closed;
    } finally { if (flags) rmSync(config,{force:true}); }
  }
}

const flags = ['new_module_registry','enable_request_signal'];
const hosts = [await run('kestrel'), await run('workerd',flags),
  await run('workerd/nodejs_compat',[...flags,'nodejs_compat'])];
console.log('CANCEL_MATRIX=' + JSON.stringify({schema:1,environment:'local',hosts}));
