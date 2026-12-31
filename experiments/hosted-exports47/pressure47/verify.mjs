import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';
const raw=p=>file(new URL(p,import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
const bytes=262144;
const data=[1,2,3,9,10,11];
const statuses=[200,200,502,499,503,403,404,416,200,200,504,200];
const used={1:1,2:2,3:3,9:3,10:3,11:1};
const counters=n=>[1,n,n,0,0,1,0,0,0,0,0,0];
// Ordered checkpoints. One logical reservation is 256 KiB.
const snapshots=[
 // Number admitted, C# dispatches, reply handoffs, live owners
 [3,9,0,[1,2,3]],
 [3,9,0,[1,3]],
 [4,10,1,[1,3]],
 [5,11,1,[1,3,10]],
 [5,11,1,[1,10]],
 [5,11,1,[1]],
 [5,11,2,[]],
 [6,12,3,[]]
];

export function verify(p){
 const rows=statuses.map((status,id)=>{
  const permit=data.includes(id)||id===4;
  const n=Number(data.includes(id)),amount=n*bytes;
  const short=[2,3,10].includes(id),reason=id===3?1:id===10?2:0;
  return [id,permit?204:status,+permit,amount,amount,amount,(used[id]??0)*bytes,
    n,n,n,0,short?257:amount,reason,+(reason!==0),status];
 });
 const replies=[0,4,5,6,7,8,2,3,10,1,11,9].map(id=>{
  const n=[0,8].includes(id)?36:statuses[id]===200?bytes:0;
  return [id,statuses[id],n,1,1];
 });
 const expected=snapshots.map(([admitted,n,handoffs,held])=>[
   held.length*bytes,3*bytes,admitted*bytes,(admitted-held.length)*bytes,handoffs*bytes,
   held,held.map(id=>[id,257]),counters(n)
 ]);
 assert.deepEqual(p,{stage:13,rows,replies,snapshots:expected,sdk:counters(12),unread:[1,1]});
 return {managedDispatches:p.sdk[1],permits:rows.filter(r=>r[1]===204).length,
  peakStagingBytes:p.snapshots.at(-1)[1],producerCalls:p.rows.reduce((n,r)=>n+r[7],0),
  heldPrefixBytes:p.snapshots[0][6].map(r=>r[1]),overflowStatus:p.rows[4][14],
  upstreamFaultStatus:p.rows[2][14],signalStatus:p.rows[3][14],timeoutStatus:p.rows[10][14],
  completeBodies:p.replies.filter(r=>r[2]===bytes).length,releasedBytes:p.snapshots.at(-1)[3],
  remainingStagingBytes:p.snapshots.at(-1)[0]};
}

// The outer packet proves only what the app saw. A separate producer log must
// establish cancellation for each of the two deliberately interrupted reads.
export function producer(path,obs){
 assert.match(path,/^\/?data\/(healthy|fault|cancel|deadline|refill|recover)$/);
 const id=path.split('/').at(-1);
 if(['refill','recover'].includes(id))assert.deepEqual(obs,[1,bytes,0,0]);
 else if(id==='healthy')assert.deepEqual(obs,[2,bytes,0,1]);
 else if(id==='fault')assert.deepEqual(obs,[3,257,0,1]);
 else {
  assert([4,5].includes(obs[0]));
  assert.deepEqual(obs,[obs[0],257,1,1]);
 }
 return true;
}
export function check(d){
 assert.match(d.version,/^workerd 2026-12-17\b/);assert.equal(d.date,'2026-01-01');
 assert.deepEqual(d.flags,['new_module_registry','enable_request_signal']);
 const paths=['run.mjs','./server.mjs','entry.mjs','scenario.mjs','source.mjs'];
 const hashes=Object.fromEntries(paths.map(p=>[p,sha(raw(p))]));
 // The recorded loopback launcher had one additional trailing LF.
 const launcher='./server.mjs';
 const archived=sha(Buffer.concat([raw(launcher),Buffer.from('\n')]));
 if(d.fixture[launcher]===archived)hashes[launcher]=archived;
 assert.deepEqual(d.fixture,hashes);
 assert.equal(Object.keys(d.digests).length,15);
 assert.equal(sha(JSON.stringify(d.digests)),'6b861aa91c2eb920ab70dbe4d79410b9cf0e528bd0d7961d8d8d9464f68a0bca');
 assert.deepEqual(d.runs.map(r=>[r.compat,r.rejected,r.status,r.repeated]),[[false,404,200,409],[true,404,200,409]]);
 return d.runs.map(r=>{
  // The local workerd diagnostics cover all producer events in one process.
  const sorted=[...r.observations].sort(([a],[b])=>a-b);
  assert.equal(sorted.length,6);
  for(const [i,id] of ['refill','recover','healthy','fault','cancel','deadline'].entries())
    producer('data/'+id,sorted[i]);
  return verify(r.packet);
 });
}

if(import.meta.main)console.log(JSON.stringify(check(JSON.parse(process.argv[2]?file(process.argv[2]):raw('local.json'))),null,2));
