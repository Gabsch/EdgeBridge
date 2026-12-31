import {test} from 'node:test';
import assert from 'node:assert/strict';
import caller from './binding/caller.mjs';
import {collect} from './binding/wave.mjs';
import {plan,phases,fields,modes,signature} from './binding/plan.mjs';
import {read,check,inspect,decode} from './check.mjs';
const dataset=read();
const fresh=(phase=0)=>structuredClone(dataset.runs[0].waves[phase]);
const set=(w,i,k,v)=>{w.rows[i][fields.indexOf(k)]=v};
test('entire local package verifies in both runtime modes',()=>assert(check(dataset)));
test('each producer rotates all positions and transitions once',()=>{
 for(const kind of ['fixed','chunks']){
  const rows=phases.flatMap(plan).filter(s=>s.lane==='timed'&&s.kind===kind);
  const visits=new Set(),transitions=new Set();
  for(let i=0;i<4;i++){
    const group=rows.filter(s=>s.round===i);
    assert.deepEqual(group.map(r=>r.mode).sort(),[...modes].sort());
    group.forEach(({mode},j)=>{
     visits.add(mode+' '+j);
     if(j>0)transitions.add(group[j-1].mode+' '+mode);
    });
  }
  assert.equal(visits.size,16);
  assert.equal(transitions.size,12);
 }
});
test('all plans bounded, unique and include final identity',()=>{
 const ids=new Set();
 for(const p of phases){
   const rows=plan(p);
   assert.equal(rows[0].kind,'id');assert.equal(rows.at(-1).kind,'id');
   const source=rows.filter(r=>!['deny','unknown','range','id'].includes(r.kind));
   assert(1+rows.length+source.length<=27);
   for(const {id} of rows){assert.match(id,/^[0-7]-\d\d$/);ids.add(id)}
 }
 assert.equal(ids.size,108);
 assert.throws(()=>plan(8));
});
test('packet contains only the agreed numeric columns',()=>{
 for(const {waves} of dataset.runs)for(const w of waves){
  assert(JSON.stringify(w).length<1800);
  for(const a of w.rows){
   assert.equal(a.length,26);
   assert(a.every(n=>Number.isSafeInteger(n)&&n>=-2&&n<100000000));
  }
 }
});
const cases=[
 [0,5,'phase',2],[0,5,'mode',1],[0,5,'kind',4],[0,5,'status',404],
 [0,5,'length',262143],[0,5,'valid',0],[0,5,'managed',204],
 [0,5,'cache',0],[0,5,'leak',1],[0,5,'contentType',1],[0,5,'calls',2],
 [0,6,'starts',17],[0,6,'instance',7],[0,6,'trace',0],
 [0,6,'firstMs',-1],[0,6,'totalMs',-1],[0,6,'reads',0],[0,6,'pulls',0],
 [0,6,'pumps',0],[0,6,'delta',-1],[0,8,'pulls',262144],[0,8,'managed',200],
 [4,1,'calls',1],[5,4,'status',200],[6,9,'complete',0],
 [7,3,'status',200],[7,4,'complete',1],[7,4,'bytes',0],[7,4,'valid',0],[7,9,'bytes',35]
];
for(const [p,i,k,v] of cases)test('retain and reject changed '+p+'-'+i+' '+k,()=>{
 const w=fresh(p);set(w,i,k,v);const r=inspect(w);
 assert.equal(r.complete,false);
 assert.equal(r.rows[i].verified,false);
 assert.equal(r.rows.length,plan(p).length);
});
test('direct failure is a verified observation of the changed error contract',()=>{
 const rows=inspect(fresh(7)).rows;
 assert.deepEqual(rows.slice(1,5).map(r=>[r.status,r.bytes,r.complete,r.verified]),
  [[502,0,1,true],[502,0,1,true],[502,0,1,true],[200,257,0,true]]);
 assert(rows.slice(5,9).every(r=>r.lane==='recovery'&&r.status===200&&r.bytes===262144));
});
test('missing wave keeps every position and no warm observations',()=>{
 const a=inspect({phase:7,error:1});
 assert(!a.complete&&a.verified===0&&a.rows.length===10);
 assert(a.rows.every(r=>!r.verified&&r.prior.length===0&&r.firstUse===null));
});
test('duplicate, missing, reordered or malformed rows invalidate a wave',()=>{
 for(const mutate of [rows=>rows.push(rows[1]),rows=>rows.splice(3,1),rows=>rows.reverse(),
    rows=>rows[3].push(4),rows=>rows[3][2]='x',rows=>rows[3][2]=undefined]){
  const w=fresh(0);mutate(w.rows);const r=inspect(w);
  assert(!r.complete&&r.issues.length&&r.rows.length===14);
 }
});
test('prior warmth follows the actual marker and excludes the identity operation',()=>{
 const w=fresh(0);
 for(let i=4;i<w.rows.length;i++){
   set(w,i,'instance',2);set(w,i,'starts',i-3);set(w,i,'finishes',i-3);
 }
 const a=inspect(w);
 assert(a.complete);
 assert.equal(a.rows[4].firstUse,true);
 assert.deepEqual(a.rows[4].prior,[]);
 assert.deepEqual(a.rows[5].prior,['stock']);
 assert.deepEqual(a.rows[8].prior,['stock','window','direct']);
 assert.equal(a.rows[9].prior.length,4);
 assert.deepEqual(a.rows[1].prior,[]);
});
test('missing build module and changed source are rejected',()=>{
 const a=structuredClone(dataset);delete a.digests['index.js'];assert.throws(()=>check(a));
 const b=structuredClone(dataset);b.fixture['caller.mjs']='fake';assert.throws(()=>check(b));
});
test('a rejected fetch reveals neither its error nor its headers',async()=>{
 const packet=await collect({fetch(){throw Error('fake upstream diagnostic')}},7);
 assert(!JSON.stringify(packet).includes('fake'));
 const result=inspect(packet);
 assert(!result.complete&&result.verified===0);
 assert(result.rows.every(r=>r.status===-1&&r.trace===0));
});
test('untrusted body and marker never enter the exported packet',async()=>{
 const target={fetch(url){
   const id=url.split('/').at(-1);
   return new Response('untrusted sample',{headers:{'x-lab':JSON.stringify({
    id,marker:'X'.repeat(36),starts:'identifier',finishes:{},
    pending:[0,0,0,0,0],calls:-999999,delta:Infinity
   })}});
 }};
 const packet=await collect(target,4);
 assert(!/untrusted|sample|XXXXX|identifier/.test(JSON.stringify(packet)));
 const item=decode(packet.rows[0]);
 assert.equal(item.valid,0);assert.equal(item.starts,-1);assert.equal(item.calls,-1);
 assert.equal(inspect(packet).verified,0);
});
test('wrong managed assembly fails the caller byte check',async()=>{
 const packet=await collect({fetch(){return new Response('a'.repeat(signature.length))}},0);
 assert.equal(decode(packet.rows[0]).valid,0);
});
test('scheduled requests are bounded and non-retrying',async t=>{
 const at=Date.UTC(2026,11,31,9,0);
 const now=t.mock.method(Date,'now',()=>at);
 const out=t.mock.method(console,'log',()=>{});
 let noRetry=0;
 const paths=[];
 const env={START_MS:String(at),APP:{fetch(url){paths.push(new URL(url).pathname);throw Error('diagnostic')}}};
 const fire=(time,options=env)=>caller.scheduled({scheduledTime:time,noRetry(){noRetry++}},options);
 await fire(at-60000);await fire(at+60000);await fire(at,{...env,START_MS:'invalid'});
 await fire(at+480000);
 now.mock.mockImplementation(()=>at+480000);
 await fire(at+480000);await fire(at+420000);
 assert.equal(noRetry,6);assert.equal(paths.length,0);assert.equal(out.mock.callCount(),0);
 for(const p of phases){
  const time=at+p*60000;now.mock.mockImplementation(()=>time+200);
  await fire(time);
  const line=out.mock.calls[p].arguments[0];
  assert(line.startsWith('EXPORT47=')&&!line.includes('diagnostic'));
  assert.equal(JSON.parse(line.slice('EXPORT47='.length)).phase,p);
 }
 assert.equal(noRetry,14);assert.deepEqual(paths,phases.flatMap(plan).map(s=>'/'+s.mode+'/'+s.kind+'/'+s.id));
 assert.equal(out.mock.callCount(),8);
});
