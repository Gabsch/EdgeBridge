import {readFileSync as file} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {startWorker} from './server.mjs';
import {phases} from './binding/schedule.mjs';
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
function source(name){
  const text=file(new URL('binding/'+name,import.meta.url),'utf8');
  fixture[name]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}
const app=[...'entry.mjs front.mjs reader.mjs ordinary.mjs wave.mjs schedule.mjs cases.mjs base-cases.mjs'.split(' ').map(source),...sdk];
const upstream='origin.mjs schedule.mjs cases.mjs base-cases.mjs'.split(' ').map(source);
const adapter="import {run} from './wave.mjs';export default {async fetch(r,env){return Response.json(await run(env,Number(new URL(r.url).pathname.slice(1))));}}";
const caller=['(name="local.mjs",esModule='+q(adapter)+')',...'caller.mjs wave.mjs schedule.mjs'.split(' ').map(source)];
function config(compat){
  const f=q(compat?[...flags,'nodejs_compat']:flags);
  return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
    '(name="caller",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+caller+'],bindings=[(name="APP",service="app")])),'+
    '(name="app",worker=(compatibilityDate="'+date+'",compatibilityFlags='+f+',globalOutbound="blocked",modules=['+app+'],bindings=[(name="HTTP_ORIGIN",service="origin")])),'+
    '(name="origin",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+upstream+'])),'+
    '(name="blocked",worker=(compatibilityDate="'+date+'",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
    'sockets=[(name="test",address="127.0.0.1:0",http=(),service="caller")]);';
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
for(const compat of [false,true]){
 for(const reverse of [false,true]){
  const server=await startWorker(config(compat),{cwd:bundle});
  try{
   const sample=clock(server);
   const sequence=reverse?[5,4,3,2,1,0]:phases;
   const waves=[];
   for(const phase of sequence){
    const before=sample(),start=process.hrtime.bigint();
    const res=await fetch('http://127.0.0.1:'+server.port+'/'+phase,{signal:AbortSignal.timeout(60000)});
    assert.equal(res.status,200);
    const wave=await res.json();
    const elapsedUs=Math.round(Number(process.hrtime.bigint()-start)/1000);
    const after=sample();
    const cpuTicks=after.user+after.system-before.user-before.system;
    console.error('local',compat,reverse,phase,wave.rows?.length,wave.rows?.filter(o=>o.error).length,cpuTicks,elapsedUs);
    waves.push({...wave,cpuTicks,elapsedUs});
   }
   runs.push({compat,reverse,waves});
  }finally{await server.stop()}
 }
}
console.log(JSON.stringify({version,flags,date,hz,digests,fixture,runs},null,2));
