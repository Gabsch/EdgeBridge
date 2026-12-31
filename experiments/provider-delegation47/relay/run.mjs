import {readFileSync as file} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {startWorker} from '../bursts/server.mjs';

const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim();
assert.match(version,/^workerd 2026-12-17\b/);
const sha=data=>createHash('sha256').update(data).digest('hex');
const bundle=resolve(process.argv[2]||'../fixtures/relay','bundle');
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
  const text=file(new URL(['entry.mjs','source.mjs'].includes(name)?name:'../bursts/binding/'+name,import.meta.url),'utf8');
  fixture[name]=sha(text);
  return '(name='+q(name)+',esModule='+q(text)+')';
}
const app=[...'entry.mjs reader.mjs ordinary.mjs cases.mjs base-cases.mjs'.split(' ').map(source),...sdk];
const upstream=[source('source.mjs')];
function config(compat){
  const f=q(compat?[...flags,'nodejs_compat']:flags);
  return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
    '(name="app",worker=(compatibilityDate="'+date+'",compatibilityFlags='+f+',globalOutbound="blocked",modules=['+app+'],bindings=[(name="ORIGIN",service="origin")])),'+
    '(name="origin",worker=(compatibilityDate="'+date+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked",modules=['+upstream+'])),'+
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
const modes=['stock','window','buffer','direct'];
const test=process.argv.includes('--pilot');
const runs=[];
function verifyBytes(value,prior){
  for(let i=0;i<value.length;i++){
    const p=i+prior;
    if(value[i]!==((11+31*p+17*(p>>>8)+71*(p>>>16))&255))return false;
  }
  return true;
}
for(const compat of test?[false]:[false,true]){
 const server=await startWorker(config(compat),{cwd:bundle});
 try{
  const processTicks=clock(server);
  const channel=spawn('python3',[fileURLToPath(new URL('clock.py',import.meta.url)),String(server.pid)],{stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:channel.stdout})[Symbol.asyncIterator]();
  const cpu=async()=>{
    channel.stdin.write('now\n');
    const {value}=await lines.next();
    const [ns,rssKiB]=value.split(' ').map(Number);
    assert(ns>0&&rssKiB>0);
    return {ns,rssKiB};
  };
  try{
  const rows=[];
  const measure=async(mode,kind,round)=>{
   const pre=await cpu(),before=processTicks(),t0=process.hrtime.bigint();
   const us=()=>Math.round(Number(process.hrtime.bigint()-t0)/1000);
   const item={mode,kind,round};
   let chunks=[];
   try{
    const reply=await fetch('http://127.0.0.1:'+server.port+'/'+mode+'/'+kind,{signal:AbortSignal.timeout(20000),headers:{'accept-encoding':'identity'}});
    item.headersUs=us();
    item.status=reply.status;
    item.trace=JSON.parse(reply.headers.get('x-lab'));
    item.headers=Object.fromEntries(['cache-control','content-type','content-length','content-range','x-hint','x-local-object','x-object'].map(k=>[k,reply.headers.get(k)]));
    if(reply.body)for await(const chunk of reply.body){
      item.firstUs??=us();chunks.push(chunk);
    }
    item.completed=true;
   }catch{item.completed=false;}
   item.totalUs=us();
   const after=processTicks(),post=await cpu();
   item.cpuUs=Math.round((post.ns-pre.ns)/1000);item.processPeakKiB=post.rssKiB;
   item.cpuTicks=after.user+after.system-before.user-before.system;
   const content=Buffer.concat(chunks);
   item.bytes=content.length;
   if(kind==='id')item.assembly=content.toString();
   else item.exactPrefix=verifyBytes(content,0);
   if(test)console.error(mode,kind,item.status,item.completed,item.bytes,item.trace?.pumps,item.trace?.managed,item.headers?.['content-length'],item.trace?.pulls,item.totalUs);
   rows.push(item);
  };
  await measure('stock','id',-2);
  for(const kind of ['deny','unknown','range','down','old','short','unannounced','oversize','pause','fault','fixed','chunks']){
    for(const mode of modes)await measure(mode,kind,-1);
  }
  if(!test){
   for(let round=0;round<8;round++){
    for(const kind of round%2?['chunks','fixed']:['fixed','chunks']){
     for(let i=0;i<4;i++)await measure(modes[(round+(compat?3-i:i))%4],kind,round);
    }
    console.error('completed',compat,round);
   }
   await measure('stock','id',8);
  }
  runs.push({compat,rows});
  }finally{channel.stdin.end()}
 }finally{await server.stop()}
}
console.log(JSON.stringify({version,flags,date,hz,digests,fixture,runs},null,2));
