import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {buildBundle} from '../../src/EdgeBridge.Sdk/pack.mjs';
import {wakeNames} from '../../src/EdgeBridge.Sdk/validate.mjs';
import {startWorker} from '../shared-state/harness.mjs';
import {call} from '../bound-state/consumer.mjs';

export async function worker(root,node,mode) {
  const sdk=execFileSync('dotnet',['--version'],{encoding:'utf8'}).trim();
  const {modules}=buildBundle(name=>readFileSync(root+name),sdk,'integrated');

  const runtime=[...modules.keys()].find(n=>n.startsWith('dotnet.runtime.'));
  const names=wakeNames(modules.get(runtime).toString());
  modules.set('index.js',readFileSync(new URL('./worker.mjs',import.meta.url)));
  modules.set('mono-wakes.mjs',readFileSync(new URL('../../src/EdgeBridge.Runtime.Mono/mono-wakes.mjs',import.meta.url)));
  modules.set('names.mjs','export default '+JSON.stringify({names,mode}));
  const folder=node?'node-worker':'plain-worker';
  mkdirSync(folder,{recursive:true});
  const entries=[];
  for(const [name,value] of modules){
    assert.match(name,/^[a-zA-Z0-9._-]+$/);
    const file=folder+'/'+name;
    writeFileSync(file,value);
    entries.push('(name="'+name+'",'+(name.endsWith('.wasm')?'wasm':'esModule')+'=embed "'+file+'")');
  }
  const flags=['new_module_registry','enable_request_signal'];
  if(node)flags.push('nodejs_compat');
  const deny='export default {fetch(){return new Response(null,{status:502})}}';
  const server=await startWorker('using W = import "/workerd/workerd.capnp";\n'+
    'const config :W.Config = (services=['+
    '(name="blocked",worker=(compatibilityDate="2026-01-01",modules=[(name="deny.mjs",esModule='+JSON.stringify(deny)+')])),'+
    '(name="app",worker=(compatibilityDate="2026-01-01",compatibilityFlags='+JSON.stringify(flags)+
      ',globalOutbound="blocked",modules=['+entries.join(',')+']))],'+
    'sockets=[(name="app",address="127.0.0.1:0",http=(),service="app")]);');
  return {stop:server.stop,async invoke(...args){
    const r=await call(server,'/','POST',{'content-type':'application/json'},JSON.stringify(args));
    assert.equal(r.status,200);
    return r.text;
  }};
}
