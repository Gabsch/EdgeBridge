// Admit both independent service requests before starting the timed pair.
// Count overlapping calls separately from service wrappers awaiting the gate.
import brain from './brain.mjs';
let arrivals=0,active=0,invocations=0,order=0;
export default {
 async fetch(req,env,ctx){
  const pair=req.headers.get('x-pair')==='yes';
  const timing=pair?{enter:++order}:null;
  if(pair){
   active++;arrivals++;
   for(let n=0;arrivals<2&&n<2000;n++)await scheduler.wait(1);
   if(arrivals!==2)throw Error('pair did not enter');
   timing.begin=++order;
   timing.openBefore=++invocations;
  }
  const response=await brain.fetch(req,env,ctx);
  const result=await response.json();
  if(pair){
   timing.openAfter=invocations--;
   timing.end=++order;
   if(--active===0)arrivals=0;
  }
  return Response.json({...result,timing});
 }
};
