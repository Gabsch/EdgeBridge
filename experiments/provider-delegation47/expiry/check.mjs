import assert from 'node:assert/strict';
import {readFileSync as file} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

export const cases=[
  {date:'2026-01-01',flags:[],preserve:true},
  {date:'2026-01-01',flags:['delete_all_deletes_alarm'],preserve:false},
  {date:'2026-02-23',flags:[],preserve:true},
  {date:'2026-02-24',flags:[],preserve:false},
  {date:'2026-02-24',flags:['delete_all_preserves_alarm'],preserve:true}
];
export const modes=['keep','cancel','erase','clear','reuse'];
export const digest=name=>createHash('sha256').update(file(new URL(name,import.meta.url))).digest('hex');
export const load=()=>JSON.parse(file(new URL('results.json',import.meta.url)));
export function check(data){
  assert.equal(data.version,'workerd 2026-12-17');
  for(const name of ['worker.mjs','run.mjs','check.mjs'])assert.equal(data.sources[name],digest(name));
  assert.equal(data.trials.length,cases.length*2);
  let rows=0, callbacks=0;
  let index=0;
  for(const spec of cases)for(const restart of [false,true]){
    const t=data.trials[index++];
    assert.deepEqual(t.spec,spec);
    assert.deepEqual(t.restart,restart);
    assert.equal(t.replaced,restart);
    assert.deepEqual(t.modes.map(x=>x.mode),modes);
    assert(Number.isSafeInteger(t.due));
    assert(t.readyAt<t.due && t.observeAt>=t.due+500);
    for(const {mode,armed,after,ready,observed} of t.modes) {
      rows++;
      const keep=mode==='keep', retained=keep||mode==='cancel';
      const fire=keep||(['erase','reuse'].includes(mode)&&spec.preserve);
      const gen=retained?1:null, finalGen=mode==='reuse'?2:gen;
      const snapshot=(generation,alarm,wake=null)=>({generation,token:generation,alarm,wake});
      assert.deepEqual(armed,snapshot(1,t.due));
      assert.deepEqual(after,snapshot(gen,fire?t.due:null));
      assert.deepEqual(ready,snapshot(finalGen,fire?t.due:null));
      if(fire) {
        callbacks++;
        const at=observed.wake?.at;
        assert(Number.isSafeInteger(at)&&at>=t.due&&at<t.observeAt);
        assert.deepEqual(observed,snapshot(finalGen,null,{count:1,generation:finalGen,token:finalGen,at,retryCount:0,isRetry:false}));
      } else assert.deepEqual(observed,snapshot(finalGen,null));
    }
  }
  return {rows,callbacks};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  console.log(check(process.argv[2]?JSON.parse(file(process.argv[2])):load()));
}
