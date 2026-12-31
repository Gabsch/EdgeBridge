import { strict as assert } from 'node:assert';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { check } from './verify.mjs';

assert.ok(process.env.WORKERD&&process.argv[2],'Set WORKERD and pass the build directory');
const runtime=resolve(process.env.WORKERD);
const version=execFileSync(runtime,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const root=mkdtempSync(join(tmpdir(),'eb-reader-recovery-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const bundle=join(root,'bundle');
cpSync(resolve(process.argv[2],'bundle'),bundle,{recursive:true});
const manifest=JSON.parse(readFileSync(join(bundle,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.main,'AlarmWake.Worker');
const sha=x=>createHash('sha256').update(x).digest('hex');
const q=JSON.stringify;
const digests={},source={};
const modules=manifest.files.map(file=>{
  const {name,bytes,sha256}=file;
  assert.match(name,/^[a-zA-Z0-9._-]+$/);
  const buffer=readFileSync(join(bundle,'server',name));
  assert.equal(buffer.length,bytes);
  assert.equal(sha(buffer),sha256);
  digests[name]=sha256;
  return '(name='+q(name)+','+(name.endsWith('.wasm')?'wasm':'esModule')+'=embed '+q('server/'+name)+')';
});
function moduleCode(name){
  const code=readFileSync(new URL(name,import.meta.url));
  source[name]=sha(code);
  return '(name='+q(name)+',esModule='+q(code.toString('utf8'))+')';
}
for(const name of ['Program.cs','build.sh','run.mjs'])source[name]=sha(readFileSync(new URL(name,import.meta.url)));
const brain=moduleCode('brain.mjs');
const roles=moduleCode('roles.mjs');
function configuration(mode,node,dir){
  const flags=manifest.compatibilityFlags.concat(node?['nodejs_compat']:[]);
  const common='compatibilityDate="'+manifest.compatibilityDate+'",compatibilityFlags='+q(flags)+',globalOutbound="blocked"';
  return 'using Runtime = import "/workerd/workerd.capnp";\n'+
    'const config :Runtime.Config = (services=['+
    '(name="disk",disk=(path='+q(dir)+',writable=true)),'+
    '(name="blocked",worker=(compatibilityDate="2026-01-01",modules=[(name="deny.mjs",'+
      'esModule="export default {fetch(){return new Response(null,{status:502})}}")])),'+
    '(name="brain",worker=('+common+',modules=['+[brain,...modules].join(',')+'])),'+
    '(name="roles",worker=('+common+',modules=['+roles+'],'+
    'durableObjectNamespaces=[(className="Job",uniqueKey="alarm-job-v1",enableSql=true),'+
    '(className="Tool",uniqueKey="alarm-tool-v1",enableSql=true)],durableObjectStorage=(localDisk="disk"),'+
    'bindings=[(name="MODE",text='+q(mode)+'),(name="BRAIN",service="brain"),'+
    '(name="JOBS",durableObjectNamespace=(className="Job")),'+
    '(name="TOOLS",durableObjectNamespace=(className="Tool"))]))],'+
    'sockets=[(name="local",address="127.0.0.1:0",http=(),service="roles")]);';
}

async function start(config){
  const name=join(bundle,randomUUID()+'.capnp');
  writeFileSync(name,config,{mode:0o600,flag:'wx'});
  const p=spawn(runtime,['serve','--control-fd=3',name],
    {cwd:bundle,stdio:['ignore','ignore',process.env.DEBUG_ALARM?'inherit':'ignore','pipe']});
  const done=new Promise(resolve=>p.once('close',resolve));
  p.once('error',()=>p.stdio[3].destroy());
  const stop=async()=>{if(p.exitCode===null&&p.signalCode===null)p.kill('SIGKILL');await done;};
  const timer=setTimeout(()=>p.kill('SIGKILL'),15000);
  try{
    for await(const line of createInterface({input:p.stdio[3]})){
      const port=JSON.parse(line).port;
      if(!Number.isInteger(port)||port<=0)continue;
      async function send(path){
        const r=await fetch('http://127.0.0.1:'+port+'/'+path,{
          method:['job','tool'].includes(path)?'GET':'POST',redirect:'error',signal:AbortSignal.timeout(6000)
        });
        const text=await r.text();
        if(r.status===200)return JSON.parse(text);
        if(r.status!==503||text!=='')throw Error('Local '+path+' returned '+r.status);
        return {status:r.status};
      }
      return {send,stop,pid:p.pid};
    }
    throw Error('Missing workerd control port');
  }catch(e){await stop();throw e;}
  finally{clearTimeout(timer);rmSync(name,{force:true});}
}

async function trial(mode,node){
  const dir=mkdtempSync(join(root,'state-'));
  let server;
  try{
    server=await start(configuration(mode,node,dir));
    const out={mode,node};
    out.start=await server.send('begin');
    assert.equal(out.start.state.phase,'Pending');
    out.quietStart=Date.now();
    // Two alarms are due one tick then five ticks after the approval.
    await sleep(Math.max(0,out.start.alarm-Date.now())+1700+650);
    out.firstCheck=Date.now();
    const first=await server.send('job');
    assert.equal(first.lost?.length,2,'two failed replies required');
    out.before={job:first.job,state:first.record.state,alarm:first.alarm,lost:first.lost};
    out.first=await server.send('tool');
    out.stopStart=Date.now();
    assert.ok(first.alarm-out.stopStart>=250,'too little time for replacement');
    const old=server.pid;
    await server.stop();
    out.stopped=Date.now();
    await sleep(Math.max(0,first.alarm-Date.now())+350);
    out.launch=Date.now();
    server=await start(configuration(mode,node,dir));
    assert.notEqual(server.pid,old);
    out.ready=Date.now();
    // Give the overdue alarm enough time to initialize Mono and finish the
    // entire reconciliation before making any request on the new listener.
    await sleep(2200);
    out.lastCheck=Date.now();
    const final=await server.send('job');
    assert.ok(final.completion,'incomplete overdue alarm');
    out.after={job:final.job,state:final.record.state,alarm:final.alarm,lost:final.lost};
    out.completion=final.completion;
    out.history=final.record.history;
    out.last=await server.send('tool');
    const identifiers=new Map();
    const origin=out.history[0].sampled;
    return JSON.parse(JSON.stringify(out,(key,val)=>{
      if((key==='job'||key==='tool')&&typeof val==='string'){
        assert.match(val,/^[0-9a-f-]{36}$/);
        if(!identifiers.has(val))identifiers.set(val,identifiers.size+1);
        return identifiers.get(val);
      }
      if(['alarm','sampled','at','arrived','quietStart','firstCheck','stopStart','stopped',
          'launch','ready','lastCheck','checkedAt'].includes(key)&&typeof val==='number')return val-origin;
      return val;
    }));
  }finally{await server?.stop();rmSync(dir,{recursive:true,force:true});}
}

const results=[];
for(const node of [false,true])for(const mode of ['recorded','late','ordinary','dropped','unavailable']){
  const run=await trial(mode,node);
  results.push(run);
  console.error(node?'nodejs_compat':'plain',mode,run.after.state.phase,'issued',run.last.issued);
}
const doc={version,node:process.version,sdk:manifest.version,packageVersion:manifest.packageVersion,
 date:manifest.compatibilityDate,flags:manifest.compatibilityFlags,digests,source,results};
check(doc);
console.log(JSON.stringify(doc,null,2));
