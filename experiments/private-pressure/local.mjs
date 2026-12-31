import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {startWorker} from '../shared-state/harness.mjs';
import {verify} from './check.mjs';
import {verifyTrace} from './trace.mjs';
import {checkSplit} from './check-split.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const cwd=resolve(process.argv[2]);
const read=path=>JSON.parse(readFileSync(resolve(cwd,path)));
const build=read('build.json');
const q=JSON.stringify;
const config=role=>read(role+'/wrangler.json');
const roles=['caller','app','dependency'];
const split=process.argv[3]==='--split';
assert.ok(!process.argv[3] || split);
const paced=Object.hasOwn(build.modules.caller,'paced.mjs');
const single=Object.hasOwn(build.modules.app,'single.mjs');
assert.ok(!(single && paced) && (!split || (!single && !paced)));
const traced=Object.hasOwn(build.modules.app,'contexts.mjs');
const mode=traced && readFileSync(resolve(cwd,'app/server/single.mjs'),'utf8')
  .match(/measure\(r,env,ctx,'(inline|loopback)'\)/)?.[1];
assert.ok(!traced || (single && mode));
const source=readFileSync(new URL('caller.mjs',import.meta.url),'utf8');
const caller=readFileSync(resolve(cwd,'caller/server/index.mjs'),'utf8');
assert.equal(caller,paced ? source.replace('./wave.mjs','./paced.mjs') : source);
const expected={
  caller:['index.mjs',[{binding:'APP',service:config('app').name}]],
  app:[single?'single.mjs':'front.mjs',[{binding:'HTTP_ORIGIN',service:config('dependency').name}]],
  dependency:['index.mjs',[]]
};
for (const role of roles) {
  const [main,services]=expected[role];
  assert.deepEqual(config(role),{name:config(role).name,main:'server/'+main,
    compatibility_date:build.date,compatibility_flags:build.flags[role],services,
    no_bundle:true,workers_dev:false,preview_urls:false});
  assert.deepEqual(readdirSync(resolve(cwd,role,'server')).sort(),Object.keys(build.modules[role]).sort());
  for (const [file,digest] of Object.entries(build.modules[role])) {
    assert.match(file,/^[a-zA-Z0-9._-]+$/);
    const data=readFileSync(resolve(cwd,role,'server',file));
    assert.equal(createHash('sha256').update(data).digest('hex'),digest,file);
  }
}
const names=new Map(roles.map(role=>[config(role).name,role]));
assert.equal(names.size,roles.length);
const wrapper=split ? readFileSync(new URL('split.mjs',import.meta.url),'utf8') :
  `import {run} from "./${paced?'paced':'wave'}.mjs"; export default {async fetch(r,env){return Response.json(await run(env))}}`;
function service(role,compat,name=role) {
  const {main,services,compatibility_date,compatibility_flags}=config(role);
  const flags=[...compatibility_flags];
  if (compat && role==='app') flags.push('nodejs_compat');
  const files=Object.keys(build.modules[role]);
  const first=main.slice('server/'.length);
  const mods=[first,...files.filter(n=>n!==first)].map(file=>{
    const kind=file.endsWith('.wasm')?'wasm':'esModule';
    return '(name='+q(file)+','+kind+'=embed '+q(role+'/server/'+file)+')';
  });
  if (role==='caller') mods.unshift('(name="loopback.mjs",esModule='+q(wrapper)+')');
  const bindings=services.map(({binding,service})=>'(name='+q(binding)+',service='+q(names.get(service))+')');
  if (split && role==='caller') bindings.push('(name="OTHER",service="other")');
  return '(name='+q(name)+',worker=(compatibilityDate='+q(compatibility_date)+',compatibilityFlags='+q(flags)+
    ',globalOutbound="blocked",bindings=['+bindings+'],modules=['+mods+']))';
}
const runs=[];
for (const compat of [false,true]) {
  for (const route of split ? ['owner','other'] : ['']) runs.push(await trial(compat,route));
}
writeFileSync(resolve(cwd,split?'split.json':'local.json'),JSON.stringify(runs,null,2)+'\n',{flag:'wx'});

async function trial(compat,route) {
  const services=roles.map(role=>service(role,compat));
  if (split) services.push(service('app',compat,'other'));
  services.push('(name="blocked",worker=(compatibilityDate="2026-01-01",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))');
  const spec='using W = import "/workerd/workerd.capnp";\nconst config :W.Config = (services=['+services+
    '],sockets=[(name="test",address="127.0.0.1:0",http=(),service="caller")]);';
  const worker=await startWorker(spec,{cwd});
  try {
    const reply=await fetch('http://127.0.0.1:'+worker.port+'/'+route,{signal:AbortSignal.timeout(25000)});
    assert.equal(reply.status,200);
    const result=await reply.json();
    console.log(JSON.stringify({compat,...result}));
    if (split) {
      checkSplit(result,route,read('local.json')[0].budget.assembly);
      return {compat,...result};
    }
    assert.equal(result.outcome,'PASS');
    if (traced) verifyTrace(result.trace,mode);
    return {compat,...verify(result)};
  } finally { await worker.stop(); }
}
