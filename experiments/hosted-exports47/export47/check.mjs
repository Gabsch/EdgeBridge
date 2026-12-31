import {modes,kinds,fields,phases,plan} from './binding/plan.mjs';
import {createHash} from 'node:crypto';
import {readFileSync as file} from 'node:fs';
import assert from 'node:assert/strict';

export const decode=row=>Object.fromEntries(fields.map((f,i)=>[f,row?.[i]??-1]));
function validate(r){
 const errors=[];
 function need(condition,reason){if(!condition)errors.push(reason)}
 const {kind,mode}=r;
 const host=mode==='buffer'||mode==='direct';
 const id=kind==='id';
 const local={id:200,deny:403,range:416,unknown:404}[kind];
 const partial=kind==='fault'&&mode==='direct';
 const success=['fixed','chunks','pause'].includes(kind);
 const status=local??(success||partial?200:502);
 const bytes=id?36:partial?257:success?262144:0;
 need(r.trace===1&&r.instance>=1&&r.starts>=1&&r.starts===r.finishes&&r.pumps>=1,'lifecycle');
 need(r.calls===Number(!local),'origin-call-count');
 need(r.managed===(local??(host?204:status)),'managed-status');
 need(r.status===status,'status');
 need(r.complete===Number(!partial),'response-end');
 need(r.bytes===bytes&&r.valid===1,'bytes');
 need(bytes>0?r.chunks>0&&r.chunks<=r.bytes:r.chunks===0,'chunks');
 need(r.length===(id?36:status===200?262144:-1),'length-header');
 need(r.contentType===(id?1:status===200?2:0),'content-type');
 need(r.cache===Number(!id)&&r.leak===0,'headers');
 need(r.headersMs>=0&&r.totalMs>=r.headersMs,'clock');
 need(bytes>0?r.firstMs>=r.headersMs&&r.firstMs<=r.totalMs:r.firstMs===-1,'first-byte');
 need(!host&&success?r.delta>=262144:r.delta===-1,'managed-allocation');
 const expectedPulls=host||local?0:success?262144:kind==='fault'?257:0;
 need(r.pulls===expectedPulls,'managed-pulls');
 need(expectedPulls>0?r.reads>0&&r.reads<=expectedPulls+1:r.reads===0,'managed-reads');
 return errors;
}
// A failed attempt remains a row. A malformed wave cannot provide a warm pair.
export function inspect(w){
 const phase=w.phase,expected=plan(phase);
 const input=Array.isArray(w.rows)?w.rows:[];
 const issues=[];
 if(w.error!==undefined)issues.push('caller-error');
 if(input.length!==expected.length)issues.push('row-count');
 const positions=new Map();
 for(const [i,row] of input.entries()){
   if(!Array.isArray(row)||row.length!==fields.length||
      !row.every(x=>Number.isSafeInteger(x)&&x>=-2&&x<100000000)){
     issues.push('row-shape');continue;
   }
   const index=row[1];
   if(index!==i)issues.push('row-order');
   if(index<0||index>=expected.length){issues.push('unexpected-position');continue}
   if(positions.has(index)){issues.push('duplicate-position');positions.set(index,null);continue}
   positions.set(index,row);
 }
 const history=new Map(),sequence=new Map();
 const rows=[];
 let continuous=true;
 for(const s of expected){
  const packed=positions.get(s.index);
  const rec=decode(packed);
  const row={...rec,...s};
  const notes=[];
  if(!packed)notes.push('no-row');
  else{
   if(rec.phase!==phase||modes[rec.mode]!==s.mode||kinds[rec.kind]!==s.kind)notes.push('step');
   notes.push(...validate(row));
   const old=sequence.get(row.instance);
   if(row.instance>0){
     if(old===undefined&&row.instance!==sequence.size+1&&continuous)notes.push('marker');
     if(old!==undefined&&(row.starts<=old||continuous&&row.starts!==old+1))notes.push('counter');
     if(row.starts>0)sequence.set(row.instance,row.starts);
   }
  }
  const warm=history.get(row.instance)??new Set();
  row.prior=[...warm];
  row.firstUse=row.starts>0?row.starts===1:null;
  row.notes=notes;
  row.verified=notes.length===0;
  if(!row.verified)continuous=false;
  if(row.verified&&['timed','warmup'].includes(row.lane)){
    warm.add(row.mode);
    history.set(row.instance,warm);
  }
  rows.push(row);
 }
 const failures=rows.filter(r=>!r.verified).map(r=>r.id);
 return {phase,complete:failures.length===0&&issues.length===0,verified:rows.length-failures.length,
         failures,issues,rows};
}
const sha=b=>createHash('sha256').update(b).digest('hex');
const contents=path=>file(new URL(path,import.meta.url));
export const read=()=>JSON.parse(contents('local.json'));
export function check(data){
 assert.equal(data.version,'workerd 2026-12-17');
 assert.equal(data.date,'2026-01-01');
 assert.deepEqual(data.flags,['new_module_registry','enable_request_signal']);
 assert.deepEqual(data.runs.map(r=>r.compat),[false,true]);
 assert.equal(sha(contents('Program.cs')),'50bc6548f1844c8bca389322ea3a53222ae34ed7d16c09d0841fda5fe79387ea');
 assert.equal(Object.keys(data.digests).length,15);
 assert.equal(sha(JSON.stringify(data.digests)),'6b861aa91c2eb920ab70dbe4d79410b9cf0e528bd0d7961d8d8d9464f68a0bca');
 const paths='entry.mjs reader.mjs ordinary.mjs cases.mjs base-cases.mjs source.mjs local.mjs plan.mjs wave.mjs caller.mjs'.split(' ');
 assert.deepEqual(data.fixture,Object.fromEntries(paths.map(f=>[f,sha(contents(f==='local.mjs'?f:'binding/'+f))])));
 for(const run of data.runs){
   assert.deepEqual(run.waves.map(w=>w.phase),phases);
   let count=0,calls=0,timed=0;
   for(const w of run.waves){
     const result=inspect(w);
     assert.deepEqual(result.issues,[]);
     for(const r of result.rows){
       assert.deepEqual(r.notes,[],r.id+' '+r.notes.join(','));
       assert.equal(r.instance,1);
       assert.equal(r.starts,++count);
       calls+=r.calls;
       if(r.lane==='timed'){
         assert.equal(r.prior.length,4);timed++;
         const reads=r.mode==='stock'?64:r.mode==='window'?8:0;
         assert.equal(r.reads,r.kind==='chunks'&&reads>0?256:reads);
       }
     }
     assert(result.complete);
     assert(result.rows.length+1+result.rows.reduce((n,r)=>n+r.calls,0)<=27);
   }
   assert.deepEqual([count,calls,timed],[108,80,32]);
 }
 return true;
}
if(import.meta.main){
 check(process.argv[2]?JSON.parse(file(process.argv[2])):read());
 console.log('Verified two graphs, 16 waves, 216 managed dispatches, 160 source calls and 64 timed transfers.');
}
