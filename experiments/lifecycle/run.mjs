import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {startWorker} from '../shared-state/harness.mjs';
import {bundle} from '../bound-state/consumer.mjs';

const manifest = JSON.parse(readFileSync(bundle + '/manifest.json', 'utf8'));
const quote = JSON.stringify;
const frequency = Number(execFileSync('getconf',['CLK_TCK']));
function cpu(pid) {
  const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
  const times = stat.slice(stat.lastIndexOf(')')+2).split(' ');
  return (Number(times[11]) + Number(times[12])) * 1e6 / frequency;
}
for (const {name,sha256} of manifest.files) {
  assert.match(name, /^[A-Za-z0-9._-]+$/);
  const bytes = readFileSync(bundle + '/server/' + name);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),sha256);
}
const stages = ['minimal','terminal-eager','terminal','routing','ok-eager','ok','diagnostics',
  'callbacks','disposal','binding-eager','binding'];

function config(stage, node) {
  const flags = [...manifest.compatibilityFlags, ...(node ? ['nodejs_compat'] : [])];
  const settings = 'compatibilityDate=' + quote(manifest.compatibilityDate) + ',compatibilityFlags=' + quote(flags);
  const modules = manifest.files.map(({name}) => {
    const kind = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return '(name="' + name + '",' + kind + '=embed "' + bundle + '/server/' + name + '")';
  });
  const wrapper = `
    import {createWorker} from './index.js';
    globalThis.probeMode = ${quote(stage)};
    let peak = 0, peer = 0;
    const app = createWorker({onEvent(e){if (e.type === 'start') peak = Math.max(peak, e.active); if (e.type === 'finish') peer = Math.max(peer,e.managed)}});
    export default {fetch(r,e,c) {
      const url = new URL(r.url);
      if (url.pathname === '/stats')
        return Response.json({...JSON.parse(globalThis.probeStats(url.search === '?sample')), peak, peer});
      return app.fetch(r,e,c);
    }}`;
  modules.unshift('(name="front.mjs",esModule=' + quote(wrapper) + ')');
  const origin = 'export default {async fetch(r){const key=new URL(r.url).pathname.slice(4);if (key.startsWith("Peer")) await scheduler.wait(15); return new Response(key)}}';
  return `using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[
      (name="echo",worker=(${settings},modules=[(name="echo.mjs",esModule=${quote(origin)})])),
      (name="app",worker=(${settings},bindings=[(name="ORIGIN",service="echo")],modules=[${modules.join(',')}]))],
      sockets=[(name="app",address="127.0.0.1:0",http=(),service="app")]);`;
}

async function run(stage, node, count) {
  const instance = await startWorker(config(stage,node));
  const base = 'http://127.0.0.1:' + instance.port;
  const stats = async (sample=false) => (await fetch(base + '/stats' + (sample?'?sample':''), {signal:AbortSignal.timeout(10000)})).json();
  const binding = stage.startsWith('binding');
  const callbacks = binding || ['callbacks','disposal'].includes(stage);
  const scope = !['minimal','terminal','routing'].includes(stage);
  async function check(key) {
    const start = performance.now();
    const res = await fetch(base + '/hello', {headers:{'X-Key':key,'Accept-Encoding':'identity'},
      signal:AbortSignal.timeout(15000),redirect:'error'});
    const bytes = Buffer.from(await res.arrayBuffer());
    const ms = performance.now() - start;
    if (key === 'Fault00001') {
      assert.equal(res.status,500);
      assert.equal(bytes.length,0);
      assert.equal(res.headers.get('content-type'),null);
    } else {
      assert.equal(res.status, 200, stage);
      assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
      assert.deepEqual(bytes, Buffer.from('{"message":"Hello ' + key + '"}'));
    }
    return ms;
  }
  function validate(s, n) {
    assert.equal(s.active,0);
    assert.equal(s.live,0);
    for (const [k,v] of Object.entries({
      collections:n, disposed:n, outgoing:n, scopes:scope ? n : 0,
      origins:stage.endsWith('-eager') || binding ? n : 0,
      starting:callbacks ? n : 0, completed:callbacks ? n : 0,
      asyncDisposals:binding || stage === 'disposal' ? n : 0, exchanges:binding ? n : 0
    })) assert.equal(s[k] ?? 0, v, stage + ' ' + k + ' ' + JSON.stringify(s));
    assert.equal(s.events > 0,stage === 'diagnostics');
  }
  try {
    const cold = await check('Case000000');
    for (let i=0;i<8;i++) await check('Warm00000' + i);
    validate(await stats(),9);
    const begin = cpu(instance.pid);
    const serial = [];
    for (let i=0;i<count;i++) serial.push(await check('Case' + String(i).padStart(6,'0')));
    const cpuUs = Math.round((cpu(instance.pid) - begin) / count);
    assert.ok(cpuUs > 0);
    const before = await stats(true);
    validate(before,9+count);
    // Sampling Mono's allocation counter has a cost. Keep those calls out of the timed run.
    const samples = 32;
    for (let i=0;i<samples;i++) await check('Case' + String(i).padStart(6,'0'));
    const after = await stats();
    validate(after,9+count+samples);
    const perRequest = {};
    for (const key of ['managed','headers','buffers','features','context','application','scopeBytes',
      'snapshot','finish','dispose','incoming','outgoing','scopes','origins','events','starting','completed',
      'asyncDisposals','exchanges'])
      perRequest[key] = Math.round(((after[key] ?? 0) - (before[key] ?? 0))/samples);
    assert.ok(perRequest.managed > 0 && perRequest.features > 0 && perRequest.headers > 0);
    await Promise.all(Array.from({length:8},(_,i) => check(callbacks && i === 0 ? 'Fault00001' : 'Peer00000' + i)));
    await check('Next000001');
    const end = await stats();
    validate(end,18+count+samples);
    assert.ok(end.peak > 1);
    if (binding) assert.ok(end.peer > 0, 'No concurrent managed owner observed');
    serial.sort((a,b)=>a-b);
    const pct = q => +serial[Math.ceil(count*q)-1].toFixed(3);
    return {stage,node,serial:count,samples,cpuUs,firstMs:+cold.toFixed(3),p50:pct(.50),p95:pct(.95),p99:pct(.99),
      peak:end.peak,peer:end.peer,perRequest};
  } finally { await instance.stop(); }
}

for (const node of [false,true]) {
  for (const stage of node ? [...stages].reverse() : stages)
    console.log(JSON.stringify(await run(stage,node,128)));
}
