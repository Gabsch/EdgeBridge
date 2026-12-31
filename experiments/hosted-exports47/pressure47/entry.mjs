import {exercise} from './scenario.mjs';
import {createWorker} from './index.js';
const size=262144,capacity=3*size;
const rows=[],owners=new Set();
let used=0,peak=0,total=0,released=0,handedOff=0;
let mono=0,starts=0,finishes=0,retired=0,timeouts=0,transport,last,unexpected=0;
const worker=createWorker({
 hostStarted(){mono++},onTransportSelected(mode){transport=mode},
 onEvent(e){
  if(e.type==='start')starts++;
  if(e.type==='finish'){finishes++;last=e;}
  if(e.type==='retire')retired++;
  if(e.type==='timeout')timeouts++;
 }
});
const root='https://synthetic.invalid/';
const privateHeaders={'cache-control':'private, no-store'};
const empty=status=>new Response(null,{status,headers:privateHeaders});
const deny={fetch(){unexpected++;throw Error('unexpected managed origin')}};

// Admission and release have no await point. Only the gather array is charged.
// There is no waiting list, fallback fetch or automatic retry.
function reserve(row){
 if(row.managed!==204||row.permit!=='v7'||owners.has(row.id))throw Error('invalid admission');
 if(used+size>capacity)return false;
 owners.add(row.id);used+=size;total+=size;peak=Math.max(peak,used);
 row.charged=size;
 return true;
}
function release(row){
 if(row.pending||row.locks!==row.unlocks)throw Error('premature release');
 if(!owners.delete(row.id)||used<size||row.released)throw Error('unpaired release');
 used-=size;released+=size;row.released=size;
}
async function gather(r,env,row,gate){
 const stop=new AbortController();
 let reader,deadline;
 const cancel=reason=>{
  if(stop.signal.aborted)return;
  row.reason=reason;row.duringRead=row.pending;
  stop.abort();
  reader?.cancel().catch(()=>{});
 };
 const disconnect=()=>cancel('signal');
 if(!reserve(row)){row.status=503;return empty(503);}
 try{
  r.signal.addEventListener('abort',disconnect,{once:true});
  if(r.signal.aborted)disconnect();
  // The stalled test arm times out even with a connected caller.
  deadline=setTimeout(()=>cancel('deadline'),row.id==='deadline'?1100:7000);
  stop.signal.throwIfAborted();
  const out=new Uint8Array(size);row.allocated=out.byteLength;
  row.usedAtFetch=used;row.calls++;
  const response=await env.ORIGIN.fetch(root+'data/'+row.id,{signal:stop.signal,...(gate?{method:'POST',body:gate}:{})});
  const h=response.headers;
  if(response.status!==200||!response.body||h.get('x-object')!=='v7'||
     h.get('content-length')!==String(size)||h.has('content-encoding')){
   await response.body?.cancel();
   throw Error('representation');
  }
  reader=response.body.getReader();
  row.locks++;
  try{
   for(;;){
    stop.signal.throwIfAborted();
    row.pending=true;
    const {value,done}=await reader.read();
    row.pending=false;
    stop.signal.throwIfAborted();
    if(done)break;
    if(!value.byteLength||row.bytes+value.byteLength>size){
     await reader.cancel();throw Error('overflow');
    }
    out.set(value,row.bytes);row.bytes+=value.byteLength;
   }
   if(row.bytes!==size)throw Error('incomplete');
  }finally{
   row.pending=false;reader.releaseLock();row.unlocks++;
  }
  const reply=new Response(out,{headers:{...privateHeaders,'content-type':'application/octet-stream',
    'content-length':String(size)}});
  handedOff+=size;row.status=200;
  return reply;
 }catch{
  row.status=row.reason==='signal'?499:row.reason==='deadline'?504:502;
  return empty(row.status);
 }finally{
  if(deadline!==undefined)clearTimeout(deadline);
  r.signal.removeEventListener('abort',disconnect);
  release(row);
 }
}

function view(){
 return {used,peak,total,released,handedOff,owners:[...owners],
  sdk:[mono,starts,finishes,retired,timeouts,+(transport==='base64-v1'),unexpected,
       ...(last?[last.active,last.managed,last.queued,last.running,last.exchanges]:[])]};
}
let attempted=false;
export default {
 async fetch(outer,env,ctx){
  if(outer.method!=='GET'||new URL(outer.url).pathname!=='/pressure')return empty(404);
  if(attempted)return empty(409);
  attempted=true;
  return exercise({rows,view,request:async (r,gate)=>{
    const [,verb,id]=new URL(r.url).pathname.split('/');
    if(verb!=='case'||!['id','healthy','fault','cancel','overflow','denied','unknown','range','identity','refill','deadline','recover'].includes(id)||
      rows.some(x=>x.id===id))return empty(404);
    const row={id,managed:null,permit:null,charged:0,allocated:0,released:0,usedAtFetch:null,calls:0,
      locks:0,unlocks:0,pending:false,bytes:0,reason:null,duringRead:false,status:null};
    rows.push(row);
    const route=['id','identity'].includes(id)?'id':id==='unknown'?'export/v8':'export/v7';
    const headers=new Headers({'x-local-policy':'opaque'});
    if(id!=='denied')headers.set('x-fixture-approval','allow');
    if(id==='range')headers.set('range','bytes=0-8');
    const managed=await worker.fetch(new Request(root+route,{headers,signal:r.signal}),{HTTP_ORIGIN:deny},ctx);
    row.managed=managed.status;row.permit=managed.headers.get('x-local-object');
    if(managed.status!==204){row.status=managed.status;return managed;}
    if(route!=='export/v7'||row.permit!=='v7'){row.status=500;return empty(500);}
    const pending=gather(r,env,row,gate);
    ctx.waitUntil(pending.then(()=>{}));
    return pending;
  }});
 }
};
