import {createWorker} from './index.js';
let started=0,finished=0,hostStarts=0,timeouts=0,retired=0,transport,last;
let active=0,order=0,attempts=0;
const worker=createWorker({
 hostStarted(){hostStarts++},
 onTransportSelected(mode){transport=mode},
 onEvent(e){
   if(e.type==='start')started++;
   if(e.type==='finish'){finished++;last=e;}
   if(e.type==='timeout')timeouts++;
   if(e.type==='retire')retired++;
 }
});
function totals(){
 return {started,finished,attempts,hostStarts,timeouts,retired,transport:transport??null,
   pending:last?[last.active,last.managed,last.queued,last.running,last.exchanges]:null};
}
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'private, no-store'}});
export default {
 async fetch(req,env,ctx){
   const {slot,revision,policy}=ctx.props;
   const expected=slot==='blue'&&revision===1?'blue':slot==='green'&&revision===2?'green':null;
   const known=['checked','control','crossed'].includes(policy);
   if(!expected||!known||Object.keys(ctx.props).length!==3)
     return json({error:'configuration',...totals()},503);
   // The two controls force the blue provider. The checked path selects per invocation.
   // The wrong-provider control still validates the returned label before passing bytes.
   const binding=policy==='checked'&&expected==='green'?env.GREEN:env.BLUE;
   const calls=[];
   const HTTP_ORIGIN={async fetch(up){
     ++attempts;
     const event={path:new URL(up.url).pathname,begin:++order,aborted:false};
     calls.push(event);
     up.signal.addEventListener('abort',()=>{event.aborted=true;event.abortOrder=++order},{once:true});
     const reply=await binding.fetch(up);
     event.seen=reply.headers.get('x-provider');
     event.headers=++order;
     if(policy!=='control'&&event.seen!==expected){
       event.refused=true;
       await reply.body?.cancel();
       throw Error('unexpected fixture');
     }
     return reply;
   }};
   const begin=++order,atEntry=++active;
   try{
     const reply=await worker.fetch(req,{HTTP_ORIGIN},ctx);
     const text=await reply.text();
     return json({expected,policy,atEntry,atExit:active,begin,end:++order,status:reply.status,
      text,calls,...totals()});
   }finally{active--;}
 }
};
