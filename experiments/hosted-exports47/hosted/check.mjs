import {load,compare,median,csv,digest} from './analyze.mjs';
import {readFileSync as file} from 'node:fs';
import {plan} from '../export47/binding/plan.mjs';
import assert from 'node:assert/strict';
const raw=p=>file(new URL(p,import.meta.url),'utf8');
assert.equal(digest('evidence.json'),'9c2bf7fa7c56c1b301176d8a2d5f6ddd567e718ad2fe962dee0e837efae043b1');
const h=load(),a=compare(h);
assert.equal(Object.values(h.moduleHashes).reduce((n,r)=>n+Object.keys(r).length,0),43);
assert.deepEqual(h.moduleHashes.app['assemblies.js'],h.moduleHashes.pressure['assemblies.js']);
assert.equal(a.diagnostics.length,108);
assert.deepEqual(a.diagnostics.map(r=>r.id),Array.from({length:8},(_,phase)=>plan(phase).map(s=>s.id)).flat());
assert.equal(a.diagnostics.filter(r=>r.lane==='timed').length,32);
assert.equal(a.pairs.length,24);
assert.equal(a.metrics.length,30);
assert.equal(a.batches.length,8);
assert.equal(csv(a.diagnostics),raw('steps.csv'));
assert.equal(csv(a.metrics),raw('metrics.csv'));
assert.equal(csv(a.batches.map(({failures,issues,...b})=>({...b,failures:failures.join('|'),issues:issues.join('|')}))),raw('waves.csv'));
assert.deepEqual(a.pairs,JSON.parse(raw('pairs.json')));
assert.equal(JSON.stringify(a.pressure,null,2)+'\n',raw('pressure.json'));
const index=new Map(a.diagnostics.map(r=>[r.id,r]));
for(const p of a.pairs){
 const ref=index.get(p.ref),buffer=index.get(p.buffer);
 assert.equal(ref.kind,buffer.kind);assert.equal(ref.phase,buffer.phase);
 assert.equal(ref.round,buffer.round);assert.equal(ref.mode,p.baseline);assert.equal(buffer.mode,'buffer');
 if(!p.reason){
  assert(ref.ok&&buffer.ok&&ref.allWarm&&buffer.allWarm);
  assert.equal(ref.instance,buffer.instance);
  assert(a.batches[p.phase].complete);
  assert.deepEqual(p.totalMs,[ref.totalMs,buffer.totalMs]);
 }else for(const k of ['totalMs','firstMs','appWall','appCpu','originCpu'])assert.equal(p[k],null);
}
for(const m of a.metrics){
 const pairs=a.pairs.filter(p=>p.baseline===m.baseline&&p.kind===m.kind&&p[m.clock]!==null);
 assert.equal(m.n,pairs.length);assert(m.n<=4);
 const sides=[0,1].map(side=>pairs.map(p=>p[m.clock][side]));
 assert.equal(m.baselineMedian,median(sides[0]));
 assert.equal(m.bufferMedian,median(sides[1]));
 assert.equal(m.wins,sides[0].filter((x,i)=>x>sides[1][i]).length);
}
const verdict={
 steps:a.diagnostics.filter(r=>r.ok).length,complete:a.batches.map(b=>b.complete),
 primary:a.metrics.filter(r=>r.baseline==='stock'&&r.clock!=='firstMs'&&r.clock!=='originCpu').map(r=>[r.kind,r.clock,r.n,r.baselineMedian,r.bufferMedian,r.wins]),
 fault:a.diagnostics.filter(r=>r.kind==='fault').map(r=>[r.mode,r.status,r.bytes,r.eof]),
 pressure:a.pressure.result,pressureApp:a.pressure.appMatched,producer:a.pressure.producer,
 events:Object.fromEntries(Object.entries(h.events).map(([k,v])=>[k,v.length]))
};
assert.deepEqual(verdict,{
  "steps": 108,
  "complete": [
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true
  ],
  "primary": [
    [
      "fixed",
      "totalMs",
      4,
      220,
      15,
      4
    ],
    [
      "fixed",
      "appWall",
      2,
      209.5,
      10,
      2
    ],
    [
      "fixed",
      "appCpu",
      2,
      77,
      3.5,
      2
    ],
    [
      "chunks",
      "totalMs",
      4,
      641,
      27.5,
      4
    ],
    [
      "chunks",
      "appWall",
      2,
      649,
      21,
      2
    ],
    [
      "chunks",
      "appCpu",
      2,
      149.5,
      7,
      2
    ]
  ],
  "fault": [
    [
      "stock",
      502,
      0,
      1
    ],
    [
      "window",
      502,
      0,
      1
    ],
    [
      "buffer",
      502,
      0,
      1
    ],
    [
      "direct",
      200,
      257,
      0
    ]
  ],
  "pressure": {
    "managedDispatches": 12,
    "permits": 7,
    "peakStagingBytes": 786432,
    "producerCalls": 6,
    "heldPrefixBytes": [
      257,
      257,
      257
    ],
    "overflowStatus": 503,
    "upstreamFaultStatus": 502,
    "signalStatus": 499,
    "timeoutStatus": 504,
    "completeBodies": 3,
    "releasedBytes": 1572864,
    "remainingStagingBytes": 0
  },
  "pressureApp": true,
  "producer": {
    "healthy": true,
    "fault": true,
    "cancel": true,
    "deadline": true,
    "refill": true,
    "recover": true
  },
  "events": {
    "origin": 74,
    "app": 88,
    "producer": 6,
    "pressure": 1,
    "caller": 9
  }
});
console.log('Stored measurements, eligibility, event joins and pressure verdicts verified.');
console.log(JSON.stringify(verdict,null,2));
const first=a.diagnostics.filter(r=>r.firstUse);
assert.deepEqual(first.map(r=>[r.phase,r.kind,r.totalMs,r.appCpu]),[
 [0,'id',860,740],[1,'id',832,699],[2,'id',988,856],[3,'id',716,610],[4,'id',671,568]
]);
for(const [role,events] of Object.entries(h.events)){
 assert.equal(new Set(events.map(e=>e.operation)).size,events.length,role);
}
assert.deepEqual(a.diagnostics.filter(r=>r.kind==='pause').map(r=>[r.firstMs,r.totalMs]),[[346,346],[236,237],[161,161],[7,161]]);
assert.deepEqual(a.diagnostics.filter(r=>r.lane==='timed'&&r.mode==='buffer').map(r=>r.managedStatus),Array(8).fill(204));
