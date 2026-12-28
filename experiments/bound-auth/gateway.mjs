// Service binding only. This gateway cannot issue identities. Use an authenticated
// private transport in a deployment. Plain HTTP is confined to the loopback test.
const unavailable = () => new Response(null, {status:503});
export default {
  async fetch(request, env) {
    if (!env.VERIFIER || !/^[a-f0-9]{64}$/.test(env.TOKEN ?? '') ||
        request.method !== 'POST' || request.headers.has('authorization') ||
        request.headers.has('cookie') || !request.body ||
        !['https://authority.test/verify','https://authority.test/logout'].includes(request.url))
      return unavailable();
    const path = new URL(request.url).pathname;
    try {
      const response = await env.VERIFIER.fetch('http://authority.test' + path, {
        method:'POST', headers:{authorization:'Bearer ' + env.TOKEN,
          'content-type':'text/plain; charset=utf-8', 'accept-encoding':'identity'},
        redirect:'manual', signal:request.signal, body:request.body
      });
      if (![200,401].includes(response.status) || response.headers.has('set-cookie')) {
        await response.body?.cancel();
        return unavailable();
      }
      return response;
    } catch { return unavailable(); }
  }
};
