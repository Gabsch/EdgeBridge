import {recorded,modules} from '../build-identity.mjs';
import {plan,unpack,phases,nested} from './binding/schedule.mjs';
import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
export const read=p=>JSON.parse(file(new URL(p,import.meta.url)));
export const hash=p=>createHash('sha256').update(file(new URL(p,import.meta.url))).digest('hex');
export const asm=recorded('reader','965ce70c-4077-4df4-950e-ab4d1dcf9fad');
export function managed(text){
 const [name,salt,chunk,outcome,status,length,received,reads,largest,errors,waiting,allocated]=text.split(' ');
 assert.equal(text.split(' ').length,12);
 return {name,salt:+salt,chunk:+chunk,outcome,status:+status,length:+length,received:+received,reads:+reads,largest:+largest,errors:+errors,waiting:+waiting,allocated:+allocated};
}
export function checkRow(o,s){
 assert.equal(o.id,s.id);
 assert(!o.error&&Number.isInteger(o.elapsed)&&o.elapsed>=0&&Number.isInteger(o.instance)&&o.instance>0);
 const d=unpack(o.record);
 assert.equal(d.status,200);
 assert.equal(d.mode,s.mode);
 assert.equal(d.mono,1);
 assert.equal(d.selected,'base64-v1');
 assert.equal(d.timeouts+d.retired,0);
 assert(d.pumps>0&&d.starts>=d.finishes&&d.finishes>0);
 assert.deepEqual(o.active,[1,1]);
 assert.deepEqual(d.pending,[0,0,0,0,0]);
 assert.equal(d.starts,d.finishes);
 if(s.kind==='identity'){
   const [id,a,b]=d.text.split(' ');
   assert.equal(id,asm);assert.equal(a,b);assert.equal(d.rows.length,0);return;
 }
 const m=managed(d.text);
 const n=262144;
 assert.equal(m.name,s.name);assert.equal(m.salt,s.salt);assert.equal(m.chunk,4096);
 assert.equal(m.outcome,'eof');assert.equal(m.status,200);
 assert.equal(m.length,n);assert.equal(m.received,n);
 assert.equal(m.errors+m.waiting,0);
 assert(m.largest>0&&m.largest<=4096&&m.allocated>=0&&m.reads>=Math.ceil(n/m.largest)&&m.reads<=n);
 assert.equal(d.rows.length,1);
 const j=d.rows[0],larger=s.mode==='declared';
 assert.equal(j.name,s.name+'/'+s.salt);
 assert.equal(j.sends,1);assert.equal(j.inFlight,0);
 assert.equal(j.headers,1);assert.equal(j.pulled,m.received);
 assert.equal(j.length,String(n));assert.equal(j.reader,larger?'byob':'default');
 assert.equal(j.locked,j.unlocked);assert.equal(j.locked,1+j.tailSwitches);
 assert.equal(j.tailSwitches,Number(larger));assert.equal(j.eof,1);
 assert.equal(j.assigned,larger?32768:0);assert.equal(j.readErrors+j.tailErrors+j.cancels,0);
 assert(j.maxChunk>=m.largest&&j.maxChunk<=n&&j.reads-1>=Math.ceil(n/j.maxChunk));
}
export function inspect(w){
 const steps=plan(w.phase),last=new Map(),failures=[];
 if(w.error)return {phase:w.phase,complete:false,failures:['outer'],verified:0};
 assert.deepEqual(w.rows.map(o=>o.id),steps.map(s=>s.id));
 if(nested(w.phase))assert(Number.isSafeInteger(w.outer)&&w.outer>=0);
 else assert.equal(w.outer,undefined);
 for(const [i,o] of w.rows.entries()){
  if(o.error){failures.push(o.id);continue;}
  checkRow(o,steps[i]);
  const d=unpack(o.record);
  const old=last.get(o.instance);
  if(old!==undefined&&failures.length===0)assert.equal(d.starts,old+1);
  last.set(o.instance,d.starts);
 }
 return {phase:w.phase,complete:!failures.length,failures,verified:steps.length-failures.length,markers:last.size};
}
export function local(data){
 const m=modules('reader');
 assert.equal(data.version.split('\n')[0],'workerd 2026-12-17');
 assert.equal(data.date,'2026-01-01');
 assert.deepEqual(data.flags,['new_module_registry','enable_request_signal']);
 assert.equal(m.files.length,15);
 assert.deepEqual(data.digests,Object.fromEntries(m.files.map(f=>[f.name,f.sha256])));
 assert.deepEqual(Object.keys(data.fixture).sort(),["base-cases.mjs", "caller.mjs", "cases.mjs", "entry.mjs", "front.mjs", "ordinary.mjs", "origin.mjs", "reader.mjs", "schedule.mjs", "wave.mjs"]);
 for(const [name,digest] of Object.entries(data.fixture))assert.equal(hash('binding/'+name),digest);
 assert.deepEqual(data.runs.map(r=>[r.compat,r.reverse]),[[false,false],[false,true],[true,false],[true,true]]);
 const rows=[];
 for(const r of data.runs){
   let count=0,bodies=0;
   assert.deepEqual(r.waves.map(w=>w.phase),r.reverse?[...phases].reverse():phases);
   for(const w of r.waves){
     const result=inspect(w);
     assert(result.complete&&result.markers===1);
     assert(w.elapsedUs>0&&w.cpuTicks>0&&data.hz>0);
     for(const [i,o] of w.rows.entries()){
       const s=plan(w.phase)[i],d=unpack(o.record);
       assert.equal(d.starts,++count);
       if(s.kind==='identity'){
         assert.equal(d.text,asm+' '+bodies+' '+bodies);
       }else{
         bodies++;
         const j=d.rows[0],fragment=s.name==='fixedFragments';
         assert.equal(j.reads-1,fragment?256:s.mode==='declared'?8:64);
         assert.equal(managed(d.text).reads,fragment?256:64);
       }
     }
     rows.push({run:data.runs.indexOf(r),phase:w.phase,nested:nested(w.phase),first:count===8,cpuMs:1000*w.cpuTicks/data.hz,elapsedMs:w.elapsedUs/1000});
   }
 }
 return rows;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const rows=local(process.argv[2]?JSON.parse(file(process.argv[2])):read('local.json'));
 console.table(rows);
 console.log('Verified 24 waves, 192 checked dispatches and 144 complete 256 KiB bodies.');
}
