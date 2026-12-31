import {test} from 'node:test';
import assert from 'node:assert/strict';
import {check,load} from './check.mjs';

test('archived controls',()=>assert.deepEqual(check(load()),{rows:50,callbacks:22}));
for(const [name,change] of [
  ['source mismatch',d=>d.sources['run.mjs']=''],
  ['lost boundary configuration',d=>d.trials.splice(6,1)],
  ['unproved restart',d=>d.trials[1].replaced=false],
  ['missing positive control',d=>d.trials[2].modes[0].observed.wake=null],
  ['no quiet observation window',d=>d.trials[1].observeAt=d.trials[1].due],
  ['undeleted SQL row',d=>d.trials[0].modes[2].after.generation=1],
  ['undeleted KV row',d=>d.trials[0].modes[2].after.token=1],
  ['missing stale alarm',d=>d.trials[0].modes[2].after.alarm=null],
  ['replaced alarm',d=>d.trials[0].modes[4].ready.alarm++],
  ['stale generation',d=>d.trials[1].modes[4].observed.wake.generation=1],
  ['duplicate callback',d=>d.trials[0].modes[2].observed.wake.count++],
  ['unexpected retry',d=>d.trials[0].modes[2].observed.wake.isRetry=true],
  ['uncanceled wake',d=>d.trials[8].modes[3].observed.wake=d.trials[8].modes[2].observed.wake],
  ['early callback',d=>d.trials[1].modes[2].observed.wake.at=d.trials[1].due-1],
  ['callback after driver observation',d=>d.trials[1].modes[2].observed.wake.at=d.trials[1].observeAt+1],
  ['inaccurate opt-in',d=>d.trials[2].spec.flags=[]]
]){
  test('reject '+name,()=>{const d=load();change(d);assert.throws(()=>check(d))});
}
