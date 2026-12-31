const size=262144;
export default {
 async fetch(r,env,ctx){
   const [,kind,id,...rest]=new URL(r.url).pathname.split('/');
   if(!/^[0-7]-[0-9]{2}$/.test(id)||rest.length)return new Response(null,{status:404});
   if(kind==='down')return new Response(null,{status:503});
   const n=size+(kind==='short'?-1:kind==='oversize'?1:0);
   const payload=new Uint8Array(n);
   for(let i=0;i<n;i++)payload[i]=(11+31*i+17*(i>>>8)+71*(i>>>16))&255;
   const headers={'content-length':String(n),'x-object':kind==='old'?'v6':'v7','x-hint':'internal'};
   if(kind==='unannounced')delete headers['content-length'];
   if(!['fault','chunks','pause'].includes(kind))return new Response(payload,{headers});
   const pipe=new FixedLengthStream(n);
   const w=pipe.writable.getWriter();
   ctx.waitUntil((async()=>{
     try{
       if(kind==='chunks'){
         for(let pos=0;pos<n;pos+=1024)await w.write(payload.subarray(pos,pos+1024));
       }else{
         await w.write(payload.subarray(0,257));
         await scheduler.wait(150);
         if(kind==='fault')return await w.abort(new Error('synthetic interruption'));
         await w.write(payload.subarray(257));
       }
       await w.close();
     }catch{await w.abort().catch(()=>{});}
   })());
   return new Response(pipe.readable,{headers});
 }
};
