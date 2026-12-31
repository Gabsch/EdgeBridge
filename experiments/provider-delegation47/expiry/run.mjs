import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {createInterface} from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';
import {join,resolve} from 'node:path';
import {cases,modes,digest,check} from './check.mjs';
import assert from 'node:assert/strict';
const workerd=resolve(process.env.WORKERD);
const version=execFileSync(workerd,['--version'],{encoding:'utf8'}).trim().split('\n')[0];
assert.equal(version,'workerd 2026-12-17');
const sources=Object.fromEntries(['worker.mjs','run.mjs','check.mjs'].map(n=>[n,digest(n)]));
const code=readFileSync(new URL('worker.mjs',import.meta.url),'utf8'),q=JSON.stringify;
async function start(dir,spec){
  const flags=['new_module_registry','enable_request_signal',...spec.flags];
  const config='using W = import "/workerd/workerd.capnp"; const config :W.Config = (services=['+
    '(name="disk",disk=(path='+q(dir)+',writable=true)),'+
    '(name="test",worker=(compatibilityDate='+q(spec.date)+',compatibilityFlags='+q(flags)+',globalOutbound="blocked",'+
    'modules=[(name="worker.mjs",esModule='+q(code)+')],durableObjectStorage=(localDisk="disk"),'+
    'durableObjectNamespaces=[(className="Timer",uniqueKey="eb-expiry-v1",enableSql=true)],'+
    'bindings=[(name="TIMER",durableObjectNamespace=(className="Timer"))])),'+
    '(name="blocked",worker=(compatibilityDate="2026-01-01",modules=[(name="no.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))],'+
    'sockets=[(name="local",address="127.0.0.1:0",http=(),service="test")]);';
  const configFile=join(dir,'local.capnp');
  writeFileSync(configFile,config,{mode:0o600});
  const proc=spawn(workerd,['serve','--control-fd=3',configFile],{cwd:dir,stdio:['ignore','ignore','inherit','pipe']});
  const end=new Promise(r=>proc.once('close',r));
  proc.once('error',()=>proc.stdio[3].destroy());
  const stop=async()=>{if(proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGKILL');await end};
  const timer=setTimeout(()=>proc.kill('SIGKILL'),15000);
  try{
    for await(const line of createInterface({input:proc.stdio[3]})){
      const {port}=JSON.parse(line);
      if(!Number.isInteger(port)||port<1)continue;
      async function send(mode,due){
        const r=await fetch('http://127.0.0.1:'+port+'/'+mode,{method:due?'POST':'GET',
          body:due?q({mode,due}):undefined,redirect:'error',signal:AbortSignal.timeout(6000)});
        assert.equal(r.status,200);
        return r.json();
      }
      return {send,pid:proc.pid,stop};
    }
    throw Error('Missing local socket');
  }catch(e){await stop();throw e}finally{clearTimeout(timer)}
}
async function trial(spec,restart){
  const dir=mkdtempSync(join(tmpdir(),'eb-expiry-'));
  let p;
  try {
    p=await start(dir,spec);
    const first=p.pid;
    const due=Date.now()+1400;
    const results=await Promise.all(modes.map(async mode=>({mode,...await p.send(mode,due)})));
    if(restart){await p.stop();p=await start(dir,spec)}
    const readyAt=Date.now();
    await sleep(Math.max(0,due+900-readyAt));
    const observeAt=Date.now();
    await Promise.all(results.map(async item=>item.observed=await p.send(item.mode)));
    return {spec,restart,replaced:first!==p.pid,due,readyAt,observeAt,modes:results};
  }finally{await p?.stop();rmSync(dir,{recursive:true,force:true})}
}
const trials=[];
for(const spec of cases)for(const restart of [false,true]){
  const t=await trial(spec,restart);
  console.error(spec.date,spec.flags,restart,t.modes.map(x=>x.observed.wake?.count??0));
  trials.push(t);
}
const result={version,sources,trials};
console.log(JSON.stringify(result,null,2));
console.error(check(result));
