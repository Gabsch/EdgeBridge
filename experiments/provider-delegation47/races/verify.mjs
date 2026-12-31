import {recorded,modules} from '../build-identity.mjs';
import {strict as assert} from 'node:assert';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';
const raw=p=>file(new URL(p,import.meta.url));
const sha=x=>createHash('sha256').update(x).digest('hex');
const assembly=recorded('reconcile','47e6ffd5-d5c2-437b-bfde-3dd30d788617');
const operation='job7/1/reserve-one';
const signals={
 timer:{kind:'Timer'},
 proof:{kind:'Acknowledged',operation,revision:4,receipt:1},
 review:{kind:'RequestReview',operation,revision:4},
 approval:{kind:'Approval',subject:'reserve-one',revision:1}
};
const waiting={revision:1,phase:'Waiting',operation:null,wakeAt:null,attempt:0,proofRevision:null,deadline:null,lookupStarted:false,receipt:null};
const pending={...waiting,revision:2,phase:'Pending',operation,wakeAt:251};
const once={...pending,revision:3,attempt:1,proofRevision:3,wakeAt:551};
const start={...once,revision:4,attempt:2,proofRevision:4,wakeAt:851,deadline:4251};
const finish={...start,revision:5,phase:'Done',receipt:1,wakeAt:null};
const review={...start,revision:5,phase:'Review',wakeAt:null};
const reconcile={...start,revision:5,phase:'Reconciling',wakeAt:1751};
const first={proof:['Finish',finish],timer:['Reconcile',reconcile],review:['Stop',review]};
const modes=['proof-first','timer-first','review-first','early','crossing'];
const trace=(calls,open=0)=>({mono:1,starts:calls,finishes:calls-open,retired:0,timeouts:0,
 transport:'base64-v1',pending:[open,0,0,0,0]});
const response=(tick,actor,expected,action,next,calls,open=0,timing=null)=>({
 tick,signal:signals[actor],assembly,decision:{expected,action,next},trace:trace(calls,open),timing});
function ordered(...xs){
 for(const [i,t] of xs.entries())assert(Number.isSafeInteger(t)&&t>=0&&(!i||xs[i-1]<=t),'unexpected clock order '+xs.join(' '));
}

function trial(r,calls,index){
 const {mode,history:h}=r;
 const paired=mode.endsWith('-first'),cross=mode==='crossing';
 const actors=paired?['proof',mode==='review-first'?'review':'timer']:['proof'];
 const winner=paired?mode.split('-')[0]:'proof';
 const loser=paired?actors.find(x=>x!==winner):null;
 let cursor=0;
 function row(stage,actor){
  const e=h[cursor++];
  assert(e&&e.seq===cursor&&e.stage===stage&&(!actor||e.actor===actor),'wrong event '+cursor+' '+stage);
  const {seq,stage:stored,actor:name,...details}=e;
  return {actor:name,details};
 }
 assert.deepEqual(r.initial,start);
 const seed=row('seed','setup').details;
 assert.deepEqual(seed,{calls:[
  response(0,'timer',0,'Ask',waiting,++calls),
  response(1,'approval',1,'Schedule',pending,++calls),
  {...response(251,'timer',2,'Issue',once,++calls),tool:{revision:3,receipt:1,replay:false}},
  {...response(551,'timer',3,'Issue',start,++calls),tool:{revision:4,receipt:1,replay:true}}
 ]});
 const reads=actors.map(()=>row('read'));
 const decisions=actors.map(()=>row('prepared'));
 for(const group of [reads,decisions]){
  assert.deepEqual(group.map(x=>x.actor).sort(),[...actors].sort());
 }
 const times=reads.map(x=>x.details.tick);
 const ready=decisions.map(x=>x.details.ready);
 ordered(start.wakeAt,...times,...ready,start.deadline-1);
 calls+=actors.length;
 for(const {actor,details:d} of decisions){
  const read=reads.find(x=>x.actor===actor).details;
  assert.deepEqual(read,{tick:d.tick,revision:4});
  const [action,next]=first[actor];
  const timing=paired?d.timing:null;
  assert.deepEqual(d,{ready:d.ready,...response(d.tick,actor,4,action,next,calls,paired?d.trace.pending[0]:0,timing)});
 }
 if(paired){
  // Separate wrapper call intervals from the real SDK's own start/finish counters.
  const timings=decisions.map(r=>r.details.timing);
  const entries=timings.map(t=>t.enter).sort((a,b)=>a-b);
  const begins=timings.map(t=>t.begin).sort((a,b)=>a-b);
  const exits=timings.map(t=>t.end).sort((a,b)=>a-b);
  assert.deepEqual([...entries,...begins,...exits],Array.from({length:6},(_,i)=>6*index+i+1));
  for(const t of timings){
   assert.equal(t.openBefore,t.begin===begins[0]?1:2);
   assert.equal(t.openAfter,t.end===exits[0]?2:1);
  }
  assert.deepEqual(decisions.map(x=>x.details.trace.finishes).sort((a,b)=>a-b),[calls-1,calls]);
 }
 let previous=ready.at(-1),state=start;
 function write(stage,actor,reason,action,expected,next){
  const event=row(stage,actor).details;
  const changed=Number(reason==='committed');
  assert.deepEqual(event,{at:event.at,expected,action,before:state.revision,after:next.revision,changed,reason});
  ordered(previous,event.at);
  if(cross)assert(event.at>=start.deadline);
  else assert(event.at<start.deadline);
  previous=event.at;state=next;
 }
 const [action,next]=first[winner];
 write('write',winner,cross?'expired':'committed',action,4,cross?start:next);
 if(paired)write('write',loser,'stale',first[loser][0],4,state);
 if(paired||cross){
  const actor=cross?'proof':loser;
  const fresh=row('fresh',actor).details;
  const [action,next]={
    'proof-first':['Wait',finish],
    'timer-first':['Finish',{...finish,revision:6}],
    'review-first':['Reject',review],
    crossing:['Stop',review]
  }[mode];
  ordered(previous,fresh.tick);
  assert.deepEqual(fresh,response(fresh.tick,actor,state.revision,action,next,++calls));
  previous=fresh.tick;
  if(next.revision!==state.revision)write('retry',actor,'committed',action,state.revision,next);
 }
 for(const [actor,event,action] of [['duplicate','proof','Reject'],['timer','timer','Wait']]){
  const check=row('check',actor).details;
  ordered(previous,check.tick);
  assert.deepEqual(check,response(check.tick,event,state.revision,action,state,++calls));
  previous=check.tick;
 }
 assert.equal(cursor,h.length);
 const tool={calls:2,units:1,receipts:1};
 assert.deepEqual(r.tool,tool);
 assert.deepEqual(r.state,state);
 assert.deepEqual(r.reopened,{state,tool,entries:cursor});
 assert.deepEqual(r.outcomes,actors.map(actor=>({actor,reason:cross?'expired':actor===winner?'committed':'stale'})));
 return calls;
}

export function check(doc){
 assert.equal(doc.version,'workerd 2026-12-17');
 assert.equal(doc.date,'2026-01-01');
 assert.deepEqual(doc.flags,['new_module_registry','enable_request_signal']);
 const paths=['run.mjs','../bursts/server.mjs','../reconcile/Program.cs','observe.mjs','../reconcile/brain.mjs','job.mjs','../reconcile/roles.mjs'];
 assert.deepEqual(doc.source,Object.fromEntries(paths.map(p=>[p,sha(raw(p))])));
 const manifest=modules('reconcile');
 assert.equal(manifest.main,'ReceiptWake.Worker');
 assert.equal(manifest.files.length,13);
 assert.deepEqual(doc.digests,Object.fromEntries(manifest.files.map(f=>[f.name,f.sha256])));
 assert.deepEqual(doc.runs.map(r=>r.node),[false,true]);
 for(const r of doc.runs){
  assert.deepEqual(r.results.map(t=>t.mode),modes);
  let calls=0;
  for(const [index,t] of r.results.entries())calls=trial(t,calls,index);
  assert.equal(calls,42);
 }
 return true;
}
if(import.meta.main){
 check(JSON.parse(process.argv[2]?file(process.argv[2]):raw('results.json')));
 console.log('Verified 10 trials, six overlapping pairs, two deadline crossings, 84 managed calls and ten persisted outcomes.');
}
