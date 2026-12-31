import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {read,check,summary} from './check.mjs';
const a=read(),b=JSON.parse(file(new URL('repeat.json',import.meta.url)));
test('two full runs preserve the observed contracts including partial 200',()=>{
 for(const data of [a,b]){
  check(data);
  assert.equal(summary(data).length,16);
  assert.equal(data.runs.flatMap(r=>r.rows).length,228);
 }
 const stable=x=>x.runs.map(r=>r.rows.map(({mode,kind,round,completed,status,bytes,exactPrefix,headers,assembly,trace:t})=>
  ({mode,kind,round,completed,status,bytes,exactPrefix,headers,assembly,calls:t.calls,managed:t.managed,pulls:t.pulls})));
 assert.deepEqual(stable(a),stable(b));
});
for(const [title,kind,mode,change] of [
 ['unexpected origin call','deny','buffer',r=>r.trace.calls++],
 ['mixed activation','old','direct',r=>r.trace.mono++],
 ['leaked local header','fixed','buffer',r=>r.headers['x-local-object']='v7'],
 ['wrong status at approval','fixed','direct',r=>r.trace.managed=200],
 ['extra read by agent','chunks','buffer',r=>r.trace.pulls=257],
 ['release before failure','fault','buffer',r=>r.bytes=257],
 ['late failure hidden','fault','direct',r=>r.completed=true],
 ['late failure presented as baseline','fault','direct',r=>r.status=502],
 ['receiver claims complete buffer','fault','direct',r=>r.bytes=262144],
 ['wrong bytes','chunks','direct',r=>r.exactPrefix=false],
 ['outstanding exchange','fixed','window',r=>r.trace.pending[4]++],
 ['read count','chunks','stock',r=>r.trace.reads--],
 ['invalid timing','fixed','buffer',r=>r.firstUs=1],
 ['zero CPU','fixed','stock',r=>r.cpuUs=0],
 ['wrong sequence','id','stock',r=>r.round=9],
 ['content length','short','window',r=>r.headers['content-length']='262144'],
 ['missing revision','unknown','buffer',r=>r.status=200],
 ['range delivered','range','buffer',r=>r.status=206]
]){
 test(title,()=>{
  const changed=structuredClone(a);
  change(changed.runs[1].rows.find(r=>r.kind===kind&&r.mode===mode));
  assert.throws(()=>check(changed));
 });
}
