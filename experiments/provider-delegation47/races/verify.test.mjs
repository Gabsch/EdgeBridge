import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {readFileSync as file} from 'node:fs';
import {check} from './verify.mjs';
const a=JSON.parse(file(new URL('./results.json',import.meta.url)));
test('both local runs satisfy all five cases and preserve outcomes',()=>{
 const b=JSON.parse(file(new URL('./repeat.json',import.meta.url)));
 assert(check(a));assert(check(b));
 const outcomes=d=>d.runs.map(r=>r.results.map(t=>[t.mode,t.outcomes,t.reopened]));
 assert.deepEqual(outcomes(a),outcomes(b));
});
const event=(r,stage,actor)=>r.history.find(e=>e.stage===stage&&(!actor||e.actor===actor));
for(const [title,mutate] of [
 ['a missing case',r=>r.pop()],
 ['a missing seed call',r=>r[0].history[0].calls.pop()],
 ['a repeated first effect',r=>r[1].history[0].calls[3].tool.replay=false],
 ['a changed assembly',r=>event(r[0],'prepared').assembly='wrong'],
 ['a different snapshot',r=>event(r[1],'read','proof').revision=5],
 ['a serialized read',r=>event(r[0],'read','timer').tick=4000],
 ['a request completed before the other entered',r=>event(r[0],'prepared').timing.end=1],
 ['no shared SDK activity',r=>event(r[1],'prepared').trace.starts--],
 ['an invented live exchange',r=>event(r[1],'prepared').trace.pending[4]++],
 ['a changed signal',r=>event(r[1],'fresh').signal.revision=5],
 ['an outdated write accepted',r=>event(r[0],'write','timer').changed=1],
 ['a lost revision update',r=>event(r[1],'retry').after=5],
 ['an operator stop undone',r=>event(r[2],'fresh').decision.action='Finish'],
 ['a stale finish treated as successful',r=>r[2].outcomes[0].reason='committed'],
 ['an early expiry',r=>event(r[3],'write').reason='expired'],
 ['a late decision passed off as an early one',r=>event(r[4],'prepared').ready=4251],
 ['a sample taken before cutoff',r=>event(r[4],'write').at=4250],
 ['a finish committed after the cutoff',r=>event(r[4],'write').changed=1],
 ['a changed deadline',r=>event(r[4],'fresh').decision.next.deadline=4500],
 ['a retry that issued another effect',r=>event(r[4],'retry').action='Issue'],
 ['a lost duplicate rejection',r=>event(r[4],'check','duplicate').decision.action='Finish'],
 ['an untraced extra call',r=>event(r[4],'check','timer').trace.finishes++],
 ['a pending SDK request',r=>event(r[4],'check','timer').trace.pending[0]++],
 ['a lost persisted decision',r=>r[1].reopened.state.revision--],
 ['a duplicate effect after restart',r=>r[0].reopened.tool.units++],
 ['an incomplete diagnostic trail',r=>r[3].reopened.entries--]
])test('reject '+title,()=>{
 const d=structuredClone(a);mutate(d.runs[1].results);
 assert.throws(()=>check(d),assert.AssertionError);
});
