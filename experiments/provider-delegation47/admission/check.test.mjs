import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {check} from './check.mjs';
const a=JSON.parse(file(new URL('results.json',import.meta.url)));
test('both captures match exactly and validate separately',()=>{
 const b=JSON.parse(file(new URL('repeat.json',import.meta.url)));
 check(a);check(b);assert.deepEqual(a,b);
});
for(const [title,change] of [
 ['a missing trial',r=>r.pop()],
 ['a missing permission',r=>r[0].final[1].permit=null],
 ['a changed version',r=>r[1].final[3].permit='v8'],
 ['a fourth live allocation',r=>r[1].snapshots[3].peak+=262144],
 ['a missing third hold',r=>r[1].snapshots[3].held.pop()],
 ['a prefix counted instead of its full reservation',r=>r[2].final[3].charged=257],
 ['a fetch before admission',r=>r[1].final[2].usedAtFetch=262144],
 ['an allocation under pressure',r=>r[0].final[4].allocated=262144],
 ['an overflow fetch',r=>r[0].final[4].calls++],
 ['an unrecorded producer call',r=>r[0].snapshots[3].producer.push({id:'overflow'})],
 ['a permit on denied input',r=>r[1].final[5].permit='v7'],
 ['a C# rejection replaced by an admission error',r=>r[0].replies[2].status=503],
 ['a range answered with the full body',r=>r[1].replies[4].status=200],
 ['a changed managed assembly',r=>r[2].replies[5].assembly='changed'],
 ['an unexpected managed origin',r=>r[3].snapshots[4].sdk.unexpected++],
 ['an SDK exchange left open',r=>r[2].snapshots[3].sdk.pending[4]++],
 ['a premature response on failure',r=>r[3].replies[6].bytes=257],
 ['a synthetic result mistaken for a received response',r=>r[0].replies[7].status=499],
 ['a deadline mislabeled as a disconnect',r=>r[4].final[3].reason='signal'],
 ['a timeout missing at the connected client',r=>r[5].replies[7].status=200],
 ['a failure to stop the origin',r=>r[0].snapshots[8].producer[2].state='holding'],
 ['an unmatched reader lock',r=>r[1].final[3].unlocks=0],
 ['a lost release',r=>r[2].snapshots[8].released-=262144],
 ['a missing handoff',r=>r[3].snapshots[5].handedOff=0],
 ['an already consumed response',r=>r[2].unreadAfter=false],
 ['a corrupted sibling',r=>r[3].replies[8].valid=false],
 ['a leaked permit',r=>r[2].replies[9].headers['x-local-object']='v7'],
 ['a failed recovery',r=>r[2].replies[9].status=503]
])test('reject '+title,()=>{
 const d=structuredClone(a);change(d.runs);assert.throws(()=>check(d),assert.AssertionError);
});
