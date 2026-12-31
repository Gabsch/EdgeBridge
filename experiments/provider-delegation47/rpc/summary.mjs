import {check,read} from './verify.mjs';
import {arms} from './plan.mjs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {readFileSync as file} from 'node:fs';
import assert from 'node:assert/strict';

function median(values){
  const v=values.slice().sort((a,b)=>a-b);
  return (v[Math.floor(v.length/2)]+v[Math.floor((v.length-1)/2)])/2;
}
const ms=n=>Math.round(n/10)/100;
export function summary(data){
  const rows=check(data);
  const timed=rows.filter(o=>o.kind==='timed');
  const results=[];
  for(const name of ['fixed','fixedFragments']){
    for(const {route,mode} of arms){
      const samples=timed.filter(o=>o.route===route&&o.mode===mode&&o.name===name);
      assert.equal(samples.length,12);
      const med=k=>median(samples.map(s=>s[k]));
      const http=samples.map(s=>timed.find(o=>o.route==='http'&&o.name===s.name&&o.salt===s.salt&&o.mode===s.mode&&o.compat===s.compat));
      assert(http.every(Boolean));
      results.push({name,route,mode,n:samples.length,ms:ms(med('elapsedUs')),
        plainMs:ms(median(samples.filter(s=>!s.compat).map(s=>s.elapsedUs))),
        nodeMs:ms(median(samples.filter(s=>s.compat).map(s=>s.elapsedUs))),
        winsVsHTTP:route==='http'?null:samples.filter((s,i)=>s.elapsedUs<http[i].elapsedUs).length,
        processCpuTotalMs:samples.reduce((sum,s)=>sum+s.cpuTicks,0)*1000/data.hz,
        blocks:med('blocks'),pumps:med('pumps'),managedReads:med('managedReads'),allocated:med('allocated')});
    }
  }
  return results;
}
export function outcomes(data){
 const rows=check(data);
 const body=rows.filter(r=>r.kind==='timed');
 const times=body.filter(r=>r.mode==='declared').map(row=>{
   const stock=body.find(other=>other.route===row.route&&other.name===row.name&&other.salt===row.salt&&
      other.compat===row.compat&&other.mode==='default');
   assert(stock);
   return {name:row.name,route:row.route,win:row.elapsedUs<stock.elapsedUs};
 });
 return {
   dispatches:data.runs.reduce((n,r)=>n+r.rows.length,0),
   sends:rows.length,
   providerEntries:data.runs.reduce((n,r)=>n+r.facts.length,0),
   serializationFailures:rows.filter(r=>r.denied).length,
   before:rows.filter(r=>r.name==='before').length,
   canceledAfterPrefix:rows.filter(r=>r.name==='declaredPause').length,
   injectedFaults:rows.filter(r=>r.kind==='fault').length,
   complete:rows.filter(r=>r.outcome==='eof').length,
   recovered:rows.filter(r=>r.kind==='recovery').length,
   largerReaderWins:['fixed','fixedFragments'].map(name=>({
      name,wins:times.filter(r=>r.name===name&&r.win).length,total:times.filter(r=>r.name===name).length
   }))
 };
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
{
 const data=process.argv[2]?JSON.parse(file(process.argv[2])):read();
 console.table(summary(data));
 console.log(outcomes(data));
}
