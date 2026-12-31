import {createWorker} from './index.js';
let mono=0,starts=0,finishes=0,retired=0,timeouts=0,transport,last;
const worker=createWorker({
  hostStarted(){mono++},
  onTransportSelected(mode){transport=mode},
  onEvent(e){
    if(e.type==='start')starts++;
    if(e.type==='finish'){finishes++;last=e;}
    if(e.type==='timeout')timeouts++;
    if(e.type==='retire')retired++;
  }
});
export default {
  async fetch(req,env,ctx){
    const reply=await worker.fetch(req,env,ctx);
    if(reply.status!==200)throw Error('Managed decision status '+reply.status);
    const answer=await reply.json();
    return Response.json({...answer,trace:{mono,starts,finishes,retired,timeouts,transport,
      pending:[last.active,last.managed,last.queued,last.running,last.exchanges]}});
  }
};
