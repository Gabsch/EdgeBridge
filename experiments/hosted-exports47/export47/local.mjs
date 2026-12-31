import {collect} from './wave.mjs';
export default {async fetch(r,env){
 const m=/^\/([0-7])$/.exec(new URL(r.url).pathname);
 if(!m)return new Response(null,{status:404});
 return Response.json(await collect(env.APP,Number(m[1])));
}};
