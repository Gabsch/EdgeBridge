// Both services return the same representation. Only the diagnostic header differs.
export default {
  async fetch(req,env,ctx){
    const u=new URL(req.url);
    const m=/^\/(fixed|during)\/(\d{1,5})$/.exec(u.pathname);
    if(!m||u.origin!=='https://synthetic.invalid'||req.method!=='GET'||u.search)return new Response(null,{status:400});
    const salt=Number(m[2]),n=4097;
    const body=Uint8Array.from({length:n},(_,i)=>(salt+i*31+(i>>>8)*17+(i>>>16)*71)&255);
    const headers={'x-task':m[1]+'/'+m[2],'x-provider':env.LABEL,'content-length':String(n),'cache-control':'private, no-store'};
    if(m[1]==='fixed')return new Response(body,{headers});
    // Exercise real application cancellation while waiting for the rest of the response.
    const pipe=new FixedLengthStream(n);
    const writer=pipe.writable.getWriter();
    ctx.waitUntil((async()=>{
      try{
        await writer.write(body.subarray(0,257));
        await scheduler.wait(1800,{signal:req.signal});
        await writer.write(body.subarray(257));
        await writer.close();
      }catch{await writer.abort().catch(()=>{});}
    })());
    return new Response(pipe.readable,{headers});
  }
};
