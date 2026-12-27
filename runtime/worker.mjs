import { page } from "./page.js";
import { dotnet } from "./loader.js";
import assemblies from "./assemblies.js";
import mono from "./mono.wasm";
let boot;
async function start(){
  const runtime = await dotnet.withConfig({disableNoCacheFetch:true})
    .withResourceLoader((type,name)=>{
      if(type==='dotnetwasm') return Promise.resolve({ok:true,compiledModule:mono});
      if(type==='dotnetjs') return './'+name;
      if (!(name in assemblies)) throw new Error('Unrecognized boot asset '+type+" "+name);
      const s=atob(assemblies[name]);
      const bytes=new Uint8Array(s.length);
      for(let i=0;i<s.length;i++) bytes[i]=s.charCodeAt(i);
      return Promise.resolve(new Response(bytes));
    })
    .withRuntimeOptions(["--no-jiterpreter-traces-enabled"])
    .create();
  runtime.setModuleImports("edgebridge",{
    async roundTrip(input){await scheduler.wait(1);return input+"7";}
  });
  const {Probe}=await runtime.getAssemblyExports("MonoLab");
  const [framework,rid,architecture,assemblyId]=Probe.Describe().split("|");
  return {runtime,Probe,framework,rid,architecture,assemblyId};
}
async function settle(runtime,pending) {
  let settled=false;
  pending.then(()=>{settled=true;},()=>{settled=true;});
  for (let i=0; i<128 && !settled; i++) {
    await scheduler.wait(1);
    if(!settled) runtime.Module._mono_background_exec();
  }
  if (!settled) throw new Error('Continuation budget exceeded');
  return await pending;
}
async function dispatch(host,method,path) {
  const {runtime, Probe} = host;
  const wire = await settle(runtime, Probe.Dispatch(method,path));
  const [status,scope,disposals,body] = wire.split('|');
  if (Number(disposals)!==1 || !scope) throw Error('Request scope was not disposed exactly once');
  return new Response(body, {
    status:Number(status),headers:{'X-Probe-Scope':scope,'X-Probe-Disposals':disposals,
    'Content-Type':body?'application/json':'text/plain','Cache-Control':'no-store'}
  });
}
const rawHeaders = {'Cache-Control':'no-store'};
async function run(request) {
  const url = new URL(request.url);
  if (request.method!=='GET') return new Response('GET required',{status:405,headers:{Allow:'GET'}});
  const input = url.searchParams.get("q") ?? "Hello42";
  if(!/^[a-zA-Z0-9]{1,60}$/.test(input))return new Response('Use 1 to 60 ASCII letters or numbers.',{status:400});
  if (!['/','/async','/sync','/verify'].includes(url.pathname) && !/^\/api\/(?:probe\/[a-zA-Z0-9]{1,60}|missing)$/.test(url.pathname))
    return new Response("Not found",{status:404});
  const host=await (boot??=start());
  const {runtime,Probe,framework,rid,architecture,assemblyId} = host;
  if (url.pathname.startsWith('/api/')) {
    if(!Probe.Dispatch) return new Response('Mono-only build',{status:501});
    return dispatch(host,request.method,url.pathname);
  }
  if(url.pathname==='/async'||url.pathname==='/sync'){
    const asyncTest = url.pathname==='/async';
    const raw = asyncTest?await settle(runtime,Probe.TransformAsync(input)):Probe.Transform(input);
    const [seq,output] = raw.split("|");
    return Response.json({framework,rid,architecture,assemblyId,asyncTest,seq:Number(seq),input,output},{headers:rawHeaders});
  }
  const [seq,output] = Probe.Transform(input).split("|");
  const expected = [...input].reverse().join('').toUpperCase();
  if (output!==expected||rid!=="browser-wasm"||architecture!=="Wasm"||framework!==".NET 10.0.16") throw Error("Managed check failed");
  const asyncOutput=(await settle(runtime,Probe.TransformAsync(input))).split('|')[1];
  if (asyncOutput!=='7'+expected) throw Error("Async check failed");
  let route=null;
  if(Probe.Dispatch){
    const res=await dispatch(host,"GET","/api/probe/"+input);
    const data=await res.json();
    if (res.status!==200||data.output!==asyncOutput||data.input!==input||String(data.scope)!==res.headers.get("X-Probe-Scope"))
      throw Error("ASP.NET check failed");
    route={...data,status:res.status,disposals:Number(res.headers.get("X-Probe-Disposals"))};
  }
  const report={framework,rid,architecture,assemblyId,input,seq:Number(seq),output,asyncOutput,route};
  console.log("EdgeBridge verified",framework,assemblyId,route?.status??"mono-only");
  if(url.pathname==="/") return page(report);
  return Response.json(report,{headers:rawHeaders});
}
export default {
  async fetch(request) {
    try {return await run(request);}
    catch(e){console.error("EdgeBridge probe failure",String(e).slice(0,200));
      if (new URL(request.url).pathname==="/") return page(null);
      return new Response("Probe failed. Check private Worker logs.",{status:500,headers:rawHeaders});}
  }
};
