import {plan,path,bindings,batches} from './plan.mjs';
export default {
 async fetch(req,env){
  const match=/^\/run\/(\d+)$/.exec(new URL(req.url).pathname);
  if(req.method!=='GET'||!match||!batches[match[1]])return new Response(null,{status:404});
  async function send(i){
    const s=plan[i],target=env[s.binding],slot=bindings[s.binding]?.slot;
    // The scenario chooses an actual binding. A benign conflicting hint is deliberately ignored.
    const hint=slot==='blue'?'green':'blue';
    const start=Date.now();
    const res=await target.fetch('https://reader.invalid'+path(s),{headers:{'x-test-provider-hint':hint}});
    const data=await res.json();
    return {i,binding:s.binding,hint,serviceStatus:res.status,elapsedMs:Date.now()-start,data};
  }
  const rows=[];
  const [start,end]=batches[match[1]];
  for(let i=start;i<end;i++){
    if(plan[i].hold)rows.push(...await Promise.all([send(i),send(++i)]));
    else rows.push(await send(i));
  }
  return Response.json(rows);
 }
};
