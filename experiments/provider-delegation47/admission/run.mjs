import {request} from 'node:http';
import {readFileSync as file} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {cpSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {startWorker} from '../bursts/server.mjs';

const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim();
assert.match(version,/^workerd 2026-12-17\b/);
const sha=data=>createHash('sha256').update(data).digest('hex');
const root=mkdtempSync(resolve(tmpdir(),'eb-admission-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const bundle=resolve(root,'bundle');
cpSync(fileURLToPath(new URL('../fixtures/relay/bundle',import.meta.url)),bundle,{recursive:true});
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
const fixture=Object.fromEntries(['run.mjs','../bursts/server.mjs','../relay/Program.cs'].map(p=>
 [p,sha(file(new URL(p,import.meta.url)))]));
function source(name){
  const text=file(new URL(name,import.meta.url),'utf8');
  fixture[name]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}
const app=[source('entry.mjs'),...sdk];
const upstream=[source('source.mjs')];
function config(compat){
  const f=q(compat?[...flags,'nodejs_compat']:flags);
  return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
    '(name="app",worker=(compatibilityDate="'+date+'",compatibilityFlags='+f+',globalOutbound="blocked",modules=['+app+'],bindings=[(name="ORIGIN",service="origin")])),'+
    '(name="origin",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+upstream+'])),'+
    '(name="blocked",worker=(compatibilityDate="'+date+'",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
    'sockets=[(name="test",address="127.0.0.1:0",http=(),service="app")]);';
}
async function exercise(compat,action){
 const server=await startWorker(config(compat),{cwd:bundle});
 try{
  const http=(path,signal)=>fetch('http://127.0.0.1:'+server.port+'/'+path,{
   signal:signal??AbortSignal.timeout(8000),headers:{'accept-encoding':'identity'}});
  const replies=[],snapshots=[];
  let final;
  async function accept(id,response){
   const b=new Uint8Array(await response.arrayBuffer());
   const keys=['cache-control','content-type','content-length','content-range','x-hint','x-local-object','x-object'];
   const row={id,status:response.status,headers:Object.fromEntries(keys.map(k=>[k,response.headers.get(k)])),bytes:b.length};
   if(id==='id'||id==='identity')row.assembly=new TextDecoder().decode(b);
   else row.valid=b.every((v,i)=>v===((11+31*i+17*(i>>>8)+71*(i>>>16))&255));
   replies.push(row);
  }
  const receive=async id=>accept(id,await http('case/'+id));
  async function capture(name,until=()=>true){
   let live;
   for(let i=0;i<120;i++){
    live=await (await http('state')).json();
    if(until(live))break;
    await sleep(12);
   }
   if(!until(live))throw Error(name+' '+JSON.stringify(live));
   const {rows,...metrics}=live;
   if(name==='recovered')final=rows;
   snapshots.push({name,...metrics,held:rows.filter(x=>x.pending).map(x=>[x.id,x.bytes])});
  }
  const go=async id=>assert.equal((await http('go/'+id)).status,204);
  let client,socket;
  function cancelCase(){
   return new Promise((resolve,reject)=>{
    client=request('http://127.0.0.1:'+server.port+'/case/cancel',{agent:false,headers:{connection:'close'}});
    client.on('response',()=>reject(Error('unexpected headers on canceled request')));
    client.on('error',e=>{if(e.code!=='ECONNRESET')reject(e);});
    client.on('socket',s=>{socket=s;s.once('close',()=>resolve(null));});
    client.end();
   });
  }
  const waiting={};
  await receive('id');
  for(const id of ['healthy','fault','cancel']){
   waiting[id]=id==='cancel'&&action!=='connected'?cancelCase():http('case/'+id);
   waiting[id].catch(()=>{});
   await capture(id,s=>s.rows.some(x=>x.id===id&&x.bytes===257&&x.pending)&&
     s.producer.some(x=>x.id===id&&x.state==='holding'));
  }
  for(const id of ['overflow','denied','unknown','range','identity'])await receive(id);
  await capture('full');
  await go('fault');
  await accept('fault',await waiting.fault);
  await capture('failed');
  const held=await http('case/refill');
  const unreadBefore=!held.bodyUsed;
  await capture('refill');
  if(action==='connected')await accept('cancel',await waiting.cancel);
  else{
   if(action==='reset')socket.resetAndDestroy();
   else client.destroy();
   assert.equal(await waiting.cancel,null);
   replies.push({id:'cancel',clientAborted:client.destroyed,socketClosed:socket.destroyed});
  }
  await capture('canceled',s=>s.owners.length===1&&s.producer.find(x=>x.id==='cancel').state!=='holding');
  await go('healthy');
  await accept('healthy',await waiting.healthy);
  await capture('drained',s=>s.producer[0].state==='sent');
  await receive('recover');
  const unreadAfter=!held.bodyUsed;
  await accept('refill',held);
  await capture('recovered');
  return {compat,action,replies,unreadBefore,unreadAfter,snapshots,final};
 }finally{await server.stop();}
}
const runs=[];
for(const compat of [false,true])for(const action of ['reset','close','connected']){
 const run=await exercise(compat,action);
 console.error(compat?'nodejs_compat':'plain',action,run.final.find(x=>x.id==='cancel').reason,run.snapshots.at(-1).producer[2].state);
 runs.push(run);
}
console.log(JSON.stringify({version,flags,date,digests,fixture,runs},null,2));
