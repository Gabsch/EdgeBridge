import {loadRuntime} from './load.mjs';
import {installMonoWakes} from './mono-wakes.mjs';
import config from './names.mjs';

// This adapter only drives the interop calls. Probe selects the managed server and scheduling mode.
let app, wakes;
async function boot() {
  const runtime=await loadRuntime({});
  wakes=installMonoWakes(runtime,config.names);
  const code=await wakes.duringStartup(runtime.runMain('MonoLab.dll',[config.mode]),AbortSignal.timeout(10000));
  if(code!==0)throw Error('Startup');
  return (await runtime.getAssemblyExports('MonoLab.dll')).Graph.Probe;
}

export default {
  async fetch(request) {
    const [id,method,path,body]=await request.json();
    const api=await (app??=boot());
    if(method==='sample')return new Response(api.Sample());
    if(method==='abort'){
      api.Abort(id);
      return new Response('');
    }
    const result=await wakes.duringStartup(api.Send(id,method,path,body),AbortSignal.timeout(10000));
    return new Response(result);
  }
};
