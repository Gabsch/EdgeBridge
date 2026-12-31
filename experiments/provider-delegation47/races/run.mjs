import {strict as assert} from 'node:assert';
import {request} from 'node:http';
import {execFileSync} from 'node:child_process';
import {cpSync,mkdtempSync,readFileSync as file,mkdirSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {startWorker} from '../bursts/server.mjs';

const version=execFileSync(process.env.WORKERD,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const root=mkdtempSync(fileURLToPath(new URL('./scratch-',import.meta.url)));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const bundle=join(root,'bundle');
cpSync(fileURLToPath(new URL('../fixtures/reconcile/bundle',import.meta.url)),bundle,{recursive:true});
const manifest=JSON.parse(file(join(bundle,'manifest.json')));
assert.equal(manifest.main,'ReceiptWake.Worker');
assert.equal(manifest.files.length,13);
const q=JSON.stringify,sha=b=>createHash('sha256').update(b).digest('hex');
const digests={},source={};
const sdk=manifest.files.map(f=>{
 assert.match(f.name,/^[a-zA-Z0-9._-]+$/);
 const buffer=file(join(bundle,'server',f.name));
 assert.equal(buffer.length,f.bytes);assert.equal(sha(buffer),f.sha256);
 digests[f.name]=f.sha256;
 return '(name='+q(f.name)+','+(f.name.endsWith('.wasm')?'wasm':'esModule')+'=embed '+q('server/'+f.name)+')';
});
function load(name){
 const bytes=file(new URL(name,import.meta.url));
 source[name]=sha(bytes);
 return bytes.toString('utf8');
}
for(const name of ['run.mjs','../bursts/server.mjs','../reconcile/Program.cs'])load(name);
const mod=(name,path=name)=>'(name='+q(name)+',esModule='+q(load(path))+')';
const brain=[mod('observe.mjs'),mod('brain.mjs','../reconcile/brain.mjs'),...sdk];
const job=[mod('job.mjs'),mod('prior.mjs','../reconcile/roles.mjs')];
const {compatibilityDate:date,compatibilityFlags:flags}=manifest;
function config(node,dir){
 const common='compatibilityDate='+q(date)+',compatibilityFlags='+q(node?[...flags,'nodejs_compat']:flags)+',globalOutbound="blocked"';
 return 'using W = import "/workerd/workerd.capnp";const config :W.Config = (services=['+
   '(name="disk",disk=(path='+q(dir)+',writable=true)),'+
   '(name="brain",worker=('+common+',modules=['+brain.join(',')+'])),'+
   '(name="roles",worker=('+common+',modules=['+job.join(',')+'],'+
   'durableObjectNamespaces=[(className="Job",uniqueKey="race-job-v1",enableSql=true),'+
   '(className="Tool",uniqueKey="race-tool-v1",enableSql=true)],durableObjectStorage=(localDisk="disk"),'+
   'bindings=[(name="BRAIN",service="brain"),(name="JOBS",durableObjectNamespace=(className="Job")),'+
   '(name="TOOLS",durableObjectNamespace=(className="Tool"))])),'+
   '(name="blocked",worker=(compatibilityDate='+q(date)+',modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
   'sockets=[(name="local",address="127.0.0.1:0",http=(),service="roles")]);';
}
function send(server,mode,verb){
 return new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port:server.port,path:'/'+mode+'/'+verb,method:verb==='status'?'GET':'POST',
   agent:false,signal:AbortSignal.timeout(12000)},res=>{
    let text='';
    res.setEncoding('utf8');
    res.on('data',s=>text+=s);
    res.on('error',reject);
    res.on('end',()=>{
     if(res.statusCode!==200)return reject(Error(mode+'/'+verb+' failed '+res.statusCode));
     try{resolve(JSON.parse(text));}catch(e){reject(e);}
    });
  });
  req.on('error',reject);req.end();
 });
}
async function run(node){
 const dir=join(root,node?'compat':'plain');
 mkdirSync(dir);
 const start=()=>startWorker(config(node,dir),{cwd:bundle});
 let server=await start();
 const results=[];
 try{
  for(const mode of ['proof-first','timer-first','review-first','early','crossing']){
   const state=await send(server,mode,'start');
   const actors=mode.endsWith('first')?['proof',mode==='review-first'?'review':'timer']:['proof'];
   const outcomes=await Promise.all(actors.map(actor=>send(server,mode,actor)));
   const checked=await send(server,mode,'check');
   const result=await send(server,mode,'status');
   assert.deepEqual(result.state,checked);
   results.push({mode,initial:state,outcomes,...result});
   console.error(node?'compat':'plain',mode,checked.phase,checked.revision,outcomes.map(x=>x.reason));
  }
  const old=server.pid;
  await server.stop();
  server=await start();
  assert.notEqual(server.pid,old);
  for(const r of results){
   const after=await send(server,r.mode,'status');
   assert.deepEqual(after,{history:r.history,state:r.state,tool:r.tool});
   r.reopened={state:after.state,tool:after.tool,entries:after.history.length};
  }
  return {node,results};
 }finally{await server.stop();}
}
const runs=[];
for(const node of [false,true])runs.push(await run(node));
console.log(JSON.stringify({version,flags,date,digests,source,runs},null,2));
