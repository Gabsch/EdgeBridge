import benchmark from './caller.mjs';
export default {
 async scheduled(event,env,ctx){
   const start=Number(env.START_MS), t=event.scheduledTime;
   const phase=Math.floor((t-start)/60000);
   if(phase!==8)return benchmark.scheduled(event,env,ctx);
   event.noRetry();
   if(!Number.isSafeInteger(start)||start<1||start%60000!==0||!Number.isSafeInteger(t)||
     Math.abs(t-Date.now())>=60000||Date.now()>=start+9*60000)return;
   try{
     const response=await env.PRESSURE.fetch('https://pressure.invalid/pressure');
     const payload=await response.json();
     console.log('EXPORT47='+JSON.stringify({phase,status:response.status,payload}));
   }catch{console.log('EXPORT47='+JSON.stringify({phase,error:1}));}
 }
};
