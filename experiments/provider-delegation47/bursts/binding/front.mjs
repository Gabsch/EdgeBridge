import {createWorker} from './index.js';
import {observe,stats} from './reader.mjs';

let starts=0,finishes=0,mono=0,pumps=0,timeouts=0,retired=0,selected,last;
const worker=createWorker({
  hostStarted(){mono++},
  onTransportSelected(mode){selected=mode},
  onEvent(e){
    if(e.type==='start') starts++;
    if(e.type==='pump') pumps++;
    if(e.type==='timeout') timeouts++;
    if(e.type==='retire') retired++;
    if(e.type==='finish'){finishes++;last=e}
  }
});

export default {
  async fetch(req,env,ctx){
    const mode=req.headers.get('x-reader');
    if(!['default','declared'].includes(mode))return new Response(null,{status:400});
    const rows=[];
    const pumpsBefore=pumps;
    let peakReaders=0;
    const HTTP_ORIGIN={async fetch(request){
      const row=stats(new URL(request.url).pathname.slice(1));
      rows.push(row);
      const reply=await observe(env.HTTP_ORIGIN,mode,row).fetch(request);
      if(reply.body) {
        const get=reply.body.getReader;
        reply.body.getReader=()=>{
          const reader=get();
          peakReaders=Math.max(peakReaders,rows.reduce((n,r)=>n+r.locked-r.unlocked,0));
          return reader;
        };
      }
      return reply;
    }};
    const rep=await worker.fetch(req,{HTTP_ORIGIN},ctx);
    const text=await rep.text();
    return Response.json({status:rep.status,text,mode,peakReaders,rows,starts,finishes,mono,selected,
      pumps:pumps-pumpsBefore,timeouts,retired,
      pending:last && [last.active,last.managed,last.queued,last.running,last.exchanges]});
  }
};
