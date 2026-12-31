import {recorded,verifyDigests} from '../build-identity.mjs';
import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
const assembly=recorded('alarm','bb11c3d6-6697-4f60-8683-c581ccf7445d');
const key='job7/1/reserve-one';
const timer={kind:'Timer'};
const approval=revision=>({kind:'Approval',subject:'reserve-one',revision});
const state=(revision,phase,attempt,wakeAt,receipt=null)=>({revision,phase,attempt,operation:key,wakeAt,receipt});
const decision=(expected,action,wakeAt=null,receipt=null)=>({
  expected,action,operation:action==='Ask'||action==='Reject'?null:key,wakeAt,receipt
});
const pos=n=>Number.isSafeInteger(n)&&n>0;
const ordered=times=>times.forEach((value,i)=>assert(pos(value)&&(i===0||value>=times[i-1]),'event order '+i));
export function verify(b,f){
  assert(!b.error&&!f.error);
  assert(JSON.stringify(b).length<9216&&JSON.stringify(f).length<9216);
  assert.equal(b.replacedJob,true);
  assert.equal(b.replacedTool,true);
  const history=f.job.history;
  assert.equal(history.length,6);
  const [start,stale,approved,first,retry,finish]=history;
  const lost={status:503,revision:3,at:b.job.lost.at};
  assert.deepEqual(b.start,{state:state(2,'Pending',0,2),alarm:approved.alarm});
  assert.deepEqual(b.job,{job:b.job.job,before:first.alarm,alarm:first.alarm,state:state(3,'Pending',1,7),lost,failure:null});
  assert.deepEqual(b.tool,{tool:b.tool.tool,issued:1,requests:1,receipts:1});
  assert.deepEqual(f.job,{job:f.job.job,before:null,alarm:null,state:state(5,'Done',2,null,1),lost,failure:null,history});
  assert.deepEqual(f.tool,{tool:f.tool.tool,issued:1,requests:2,receipts:1});
  const expected=[
    ['start',0,timer,decision(0,'Ask')],
    ['stale',1,approval(0),decision(1,'Reject')],
    ['approved',1,approval(1),decision(1,'Schedule',2)],
    ['alarm',2,timer,decision(2,'Issue',7)],
    ['alarm',7,timer,decision(3,'Issue',12)],
    ['receipt',7,{kind:'Acknowledged',revision:4,operation:key,receipt:1},decision(4,'Finish',null,1)]
  ];
  for(const [i,row] of history.entries()){
    const [origin,tick,signal,d]=expected[i];
    const starts=row.trace.starts;
    assert(pos(starts)&&starts<=i+1);
    const trace={mono:1,starts,finishes:starts,retired:0,timeouts:0,transport:'base64-v1',pending:[0,0,0,0,0]};
    const info=origin==='alarm'?{arrived:row.info.arrived,isRetry:false,retryCount:0}:
      origin==='receipt'?{replay:true,tool:row.info.tool}:null;
    const committedAt=row.committedAt;
    const alarm=(i===2||i===3)?committedAt+3600*(d.wakeAt-tick):null;
    assert.deepEqual(row,{origin,job:row.job,info,tick,signal,assembly,decision:d,trace,committedAt,alarm});
  }
  ordered([start.job,stale.job,approved.job,first.job,b.job.job,retry.job,finish.job,f.job.job]);
  ordered([b.tool.tool,finish.info.tool,f.tool.tool]);
  assert(retry.job>b.job.job&&finish.info.tool>b.tool.tool,'no demonstrated replacement');
  ordered([start.committedAt,stale.committedAt,approved.committedAt,approved.alarm,first.info.arrived,
    first.committedAt,lost.at,first.alarm,retry.info.arrived,retry.committedAt,finish.committedAt]);
  ordered([b.at,b.checked,b.end,f.at,f.end]);
  assert(first.alarm-b.end>=10000&&b.checked>=lost.at&&finish.committedAt<=f.at,'observation windows');
  return {decisions:history.length,alarmCallbacks:2,requests:f.tool.requests,effects:f.tool.issued,
    receipts:f.tool.receipts,jobActivations:[b.job.job,retry.job],toolActivations:[b.tool.tool,finish.info.tool],
    dispatchCounters:history.map(x=>x.trace.starts)};
}
export function verifyProbes(b,f){
  assert.deepEqual(b.probes.map(p=>p.mode),['erase','cancel']);
  assert.deepEqual(f.probes.map(p=>p.mode),['erase','cancel']);
  const observations={};
  for(let i=0;i<2;i++){
    const p=b.probes[i],q=f.probes[i];
    const {mode,due,after}=p;
    assert(after===null||after===due);
    assert.deepEqual(p,{mode,due,armed:due,erased:true,after,ready:after,at:p.at});
    assert(p.at<due);
    assert.equal(q.before,null);
    assert.equal(q.after,null);
    assert.equal(q.generation,2);
    if(after!==null){
      assert.deepEqual(q.wake,{count:1,generation:2,arrived:q.wake?.arrived,isRetry:false,retryCount:0});
      ordered([p.at,due,q.wake.arrived,q.at]);
    }else{
      assert.equal(q.wake,null);
      ordered([p.at,due,q.at]);
    }
    observations[mode]={alarmPreserved:after!==null,wakes:q.wake?.count??0};
  }
  assert.equal(observations.cancel.wakes,0);
  return observations;
}
export const read=()=>JSON.parse(file(new URL('results.json',import.meta.url)));
export function check(r){
  assert.equal(r.version,'workerd 2026-12-17');
  for(const name of ['Program.cs','build.sh','run.mjs','brain.mjs','roles.mjs'])
    assert.equal(r.source[name],createHash('sha256').update(file(new URL(name,import.meta.url))).digest('hex'));
  assert.equal(Object.keys(r.digests).length,13);
  verifyDigests('alarm',r.digests);
  assert.deepEqual(r.trials.map(t=>t.node),[false,true]);
  return r.trials.map(({begin,inspect})=>{
    const report=verify(begin,inspect);
    assert.deepEqual(report.dispatchCounters,[1,2,3,4,5,6]);
    assert.deepEqual(report.jobActivations,[1,2]);
    assert.deepEqual(report.toolActivations,[1,2]);
    const probes=verifyProbes(begin,inspect);
    assert.equal(probes.erase.wakes,1);
    return {...report,probes};
  });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
 console.log(JSON.stringify(check(process.argv[2]?JSON.parse(file(process.argv[2])):read()),null,2));
