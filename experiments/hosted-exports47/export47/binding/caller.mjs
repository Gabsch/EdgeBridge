import {collect} from './wave.mjs';
import {phases} from './plan.mjs';
export default {
 async scheduled(event,env){
   event.noRetry();
   const start=Number(env.START_MS),t=event.scheduledTime;
   const phase=Math.floor((t-start)/60000);
   if(!Number.isSafeInteger(start)||start<1||start%60000!==0||!Number.isSafeInteger(t)||
      Math.abs(t-Date.now())>=60000||Date.now()>=start+phases.length*60000||!phases.includes(phase))return;
   try{console.log('EXPORT47='+JSON.stringify(await collect(env.APP,phase)));}
   catch{console.log('EXPORT47='+JSON.stringify({phase,error:1}));}
 }
};
