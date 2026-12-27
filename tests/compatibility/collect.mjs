// Both runners use this collector, and neither runner reimplements an endpoint.
export async function collect(corpus, send) {
  const rows = [];
  for (const { method, path, headers, request } of corpus) {
    const body = Array.isArray(request) ? new Uint8Array(request) : request;
    const response = await send(path, { method, headers, body });
    const h = response.headers;
    const type = h.get('content-type');
    rows.push({
      method, path, status: response.status, type,
      allow: h.get('allow'), location: h.get('location'),
      cookies: h.getSetCookie ? h.getSetCookie() : h.getAll('Set-Cookie'),
      scope: h.get('x-sample-scope'),
      headLength: method === 'HEAD' ? h.get('content-length') : null,
      body: type === 'application/octet-stream'
        ? [...new Uint8Array(await response.arrayBuffer())]
        : await response.text()
    });
  }
  return rows;
}
