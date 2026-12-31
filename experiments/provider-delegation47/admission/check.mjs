import {recorded,modules} from '../build-identity.mjs';
import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';
const raw=p=>file(new URL(p,import.meta.url));
const sha=p=>createHash('sha256').update(raw(p)).digest('hex');
const size=262144,assembly=recorded('relay','9c6c0eb3-5b60-4cf5-b49f-e1d8da1c04ad');
const names=['id','healthy','fault','cancel','overflow','denied','unknown','range','identity','refill','recover'];
const dataCalls=['healthy','fault','cancel','refill','recover'];
const replies=['id','overflow','denied','unknown','range','identity','fault','cancel','healthy','recover','refill'];
const stages=[
 // Name, producer data calls, managed dispatches, held readers, delivered bodies.
 ['healthy',1,2,['healthy'],0],
 ['fault',2,3,['healthy','fault'],0],
 ['cancel',3,4,['healthy','fault','cancel'],0],
 ['full',3,9,['healthy','fault','cancel'],0],
 ['failed',3,9,['healthy','cancel'],0],
 ['refill',4,10,['healthy','cancel'],1],
 ['canceled',4,10,['healthy'],1],
 ['drained',4,10,[],2],
 ['recovered',5,11,[],3]
];
function trial(r){
 const reset=r.action==='reset';
 assert.equal(r.unreadBefore,true);
 assert.equal(r.unreadAfter,true);
 const statuses={id:200,healthy:200,fault:502,cancel:reset?499:504,overflow:503,denied:403,
   unknown:404,range:416,identity:200,refill:200,recover:200};
 assert.deepEqual(r.final,names.map(id=>{
  const permit=dataCalls.includes(id)||id==='overflow',calls=Number(dataCalls.includes(id));
  const short=['fault','cancel'].includes(id);
  const usedAtFetch=calls?size*({healthy:1,fault:2,cancel:3,refill:3,recover:1}[id]):null;
  const bytes=short?257:calls*size;
  return {id,managed:permit?204:statuses[id],permit:permit?'v7':null,charged:calls*size,
    allocated:calls*size,released:calls*size,usedAtFetch,calls,locks:calls,unlocks:calls,pending:false,bytes,
    reason:id==='cancel'?(reset?'signal':'deadline'):null,duringRead:id==='cancel',status:statuses[id]};
 }));
 assert.deepEqual(r.replies,replies.map(id=>{
  if(id==='cancel'&&r.action!=='connected')return {id,clientAborted:true,socketClosed:true};
  const identity=id==='id'||id==='identity',status=statuses[id];
  const bytes=identity?36:status===200?size:0;
  return {id,status,headers:{
   'cache-control':identity?null:'private, no-store',
   'content-type':identity?'text/plain; charset=utf-8':bytes?'application/octet-stream':null,
   'content-length':String(bytes),'content-range':null,'x-hint':null,'x-local-object':null,'x-object':null
  },bytes,...(identity?{assembly}:{valid:true})};
 }));
 assert.equal(r.snapshots.length,stages.length);
 for(const [index,s] of r.snapshots.entries()){
  const [name,n,starts,owners,delivered]=stages[index];
  const producer=dataCalls.slice(0,n).map(id=>{
   const state=owners.includes(id)?'holding':id==='fault'?'faulted':id==='cancel'?'canceled':'sent';
   return {id,state,go:['healthy','fault'].includes(id)&&state!=='holding',bytes:state==='sent'?size:257};
  });
  const held=owners.map(id=>[id,257]);
  const sdk={mono:1,starts,finishes:starts,retired:0,timeouts:0,transport:'base64-v1',unexpected:0,pending:[0,0,0,0,0]};
  assert.deepEqual(s,{name,capacity:3*size,used:owners.length*size,peak:Math.min(3,n)*size,total:n*size,
    released:(n-owners.length)*size,handedOff:delivered*size,owners,producer,sdk,held});
 }
}
export function check(d){
 assert.match(d.version,/^workerd 2026-12-17\b/);assert.equal(d.date,'2026-01-01');
 assert.deepEqual(d.flags,['new_module_registry','enable_request_signal']);
 const paths=['run.mjs','../bursts/server.mjs','../relay/Program.cs','entry.mjs','source.mjs'];
 assert.deepEqual(d.fixture,Object.fromEntries(paths.map(p=>[p,sha(p)])));
 const manifest=modules('relay');
 assert.equal(manifest.main,'RelayCheck.Worker');assert.equal(manifest.files.length,15);
 assert.deepEqual(d.digests,Object.fromEntries(manifest.files.map(f=>[f.name,f.sha256])));
 assert.deepEqual(d.runs.map(r=>[r.compat,r.action]),[false,true].flatMap(c=>['reset','close','connected'].map(a=>[c,a])));
 d.runs.forEach(trial);
 return true;
}
if(import.meta.main){
 check(JSON.parse(process.argv[2]?file(process.argv[2]):raw('results.json')));
 console.log('Verified 6 trials, 66 managed dispatches, 36 permits, 6 admission refusals and 30 released buffers.');
}
