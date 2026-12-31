import {plan,nested,unpack} from '../bursts/binding/schedule.mjs';
import {inspect,hash,read,managed} from '../bursts/check.mjs';
import {verify,verifyProbes} from '../wake/verify.mjs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
export const load=()=>read('../hosted/evidence.json');
const names={dependency:'origin.mjs schedule.mjs cases.mjs base-cases.mjs',app:'entry.mjs front.mjs reader.mjs ordinary.mjs wave.mjs schedule.mjs cases.mjs base-cases.mjs',
  brain:'brain.mjs',roles:'roles.mjs',caller:'dispatch.mjs caller.mjs wave.mjs schedule.mjs'};
export function provenance(h){
 assert.equal(h.provider,'Cloudflare Workers');
 assert.equal(h.entry,'scheduled');
 assert.equal(h.captureDate,'2026-12-31');
 assert.equal(h.clock,'relative-ms');
 assert.equal(h.observers,'two matching reports per phase');
 for(const k of ['events','moduleHashes'])assert.deepEqual(Object.keys(h[k]).sort(),Object.keys(names).sort());
 assert.equal(h.source,'d72ad421059ff41e83bc316c015381cfd292b53d');
 assert.equal(h.date,'2026-01-01');
 assert.deepEqual(h.flags,['new_module_registry','enable_request_signal']);
 assert.deepEqual(h.waves.map(x=>x.phase),[0,1,2,3,4,5,6,7]);
 assert.deepEqual(h.events.caller.map(o=>o.operation).sort(),h.waves.map(w=>'scheduled/'+w.phase));
 for(const c of h.events.caller)assert(c.outcome==='ok'&&!c.truncated&&!c.exceptions);
 for(const key of ['observersAgree','versionsMatched'])assert.equal(h[key],true);
 for(const [role,list] of Object.entries(names)){
   const prefix=['brain','roles'].includes(role)?'../wake/':'binding/';
   const expected=Object.fromEntries(list.split(' ').map(n=>[n,hash(prefix+n)]));
   const b=role==='brain'?'alarm':role==='app'?'reader':null;
   if(b){
     const m=read('../builds/'+b+'.json');
     assert.equal(m.files.length,b==='reader'?15:13);
     for(const f of m.files){
       expected[f.name]=f.sha256;
     }
   }
   assert.deepEqual(h.moduleHashes[role],expected);
 }
}
export function analyze(h){
 provenance(h);
 const diagnostics=[],batches=[],pairs=[];
 for(const w of h.waves.slice(0,6)){
   const phase=w.phase,check=inspect(w),kind=['Contiguous','Fragmented','Mixed'][Math.floor(phase/2)],route=nested(phase)?'Nested':'Separate';
   const first=diagnostics.length,history=new Map();
   const batch={phase,kind,route,verified:check.verified,complete:check.complete,markers:check.markers??null,
      callerWall:h.events.caller.find(c=>c.operation==='scheduled/'+phase)?.wallMs??null,outer:w.outer??null};
   for(const [i,s] of plan(phase).entries()){
     const o=w.error?undefined:w.rows?.[i];
     const app=h.events.app.filter(e=>e.operation==='step/'+s.id);
     const dep=h.events.dependency.filter(e=>e.operation===s.name+'/'+s.salt+'/'+s.id);
     const ev=app.length===1?app[0]:null;
     const valid=!!o&&!o.error&&!w.error;
     const matched=valid&&ev?.outcome==='ok'&&!ev.exceptions&&ev.status===200&&!ev.truncated&&ev.nested===nested(phase);
     const record=valid?unpack(o.record):null;
     const body=record?.rows[0];
     const m=body?managed(record.text):null;
     const prior=history.get(o?.instance)??new Set();
     const timed=s.kind==='timed';
     diagnostics.push({id:'step/'+s.id,phase,route,kind:s.kind,body:s.name,mode:s.mode,
       result:valid?'verified':o?.error??w.error??'no report',marker:o?.instance??null,counter:record?.starts??null,
       warm:timed&&prior.size===2,callerMs:o?.elapsed??null,
       bytes:body?.pulled??null,blocks:body?body.reads-body.eof:null,reads:m?.reads??null,allocated:m?.allocated??null,
       pumps:record?.pumps??null,events:app.length,provider:ev?.outcome??null,cpuMs:ev?.cpuMs??null,wallMs:ev?.wallMs??null,
       matched:!!matched,originEvents:dep.length,origin:dep.length===1?dep[0].outcome:null});
     if(body){prior.add(s.mode);history.set(o.instance,prior);}
   }
   const rows=diagnostics.slice(first);
   batch.cpuFailures=rows.filter(r=>r.provider==='exceededCpu').length;
   batch.failedUnknown=rows.filter(r=>r.result!=='verified'&&!r.provider).length;
   batch.appEvents=rows.filter(r=>r.events===1).length;
   batch.final=rows.at(-1).result;
   batches.push(batch);
   for(const indices of [[3,4],[6,5]]){
     const [a,b]=indices.map(i=>rows[i]);
     assert(a.mode==='default'&&b.mode==='declared'&&a.body===b.body);
     const eligible=batch.complete&&a.marker===b.marker&&a.warm&&b.warm;
     const wall=eligible&&a.matched&&b.matched&&a.wallMs!=null&&b.wallMs!=null;
     const cpu=eligible&&a.matched&&b.matched&&a.cpuMs!=null&&b.cpuMs!=null;
     pairs.push({phase,route,body:a.body,stock:a.id,candidate:b.id,eligible,cpu,
       elapsedMs:eligible?[a.callerMs,b.callerMs]:null,wallMs:wall?[a.wallMs,b.wallMs]:null,cpuMs:cpu?[a.cpuMs,b.cpuMs]:null});
   }
 }
 const [a,b]=h.waves.slice(6);
 const durable={};
 try{assert.deepEqual([a.status,b.status],[200,200]);durable.job=verify(a.payload,b.payload);}catch{durable.job=null}
 try{assert.deepEqual([a.status,b.status],[200,200]);durable.probes=verifyProbes(a.payload,b.payload);}catch{durable.probes=null}
 return {batches,diagnostics,pairs,durable};
}
export function csv(rows){
 const field=x=>{const s=String(x??'');assert(!/^[=+@-]|[\r\n,"]/.test(s));return s;};
 return [Object.keys(rows[0]),...rows.map(r=>Object.values(r))].map(r=>r.map(field).join(',')).join('\n')+'\n';
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const a=analyze(load());
 if(process.argv[2]==='--csv')process.stdout.write(csv(a.diagnostics));
 else {
   console.table(a.batches);
   console.table(a.pairs);
   console.log(JSON.stringify(a.durable,null,2));
   if(!a.durable.job||!a.durable.probes)console.log('An incomplete durable check is inconclusive.');
 }
}
