import {test} from 'node:test';
import assert from 'node:assert/strict';
import caller from './binding/dispatch.mjs';
import {plan,nested} from './binding/schedule.mjs';
import {inspect,read,local} from './check.mjs';
const a=read('local.json');
test('unmodified application and all saved controls',()=>assert.equal(local(a).length,24));
test('separate and nested plans require identical bodies in identical order',()=>{
 for(const phase of [0,2,4]){
   const shape=p=>plan(p).map(({mode,name,kind,salt})=>[mode,name,kind,salt]);
   assert.deepEqual(shape(phase),shape(phase+1));
   assert.notEqual(nested(phase),nested(phase+1));
 }
});
test('failed children, partial results and altered data do not qualify',()=>{
 const w=structuredClone(a.runs[0].waves[0]);
 w.rows[5]={id:'0-05',error:'call'};
 assert.deepEqual(inspect(w).failures,['0-05']);
 assert.equal(inspect(w).complete,false);
 w.rows.pop();assert.throws(()=>inspect(w));
});
for(const k of ['id','digest','assembly','terminal','pending','pumps','bytes','reader','release','eof','overlap']){
 test('reject altered '+k,()=>{
   const r=structuredClone(a),w=r.runs[1].waves[0],o=w.rows[1],d=o.record[0],j=o.record[1][0];
   ({id:()=>o.id='other',digest:()=>r.digests['app.mjs']='bad',assembly:()=>w.rows[0].record[0][1]='wrong 0 0',
   terminal:()=>d[5]--,pending:()=>d[11][4]++,pumps:()=>d[8]=0,bytes:()=>j[13]--,reader:()=>j[2]='default',
   release:()=>j[7]--,eof:()=>j[9]--,overlap:()=>o.active=[1,2]})[k]();
   assert.throws(()=>local(r));
 });
}
test('8 valid slots, 2 durable observations, no retries or late work',async()=>{
 const raw=console.log,now=Date.now(),out=[],seen=[];
 try{
   console.log=x=>out.push(JSON.parse(x.slice('BURST47='.length)));
   for(const p of [-1,0,1,2,3,4,5,6,7,8,9]){
     let stopped=0;
     const env={START_MS:String(now-p*60000),APP:{fetch:async u=>{
       seen.push(new URL(u).pathname);throw Error('fake call');
     }},JOBS_TEST:{fetch:async u=>{seen.push(new URL(u).pathname);return Response.json({alive:true});}}};
     await caller.scheduled({scheduledTime:now,noRetry(){stopped++;}},env);
     assert.equal(stopped,1);
   }
 }finally{console.log=raw}
 assert.deepEqual(out.map(r=>r.phase),[0,1,2,3,4,5,6,7]);
 assert.deepEqual(seen.slice(-2),['/begin','/inspect']);
 assert.equal(seen.length,3+24+2);
});
