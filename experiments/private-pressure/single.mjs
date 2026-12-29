// Diagnostic only. One real service-binding call to this app, 35 local dispatches,
// then 15 genuine outbound dependency calls. All share the outer execution context.
import front from './front.mjs';
import {run} from './wave.mjs';
export default {
  async fetch(request,env,ctx) {
    if (new URL(request.url).pathname!=='/single') return new Response(null,{status:404});
    const APP={fetch:(url,init)=>front.fetch(new Request(url,init),env,ctx)};
    return Response.json(await run({APP}),{headers:{'cache-control':'no-store'}});
  }
};
