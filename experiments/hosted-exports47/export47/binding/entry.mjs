import {createWorker} from './index.js';
import {observe,stats} from './reader.mjs';
let marker;
let mono=0,pumps=0,starts=0,finishes=0,retired=0,timeouts=0,transport,last;
const worker=createWorker({
 hostStarted(){mono++}, onTransportSelected(t){transport=t},
 onEvent(e){
  if(e.type==='start')starts++;
  if(e.type==='finish'){finishes++;last=e;}
  if(e.type==='pump')pumps++;
  if(e.type==='retire')retired++;
  if(e.type==='timeout')timeouts++;
 }
});
const fixedLength=262144;
const privateHeaders={'cache-control':'private, no-store'};
const empty=status=>new Response(null,{status,headers:privateHeaders});
const success=body=>new Response(body,{status:200,headers:{...privateHeaders,
    'content-length':String(fixedLength),'content-type':'application/octet-stream'}});
async function gather(source){
 const reader=source.getReader();
 const out=new Uint8Array(fixedLength);
 let offset=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   if(!value.byteLength||offset+value.byteLength>out.length){
     await reader.cancel();
     throw Error('export size');
   }
   out.set(value,offset);offset+=value.byteLength;
  }
 }finally{reader.releaseLock()}
 if(offset!==out.length)throw Error('short export');
 return out;
}
export default {
 async fetch(r,env,ctx){
  const [,mode,kind,id,...rest]=new URL(r.url).pathname.split('/');
  if(!/^[0-7]-[0-9]{2}$/.test(id)||rest.length)return empty(404);
  marker??=crypto.randomUUID();
  const opaque=['buffer','direct'].includes(mode);
  if(!['stock','window','buffer','direct'].includes(mode))return empty(404);
  if(!['id','fixed','chunks','pause','fault','deny','unknown','range','old','down','short','unannounced','oversize'].includes(kind))return empty(404);
  const route=kind==='id'?'/id':kind==='unknown'?'/export/v8':'/export/v7';
  const headers=new Headers();
  if(kind!=='deny')headers.set('x-fixture-approval','allow');
  if(kind==='range')headers.set('range','bytes=0-8');
  if(opaque)headers.set('x-local-policy','opaque');
  const req=new Request('https://synthetic.invalid'+route,{headers,signal:r.signal});
  const before=pumps,row=stats('v7');
  let calls=0;
  const origin={fetch:async request=>{
    if(++calls!==1||new URL(request.url).pathname!=='/v7')throw Error('unexpected operation');
    return await env.ORIGIN.fetch('https://synthetic.invalid/'+kind+'/'+id,{signal:request.signal});
  }};
  const denial={fetch(){throw Error('unexpected managed fetch')}};
  const HTTP_ORIGIN=opaque?denial:observe(origin,mode==='window'?'declared':'default',row);
  const res=await worker.fetch(req,{HTTP_ORIGIN},ctx);
  const managed=res.status;
  const delta=res.headers.get('x-local-delta');
  let out=res;
  if(opaque&&managed===204){
    if(res.headers.get('x-local-object')!=='v7'||route!=='/export/v7')return empty(500);
    try{
      const answer=await origin.fetch(new Request('https://synthetic.invalid/v7',{signal:r.signal}));
      const h=answer.headers;
      if(answer.status!==200||h.get('x-object')!=='v7'||h.get('content-length')!==String(fixedLength)||
        h.has('content-encoding')||!answer.body){
        await answer.body?.cancel();
        out=empty(502);
      }else{
        out=success(mode==='direct'?answer.body:await gather(answer.body));
      }
    }catch{out=empty(502)}
  }
  // Instrumentation is local to the fixture and excluded from representation checks.
  const hh=new Headers(out.headers);
  hh.delete('x-local-delta');
  hh.set('x-lab',JSON.stringify({id,marker,mono,starts,finishes,retired,timeouts,transport,
    pumps:pumps-before,calls,managed,delta:delta===null?null:Number(delta),pulls:row.pulled,reads:row.reads-row.eof,
    pending:[last.active,last.managed,last.queued,last.running,last.exchanges]}));
  return new Response(out.body,{status:out.status,headers:hh});
 }
};
