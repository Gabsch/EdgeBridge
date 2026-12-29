import script from './blazor.web.js';
import host from './entry.mjs';

// Same bytes as Kestrel. Test a host route before entering EdgeBridge.
// No framework protocol, component behavior or credentials are implemented here.
export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/_framework/blazor.web.js' && request.method === 'GET') {
      return new Response(script, { headers: { 'content-type': 'text/javascript' } });
    }
    return host.fetch(request, env, ctx);
  }
};
