import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {check,verify,producer} from './verify.mjs';
const saved=JSON.parse(file(new URL('local.json',import.meta.url)));
test('both rehearsals matched the same application verdict',()=>{
 const reports=check(saved);
 assert.deepEqual(reports[0],reports[1]);
 assert.deepEqual(saved.runs[0].packet,saved.runs[1].packet);
 assert.deepEqual(reports[0],{managedDispatches:12,permits:7,peakStagingBytes:786432,producerCalls:6,
  heldPrefixBytes:[257,257,257],overflowStatus:503,upstreamFaultStatus:502,signalStatus:499,timeoutStatus:504,
  completeBodies:3,releasedBytes:1572864,remainingStagingBytes:0});
});
test('packet has six fixed field names with bounded numeric values and arrays',()=>{
 function visit(v){
  if(Array.isArray(v)){for(const w of v)visit(w);return;}
  assert(Number.isSafeInteger(v)&&v>=0&&v<=1e8);
 }
 for(const {packet} of saved.runs){
  assert.deepEqual(Object.keys(packet),['stage','rows','replies','snapshots','sdk','unread']);
  visit(Object.values(packet));
  assert(JSON.stringify(packet).length<2048);
 }
});
for(const [name,mutate] of Object.entries({
 'incomplete run':p=>p.stage=12,
 'response with omitted case':p=>p.rows.pop(),
 'overflow permit missing':p=>p.rows[4][2]=0,
 'overflow allocated':p=>p.rows[4][4]=262144,
 'overflow reached producer':p=>p.rows[4][7]=1,
 'denied case reached producer':p=>p.rows[5][7]=1,
 'fault prefix truncated':p=>p.rows[2][11]=256,
 'fault exposed a partial success':p=>p.replies[6][1]=200,
 'unexpected timeout instead of cancellation':p=>p.rows[3][12]=2,
 'deadline after healthy completion':p=>p.rows[10][13]=0,
 'missing reader unlock':p=>p.rows[1][9]=0,
 'capacity exceeded':p=>p.snapshots[0][1]++,
 'missing overlap':p=>p.snapshots[0][6].pop(),
 'premature buffer release':p=>p.snapshots[1][3]++,
 'final staging bytes leaked':p=>p.snapshots.at(-1)[0]=1,
 'SDK pending counter elevated':p=>p.snapshots[0][7][7]=1,
 'two managed starts':p=>p.sdk[0]=2,
 'unexpected managed outbound':p=>p.sdk[6]=1,
 'application identity was wrong':p=>p.replies[0][4]=0,
 'recovery body byte mismatch':p=>p.replies.at(-2)[4]=0,
 'recovery metadata leak':p=>p.replies.at(-2)[3]=0,
 'refill consumed before recovery':p=>p.unread[1]=0,
 'unsanctioned packet field':p=>p.extra=42
})){
 test('reject '+name,()=>{
  const packet=structuredClone(saved.runs[0].packet);mutate(packet);
  assert.throws(()=>verify(packet));
 });
}
for(const [name,mutate] of Object.entries({
 'fixture digest':d=>d.fixture['entry.mjs']='',
 'consumer bytes':d=>d.digests['index.js']='',
 'compatibility date':d=>d.date='2025-01-01',
 'replayed invocation accepted':d=>d.runs[0].repeated=200,
 'producer omitted':d=>d.runs[0].observations.pop(),
 'signal not delivered':d=>d.runs[0].observations.find(a=>a[0]===4)[2]=0
})){
 test('reject altered '+name,()=>{
  const copy=structuredClone(saved);mutate(copy);assert.throws(()=>check(copy));
 });
}
test('producer proof requires actual signal for the interrupted paths',()=>{
 for(const id of ['cancel','deadline']){
  assert(producer('data/'+id,[4,257,1,1]));
  assert(producer('/data/'+id,[5,257,1,1]));
  for(const sample of [[4,257,0,1],[5,257,0,1],[6,257,1,1],[7,257,1,1],[3,257,0,1],[4,257,1,0]])
   assert.throws(()=>producer('data/'+id,sample));
 }
});
test('a producer-side omission does not change application evidence',()=>{
 assert.throws(()=>producer('/data/cancel',null));
 assert.equal(verify(saved.runs[0].packet).signalStatus,499);
});
test('producer rejects wrong path and mixed completion reasons',()=>{
 assert.throws(()=>producer('data/overflow',[1,262144,0,0]));
 assert.throws(()=>producer('data/healthy',[1,262144,0,0]));
 assert.throws(()=>producer('data/refill',[2,262144,0,1]));
 assert.throws(()=>producer('data/fault',[4,257,1,1]));
});
