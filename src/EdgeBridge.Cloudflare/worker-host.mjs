import { createHttpCodec, HttpError } from './http.mjs';

const dispatcherErrors = new Set([499, 500, 503, 504]);

export function createFetchHost(dispatch, createOperations, options = {}) {
  const codec = createHttpCodec(options);
  return {
    async fetch(request, env, ctx) {
      const keepAlive = promise => ctx.waitUntil(promise);
      // Admit the request before buffering it. The owner's deadline and abort
      // signal cover the upload, managed invocation and outstanding host I/O.
      let release;
      const pending = dispatch({
        retainTransfer: callback => { release = callback; },
        signal: request.signal, keepAlive, execute: createOperations(env),
        createClient: options.createClient && (track => options.createClient(env, track)),
        readRequest: signal => codec.read(request, signal)
      });
      // Keep cancellation and managed scope disposal alive after disconnect.
      try {
        const drain = pending.then(() => {}, () => {});
        try { keepAlive(drain); }
        catch (error) {
          // A failed lifetime registration can precede an asynchronous handoff.
          await drain;
          throw error;
        }
        const reply = await pending;
        // Only the dispatcher can return a bare status (timeout, capacity, etc.).
        if (dispatcherErrors.has(reply.status) && Object.hasOwn(reply, 'status') && Object.keys(reply).length === 1)
          return new Response(null, {status:reply.status});
        return codec.write(reply, request.method);
      } catch (error) {
        return new Response(null, {status:error instanceof HttpError ? error.status : 500});
      } finally {
        // Keep the reservation through JSON parsing and Fetch response construction.
        release?.();
      }
    }
  };
}
