// All requests are constructed by this handler. No caller-supplied policy,
// destination, key, timing or contents. Success checks run on the saved packet.
const ids=['id','healthy','fault','cancel','overflow','denied','unknown','range','identity','refill','deadline','recover'];
const assembly='9c6c0eb3-5b60-4cf5-b49f-e1d8da1c04ad';
const num=id=>ids.indexOf(id);
const url='https://synthetic.invalid/case/';
function assertion(success){if(!success)throw Error('control');}
async function read(id,reply){
 const b=new Uint8Array(await reply.arrayBuffer());
 const who=id==='id'||id==='identity',h=reply.headers,length=h.get('content-length');
 const clean=['content-range','x-hint','x-local-object','x-object','content-encoding'].every(k=>!h.has(k));
 const expectedType=who?'text/plain; charset=utf-8':b.length?'application/octet-stream':null;
 const headers=clean&&h.get('content-type')===expectedType&&h.get('cache-control')===(who?null:'private, no-store')&&
    (length===String(b.length)||(!b.length&&length===null));
 const valid=who?new TextDecoder().decode(b)===assembly:b.every((v,i)=>v===((11+31*i+17*(i>>>8)+71*(i>>>16))&255));
 return [num(id),reply.status,b.length,+headers,+valid];
}
export async function exercise({request,rows,view}){
 let stage=0,status=503;
 const snapshots=[],replies=[],unread=[],waiting={},releases={};
 const start=Date.now();
 const stop=new AbortController(),cancel=new AbortController();
 const deadline=setTimeout(()=>stop.abort(),12000);
 function launch(id){
  const gated=id==='healthy'||id==='fault';
  const gate=gated?new FixedLengthStream(1):undefined;
  if(gate)releases[id]=gate.writable.getWriter();
  const signal=id==='cancel'?cancel.signal:stop.signal;
  const pending=request(new Request(url+id,{signal}),gate?.readable);
  waiting[id]=pending;
  pending.catch(()=>{});
  return pending;
 }
 async function held(id){
  launch(id);
  for(let i=0;i<200;i++){
   const row=rows.find(r=>r.id===id);
   if(row?.pending&&row.bytes===257)return;
   assertion(!stop.signal.aborted&&!row?.status&&Date.now()-start<11000);
   await scheduler.wait(10);
  }
  throw Error('missing prefix');
 }
 async function go(id){
  const w=releases[id];
  await w.write(new Uint8Array([1]));await w.close();delete releases[id];
 }
 async function accept(id,p=waiting[id]){
  replies.push(await read(id,await p));
 }
 function snapshot(){
  const {used,peak,total,released,handedOff,owners,sdk}=view();
  snapshots.push([used,peak,total,released,handedOff,owners.map(num),
   rows.filter(r=>r.pending).map(r=>[num(r.id),r.bytes]),sdk]);
 }
 try{
  stage=1;await accept('id',launch('id'));
  stage=2;await held('healthy');
  stage=3;await held('fault');
  stage=4;await held('cancel');
  stage=5;for(const id of ['overflow','denied','unknown','range','identity'])await accept(id,launch(id));
  snapshot();
  stage=6;await go('fault');await accept('fault');snapshot();
  stage=7;const heldReply=await launch('refill');unread.push(+!heldReply.bodyUsed);snapshot();
  stage=8;await held('deadline');snapshot();
  stage=9;cancel.abort();await accept('cancel');snapshot();
  stage=10;await accept('deadline');snapshot();
  stage=11;await go('healthy');await accept('healthy');snapshot();
  stage=12;await accept('recover',launch('recover'));
  unread.push(+!heldReply.bodyUsed);await accept('refill',heldReply);snapshot();
  stage=13;status=200;
 }catch{
  stop.abort();cancel.abort();
  for(const w of Object.values(releases))w.abort().catch(()=>{});
  await Promise.allSettled(Object.values(waiting));snapshot();
 }finally{clearTimeout(deadline);}
 const compact=rows.map(r=>[num(r.id),r.managed??0,+(r.permit==='v7'),r.charged,r.allocated,r.released,
  r.usedAtFetch??0,r.calls,r.locks,r.unlocks,+r.pending,r.bytes,r.reason==='signal'?1:r.reason==='deadline'?2:0,
  +r.duringRead,r.status??0]);
 return Response.json({stage,rows:compact,replies,snapshots,sdk:view().sdk,unread},{status,headers:{'cache-control':'private, no-store'}});
}
