import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compare,csv,median,digest} from './analyze.mjs';
import {read,inspect} from '../export47/check.mjs';
import {readFileSync as file} from 'node:fs';
// Exercise the analytics without a provider. All event times here are dummy inputs.
function fixture(){
 const x=read(),w=x.runs[0].waves;
 const p=JSON.parse(file(new URL('../pressure47/local.json',import.meta.url))).runs[0];
 const events={app:[],origin:[],caller:[],pressure:[],producer:[]};
 const event=(operation,status,cpuMs=10)=>({operation,outcome:'ok',wallMs:15,cpuMs,status,truncated:false,exceptions:0});
 for(const v of w){
   events.caller.push(event('scheduled/'+v.phase,null));
   for(const r of inspect(v).rows){
    events.app.push(event(r.mode+'/'+r.kind+'/'+r.id,r.status,r.mode==='buffer'?4:12));
    if(r.calls)events.origin.push(event(r.kind+'/'+r.id,r.kind==='down'?503:200));
   }
 }
 events.caller.push(event('scheduled/8',null));
 const ids=['healthy','fault','cancel','deadline','refill','recover'];
 for(const [i,id] of ids.entries())events.producer.push({...event('data/'+id,200),observations:[[2,262144,0,1],[3,257,0,1],[4,257,1,1],[5,257,1,1],[1,262144,0,0],[1,262144,0,0]].slice(i,i+1)});
 const mod=(pre,names)=>Object.fromEntries(names.split(' ').map(m=>[m,digest(m==='dispatch.mjs'?m:pre+m)]));
 const ex=(names)=>mod('../export47/binding/',names);
 const press=names=>mod('../pressure47/',names);
 const moduleHashes={origin:ex('source.mjs'),app:{...ex('entry.mjs reader.mjs ordinary.mjs cases.mjs base-cases.mjs'),...x.digests},pressure:{...press('entry.mjs scenario.mjs'),...x.digests},producer:press('source.mjs'),caller:ex('dispatch.mjs caller.mjs plan.mjs wave.mjs')};
 return {source:'d72ad421059ff41e83bc316c015381cfd292b53d',date:x.date,flags:x.flags,provider:'Cloudflare Workers',entry:'scheduled',events,moduleHashes,
 schedule:Array.from({length:9},(_,phase)=>({phase,offsetMs:0,eventLagMs:500})),cleanupVerified:true,observersAgree:true,versionsMatched:true,urlsDisabled:true,waves:[...w,{phase:8,payload:p.packet,status:200}]};
}
const base=fixture(),copy=()=>structuredClone(base);
test('synthetic event joins and pressure are independent',()=>{
 const a=compare(base);assert.equal(a.pairs.length,24);assert.equal(a.diagnostics.length,108);
 assert(a.metrics.every(m=>m.n===4));assert.equal(a.metrics.find(m=>m.clock==='appCpu').ratio,3);
 assert.equal(a.pressure.result.peakStagingBytes,786432);assert(Object.values(a.pressure.producer).every(Boolean));
});
test('no clocks available cannot produce a ratio',()=>{
 const t=copy();t.events.app=[];const a=compare(t);
 assert(a.metrics.filter(m=>m.clock==='appCpu').every(m=>m.n===0&&m.ratio===null));
 assert(a.metrics.filter(m=>m.clock==='totalMs').every(m=>m.n===4));
});
test('duplicate events are ambiguous',()=>{
 const t=copy();t.events.app.push(...structuredClone(t.events.app));assert(compare(t).pairs.every(p=>!p.appWall));
});
test('incomplete wave excludes both rounds',()=>{
 const t=copy();t.waves[0].rows.pop();const a=compare(t);
 assert.equal(a.diagnostics.length,108);assert(a.pairs.filter(p=>p.phase===0).every(p=>p.reason==='wave'&&p.totalMs===null));
});
test('replaced app requires new warmup',()=>{
 const t=copy();for(const r of t.waves[0].rows.slice(5))r[16]=2;
 assert(compare(t).pairs.filter(p=>p.phase===0).some(p=>p.reason==='warm-up'));
});
test('matching stock and buffer on different instances cannot form an eligible pair',()=>{
 const t=copy();for(const r of t.waves[0].rows.slice(7))r[16]=2;
 assert(compare(t).pairs.some(p=>p.reason==='different instance'));
});
test('uncertain producer cannot invalidate app evidence or earn a cancel verdict',()=>{
 const t=copy();t.events.producer[2].observations=[[5,257,0,1]];
 const a=compare(t);assert(a.pressure.result);assert.equal(a.pressure.producer.cancel,null);
});
test('staging residual invalidates pressure alone',()=>{
 const t=copy();t.waves[8].payload.snapshots.at(-1)[0]=1;const a=compare(t);
 assert.equal(a.pressure.result,null);assert(a.metrics.every(m=>m.n===4));
});
for(const k of ['cleanupVerified','observersAgree','versionsMatched','urlsDisabled']){
 test('requires '+k,()=>{const t=copy();delete t[k];assert.throws(()=>compare(t))});
}
test('rejects changed app',()=>{const t=copy();t.moduleHashes.app['entry.mjs']='changed';assert.throws(()=>compare(t))});
test('rejects duplicate minute',()=>{const t=copy();t.waves[5].phase=4;assert.throws(()=>compare(t))});
test('no division by a rounded zero',()=>{
 const t=copy();t.events.app.forEach(e=>e.cpuMs=0);assert(compare(t).metrics.filter(m=>m.clock==='appCpu').every(m=>m.ratio===null));
});
test('median and CSV hygiene',()=>{
 assert.equal(median([]),null);assert.equal(median([0,5]),2.5);
 assert.throws(()=>median([null,1]));assert.throws(()=>csv([{id:'=SUM(A1)'}]));assert.doesNotThrow(()=>csv([{id:-1}]));
});
test('source unavailable is expected only on down control',()=>{
 const a=compare(base).diagnostics;
 const controls=a.filter(r=>r.kind==='down');
 assert.equal(controls.length,4);assert(controls.every(r=>r.originMatched&&r.originStatus===503&&r.status===502));
 assert(a.filter(r=>r.kind==='deny').every(r=>r.originMatched===null));
});
test('a producer log, an application event and an app packet have separate verdicts',()=>{
 const t=copy();t.events.producer[2].outcome='canceled';
 let a=compare(t).pressure;
 assert.equal(a.appMatched,false);assert(a.result);assert(a.producer.cancel);assert.equal(a.producerOutcomes.cancel,'canceled');
 t.events.pressure.push({...t.events.app[0],operation:'pressure',status:200});
 assert(compare(t).pressure.appMatched);
 t.events.pressure.push(t.events.pressure[0]);assert(!compare(t).pressure.appMatched);
});
for(const k of ['exceptions','truncated']){
 test('incomplete app event drops provider clocks only when missing '+k,()=>{
   const t=copy();
   for(const e of t.events.app) delete e[k];
   const a=compare(t);
   assert(a.pairs.every(p=>!p.appWall&&!p.appCpu&&p.totalMs&&p.firstMs&&p.originCpu));
 });
}
test('a consistent second offset keeps all minute slots aligned',()=>{
 const t=copy();t.schedule.forEach(s=>s.offsetMs=25000);
 assert.deepEqual(compare(t).metrics,compare(base).metrics);
});
test('rejects offsets that move a report outside the expected minute',()=>{
 for(const bad of [-1,60000,25000.5]){
   const t=copy();t.schedule.forEach(s=>s.offsetMs=bad);assert.throws(()=>compare(t));
 }
});
test('rejects irregular spacing, duplicated slot, invalid delay or missing slot',()=>{
 for(const damage of [a=>a[1].offsetMs=1000,a=>a[1].phase=0,a=>a[1].eventLagMs=60000,a=>a.pop()]){
   const t=copy();damage(t.schedule);assert.throws(()=>compare(t));
 }
});
