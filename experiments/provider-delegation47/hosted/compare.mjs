import {load,analyze} from './analyze.mjs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
export function median(values){
 if(!values.length)return null;
 assert(values.every(x=>Number.isFinite(x)&&x>=0));
 const s=[...values].sort((a,b)=>a-b);
 return (s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2;
}
export function compare(h){
 const {pairs,diagnostics}=analyze(h);
 const metrics=[];
 for(const route of ['Separate','Nested'])for(const body of ['fixed','fixedFragments']){
   const group=pairs.filter(p=>p.route===route&&p.body===body);
   for(const clock of ['elapsedMs','wallMs','cpuMs']){
     const ok=group.filter(p=>p[clock]!==null);
     const stock=median(ok.map(p=>p[clock][0])),candidate=median(ok.map(p=>p[clock][1]));
     metrics.push({route,body,clock,pairs:ok.length,possible:group.length,stock,candidate,
       wins:ok.filter(p=>p[clock][1]<p[clock][0]).length,
       ratio:candidate>0?+(stock/candidate).toFixed(3):null,
       reductionPercent:stock>0?+((1-candidate/stock)*100).toFixed(1):null});
   }
 }
 const counters=[];
 for(const body of ['fixed','fixedFragments'])for(const mode of ['default','declared']){
   const rows=pairs.filter(p=>p.eligible&&p.body===body).map(p=>diagnostics.find(r=>r.id===(mode==='default'?p.stock:p.candidate)));
   counters.push({body,mode,count:rows.length,...Object.fromEntries(['blocks','reads','pumps'].map(k=>[k,median(rows.map(r=>r[k]))]))});
 }
 return {metrics,counters};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const a=compare(load());
 console.table(a.metrics);
 console.table(a.counters);
}
