import cpu from './caller.mjs';
export default {
 async scheduled(event,env){
   const start=Number(env.START_MS),t=event.scheduledTime;
   const phase=Math.floor((t-start)/60000);
   if(phase<6)return cpu.scheduled(event,env);
   event.noRetry();
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(t)||Math.abs(t-Date.now())>60000||
      Date.now()>=start+540000||![6,7].includes(phase))return;
   try{
     const response=await env.JOBS_TEST.fetch('https://test.invalid/'+(phase===6?'begin':'inspect'));
     const payload=await response.json();
     console.log('BURST47='+JSON.stringify({phase,status:response.status,payload}));
   }catch{console.log('BURST47='+JSON.stringify({phase,error:'wave'}));}
 }
};
