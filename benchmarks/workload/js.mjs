export default {
  async fetch(request) {
    const match = /^\/hello\/([A-Za-z0-9]+)$/.exec(new URL(request.url).pathname);
    if (request.method !== 'GET' || !match) return new Response(null, {status: 404});
    const body = JSON.stringify({message: 'Hello ' + match[1]});
    return new Response(body, {headers: {'content-type': 'application/json; charset=utf-8'}});
  }
};
