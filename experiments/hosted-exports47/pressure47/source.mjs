// Each producer is independent. A one-byte request releases that reply only.
// The test never stores or queries coordination state outside the invocation.
const size=262144;
export default {
 async fetch(r,env,ctx){
  const id=new URL(r.url).pathname.match(/^\/data\/(healthy|fault|cancel|deadline|refill|recover)$/)?.[1];
  if(!id)return new Response(null,{status:404});
  const gated=id==='healthy'||id==='fault';
  if(r.method!==(gated?'POST':'GET'))return new Response(null,{status:405});
  const note=(reason,bytesWritten,closed)=>console.log('PRESSURE47='+JSON.stringify([reason,bytesWritten,+r.signal.aborted,+closed]));
  const bytes=new Uint8Array(size);
  for(let i=0;i<size;i++)bytes[i]=(11+31*i+17*(i>>>8)+71*(i>>>16))&255;
  const headers={'content-length':String(size),'x-object':'v7','x-hint':'internal'};
  if(id==='refill'||id==='recover'){
   note(1,size,false);
   return new Response(bytes,{headers});
  }
  const stream=new FixedLengthStream(size),w=stream.writable.getWriter();
  ctx.waitUntil((async()=>{
   let timer,reason=7,written=0,ended=false;
   try{
    function close(){ended=true;return 5;}
    const closed=w.closed.then(close,close);
    const stop=new Promise(done=>{timer=setTimeout(()=>done(6),8500);});
    const abort=new Promise(done=>{
     if(r.signal.aborted)done(4);
     else r.signal.addEventListener('abort',()=>done(4),{once:true});
    });
    await w.write(bytes.subarray(0,257));written=257;
    const waits=[closed,stop,abort];
    if(gated)waits.push(r.arrayBuffer().then(b=>{
     if(b.byteLength!==1||new Uint8Array(b)[0]!==1)return 7;
     return id==='healthy'?2:3;
    },()=>7));
    reason=await Promise.race(waits);
    if(reason===2){
     await w.write(bytes.subarray(257));written=size;await w.close();ended=true;
    }else if(!ended)await w.abort(new Error('synthetic stop')).catch(()=>{});
   }catch{
    reason=7;
    await w.abort().catch(()=>{});
   }finally{
    clearTimeout(timer);
    note(reason,written,ended);
   }
  })());
  return new Response(stream.readable,{headers});
 }
};
