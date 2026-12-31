import {recorded,verifyDigests} from '../build-identity.mjs';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {bindings,batches,plan} from './plan.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
export const read=()=>JSON.parse(file(new URL('results.json',import.meta.url)));
export function check(r){
 assert.equal(r.version,'workerd 2026-12-17');
 assert.equal(r.date,'2026-01-01');
 assert.deepEqual(r.flags,['new_module_registry','enable_request_signal']);
 verifyDigests('reader',r.digests);
 const source=['target.mjs','provider.mjs','caller.mjs','plan.mjs','Program.cs','run.mjs'];
 assert.deepEqual(r.fixture,Object.fromEntries(source.map(k=>[k,sha(file(new URL(k,import.meta.url)))])));
 assert.deepEqual(r.runs.map(x=>x.compat),[false,true]);
 return r.runs.map(({rows,compat})=>{
  assert.equal(rows.length,24);
  let fixedWrong=0,checked=0,rejected=0,dispatch=0,sends=0,through=0;
  const order=[];
  for(const [i,s] of plan.entries()){
   const row=rows[i],d=row.data,p=bindings[s.binding];
   assert.deepEqual([row.i,row.batch,row.binding,row.hint],[i,batches.findIndex(([a,b])=>i>=a&&i<b),s.binding,p?.slot==='blue'?'green':'blue']);
   assert(Number.isSafeInteger(row.elapsedMs)&&row.elapsedMs>=0);
   assert.equal(d.hostStarts,i===0?0:1);
   assert.equal(d.transport,i===0?null:'base64-v1');
   assert.deepEqual([d.timeouts,d.retired],[0,0]);
   assert.equal(row.serviceStatus,s.denied?503:200);
   if(s.denied){
    rejected++;
    assert.equal(d.error,'configuration');
    assert.equal(d.calls,undefined);
    assert.equal(d.text,undefined);
   }else{
    dispatch++;
    assert.deepEqual([d.status,d.expected,d.policy],[200,p.slot,p.policy]);
    assert.deepEqual([d.atEntry,d.atExit],s.sibling?[2,2]:[1,1]);
    assert(d.begin<d.end&&d.begin>through);
    order.push(d.begin,d.end);
    if(!s.hold)through=s.sibling?rows[i-1].data.end:d.end;
    if(s.identity){
     assert.deepEqual(d.calls,[]);
     assert.equal(d.text,recorded('reader','965ce70c-4077-4df4-950e-ab4d1dcf9fad')+' '+sends+' '+sends);
    }else{
     sends++;
     assert.equal(d.calls.length,1);
     const call=d.calls[0],name=s.hold?'during':'fixed';
     const wrong=p.policy==='crossed',control=p.policy==='control';
     assert.equal(call.path,'/'+name+'/'+s.salt);
     assert.equal(call.seen,control||wrong?'blue':p.slot);
     assert.equal(call.refused,wrong?true:undefined);
     assert(d.begin<call.begin&&call.begin<call.headers&&call.headers<d.end);
     order.push(call.begin,call.headers);
     assert.equal(call.aborted,!!s.hold||wrong);
     if(call.aborted){
       assert(call.headers<call.abortOrder&&call.abortOrder<d.end);
       order.push(call.abortOrder);
     }else assert.equal(call.abortOrder,undefined);
     if(control&&call.seen!==p.slot)fixedWrong++;
     if(!control&&!wrong)checked++;
     const parsed=d.text.split(' ');
     assert.equal(parsed.length,12);
     assert(Number.isSafeInteger(+parsed[11])&&+parsed[11]>0);
     const expected=wrong?'http-error 0 -1 0 0 0 0 0':s.hold?
       'canceled 200 4097 257 1 257 0 1':'eof 200 4097 4097 2 4096 0 0';
     assert.equal(parsed.slice(0,11).join(' '),name+' '+s.salt+' 4096 '+expected);
     if(s.hold){
       const sib=rows[i+1].data;
       assert(d.expected!==sib.expected&&d.begin<sib.begin&&call.headers<sib.end&&sib.end<call.abortOrder);
       assert.equal(sib.pending[4],1);
     }
    }
   }
   assert.deepEqual([d.started,d.finished,d.attempts],
    [dispatch+Number(!!s.hold),dispatch+Number(!!s.hold)-Number(!!s.sibling),sends+Number(!!s.hold)]);
   if(!s.sibling)assert.deepEqual(d.pending,i===0?null:[0,0,0,0,0]);
  }
  assert.deepEqual(order.sort((a,b)=>a-b),Array.from({length:71},(_,i)=>i+1));
  assert.deepEqual([fixedWrong,checked,rejected,dispatch,sends],[2,11,6,18,16]);
  return {compat,fixedWrong,checked,rejected,dispatch,sends};
 });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
 console.table(check(process.argv[2]?JSON.parse(file(process.argv[2])):read()));
