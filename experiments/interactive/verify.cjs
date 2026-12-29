'use strict';
// Synthetic loopback only. No JS implementation of the hub or the component.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { setTimeout: sleep } = require('node:timers/promises');
const { gzipSync } = require('node:zlib');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const clientHash = sha(readFileSync('blazor.web.js'));
const ring = () => JSON.stringify({application:'Lab', keys:[
  {id:randomUUID(), material:randomBytes(32).toString('base64')}
]});
let stage = 'setup';
const live = new Set();

async function native(key) {
  const child = spawn('dotnet', ['app/Kestrel/bin/Release/net10.0/Kestrel.dll'], {
    env:{...process.env, TEST_RING:key}, stdio:['ignore','pipe','ignore']
  });
  const exit = new Promise(done => child.once('close', done));
  const stop = async () => { child.kill('SIGKILL'); await exit; };
  const timer = setTimeout(stop, 20000);
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (/^[1-9][0-9]{0,4}$/.test(line)) return {port:Number(line), stop};
      break;
    }
    await stop();
    throw Error('Missing Kestrel listener');
  } finally { clearTimeout(timer); }
}

async function worker(key, object, bundle, port, affinity) {
  const {startWorker} = await import('../shared-state/harness.mjs');
  const manifest = JSON.parse(readFileSync(bundle + '/manifest.json'));
  for (const prefix of ['Microsoft.AspNetCore.Components.Server.', 'Microsoft.AspNetCore.SignalR.Core.',
    'EdgeBridge.AspNetCore.', 'RazorProbe.Api.']) {
    assert.ok(manifest.assemblies.some(name => name.startsWith(prefix)));
  }
  assert.ok(!manifest.assemblies.some(name => name.includes('Kestrel')));
  let raw = 0, gzip = 0;
  const modules = manifest.files.map(({name,bytes,sha256}) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const path = bundle + '/server/' + name;
    const body = readFileSync(path);
    assert.equal(body.length, bytes);
    assert.equal(sha(body), sha256);
    raw += body.length;
    gzip += gzipSync(body).length;
    return '(name="' + name + '",' + (name.endsWith('.wasm') ? 'wasm' : 'esModule') + '=embed "' + path + '")';
  });
  const routes = affinity ? ['partition.mjs'] : object ? ['object.mjs'] : ['asset.mjs','upgrade.mjs'];
  for (const file of ['provider.mjs','entry.mjs','blazor.web.js',...routes]) {
    modules.unshift('(name="' + file + '",' + (file.endsWith('.js') ? 'data' : 'esModule') + '=embed "' + file + '")');
  }
  const flags = [...new Set([...manifest.compatibilityFlags,'nodejs_compat'])];
  const options = 'compatibilityDate="' + manifest.compatibilityDate + '",compatibilityFlags=' + JSON.stringify(flags);
  const transport = object
    ? 'durableObjectNamespaces=[(className="Partition",uniqueKey="blazor-test")],durableObjectStorage=(inMemory=void),' : '';
  const binding = object ? '(name="PARTITION",durableObjectNamespace=(className="Partition")),' : '';
  const trial = affinity
    ? '(name="GRANTS",text=' + JSON.stringify(JSON.stringify(affinity.grants)) + '),' +
      '(name="MODE",text=' + JSON.stringify(affinity.mode) + '),'
    : '';
  const blocked = '(name="blocked",worker=(' + options +
    ',modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))';
  const config = 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=[' + blocked +
    ',(name="app",worker=(' + options + ',globalOutbound="blocked",' + transport + 'bindings=[' + binding + trial +
    '(name="TEST_RING",text=' + JSON.stringify(key) + ')],modules=[' + modules.join(',') + ']))],' +
    'sockets=[(name="app",address="127.0.0.1:' + port + '",http=(),service="app")]);';
  const result = await startWorker(config);
  return {...result, raw, gzip};
}

async function start(kind, key, bundle = 'interactive', port = 0) {
  const host = kind === 'Kestrel' ? await native(key) : await worker(key, kind === 'object', bundle, port);
  live.add(host);
  host.url = 'http://127.0.0.1:' + host.port;
  host.kind = kind;
  return host;
}
async function stop(host) {
  await host.stop();
  live.delete(host);
}
const get = (host,path,headers) => fetch(host.url + path,{headers,signal:AbortSignal.timeout(8000),redirect:'error'});

async function counts(host, second = false) {
  const res = await get(host,'/counts',second ? {'x-second':'1'} : {});
  assert.equal(res.status,200);
  const [arch,id,...values] = (await res.text()).split(',');
  assert.equal(arch,host.kind === 'Kestrel' ? 'X64' : 'Wasm');
  assert.match(id,/^[a-f0-9-]{36}$/);
  const object = res.headers.get('x-probe-partition');
  if (host.kind === 'object') assert.match(object,/^[a-f0-9-]{36}$/);
  return {id, object, values:values.map(Number)};
}
async function eventually(host, expected) {
  for (let i=0; i<40; i++) {
    const {values} = await counts(host);
    if (values.every((x,j)=>x===expected[j]) && values.length===expected.length) return;
    await sleep(100);
  }
  assert.deepEqual((await counts(host)).values,expected);
}

async function control(bundle) {
  stage = 'control ' + bundle;
  const host = await start('worker',ring(),bundle);
  try {
    const res = await get(host,'/live');
    const html = await res.text();
    if (bundle === 'stock') {
      assert.equal(res.status,500);
      assert.equal(html,'server-marker-reflection-disabled');
    } else {
      assert.equal(res.status,200);
      const marker = JSON.parse(/<!--Blazor:(.*?)-->/.exec(html)[1]);
      assert.equal(marker.type,'server');
      assert.ok(marker.key && !marker.descriptor && marker.sequence === undefined);
    }
    console.log(JSON.stringify({bundle,status:res.status,control:bundle==='stock'?'reflection-disabled':'missing-descriptor'}));
  } finally { await stop(host); }
}

async function open(browser,host,headers = {}) {
  const context = await browser.newContext({serviceWorkers:'block',extraHTTPHeaders:headers});
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const seen = {blocked:0, sockets:0, scripts:0, batches:0, posts:0, negotiated:0, polls:0, errors:0};
  const tokens = new Set();
  await context.addInitScript(() => Object.defineProperty(globalThis,'WebAssembly',{value:undefined}));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === host.url && ['/live','/_framework/blazor.web.js','/_blazor/initializers',
      '/_blazor/negotiate','/_blazor','/_blazor/disconnect'].includes(url.pathname)) return route.continue();
    seen.blocked++;
    return route.abort();
  });
  page.on('websocket',()=>seen.sockets++);
  page.on('pageerror',()=>seen.errors++);
  const script = page.waitForResponse(r => r.url() === host.url + '/_framework/blazor.web.js');
  const negotiation = page.waitForResponse(r => new URL(r.url()).pathname === '/_blazor/negotiate');
  page.on('response', r => {
    const url = new URL(r.url());
    if (url.pathname === '/_framework/blazor.web.js' && r.status()===200) seen.scripts++;
    if (url.pathname === '/_blazor/negotiate' && r.status()===200) seen.negotiated++;
    if (url.pathname !== '/_blazor' || r.status() !== 200) return;
    if (r.request().method()==='POST') seen.posts++;
    if (r.request().method()==='GET') {
      seen.polls++;
      tokens.add(url.searchParams.get('id'));
      r.body().then(b=>{ if (b.includes('JS.RenderBatch')) seen.batches++; }).catch(()=>{});
    }
  });
  const [response,js,handshake] = await Promise.all([page.goto(host.url+'/live'),script,negotiation]);
  assert.equal(response.status(),200);
  assert.ok(!(await response.text()).includes('id="counter"'));
  assert.equal(sha(await js.body()),clientHash);
  const offers = (await handshake.json()).availableTransports.map(t=>t.transport);
  assert.deepEqual(offers,['LongPolling']);
  await page.locator('#counter').waitFor();
  assert.equal(await page.evaluate(()=>typeof WebAssembly),'undefined');
  const owner = await page.locator('#owner').innerText();
  assert.match(owner,/^[a-f0-9-]{36}$/);
  return {page,context,owner,seen,tokens};
}
async function state(client,count,scoped) {
  await client.page.getByText('Current count: '+count,{exact:true}).waitFor();
  await client.page.locator('output').getByText(String(scoped),{exact:true}).waitFor();
}
async function click(client, count) {
  const {page,seen,owner} = client;
  const {batches,posts} = seen;
  for (let i=1;i<=count;i++) {
    await page.locator('#counter').click();
    await state(client,i,i-1);
    await page.locator('#scoped').click();
    await state(client,i,i);
  }
  assert.equal(await page.locator('#owner').innerText(),owner);
  assert.ok(seen.batches > batches && seen.posts > posts);
}
function verifyNetwork({seen,tokens}) {
  assert.equal(seen.blocked + seen.sockets + seen.errors,0);
  assert.equal(seen.scripts,1);
  assert.ok(seen.negotiated>=1 && seen.polls>=2 && seen.posts>=2 && seen.batches>=2);
  assert.ok(!tokens.has(null) && tokens.size>=1);
}
async function lifecycle(browser,kind) {
  stage = kind + ' startup';
  const key = ring();
  const host = await start(kind,key);
  const first = await counts(host);
  assert.deepEqual(first.values,[0,0,0]);
  stage = kind + ' first circuit';
  if (kind==='worker') await upgrades(host);
  const a = await open(browser,host);
  stage = kind + ' second circuit';
  const b = await open(browser,host);
  assert.notEqual(a.owner,b.owner);
  stage = kind + ' concurrent events';
  await Promise.all([click(a,2),click(b,1)]);
  await state(a,2,2);
  await state(b,1,1);
  assert.ok([...a.tokens].every(t=>!b.tokens.has(t)));
  await eventually(host,[2,0,3]);
  stage = kind + ' poll renewal';
  const previous = b.seen.polls;
  for (let n=0; n<50 && previous===b.seen.polls; n++) await sleep(100);
  assert.ok(b.seen.polls > previous);
  let sameHost;
  if (kind==='object') {
    const second = await counts(host,true);
    assert.notEqual(first.object,second.object);
    const primary = await counts(host);
    assert.ok(primary.id === first.id && primary.object === first.object);
    const again = await counts(host,true);
    assert.ok(again.id === second.id && again.object === second.object);
    sameHost = first.id === second.id;
    assert.deepEqual(second.values,sameHost ? [2,0,3] : [0,0,0]);
  }
  stage = kind + ' pause';
  assert.equal(await a.page.evaluate(()=>Blazor.pauseCircuit()),true);
  await eventually(host,[2,1,3]);
  await state(b,1,1);
  stage = kind + ' resume';
  assert.equal(await a.page.evaluate(()=>Blazor.resumeCircuit()),true);
  await state(a,0,2);
  await a.page.waitForFunction(old => { const el = document.getElementById('owner'); return el && el.innerText !== old; },a.owner);
  const next = await a.page.locator('#owner').innerText();
  assert.ok(next !== a.owner && next !== b.owner);
  await a.page.locator('#scoped').click();
  await state(a,0,3);
  await state(b,1,1);
  await eventually(host,[3,1,4]);
  stage = kind + ' close';
  assert.equal(await b.page.evaluate(()=>Blazor.pauseCircuit()),true);
  assert.equal(await a.page.evaluate(()=>Blazor.pauseCircuit()),true);
  await eventually(host,[3,3,4]);
  verifyNetwork(a);
  verifyNetwork(b);
  assert.equal(a.seen.negotiated,2);
  await b.context.close();
  let stale;
  if (kind!=='Kestrel') {
    // Lose a live connection in the same process, separately from the paused one.
    stage = kind + ' abrupt loss';
    stale = await open(browser,host);
    await state(stale,0,0);
    await eventually(host,[4,3,4]);
  }
  await stop(host);
  if (stale) await stale.context.close();
  console.log(JSON.stringify({kind,isolated:true,pausedClosures:3,liveAtStop:stale?1:0,scopedEvents:4,resumed:2,ordinary:0,
    webAssembly:false,sharedAcrossObjects:sameHost,sdkRaw:host.raw,sdkGzip:host.gzip}));
  if (kind!=='Kestrel') {
    stage = kind + ' restart';
    const fresh = await start(kind,key,'interactive',host.port);
    const restored = await counts(fresh);
    assert.equal(fresh.port,host.port);
    assert.notEqual(fresh.pid,host.pid);
    assert.notEqual(first.id,restored.id);
    if (kind==='object') assert.notEqual(first.object,restored.object);
    const token = [...stale.tokens].at(-1);
    assert.ok(token && !a.tokens.has(token));
    assert.deepEqual(restored.values,[0,0,0]);
    const old = await get(fresh,'/_blazor?id='+encodeURIComponent(token));
    assert.equal(old.status,404);
    await old.arrayBuffer();
    stage = kind + ' rehydrate';
    const before = {...a.seen};
    const resumed = await a.page.evaluate(()=>Blazor.resumeCircuit());
    assert.equal(resumed,true);
    await state(a,0,3);
    await a.page.waitForFunction(old => { const el = document.getElementById('owner'); return el && el.innerText !== old; },next);
    assert.notEqual(await a.page.locator('#owner').innerText(),next);
    await a.page.locator('#scoped').click();
    await state(a,0,4);
    assert.equal(await a.page.evaluate(()=>Blazor.pauseCircuit()),true);
    await eventually(fresh,[1,1,1]);

    assert.equal(a.seen.negotiated,before.negotiated+1);
    assert.ok(a.seen.batches > before.batches && a.seen.posts > before.posts);
    verifyNetwork(a);
    await stop(fresh);
    stage = kind + ' unrelated protection key';
    const unrelated = await start(kind,ring(),'interactive',host.port);
    await eventually(unrelated,[0,0,0]);
    const good = {...a.seen};
    const resumedWithOtherKey = await a.page.evaluate(()=>Blazor.resumeCircuit());
    assert.equal(resumedWithOtherKey,false);
    assert.equal(a.seen.negotiated,good.negotiated+1);
    assert.ok(a.seen.posts > good.posts && a.seen.polls > good.polls);
    console.log(JSON.stringify({kind,freshProcess:true,stalePoll:404,resumed,resumedWithOtherKey}));
    await eventually(unrelated,[0,0,0]);
    // A brand new client must still work with the replacement ring.
    const healthy = await open(browser,unrelated);
    await click(healthy,1);
    assert.equal(await healthy.page.evaluate(()=>Blazor.pauseCircuit()),true);
    await eventually(unrelated,[1,1,1]);
    verifyNetwork(healthy);
    await healthy.context.close();
    await stop(unrelated);
  }
  await a.context.close();
}
async function upgrades(host) {
  stage = 'platform WebSocketPair';
  assert.equal((await get(host,'/pair')).status,426);
  await new Promise((resolve,reject) => {
    const ws = new WebSocket(host.url.replace('http:', 'ws:') + '/pair');
    const timer = setTimeout(()=>{ws.close();reject(Error('WebSocket deadline'));},5000);
    let received = false;
    ws.onopen = () => ws.send('ready');
    ws.onmessage = event => { received = event.data === 'ack'; ws.close(1000); };
    ws.onerror = () => reject(Error('WebSocket transport'));
    ws.onclose = e => {
      clearTimeout(timer);
      if (received && e.code===1000) resolve();
      else reject(Error('Invalid WebSocket reply or close'));
    };
  });
  stage = 'buffered upgrade rejection';
  const ordinary = await get(host,'/socket');
  assert.equal(ordinary.status,200);
  assert.equal(await ordinary.text(),'http');
  const status = await new Promise((resolve,reject) => {
    const req = require('node:http').get(host.url+'/_blazor',{
      agent:false,signal:AbortSignal.timeout(6000),
      headers:{Connection:'Upgrade',Upgrade:'websocket','Sec-WebSocket-Version':'13',
        'Sec-WebSocket-Key':randomBytes(16).toString('base64')}
    }, res=>{ res.resume(); resolve(res.statusCode); });
    req.on('upgrade',(_,socket)=>{socket.destroy();reject(Error('Unexpected upgrade'));});
    req.on('error',reject);
  });
  assert.equal(status,501);
  console.log(JSON.stringify({webSocketPair:'ack',bufferedUpgrade:status}));
}
async function main() {
  const watchdog = setTimeout(() => {
    console.error('Interactive Server deadline at ' + stage);
    for (const host of live) void host.stop();
    process.exit(1);
  },120000);
  watchdog.unref();
  const browser = await chromium.launch({executablePath:process.env.RAZOR_CHROMIUM});
  try {
    console.log(JSON.stringify({browser:browser.version(),clientHash}));
    if (process.argv.includes('--controls')) for (const name of ['stock','reflection']) await control(name);
    for (const kind of ['Kestrel','worker','object']) await lifecycle(browser,kind);
  } finally {
    await Promise.all([...live].map(stop));
    await browser.close();
  }
}
// Do not emit key material, connection IDs, descriptors or browser diagnostics.
module.exports = {worker,ring,get,open,click,state,verifyNetwork};
if (require.main === module) main().catch(e=>{ console.error('Interactive Server check failed at '+stage+' ('+e.name+')');
  process.exitCode = 1; });
