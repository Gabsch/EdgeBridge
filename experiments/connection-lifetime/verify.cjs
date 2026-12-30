'use strict';
// This driver only observes HTTP transport. Microsoft owns SignalR on both sides.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { request, createServer } = require('node:http');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');

const gateway = '(name="gateway",worker=(compatibilityDate="2026-01-01",modules=[' +
  '(name="scope.mjs",esModule="export default {fetch(r){return new URL(r.url).pathname === \'/io/scope\' ? new Response(\'bound\') : new Response(null,{status:404})}}")]))';
const expiry=process.env.HUB_EXPIRY==='1';
const front = `
import {createWorker} from './index.js';
const stats = {start:0,finish:0,cancel:0,timeout:0,retire:0,enqueue:0,active:0,managed:0,closed:0,disposed:0};
Object.defineProperty(globalThis,'observeHubCleanup',{value:(closed,disposed)=>{
  stats.closed=closed;
  stats.disposed=disposed;
}});
const app = createWorker({onEvent(e){
  if (['start','finish','cancel','timeout','retire','enqueue'].includes(e.type)) stats[e.type]++;
  stats.active = e.active;
  stats.queued = e.queued;
  stats.running = e.running;
  if (e.type==='finish') {
    stats.managed = e.managed;
    stats.exchanges = e.exchanges;
  }
}});
export default {fetch(r,env,ctx){
  if (new URL(r.url).pathname === '/owners') return Response.json(stats);
  return app.fetch(r,{ORIGIN:env.HTTP_ORIGIN},ctx);
}};`;
const local = '127.0.0.1';
const linger = process.env.HUB_LINGER==='1';
let stage = 'initializing';
async function native() {
  const child = spawn('dotnet', ['app/Kestrel/bin/Release/net10.0/Kestrel.dll'],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  const done = once(child, 'close');
  const stop = async () => { child.kill('SIGKILL'); await done; };
  const timer = setTimeout(stop, 15000);
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (/^[1-9][0-9]{0,4}$/.test(line)) return {port:Number(line), stop};
      break;
    }
    await stop();
    throw Error('Kestrel did not start');
  } finally { clearTimeout(timer); }
}

// Relay one client so the driver can reset a specific in-flight TCP connection
// after the application has reported the pending GET. Forward no later sends.
async function relay(host) {
  const pending = new Set();
  let stopped = false, deletes = 0;
  const server = createServer((incoming, outgoing) => {
    if (stopped) return outgoing.destroy();
    const path = new URL(incoming.url, 'http://localhost').pathname;
    if (!['/','/probe','/probe/negotiate'].includes(path)) return outgoing.destroy();
    if (incoming.method==='DELETE') deletes++;
    const req = request({host:local,port:host.port,agent:false,path:incoming.url,
      method:incoming.method,headers:{...incoming.headers,connection:'close','x-trial':'drop'}}, res => {
      pending.delete(req);
      outgoing.writeHead(res.statusCode,res.headers);
      res.on('error',()=>outgoing.destroy());
      res.pipe(outgoing);
    });
    if (path==='/probe' && incoming.method==='GET') pending.add(req);
    req.on('error',()=>outgoing.destroy());
    req.on('close',()=>pending.delete(req));
    incoming.pipe(req);
  });
  server.listen(0,local);
  await once(server,'listening');
  return {
    port:server.address().port,
    cut(){
      assert.equal(deletes,0);
      assert.equal(pending.size,1);
      const req=[...pending][0];
      assert(req.socket && !req.socket.destroyed);
      stopped=true;
      req.socket.resetAndDestroy();
    },
    async stop(){
      stopped=true;
      for(const req of pending) req.destroy();
      const done=once(server,'close');
      server.close();
      server.closeAllConnections();
      await done;
    }
  };
}
async function connect(browser,host,control) {
  const page = await browser.newPage();
  const origin = 'http://'+local+':'+host.port;
  let tokenPath, polls = 0, rejected = 0, stopped = 0;
  await page.route('**/*', route=>{
    const url = new URL(route.request().url());
    if (url.origin===origin && ['/','/probe','/probe/negotiate'].includes(url.pathname)) return route.continue();
    rejected++;
    return route.abort();
  });
  page.on('response',r=>{
    const url = new URL(r.url());
    if(r.request().method()==='DELETE' && url.pathname==='/probe' && r.status()===202) stopped++;
    if (r.request().method()==='GET' && url.pathname==='/probe' && r.status()===200 && url.searchParams.has('id')) {
      polls++;
      tokenPath=url.pathname+url.search;
    }
  });
  await page.goto(origin+'/');
  await page.addScriptTag({path:'package/dist/browser/signalr.min.js'});
  await page.evaluate(async path => {
    const s = window.signalR;
    window.hub = new s.HubConnectionBuilder().withUrl(path,
      {transport:s.HttpTransportType.LongPolling}).build();
    await hub.start();
  }, control?'/probe?control=1':'/probe');
  assert(tokenPath && polls>=1);
  let id;
  return {page,tokenPath,
    async check(status) {
      const result = await page.evaluate(()=>hub.invoke('Check'));
      const [scope,actual,old] = result.split(',');
      assert.equal(old,control?'skipped':status==='native'?'native':'owner-retired');
      assert.equal(actual,status);
      assert.match(scope,/^[1-9][0-9]*$/);
      id ??= scope;
      assert.equal(id,scope);
      assert.equal(rejected,0);
      return scope;
    },
    async stop(){
      await page.evaluate(()=>hub.stop());
      assert.equal(stopped,1);
    }
  };
}

const keys = ['opened','closed','checks','scopes','disposed','aborted','duplicate','requests','released','canceled',
  'requestDuplicate','inFlight','allocated','heap'];
async function stats(host,call) {
  const response = await call(host,'/stats');
  assert.equal(response.status,200);
  const fields = response.text.split(',').map(Number);
  assert.equal(fields.length,keys.length);
  assert(fields.every(Number.isSafeInteger));
  return Object.fromEntries(keys.map((key,i)=>[key,fields[i]]));
}

async function eventually(read,ready,limit=6000) {
  const end=performance.now()+limit;
  do {
    const sample=await read();
    if(ready(sample)) return sample;
    await delay(50);
  } while(performance.now()<end);
  throw Error('Observation deadline elapsed');
}
async function run(host,label,browser,call,scenario) {
  const [profile,trial]=expiry?scenario.split('/'):[null,scenario];
  const lease=trial==='wake' || trial==='short';
  const solo=['idle','wake','short'].includes(trial);
  const control=scenario==='no-hub-io';
  const worker=label!=='Kestrel';
  const status=control?'skipped':worker?'owner-missing':'native';
  const mark=what=>{stage=label+' '+scenario+' '+what;};
  const read=()=>stats(host,call);
  const owners=async()=>{
    const r=await call(host,'/owners');
    assert.equal(r.status,200);
    return JSON.parse(r.text);
  };
  const origin=async()=>{
    const r=await call(host,'/exchange');
    assert.equal(r.status,200);
    assert.equal(r.text,worker?'bound':'native');
  };
  const rounds=solo?1:6;
  const report={label,scenario,rounds,clone:status,captured:control?'skipped':worker?'owner-retired':'native',
    cancelObservedMs:[],resetToObservationMs:[],memory:[]};
  const sample=async afterResets=>{
    const r=await call(host,'/memory');
    assert.equal(r.status,200);
    const [collected,connectionMarkers,firstRequestMarkers,previousObject,starts,stops,contexts,owners,first]=r.text.split(',').map(Number);
    assert.equal(previousObject,0);
    assert([connectionMarkers,firstRequestMarkers].every(x=>Number.isSafeInteger(x) && x>=0 && x<=7));
    const {allocated}=await read();
    assert(Number.isSafeInteger(collected) && collected>0);
    assert(allocated>(report.memory.at(-1)?.allocated??0));
    const point={afterResets,allocated,collected,connectionMarkers,firstRequestMarkers,previousObject};
    if (expiry) {
      assert([starts,stops,contexts,owners,first].every(Number.isSafeInteger));
      assert.equal(first,seen.size);
      Object.assign(point,{starts,stops,contexts,owners,first});
      const retained=profile==='wrapped';
      const live=Number(!solo && afterResets!==null);
      const n=retained ? seen.size : live;
      assert.deepEqual([starts,stops,contexts,connectionMarkers,firstRequestMarkers],
        [seen.size,seen.size-n,(1<<n)-1,n,n]);
      if (afterResets===null) assert.equal(owners,0);
    }
    if(afterResets!==null) report.memory.push(point);
    return point;
  };
  mark('live binding');
  await origin();
  assert.equal((await read()).opened,0);
  const seen=new Set();
  mark('sibling');
  const sibling=solo?null:await connect(browser,host,control);
  if(sibling) seen.add(await sibling.check(status));
  await sample(0);
  for(let i=1;i<=rounds;i++){
    mark('victim '+i);
    const proxy=await relay(host);
    try {
      const victim=await connect(browser,proxy,control);
      const id=await victim.check(status);
      assert(!seen.has(id));
      seen.add(id);
      mark('pending GET '+i);
      const pair=await eventually(read,s=>s.inFlight===1,1500);
      assert.equal(pair.opened,seen.size);
      assert.equal(pair.scopes,seen.size);
      assert.equal(pair.closed,i-1);
      assert.equal(pair.disposed,i-1);
      assert.equal(pair.canceled,i-1);
      const start=performance.now();
      proxy.cut();
      await victim.page.close();
      mark('HTTP cancellation '+i);
      if(worker)await eventually(owners,s=>s.cancel===i,1000);
      else await eventually(read,s=>s.canceled===i && s.inFlight===0,1000);
      report.cancelObservedMs.push(Math.round(performance.now()-start));
      assert(report.cancelObservedMs.at(-1)<1000);
      if(sibling){
        mark('sibling progress '+i);
        await sibling.check(status);
        // No driver-entered managed workerd calls while awaiting cleanup.
        if(worker){
          mark('expiry while sibling polls '+i);
          const live=await eventually(owners,s=>s.closed===i && s.disposed===i);
          assert.equal(live.cancel,i);
          assert.equal(live.enqueue,2);
        }
      } else {
        mark('last HTTP owner');
        if(worker){
          report.beforeIdle=await eventually(owners,s=>!s.active && !s.managed && s.cancel===1);
          assert.equal(report.beforeIdle.start,report.beforeIdle.finish);
          assert.equal(report.beforeIdle.queued,0);
          assert.equal(report.beforeIdle.running,0);
          assert.equal(report.beforeIdle.exchanges,0);
          assert.equal(report.beforeIdle.closed,0);
          assert.equal(report.beforeIdle.disposed,0);
        }
        if (lease) {
          mark('bounded live invocation');
          const startLease=performance.now();
          const reply=await call(host,trial==='short'?'/lease?short':'/lease','POST');
          report.lease={status:reply.status,elapsedMs:Math.round(performance.now()-startLease)};
          assert.equal(reply.text,'bound');
          const completed=trial==='wake' && profile!=='wrapped';
          assert.equal(reply.status,completed?200:408);
          assert(report.lease.elapsedMs<(trial==='short'?1000:4500));
          assert.equal((await call(host,'/lease','POST')).status,409);
          report.afterLease=await owners();
          assert.equal(report.afterLease.enqueue,4);
          assert.equal(report.afterLease.stops,Number(completed));
          assert.equal(report.afterLease.disposed,Number(trial==='wake'));
        }
        // Three heartbeat intervals, no traffic to the app or its observer.
        mark('idle');
        await delay(3200);
        if(worker){
          report.afterIdle=await owners();
          assert.deepEqual(report.afterIdle,lease?report.afterLease:report.beforeIdle);
        }
      }
      mark('expiry '+i);
      let reads=0;
      const settled=await eventually(async()=>{reads++;return read()},
        s=>s.closed===i && s.aborted===i && s.disposed===i);
      report.resetToObservationMs.push(Math.round(performance.now()-start));
      if(solo){
        report.readsAfterIdle=reads;
        if(!worker)assert.equal(reads,1);
      }
      assert.equal(settled.inFlight,0);
      assert.equal(settled.canceled,i);
      assert.equal(settled.scopes,seen.size);
      assert.equal((await call(host,victim.tokenPath)).status,404);
      if(sibling)await sibling.check(status);
      await sample(i);
    } finally {await proxy.stop()}
  }
  mark('graceful stop');
  if(sibling){
    await sibling.stop();
    await sibling.page.close();
  }
  const end=await eventually(read,s=>s.closed===seen.size && s.disposed===seen.size &&
    s.aborted===seen.size && s.requests===s.released);
  assert.equal(end.opened,seen.size);
  assert.equal(end.scopes,seen.size);
  assert.equal(end.checks,solo?1:1+3*rounds);
  assert.equal(end.duplicate,0);
  assert.equal(end.requestDuplicate,0);
  assert.equal(end.inFlight,0);
  assert(end.canceled>=rounds);
  if(sibling)assert.equal((await call(host,sibling.tokenPath)).status,404);
  mark('recovery');
  await origin();
  report.afterStop=await sample(null);
  if(linger){
    mark('post-stop weak targets');
    report.linger=[];
    const began=performance.now();
    // Supply further managed turns without creating new SignalR connections.
    for(let i=1;i<=90;i++){
      await delay(500);
      await read();
      if(i%10===0){
        const point=await sample(null);
        report.linger.push({elapsedMs:Math.round(performance.now()-began),...point});
      }
    }
  }
  report.final=await eventually(read,s=>s.requests===s.released);
  if(worker){
    const summary=await eventually(owners,s=>s.active===0 && s.managed===0);
    assert.equal(summary.closed,seen.size);
    assert.equal(summary.disposed,seen.size);
    assert.equal(summary.start,summary.finish);
    assert.equal(summary.retire,0);
    assert.equal(summary.timeout,0);
    assert.equal(summary.queued,0);
    assert.equal(summary.running,0);
    assert.equal(summary.exchanges,0);
    assert.equal(summary.cancel,report.final.canceled);
    if (expiry) {
      assert.equal(summary.starts,seen.size);
      assert.equal(summary.stops,profile==='wrapped'?0:seen.size);
    }
    // Each positive HTTP call enqueues a fetch and a body read, including the optional lease.
    assert.equal(summary.enqueue,lease?6:4);
    report.owners=summary;
  }
  console.log(JSON.stringify(report));
}
async function main(){
  const {managed,call,bundle} = await import('../bound-state/consumer.mjs');
  const {assemblies,version,packageVersion,compatibilityDate,compatibilityFlags} =
    JSON.parse(readFileSync(bundle+'/manifest.json','utf8'));
  assert(assemblies.some(name=>name.startsWith('Microsoft.AspNetCore.SignalR.Core.')));
  assert(!assemblies.some(name=>name.includes('Kestrel')));
  const browser=await chromium.launch({executablePath:process.env.HUB_CHROMIUM});
  try {
    console.log(JSON.stringify({version,packageVersion,compatibilityDate,compatibilityFlags,
      chromium:browser.version(),node:process.version,
      playwright:require('playwright/package.json').version,signalR:require(process.cwd()+'/package/package.json').version}));
    assert(!(linger && expiry));
    const labels=expiry?['plain','node']:linger?['plain']:['Kestrel','plain','node'];
    const scenarios=expiry?['wrapped','first','stock-first'].flatMap(profile=>
      ['idle','short','wake','overlap'].map(name=>profile+'/'+name)):linger?['no-hub-io']:['idle','overlap','no-hub-io'];
    for(const label of labels)for(const scenario of scenarios){
      stage=label+' startup';
      const module=expiry?front+
        "Object.defineProperty(globalThis,'hubProfile',{value:()=>"+JSON.stringify(scenario.split('/')[0])+"});"+
        "Object.defineProperty(globalThis,'observeHubMetrics',{value:(starts,stops)=>Object.assign(stats,{starts,stops})});":front;
      const host=label==='Kestrel'?await native():await managed(gateway,label==='node',module);
      let watchdog;
      try {
        await Promise.race([run(host,label,browser,call,scenario),new Promise((_,reject)=>{
          watchdog=setTimeout(()=>reject(Error('Trial deadline elapsed')),linger?100000:45000);
        })]);
      } finally {clearTimeout(watchdog);await host.stop()}
    }
  } finally {await browser.close()}
}
main().catch(e=>{ console.error('stage',stage,e.name,e.stack?.match(/verify\.cjs:\d+:\d+/)?.[0]); process.exitCode=1; });
