import { strict as assert } from 'node:assert';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';


assert.ok(process.env.WORKERD&&process.argv[2],'Set WORKERD and pass the build directory');
const runtime=resolve(process.env.WORKERD);
const version=execFileSync(runtime,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const root=mkdtempSync(join(tmpdir(),'eb-reconcile-'));
process.on('exit',()=>rmSync(root,{recursive:true,force:true}));
const bundle=join(root,'bundle');
cpSync(resolve(process.argv[2],'bundle'),bundle,{recursive:true});
const manifest=JSON.parse(readFileSync(join(bundle,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.main,'ReceiptWake.Worker');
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
    {cwd:bundle,stdio:['ignore','ignore',process.env.DEBUG_RECONCILE?'inherit':'ignore','pipe']});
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
    out.start=(await server.send('begin')).state;
    assert.equal(out.start.phase,'Pending');
    const restart=['delayed','overdue'].includes(mode);
    const beginAt=Date.now();
    async function until(predicate){
      let last;
      while(Date.now()-beginAt<10500){
        last=await server.send('job');
        if(predicate(last))return last;
        await sleep(65);
      }
      throw Error('Timed out in '+mode+' '+JSON.stringify(last?.state));
    }
    if(restart){
      const seen=await until(j=>j.state.phase==='Reconciling');
      const anchor=Date.now()-seen.now;
      out.before={state:seen.state,job:seen.job,alarm:seen.alarm,now:seen.now,toolStatus:await server.send('tool')};
      assert(seen.alarm-seen.now>350,'insufficient time to suspend');
      const old=server.pid;
      await server.stop();
      out.stopped=Date.now()-anchor;
      const due=mode==='delayed'?seen.alarm:seen.state.deadline;
      await sleep(Math.max(0,due+150-(Date.now()-anchor)));
      out.launch=Date.now()-anchor;
      server=await start(configuration(mode,node,dir));
      assert.notEqual(server.pid,old);
      out.ready=Date.now()-anchor;
      // No inspection request is sent to the replacement until after the
      // stored callback has had enough time to load the managed Worker.
      await sleep(1700);
      out.firstCheck=Date.now()-anchor;
      out.end=await server.send('job');
      assert(out.end.complete,'incomplete replacement');
    }else{
      out.end=await until(j=>j.complete!==null);
    }
    out.toolStatus=await server.send('tool');
    const identifiers=new Map();
    return JSON.parse(JSON.stringify(out,(key,val)=>{
      if((key==='job'||key==='tool')&&typeof val==='string'){
        assert.match(val,/^[0-9a-f-]{36}$/);
        if(!identifiers.has(val))identifiers.set(val,identifiers.size+1);
        return identifiers.get(val);
      }
      return val;
    }));
  }finally{await server?.stop();rmSync(dir,{recursive:true,force:true});}
}

const results=[];
for(const node of [false,true])for(const mode of [
  'proof-first','timer-first','delayed','overdue','immediate','human','missing','unavailable','lost','boundary'
]){
  const run=await trial(mode,node);
  results.push(run);
  console.error(node?'nodejs_compat':'plain',mode,run.end.state.phase,'issued',run.toolStatus.units,
    run.end.history.map(r=>r.decision.action+(r.accepted?'':'*')).join(' '));
}
const doc={version,node:process.version,sdk:manifest.version,packageVersion:manifest.packageVersion,
 date:manifest.compatibilityDate,flags:manifest.compatibilityFlags,digests,source,results};
console.log(JSON.stringify(doc,null,2));
