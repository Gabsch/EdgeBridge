import {createWorker} from './index.js';

// Test-only observation. Every APP.fetch call is a separate Worker invocation.
// Keep only counters and identifiers, never request objects or a sibling's I/O.
let isolate, wave, last, selected;
let starts=0, finishes=0, peak=0, cancels=0, timeouts=0, retires=0;
let sends=0, before=0, during=0;
const app = createWorker({
  onTransportSelected(mode) { selected = mode; },
  onEvent(e) {
    if (e.type === 'start') { starts++; peak = Math.max(peak,e.active); }
    if (e.type === 'finish') { last=e; finishes++; }
    if (e.type === 'cancel') cancels++;
    if (e.type === 'timeout') timeouts++;
    if (e.type === 'retire') retires++;
  }
});

function observed(binding) {
  return {async fetch(request) {
    sends++;
    const path = new URL(request.url).pathname;
    let headers = false;
    request.signal.addEventListener('abort',()=>{
      if (path === '/headers/26' && !headers) before++;
      if (path === '/body/27' && headers) during++;
    },{once:true});
    const result = await binding.fetch(request);
    headers = true;
    return result;
  }};
}

export default {
  async fetch(request,env,ctx) {
    isolate ??= crypto.randomUUID();
    const path = new URL(request.url).pathname;
    const run = request.headers.get('x-pressure-run');
    const headers = {'x-isolate':isolate,'cache-control':'no-store'};
    if (!/^[a-f0-9-]{36}$/.test(run)) return new Response(null,{status:400,headers});
    if (path === '/work/0' && !wave) wave=run;
    if (wave !== run) return new Response(null,{status:421,headers});
    const pending = app.fetch(request,{HTTP_ORIGIN:observed(env.HTTP_ORIGIN)},ctx);
    if (/^\/work\/(9|1[0-9]|2[0-3])$/.test(path)) {
      // Only a hold uses a test envelope. Return its transport headers early,
      // then emit the managed one-byte reply after /release. Do not pipe this
      // envelope through the SDK or count it as support for response streaming.
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          return pending.then(async res=>{
            const data = new Uint8Array(await res.arrayBuffer());
            if (res.status!==200 || data.length!==1) throw Error('hold response');
            controller.enqueue(data);
            controller.close();
          });
        }
      });
      return new Response(body,{headers});
    }
    const result = await pending;
    const reply = new Response(result.body,result);
    for (const [k,v] of Object.entries(headers)) reply.headers.set(k,v);
    if (path === '/stats') reply.headers.set('x-observed',JSON.stringify({
      starts,finishes,peak,cancels,timeouts,retires,sends,before,during,selected,
      pending:[last.active,last.managed,last.queued,last.running,last.exchanges]
    }));
    return reply;
  }
};
