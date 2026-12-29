import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stats,verify} from './check.mjs';
import {run} from './wave.mjs';
import caller from './caller.mjs';

const [control]=JSON.parse(readFileSync(new URL('../../evidence/private-pressure/local.json',import.meta.url)));
test('local control and failure counterexamples',()=>{
  assert.equal(verify(control).outcome,'PASS');
  for (const [path,value] of [
    ['budget.assembly','-'.repeat(36)],['budget.transferPeak','999999999'],['waveMs',control.first],['isolates',2],['intact',14],['ready','14 15728640 0'],['statuses.1',503],
    ['budget.peak',16777217],['budget.rejected',0],['budget.denied',0],['budget.during',0],
    ['budget.completed',0x7fffffff],['budget.disposed',0x7fffffff],['budget.duplicates',1],
    ['budget.canceled',1],['budget.partial',0],['budget.live',1],['budget.abandoned',1],
    ['dispatch.retires',1],['dispatch.timeouts',1],['dispatch.before',0],['dispatch.during',0],
    ['dispatch.pending.4',1],['dispatch.finishes',34],['dispatch.sends',14],['ms.8',-1]
  ]) {
    const tampered=structuredClone(control);
    const keys=path.split('.'),key=keys.pop();
    keys.reduce((obj,k)=>obj[k],tampered)[key]=value;
    assert.throws(()=>verify(tampered),Error,path);
  }
  assert.throws(()=>stats('1 2 3'),/stats/);
});
test('expired or missing schedule cannot send traffic',async()=>{
  let sends=0,stops=0;
  for (const EXPIRES_MS of [undefined,'junk','0',String(Date.now()-1000)]) {
    await caller.scheduled({noRetry(){stops++;}},{EXPIRES_MS,APP:{fetch(){sends++;}}});
  }
  assert.equal(sends,0);
  assert.equal(stops,4);
});
test('split placement is inconclusive, missing headers fail',async()=>{
  let seq=0;
  const split=await run({APP:{fetch(){
    const headers={'x-isolate':crypto.randomUUID()};
    return new Response('bound-'+seq++,{headers});
  }}});
  assert.equal(split.outcome,'INCONCLUSIVE');
  assert.equal(split.isolates,2);
  assert.equal((await run({APP:{fetch(){return new Response('bound-0');}}})).outcome,'FAIL');
});
test('reject leaked bytes or headers even when denial status is correct',async()=>{
  for (const leak of ['body','header','bom','split']) {
    let releases=0;
    const result=await run({APP:{fetch(url) {
      const headers={'x-isolate':control.isolate};
      const route=new URL(url).pathname;
      const slot=Number(route.split('/')[2]);
      if (route==='/ready') return new Response(control.ready,{headers});
      if (route==='/release') { releases++; return new Response('ok',{headers}); }
      if (slot===24) {
        if (leak==='header') headers['x-partial']='prefix';
        return new Response(leak==='body'||leak==='split'?'prefix':leak==='bom'?new Uint8Array([239,187,191]):null,{headers,status:503});
      }
      if (slot===26 || slot===27) return new Response(null,{headers,status:499});
      if (leak==='split' && slot===28) return new Response(null,{status:421,headers:{'x-isolate':crypto.randomUUID()}});
      if (slot===28) return new Response('dependency',{headers,status:502});
      return new Response(slot>=9 && slot<=23 ? new Uint8Array([1,slot]) : 'bound-'+slot,{headers});
    }}});
    assert.equal(result.outcome,'FAIL');
    assert.equal(result.reason,leak==='header'?'header-leak':'response-24-503');
    assert.equal(releases,1);
  }
});
