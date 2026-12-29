import {run} from './wave.mjs';
export default {
  async scheduled(controller,env) {
    controller.noRetry();
    const expires=Number(env.EXPIRES_MS);
    if (!Number.isSafeInteger(expires) || Date.now() >= expires) return;
    console.log('PRESSURE28='+JSON.stringify(await run(env)));
  }
};
