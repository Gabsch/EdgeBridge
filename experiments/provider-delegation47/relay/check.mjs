import {createHash} from 'node:crypto';
import {readFileSync as file} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const raw=p=>file(new URL(p,import.meta.url));
const sha=p=>createHash('sha256').update(raw(p)).digest('hex');
export const read=()=>JSON.parse(raw('results.json'));
const median=values=>{
 const a=values.slice().sort((x,y)=>x-y);
 assert(a.length&&a.every(Number.isFinite));
 return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;
};
const modes=['stock','window','buffer','direct'];
const controls=['deny','unknown','range','down','old','short','unannounced','oversize','pause','fault','fixed','chunks'];
function expected(compat){
 const rows=[['stock','id',-2]];
 for(const k of controls)for(const m of modes)rows.push([m,k,-1]);
 for(let r=0;r<8;r++)for(const k of r%2?['chunks','fixed']:['fixed','chunks'])
  for(let i=0;i<4;i++)rows.push([modes[(r+(compat?3-i:i))%4],k,r]);
 return [...rows,['stock','id',8]];
}
function validate(o,i){
 const {mode,kind,trace:t,headers:h}=o,id=kind==='id';
 const direct=mode==='direct',host=mode==='buffer'||direct;
 const noFetch={deny:403,range:416,unknown:404,id:200}[kind];
 const abort=direct&&kind==='fault';
 const status=noFetch??((['fixed','chunks','pause'].includes(kind)||abort)?200:502);
 assert.equal(t.starts,i+1);assert.equal(t.finishes,t.starts);
 assert.equal(t.mono,1);assert.equal(t.retired+t.timeouts,0);assert(t.pumps>0);
 assert.equal(t.transport,'base64-v1');assert.deepEqual(t.pending,[0,0,0,0,0]);
 assert.equal(t.calls,noFetch?0:1);
 assert.equal(t.managed,noFetch??(host?204:status));
 assert.equal(o.status,status);assert.equal(o.completed,!abort);
 assert.equal(o.bytes,id?36:abort?257:status===200?262144:0);
 if(id)assert.match(o.assembly,/^[0-9a-f-]{36}$/);
 else assert.equal(o.exactPrefix,true);
 assert.deepEqual(h,{'cache-control':id?null:'private, no-store',
   'content-type':id?'text/plain; charset=utf-8':status===200?'application/octet-stream':null,
   'content-length':id?'36':status===200?'262144':'0','content-range':null,
   'x-hint':null,'x-local-object':null,'x-object':null});
 if(host||noFetch)assert.equal(t.pulls+t.reads,0);
 else if(status===200){
   assert.equal(t.pulls,o.bytes);
   if(kind==='fixed')assert.equal(t.reads,mode==='stock'?64:8);
   if(kind==='chunks')assert.equal(t.reads,256);
   assert(t.delta>=262144);
 }else if(kind==='fault')assert.equal(t.pulls,257);
 assert(o.totalUs>=o.headersUs&&o.headersUs>0&&o.cpuUs>0&&o.cpuTicks>=0&&o.processPeakKiB>0);
 if(o.bytes)assert(o.firstUs>=o.headersUs&&o.totalUs>=o.firstUs);
}
export function check(data,pinned=true){
 assert.deepEqual(data.runs.map(r=>r.compat),[false,true]);
 assert.equal(data.date,'2026-01-01');assert.match(data.version,/^workerd 2026-12-17\b/);
 assert.deepEqual(data.flags,['new_module_registry','enable_request_signal']);
 const m=JSON.parse(raw('../builds/relay.json'));
 assert.equal(m.files.length,15);assert.equal(m.main,'RelayCheck.Worker');
 if(pinned)assert.deepEqual(data.digests,Object.fromEntries(m.files.map(f=>[f.name,f.sha256])));
 assert.deepEqual(Object.keys(data.fixture).sort(),["base-cases.mjs", "cases.mjs", "entry.mjs", "ordinary.mjs", "reader.mjs", "source.mjs"]);
 for(const [name,hex] of Object.entries(data.fixture))assert.equal(
   sha(['entry.mjs','source.mjs'].includes(name)?name:'../bursts/binding/'+name),hex);
 const asm=data.runs[0].rows[0].assembly;
 if(pinned)assert.equal(asm,'9c6c0eb3-5b60-4cf5-b49f-e1d8da1c04ad');
 for(const {compat,rows} of data.runs){
   assert.deepEqual(rows.map(o=>[o.mode,o.kind,o.round]),expected(compat));
   rows.forEach(validate);
   assert.equal(rows[0].assembly,asm);
   assert.equal(rows.at(-1).assembly,asm);
 }
 return true;
}
export function summary(data){
 const output=[];
 for(const {compat,rows} of data.runs){
  for(const name of ['fixed','chunks']){
   const select=m=>rows.filter(r=>r.mode===m&&r.kind===name&&r.round>=0);
   const stock=select('stock');
   for(const mode of modes){
     const samples=select(mode);
     const field=k=>median(samples.map(r=>r[k]))/1000;
     const p95=samples.map(r=>r.totalUs).sort((a,b)=>a-b)[Math.ceil(samples.length*.95)-1]/1000;
     output.push({compat,name,mode,count:samples.length,ms:field('totalUs'),p95,firstMs:field('firstUs'),
       processCpuMs:field('cpuUs'),pumps:median(samples.map(o=>o.trace.pumps)),
       ratio:+(median(stock.map(r=>r.totalUs))/median(samples.map(r=>r.totalUs))).toFixed(2),
       wins:samples.filter((x,i)=>x.totalUs<stock[i].totalUs).length});
   }
  }
 }
 return output;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const d=process.argv[2]?JSON.parse(file(process.argv[2])):read();
 check(d,!process.argv[2]);console.table(summary(d));
}
