import { DurableObject } from 'cloudflare:workers';
import app, {createWorker} from './index.js';
import {initialize} from './provider.mjs';
import script from './blazor.web.js';

// Synthetic loopback only. No caller-supplied route value is accepted as an object name.
const slots = ['east','west'];
const owners = new Map(); // At most two entries in this module.
let instance;
let initialized = false;
let duplicate = false;
Object.defineProperty(globalThis,'duplicateHost',{value:()=>{duplicate=true;}});

export class Partition extends DurableObject {
  incarnation = crypto.randomUUID();
  local = this.env.MODE === 'per-object' ? createWorker() : app;
  pending = 0;
  async fetch(request) {
    instance ??= crypto.randomUUID();
    const slot = slots.find(name=>this.env.PARTITION.idFromName(name).equals(this.ctx.id));
    if (!slot) return new Response(null,{status:403});
    const path = new URL(request.url).pathname;
    const mode = this.env.MODE;
    const stamp = {'x-object':this.incarnation,'x-module':instance};
    // Force an object-only restart in this disposable process. The test checks a
    // new object incarnation and the same module, independently of the abort error.
    if (path === '/_fixture/reset' && request.method === 'POST') this.ctx.abort('fixture');
    if (!owners.has(slot)) owners.set(slot,this.incarnation);
    if (mode === 'split' && owners.get(slot)!==this.incarnation)
      return new Response(null,{status:503,headers:{...stamp,'x-stale':'yes'}});
    if (!initialized) { initialize(this.env.TEST_RING); initialized = true; }
    const poll = request.method === 'GET' && path === '/_blazor';
    if (poll && mode === 'admission' && this.pending >= 2)
      return new Response(null,{status:429,headers:{...stamp,'x-polls':String(this.pending)}});
    const inside = new Request(request);
    inside.headers.set('x-fixture-slot',mode === 'shared' ? 'east' : slot);
    if (poll) this.pending++;
    try {
      const response = await this.local.fetch(inside,this.env,this.ctx);
      const result = new Response(response.body,response);
      for (const [k,v] of Object.entries(stamp)) result.headers.set(k,v);
      result.headers.set('x-polls',String(this.pending));
      if (duplicate) result.headers.set('x-duplicate','yes');
      return result;
    } finally { if (poll) this.pending--; }
  }
}

export default {
  fetch(request,env) {
    const path = new URL(request.url).pathname;
    if (path === '/_framework/blazor.web.js' && request.method === 'GET')
      return new Response(script,{headers:{'content-type':'text/javascript'}});
    if (request.headers.has('x-fixture-slot')) return new Response(null,{status:403});
    const value = request.headers.get('authorization');
    const grants = JSON.parse(env.GRANTS);
    const slot = slots.find(name=>value === 'Bearer ' + grants[name]);
    if (!slot) return new Response(null,{status:401});
    const incoming = new Request(request);
    incoming.headers.delete('authorization');
    return env.PARTITION.getByName(slot).fetch(incoming);
  }
};
