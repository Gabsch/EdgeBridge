import { strict as assert } from 'node:assert';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';


assert.ok(process.env.WORKERD,'Set WORKERD and pass the build directory');
const runtime=resolve(process.env.WORKERD);
const version=execFileSync(runtime,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const bundle=resolve(process.argv[2]||'../fixtures/alarm','bundle');
const manifest=JSON.parse(readFileSync(join(bundle,'manifest.json')));
assert.equal(manifest.entry,'index.js');
assert.equal(manifest.files.length,13);
assert.equal(manifest.compatibilityDate,'2026-01-01');
assert.deepEqual(manifest.compatibilityFlags,['new_module_registry','enable_request_signal']);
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
function configuration(node,dir){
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
    'bindings=[(name="BRAIN",service="brain"),'+
    '(name="JOBS",durableObjectNamespace=(className="Job")),'+
    '(name="TOOLS",durableObjectNamespace=(className="Tool"))]))],'+
    'sockets=[(name="local",address="127.0.0.1:0",http=(),service="roles")]);';
}

async function start(config,scratch){
  const name=join(scratch,randomUUID()+'.capnp');
  writeFileSync(name,config,{mode:0o600,flag:'wx'});
  const p=spawn(runtime,['serve','--control-fd=3',name],
    {cwd:scratch,stdio:['ignore','ignore',process.env.DEBUG_ALARM?'inherit':'ignore','pipe']});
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
          method:'GET',redirect:'error',signal:AbortSignal.timeout(20000)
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


async function trial(node){
  const dir=mkdtempSync(join(tmpdir(),'eb-wake-'));
  let p;
  try{
    const scratch=join(dir,'runtime'),disk=join(dir,'disk');
    cpSync(join(bundle,'server'),join(scratch,'server'),{recursive:true});
    mkdirSync(disk);
    p=await start(configuration(node,disk),scratch);
    const at=Date.now();
    const begin=await p.send('begin');
    console.error(node?'node-compatible':'plain','begin returned',begin.end-begin.at,'ms');
    await sleep(Math.max(0,at+30000-Date.now()));
    const inspect=await p.send('inspect');
    return {node,begin,inspect};
  }finally{await p?.stop();rmSync(dir,{recursive:true,force:true})}
}
const trials=await Promise.all([trial(false),trial(true)]);
console.log(JSON.stringify({version,source,digests,trials},null,2));
