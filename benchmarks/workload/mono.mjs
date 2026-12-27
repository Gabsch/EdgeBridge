import { loadRuntime } from './load.mjs';

async function start() {
  const runtime = await loadRuntime({});
  if (await runtime.runMain('MonoLab', []) !== 0) throw Error('MonoLab startup failed');
  const { Direct } = await runtime.getAssemblyExports('MonoLab');
  return Direct;
}

let instance;
export default {
  async fetch(request) {
    const match = /^\/hello\/([A-Za-z0-9]+)$/.exec(new URL(request.url).pathname);
    if (request.method !== 'GET' || !match) return new Response(null, {status: 404});
    const app = await (instance ??= start());
    const body = app.Render(match[1]);
    return new Response(body, {headers: {'content-type': 'application/json; charset=utf-8'}});
  }
};
