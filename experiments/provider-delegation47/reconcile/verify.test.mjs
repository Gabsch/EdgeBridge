import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {readFileSync as file} from 'node:fs';
import {check} from './verify.mjs';

const doc=JSON.parse(file(new URL('./results.json',import.meta.url)));
const validate=trace=>check(trace,{pinned:true});
const totals={trials:20,done:8,review:12,restarts:4,callbacks:72,dispatches:200,staleWrites:4,
  issueDecisions:38,receiverCalls:34,units:18,lookups:10};
test('check both runtime configurations',()=>assert.deepEqual(validate(doc),totals));
test('all non-timing fields match the second complete run',()=>{
  const replay=JSON.parse(file(new URL('./repeat.json',import.meta.url)));
  assert.deepEqual(validate(replay),totals);
  const fields=new Set(['tick','at','time','alarm','arrived','due','deadline','wakeAt',
    'now','complete','stopped','launch','ready','firstCheck']);
  const strip=x=>JSON.parse(JSON.stringify(x,(name,v)=>fields.has(name)&&typeof v==='number'?'time':v));
  assert.deepEqual(strip(replay),strip(doc));
});
test('all 13 module digests match the build summary',()=>{
  const manifest=JSON.parse(file(new URL('../builds/reconcile.json',import.meta.url)));
  assert.equal(manifest.main,'ReceiptWake.Worker');
  assert.equal(manifest.files.length,13);
  assert.deepEqual(Object.fromEntries(manifest.files.map(f=>[f.name,f.sha256])),doc.digests);
  assert.equal(manifest.files.reduce((n,f)=>n+f.bytes,0),8537793);
});
test('a different build cannot claim the original identity',()=>{
  const d=structuredClone(doc);
  d.digests['assemblies.js']='0'.repeat(64);
  assert.throws(()=>validate(d),assert.AssertionError);
});

for(const [title,mutate] of [
  ['a lost trial',r=>r.pop()],
  ['a missing managed call',r=>r[0].end.history.splice(3,1)],
  ['an edited assembly',r=>r[15].end.history[3].assembly='changed'],
  ['an accepted stale approval',r=>r[13].end.history[1].decision.action='Schedule'],
  ['a changed retry operation',r=>r[2].end.history[4].decision.next.operation='other'],
  ['a lost deadline',r=>r[2].end.history[4].decision.next.deadline=null],
  ['a moving deadline',r=>r[2].end.history[6].decision.next.deadline++],
  ['a raised retry limit',r=>r[7].end.history[5].decision.action='Issue'],
  ['a conflicting write that won',r=>r[1].end.history[6].accepted=true],
  ['a stale snapshot silently rebased',r=>r[0].end.history[6].decision.expected=5],
  ['an early timer',r=>r[0].end.alarms[2].arrived=0],
  ['an altered original acknowledgement',r=>r[1].end.history[11].signal.revision=5],
  ['the wrong operation accepted',r=>r[1].end.history[7].decision.action='Finish'],
  ['the previous issue accepted',r=>r[1].end.history[8].decision.action='Finish'],
  ['current state revision reused as proof revision',r=>r[1].end.history[9].decision.action='Finish'],
  ['a nonpositive receipt accepted',r=>r[1].end.history[10].decision.action='Finish'],
  ['a repeated completion',r=>r[10].end.history[8].decision.action='Finish'],
  ['a changed duplicate',r=>r[0].end.history[8].signal.receipt=2],
  ['a hidden duplicate effect',r=>r[1].toolStatus.units=2],
  ['an extra issue attempt',r=>r[11].end.issues.push(r[11].end.issues[1])],
  ['a second read-only lookup',r=>r[2].end.lookups.push(r[2].end.lookups[0])],
  ['an invented lookup success',r=>r[17].end.lookups[0].status=200],
  ['missing proof treated as an outage',r=>r[6].end.lookups[0].status=503],
  ['a third issue after an outage',r=>r[7].toolStatus.calls=3],
  ['a repeated alarm after Done',r=>r[4].end.alarm=123],
  ['a warm replacement',r=>r[2].end.history[6].trace.starts=7],
  ['a restart before the missed alarm',r=>r[2].launch=r[2].stopped],
  ['an overdue restart before the deadline',r=>r[13].launch=r[13].before.state.deadline-1],
  ['a caller query before recovery',r=>r[12].firstCheck=r[12].end.complete],
  ['a lost persisted tool receipt',r=>r[3].before.toolStatus.receipts=0],
  ['a changed activation marker',r=>r[12].end.job=1],
  ['a provider retry substituted for a scheduled wake',r=>r[12].end.alarms[3].isRetry=true],
  ['a stale review request accepted',r=>r[5].end.history[6].decision.action='Stop'],
  ['a human decision overwritten by a late proof',r=>r[5].end.history[8].decision.action='Finish'],
  ['an unbounded lookup',r=>r[8].end.history[6].decision.next.wakeAt=null],
  ['completion at the cutoff',r=>r[9].end.history[7].decision.action='Finish'],
  ['an altered boundary sample',r=>r[19].end.history[7].tick--],
  ['an outstanding managed exchange',r=>r[9].end.history[5].trace.pending[4]=1]
])test('reject '+title,()=>{
  const d=structuredClone(doc);
  mutate(d.results);
  assert.throws(()=>validate(d),assert.AssertionError);
});
