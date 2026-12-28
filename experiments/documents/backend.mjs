// Disposable loopback dependencies with separate verifier and document credentials.
// The storage authority's token stays inside its own workerd configuration.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { gatewayConfig, startAuthority, startWorker } from '../shared-state/harness.mjs';

const credential = () => randomBytes(32).toString('hex');
const quote = JSON.stringify;
const settings = 'compatibilityDate="2026-01-01",compatibilityFlags=["new_module_registry","enable_request_signal"]';
const external = (name, port) => '(name="' + name + '",external=(address="127.0.0.1:' + port + '",http=()))';
const moduleText = fn => quote('export default {fetch: ' + fn.toString() + '}');

// These functions run in separate workerd services. Each outbound call uses
// a fixed binding, a fixed origin and a fresh set of headers.
async function dispatch(request, env) {
  const url = new URL(request.url);
  if (request.url !== 'https://authority.test' + url.pathname ||
      ['authorization','cookie','x-state-tenant'].some(h => request.headers.has(h)))
    return new Response(null,{status:403});
  if (['/verify','/logout'].includes(url.pathname)) return env.AUTH.fetch(request);
  const allowed = (/^\/v1\/state\/doc-(reader|editor)-(draft|other)$/.test(url.pathname) &&
    ['GET','PUT','DELETE'].includes(request.method)) ||
    (/^\/v1\/analyze(\/slow|\/body)?$/.test(url.pathname) && request.method === 'POST');
  if (!allowed) return new Response(null,{status:404});
  const headers = new Headers({authorization:'Bearer ' + env.TOKEN, 'accept-encoding':'identity'});
  for (const h of ['content-type','if-match'])
    if (request.headers.has(h)) headers.set(h,request.headers.get(h));
  return env.DOCS.fetch('http://documents.test' + url.pathname,{
    method:request.method, body:request.body, headers, signal:request.signal, redirect:'manual'
  });
}

function gateway(port, token, verifierPort, verifierToken) {
  const auth = readFileSync(new URL('../bound-auth/gateway.mjs',import.meta.url),'utf8');
  return external('verifier', verifierPort) + ',' + external('documents', port) + ',' +
    '(name="auth",worker=(' + settings + ',bindings=[(name="VERIFIER",service="verifier"),' +
    '(name="TOKEN",text=' + quote(verifierToken) + ')],' +
    'modules=[(name="auth.mjs",esModule=' + quote(auth) + ')])),' +
    '(name="gateway",worker=(' + settings + ',bindings=[(name="AUTH",service="auth"),' +
    '(name="DOCS",service="documents"),(name="TOKEN",text=' + quote(token) + ')],' +
    'modules=[(name="gateway.mjs",esModule=' + moduleText(dispatch) + ')]))';
}

async function storage(request, env) {
  const url = new URL(request.url);
  const encoder = new TextEncoder();
  const auth = request.headers.get('authorization');
  if (!/^Bearer [a-f0-9]{64}$/.test(auth) ||
      !crypto.subtle.timingSafeEqual(encoder.encode(auth.slice(7)),encoder.encode(env.TOKEN)) ||
      url.search || url.hash || request.headers.has('cookie') || request.headers.has('x-state-tenant'))
    return new Response(null,{status:403});
  if (!/^\/v1\/state\/doc-(reader|editor)-(draft|other)$/.test(url.pathname) ||
      !['GET','PUT','DELETE'].includes(request.method)) return new Response(null,{status:404});
  const headers = new Headers({'accept-encoding':'identity'});
  for (const h of ['content-type','if-match'])
    if (request.headers.has(h)) headers.set(h,request.headers.get(h));
  return env.STATE.fetch('https://state.test' + url.pathname,{
    method:request.method, body:request.body, headers, signal:request.signal, redirect:'manual'
  });
}

// Keep the analyzer on the client-facing socket. An extra proxy can drain a
// canceled response and hide the caller's disconnect from the analyzer.
function listener(token, stats, expectedText, storagePort) {
  const expected = Buffer.from('Bearer ' + token);
  return createServer(async (req, res) => {
    res.setHeader('cache-control','no-store');
    const reject = status => { req.resume(); res.writeHead(status).end(); };
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth,expected)) return reject(403);
    if (req.headers.cookie !== undefined || req.headers['x-state-tenant'] !== undefined) return reject(403);
    if (/^\/v1\/state\/doc-(reader|editor)-(draft|other)$/.test(req.url) &&
        ['GET','PUT','DELETE'].includes(req.method)) {
      const headers = {authorization:req.headers.authorization};
      for (const h of ['content-type','if-match'])
        if (req.headers[h]) headers[h] = req.headers[h];
      try {
        const result = await fetch('http://127.0.0.1:' + storagePort + req.url,{
          method:req.method, headers, body:req.method === 'PUT' ? req : undefined, duplex:'half',
          redirect:'manual', signal:AbortSignal.timeout(10000)
        });
        const bytes = Buffer.from(await result.arrayBuffer());
        if (result.status === 200) res.setHeader('content-type','application/json');
        res.writeHead(result.status).end(bytes);
      } catch { if (!res.destroyed) reject(503); }
      return;
    }
    if (req.method !== 'POST' || !/^\/v1\/analyze(\/slow|\/body)?$/.test(req.url)) return reject(404);
    if (!/^text\/plain(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type'])) return reject(415);
    // Consume a bounded, well-formed document without retaining or echoing it.
    const start = performance.now();
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let size = 0, text = '';
    try {
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        size += chunk.length;
        if (size > 4096) return reject(413);
        text += decoder.decode(chunk,{stream:true});
      }
      text += decoder.decode();
      if (!size) return reject(400);
    } catch { if (!res.destroyed) reject(400); return; }
    if (res.destroyed) return;

    const index = expectedText.indexOf(text);
    if (index >= 0) stats.matches[index]++;
    stats.started++;
    stats.peak = Math.max(stats.peak,++stats.active);
    let timer;
    res.once('close', () => {
      clearTimeout(timer);
      stats.active--;
      if (res.writableFinished) {
        stats.completed++;
        stats.timingsMs.push(performance.now()-start);
      } else {
        stats.aborted++;
        if (res.headersSent) stats.abortedDuringBody++;
        else stats.abortedBeforeHeaders++;
      }
    });
    res.setHeader('content-type','text/plain; charset=utf-8');
    res.setHeader('content-length',Buffer.byteLength('review-required'));
    if (req.url.endsWith('/slow')) {
      stats.slow++;
      timer = setTimeout(()=>res.end('review-required'),4000);
    } else if (req.url.endsWith('/body')) {
      res.write('review-',error=>{ if (!error) stats.body++; });
      timer = setTimeout(()=>res.end('required'),4000);
    } else res.end('review-required');
  });
}

export async function startBackend({directory, verifierPort, verifierToken, port = 0, token = credential(), expectedText = []}) {
  if (![port,verifierPort].every(n=>Number.isSafeInteger(n) && n >= 0 && n <= 65535) ||
      !verifierPort || ![token,verifierToken].every(t=>/^[a-f0-9]{64}$/.test(t)) || token === verifierToken)
    throw Error('Invalid loopback configuration');
  const stateToken = credential();
  const stats = {started:0, slow:0, body:0, completed:0, aborted:0, active:0, peak:0,
    abortedBeforeHeaders:0, abortedDuringBody:0, timingsMs:[], matches:expectedText.map(()=>0)};
  let store, front, server, stopping;
  const stop = () => stopping ??= (async () => {
    await front?.stop();
    if (server?.listening) {
      const closed = once(server,'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
    await store?.stop();
  })();
  try {
    store = await startAuthority({directory,tokens:[stateToken]});
    front = await startWorker('using W = import "/workerd/workerd.capnp";\n' +
      'const config :W.Config = (services=[' + gatewayConfig({port:store.port,token:stateToken}) + ',' +
      '(name="documents",worker=(' + settings + ',' +
      'bindings=[(name="STATE",service="gateway"),(name="TOKEN",text=' + quote(token) + ')],' +
      'modules=[(name="storage.mjs",esModule=' + moduleText(storage) + ')]))],' +
      'sockets=[(name="http",address="127.0.0.1:0",http=(),service="documents")]);',
      {cwd:directory});
    server = listener(token,stats,expectedText,front.port);
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
    port = server.address().port;
    return {port, token, gateway:gateway(port,token,verifierPort,verifierToken),
      stop, stats:()=>structuredClone(stats)};
  } catch (error) {
    await stop();
    throw error;
  }
}
