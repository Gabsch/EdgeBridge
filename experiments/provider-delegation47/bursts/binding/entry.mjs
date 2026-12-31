import {WorkerEntrypoint} from 'cloudflare:workers';
import front from './front.mjs';
import {plan,pack,nested} from './schedule.mjs';
import {wave} from './wave.mjs';
let marker,active=0;
const json=obj=>Response.json(obj,{headers:{'cache-control':'private, no-store'}});
async function step(r,env,ctx,loopback){
  const path=new URL(r.url).pathname;
  const id=/^\/step\/([0-5]-[0-9]{2})$/.exec(path)?.[1];
  if(!id||loopback!==nested(Number(id[0])))return new Response(null,{status:404});
  const s=plan(Number(id[0])).find(p=>p.id===id);
  if(!s)return new Response(null,{status:404});
  marker??=crypto.randomUUID();
  const appPath=s.kind==='identity'?'/identity':'/run/'+s.name+'/'+s.salt+'/4096';
  const req=new Request('https://reader.invalid'+appPath,{headers:{'x-reader':s.mode}});
  // Only the path suffix differs between the two origin requests of a pair.
  // This correlation ID does not affect the payload, salt, X-Task or SDK.
  const HTTP_ORIGIN={fetch(up){return env.HTTP_ORIGIN.fetch(new Request(up.url+'/'+id,up));}};
  const atStart=++active;
  try{
    const reply=await front.fetch(req,{HTTP_ORIGIN},ctx);
    const data=await reply.json();
    return json({id,marker,active:[atStart,active],record:pack(data)});
  }finally{active--;}
}
export class Reader extends WorkerEntrypoint {
  fetch(r){return step(r,this.env,this.ctx,true);}
}
export default {
  async fetch(r,env,ctx){
    const control=/^\/control\/([034])$/.exec(new URL(r.url).pathname);
    if(!control)return step(r,env,ctx,false);
    return json(await wave(ctx.exports.Reader,Number(control[1])));
  }
};
