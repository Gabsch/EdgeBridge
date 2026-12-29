import worker from './asset.mjs';

// Raw transport control only. No SignalR framing or app messages.
export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== '/pair') return worker.fetch(request, env, ctx);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response(null, {status:426});
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.addEventListener('message', event => {
      if (event.data === 'ready') server.send('ack');
      else server.close(1008, 'unexpected input');
    }, {once:true});
    server.addEventListener('close', () => server.close(1000));
    return new Response(null, {status:101, webSocket:client});
  }
};
