import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';

const root = process.argv[2];
const manifest = JSON.parse(readFileSync(root + '/manifest.json', 'utf8'));
const address = '127.0.0.1';
const fixture = randomInt(11, 90);
const wrapper = `import { createWorker } from './index.js';
  import { env } from 'cloudflare:workers';
  const app = createWorker({
    prepare() {
      // Only two synthetic public fields are eligible for this experiment.
      globalThis.__publicFixture = env.DEPLOYMENT;
      globalThis.__publicEndpoint = env.PUBLIC_ENDPOINT;
    },
    hostStarted() {
      delete globalThis.__publicFixture;
      delete globalThis.__publicEndpoint;
    }
  });
  export default app;`;

function worker(flags, value) {
  const modules = manifest.files.map(({ name }) => {
    assert.match(name, /^[A-Za-z0-9._-]+$/);
    const kind = name.endsWith('.wasm') ? 'wasm' : 'esModule';
    return `(name="${name}", ${kind}=embed "${root}/server/${name}")`;
  });
  modules.unshift(`(name="fixture.mjs", esModule=${JSON.stringify(wrapper)})`);
  const bindings = value ? `(name="DEPLOYMENT", text="${value}"),
    (name="PUBLIC_ENDPOINT", text="mock-${value}")` : '';
  writeFileSync('config.capnp', `using W = import "/workerd/workerd.capnp";
    const config :W.Config = (services=[(name="app", worker=(
      compatibilityDate="${manifest.compatibilityDate}", compatibilityFlags=${JSON.stringify(flags)},
      bindings=[${bindings}], modules=[${modules.join(',')}]))],
      sockets=[(name="app", address="${address}:0", http=(), service="app")]);`);
}

function get(port, path, host = 'sample.invalid') {
  return new Promise((resolve, reject) => {
    const headers = { host, 'x-forwarded-host':'untrusted.invalid', 'x-forwarded-proto':'https',
      'x-forwarded-for':'192.0.2.1', 'x-deployment':'1' };
    const req = request({ host:address, port, path, headers, agent:false,
      signal:AbortSignal.timeout(10000) }, res => {
      const data = [];
      res.on('data', chunk => data.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({status:res.statusCode, text:Buffer.concat(data).toString()}));
    });
    req.on('error', reject);
    req.end();
  });
}

function settings(environment, reloaded) {
  writeFileSync('appsettings.tmp', JSON.stringify({
    BaseOnly:'base', Order:'base', Change:reloaded ? 'after' : 'before'
  }));
  renameSync('appsettings.tmp', 'appsettings.json');
  if (reloaded) return;
  writeFileSync('appsettings.' + environment + '.json', JSON.stringify({ ProfileOnly:'profile', Order:'profile' }));
  writeFileSync('Kestrel.settings.json', JSON.stringify({ Order:'application' }));
  writeFileSync('Kestrel.settings.' + environment + '.json', JSON.stringify({ Order:'applicationProfile' }));
}

// These are the ordered sources and service registration counts on the
// pinned build, before adding any probe-specific application services.
function inventory(raw, kind, environment) {
  const full = kind === 'default';
  const wasm = kind === 'worker';
  const args = environment === 'Probe';
  const chosen = full || args ? environment : 'Production';
  const command = args ? ['command'] : [];
  const sources = full
    ? ['memory','aspnet','memory','dotnet', ...command, 'base','profile','application',
      'applicationProfile','environment', ...command, 'chained']
    : ['memory','memory', ...command, 'chained'];
  const logging = full ? ['ConsoleLoggerProvider','DebugLoggerProvider','EventSourceLoggerProvider'] : [];
  const order = args ? 'command' : !full ? 'absent' : chosen === 'Dotnet' ? 'environment' : 'applicationProfile';
  // IServer, IStartupFilter, IHttpContextAccessor, IConfiguration, ILoggerFactory, IHttpContextFactory.
  const registrations = [kind === 'empty' ? 0 : 1, full ? 2 : 0, 0, 1, 1, 1];
  assert.equal(raw, [sources.join(','), logging.join(','), chosen,
    wasm ? 'root' : 'cwd', wasm ? 'absent' : 'wwwroot', ...registrations, order,
    ...Array(4).fill(full ? 'True' : 'False')].join('|'));
  return { environment:chosen, order };
}

async function probe(flags, value, environment = 'Production') {
  const mode = !flags ? 'Kestrel' : flags.includes('nodejs_compat') ? 'workerd+node' : 'workerd';
  const options = { timeout:30000, killSignal:'SIGKILL', stdio:['ignore', 'pipe', 'ignore', 'pipe'] };
  let child;
  settings(environment, false);
  if (flags) {
    worker(flags, value);
    child = spawn(process.env.WORKERD, ['serve','--control-fd=3','config.capnp'], options);
    child.stdout.resume();
  } else {
    options.env = { PATH:process.env.PATH, DOTNET_ROOT:process.env.DOTNET_ROOT, ASPNETCORE_ENVIRONMENT:'Aspnet',
      EnvOnly:'environment', DEPLOYMENT:String(value), PUBLIC_ENDPOINT:'mock-' + value };
    if (environment !== 'Aspnet') Object.assign(options.env, { DOTNET_ENVIRONMENT:'Dotnet', Order:'environment' });
    const args = environment === 'Probe' ? ['--environment=Probe','--Order=command'] : [];
    child = spawn('dotnet', ['Kestrel/bin/Release/net10.0/Kestrel.dll', ...args], options);
  }
  try {
    let empty, defaults;
    const input = flags ? child.stdio[3] : child.stdout;
    for await (const line of createInterface({input})) {
      if (!flags && line.startsWith('EMPTY=')) empty = inventory(line.slice(6), 'empty', environment);
      if (!flags && line.startsWith('DEFAULT=')) defaults = inventory(line.slice(8), 'default', environment);
      const port = flags ? JSON.parse(line).port : Number(/^READY=(\d+)$/.exec(line)?.[1]);
      if (!port) continue;

      const response = await get(port, '/inventory');
      if (!value) {
        assert.deepEqual(response, { status:503, text:'' });
        console.log(JSON.stringify({ mode, missingBinding:response.status }));
        return;
      }
      assert.equal(response.status, 200);
      const observed = inventory(response.text, flags ? 'worker' : 'default', environment);
      if (!flags) {
        assert.ok(empty);
        assert.deepEqual(observed, defaults);
      }

      assert.equal((await get(port, '/inventory', 'untrusted.invalid')).status, 400);
      assert.equal((await get(port, '/reload')).text, flags ? 'absent' : 'unchanged');
      settings(environment, true);
      for (let i = 0; i < 60 && !flags && (await get(port, '/reload')).text !== 'updated'; i++) await pause(100);
      const reload = (await get(port, '/reload')).text;
      assert.equal(reload, flags ? 'absent' : 'updated');
      await Promise.all(Array.from({length:8}, async (_, owner) => {
        const reply = await get(port, '/config/' + owner + '/' + value);
        assert.deepEqual(reply, {status:200, text:String(owner)});
      }));
      assert.deepEqual(await get(port, '/config/9/' + value), {status:200, text:'9'});
      console.log(JSON.stringify({ mode, empty, ...observed, reload, overlap:8, recovery:true }));
      return;
    }
    throw Error('Listener exited before the test completed');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'close');
      child.kill('SIGKILL');
      await stopped;
    }
  }
}

async function main() {
  mkdirSync('wwwroot', {recursive:true});
  for (const environment of ['Probe','Dotnet','Aspnet']) await probe(null, fixture, environment);
  for (const flags of [manifest.compatibilityFlags, [...manifest.compatibilityFlags, 'nodejs_compat']]) {
    await probe(flags, fixture + 1);
    await probe(flags, fixture + 2);
    await probe(flags);
  }
}

// Never print response contents, configuration values or application logs on failure.
process.on('uncaughtException', () => { console.error('Configuration check failed'); process.exit(1); });
main().catch(error => {
  console.error(JSON.stringify({ failed:error.code ?? error.name }));
  process.exitCode = 1;
});
