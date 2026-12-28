// Trusted service binding. No ambient fetch, redirects or pass-through credential headers.
const empty = status => new Response(null, {status, headers: {'cache-control':'no-store'}});

export default {
  async fetch(request, env) {
    if (!env.AUTHORITY || !/^[a-f0-9]{64}$/.test(env.TOKEN ?? '') ||
        !/^[a-z0-9-]{1,48}$/.test(env.TENANT ?? '')) return empty(503);
    const url = new URL(request.url);
    if (url.origin !== 'https://state.test' || url.search || url.hash ||
        !/^\/v1\/(state|refresh|quota)\/[a-z0-9-]{1,48}$/.test(url.pathname)) return empty(400);
    if (request.headers.has('authorization') || request.headers.has('x-state-tenant')) return empty(403);
    const headers = new Headers({
      'authorization':'Bearer ' + env.TOKEN,
      'x-state-tenant':env.TENANT,
      'accept-encoding':'identity'
    });
    for (const name of ['content-type', 'if-match', 'x-state-ttl-ms']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    try {
      const result = await env.AUTHORITY.fetch('http://authority.test' + url.pathname, {
        method:request.method, body:request.body, headers, redirect:'manual'
      });
      if ([200,204,400,403,404,409,413,429].includes(result.status)) return result;
      await result.body?.cancel();
    } catch { /* No local fallback or retry. A write may have committed. */ }
    return empty(503);
  }
};
