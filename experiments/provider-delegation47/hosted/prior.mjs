import {hash,read} from '../bursts/check.mjs';
import {plan} from '../bursts/binding/schedule.mjs';
import {analyze,load} from './analyze.mjs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
export function prior(h){
 assert.equal(hash('../hosted/prior72.json'),'e071891e54e28734780c1e492c79fc0f0032a5301bbe94373a629736499f3d58');
 const old=read('../hosted/prior72.json');
 for(const k of ['source','date','flags'])assert.deepEqual(old[k],h[k]);
 assert.deepEqual(Object.keys(old.app).sort(),Object.keys(h.moduleHashes.app).sort());
 assert.deepEqual(Object.keys(old.app).filter(k=>old.app[k]!==h.moduleHashes.app[k]).sort(),['entry.mjs','schedule.mjs','wave.mjs']);
 assert.equal(old.steps.filter(r=>r.returned).length,6);
 assert.equal(old.steps.filter(r=>r.outcome==='exceededCpu').length,5);
 assert.equal(old.steps.filter(r=>r.outcome===null).length,4);
 const a=analyze(h);
 return plan(4).slice(0,7).map(({name,salt,mode,kind,id},i)=>{
   const p=old.steps[i],r=a.diagnostics.find(s=>s.id==='step/'+id);
   assert.deepEqual([p.shape,p.salt,p.mode,p.kind],[name,salt,mode,kind]);
   return {index:i,name,salt,mode,oldOutcome:p.outcome,oldCPU:p.cpuMs,currentResult:r.result,currentCPU:r.cpuMs,currentOutcome:r.provider,counter:r.counter};
 });
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))console.table(prior(load()));
