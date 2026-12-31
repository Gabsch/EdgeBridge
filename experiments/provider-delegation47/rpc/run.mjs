import {cpSync,readFileSync as file,mkdtempSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {startWorker} from '../bursts/server.mjs';
import {plan} from './plan.mjs';
const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim();
assert.match(version,/^workerd 2026-12-17\b/);
const sha=data=>createHash('sha256').update(data).digest('hex');
const bundle=resolve(process.argv[2]||'../fixtures/reader','bundle');
const manifest=JSON.parse(file(resolve(bundle,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.main,'ReaderCheck.Worker');
assert.equal(manifest.files.length,15);
const digests={},sdk=[],q=JSON.stringify;
for(const f of manifest.files){
  const name=f.name;
  assert.match(name,/^[a-zA-Z0-9._-]+$/);
  const bytes=file(resolve(bundle,'server',name));
  assert.equal(bytes.length,f.bytes);
  assert.equal(sha(bytes),f.sha256);
  digests[name]=f.sha256;
  const type=name.endsWith('.wasm')?'wasm':'esModule';
  sdk.push('(name='+q(name)+','+type+'=embed '+q('server/'+name)+')');
}
const {compatibilityDate:date,compatibilityFlags:flags}=manifest;
const fixture={};
function source(name,shared=false){
  const path=(shared?'../bursts/binding/':'')+name;
  const text=file(new URL(path,import.meta.url),'utf8');
  fixture[path]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}

const shared=name=>source(name,true);
const app=[source('entry.mjs'),...'front.mjs reader.mjs ordinary.mjs schedule.mjs cases.mjs base-cases.mjs'.split(' ').map(shared),...sdk];
const upstream=[source('source.mjs'),shared('cases.mjs'),shared('base-cases.mjs')];
for(const name of ['plan.mjs','run.mjs','../bursts/Program.cs','../bursts/server.mjs'])fixture[name]=sha(file(new URL(name,import.meta.url)));
function config(compat,opt){
 const af=[...flags],of=[...flags];
 if(compat)af.push('nodejs_compat');
 if(opt==='app'||opt==='both')af.push('enable_abortsignal_rpc');
 if(opt==='origin'||opt==='both')of.push('enable_abortsignal_rpc');
 const f=q(af);
 return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
   '(name="app",worker=(compatibilityDate="'+date+'",compatibilityFlags='+f+',globalOutbound="blocked",modules=['+app+'],bindings=[(name="UPSTREAM",service="origin")])),'+
   '(name="origin",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(of)+',globalOutbound="blocked",modules=['+upstream+'])),'+
   '(name="blocked",worker=(compatibilityDate="'+date+'",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
   'sockets=[(name="test",address="127.0.0.1:0",http=(),service="app")]);';
}
// Only the new workerd child. Check lineage and start ticks on every sample.
// Fields 14 and 15 aggregate the process's own user and kernel CPU ticks.
function clock(server){
  const pid=server.pid;
  assert.ok(Number.isSafeInteger(pid)&&pid>1);
  let generation;
  return ()=>{
    const stat=file('/proc/'+pid+'/stat','utf8');
    assert.ok(stat.startsWith(pid+' (workerd) '),'expected native workerd executable');
    const fields=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/);
    const field=n=>Number(fields[n-3]);
    assert.equal(field(4),process.pid);
    assert.ok(['R','S','D'].includes(fields[0]));
    generation??=field(22);
    assert.equal(field(22),generation);
    return {user:field(14),system:field(15)};
  };
}

const hz=Number(execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'}));
assert.ok(Number.isInteger(hz) && hz>0);


const runs=[];
const scratch=mkdtempSync(resolve(tmpdir(),'eb-rpc-'));
try{
 cpSync(resolve(bundle,'server'),resolve(scratch,'server'),{recursive:true});
 for(const opt of ['neither','app','origin','both'])for(const compat of [false,true]){
   const server=await startWorker(config(compat,opt),{cwd:scratch});
   try{
     const sample=clock(server);
     const base='http://127.0.0.1:'+server.port;
     const rows=[];
     for(const spec of plan(compat,opt)){
       const {route,mode,name,salt}=spec;
       const url=[base,route,mode,name,salt].join('/');
       const before=sample(),start=process.hrtime.bigint();
       const res=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error'});
       const row=res.status===200?await res.json():{error:'http',status:res.status};
       const elapsedUs=Math.round(Number(process.hrtime.bigint()-start)/1000);
       const after=sample(),cpuTicks=after.user+after.system-before.user-before.system;
       rows.push({...spec,...row,elapsedUs,cpuTicks});
       if(row.error||rows.length%12===0)console.error(opt,compat,rows.length,route,mode,name,row.record?.[0]?.[1]??row.error,elapsedUs);
     }
     if(opt==='both'||opt==='app')await delay(1550);
     const facts=await (await fetch(base+'/results',{signal:AbortSignal.timeout(5000)})).json();
     console.error(opt,compat,rows.length,'calls to source',facts.length,'errors',rows.filter(x=>x.note?.error).map(x=>x.note.error));
     runs.push({opt,compat,rows,facts});
   }finally{await server.stop()}
 }
}finally{rmSync(scratch,{recursive:true,force:true})}
console.log(JSON.stringify({version,flags,date,hz,digests,fixture,runs},null,2));
