import {strict as assert} from 'node:assert';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';

const key='job7/1/reserve-one';
const timer={kind:'Timer'};
const approval=revision=>({kind:'Approval',subject:'reserve-one',revision});
const ack=(revision,operation=key)=>({kind:'Acknowledged',revision,operation,receipt:1});
const state=(revision,phase,attempt,wakeAt,receipt=null)=>({revision,phase,attempt,operation:key,wakeAt,receipt});
const decision=(expected,action,wakeAt=null,receipt=null)=>({
  expected,action,operation:expected<2&&action!=='Schedule'?null:key,wakeAt,receipt
});
const info=arrived=>({arrived,isRetry:false,retryCount:0});
const modes=['recorded','late','ordinary','dropped','unavailable'];
const sha=x=>createHash('sha256').update(x).digest('hex');
const digestSet=d=>sha(JSON.stringify(Object.entries(d).sort()));

function verifyTrial(r,assembly){
  const done=r.mode==='recorded',late=r.mode==='late',empty=r.mode==='dropped',plain=r.mode==='ordinary';
  const receipts=Number(!(empty||plain)),issued=empty?0:plain?2:1;
  const counts={calls:empty?0:2,issued,receipts};
  const rows=r.history;
  assert.equal(rows?.length,done?10:late?9:7);
  assert.equal(r.before.lost?.length,2);
  assert(r.completion?.entry&&rows[3]?.info&&rows[4]?.info);
  const [start,,approved,first,retry]=rows;
  const lost=[3,4].map((revision,i)=>({status:503,revision,at:r.before.lost[i].at}));
  assert.deepEqual(r.start,{state:state(2,'Pending',0,2),alarm:approved.alarm});
  assert.deepEqual(r.before,{job:1,state:state(4,'Pending',2,12),alarm:retry.alarm,lost});
  assert.deepEqual(r.first,{tool:2,...counts});
  assert.deepEqual(r.after,{job:3,state:state(5,done?'Done':'Review',2,null,done?1:null),alarm:null,lost});
  assert.deepEqual(r.last,{tool:4,...counts});
  const proof=done||late?{status:200,operation:key,receipt:1}:{status:r.mode==='unavailable'?503:404};
  const {entry,checkedAt,at}=r.completion;
  assert.deepEqual(r.completion,{entry:info(entry.arrived),phaseAtLookup:late?'Review':'Pending',proof,checkedAt,at});

  const expect=[
   ['start',0,timer,decision(0,'Ask')],
   ['stale',1,approval(0),decision(1,'Reject')],
   ['approved',1,approval(1),decision(1,'Schedule',2)],
   ['alarm',2,timer,decision(2,'Issue',7),info(first.info.arrived)],
   ['alarm',7,timer,decision(3,'Issue',12),info(retry.info.arrived)]
  ];
  if(done){
    expect.push(['stale-receipt',12,ack(3),decision(4,'Reject',12)],
      ['other-operation',12,ack(4,'job7/1/other'),decision(4,'Reject',12)],
      ['receipt',12,ack(4),decision(4,'Finish',null,1)],
      ['duplicate',12,ack(4),decision(5,'Reject',null,1)]);
  }else{
    expect.push(['alarm',12,timer,decision(4,'Reconcile'),entry]);
    if(late)expect.push(['late-receipt',12,ack(5),decision(5,'Reject')],
      ['duplicate',12,ack(5),decision(5,'Reject')]);
  }
  expect.push(['terminal-timer',12,timer,decision(5,'Wait',null,done?1:null)]);
  assert.equal(rows.length,expect.length);
  for(const [i,row] of rows.entries()){
    const [origin,tick,signal,d,metadata=null]=expect[i];
    const starts=i<5?i+1:i-4;
    const trace={mono:1,starts,finishes:starts,retired:0,timeouts:0,transport:'base64-v1',pending:[0,0,0,0,0]};
    const sampled=row.sampled;
    const alarm=d.wakeAt===null?null:d.action==='Reject'?retry.alarm:sampled+340*(d.wakeAt-tick);
    assert.deepEqual(row,{origin,job:i<5?1:3,info:metadata,tick,signal,assembly,decision:d,trace,sampled,alarm});
  }
  assert.equal(start.sampled,0);
  const trail=rows.slice(5).map(e=>e.sampled);
  trail.splice(late?1:0,0,checkedAt);
  const ordered=[0,rows[1].sampled,approved.sampled,r.quietStart,approved.alarm,first.info.arrived,
    first.sampled,lost[0].at,first.alarm,retry.info.arrived,retry.sampled,lost[1].at,r.firstCheck,
    r.stopStart,r.stopped,retry.alarm,r.launch,entry.arrived,...trail,at,r.lastCheck];
  for(const [i,x] of ordered.entries()){
    assert(Number.isSafeInteger(x)&&(i===0||x>=ordered[i-1]),'invalid clock order at '+i);
  }
  assert(Number.isSafeInteger(r.ready)&&r.ready>=r.launch&&r.ready<r.lastCheck);
  assert(approved.alarm>r.quietStart&&r.firstCheck>lost[1].at);
  assert(r.stopStart+250<=retry.alarm&&r.stopped<retry.alarm&&r.launch>retry.alarm);
  assert(at<r.lastCheck);
}

export function check(doc,{pinned=false}={}){
  assert.equal(doc.version,'workerd 2026-12-17');
  assert.equal(doc.sdk,'SDK 10.0.405 / Mono 10.0.16');
  assert.equal(doc.packageVersion,'0.4.0-alpha.2');
  assert.equal(doc.date,'2026-01-01');
  assert.deepEqual(doc.flags,['new_module_registry','enable_request_signal']);
  for(const name of ['Program.cs','build.sh','brain.mjs','roles.mjs','run.mjs']){
    assert.equal(doc.source[name],sha(file(new URL(name,import.meta.url))),'changed source '+name);
  }
  assert.equal(Object.keys(doc.digests).length,13);
  for(const value of Object.values(doc.digests))assert.match(value,/^[0-9a-f]{64}$/);
  assert.deepEqual(doc.results.map(r=>[r.node,r.mode]),[false,true].flatMap(node=>modes.map(mode=>[node,mode])));
  const id=doc.results[0].history[0].assembly;
  assert.match(id,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  if(pinned){
    assert.equal(id,'bb11c3d6-6697-4f60-8683-c581ccf7445d');
    assert.equal(digestSet(doc.digests),'5b46886db7befde7517dd8006d1d3b5dbe63328ada71d03c15202f6bb9e98fee');
  }
  for(const r of doc.results)verifyTrial(r,id);
}
if(import.meta.main){
  check(JSON.parse(file(process.argv[2]||new URL('./results.json',import.meta.url))),{pinned:!process.argv[2]});
  console.log('Verified ten overdue restarts, thirty alarm callbacks and eighty managed decisions.');
}
