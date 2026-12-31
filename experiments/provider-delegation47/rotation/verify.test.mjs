import {check,read} from './verify.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
test('both local runtimes satisfy the fixture',()=>check(read()));
for(const [description,change] of [
 ['unexpected host start',r=>r[0].data.hostStarts++],
 ['implicit fallback',r=>r[10].data.attempts++],
 ['lost revision refusal',r=>r[12].serviceStatus=200],
 ['extra retry',r=>r[15].data.calls.push(r[15].data.calls[0])],
 ['misrouted green',r=>r[7].data.calls[0].seen='blue'],
 ['masked negative control',r=>r[3].data.calls[0].seen='green'],
 ['provider label ignored',r=>r[15].data.calls[0].refused=false],
 ['lost managed failure',r=>r[15].data.text=r[16].data.text],
 ['wrong bytes',r=>r[16].data.text=r[16].data.text.replace('4097 4097','4097 4096')],
 ['no overlap',r=>r[18].data.atEntry=1],
 ['aborted sibling',r=>r[18].data.calls[0].aborted=true],
 ['missed cancellation',r=>r[19].data.calls[0].aborted=false],
 ['incomplete recovery',r=>r[23].data.pending[4]=1],
 ['assembly drift',r=>r[23].data.text='other 16 16']
])test('reject '+description,()=>{const x=read();change(x.runs[1].rows);assert.throws(()=>check(x))});
