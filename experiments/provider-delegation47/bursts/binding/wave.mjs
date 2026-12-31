import {plan,nested} from './schedule.mjs';
export async function wave(target,phase){
  const steps=plan(phase),rows=[],markers=new Map();
  async function measure(s){
    const start=Date.now();
    try{
      const response=await target.fetch('https://reader.invalid/step/'+s.id);
      if(response.status!==200){
        await response.body?.cancel();
        return {id:s.id,error:'status',status:response.status};
      }
      const result=await response.json();
      const elapsed=Date.now()-start;
      if(s.id!==result.id||typeof result.marker!=='string')throw Error('step');
      if(!markers.has(result.marker))markers.set(result.marker,markers.size+1);
      return {id:s.id,instance:markers.get(result.marker),elapsed,active:result.active,record:result.record};
    }catch(e){return {id:s.id,error:e instanceof TypeError?'type':'call'};}
  }
  for(const s of steps)rows.push(await measure(s));
  return {phase,rows};
}
export async function run(env,phase){
  if(!nested(phase))return wave(env.APP,phase);
  const start=Date.now();
  const response=await env.APP.fetch('https://reader.invalid/control/'+phase);
  if(response.status!==200){
    await response.body?.cancel();
    return {phase,error:'control',status:response.status};
  }
  const r=await response.json();
  return {...r,outer:Date.now()-start};
}
