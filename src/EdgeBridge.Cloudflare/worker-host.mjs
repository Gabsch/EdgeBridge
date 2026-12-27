import { createDispatcher } from './dispatch.mjs';

export function createFetchHost(initialize, createOperations, options) {
  const dispatch = createDispatcher(initialize, options);
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (request.body !== null || url.search) return new Response(null, { status: 501 });
      const keepAlive = promise => ctx.waitUntil(promise);
      const pending = dispatch({
        method: request.method, path: url.pathname, signal: request.signal,
        execute: createOperations(env), keepAlive
      });
      // Keep cancellation and managed scope disposal alive after disconnect.
      keepAlive(pending.then(() => {}));
      const { status, headers: fields = {}, body } = await pending;
      const headers = new Headers();
      for (const [name, values] of Object.entries(fields)) {
        for (const value of values) headers.append(name, value);
      }
      return new Response(request.method === 'HEAD' || !body ? null : body, { status, headers });
    }
  };
}
