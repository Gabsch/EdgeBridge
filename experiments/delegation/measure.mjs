import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync } from 'node:fs';
import { request, Agent } from 'node:http';
import { gunzipSync } from 'node:zlib';

const root='app/Worker/bin/Release/net10.0/publish/edgebridge';
const manifest=JSON.parse(readFileSync(root+'/manifest.json','utf8'));
const entry=readFileSync(new URL('./entry.mjs',import.meta.url),'utf8');
const ticks=Number(execFileSync('getconf',['CLK_TCK']));
const clock=()=>performance.now();
const pipe=new Agent({keepAlive:true,maxSockets:1});
const processes=[];
async function launch(native) {
  const modules=manifest.files.map(({name})=>{
    assert.match(name,/^[a-zA-Z0-9._-]+$/);
    return '(name="'+name+'",'+(name.endsWith('.wasm')?'wasm':'esModule')+'=embed "'+root+'/server/'+name+'")';
  });
  const js=entry.replace('IMPLEMENTATION',String(native));
  modules.unshift('(name="entry.mjs",esModule='+JSON.stringify(js)+')');
  const flags=JSON.stringify([...new Set([...manifest.compatibilityFlags,'nodejs_compat'])]);
  const path='run-'+native+'.capnp';
  writeFileSync(path,'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=[(name="app",worker=(compatibilityDate="'+manifest.compatibilityDate+'",compatibilityFlags='+flags+',modules=['+modules.join(',')+']))],sockets=[(name="app",address="127.0.0.1:0",http=(),service="app")]);');
  const child=spawn(process.env.WORKERD,['serve','--control-fd=3',path],{stdio:['ignore','ignore','inherit','pipe']});
  processes.push(child);
  const guard=setTimeout(()=>child.kill('SIGKILL'),15000);
  try {
    for await(const line of createInterface({input:child.stdio[3]})) {
      const port=JSON.parse(line).port;
      if(port>0)return {port,native,child};
    }
    throw Error('Missing workerd control port');
  } finally {clearTimeout(guard);}
}
function cpu({child}){
  const row=readFileSync('/proc/'+child.pid+'/stat','utf8').trim().split(' ');
  return (Number(row[13])+Number(row[14]))*1000/ticks;
}
async function send(target,input,raw=false) {
  const before=clock();
  const result=await new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port:target.port,method:'POST',path:raw?'/export?control=empty':'/export',
      headers:{'content-type':'application/octet-stream','content-length':input.length,'accept-encoding':'identity'},
      signal:AbortSignal.timeout(15000),agent:pipe},res=>{
      const chunks=[];
      res.on('data',data=>chunks.push(data));
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,bytes:Buffer.concat(chunks)}));
    });
    req.on('error',reject);
    req.end(input);
  });
  const ms=clock()-before;
  if(input.length>65536) { assert.equal(result.status,413); return; }
  if (!input.length && !raw) { assert.equal(result.status,204); assert.equal(result.bytes.length,0); return; }
  assert.equal(result.status,200,'provider '+target.native+' input '+input.length+' status '+result.status);
  assert.equal(result.headers['content-type'],'application/gzip');
  assert.equal(result.headers['content-encoding'],undefined);
  const allocation=Number(result.headers['x-managed-allocation']);
  assert.ok(Number.isSafeInteger(allocation) && allocation>=0);
  if (!input.length && !result.bytes.length) return {bytes:0};
  assert.ok(result.bytes.length>0);
  assert.deepEqual(gunzipSync(result.bytes),input);
  return {ms,allocation,bytes:result.bytes.length};
}

function quantile(values,fraction) {
  const sorted=[...values].sort((a,b)=>a-b);
  return +sorted[Math.ceil(fraction*sorted.length)-1].toFixed(3);
}
let state=42;
const noise=Buffer.alloc(65536);
for(let i=0;i<noise.length;i++) {
  state=(Math.imul(state,1664525)+1013904223)>>>0;
  noise[i]=state>>>24;
}
const fixtures={small:Buffer.alloc(256,'copy'),text:Buffer.alloc(65536,'synthetic invoice line 12345\n'),noise};
try {
  const workers=[await launch(0),await launch(1),await launch(2)];
  const cold=[],empty=[];
  for(const w of workers) {
    cold.push(+(await send(w,fixtures.small)).ms.toFixed(3));
    empty.push((await send(w,Buffer.alloc(0),true)).bytes);
    for (const payload of [Buffer.alloc(0),Buffer.from('München | 東京'),Buffer.alloc(65537), ...Object.values(fixtures)]) await send(w,payload);
  }
  assert.deepEqual(empty,[0,20,20]);
  console.log(JSON.stringify({version:manifest.version,sharedModules:manifest.files.length,
    firstRequestMs:cold,clockTicksPerSec:ticks,emptyMemberBytes:empty,emptyPolicy:204,nonemptyControls:'passed'}));
  // Discard warmups, use all six permutations of the three providers. Time to last byte
  // excludes validation, which still runs for every observation.
  for(const [fixture,input] of Object.entries(fixtures)){
    const buckets=workers.map(()=>({samples:[],blocks:[],cpu:0}));
    for (let i=0;i<5;i++) for(const w of workers) await send(w,input);
    for(const order of [[0,1,2],[2,1,0],[1,2,0],[0,2,1],[2,0,1],[1,0,2]]) for(const which of order) {
      const w=workers[which],bucket=buckets[which];
      const start=cpu(w);
      const samples=[];
      for(let j=0;j<20;j++) samples.push(await send(w,input));
      bucket.cpu+=cpu(w)-start;
      bucket.samples.push(...samples);
      bucket.blocks.push(quantile(samples.map(s=>s.ms),0.5));
    }
    for(const [which,{samples,blocks,cpu}] of buckets.entries()){
      const elapsed=samples.map(s=>s.ms);
      console.log(JSON.stringify({fixture,input:input.length,implementation:['GZipStream','node:zlib','node:zlib+MemoryView'][which],
        n:samples.length,medianMs:quantile(elapsed,.5),p95Ms:quantile(elapsed,.95),
        medianManagedBytes:quantile(samples.map(s=>s.allocation),.5),bytes:samples[0].bytes,workerCpuMs:Math.round(cpu),blocks}));
    }
  }
} finally {
  pipe.destroy();
  await Promise.all(processes.map(async child=>{
    if(child.exitCode!==null||child.signalCode!==null)return;
    const stopped=once(child,'close');child.kill('SIGKILL');await stopped;
  }));
}
