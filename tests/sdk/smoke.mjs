// node smoke.mjs <published-bundle> minimal|orders|retry
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [, , root, mode] = process.argv;
assert.ok(root && ['minimal', 'orders', 'retry'].includes(mode), 'Expected a bundle and minimal, orders or retry');
const {files, assemblies} = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const server = join(root, 'server');
assert.deepEqual(readdirSync(server).sort(), files.map(f => f.name).sort());
assert.ok(files.some(f => f.name === 'index.js') && files.some(f => f.name === 'mono.wasm'));
assert.ok(!assemblies.some(n => /^Microsoft\.AspNetCore\.Server\.Kestrel\./i.test(n)), 'Kestrel in the published bundle');
if (mode === 'orders') assert.ok(assemblies.some(n => n.startsWith('SharedApi.')));

// Run the actual published entry with a separate inventory Worker. Custom
// stock and outage keys make an accidental demo fallback fail this test.
const key = product => '/io/Stock' + Buffer.from(product).toString('hex').toUpperCase();
const item = 'Lager | 東京';
const outage = 'Offline8';
const origin = `export default {fetch(r, env) {
  const path = new URL(r.url).pathname;
  console.log('STOCK=' + path);
  if (r.method !== 'GET') throw Error('Expected inventory GET');
  if (path === '/io/Blocked') {
    const gate = Promise.withResolvers();
    return new Response(new ReadableStream({
      type: 'bytes',
      async pull() {
        await env.APP.fetch('https://sample.invalid/signal');
        await gate.promise;
      },
      cancel() { console.log('READ_CANCELLED'); gate.resolve(); }
    }));
  }
  if (path === '/io/Abandon') return new Response('stale');
  if (path === '/io/Retry') return new Response('fresh');
  if (path === '${key(item)}') return new Response('2');
  if (path === '${key(outage)}') return new Response(null, {status:503});
  throw Error('Unexpected inventory key');
}};`;

async function probe(controller, env) {
  async function send(path, init) {
    const r = await env.APP.fetch('https://sample.invalid' + path, init);
    const text = await r.text();
    console.log('RESULT=' + JSON.stringify({
      status:r.status, scope:Number(r.headers.get('x-sample-scope')), allow:r.headers.get('allow'),
      location:r.headers.get('location'), type:r.headers.get('content-type'), data:text ? JSON.parse(text) : null
    }));
  }
  const order = (product, quantity) => send('/api/orders', {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({product,quantity})
  });
  if (env.MODE === 'minimal') return send('/hello/EdgeBridge');
  if (env.MODE === 'retry') {
    for (const path of ['/abort-read','/retry']) {
      const r = await env.APP.fetch('https://sample.invalid' + path);
      console.log('RESULT=' + JSON.stringify({status:r.status, data:await r.text()}));
    }
    return;
  }
  if (env.MODE === 'unbound') {
    await order(env.ITEM, 1);
    return send('/api/reverse/abcd');
  }
  await send('/api/reverse/valid', {method:'POST',body:new Uint8Array()});
  await order(env.ITEM, 2);
  await order(env.ITEM, 3);
  await order(env.OUTAGE, 1);
  await order(env.ITEM, 1);
}

function check(logs, scenario) {
  assert.doesNotMatch(logs, /unhandled (promise|rejection|exception)|uncaught|EDGEBRIDGE_STARTUP=/i);
  const rows = [...logs.matchAll(/RESULT=(.+)/g)].map(m => JSON.parse(m[1]));
  const calls = [...logs.matchAll(/STOCK=(\S+)/g)].map(m => m[1]);
  if (scenario === 'retry') {
    assert.match(logs, /READ_CANCELLED/);
    assert.deepEqual(rows, [{status:499, data:''}, {status:200, data:'fresh'}], logs);
    return assert.deepEqual(calls, ['/io/Blocked','/io/Abandon','/io/Retry']);
  }
  const expected = {minimal:[200], orders:[405,201,409,502,201], unbound:[502,200]}[scenario];
  assert.deepEqual(rows.map(r => r.status), expected, logs);
  for (const r of rows) if (r.status !== 405) assert.match(r.type, /^application\/json\b/);
  assert.deepEqual(calls, scenario === 'orders' ? [item,item,outage,item].map(key) : []);
  if (scenario === 'minimal') return assert.deepEqual(rows[0].data,{message:'Hello EdgeBridge'});
  const scopes = rows.map(r => r.scope);
  assert.ok(scopes.every(id => Number.isSafeInteger(id) && id > 0) && new Set(scopes).size === rows.length);
  for (const tag of ['CREATED','DISPOSED']) {
    const ids = [...logs.matchAll(new RegExp('SAMPLE_' + tag + '=(\\d+)', 'g'))].map(m => Number(m[1]));
    assert.deepEqual(ids, scopes);
  }
  const unavailable = {error:'inventory unavailable'};
  if (scenario === 'unbound') {
    assert.deepEqual(rows[0].data, unavailable);
    return assert.deepEqual(rows[1].data, {input:'abcd',output:'DCBA',scope:scopes[1]});
  }
  assert.equal(rows[0].allow, 'GET');
  assert.equal(rows[0].data, null);
  assert.deepEqual(rows[2].data, {error:'insufficient stock'});
  assert.deepEqual(rows[3].data, unavailable);
  for (const [i,quantity] of [[1,2],[4,1]]) {
    const {id,...receipt} = rows[i].data;
    assert.match(id,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.deepEqual(receipt, {product:item,quantity});
    assert.equal(rows[i].location, '/api/orders/' + id);
  }
  assert.notEqual(rows[1].data.id,rows[4].data.id);
}

const dir = mkdtempSync(join(tmpdir(), 'edgebridge-publish-'));
try {
  const names = ['index.js', ...files.map(f=>f.name).filter(n=>n!=='index.js')];
  for (const {name, bytes, sha256} of files) {
    assert.match(name, /^[A-Za-z0-9._-]+\.(?:m?js|wasm)$/);
    const data = readFileSync(join(server,name));
    assert.equal(data.length,bytes,name);
    assert.equal(createHash('sha256').update(data).digest('hex'),sha256,name);
    writeFileSync(join(dir,name),data);
  }
  const modules = names.map(n => `(name="${n}", ${n.endsWith('.wasm')?'wasm':'esModule'}=embed "${n}")`);
  console.log('Verified', files.length, 'module hashes;', assemblies.length, 'assemblies listed without Kestrel');
  for (const compat of [false,true]) for (const scenario of mode === 'orders' ? ['orders','unbound'] : [mode]) {
    const flags = ['new_module_registry','enable_request_signal'];
    if (compat) flags.push('nodejs_compat');
    const binding = scenario === 'unbound' ? '' : '(name="ORIGIN",service="inventory")';
    const callback = scenario === 'retry' ? '(name="APP",service="app")' : '';
    const date = 'compatibilityDate="2026-01-01"';
    writeFileSync(join(dir,'test.capnp'), `using W = import "/workerd/workerd.capnp";
      const config :W.Config = (services=[
        (name="app",worker=(${date},compatibilityFlags=${JSON.stringify(flags)},modules=[${modules.join(',')}],bindings=[${binding}])),
        (name="inventory",worker=(${date},modules=[(name="origin.js",esModule=${JSON.stringify(origin)})],
          bindings=[${callback}])),
        (name="runner",worker=(${date},modules=[(name="runner.js",esModule=${JSON.stringify('export default {test:'+probe+'};')})],
          bindings=[(name="APP",service="app"),(name="MODE",text="${scenario}"),(name="ITEM",text="${item}"),(name="OUTAGE",text="${outage}")]))
      ]);`);
    const run = spawnSync(process.env.WORKERD ?? 'workerd', ['test','test.capnp'],
      {cwd:dir,env:{PATH:process.env.PATH,PWD:dir},timeout:30000,killSignal:'SIGKILL',encoding:'utf8'});
    if (run.error) throw run.error;
    const logs = run.stdout + '\n' + run.stderr;
    assert.equal(run.status,0,logs);
    check(logs,scenario);
    console.log('PASS',scenario,flags.join(','));
  }
} finally { rmSync(dir,{recursive:true,force:true}); }
