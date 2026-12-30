// A fresh, single-use fixture. Only scalar observations cross between entries.
// The outer caller and named entrypoint keep separate references to their own I/O.
import {WorkerEntrypoint} from 'cloudflare:workers';
import front from './front.mjs';
import {run} from './wave.mjs';
import {slot,operation,observe,receive,verifyTrace} from './trace.mjs';

const active=new Map();
let unclaimed;

function dispatch(request,env,ctx) {
  const state=active.get(request.headers.get('x-pressure-run'));
  const id=slot(new URL(request.url).pathname);
  const row=state?.waiting.get(id);
  if (!row) {
    // No local owner for the call. Mark this pre-dispatch observation separately.
    unclaimed ??= crypto.randomUUID();
    return new Response(null,{status:421,headers:{'x-isolate':unclaimed,'x-unclaimed':'1'}});
  }
  state.waiting.delete(id);
  if (!state.ids.has(ctx)) state.ids.set(ctx,++state.next);
  row.context=state.ids.get(ctx);
  return front.fetch(request,{HTTP_ORIGIN:observe(env.HTTP_ORIGIN,row)},ctx);
}

export class Probe extends WorkerEntrypoint {
  fetch(request) { return dispatch(request,this.env,this.ctx); }
}

export async function measure(request,env,ctx,mode) {
  if (new URL(request.url).pathname!=='/single') return new Response(null,{status:404});
  const state={ids:new WeakMap([[ctx,0]]),next:0,waiting:new Map()};
  const trace={mode,rows:[]}, markers=new Map();
  let key;
  const APP={fetch(url,init){
    const runId=init.headers['x-pressure-run'];
    if (key===undefined) {
      if (!runId || active.has(runId)) throw Error('wave');
      active.set(key=runId,state);
    }
    const id=slot(new URL(url).pathname);
    if (runId!==key || state.waiting.has(id)) throw Error('duplicate');
    const row=operation(id);
    state.waiting.set(id,row);
    trace.rows.push(row);
    return receive(()=>mode==='inline'
      ? dispatch(new Request(url,init),env,ctx)
      : ctx.exports.Probe.fetch(url,init),row,markers).finally(()=>{
        // A failed send can precede entry. Preserve its row and allow the
        // original wave to make its one unnumbered cleanup attempt.
        if (state.waiting.get(id)===row) state.waiting.delete(id);
      });
  }};
  try {
    const result=await run({APP});
    if (result.outcome==='PASS') {
      try { verifyTrace(trace,mode); }
      catch { result.outcome='FAIL'; result.phase='verify'; result.reason='trace'; }
    }
    return Response.json({...result,trace},{headers:{'cache-control':'no-store'}});
  } finally { if (key) active.delete(key); }
}
