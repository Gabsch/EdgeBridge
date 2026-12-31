// The service logs data calls independently of diagnostic and release calls.
const inputs=new Map();
const size=262144;
export default {
 async fetch(r,env,ctx){
  const [,verb,id]=new URL(r.url).pathname.split('/');
  if(verb==='state')return Response.json([...inputs.values()]);
  if(verb==='go'){
   const item=inputs.get(id);
   if(!item||item.state!=='holding')return new Response(null,{status:409});
   item.go=true;
   return new Response(null,{status:204});
  }
  if(verb!=='data'||inputs.has(id))throw Error('unexpected producer call');
  const item={id,state:'opened',go:false,bytes:0};
  inputs.set(id,item);
  const bytes=new Uint8Array(size);
  for(let i=0;i<size;i++)bytes[i]=(11+31*i+17*(i>>>8)+71*(i>>>16))&255;
  const headers={'content-length':String(size),'x-object':'v7','x-hint':'internal'};
  if(!['healthy','fault','cancel'].includes(id)){
   item.bytes=size;item.state='sent';
   return new Response(bytes,{headers});
  }
  const stream=new FixedLengthStream(size), w=stream.writable.getWriter();
  ctx.waitUntil((async()=>{
   try{
    await w.write(bytes.subarray(0,257));item.bytes=257;item.state='holding';
    let closed=false;
    w.closed.catch(()=>{closed=true;});
    for(let i=0;i<2000&&!item.go&&!closed&&!r.signal.aborted;i++)await scheduler.wait(5);
    if(closed||r.signal.aborted){item.state='canceled';return;}
    if(!item.go){item.state='expired';return await w.abort();}
    if(id==='fault'){item.state='faulted';return await w.abort(new Error('synthetic fault'));}
    await w.write(bytes.subarray(257));await w.close();
    item.bytes=size;item.state='sent';
   }catch{item.state='interrupted';await w.abort().catch(()=>{});}
  })());
  return new Response(stream.readable,{headers});
 }
};
