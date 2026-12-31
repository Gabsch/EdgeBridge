import {WorkerEntrypoint} from 'cloudflare:workers';
import {pattern,cap} from './cases.mjs';

// Keep only synthetic observations. No requests, streams or capabilities go in this log.
const facts=[];
async function supply(request,ctx,route){
  const u=new URL(request.url);
  const [,shape,tag]=u.pathname.split('/'),salt=Number(tag);
  if(u.origin!=='https://synthetic.invalid'||request.method!=='GET'||u.search||
     !['before','declaredPause','declaredFault','fixed','fixedFragments'].includes(shape)||
     !(salt>=1&&salt<=10000)||facts.length>=256)throw Error('fixture input');
  const headers={'x-task':shape+'/'+tag,'cache-control':'private, no-store'};
  const f={route,shape,salt,aborted:false,result:'started'};
  facts.push(f);
  request.signal.addEventListener('abort',()=>{f.aborted=true;},{once:true});
  if(shape==='before'){
    await scheduler.wait(1200,{signal:request.signal}).catch(()=>{});
    f.result='returned';
    return new Response(null,{headers});
  }
  headers['content-length']=String(cap);
  const bytes=new Uint8Array(cap);
  for(let i=0;i<cap;i++)bytes[i]=pattern(i,salt);
  if(shape==='fixed'){
    f.result='returned';
    return new Response(bytes,{headers});
  }
  const pipe=new FixedLengthStream(cap);
  const writer=pipe.writable.getWriter();
  ctx.waitUntil((async()=>{
    try{
      if(shape==='fixedFragments'){
        for(let off=0;off<cap;off+=1024)await writer.write(bytes.subarray(off,off+1024));
      }else{
        await writer.write(bytes.subarray(0,257));
        f.result='prefix';
        if(shape==='declaredFault'){
          await scheduler.wait(25);
          f.result='injected';
          await writer.abort(new Error('synthetic fault'));
          return;
        }
        await scheduler.wait(1200,{signal:request.signal});
        await writer.write(bytes.subarray(257));
      }
      await writer.close();
      f.result='closed';
    }catch{
      f.result='interrupted';
      await writer.abort().catch(()=>{});
    }
  })());
  return new Response(pipe.readable,{headers});
}

export default class Source extends WorkerEntrypoint {
  fetch(request){
    if(request.url==='https://observer.invalid/results')return Response.json(facts);
    return supply(request,this.ctx,'http');
  }
  response(request){return supply(request,this.ctx,'response');}
  async bytes(request){
    const r=await supply(request,this.ctx,'bytes');
    return {status:r.status,headers:r.headers,body:r.body};
  }
}
