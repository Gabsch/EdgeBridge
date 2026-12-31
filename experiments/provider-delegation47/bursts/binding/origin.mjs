import {cases,pattern,cap} from './cases.mjs';
import {plan} from './schedule.mjs';
function bytes(n,salt){
  const b=new Uint8Array(n);
  for(let i=0;i<n;i++)b[i]=pattern(i,salt);
  return b;
}
export default {
  async fetch(request,env,ctx){
    const [,name,tag,id]=new URL(request.url).pathname.split('/');
    const spec=plan(Number(id[0])).find(t=>t.id===id);
    if(!spec||name!==spec.name||String(spec.salt)!==tag||!Object.hasOwn(cases,name))
      return new Response(null,{status:404});
    const headers={'x-task':name+'/'+tag,'cache-control':'private, no-store'};
    if(name==='before'){
      await scheduler.wait(1800,{signal:request.signal}).catch(()=>{});
      return new Response(null,{headers});
    }
    const {fixed,bytes:n}=cases[name];
    // Supply matching metadata too. A private local service returned no
    // Content-Length to its peer for either body shape without this line.
    headers['content-length']=String(fixed?n:cap);
    if(fixed)return new Response(bytes(n,spec.salt),{headers});
    const body=bytes(cap,spec.salt);
    const pipe=new FixedLengthStream(cap);
    const writer=pipe.writable.getWriter();
    ctx.waitUntil((async()=>{
      try{
        if(name==='fixedFragments'){
          for(let offset=0;offset<cap;offset+=1024)await writer.write(body.subarray(offset,offset+1024));
        }else{
          await writer.write(body.subarray(0,257));
          if(name==='declaredFault'){
            await scheduler.wait(25);
            await writer.abort(new Error('synthetic fault'));
            return;
          }
          await scheduler.wait(1800,{signal:request.signal});
          await writer.write(body.subarray(257));
        }
        await writer.close();
      }catch{await writer.abort().catch(()=>{});}
    })());
    return new Response(pipe.readable,{headers});
  }
};
