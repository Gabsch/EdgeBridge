import {inspect,read as rehearsal} from '../export47/check.mjs';
import {verify,producer} from '../pressure47/verify.mjs';
import {modes} from '../export47/binding/plan.mjs';
import {readFileSync as file} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const raw=p=>file(new URL(p,import.meta.url));
export const load=()=>JSON.parse(raw('evidence.json'));
export const digest=p=>createHash('sha256').update(raw(p)).digest('hex');
const match=(events,key)=>{const a=events.filter(e=>e.operation===key);return a.length===1?a[0]:null};
const success=(e,status=200)=>!!e&&e.outcome==='ok'&&e.exceptions===0&&e.truncated===false&&e.status===status;
const positive=t=>typeof t==='number'&&Number.isFinite(t)&&t>=0;
export function provenance(h){
 assert.equal(h.provider,'Cloudflare Workers');assert.equal(h.entry,'scheduled');
 assert.equal(h.source,'d72ad421059ff41e83bc316c015381cfd292b53d');
 assert.equal(h.date,'2026-01-01');assert.deepEqual(h.flags,['new_module_registry','enable_request_signal']);
 for(const k of ['cleanupVerified','observersAgree','versionsMatched','urlsDisabled'])assert.equal(h[k],true);
 assert.deepEqual(h.waves.map(w=>w.phase),[0,1,2,3,4,5,6,7,8]);
 assert.deepEqual(h.events.caller.map(e=>e.operation).sort(),h.waves.map(w=>'scheduled/'+w.phase));
 assert.deepEqual(h.schedule.map(slot=>slot.phase), h.waves.map(w=>w.phase));
 const offsets=new Set();
 for(const slot of h.schedule){
   const {offsetMs,eventLagMs}=slot;
   assert(Number.isSafeInteger(offsetMs)&&offsetMs>=0&&offsetMs<60000);
   assert(Number.isSafeInteger(eventLagMs)&&Math.abs(eventLagMs)<60000);
   assert(offsetMs+eventLagMs>=-3000&&offsetMs+eventLagMs<=150000);
   offsets.add(offsetMs);
 }
 assert.equal(offsets.size,1);
 const local=rehearsal();
 const names={origin:'source.mjs',app:'entry.mjs reader.mjs ordinary.mjs cases.mjs base-cases.mjs',producer:'source.mjs',pressure:'entry.mjs scenario.mjs',caller:'dispatch.mjs caller.mjs plan.mjs wave.mjs'};
 for(const k of ['events','moduleHashes'])assert.deepEqual(Object.keys(h[k]).sort(),Object.keys(names).sort());
 for(const [role,list] of Object.entries(names)){
   const prefix=['producer','pressure'].includes(role)?'../pressure47/':'../export47/binding/';
   const expected=Object.fromEntries(list.split(' ').map(m=>[m,digest(m==='dispatch.mjs'?'dispatch.mjs':prefix+m)]));
   if(['app','pressure'].includes(role))Object.assign(expected,local.digests);
   assert.deepEqual(h.moduleHashes[role],expected);
   for(const e of h.events[role])for(const field of ['cpuMs','wallMs'])assert(e[field]===null||positive(e[field]));
 }
}
export function median(a){
 if(!a.length)return null;
 assert(a.every(positive));
 const s=[...a].sort((a,b)=>a-b);
 return (s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2;
}
export function compare(h){
 provenance(h);
 const diagnostics=[],batches=[],pairs=[];
 for(const w of h.waves.slice(0,8)){
  const batch=inspect(w);
  const c=match(h.events.caller,'scheduled/'+w.phase);
  const goodWave=success(c,null)&&batch.complete;
  const rows=batch.rows.map(r=>{
   const app=match(h.events.app,r.mode+'/'+r.kind+'/'+r.id);
   const origin=match(h.events.origin,r.kind+'/'+r.id);
   const warm=r.lane==='timed'&&r.prior.includes(r.mode);
   const item={id:r.id,phase:w.phase,kind:r.kind,mode:r.mode,lane:r.lane,round:r.round,instance:r.instance,dispatch:r.starts,firstUse:r.firstUse,warm,
    ok:r.verified,notes:r.notes.join('|'),status:r.status,eof:r.complete,bytes:r.bytes,valid:r.valid,chunks:r.chunks,headersMs:r.headersMs,firstMs:r.firstMs,totalMs:r.totalMs,
    managedStatus:r.managed,originCalls:r.calls,managedBytes:r.pulls,blocks:r.reads,pumps:r.pumps,managedAlloc:r.delta,
    app:app?.outcome??null,appCpu:app?.cpuMs??null,appWall:app?.wallMs??null,origin:origin?.outcome??null,originCpu:origin?.cpuMs??null,originWall:origin?.wallMs??null,
    appStatus:app?.status??null,originStatus:origin?.status??null,appMatched:success(app,r.status),originMatched:r.calls===0?null:success(origin,r.kind==='down'?503:200),allWarm:w.phase<4&&r.prior.length===4};
   diagnostics.push(item);
   return item;
  });
  batches.push({phase:w.phase,expected:rows.length,verified:batch.verified,complete:goodWave,failures:batch.failures,issues:batch.issues,instances:new Set(rows.map(r=>r.instance).filter(i=>i>0)).size,wallMs:c?.wallMs??null,cpuMs:c?.cpuMs??null});
  if(w.phase>=4)continue;
  for(const round of new Set(rows.filter(r=>r.lane==='timed').map(r=>r.round))){
   const group=rows.filter(r=>r.lane==='timed'&&r.round===round);
   const buffer=group.find(r=>r.mode==='buffer');
   for(const baseline of ['stock','window','direct']){
    const ref=group.find(r=>r.mode===baseline);
    const reason=!goodWave?'wave':ref.instance!==buffer.instance?'different instance':!ref.allWarm||!buffer.allWarm?'warm-up':null;
    const valid=!reason,app=valid&&ref.appMatched&&buffer.appMatched,origin=valid&&ref.originMatched&&buffer.originMatched;
    function values(k,ok){return ok&&positive(ref[k])&&positive(buffer[k])?[ref[k],buffer[k]]:null}
    pairs.push({phase:w.phase,kind:ref.kind,round,baseline,ref:ref.id,buffer:buffer.id,reason,totalMs:values('totalMs',valid),firstMs:values('firstMs',valid),
     appWall:values('appWall',app),appCpu:values('appCpu',app),originCpu:values('originCpu',origin)});
   }
  }
 }
 const metrics=[];
 for(const kind of ['fixed','chunks'])for(const baseline of ['stock','window','direct'])for(const clock of ['totalMs','firstMs','appWall','appCpu','originCpu']){
  const rows=pairs.filter(p=>p.kind===kind&&p.baseline===baseline&&p[clock]).map(p=>p[clock]);
  const a=median(rows.map(r=>r[0])),b=median(rows.map(r=>r[1]));
  metrics.push({kind,baseline,clock,n:rows.length,baselineMedian:a,bufferMedian:b,wins:rows.filter(r=>r[0]>r[1]).length,
    ratio:b>0?+(a/b).toFixed(2):null,reductionPercent:a>0?+(100*(1-b/a)).toFixed(1):null});
 }
 const pressure={result:null,producer:{},producerOutcomes:{},appEvent:match(h.events.pressure,'pressure')};
 pressure.appMatched=success(pressure.appEvent);
 const p=h.waves[8];
 try{assert.equal(p.status,200);assert(success(match(h.events.caller,'scheduled/8'),null));pressure.result=verify(p.payload)}catch{}
 for(const id of ['healthy','fault','cancel','deadline','refill','recover']){
  const path='data/'+id;
  const event=match(h.events.producer,path);
  pressure.producerOutcomes[id]=event?.outcome??null;
  try{assert.equal(event.observations.length,1);pressure.producer[id]=producer(path,event.observations[0]);}catch{pressure.producer[id]=null;}
 }
 return {diagnostics,batches,pairs,metrics,pressure};
}
export function csv(rows){
 const field=v=>{if(typeof v==='number'){assert(Number.isFinite(v));return String(v)}const s=String(v??'');assert(!/^[=+@-]|[\r\n,"]/.test(s));return s};
 return [Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.map(field).join(',')).join('\n')+'\n';
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const a=compare(load());
 if(process.argv[2]==='--csv')process.stdout.write(csv(a.diagnostics));
 else{console.table(a.batches);console.table(a.metrics.filter(m=>m.baseline==='stock'));console.log(a.pressure);}
}
