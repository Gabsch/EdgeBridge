import {readFileSync as file} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cpSync,mkdtempSync,rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {startWorker} from './server.mjs';

const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim();
assert.match(version,/^workerd 2026-12-17\b/);
const sha=data=>createHash('sha256').update(data).digest('hex');
const root=mkdtempSync(resolve(fileURLToPath(new URL('.',import.meta.url)),'eb-pressure-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const bundle=resolve(root,'bundle');
const saved=resolve(process.argv[2]??fileURLToPath(new URL('../continuation47/fixtures/relay',import.meta.url)),'bundle');
cpSync(saved,bundle,{recursive:true});
const manifest=JSON.parse(file(resolve(bundle,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.main,'RelayCheck.Worker');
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
const fixture=Object.fromEntries(['run.mjs','./server.mjs'].map(p=>
 [p,sha(file(new URL(p,import.meta.url)))]));
function source(name){
  const text=file(new URL(name,import.meta.url),'utf8');
  fixture[name]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}
const app=[source('entry.mjs'),source('scenario.mjs'),...sdk];
const upstream=[source('source.mjs')];
function config(compat){
  const f=q(compat?[...flags,'nodejs_compat']:flags);
  return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
    '(name="app",worker=(compatibilityDate="'+date+'",compatibilityFlags='+f+',globalOutbound="blocked",modules=['+app+'],bindings=[(name="ORIGIN",service="origin")])),'+
    '(name="origin",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+upstream+'])),'+
    '(name="blocked",worker=(compatibilityDate="'+date+'",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
    'sockets=[(name="test",address="127.0.0.1:0",http=(),service="app")]);';
}
const runs=[];
for(const compat of [false,true]){
 const observations=[];
 const server=await startWorker(config(compat),{cwd:bundle,observe:r=>observations.push(r)});
 try{
  async function get(path){
   const r=await fetch('http://127.0.0.1:'+server.port+path,{signal:AbortSignal.timeout(18000)});
   const packet=path==='/pressure'&&r.status!==409?await r.json():null;
   if(packet===null)await r.arrayBuffer();
   return {status:r.status,packet};
  }
  const rejected=(await get('/other')).status;
  const {status,packet}=await get('/pressure');
  const repeated=(await get('/pressure')).status;
  runs.push({compat,status,packet,rejected,repeated,observations});
  console.error(JSON.stringify({compat,status,rejected,repeated,bytes:JSON.stringify(packet).length,stage:packet.stage}));
 }finally{await server.stop();}
}
console.log(JSON.stringify({version,flags,date,digests,fixture,runs},null,2));
