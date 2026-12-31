import {modules as buildModules} from '../build-identity.mjs';
import {readFileSync as file} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {plan} from './plan.mjs';
import {managed,asm} from '../bursts/check.mjs';
import {unpack} from '../bursts/binding/schedule.mjs';

export const read=()=>JSON.parse(file(new URL('results.json',import.meta.url)));
const digest=name=>createHash('sha256').update(file(new URL(name,import.meta.url))).digest('hex');
const uint=(n,min=0)=>Number.isSafeInteger(n)&&n>=min;
function verifySources(data){
  assert.equal(data.version.split('\n')[0],'workerd 2026-12-17');
  assert.equal(data.date,'2026-01-01');
  assert.deepEqual(data.flags,['new_module_registry','enable_request_signal']);
  assert(uint(data.hz,1));
  const manifest=buildModules('reader');
  assert.equal(manifest.main,'ReaderCheck.Worker');
  assert.equal(manifest.files.length,15);
  assert.deepEqual(data.digests,Object.fromEntries(manifest.files.map(f=>[f.name,f.sha256])));
  for(const [name,sha] of Object.entries(data.digests)){
    assert.match(name,/^[a-zA-Z0-9._-]+$/);
    assert.match(sha,/^[a-f0-9]{64}$/);
  }
  const modules=['run.mjs','plan.mjs','entry.mjs','source.mjs','../bursts/server.mjs','../bursts/Program.cs',
    ...['front','reader','ordinary','schedule','cases','base-cases'].map(s=>'../bursts/binding/'+s+'.mjs')];
  assert.deepEqual(data.fixture,Object.fromEntries(modules.map(k=>[k,digest(k)])));
}

function contract(spec,row,index,opt,source){
  const {record,note,cpuTicks,elapsedUs,...tag}=row;
  const {route,mode,name,kind,salt}=spec;
  assert.deepEqual(tag,spec);
  assert(uint(cpuTicks)&&uint(elapsedUs,1));
  const d=unpack(record);
  assert.deepEqual([d.status,d.mode,d.mono,d.selected,d.starts,d.finishes],[200,mode,1,'base64-v1',index+1,index+1]);
  assert(uint(d.pumps,1));
  assert.deepEqual([d.timeouts,d.retired],[0,0]);
  assert.deepEqual(d.pending,[0,0,0,0,0]);
  if(kind==='identity'){
    const sends=Math.max(0,index-1);
    assert.deepEqual(d.rows,[]);
    assert.equal(d.text,asm+' '+sends+' '+sends);
    assert.deepEqual(note,{returned:false,body:null,error:null,disposed:false});
    return;
  }
  const m=managed(d.text),j=d.rows[0];
  const rpc=route!=='http',denied=rpc&&(opt==='origin'||opt==='neither');
  const before=name==='before',pause=name==='declaredPause',fault=name==='declaredFault';
  const empty=denied||before,partial=pause||fault,complete=!partial&&!empty;
  const fragment=name==='fixedFragments',wide=!empty&&mode==='declared';
  const received=empty?0:partial?257:262144;
  const outcome=denied||fault?'http-error':before||pause?'canceled':'eof';
  const reads=empty?0:partial?1:fragment?256:64;
  assert.deepEqual([m.name,m.salt,m.chunk,m.status,m.outcome,m.length,m.received,m.errors,m.waiting,m.reads,m.largest],
    [name,salt,4096,empty?0:200,outcome,empty?-1:262144,received,0,Number(before||pause),reads,
      empty?0:partial?257:fragment?1024:4096]);
  assert(uint(m.allocated,1));
  assert.equal(d.rows.length,1);
  assert.equal(d.peakReaders,Number(!empty));
  const returned=!denied&&(!before||rpc);
  assert.deepEqual(note,{returned,body:returned?!before:null,error:denied?'signal-disabled':returned?null:'aborted',disposed:returned&&rpc});
  const switches=Number(complete&&wide);
  const blocks=empty?0:partial?2:fragment?256:wide?8:64;
  const locks=Number(!empty)+switches;
  assert.deepEqual([j.name,j.sends,j.headers,j.reader,j.length,j.pulled,j.eof,j.inFlight,j.locked,j.unlocked],
    [name+'/'+salt,1,Number(returned),returned?(wide?'byob':'default'):null,empty?null:'262144',received,Number(complete),0,locks,locks]);
  assert.deepEqual([j.reads,j.maxChunk,j.scratch,j.assigned,j.readErrors,j.cancels,j.abort],
    [blocks+Number(complete),empty?0:partial?257:fragment?1024:wide?32768:4096,Number(wide),wide?32768:0,
     Number(partial),Number(partial),empty?'headers':pause?'read':fault?'other':null]);
  assert(uint(j.maxBacking)&&j.maxBacking>=j.maxChunk);
  assert.deepEqual([j.tailSwitches,j.tailReads,j.tailBytes,j.tailErrors],
    [switches,switches*(fragment?32:1),switches*(fragment?31744:0),0]);
  if(!denied){
    const result=before?(rpc?'returned':'started'):fault?'injected':pause?'interrupted':fragment?'closed':'returned';
    assert.deepEqual(source.shift(),{route,shape:name,salt,aborted:pause||before,result});
  }
  return {...spec,elapsedUs,cpuTicks,denied,outcome,blocks,managedReads:m.reads,pumps:d.pumps,allocated:m.allocated};
}
export function check(data){
  verifySources(data);
  assert.deepEqual(data.runs.map(r=>[r.opt,r.compat]),['neither','app','origin','both'].flatMap(o=>[[o,false],[o,true]]));
  const all=[];
  for(const {opt,compat,rows,facts} of data.runs){
    const steps=plan(compat,opt),source=facts.slice();
    assert.equal(rows.length,steps.length);
    for(const [i,spec] of steps.entries()){
      const observation=contract(spec,rows[i],i,opt,source);
      if(observation)all.push({...observation,opt,compat});
    }
    assert.deepEqual(source,[]);
  }
  assert.equal(all.length,300);
  assert.equal(all.filter(o=>o.kind==='timed').length,144);
  assert.equal(all.filter(o=>o.kind==='warmup').length,24);
  assert.equal(all.filter(o=>o.kind==='flag').length,36);
  assert.equal(all.filter(o=>o.kind==='cancel').length,48);
  assert.equal(all.filter(o=>o.kind==='fault').length,24);
  assert.equal(all.filter(o=>o.kind==='recovery').length,24);
  assert.equal(all.filter(o=>o.denied).length,16);
  return all;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const data=process.argv[2]?JSON.parse(file(process.argv[2])):read();
 const rows=check(data);
 console.log('Verified '+data.runs.length+' processes, '+rows.length+' managed sends and '+rows.filter(o=>o.kind==='timed').length+' timed transfers.');
}
