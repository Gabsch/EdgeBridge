import {read,local} from './check.mjs';
import {plan,unpack} from './binding/schedule.mjs';

export const median=values=>{
 const sorted=values.slice().sort((a,b)=>a-b);
 if(!sorted.length||!sorted.every(Number.isFinite))return null;
 return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;
};
export function group(d){
 const waves=local(d),groups=[],policies=[];
 for(const [i,shape] of ['fixed','fragmented','mixed'].entries()){
  const items=waves.filter(w=>Math.floor(w.phase/2)===i&&!w.first);
  groups.push({shape,n:items.length,processCpuMs:median(items.map(x=>x.cpuMs)),
   outerMs:+median(items.map(x=>x.elapsedMs)).toFixed(3)});
 }
 for(const name of ['fixed','fixedFragments']){
  for(const mode of ['default','declared']){
   const rows=d.runs.flatMap(r=>r.waves.flatMap(w=>w.rows.filter((o,i)=>{
    const step=plan(w.phase)[i];return step.mode===mode&&step.name===name&&step.kind==='timed';
   })));
   policies.push({name,mode,n:rows.length,elapsedMs:median(rows.map(o=>o.elapsed)),
       pumps:median(rows.map(o=>unpack(o.record).pumps))});
  }
 }
 return {groups,policies};
}
const {groups,policies}=group(read('local.json'));
console.table(groups);console.table(policies);
