import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { buffers } from './buffers.mjs';
import { inbound } from './inbound.mjs';
import { verifyInbound } from './verify-inbound.mjs';
import { outbound, startOrigin } from './outbound.mjs';
import { controls, timers, wrapper } from './timers.mjs';
import { verifyTimers, verifyWrapper } from './verify-timers.mjs';
import { httpOrigin, verifyHttp } from './verify-http.mjs';

const [role, root] = process.argv.slice(2);
const verify = role === 'timers' && process.env.TIMER_VERIFY === '1';
const strictHttp = role === 'outbound' && process.env.HTTP_VERIFY === '1';
const boundHttp = strictHttp || (role === 'outbound' && process.env.HTTP_BINDING === '1');
const strictInbound = role === 'inbound' && process.env.INBOUND_VERIFY === '1';
const probes = {
  buffers,
  inbound: strictInbound ? verifyInbound : inbound,
  outbound: strictHttp ? verifyHttp : outbound,
  timers: verify ? verifyTimers : timers
};
const address = '127.0.0.1';

function client(port) {
  return (path, body, extra = {}) => new Promise((resolve, reject) => {
    const headers = { host: 'sample.invalid', 'accept-encoding': 'identity', ...extra };
    if (body) headers['content-length'] = body.length;
    const req = request({
      host: address, port, path, agent: false, headers,
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15000)
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString()
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function configure(flags, control, origin) {
  const manifest = JSON.parse(readFileSync(root + '/manifest.json', 'utf8'));
  const modules = manifest.files.map(({ name }) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const type = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return `(name="${name}", ${type}=embed "${root}/server/${name}")`;
  });
  const settings = `compatibilityDate="${manifest.compatibilityDate}", compatibilityFlags=${JSON.stringify(flags)}`;
  const target = boundHttp
    ? 'globalOutbound="blocked", bindings=[(name="HTTP_ORIGIN", service="origin")],'
    : origin ? 'globalOutbound="origin",' : '';
  if (verify || strictHttp) {
    modules.unshift(`(name="verify.mjs", esModule=${JSON.stringify(verifyWrapper(control?.guardedDispatch ?? false, strictHttp))})`);
  } else if (control) {
    const trace = readFileSync(new URL('./trace.mjs', import.meta.url), 'utf8');
    modules.unshift(`(name="control.mjs", esModule=${JSON.stringify(wrapper(control))})`,
      `(name="trace.mjs", esModule=${JSON.stringify(trace)})`);
  }
  const services = [`(name="app", worker=(${settings}, ${target} modules=[${modules.join(',')}]))`];
  const listeners = ['app'];
  if (boundHttp) {
    // Only the explicit binding reaches loopback. A default fetch cannot pass.
    const blocked = 'export default {fetch(){return new Response(null,{status:502})}}';
    services.push(`(name="blocked", worker=(${settings},
      modules=[(name="blocked.mjs", esModule=${JSON.stringify(blocked)})]))`);
  }
  if (origin)
    services.push(`(name="origin", external=(address="${address}:${origin.port}", http=()))`);
  if (role === 'inbound') {
    const caller = 'export default {fetch(r,e){return e.APP.fetch(r)}}';
    services.push(`(name="binding", worker=(${settings}, bindings=[(name="APP", service="app")],
      modules=[(name="caller.mjs", esModule=${JSON.stringify(caller)})]))`);
    listeners.push('binding');
  }
  const sockets = listeners.map(name =>
    `(name="${name}", address="${address}:0", http=(), service="${name}")`);
  writeFileSync('test.capnp', `using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[${services.join(',')}], sockets=[${sockets.join(',')}]);`);
}

async function run(flags, control) {
  const origin = strictHttp ? await httpOrigin() : role === 'outbound' ? await startOrigin() : null;
  let child;
  try {
    const options = { timeout: 95000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore', 'pipe'] };
    if (flags) {
      configure(flags, control, origin);
      child = spawn(process.env.WORKERD, ['serve', '--control-fd=3', 'test.capnp'], options);
      child.stdout.resume();
    } else {
      options.env = { ...process.env, NO_PROXY: address, no_proxy: address,
        EDGEBRIDGE_PROBE_PORT: String(origin?.port ?? '') };
      child = spawn('dotnet', ['Kestrel/bin/Release/net10.0/Kestrel.dll', '--urls', 'http://127.0.0.1:0'], options);
    }
    const input = flags ? child.stdio[3] : child.stdout;
    const pending = new Set(flags && role === 'inbound' ? ['app', 'binding'] : ['app']);
    const label = !flags ? 'Kestrel' : flags.includes('nodejs_compat') ? 'workerd+node' : 'workerd';
    for await (const line of createInterface({ input })) {
      const { port, socket } = flags ? JSON.parse(line) :
        { port: /Now listening on: http:\/\/127\.0\.0\.1:(\d+)/.exec(line)?.[1], socket: 'app' };
      if (!port || !pending.delete(socket)) continue;
      const stats = await probes[role](client(Number(port)), { worker: !!flags, port: Number(port), origin, control });
      console.log(JSON.stringify({ role, label, socket, control, ...stats }));
      if (!pending.size) return;
    }
    throw Error('Listener exited before the test completed');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'close');
      child.kill('SIGKILL');
      await stopped;
    }
    origin?.close();
  }
}

async function main() {
  assert.ok(Object.hasOwn(probes, role));
  const { compatibilityFlags } = JSON.parse(readFileSync(root + '/manifest.json', 'utf8'));
  const control = role === 'timers' && process.env.TIMER_CONTROL === '1';
  assert.ok(!(verify && control), 'Choose one timer mode');
  if (!control && role !== 'buffers') await run();
  const modes = verify || strictHttp ? [{ guardedDispatch: false }, { guardedDispatch: true }] : [undefined];
  for (const variant of control ? controls : modes) {
    await run(compatibilityFlags, variant);
    await run([...compatibilityFlags, 'nodejs_compat'], variant);
  }
}

// Never echo HTTP payloads, exception stacks, credentials or runtime paths.
process.on('uncaughtException', () => { console.error('Diagnostic process failed'); process.exit(1); });
main().catch(error => {
  console.error(JSON.stringify({ role, failed: error.code ?? error.name }));
  process.exitCode = 1;
});
