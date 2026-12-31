import {readFileSync as file,mkdtempSync,cpSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {startWorker} from './server.mjs';
import {phases} from './binding/plan.mjs';

const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const sha=data=>createHash('sha256').update(data).digest('hex');
const build=resolve(process.argv[2]||fileURLToPath(new URL('../continuation47/fixtures/relay',import.meta.url)),'bundle');
const root=mkdtempSync(join(tmpdir(),'eb-opaque-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const bundle=join(root,'bundle');
cpSync(build,bundle,{recursive:true});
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
const fixture={};
function source(name){
  const text=file(new URL(name==='local.mjs'?name:'binding/'+name,import.meta.url),'utf8');
  fixture[name]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}
const app=[...'entry.mjs reader.mjs ordinary.mjs cases.mjs base-cases.mjs'.split(' ').map(source),...sdk];
const upstream=[source('source.mjs')];
const caller=['local.mjs','plan.mjs','wave.mjs','caller.mjs'].map(source);
function config(compat){
  const f=q(compat?[...flags,'nodejs_compat']:flags);
  return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
    '(name="caller",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+caller+'],bindings=[(name="APP",service="app")])),'+
    '(name="app",worker=(compatibilityDate="'+date+'",compatibilityFlags='+f+',globalOutbound="blocked",modules=['+app+'],bindings=[(name="ORIGIN",service="origin")])),'+
    '(name="origin",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+upstream+'])),'+
    '(name="blocked",worker=(compatibilityDate="'+date+'",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
    'sockets=[(name="test",address="127.0.0.1:0",http=(),service="caller")]);';
}
const runs=[];
for(const compat of [false,true]){
 const server=await startWorker(config(compat),{cwd:bundle});
 try{
   const waves=[];
   for(const p of phases){
    const reply=await fetch('http://127.0.0.1:'+server.port+'/'+p,{signal:AbortSignal.timeout(60000)});
    assert.equal(reply.status,200);
    const packet=await reply.json();
    assert.equal(packet.phase,p);
    console.error('phase',p,compat?'node':'plain',packet.rows.length,JSON.stringify(packet).length);
    if(process.env.PILOT)for(const r of packet.rows)console.error(r.join(','));
    waves.push(packet);
   }
   runs.push({compat,waves});
 }finally{await server.stop()}
}
console.log(JSON.stringify({version,flags,date,digests,fixture,runs},null,2));
