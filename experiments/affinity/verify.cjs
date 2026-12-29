'use strict';
// Loopback synthetic evidence only. Keep grants, connection URLs, IDs and descriptors private.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {setTimeout:sleep} = require('node:timers/promises');
const {chromium} = require('playwright');
const {worker,ring,get,open,click,state,verifyNetwork} = require('../interactive/verify.cjs');

const report = data=>console.log(JSON.stringify(data));
let stage = 'start', live;
const tokenPath = token=>'/_blazor?id='+encodeURIComponent(token);
const slots = ['east','west'];
const uuid = /^[a-f0-9-]{36}$/;
const rss = pid=>Number(/^VmHWM:\s+(\d+) kB$/m.exec(readFileSync('/proc/'+pid+'/status','utf8'))[1]);

async function trial(mode, run) {
  stage = mode+' startup';
  const grants = {east:randomUUID(),west:randomUUID()};
  const host = live = await worker(ring(),true,'interactive',0,{grants,mode});
  host.url = 'http://127.0.0.1:'+host.port;
  const auth = slot=>({authorization:'Bearer '+grants[slot]});
  const scopes = new Set();
  const ids = {};
  async function counts(slot) {
    const start = performance.now();
    const res = await get(host,'/counts',auth(slot));
    assert.equal(res.status,200);
    const [arch,managed,...values] = (await res.text()).split(',');
    const ms = +(performance.now()-start).toFixed(2);
    assert.equal(arch,'Wasm');
    const id = {managed};
    for (const key of ['module','object','app']) id[key] = res.headers.get('x-'+key);
    const scope = res.headers.get('x-scope');
    for (const stamp of [...Object.values(id),scope]) assert.match(stamp,uuid);
    assert.ok(!scopes.has(scope));
    scopes.add(scope);
    assert.deepEqual(id,ids[slot] ??= id);
    assert.match(res.headers.get('x-polls'),/^\d+$/);
    const [opened,closed,entered,exited] = res.headers.get('x-lifecycle').split(',').map(Number);
    return {ms,global:values.map(Number),local:[opened,closed],entered,exited,pending:Number(res.headers.get('x-polls'))};
  }
  try {
    const first = await counts('east');
    assert.deepEqual(first.global,[0,0,0]);
    if (mode === 'per-object') {
      stage = 'duplicate host control';
      for (let i=0;i<2;i++) {
        const second = await get(host,'/counts',auth('west'));
        assert.equal(second.status,503);
        assert.equal(second.headers.get('x-duplicate'),'yes');
        assert.equal(second.headers.get('x-module'),ids.east.module);
        assert.match(second.headers.get('x-object'),uuid);
        assert.notEqual(second.headers.get('x-object'),ids.east.object);
        await second.text();
        await counts('east');
      }
      return report({mode,firstMs:first.ms,duplicateWorkerHost:[503,503],firstStillHealthy:true});
    }
    const second = await counts('west');
    assert.notEqual(ids.east.object,ids.west.object);
    assert.equal(ids.east.module,ids.west.module);
    assert.equal(ids.east.managed,ids.west.managed);
    assert.equal(ids.east.app===ids.west.app,mode==='shared');
    const warm = [];
    for (let i=0;i<12;i++) warm.push((await counts(slots[i%2])).ms);
    warm.sort((a,b)=>a-b);
    await run({host,auth,ids,counts});
    report({mode,addresses:2,moduleStamps:1,managedStaticStamps:1,observedApps:new Set(slots.map(s=>ids[s].app)).size,
      distinctSampledScopes:scopes.size,firstMs:first.ms,secondObjectMs:second.ms,
      alternating12MedianMs:+((warm[5]+warm[6])/2).toFixed(2),workerdPeakRssKiB:rss(host.pid)});
  } finally { await host.stop(); live = null; }
}

const send = (host,path,method,headers)=>fetch(host.url+path,{
  method,headers,signal:AbortSignal.timeout(8000),redirect:'error'});

async function negotiate({host,auth,ids},slot) {
  const res = await send(host,'/_blazor/negotiate?negotiateVersion=1','POST',auth(slot));
  assert.equal(res.status,200);
  assert.equal(res.headers.get('x-object'),ids[slot].object);
  const {connectionToken} = await res.json();
  assert.ok(connectionToken);
  return tokenPath(connectionToken);
}

async function firstPoll({host,auth,ids},path,slot) {
  const poll = await get(host,path,auth(slot));
  assert.equal(poll.status,200);
  assert.equal(poll.headers.get('x-object'),ids[slot].object);
  assert.equal(poll.headers.get('x-app'),ids[slot].app);
  assert.equal(await poll.text(),'');
  const stop = await send(host,path,'DELETE',auth(slot));
  assert.equal(stop.status,202);
  await stop.text();
}

async function reset(test,guard) {
  stage = 'object-only reset';
  const {host,auth,ids,counts} = test;
  const path = await negotiate(test,'east');
  const abort = await send(host,'/_fixture/reset','POST',auth('east'));
  assert.equal(abort.status,500);
  await abort.arrayBuffer();
  const after = await get(host,'/counts',auth('east'));
  assert.equal(after.headers.get('x-module'),ids.east.module);
  const next = after.headers.get('x-object');
  assert.match(next,uuid);
  assert.notEqual(next,ids.east.object);
  assert.notEqual(next,ids.west.object);
  await after.text();
  if (guard) {
    assert.equal(after.status,503);
    assert.equal(after.headers.get('x-stale'),'yes');
    const stale = await get(host,path,auth('east'));
    assert.equal(stale.status,503);
    assert.equal(stale.headers.get('x-object'),next);
    assert.equal(stale.headers.get('x-stale'),'yes');
    assert.equal(stale.headers.has('x-app'),false);
  } else {
    assert.equal(after.status,200);
    ids.east.object = next;
    await counts('east'); // Same managed stamp and app, new incarnation.
    await firstPoll(test,path,'east');
  }
  await counts('west');
  report({mode:guard?'split':'shared',objectRecreated:true,moduleReused:true,
    firstPollWithPreResetToken:guard?503:200,westStillHealthy:true});
}

async function shared(test) {
  stage = 'shared SignalR control';
  // Throwaway connection, never attach a circuit. Which manager can start the first poll?
  await firstPoll(test,await negotiate(test,'east'),'west');
  report({mode:'shared',negotiateEast:200,firstPollWest:200,deleteWest:202});
  await reset(test,false);
}

async function admission(test) {
  const {host,auth,ids,counts} = test;
  stage = 'bounded polls';
  const browser = await chromium.launch({executablePath:process.env.RAZOR_CHROMIUM});
  try {
    const a = await open(browser,host,auth('east'));
    const b = await open(browser,host,auth('east'));
    await Promise.all([click(a,1),click(b,2)]);
    const path = await negotiate(test,'east');
    for (let i=0;i<30 && (await counts('east')).pending!==2;i++) await sleep(30);
    const extra = await get(host,path,auth('east'));
    assert.equal(extra.status,429);
    assert.equal(extra.headers.get('x-object'),ids.east.object);
    assert.equal(extra.headers.get('x-polls'),'2');
    assert.equal(extra.headers.has('x-app'),false);
    await firstPoll(test,await negotiate(test,'west'),'west');
    assert.equal(await a.page.evaluate(()=>Blazor.pauseCircuit()),true);
    await firstPoll(test,path,'east');
    await state(b,2,2);
    assert.equal(await b.page.evaluate(()=>Blazor.pauseCircuit()),true);
    verifyNetwork(a);
    verifyNetwork(b);
    assert.deepEqual((await counts('east')).local,[2,2]);
    assert.deepEqual((await counts('west')).local,[0,0]);
    report({mode:'admission',pollLimit:2,extraEast:429,west:200,retryAfterRelease:200});
  } finally { await browser.close(); }
}

async function split(test) {
  const {host,auth,ids,counts} = test;
  stage = 'front door';
  assert.equal((await get(host,'/counts')).status,401);
  assert.equal((await get(host,'/counts',auth('missing'))).status,401);
  assert.equal((await get(host,'/counts',{...auth('east'),'x-fixture-slot':'west'})).status,403);
  stage = 'wrong first poll and delete';
  const fresh = await negotiate(test,'east');
  for (const method of ['GET','DELETE']) {
    const wrong = await send(host,fresh,method,auth('west'));
    assert.equal(wrong.status,404);
    assert.equal(wrong.headers.get('x-app'),ids.west.app);
    assert.equal(wrong.headers.get('x-object'),ids.west.object);
    await wrong.text();
  }
  await firstPoll(test,fresh,'east');
  report({mode:'split',negotiateEast:200,firstPollWest:404,deleteWest:404,firstPollEast:200});
  const browser = await chromium.launch({executablePath:process.env.RAZOR_CHROMIUM});
  const clients = [];
  try {
    for (const slot of [...slots,...slots]) {
      stage = 'live '+slot+' '+clients.length;
      const client = await open(browser,host,auth(slot));
      clients.push({...client,slot});
      await state(client,0,0);
    }
    assert.equal(new Set(clients.map(c=>c.owner)).size,4);
    assert.ok(clients.every(c=>c.tokens.size===1 && !c.tokens.has(null)));
    assert.equal(new Set(clients.flatMap(c=>[...c.tokens])).size,4);
    stage = 'wrong partitions';
    for (const {slot,tokens} of clients) {
      const wrong = slot==='east' ? 'west' : 'east';
      const poll = await get(host,tokenPath([...tokens][0]),auth(wrong));
      assert.equal(poll.status,404);
      assert.equal(poll.headers.get('x-object'),ids[wrong].object);
      assert.equal(poll.headers.get('x-app'),ids[wrong].app);
      await poll.text();
    }
    stage = 'concurrent renders';
    await Promise.all(clients.map((c,i)=>click(c,i+1)));
    for (const [i,c] of clients.entries()) {
      await state(c,i+1,i+1);
      verifyNetwork(c);
      assert.equal(c.tokens.size,1);
    }
    for (const slot of slots) {
      const sample = await counts(slot);
      assert.deepEqual(sample.global,[4,0,10]);
      assert.deepEqual(sample.local,[2,0]);
    }
    stage = 'circuit closure';
    for (const c of clients) assert.equal(await c.page.evaluate(()=>Blazor.pauseCircuit()),true);
    for (const slot of slots) {
      const sample = await counts(slot);
      assert.deepEqual(sample.global,[4,4,10]);
      assert.deepEqual(sample.local,[2,2]);
    }
    stage = 'same-partition resume';
    const b = clients[1];
    assert.equal(await b.page.evaluate(()=>Blazor.resumeCircuit()),true);
    await state(b,0,2);
    assert.notEqual(await b.page.locator('#owner').innerText(),b.owner);
    await b.page.locator('#scoped').click();
    await state(b,0,3);
    assert.equal(await b.page.evaluate(()=>Blazor.pauseCircuit()),true);
    assert.deepEqual((await counts('west')).local,[3,3]);
    stage = 'cross-partition resume';
    const a = clients[0];
    await a.context.setExtraHTTPHeaders(auth('west'));
    const [negotiation,resumed] = await Promise.all([
      a.page.waitForResponse(r=>new URL(r.url()).pathname==='/_blazor/negotiate'),
      a.page.evaluate(()=>Blazor.resumeCircuit())
    ]);
    assert.equal(resumed,false);
    assert.equal(a.seen.negotiated,2);
    assert.equal(await negotiation.headerValue('x-app'),ids.west.app);
    assert.equal(await negotiation.headerValue('x-object'),ids.west.object);
    for (const c of clients) await c.context.close();
    stage = 'scope drain';
    for (const slot of slots) {
      let sample;
      for (let i=0;i<50;i++) {
        sample = await counts(slot);
        if (sample.entered-sample.exited===1 && sample.pending===0) break;
        await sleep(100);
      }
      assert.deepEqual(sample.global,[5,5,11]);
      assert.deepEqual(sample.local,slot==='east'?[2,2]:[3,3]);
      assert.equal(sample.pending,0);
      assert.equal(sample.entered-sample.exited,1); // Only this /counts request.
    }
    report({mode:'split',browser:browser.version(),frontDoor:[401,401,403],clients:[2,2],
      wrongPolls:[404,404,404,404],independentCounters:[1,2,3,4],closed:[2,3],restored:2,wrongResume:false,scopesDrained:true});
    await reset(test,true);
  } finally { await browser.close(); }
}

async function main() {
  const watchdog = setTimeout(()=>{
    console.error('Affinity deadline at '+stage);
    void live?.stop();
    process.exit(1);
  },120000);
  watchdog.unref();
  await trial('per-object');
  await trial('shared',shared);
  await trial('split',split);
  await trial('admission',admission);
}
main().catch(e=>{
  console.error('Affinity failure at '+stage+' ('+e.name+', '+e.stack?.match(/verify.cjs:\d+/g)+')');
  process.exitCode = 1;
});
