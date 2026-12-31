import {analyze,load,csv} from './analyze.mjs';
import {compare} from './compare.mjs';
import {prior} from './prior.mjs';
import {hash} from '../bursts/check.mjs';
import {readFileSync as file} from 'node:fs';
import assert from 'node:assert/strict';
assert.equal(hash('../hosted/evidence.json'),'d5416bcc246e5e91635d27645b345ec3aed905b9054e119dfc15709e6cc35e3a');
const h=load();
const a=analyze(h);
const comp=compare(h);
const prev=prior(h);
assert.equal(csv(a.diagnostics),file(new URL('steps.csv',import.meta.url),'utf8'));
assert.equal(a.batches.length,6);
assert.equal(a.diagnostics.length,48);
assert.equal(a.pairs.length,12);
assert.equal(prev[6].oldOutcome,'exceededCpu');
assert.equal(prev[6].currentOutcome,'ok');
assert.equal(prev[6].counter,23);
assert.equal(prev[6].currentCPU,113);
for(const s of a.diagnostics){
 assert.equal(s.result,'verified');
 assert.equal(s.matched,true);
 assert.equal(s.originEvents,s.kind==='identity'?0:1);
 if(s.kind!=='identity'){
  assert.equal(s.bytes,262144);
  assert.equal(s.origin,'ok');
 }
}
assert.deepEqual(a.batches.map(x=>x.verified),[8,8,8,8,8,8]);
assert.deepEqual(a.batches.map(x=>x.cpuFailures),[0,0,0,0,0,0]);
assert.deepEqual(a.pairs.map(p=>p.eligible),[true,true,false,true,true,true,true,true,true,true,false,true]);
assert.deepEqual(comp.metrics.map(m=>[m.stock,m.candidate]),[[380,37],[87,73],[80,55],[621,615],[620,613],[117,122],[140,27],[142,64],[66,51],[529,527],[540,552],[109,119]]);
assert.deepEqual(a.durable,{"job":{"decisions":6,"alarmCallbacks":2,"requests":2,"effects":1,"receipts":1,"jobActivations":[1,2],"toolActivations":[1,2],"dispatchCounters":[1,2,3,4,5,6]},"probes":{"erase":{"alarmPreserved":true,"wakes":1},"cancel":{"alarmPreserved":false,"wakes":0}}});
const [b,f]=h.waves.slice(6).map(w=>w.payload);
assert.deepEqual([f.job.job,f.tool.tool],[3,3]);
assert.equal(b.job.alarm-b.end,14583);
assert.equal(f.job.history[5].committedAt-b.at,22834);
assert.deepEqual([3,4].map(i=>f.job.history[i].info.arrived-f.job.history[i-1].alarm),[1,46]);
assert.deepEqual(h.events.roles.filter(r=>r.outcome!=='ok').map(r=>[r.operation,r.outcome]),[['replace','aborted'],['replace','aborted']]);
assert.equal(h.events.brain.length,6);
assert(h.events.brain.every(e=>e.outcome==='ok'&&e.status===200&&e.operation==='wake'));
assert.deepEqual(h.events.app.filter(e=>e.operation.startsWith('control')).map(e=>e.operation).sort(),['control/0','control/3','control/4']);
assert.equal(h.events.app.length,51);
assert.equal(h.events.dependency.length,36);
console.log('Verified the archived Cloudflare capture, prior nested case, eligibility, timing, CSV and separate durable verdicts.');
