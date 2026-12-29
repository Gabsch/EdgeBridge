import { scoped, receipt, stats } from './quote.mjs';

async function trace(scope, next) {
  const response = await next();
  response.headers.set('x-trace', scope.trace);
  return response;
}

export default {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path === '/counts') return stats();
    const match = /^\/quote\/([A-Za-z0-9]+)$/.exec(path);
    if (request.method !== 'POST' || !match) return new Response(null, {status: 404});
    return scoped(request, scope => trace(scope, () => receipt(request, match[1], scope)));
  }
};
