import {strict as assert} from 'node:assert';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';

const key='job7/1/reserve-one';
const timer={kind:'Timer'};
const approval=revision=>({kind:'Approval',subject:'reserve-one',revision});
const ack=(revision=4,operation=key,receipt=1)=>({kind:'Acknowledged',revision,operation,receipt});
const review=revision=>({kind:'RequestReview',operation:key,revision});
const modes=['proof-first','timer-first','delayed','overdue','immediate','human','missing','unavailable','lost','boundary'];
const sha=x=>createHash('sha256').update(x).digest('hex');
const digestSet=d=>sha(JSON.stringify(Object.entries(d).sort()));
const initial={revision:0,phase:'New',operation:null,wakeAt:null,attempt:0,proofRevision:null,
  deadline:null,lookupStarted:false,receipt:null};

function ordered(...clocks){
  for(const [i,t] of clocks.entries()){
    assert(Number.isSafeInteger(t)&&t>=0&&(!i||t>=clocks[i-1]),'clock order '+clocks.join(' ')+' at '+i);
  }
}

// Independent script of each expected interaction. Keep the two decisions
// from revision 4 even when their writes conflict. A stale write never wins.
function script(mode){
  const events=[];
  function add(origin,action,signal=timer,conflict=false){
    events.push({origin,action,signal,conflict});
  }
  add('start','Ask');
  add('stale-approval','Reject',approval(0));
  add('approval','Schedule',approval(1));
  add('alarm','Issue');
  if(mode==='immediate'){
    add('immediate','Finish',ack(3));
    add('duplicate','Reject',ack(3));
  }else{
    add('alarm','Issue');
    if(mode==='proof-first'){
      add('same-snapshot-proof','Finish',ack());
      add('same-snapshot-timer','Reconcile',timer,true);
      add('re-evaluate','Wait');
      add('duplicate','Reject',ack());
    }else if(mode==='timer-first'){
      add('same-snapshot-timer','Reconcile');
      add('same-snapshot-proof','Finish',ack(),true);
      add('wrong-operation','Reject',ack(4,'job7/1/other'));
      add('previous-issue','Reject',ack(3));
      add('state-as-proof','Reject',ack(5));
      add('empty-receipt','Reject',ack(4,key,0));
      add('re-evaluate','Finish',ack());
      add('duplicate','Reject',ack());
    }else{
      add('alarm','Reconcile');
      if(mode==='overdue'){
        add('alarm','Stop');
        add('after-stop','Reject',ack());
      }else if(mode==='human'){
        add('stale-review','Reject',review(4));
        add('operator','Stop',review(5));
        add('after-stop','Reject',ack());
        add('duplicate','Reject',ack());
      }else{
        add('alarm','Lookup');
        if(mode==='delayed'){
          add('lookup-reply','Finish',ack());
          add('duplicate','Reject',ack());
        }else if(mode==='boundary'){
          add('at-deadline','Stop',ack());
          add('duplicate','Reject',ack());
        }else if(mode==='lost'){
          add('alarm','Stop');
          add('after-stop','Reject',ack());
        }else{
          add('lookup-failed','Stop',{kind:mode==='missing'?'Missing':'Unavailable',operation:key,revision:4});
          if(mode==='unavailable')add('after-stop','Reject',ack());
        }
      }
    }
  }
  add('terminal-timer','Wait');
  return events;
}

function advance(base,tick,action){
  const next=changes=>({...base,revision:base.revision+1,...changes});
  switch(action){
    case 'Ask':return next({phase:'Waiting'});
    case 'Schedule':return next({phase:'Pending',operation:key,wakeAt:tick+250});
    case 'Issue':return next({attempt:base.attempt+1,proofRevision:base.revision+1,
      wakeAt:tick+300,deadline:base.attempt===1?tick+3700:null});
    case 'Reconcile':return next({phase:'Reconciling',wakeAt:base.wakeAt+900});
    case 'Lookup':return next({lookupStarted:true,wakeAt:base.deadline});
    case 'Finish':return next({phase:'Done',receipt:1,wakeAt:null});
    case 'Stop':return next({phase:'Review',wakeAt:null});
    case 'Reject':case 'Wait':return base;
    default:assert.fail('unknown action');
  }
}

function verifyTrial(r,assembly){
  const {mode,end}=r;
  const restarted=['delayed','overdue'].includes(mode);
  const immediate=mode==='immediate';
  const empty=mode==='missing';
  const counts={calls:empty?0:immediate?1:2,units:empty?0:1,receipts:empty?0:1};
  const success=['proof-first','timer-first','delayed','immediate'].includes(mode);
  assert.deepEqual(r.toolStatus,{tool:restarted?4:2,...counts});
  assert.equal(end.job,restarted?3:1);
  assert.equal(end.alarm,null);
  assert.equal(end.state.phase,success?'Done':'Review');
  assert.equal(end.state.receipt,success?1:null);
  const events=script(mode);
  assert.equal(end.history.length,events.length);
  const snapshots=[initial];
  let current=initial;
  let alarmCount=0,issueCount=0,lookupCount=0;
  let last=0;
  const race=mode==='timer-first'||mode==='proof-first';
  for(const [i,row] of end.history.entries()){
    const {origin,action,signal,conflict}=events[i];
    const {tick,at}=row;
    const base=conflict?snapshots[4]:current;
    const next=advance(base,tick,action);
    const fresh=restarted&&i>=6;
    // The managed calls are always computed in receipt/timer order. The
    // history records attempted commit order, reversed in the timer-first case.
    const starts=origin==='same-snapshot-timer'?7:origin==='same-snapshot-proof'?6:fresh?i-5:i+1;
    const job=fresh?3:1;
    const trace={mono:1,starts,finishes:starts,retired:0,timeouts:0,transport:'base64-v1',pending:[0,0,0,0,0]};
    const decision={expected:base.revision,action,next};
    assert.deepEqual(row,{origin,job,tick,signal,assembly,decision,trace,current:current.revision,accepted:!conflict,at});
    if(conflict){
      assert.equal(current.revision,5);
      assert.equal(tick,end.history[i-1].tick);
      assert.deepEqual(end.history.find(x=>x.origin==='re-evaluate').signal,signal);
      ordered(tick,last,at);
    }else{
      const callback=origin==='alarm'||origin==='at-deadline'||(race&&i===5);
      if(callback){
        const a=end.alarms[alarmCount++];
        const {arrived,time}=a;
        assert.deepEqual(a,{job,arrived,due:current.wakeAt,retryCount:0,isRetry:false,time});
        ordered(last,a.due,arrived,time,at);
        if(origin==='at-deadline')assert.equal(tick,current.deadline);
        else ordered(arrived,tick,at);
      }
      ordered(last,tick,at);
    }
    if(action==='Finish'&&next.deadline!==null)assert(at<next.deadline);
    if(action==='Stop'){
      if(['lost','overdue','boundary'].includes(mode))assert(tick>=next.deadline);
      else assert(tick<next.deadline);
    }
    if(!conflict&&next.revision!==current.revision){
      current=next;
      snapshots.push(current);
    }
    last=at;
    if(action==='Issue'){
      const issue=end.issues[issueCount++];
      const {time}=issue;
      assert.deepEqual(issue,{operation:key,revision:current.proofRevision,outcome:immediate?'delivered':'unknown',time});
      ordered(last,time,current.wakeAt);
      last=time;
    }
    if(action==='Lookup'){
      const lookup=end.lookups[lookupCount++];
      const {time}=lookup;
      const status=mode==='missing'?404:mode==='unavailable'?503:200;
      assert.deepEqual(lookup,{operation:key,revision:4,status,time});
      ordered(last,time,current.deadline);
      last=time;
    }
  }
  assert.equal(end.alarms.length,alarmCount);
  assert.equal(end.issues.length,issueCount);
  assert.equal(end.lookups.length,lookupCount);
  assert.equal(issueCount,immediate?1:2);
  assert(lookupCount<=1);
  assert.deepEqual(r.start,snapshots[2]);
  assert.deepEqual(end.state,current);
  ordered(last,end.complete,end.now);
  if(restarted){
    const state=snapshots[5];
    assert.deepEqual(r.before,{state,job:1,alarm:state.wakeAt,now:r.before.now,toolStatus:{tool:2,...counts}});
    ordered(end.history[5].at,r.before.now,r.stopped,state.wakeAt,r.launch,end.alarms[3].arrived,end.complete,r.firstCheck);
    ordered(r.launch,r.ready,r.firstCheck);
    assert(r.stopped<state.wakeAt&&state.wakeAt<r.launch&&end.complete<r.firstCheck);
    if(mode==='overdue')assert(r.launch>state.deadline);
    else assert(end.complete<state.deadline);
  }else{
    for(const k of ['before','stopped','launch','ready','firstCheck'])assert.equal(r[k],undefined);
  }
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
  const id=doc.results[0].end.history[0].assembly;
  assert.match(id,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  if(pinned){
    assert.equal(id,'47e6ffd5-d5c2-437b-bfde-3dd30d788617');
    assert.equal(digestSet(doc.digests),'783d41f6a0f1dc70800fc92ac737480ffc17c660db8f143b14000b627ae4b3dd');
  }
  for(const run of doc.results)verifyTrial(run,id);
  const sum=fn=>doc.results.reduce((n,r)=>n+fn(r),0);
  const counts={
    trials:doc.results.length,done:sum(r=>Number(r.end.state.phase==='Done')),
    review:sum(r=>Number(r.end.state.phase==='Review')),restarts:sum(r=>Number(!!r.before)),
    callbacks:sum(r=>r.end.alarms.length),dispatches:sum(r=>r.end.history.length),
    staleWrites:sum(r=>r.end.history.filter(e=>!e.accepted).length),issueDecisions:sum(r=>r.end.issues.length),
    receiverCalls:sum(r=>r.toolStatus.calls),units:sum(r=>r.toolStatus.units),lookups:sum(r=>r.end.lookups.length)
  };
  return counts;
}
if(import.meta.main){
  const result=check(JSON.parse(file(process.argv[2]||new URL('./results.json',import.meta.url))),{pinned:!process.argv[2]});
  console.log('Verified managed reconciliation',result);
}
