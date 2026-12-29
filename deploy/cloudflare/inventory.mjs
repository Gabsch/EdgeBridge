// Dedicated private fixture. Accept only the synthetic stock keys.
export default {
  fetch(request) {
    if (request.method === 'GET') {
      switch (new URL(request.url).pathname) {
        case '/io/Stock456467653337': return new Response('2'); // Edge37
        case '/io/Stock4F66666C696E6538': return new Response(null, {status:503}); // Offline8
      }
    }
    return new Response(null, {status:404});
  }
};
