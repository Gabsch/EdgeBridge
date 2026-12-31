import {run} from './wave.mjs';
import {phases} from './schedule.mjs';
export default {
  async scheduled(event,env){
    event.noRetry();
    const start=Number(env.START_MS),time=event.scheduledTime;
    const phase=Math.floor((time-start)/60000);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(time)||Math.abs(time-Date.now())>60000||
       Date.now()>=start+(phases.length+1)*60000||!phases.includes(phase))return;
    try{console.log('BURST47='+JSON.stringify(await run(env,phase)));}
    catch{console.log('BURST47='+JSON.stringify({phase,error:'wave'}));}
  }
};
