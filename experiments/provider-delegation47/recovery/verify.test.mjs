import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {readFileSync as file} from 'node:fs';
import {check} from './verify.mjs';
const source=JSON.parse(file(new URL('./results.json',import.meta.url)));
const validate=doc=>check(doc,{pinned:true});
test('all observed outcomes match the pinned build',()=>validate(source));
for(const [title,mutate] of [
  ['a lost trial',r=>r.pop()],
  ['a dropped alarm',r=>r[0].history.splice(4,1)],
  ['a changed assembly',r=>r[3].history[5].assembly='wrong'],
  ['an accepted stale approval',r=>r[1].history[1].decision.action='Schedule'],
  ['a changed retry key',r=>r[0].history[4].decision.operation='other'],
  ['an early second timer',r=>r[0].history[4].info.arrived=0],
  ['a process stopped after its third alarm',r=>r[4].stopped=r[4].before.alarm+1],
  ['an early relaunch',r=>r[5].launch=r[5].stopped],
  ['an external check before completion',r=>r[2].lastCheck=r[2].completion.at],
  ['a warm SDK in the fresh process',r=>r[0].history[5].trace.starts=6],
  ['an unchanged job',r=>r[2].after.job=1],
  ['an unchanged receiver',r=>r[6].last.tool=2],
  ['a missing 503',r=>r[1].after.lost.pop()],
  ['a premature acknowledgement',r=>r[6].before.lost[0].status=200],
  ['a third issue',r=>r[5].last.calls=3],
  ['a duplicate with a receipt',r=>r[4].last.issued=2],
  ['a hidden duplicate in the ordinary case',r=>r[2].last.issued=1],
  ['a commit on the pre-dispatch failure path',r=>r[3].last.issued=1],
  ['an invented proof',r=>r[4].completion.proof={status:200,operation:'job7/1/reserve-one',receipt:1}],
  ['a 404 reclassified as an outage',r=>r[8].completion.proof.status=503],
  ['a lookup in the wrong phase',r=>r[6].completion.phaseAtLookup='Pending'],
  ['a stale lookup revision',r=>r[6].history[6].signal.revision=4],
  ['a stale receipt accepted as valid',r=>r[0].history[5].decision.action='Finish'],
  ['an unrelated operation accepted',r=>r[5].history[6].decision.action='Finish'],
  ['an edited duplicate signal',r=>r[0].history[8].signal.receipt=2],
  ['a repeated completion',r=>r[0].history[8].decision.action='Finish'],
  ['a Review bypass',r=>r[1].after.state.phase='Done'],
  ['an extra alarm',r=>r[9].after.alarm=1],
  ['a provider retry substituted for a scheduled wake',r=>r[5].completion.entry.isRetry=true],
  ['an outstanding managed request',r=>r[9].history[5].trace.pending[0]=1]
])test('reject '+title,()=>{
  const changed=structuredClone(source);
  mutate(changed.results);
  assert.throws(()=>validate(changed),assert.AssertionError);
});
test('reject changed module digest',()=>{
  const d=structuredClone(source);
  d.digests['index.js']='0'.repeat(64);
  assert.throws(()=>validate(d),assert.AssertionError);
});
test('the original 13 module digests agree with the archived build summary',()=>{
  const meta=JSON.parse(file(new URL('../builds/alarm.json',import.meta.url)));
  assert.equal(meta.main,'AlarmWake.Worker');
  assert.equal(meta.files.length,13);
  assert.deepEqual(Object.fromEntries(meta.files.map(f=>[f.name,f.sha256])),source.digests);
});
test('a second complete run agrees after removing local timing values',()=>{
  const replay=JSON.parse(file(new URL('./repeat.json',import.meta.url)));
  validate(replay);
  const fields=new Set(['alarm','sampled','at','arrived','quietStart','firstCheck','stopStart','stopped',
    'launch','ready','lastCheck','checkedAt']);
  const strip=x=>JSON.parse(JSON.stringify(x,(name,v)=>fields.has(name)&&typeof v==='number'?'time':v));
  assert.deepEqual(strip(replay),strip(source));
});
