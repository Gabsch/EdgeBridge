import {readFileSync as file,mkdtempSync,cpSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {bindings,batches} from './plan.mjs';

const {startWorker}=await import(pathToFileURL(resolve(process.env.EDGEBRIDGE,'experiments/shared-state/harness.mjs')));
const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const sha=data=>createHash('sha256').update(data).digest('hex');
const original=resolve(process.argv[2]||'../fixtures/reader','bundle');
const manifest=JSON.parse(file(resolve(original,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.main,'ReaderCheck.Worker');
assert.equal(manifest.files.length,15);
const digests={},sdk=[],q=JSON.stringify;
for(const f of manifest.files){
  const name=f.name;
  assert.match(name,/^[a-zA-Z0-9._-]+$/);
  const bytes=file(resolve(original,'server',name));
  assert.equal(bytes.length,f.bytes);
  assert.equal(sha(bytes),f.sha256);
  digests[name]=f.sha256;
  const type=name.endsWith('.wasm')?'wasm':'esModule';
  sdk.push('(name='+q(name)+','+type+'=embed '+q('server/'+name)+')');
}
const {compatibilityDate:date,compatibilityFlags:flags}=manifest;
const fixture={};
function source(name){
  const text=file(new URL(name,import.meta.url),'utf8');
  fixture[name]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}
const app=[source('target.mjs'),...sdk];
const upstream=source('provider.mjs');
const caller=[source('caller.mjs'),source('plan.mjs')];
source('Program.cs');source('run.mjs');
const routes=Object.entries(bindings).map(([k,p])=>
  '(name='+q(k)+',service=(name="app"'+(p?',props=(json='+q(q(p))+')':'')+'))');
function config(compat){
 const common=(f=flags)=>'compatibilityDate="'+date+'",compatibilityFlags='+q(f)+',globalOutbound="blocked"';
 const origin=name=>'(name='+q(name)+',worker=('+common()+',modules=['+upstream+'],bindings=[(name="LABEL",text='+q(name)+')]))';
 return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
   '(name="caller",worker=('+common()+',modules=['+caller+'],bindings=['+routes+'])),'+
   '(name="app",worker=('+common(compat?[...flags,'nodejs_compat']:flags)+',modules=['+app+'],bindings=[(name="BLUE",service="blue"),(name="GREEN",service="green")])),'+
   origin('blue')+','+origin('green')+','+
   '(name="blocked",worker=(compatibilityDate="'+date+'",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
   'sockets=[(name="test",address="127.0.0.1:0",http=(),service="caller")]);';
}
const runs=[];
const scratch=mkdtempSync(join(tmpdir(),'eb-rotation-'));
try{
 cpSync(join(original,'server'),join(scratch,'server'),{recursive:true});
 for(const compat of [false,true]){
   const server=await startWorker(config(compat),{cwd:scratch});
   try{
     const rows=[];
     for(const i of batches.keys()){
       const res=await fetch('http://127.0.0.1:'+server.port+'/run/'+i,{signal:AbortSignal.timeout(30000)});
       assert.equal(res.status,200);
       const subset=await res.json();
       assert.equal(subset.length,batches[i][1]-batches[i][0]);
       for(const row of subset)rows.push({...row,batch:i});
     }
     runs.push({compat,rows});
   }finally{await server.stop()}
 }
}finally{rmSync(scratch,{recursive:true,force:true})}
console.log(JSON.stringify({version,flags,date,digests,fixture,runs},null,2));
