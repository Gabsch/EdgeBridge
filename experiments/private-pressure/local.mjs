import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {startWorker} from '../shared-state/harness.mjs';
import {verify} from './check.mjs';

const cwd=resolve(process.argv[2]);
const read=path=>JSON.parse(readFileSync(resolve(cwd,path)));
const build=read('build.json');
const q=JSON.stringify;
const config=role=>read(role+'/wrangler.json');
const roles=['caller','app','dependency'];
const names=new Map(roles.map(role=>[config(role).name,role]));
const wrapper='import {run} from "./wave.mjs"; export default {async fetch(r,env){return Response.json(await run(env))}}';
function service(role,compat) {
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
  return '(name='+q(role)+',worker=(compatibilityDate='+q(compatibility_date)+',compatibilityFlags='+q(flags)+
    ',globalOutbound="blocked",bindings=['+bindings+'],modules=['+mods+']))';
}
const runs=[];
for (const compat of [false,true]) {
  const services=roles.map(role=>service(role,compat));
  services.push('(name="blocked",worker=(compatibilityDate="2026-01-01",modules=[(name="deny.mjs",esModule="export default {fetch(){return new Response(null,{status:502})}}")]))');
  const spec='using W = import "/workerd/workerd.capnp";\nconst config :W.Config = (services=['+services+
    '],sockets=[(name="test",address="127.0.0.1:0",http=(),service="caller")]);';
  const worker=await startWorker(spec,{cwd});
  try {
    const reply=await fetch('http://127.0.0.1:'+worker.port,{signal:AbortSignal.timeout(25000)});
    const result=await reply.json();
    console.log(JSON.stringify({compat,...result}));
    if (result.outcome!=='PASS') throw Error('local pressure '+result.outcome);
    runs.push({compat,...verify(result)});
  } finally { await worker.stop(); }
}
writeFileSync(resolve(cwd,'local.json'),JSON.stringify(runs,null,2)+'\n',{flag:'wx'});
