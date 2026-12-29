import { DurableObject } from 'cloudflare:workers';
import app from './entry.mjs';
import script from './blazor.web.js';

// Negative control for the assumption that an object owns all module state.
// Only fixed loopback test partitions. No public traffic or authorization.
export class Partition extends DurableObject {
  incarnation = crypto.randomUUID();
  async fetch(request) {
    const response = await app.fetch(request, this.env, this.ctx);
    const copy = new Response(response.body, response);
    copy.headers.set('x-probe-partition', this.incarnation);
    return copy;
  }
}
export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === '/_framework/blazor.web.js' && request.method === 'GET')
      return new Response(script, {headers:{'content-type':'text/javascript'}});
    const second = path === '/counts' && request.headers.get('x-second') === '1';
    return env.PARTITION.getByName(second ? 'second' : 'first').fetch(request);
  }
};
