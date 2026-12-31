import front from './front.mjs';
import {pack} from './schedule.mjs';

export default {
 async fetch(r,env,ctx){
   const path=new URL(r.url).pathname;
   if(path==='/results')return env.UPSTREAM.fetch('https://observer.invalid/results');
   const m=/^\/(http|response|bytes)\/(default|declared)\/(identity|fixed|fixedFragments|before|declaredPause|declaredFault)\/(\d{1,5})$/.exec(path);
   if(!m)return new Response(null,{status:404});
   const [,route,mode,shape,tag]=m;
   const appPath=shape==='identity'?'/identity':'/run/'+shape+'/'+tag+'/4096';
   const request=new Request('https://reader.invalid'+appPath,{headers:{'x-reader':mode}});
   let reply;
   const note={returned:false,body:null,error:null,disposed:false};
   const HTTP_ORIGIN={async fetch(up){
     try{
       reply=await (route==='http'?env.UPSTREAM.fetch(up):
         route==='response'?env.UPSTREAM.response(up):env.UPSTREAM.bytes(up));
       note.returned=true;
       note.body=reply.body instanceof ReadableStream;
       return reply;
     }catch(e){
       note.error=String(e.message).includes('AbortSignal serialization is not enabled')?'signal-disabled':
         String(e.message).includes('operation was aborted')?'aborted':(e.name==='DataCloneError'?'clone':e instanceof TypeError?'type':'call');
       throw e;
     }
   }};
   try{
     const answer=await front.fetch(request,{HTTP_ORIGIN},ctx);
     const record=pack(await answer.json());
     if(route!=='http'&&typeof reply?.[Symbol.dispose]==='function'){
       reply[Symbol.dispose]();
       note.disposed=true;
     }
     return Response.json({record,note});
   }catch{return Response.json({error:'dispatch',note});}
 }
};
