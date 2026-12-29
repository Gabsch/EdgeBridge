// Loopback only. Two copies of the unchanged app give us deterministic placement.
// In both cases slots 0..8, 11 and 15 reach the owner. Only /release varies.
import {run} from './wave.mjs';
import {stats} from './check.mjs';

export default {
  async fetch(request,env) {
    const route=new URL(request.url).pathname.slice(1);
    let ready,release;
    const APP={async fetch(url,init) {
      const path=new URL(url).pathname;
      const slot=Number(path.split('/')[2]);
      const other=(slot>=9 && slot<=23 && slot!==11 && slot!==15) ||
        path==='/ready' || (path==='/release' && route==='other');
      const res=await (other?env.OTHER:env.APP).fetch(url,init);
      if (path==='/ready') ready=res.status;
      if (path==='/release') release=res.status;
      return res;
    }};
    const {wave,outcome,phase,reason,isolates,intact}=await run({APP});
    // The local observer deliberately addresses the first app after both holds settle.
    const after=await env.APP.fetch('https://app.invalid/stats',{headers:{'x-pressure-run':wave}});
    const {expired,active,live,abandoned,started,completed,disposed,duplicates,assembly}=stats(await after.text());
    return Response.json({route,outcome,phase,reason,isolates,ready,release,intact,
      expired,active,live,abandoned,started,completed,disposed,duplicates,assembly});
  }
};
