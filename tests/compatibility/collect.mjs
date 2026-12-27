// Both runners use this collector, and neither runner reimplements an endpoint.
export async function collect(corpus, send) {
  const rows = [];
  for (const { method, path } of corpus) {
    const response = await send(method, path);
    rows.push({
      method, path, status: response.status,
      type: response.headers.get('content-type'),
      allow: response.headers.get('allow'),
      scope: response.headers.get('x-sample-scope'),
      body: await response.text()
    });
  }
  return rows;
}
